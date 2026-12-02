/**
 * 读原作（23.3）：逐块抽取、核对、合并、卷的摘要、AI 复核；用量预估、预算、同时读几块、重试、断点续跑和缓存。
 *
 * 每块的结果按（块的内容哈希、提示词版本、模型）存在 notes/ 里：关掉应用再打开，从没读完的块接着读；
 * 改了分块大小或者章节，只重读变了的块；换了模型，用别的模型读过的块算读完了，要不要重读由你选。
 */
import { createHash } from 'node:crypto';
import { estimateTokens, ProviderError, type Usage } from '@auto-adv/providers';
import {
  type AppSettings,
  type Endpoint,
  MEMORY_CHUNK_LABELS,
  MEMORY_CHUNKS,
  type RoleRoute,
  type SourceChapter,
  type SourceChunk,
  type SourceIndex,
  type SourceManifest,
  SourceNote,
  type SourcePeopleOp,
  type SourceReadEnd,
  type SourceReadMode,
  type SourceReadState,
  SOURCE_PROMPT_VERSION,
} from '@auto-adv/schema';
import type {
  SourceChunkView,
  SourceIndexView,
  SourcePeopleEdit,
  SourcePersonDetail,
  SourceReadEstimate,
  SourceReadParams,
  SourceReadView,
} from '../api.ts';
import type { Range } from '../assets/estimate.ts';
import type { CallLog } from '../call-log.ts';
import type { Meter, ModelGateway } from '../llm/gateway.ts';
import { generateJson, type JsonSpec } from '../llm/structured.ts';
import type { SettingsStore } from '../settings-store.ts';
import { chaptersHash } from './chunks.ts';
import {
  bookOf,
  type ChunkOut,
  chunkParts,
  chunkSpec,
  markedBody,
  memoryPrompt,
  memorySpecs,
  nameKey,
  READER_SYSTEM,
  referencePrompt,
  referenceSpec,
  reviewPrompt,
  reviewSpec,
  storyPrompt,
  verify,
  volumePrompt,
  volumeSpec,
} from './extract.ts';
import { mergeNotes } from './merge.ts';
import { chunkBody, type SourceStore } from './store.ts';

/** 合并的做法变了就加一（索引重建）。 */
const MERGE_VERSION = 1;
/** 进度最多多久推一次。 */
const EMIT_MS = 300;
/** 复核时最多给模型看多少个人物。 */
const REVIEW_MAX = 300;

type MemoryId = (typeof MEMORY_CHUNKS)[number];

/** 要读的一"块"：正文或设定资料的一块，或者凭记忆问的一次。 */
interface Task {
  id: string;
  hash: string;
  mode: SourceReadMode;
  chunk: SourceChunk | null;
  title: string;
  chapter: string;
  chars: number;
}

interface Plan {
  m: SourceManifest;
  chapters: SourceChapter[];
  tasks: Task[];
  /** 在这次要读的范围里的。 */
  scope: Set<string>;
  notes: Map<string, SourceNote>;
  state: SourceReadState;
}

interface ReaderModel {
  key: string;
  label: string;
  endpoint: Endpoint;
  route: RoleRoute;
}

interface Job {
  sourceId: string;
  ctrl: AbortController;
  state: 'running' | 'stopping';
  phase: SourceReadView['phase'];
  startedAt: string;
  tasks: Task[];
  scope: Set<string>;
  status: Map<string, SourceChunkView['status']>;
  errors: Map<string, string>;
  models: Map<string, string>;
  dropped: Map<string, NonNullable<SourceChunkView['dropped']>>;
  todo: number;
  doneRun: number;
  input: number;
  output: number;
  costs: Map<'CNY' | 'USD', number>;
  budgetTokens: number;
  budgetMoney: number;
  budgetHit: boolean;
  fatal: string | null;
  until: string | null;
  model: ReaderModel;
  otherModel: number;
  /** 读完（或停下）时 resolve。 */
  done: Promise<void>;
}

export interface ReaderDeps {
  store: SourceStore;
  gateway: ModelGateway;
  settings: SettingsStore;
  calls: CallLog;
  /** 失败重试前等多久（毫秒，按次数翻倍）。测试里设小。 */
  retryBaseMs?: number;
}

const now = () => new Date().toISOString();
const sha = (s: string) => createHash('sha256').update(s).digest('hex');

/** 配置上的错（没配模型、密钥不对、模型不存在）：重试没用，整个停下。 */
class FatalError extends Error {}

export class SourceReader {
  private readonly d: ReaderDeps;
  private readonly jobs = new Map<string, Job>();
  private readonly listeners = new Map<string, Set<(v: SourceReadView) => void>>();
  private readonly emitTimers = new Map<string, ReturnType<typeof setTimeout>>();
  /** 每部原作的抽取结果（读一次留在内存里，读块时更新）。 */
  private readonly notesCache = new Map<string, Map<string, SourceNote>>();
  private readonly indexCache = new Map<string, SourceIndex>();
  private readonly building = new Map<string, Promise<SourceIndex>>();

  constructor(d: ReaderDeps) {
    this.d = d;
  }

  dispose(): void {
    for (const j of this.jobs.values()) j.ctrl.abort();
  }

  /** 正在读这部原作（改章节、接文件、删掉之前要先停）。 */
  reading(sourceId: string): boolean {
    return this.jobs.has(sourceId);
  }

  /** 原作删掉了：停下、丢掉缓存。 */
  async forget(sourceId: string): Promise<void> {
    const j = this.jobs.get(sourceId);
    if (j) {
      j.ctrl.abort();
      j.state = 'stopping';
      await j.done;
    }
    this.notesCache.delete(sourceId);
    this.indexCache.delete(sourceId);
  }

  /** 章节、文件改了：索引按新的章节重建。 */
  changed(sourceId: string): void {
    this.indexCache.delete(sourceId);
  }

  // ───────────── 计划 ─────────────

  private async notes(sourceId: string): Promise<Map<string, SourceNote>> {
    let n = this.notesCache.get(sourceId);
    if (!n) {
      n = await this.d.store.notes(sourceId);
      this.notesCache.set(sourceId, n);
    }
    return n;
  }

  private async model(s?: AppSettings): Promise<ReaderModel | null> {
    const settings = s ?? (await this.d.settings.get());
    const route = settings.roles.reader ?? settings.roles.default;
    const endpoint = route && settings.endpoints.find((e) => e.id === route.endpointId);
    if (!route || !endpoint) return null;
    return { key: `${endpoint.id}/${route.model}`, label: `${endpoint.name} / ${route.model}`, endpoint, route };
  }

  private async plan(sourceId: string, until?: string | null): Promise<Plan> {
    const s = await this.d.settings.get();
    const m = await this.d.store.manifest(sourceId);
    const { chapters } = await this.d.store.chapters(sourceId);
    const state = await this.d.store.readState(sourceId);
    const tasks: Task[] = [];
    if (m.kind === 'name') {
      const hash = sha(`${m.title}\u0000${m.author}\u0000${m.note}`);
      for (const id of MEMORY_CHUNKS) tasks.push({ id, hash, mode: 'memory', chunk: null, title: MEMORY_CHUNK_LABELS[id], chapter: '', chars: 0 });
    } else {
      const byId = new Map(chapters.map((c) => [c.id, c]));
      for (const c of await this.d.store.chunks(sourceId, s.sources.chunkSize)) {
        const first = byId.get(c.chapters[0] ?? '');
        const last = byId.get(c.chapters.at(-1) ?? '');
        const title = !first ? '' : !last || last.id === first.id ? first.title : `${first.title} ～ ${last.title}`;
        tasks.push({ id: c.id, hash: c.hash, mode: c.role === 'reference' ? 'reference' : 'story', chunk: c, title, chapter: first?.id ?? '', chars: c.chars });
      }
    }
    const limit = until === undefined ? state.until : until;
    const stop = limit ? chapters.find((c) => c.id === limit) : undefined;
    const scope = new Set(
      tasks
        .filter((t) => {
          if (!stop || t.mode !== 'story' || !t.chunk) return true;
          const first = chapters.find((c) => c.id === t.chunk?.chapters[0]);
          return !first || first.start <= stop.start;
        })
        .map((t) => t.id),
    );
    return { m, chapters, tasks, scope, notes: await this.notes(sourceId), state: { ...state, until: stop ? stop.id : null } };
  }

  /** 这块的抽取结果还能用（内容、提示词版本、读法都对得上）。 */
  private valid(t: Task, n: SourceNote | undefined): n is SourceNote {
    return !!n && n.hash === t.hash && n.prompt === SOURCE_PROMPT_VERSION && n.mode === t.mode;
  }

  private todo(p: Plan, params: SourceReadParams, model: ReaderModel | null): Task[] {
    if (params.chunks?.length) {
      const want = new Set(params.chunks);
      return p.tasks.filter((t) => want.has(t.id));
    }
    return p.tasks.filter((t) => {
      if (!p.scope.has(t.id)) return false;
      const n = p.notes.get(t.id);
      if (!this.valid(t, n)) return true;
      return !!params.rereadOtherModel && !!model && n.model !== model.key;
    });
  }

  // ───────────── 看 ─────────────

  async view(sourceId: string): Promise<SourceReadView> {
    const j = this.jobs.get(sourceId);
    if (j) return this.jobView(j);
    const [p, model] = await Promise.all([this.plan(sourceId), this.model()]);
    const chunks: SourceChunkView[] = p.tasks.map((t) => {
      const n = p.notes.get(t.id);
      const ok = this.valid(t, n);
      const failed = p.state.failed[t.id];
      const status: SourceChunkView['status'] = ok
        ? model && n.model !== model.key
          ? 'other'
          : 'read'
        : failed
          ? 'failed'
          : p.scope.has(t.id)
            ? 'pending'
            : 'out';
      return {
        id: t.id,
        title: t.title,
        chapter: t.chapter,
        chars: t.chars,
        mode: t.mode,
        status,
        ...(failed && !ok ? { error: failed } : {}),
        ...(ok ? { model: n.modelLabel, dropped: n.dropped } : {}),
      };
    });
    return {
      sourceId,
      state: 'idle',
      phase: null,
      total: chunks.length,
      done: chunks.filter((c) => c.status === 'read' || c.status === 'other').length,
      chunks,
      model: model?.label ?? null,
      currency: model?.endpoint.currency ?? null,
      run: null,
      last: p.state.last,
      until: p.state.until,
      otherModel: chunks.filter((c) => c.status === 'other').length,
    };
  }

  private jobView(j: Job): SourceReadView {
    const chunks: SourceChunkView[] = j.tasks.map((t) => {
      const err = j.errors.get(t.id);
      const model = j.models.get(t.id);
      const dropped = j.dropped.get(t.id);
      return {
        id: t.id,
        title: t.title,
        chapter: t.chapter,
        chars: t.chars,
        mode: t.mode,
        status: j.status.get(t.id) ?? 'pending',
        ...(err ? { error: err } : {}),
        ...(model ? { model } : {}),
        ...(dropped ? { dropped } : {}),
      };
    });
    return {
      sourceId: j.sourceId,
      state: j.state,
      phase: j.phase,
      total: chunks.length,
      done: chunks.filter((c) => c.status === 'read' || c.status === 'other').length,
      chunks,
      model: j.model.label,
      currency: j.model.endpoint.currency,
      run: {
        startedAt: j.startedAt,
        done: j.doneRun,
        total: j.todo,
        input: j.input,
        output: j.output,
        costs: [...j.costs].map(([currency, amount]) => ({ currency, amount: round(amount) })),
        budgetTokens: j.budgetTokens,
        budgetMoney: j.budgetMoney,
      },
      last: null,
      until: j.until,
      otherModel: j.otherModel,
    };
  }

  /** 读到哪了（原作卡片上用）：读完了几块、一共几块。只看文件名，不读内容。 */
  async progress(sourceId: string, chunks: SourceChunk[] | null): Promise<{ done: number; total: number }> {
    const j = this.jobs.get(sourceId);
    if (j) {
      const done = [...j.status.values()].filter((s) => s === 'read' || s === 'other').length;
      return { done, total: j.tasks.length };
    }
    const notes = await this.notes(sourceId);
    const ids = chunks ? chunks.map((c) => c.id) : [...MEMORY_CHUNKS];
    return { done: ids.filter((id) => notes.get(id)?.prompt === SOURCE_PROMPT_VERSION).length, total: ids.length };
  }

  async watch(sourceId: string, emit: (v: SourceReadView) => void, signal: AbortSignal): Promise<void> {
    let set = this.listeners.get(sourceId);
    if (!set) {
      set = new Set();
      this.listeners.set(sourceId, set);
    }
    set.add(emit);
    try {
      emit(await this.view(sourceId));
      if (!signal.aborted) await new Promise<void>((r) => signal.addEventListener('abort', () => r(), { once: true }));
    } finally {
      set.delete(emit);
    }
  }

  /** 推进度（最多每 EMIT_MS 一次；now 马上推）。 */
  private emit(sourceId: string, immediate = false): void {
    const set = this.listeners.get(sourceId);
    if (!set?.size) return;
    const fire = () => {
      this.emitTimers.delete(sourceId);
      void this.view(sourceId)
        .then((v) => {
          for (const l of this.listeners.get(sourceId) ?? []) {
            try {
              l(v);
            } catch {
              // 订阅方出错不影响别人
            }
          }
        })
        .catch(() => {});
    };
    if (immediate) {
      const t = this.emitTimers.get(sourceId);
      if (t) clearTimeout(t);
      fire();
      return;
    }
    if (!this.emitTimers.has(sourceId)) this.emitTimers.set(sourceId, setTimeout(fire, EMIT_MS));
  }

  // ───────────── 预估 ─────────────

  async estimate(params: SourceReadParams): Promise<SourceReadEstimate> {
    const s = await this.d.settings.get();
    const [p, model] = await Promise.all([this.plan(params.sourceId, params.until), this.model(s)]);
    const todo = this.todo(p, params, model);
    const text = todo.some((t) => t.chunk) ? await this.d.store.text(params.sourceId) : '';
    const book = bookOf(p.m);
    let input: Range = [0, 0];
    let output: Range = [0, 0];
    let chars = 0;
    for (const t of todo) {
      if (t.mode === 'memory') {
        const prompt = estimateTokens(READER_SYSTEM + memoryPrompt(book, t.id as MemoryId)) + 300;
        input = add(input, [prompt, prompt]);
        output = add(output, [600, 2500]);
        continue;
      }
      const chunk = t.chunk as SourceChunk;
      const body = chunkBody(text, chunk);
      chars += body.length;
      const parts = chunkParts(chunk, p.chapters);
      const prompt = t.mode === 'story' ? storyPrompt(book, parts, markedBody(body, parts)) : referencePrompt(book, body);
      const tokens = estimateTokens(READER_SYSTEM + prompt) + 450;
      const bodyTokens = estimateTokens(body);
      input = add(input, [tokens, tokens]);
      output = add(output, t.mode === 'story' ? [Math.round(bodyTokens * 0.1) + 150, Math.round(bodyTokens * 0.22) + 300] : [Math.round(bodyTokens * 0.08) + 100, Math.round(bodyTokens * 0.18) + 200]);
    }
    let calls = todo.length;
    // 卷的摘要：每卷一次
    const volumes = new Set(p.chapters.filter((c) => c.volume && !c.skip && c.role === 'story').map((c) => c.volume));
    if (todo.some((t) => t.mode === 'story') && volumes.size > 1) {
      for (const v of volumes) {
        const n = p.chapters.filter((c) => c.volume === v && !c.skip).length;
        input = add(input, [n * 100 + 400, n * 160 + 400]);
        output = add(output, [400, 900]);
        calls++;
      }
    }
    // 复核：人物名单大约有多少
    if (s.sources.review && todo.length && p.m.kind !== 'name') {
      const people = Math.min(REVIEW_MAX, Math.max(5, p.tasks.length * 3));
      input = add(input, [people * 30 + 500, people * 50 + 500]);
      output = add(output, [80, 600]);
      calls++;
    }
    const reasoning = model ? this.d.calls.reasoningRatio(model.endpoint.id, model.route.model) : null;
    const k = 1 + (reasoning ?? 0);
    output = [Math.round(output[0] * k), Math.round(output[1] * k)];
    const est = s.assets.estimate;
    const pricing = model ? model.endpoint.pricing[model.route.model] : undefined;
    const priced = !!pricing && (pricing.input > 0 || pricing.output > 0);
    const cost =
      est.enabled && model && pricing && priced
        ? {
            currency: model.endpoint.currency,
            range: [round((input[0] * pricing.input + output[0] * pricing.output) / 1e6), round((input[1] * pricing.input + output[1] * pricing.output) / 1e6)] as Range,
          }
        : null;
    return {
      chunks: todo.length,
      chars,
      calls,
      input,
      output,
      cost,
      model: model?.label ?? null,
      unpriced: est.enabled && !!model && !priced,
      reasoningUnknown: !!model && reasoning === null,
    };
  }

  // ───────────── 读 ─────────────

  async start(params: SourceReadParams): Promise<SourceReadView> {
    const id = params.sourceId;
    if (this.jobs.has(id)) throw new Error('这部原作正在读');
    const s = await this.d.settings.get();
    const model = await this.model(s);
    // 没配模型：用网关的说法报错
    if (!model) await this.d.gateway.forRole('reader');
    const p = await this.plan(id, params.until);
    const todo = this.todo(p, params, model);
    const status = new Map<string, SourceChunkView['status']>();
    const models = new Map<string, string>();
    const dropped = new Map<string, NonNullable<SourceChunkView['dropped']>>();
    const errors = new Map<string, string>();
    const want = new Set(todo.map((t) => t.id));
    let otherModel = 0;
    for (const t of p.tasks) {
      const n = p.notes.get(t.id);
      if (want.has(t.id)) status.set(t.id, 'pending');
      else if (this.valid(t, n)) {
        const other = !!model && n.model !== model.key;
        if (other) otherModel++;
        status.set(t.id, other ? 'other' : 'read');
        models.set(t.id, n.modelLabel);
        dropped.set(t.id, n.dropped);
      } else if (p.state.failed[t.id]) {
        status.set(t.id, 'failed');
        errors.set(t.id, p.state.failed[t.id] as string);
      } else status.set(t.id, p.scope.has(t.id) ? 'pending' : 'out');
    }
    const job: Job = {
      sourceId: id,
      ctrl: new AbortController(),
      state: 'running',
      phase: 'chunks',
      startedAt: now(),
      tasks: p.tasks,
      scope: p.scope,
      status,
      errors,
      models,
      dropped,
      todo: todo.length,
      doneRun: 0,
      input: 0,
      output: 0,
      costs: new Map(),
      budgetTokens: params.budgetTokens ?? s.sources.budgetTokens,
      budgetMoney: params.budgetMoney ?? s.sources.budgetMoney,
      budgetHit: false,
      fatal: null,
      until: p.state.until,
      model: model as ReaderModel,
      otherModel,
      done: Promise.resolve(),
    };
    this.jobs.set(id, job);
    // 这次要读的块先从失败名单里拿掉
    const failed = { ...p.state.failed };
    for (const t of todo) delete failed[t.id];
    await this.d.store.writeReadState(id, { ...p.state, failed, until: p.state.until });
    job.done = this.run(job, p, todo).catch((err) => {
      console.error('[engine] 读原作出错：', err);
      this.jobs.delete(id);
      this.emit(id, true);
    });
    this.emit(id, true);
    return this.jobView(job);
  }

  async stop(sourceId: string): Promise<SourceReadView> {
    const j = this.jobs.get(sourceId);
    if (j && j.state === 'running') {
      j.state = 'stopping';
      j.ctrl.abort();
      this.emit(sourceId, true);
    }
    return this.view(sourceId);
  }

  private meter(j: Job): Meter {
    return (usage: Usage, cost: number | null, currency: string) => {
      j.input += usage.inputTokens;
      j.output += usage.outputTokens;
      if (cost !== null) {
        const c = currency === 'USD' ? 'USD' : 'CNY';
        j.costs.set(c, (j.costs.get(c) ?? 0) + cost);
      }
      const money = [...j.costs.values()].reduce((a, b) => a + b, 0);
      if ((j.budgetTokens > 0 && j.input + j.output >= j.budgetTokens) || (j.budgetMoney > 0 && money >= j.budgetMoney)) j.budgetHit = true;
      this.emit(j.sourceId);
    };
  }

  private async run(j: Job, p: Plan, todo: Task[]): Promise<void> {
    const s = await this.d.settings.get();
    const signal = j.ctrl.signal;
    const generic = new Set(s.sources.genericNames.map(nameKey));
    const text = todo.some((t) => t.chunk) ? await this.d.store.text(j.sourceId) : '';
    const queue = [...todo];
    const retries = s.sources.retries;
    const base = this.d.retryBaseMs ?? 1500;
    const notes = await this.notes(j.sourceId);

    const worker = async () => {
      while (queue.length && !signal.aborted && !j.budgetHit && !j.fatal) {
        const t = queue.shift() as Task;
        j.status.set(t.id, 'reading');
        this.emit(j.sourceId);
        for (let attempt = 0; ; attempt++) {
          try {
            const note = await this.readOne(j, p, t, text, generic, signal);
            await this.d.store.writeNote(j.sourceId, note);
            notes.set(t.id, note);
            j.status.set(t.id, 'read');
            j.models.set(t.id, note.modelLabel);
            j.dropped.set(t.id, note.dropped);
            j.errors.delete(t.id);
            j.doneRun++;
            break;
          } catch (err) {
            if (signal.aborted) {
              j.status.set(t.id, 'pending');
              break;
            }
            const msg = errorText(err);
            if (err instanceof FatalError || isFatal(err)) {
              j.fatal = msg;
              j.status.set(t.id, 'pending');
              break;
            }
            if (attempt >= retries) {
              j.status.set(t.id, 'failed');
              j.errors.set(t.id, msg);
              break;
            }
            await sleep(base * 2 ** attempt, signal);
          }
        }
        this.indexCache.delete(j.sourceId);
        this.emit(j.sourceId);
      }
    };
    const n = Math.max(1, Math.min(s.sources.concurrency, queue.length));
    await Promise.all(Array.from({ length: n }, worker));

    let end: SourceReadEnd = 'done';
    let message = '';
    if (signal.aborted) end = 'paused';
    else if (j.fatal) {
      end = 'error';
      message = j.fatal;
    } else if (j.budgetHit && queue.length) {
      end = 'budget';
      message = '到了这一次的预算，停下了；之后可以接着读';
    } else {
      // 卷的摘要、复核、索引
      try {
        await this.finish(j, p, s, signal);
      } catch (err) {
        if (!signal.aborted) message = `读完了，但${j.phase === 'review' ? '复核人物' : '写卷的摘要'}没成：${errorText(err)}`;
      }
      if (signal.aborted) end = 'paused';
      else {
        const failed = [...j.status.values()].filter((x) => x === 'failed').length;
        if (failed) {
          end = 'failed';
          message = `有 ${failed} 块没读成，可以单独重读`;
        }
      }
    }

    const state = await this.d.store.readState(j.sourceId);
    const failed = { ...state.failed };
    for (const [id, err] of j.errors) if (j.status.get(id) === 'failed') failed[id] = err;
    await this.d.store.writeReadState(j.sourceId, {
      until: j.until,
      failed,
      last: {
        startedAt: j.startedAt,
        finishedAt: now(),
        end,
        message,
        chunks: j.doneRun,
        input: j.input,
        output: j.output,
        costs: [...j.costs].map(([currency, amount]) => ({ currency, amount: round(amount) })),
      },
    });
    this.jobs.delete(j.sourceId);
    this.indexCache.delete(j.sourceId);
    this.emit(j.sourceId, true);
  }

  /** 读一块：调模型、核对，写成抽取结果。 */
  private async readOne(j: Job, p: Plan, t: Task, text: string, generic: Set<string>, signal: AbortSignal): Promise<SourceNote> {
    let input = 0;
    let output = 0;
    let cost: number | null = null;
    let currency: 'CNY' | 'USD' = 'CNY';
    const jobMeter = this.meter(j);
    const h = await this.d.gateway
      .forRole('reader', t.mode === 'memory' ? 'source.memory' : 'source.read', (u, c, cur) => {
        input += u.inputTokens;
        output += u.outputTokens;
        if (c !== null) cost = (cost ?? 0) + c;
        currency = cur === 'USD' ? 'USD' : 'CNY';
        jobMeter(u, c, cur);
      })
      .catch((err: unknown) => {
        throw new FatalError(errorText(err));
      });
    const book = bookOf(p.m);
    const key = `${h.endpoint.id}/${h.model}`;
    const label = `${h.endpoint.name} / ${h.model}`;
    let v: ReturnType<typeof verify>;
    if (t.mode === 'memory') {
      const r = await generateJson(this.d.gateway, h, {
        system: READER_SYSTEM,
        user: memoryPrompt(book, t.id as MemoryId),
        spec: memorySpecs[t.id as MemoryId],
        signal,
        temperature: 0.3,
      });
      if (!r.value.known) throw new FatalError(`模型说它不知道《${p.m.title}》（或者分不清是哪一部），可以在说明里写清楚是哪一部，或者换一个模型`);
      v = verify(r.value, { mode: 'memory', body: '', parts: [], generic });
    } else {
      const chunk = t.chunk as SourceChunk;
      const body = chunkBody(text, chunk);
      const parts = chunkParts(chunk, p.chapters);
      const marked = markedBody(body, parts);
      const r = await generateJson<Partial<ChunkOut>>(this.d.gateway, h, {
        system: READER_SYSTEM,
        user: t.mode === 'story' ? storyPrompt(book, parts, marked) : referencePrompt(book, marked),
        spec: (t.mode === 'story' ? chunkSpec : referenceSpec) as JsonSpec<Partial<ChunkOut>>,
        signal,
        temperature: 0.3,
      });
      v = verify(r.value, { mode: t.mode, body, parts, generic });
    }
    return SourceNote.parse({
      chunk: t.id,
      hash: t.hash,
      prompt: SOURCE_PROMPT_VERSION,
      mode: t.mode,
      model: key,
      modelLabel: label,
      createdAt: now(),
      ...v,
      usage: { input, output, cost, currency },
    });
  }

  /** 读完以后：卷的摘要、复核人物、整理索引。 */
  private async finish(j: Job, p: Plan, s: AppSettings, signal: AbortSignal): Promise<void> {
    const id = j.sourceId;
    const book = bookOf(p.m);
    // 卷的摘要（有两卷以上才写）
    const volumes = [...new Set(p.chapters.filter((c) => c.volume && !c.skip && c.role === 'story').map((c) => c.volume))];
    if (volumes.length > 1) {
      j.phase = 'volumes';
      this.emit(id, true);
      const draft = await this.merged(id, p, []);
      const sums = await this.d.store.summaries(id);
      let changed = false;
      for (const v of volumes) {
        if (signal.aborted || j.budgetHit) return;
        const chs = p.chapters.filter((c) => c.volume === v && !c.skip && c.role === 'story').map((c) => ({ title: c.title, summary: draft.chapters[c.id] ?? '' }));
        if (!chs.some((c) => c.summary)) continue;
        const hash = sha(JSON.stringify(chs));
        if (sums.volumes[v]?.hash === hash) continue;
        const h = await this.d.gateway.forRole('reader', 'source.volume', this.meter(j));
        const r = await generateJson(this.d.gateway, h, { system: READER_SYSTEM, user: volumePrompt(book, v, chs), spec: volumeSpec, signal, temperature: 0.4 });
        sums.volumes[v] = { hash, text: r.value.summary.trim().slice(0, 3000), model: `${h.endpoint.name} / ${h.model}` };
        changed = true;
      }
      if (changed) await this.d.store.writeSummaries(id, sums);
    }
    // 复核人物
    if (s.sources.review && p.m.kind !== 'name' && !signal.aborted && !j.budgetHit) {
      const auto = await this.merged(id, p, []);
      const review = await this.d.store.review(id);
      if (auto.people.length >= 2 && review?.basis !== peopleBasis(auto)) {
        j.phase = 'review';
        this.emit(id, true);
        await this.runReview(id, p, auto, this.meter(j), signal);
      }
    }
    if (signal.aborted) return;
    j.phase = 'index';
    this.emit(id, true);
    this.indexCache.delete(id);
    await this.index(id);
  }

  /** 让 AI 复核人物名单，结果照着做（并、拆），写进 review.json。 */
  private async runReview(
    id: string,
    p: Plan,
    auto: ReturnType<typeof mergeNotes>,
    meter: Meter | undefined,
    signal?: AbortSignal,
  ): Promise<void> {
    const titles = new Map(p.chapters.map((c) => [c.id, c.title]));
    const list = auto.people.slice(0, REVIEW_MAX).map((x) => ({
      name: x.name,
      aliases: x.aliases,
      mentions: x.mentions,
      range: x.first.chapter ? (x.first.chapter === x.last.chapter ? `在「${titles.get(x.first.chapter) ?? ''}」` : `从「${titles.get(x.first.chapter) ?? ''}」到「${titles.get(x.last.chapter) ?? ''}」`) : '',
      line: (x.facts[0]?.text ?? '').slice(0, 60),
    }));
    const h = await this.d.gateway.forRole('reader', 'source.review', meter);
    const r = await generateJson(this.d.gateway, h, { system: READER_SYSTEM, user: reviewPrompt(bookOf(p.m), list), spec: reviewSpec, signal, temperature: 0.2 });
    // 引擎核对：名字必须在名单里
    const owner = new Map<string, string>();
    for (const x of auto.people) for (const n of [x.name, ...x.aliases]) owner.set(nameKey(n), x.id);
    const items: { op: SourcePeopleOp; reason: string }[] = [];
    for (const m of r.value.merges) {
      const names = m.names.filter((n) => owner.has(nameKey(n)));
      const ids = new Set(names.map((n) => owner.get(nameKey(n))));
      if (ids.size >= 2) items.push({ op: { type: 'merge', names: names.slice(0, 20) }, reason: m.reason.slice(0, 200) });
    }
    for (const sp of r.value.splits) {
      const pid = owner.get(nameKey(sp.person));
      const person = auto.people.find((x) => x.id === pid);
      if (!person) continue;
      const all = [person.name, ...person.aliases].map(nameKey);
      const names = sp.names.filter((n) => owner.get(nameKey(n)) === pid);
      if (!names.length || names.length >= all.length) continue;
      items.push({ op: { type: 'split', names: names.slice(0, 50) }, reason: sp.reason.slice(0, 200) });
    }
    await this.d.store.writeReview(id, { basis: peopleBasis(auto), model: `${h.endpoint.name} / ${h.model}`, createdAt: now(), items });
    this.indexCache.delete(id);
  }

  // ───────────── 索引 ─────────────

  /** 合并（不写文件）。ops 不给就用复核和手动修改。 */
  private async merged(id: string, p: Plan, ops?: SourcePeopleOp[]): Promise<ReturnType<typeof mergeNotes>> {
    const s = await this.d.settings.get();
    const { notes, memory, chunks } = this.usable(p);
    const sums = await this.d.store.summaries(id);
    return mergeNotes({
      chapters: p.chapters,
      chunks,
      notes,
      memory,
      generic: s.sources.genericNames,
      ops: ops ?? (await this.ops(id)),
      volumes: Object.fromEntries(Object.entries(sums.volumes).map(([k, v]) => [k, v.text])),
    });
  }

  /** 能用的抽取结果：和现在的块对得上的。 */
  private usable(p: Plan): { notes: Map<string, SourceNote>; memory: SourceNote[]; chunks: SourceChunk[] } {
    const notes = new Map<string, SourceNote>();
    const memory: SourceNote[] = [];
    const chunks: SourceChunk[] = [];
    for (const t of p.tasks) {
      const n = p.notes.get(t.id);
      if (!this.valid(t, n)) continue;
      if (t.chunk) {
        notes.set(t.id, n);
        chunks.push(t.chunk);
      } else memory.push(n);
    }
    return { notes, memory, chunks };
  }

  private async ops(id: string): Promise<SourcePeopleOp[]> {
    const [review, edits] = await Promise.all([this.d.store.review(id), this.d.store.edits(id)]);
    return [...(review?.items.map((i) => i.op) ?? []), ...edits.ops];
  }

  /** 原作索引：输入没变就用存好的，变了重建。 */
  async index(id: string): Promise<SourceIndex> {
    const hit = this.indexCache.get(id);
    if (hit) return hit;
    let b = this.building.get(id);
    if (!b) {
      b = (async () => {
        const s = await this.d.settings.get();
        const p = await this.plan(id);
        const { notes, memory } = this.usable(p);
        const [ops, sums] = await Promise.all([this.ops(id), this.d.store.summaries(id)]);
        const basis = sha(
          JSON.stringify([
            SOURCE_PROMPT_VERSION,
            MERGE_VERSION,
            chaptersHash(p.chapters),
            [...notes.values(), ...memory].map((n) => `${n.chunk}@${n.createdAt}`),
            ops,
            s.sources.genericNames,
            Object.values(sums.volumes).map((v) => v.hash),
          ]),
        ).slice(0, 24);
        const saved = await this.d.store.index(id);
        if (saved?.basis === basis) {
          this.indexCache.set(id, saved);
          return saved;
        }
        const merged = await this.merged(id, p, ops);
        const idx: SourceIndex = { formatVersion: 1, basis, builtAt: now(), ...merged };
        await this.d.store.writeIndex(id, idx);
        this.indexCache.set(id, idx);
        return idx;
      })().finally(() => this.building.delete(id));
      this.building.set(id, b);
    }
    return b;
  }

  async indexView(id: string): Promise<SourceIndexView> {
    const [idx, p, review, edits] = await Promise.all([this.index(id), this.plan(id), this.d.store.review(id), this.d.store.edits(id)]);
    const auto = review ? await this.merged(id, p, []) : null;
    const chapters = p.chapters
      .filter((c) => !c.skip)
      .map((c) => ({ id: c.id, title: c.title, volume: c.volume, summary: idx.chapters[c.id] ?? '' }));
    const volumes = [...new Set(p.chapters.filter((c) => !c.skip && c.volume).map((c) => c.volume))].map((name) => ({ name, summary: idx.volumes[name] ?? '' }));
    return {
      sourceId: id,
      builtAt: idx.builtAt,
      notes: idx.notes,
      total: p.tasks.length,
      memory: p.m.kind === 'name',
      people: idx.people.map((x) => ({
        id: x.id,
        name: x.name,
        aliases: x.aliases,
        mentions: x.mentions,
        first: x.first,
        last: x.last,
        line: x.facts[0]?.text ?? '',
        facts: x.facts.length,
        quotes: x.quotes.length,
        edited: x.edited,
      })),
      places: idx.places,
      terms: idx.terms,
      events: idx.events,
      chapters,
      volumes,
      review: review
        ? {
            at: review.createdAt,
            merges: review.items.filter((i) => i.op.type === 'merge').length,
            splits: review.items.filter((i) => i.op.type === 'split').length,
            stale: !!auto && review.basis !== peopleBasis(auto),
            items: review.items,
          }
        : null,
      edits: edits.ops,
      nameless: idx.nameless,
    };
  }

  async person(id: string, personId: string): Promise<SourcePersonDetail> {
    const idx = await this.index(id);
    const p = idx.people.find((x) => x.id === personId);
    if (!p) throw new Error('没有这个人物（可能刚合并或拆开过）');
    return p;
  }

  async editPeople(id: string, edit: SourcePeopleEdit): Promise<SourceIndexView> {
    const e = await this.d.store.edits(id);
    if (edit.type === 'undo') e.ops.pop();
    else if (edit.type === 'reset') e.ops = [];
    else e.ops.push(edit);
    await this.d.store.writeEdits(id, e);
    this.indexCache.delete(id);
    return this.indexView(id);
  }

  async review(id: string): Promise<SourceIndexView> {
    if (this.jobs.has(id)) throw new Error('这部原作正在读，读完会自动复核');
    const p = await this.plan(id);
    const auto = await this.merged(id, p, []);
    if (auto.people.length < 2) throw new Error('人物太少，不用复核');
    await this.runReview(id, p, auto, undefined);
    return this.indexView(id);
  }
}

/** 人物名单的哈希（名字和称呼）：变了就该再复核。 */
function peopleBasis(m: ReturnType<typeof mergeNotes>): string {
  return sha(JSON.stringify(m.people.slice(0, REVIEW_MAX).map((x) => [x.name, ...x.aliases].map(nameKey).sort()))).slice(0, 24);
}

function isFatal(err: unknown): boolean {
  return err instanceof ProviderError && !err.retryable && (err.status === 401 || err.status === 403 || err.status === 404);
}

function errorText(err: unknown): string {
  return (err as Error)?.message ?? String(err);
}

const add = (a: Range, b: Range): Range => [a[0] + b[0], a[1] + b[1]];
const round = (x: number) => Math.round(x * 10_000) / 10_000;

const sleep = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    const t = setTimeout(resolve, ms);
    signal.addEventListener(
      'abort',
      () => {
        clearTimeout(t);
        resolve();
      },
      { once: true },
    );
  });
