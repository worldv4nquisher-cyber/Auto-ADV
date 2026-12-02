import {
  type AppSettings,
  Character,
  FORMAT_VERSION,
  type FanficInfo,
  type IndexEvent,
  GENESIS_DEPS,
  GENESIS_STEPS,
  type GenesisOptions,
  genesisSteps,
  type GenesisStepId,
  type GenesisStepState,
  Location,
  LoreEntry,
  migrateGenesisOptions,
  type PlotGraph,
  presetPrompt,
  StoryOpening,
  stopSteps,
  StyleGuide,
  WorldBrief,
  WorldManifest,
  type WizardStopId,
  WIZARD_STOPS,
} from '@auto-adv/schema';
import type { CreateWorldParams, GenesisChunk } from '../api.ts';
import type { FanficMaterial } from '../fanfic/prompts.ts';
import { fanficSection } from '../fanfic/prompts.ts';
import type { FanficService } from '../fanfic/service.ts';
import type { ModelGateway, ModelHandle } from '../llm/gateway.ts';
import { inWorld } from '../llm/scope.ts';
import { generateJson, stripThinking } from '../llm/structured.ts';
import type { EntityKind } from '../world/edit.ts';
import { carryCanon } from '../world/canon.ts';
import { allLocked, applyLocks, type FixedItem, fixedItems, getAt, isLockedPath } from '../world/locks.ts';
import { matchByName, renderCharacter, renderLocation } from '../world/render.ts';
import type { WorldData, WorldStore } from '../world/store.ts';
import { shortId } from '../util.ts';
import {
  addPrompt,
  briefPrompt,
  CHARACTER_FIELDS,
  CHARACTER_MODEL_FIELDS,
  castPrompt,
  characterPrompt,
  fieldPrompt,
  GENESIS_SYSTEM,
  LOCATION_FIELDS,
  LOCATION_MODEL_FIELDS,
  LORE_FIELDS,
  LORE_MODEL_FIELDS,
  locationPrompt,
  locationsPrompt,
  loreEntryPrompt,
  lorePrompt,
  openingPrompt,
  fixedScenesText,
  plotPrompt,
  type SeedInput,
  locationRange,
  loreRange,
  otherCount,
  worldviewPrompt,
} from './prompts.ts';
import { checkGraphOut, type GraphOut, graphSpec } from './graph.ts';
import { prefillWorld } from './prefill.ts';
import { applyAssist, assistPrompt, checkAssistOp, type PlotAssistOp, type PlotAssistResult, specOf } from './plotassist.ts';
import {
  idAllocator,
  keepPlan,
  mergeKept,
  pruneCharacterRefs,
  pruneLocationRefs,
  remapCharacterIds,
  remapLocationIds,
  sameNameIds,
  toCharacter,
  toLocation,
  toLore,
} from './convert.ts';
import type { KeepPlan } from './prompts.ts';
import { namesOf, stampInputs } from './inputs.ts';
import {
  briefSpec,
  castRerollSpec,
  castSpec,
  characterSpec,
  locationSpec,
  locationsRerollSpec,
  locationsSpec,
  loreEntrySpec,
  loreRerollSpec,
  loreSpec,
  openingSpec,
  type CharacterOut,
  type LocationOut,
  type LoreEntryOut,
} from './specs.ts';

type Emit = (chunk: GenesisChunk) => void;

interface StepContext {
  worldId: string;
  data: WorldData;
  seed: SeedInput;
  handle: ModelHandle;
  signal: AbortSignal;
  progress: (chars: number) => void;
  /** 这次重抽附的一句说明（只给点了重抽的那几步）。 */
  note?: string;
  /** 同人世界：这一步提示词里多的"原作"一段（23.5）。 */
  fanfic?: string;
  /** 沿原作走：交给剧情图那一步的原作事件（按编号）。 */
  followEvents?: IndexEvent[];
}

/**
 * 同人世界：主角的选法换成"更多世界选项"里的写法，后面的步骤照常认。
 * 原作角色当主角时不填主角的名字：这个角色由「原作」这一步写（定位锁住），不先占一个空的主角。
 */
function fanficOptions(o: GenesisOptions, f: FanficInfo): GenesisOptions {
  const p = f.protagonist;
  const { protagonistName: _n, protagonistGender: _g, protagonistDescription: _d, ...rest } = o.cast;
  const cast =
    p.kind === 'none'
      ? { ...rest, protagonist: 'none' as const }
      : p.kind === 'canon'
        ? { ...rest, protagonist: 'fixed' as const }
        : {
            ...o.cast,
            protagonist: 'fixed' as const,
            ...(p.name.trim() ? { protagonistName: p.name.trim() } : {}),
            ...(p.description.trim() ? { protagonistDescription: p.description.trim() } : {}),
          };
  return { ...o, cast };
}

/** 同人世界的提示词后面接上"原作"一段。 */
const withFanfic = (prompt: string, c: Pick<StepContext, 'fanfic'>) => (c.fanfic ? `${prompt}\n\n${c.fanfic}` : prompt);

/**
 * 同人世界里原作来的实体（如果……、沿原作走）：角色、地点、设定集这几步把它们当作整个定了的原样留下，
 * 它们归「原作」那一步管（锁没锁都一样）。平行世界里按实际的锁来：没锁的字段按新设定重写。
 */
function pinCanon<T extends { _meta: { locked: string[]; origin?: string; canon?: { source: string } } }>(list: readonly T[], f: FanficInfo | undefined): T[] {
  if (!f || f.entry === 'parallel') return [...list];
  return list.map((x) => (x._meta.origin && x._meta.canon?.source === f.source.id ? { ...x, _meta: { ...x._meta, locked: ['*'] } } : x));
}

/** 跑哪些步骤（20.4）：不给就是续跑没完成的。 */
export interface GenesisRunOptions {
  /** 从这一步起，连同所有下游一起重新生成。 */
  from?: GenesisStepId;
  /** 只生成这几步（下游不动，之后会标过期；手动建的世界里依赖的步骤没跑过也行，有内容就行）。 */
  steps?: GenesisStepId[];
  /** 附给这几步的一句说明（"反派再狠一点"）。 */
  note?: string;
  /** 向导：等你看的步骤算看过了，接着往下生成（20.3「继续」）。 */
  confirm?: boolean;
  /** 向导：剩下的一口气生成完，不再停。 */
  finish?: boolean;
}

/** 只重写一个实体时推送的进度。 */
export type RewriteChunk = { type: 'progress'; chars: number };

const STEP_IDS = GENESIS_STEPS.map((s) => s.id);

/** 简报这一步模型写的字段，和它们在哪块内容里、锁的路径。 */
const BRIEF_OUT = [
  ['title', '世界名', 'manifest', 'title'],
  ['logline', '一句话简介', 'manifest', 'logline'],
  ['genre', '题材', 'brief', 'genre'],
  ['tone', '基调', 'brief', 'tone'],
  ['era', '时代', 'brief', 'era'],
  ['themes', '主题', 'brief', 'themes'],
  ['proseStyle', '文风', 'style', 'prose.description'],
  ['artStyle', '画风', 'style', 'art.prompt'],
  ['artNegative', '画面里要避免的', 'style', 'art.negative'],
  ['musicStyle', '音乐风格', 'style', 'music.description'],
] as const;

function isAbort(err: unknown, signal: AbortSignal): boolean {
  return signal.aborted || (err as { aborted?: boolean })?.aborted === true || (err as Error)?.name === 'AbortError';
}

/** 某一步以及所有直接或间接依赖它的步骤。 */
export function downstreamOf(step: GenesisStepId): Set<GenesisStepId> {
  const out = new Set<GenesisStepId>([step]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const id of STEP_IDS) {
      if (!out.has(id) && GENESIS_DEPS[id].some((d) => out.has(d))) {
        out.add(id);
        grew = true;
      }
    }
  }
  return out;
}

/** 创世管线：按依赖图执行各步骤，能并行的并行；每步的结果立即落盘，中断后可以续跑。 */
export class GenesisRunner {
  private readonly store: WorldStore;
  private readonly gateway: ModelGateway;
  private readonly settings: () => Promise<AppSettings>;
  private readonly running = new Map<string, { controller: AbortController; done: Promise<unknown> }>();

  /** 同人世界（23.5）：引擎建好原作库以后才有，所以按需取。 */
  private readonly fanfic: () => FanficService | undefined;

  constructor(store: WorldStore, gateway: ModelGateway, settings: () => Promise<AppSettings>, fanfic: () => FanficService | undefined = () => undefined) {
    this.store = store;
    this.gateway = gateway;
    this.settings = settings;
    this.fanfic = fanfic;
  }

  private fanficService(): FanficService {
    const f = this.fanfic();
    if (!f) throw new Error('同人世界要用原作库，这里没有');
    return f;
  }

  /** 这一步用的模型（20.2）：世界里选的，再是设置里这一步的默认，都没有用「创世」职责。 */
  private async handleFor(step: GenesisStepId, tag: string, o: GenesisOptions): Promise<ModelHandle> {
    const s = await this.settings();
    const route = o.models[step] ?? s.genesis.models[step];
    return route ? this.gateway.forRoute(route, 'worldgen', tag) : this.gateway.forRole('worldgen', tag);
  }

  /** 这一步的附加要求：世界里写了用世界的，没写用设置里的。 */
  private async stepNote(step: GenesisStepId, o: GenesisOptions): Promise<string | undefined> {
    const own = o.notes[step];
    if (own !== undefined && own.trim()) return own.trim();
    return (await this.settings()).genesis.notes[step]?.trim() || undefined;
  }

  /** 只重写、加一个实体时的"原作"一段（同人世界）：这是哪部原作的同人、原作前情。 */
  private async fanficContext(data: WorldData): Promise<{ fanfic?: string }> {
    const f = data.manifest.fanfic;
    if (!f) return {};
    const m = await this.fanficService().material(data);
    return { fanfic: fanficSection(f, 'canon', { ...m, story: data.canon ?? '' }) };
  }

  isRunning(worldId: string): boolean {
    return this.running.has(worldId);
  }

  /** 停止某个世界的创世并等它收尾。 */
  async stop(worldId: string): Promise<void> {
    const job = this.running.get(worldId);
    if (!job) return;
    job.controller.abort();
    await job.done.catch(() => {});
  }

  abortAll(): void {
    for (const job of this.running.values()) job.controller.abort();
  }

  /**
   * 新建世界（20.2、20.3）。选项里填了的内容（简报和风格的字段、指定的角色和地点）先写进世界并锁住；
   * 一键和向导接着跑管线，手动的不调模型，直接是一个能编辑的空世界。
   */
  async create(p: CreateWorldParams, emit: Emit, signal: AbortSignal): Promise<WorldManifest> {
    const s = await this.settings();
    const now = new Date().toISOString();
    const title = p.title?.trim();
    const mode = p.mode ?? s.genesis.mode;
    // 同人世界（23.5）：先把选的整理好（原作没读、主角不在人物表里在这里就报错）
    const fanfic = p.fanfic ? await this.fanficService().prepare(p.fanfic) : undefined;
    if (fanfic && mode === 'manual') throw Object.assign(new Error('同人世界要用模型读原作、写人物，不能手动建：选一键或者向导'), { code: 'invalid' });
    let options = migrateGenesisOptions({ ...(p.options ?? {}), ...(title ? { title } : {}) });
    // 再按格式整理一遍：字段的顺序和以后读出来的一样，不然世界设置一保存，输入哈希就变了，「原作」「简报」平白算成过期
    if (fanfic) options = migrateGenesisOptions(fanficOptions(options, fanfic));
    // 「原作」这个停靠点只有同人世界有
    const stops =
      mode === 'wizard'
        ? (p.stops ?? s.genesis.stops).filter((x) => WIZARD_STOPS.some((w) => w.id === x) && (fanfic || x !== 'canon'))
        : undefined;
    const manifest = WorldManifest.parse({
      formatVersion: FORMAT_VERSION,
      id: shortId('w'),
      title: title || '新世界',
      status: mode === 'manual' ? 'ready' : 'generating',
      createdAt: now,
      updatedAt: now,
      genesis: {
        seed: p.seed.trim(),
        preset: p.preset,
        // 题材方向存下来：预设之后改了、删了，重抽简报还是按建世界时的
        ...(presetPrompt(p.preset, s.presets) ? { presetPrompt: presetPrompt(p.preset, s.presets) } : {}),
        options,
        steps: Object.fromEntries(genesisSteps(!!fanfic).map(({ id }) => [id, { status: 'pending' }])),
        mode,
        ...(stops ? { stops } : {}),
      },
      ...(fanfic ? { fanfic } : {}),
      // 手动建的世界：填了世界名就锁住
      ...(mode === 'manual' && title ? { locked: ['title'] } : {}),
    });
    await this.store.create(manifest);
    await prefillWorld(this.store, manifest.id, options, now);
    emit({ type: 'world', worldId: manifest.id });
    if (mode === 'manual') return this.store.updateManifest(manifest.id, (m) => m);
    return this.run(manifest.id, {}, emit, signal);
  }

  /** 续跑没完成的步骤；给了 from 则把这一步和它的下游都重置后重新生成，给了 steps 只重新生成这几步。 */
  run(worldId: string, opts: GenesisRunOptions, emit: Emit, outer: AbortSignal): Promise<WorldManifest> {
    return this.exclusive(worldId, outer, (signal) => this.execute(worldId, opts, emit, signal));
  }

  /** 独占一个世界做一件事（创世、重写一个实体）：这期间不能编辑，也不能再开一次。 */
  private async exclusive<T>(worldId: string, outer: AbortSignal, fn: (signal: AbortSignal) => Promise<T>): Promise<T> {
    if (this.running.has(worldId)) throw Object.assign(new Error('这个世界正在生成中'), { code: 'busy' });
    const controller = new AbortController();
    const onAbort = () => controller.abort();
    if (outer.aborted) controller.abort();
    outer.addEventListener('abort', onAbort);
    // 这期间的调用都记在这个世界名下（20.8）
    const done = inWorld(worldId, () => fn(controller.signal));
    this.running.set(worldId, { controller, done });
    try {
      return await done;
    } finally {
      this.running.delete(worldId);
      outer.removeEventListener('abort', onAbort);
    }
  }

  private async execute(worldId: string, opts: GenesisRunOptions, emit: Emit, signal: AbortSignal): Promise<WorldManifest> {
    const reset = opts.from ? downstreamOf(opts.from) : new Set<GenesisStepId>(opts.steps ?? []);
    const noted = new Set<GenesisStepId>(opts.steps ?? (opts.from ? [opts.from] : []));
    // 给了 steps 只跑这几步（向导里重抽一步、手动世界里让 AI 写一块），别的没完成的不顺带跑
    const only = opts.steps && !opts.from ? new Set<GenesisStepId>(opts.steps) : null;
    const before = await this.store.load(worldId);
    const manual = before.manifest.genesis.mode === 'manual';
    const fanfic = before.manifest.fanfic;
    // 这个世界有的步骤：普通世界没有「原作」（当作已经做完）
    const stepIds = genesisSteps(!!fanfic).map((x) => x.id);
    let material: FanficMaterial | null = null;
    // 向导只在世界还没建好时停：建好以后再重抽某一步，直接写完
    const wizard =
      before.manifest.genesis.mode === 'wizard' && before.manifest.status !== 'ready' && !opts.finish
        ? stopSteps((before.manifest.genesis.stops ?? []) as WizardStopId[])
        : new Set<GenesisStepId>();
    // 向导按停靠点的顺序给你看：设定集不依赖剧情图，但停在剧情图的时候不先写设定集（不然它会跟着剧情图一起停）
    const stopOf = (id: GenesisStepId) => WIZARD_STOPS.findIndex((x) => (x.steps as readonly string[]).includes(id));
    const waitsForStop = (id: GenesisStepId, status: (x: GenesisStepId) => string | undefined) =>
      [...wizard].some((o) => stopOf(o) < stopOf(id) && status(o) !== 'done');
    let manifest = await this.store.updateManifest(worldId, (m) => {
      const steps = { ...m.genesis.steps };
      for (const id of stepIds) {
        const st = steps[id];
        // 「继续」「剩下的一口气生成完」：看过了
        if (st?.status === 'review' && (opts.confirm || opts.finish) && !reset.has(id)) {
          steps[id] = { ...st, status: 'done' };
          continue;
        }
        // 上次运行中途退出（崩溃或关闭）的步骤，状态还停在 running
        if (!st || reset.has(id) || st.status === 'running' || st.status === 'failed') steps[id] = { status: 'pending' };
      }
      const genesis = { ...m.genesis, steps, ...(opts.finish ? { stops: [] } : {}) };
      return { ...m, status: manual ? m.status : 'generating', genesis };
    });
    for (const id of stepIds) emit({ type: 'step', step: id, state: manifest.genesis.steps[id] as GenesisStepState });

    const failed = new Set<GenesisStepId>();
    const setState = async (step: GenesisStepId, state: GenesisStepState) => {
      const s = { ...state, updatedAt: new Date().toISOString() };
      manifest = await this.store.updateManifest(worldId, (m) => ({
        ...m,
        genesis: { ...m.genesis, steps: { ...m.genesis.steps, [step]: s } },
      }));
      emit({ type: 'step', step, state: s });
    };

    const ran = new Set<GenesisStepId>();
    while (!signal.aborted) {
      const status = (id: GenesisStepId) => (!stepIds.includes(id) ? 'done' : manifest.genesis.steps[id]?.status);
      const runnable = stepIds.filter((id) => {
        if (failed.has(id)) return false;
        if (only) {
          // 只跑给的这几步：它们之间按依赖的顺序，依赖的别的步骤有内容就行（提示词里缺了会说）
          return only.has(id) && !ran.has(id) && GENESIS_DEPS[id].every((d) => !only.has(d) || ran.has(d));
        }
        return (
          status(id) !== 'done' &&
          status(id) !== 'review' &&
          GENESIS_DEPS[id].every((d) => status(d) === 'done') &&
          !waitsForStop(id, status)
        );
      });
      if (!runnable.length) break;
      // 同一批的步骤都基于同一份快照：它们的依赖都已完成
      const data = await this.store.load(worldId);
      await Promise.all(
        runnable.map(async (step) => {
          await setState(step, { status: 'running' });
          ran.add(step);
          try {
            const options = migrateGenesisOptions(data.manifest.genesis.options);
            const handle = await this.handleFor(step, `genesis.${step}`, options);
            const stepNote = await this.stepNote(step, options);
            const seed: SeedInput = {
              seed: data.manifest.genesis.seed,
              preset: data.manifest.genesis.preset,
              presetPrompt: data.manifest.genesis.presetPrompt,
              options: { ...options, ...(stepNote ? { stepNote } : {}) },
            };
            if (fanfic && step !== 'canon' && !material) material = await this.fanficService().material(data);
            const used = await this.runStep(step, {
              worldId,
              data,
              seed,
              handle,
              signal,
              progress: (chars) => emit({ type: 'progress', step, chars }),
              ...(opts.note?.trim() && noted.has(step) ? { note: opts.note.trim() } : {}),
              ...(fanfic && material && step !== 'canon' ? { fanfic: fanficSection(fanfic, step, { ...material, story: data.canon ?? '' }) } : {}),
              ...(fanfic?.entry === 'follow' && material?.events.length ? { followEvents: material.events } : {}),
            });
            if (used !== false) {
              const label = `${handle.endpoint.name} / ${handle.model}`;
              await this.store.updateManifest(worldId, (m) =>
                m.models.includes(label) ? m : { ...m, models: [...m.models, label] },
              );
            }
            // 记下这一步读到的上游内容，之后上游改了能看出来（20.4"过期"）；向导停在这一步就等你看。
            // 内容按这一步读到的，名字按写完以后的
            const names = namesOf(await this.store.load(worldId));
            await setState(step, { status: wizard.has(step) ? 'review' : 'done', ...stampInputs(data, step, names) });
          } catch (err) {
            if (isAbort(err, signal)) {
              await setState(step, { status: 'pending' });
              return;
            }
            failed.add(step);
            await setState(step, { status: 'failed', error: (err as Error).message || String(err) });
          }
        }),
      );
    }

    const allDone = stepIds.every((id) => manifest.genesis.steps[id]?.status === 'done');
    return this.store.updateManifest(worldId, (m) => ({
      ...m,
      // 手动建的世界一直是能编辑、能玩的（能开哪种周目由检查决定）
      status: manual ? m.status : allDone ? 'ready' : failed.size ? 'failed' : 'generating',
    }));
  }

  // ───────────── 各步骤 ─────────────
  // 每一步都按锁定规则写（20.4）：锁住的内容作为"已经定了"交给模型，模型写回来以后再把锁住的字段盖回去。
  // 返回 false 表示全锁了、没有调模型。

  private runStep(step: GenesisStepId, c: StepContext): Promise<boolean | void> {
    switch (step) {
      case 'canon':
        return this.fanficService().canonStep({
          worldId: c.worldId,
          data: c.data,
          options: c.seed.options,
          handle: c.handle,
          signal: c.signal,
          progress: c.progress,
          ...(c.note ? { note: c.note } : {}),
        });
      case 'brief':
        return this.brief(c);
      case 'worldview':
        return this.worldview(c);
      case 'cast':
        return this.cast(c);
      case 'locations':
        return this.locations(c);
      case 'plot':
        return this.plot(c);
      case 'lore':
        return this.lore(c);
      case 'opening':
        return this.opening(c);
    }
  }

  private async brief(c: StepContext): Promise<boolean> {
    const m = c.data.manifest;
    const old = c.data.brief;
    const oldStyle = c.data.style;
    const fixedTitle = (c.seed.options as { title?: string }).title?.trim();
    const lockOf = (part: string, path: string) =>
      part === 'manifest'
        ? m.locked.includes(path) || (path === 'logline' && !!old && isLockedPath(old._meta.locked, 'logline'))
        : isLockedPath((part === 'brief' ? old : oldStyle)?._meta.locked ?? [], path);
    const valueOf = (part: string, path: string): unknown => {
      if (part === 'manifest') return path === 'title' ? m.title : m.logline;
      const src = (part === 'brief' ? old : oldStyle) as Record<string, unknown> | null;
      return path.split('.').reduce<unknown>((x, k) => (x && typeof x === 'object' ? (x as Record<string, unknown>)[k] : undefined), src);
    };
    const fixed: FixedItem[] = [];
    if (fixedTitle && !lockOf('manifest', 'title')) fixed.push({ label: '世界名', value: fixedTitle });
    let all = true;
    for (const [, label, part, path] of BRIEF_OUT) {
      const hasOld = part === 'manifest' || (part === 'brief' ? !!old : !!oldStyle);
      if (hasOld && lockOf(part, path)) {
        const v = valueOf(part, path);
        const text = Array.isArray(v) ? v.join('、') : String(v ?? '').trim();
        if (text) fixed.push({ label, value: text });
      } else all = false;
    }
    if (all) return false;
    const { value } = await generateJson(this.gateway, c.handle, {
      system: GENESIS_SYSTEM,
      user: withFanfic(briefPrompt(c.seed, fixed, c.note), c),
      spec: briefSpec,
      signal: c.signal,
      onProgress: c.progress,
    });
    // 模型不写的（分级、篇幅、默认模式、人称、例句）：重抽时留着原来的
    const brief: WorldBrief = {
      formatVersion: FORMAT_VERSION,
      genre: value.genre,
      tone: value.tone,
      logline: value.logline,
      era: value.era,
      themes: value.themes,
      rating: old?.rating ?? c.seed.options.brief.rating ?? 'teen',
      length: old?.length ?? c.seed.options.brief.length ?? 'endless',
      defaultMode: old?.defaultMode ?? c.seed.options.brief.defaultMode ?? 'chat',
      language: old?.language ?? 'zh-CN',
      _meta: { locked: old?._meta.locked ?? [], generatedBy: c.handle.model },
    };
    await this.store.writeBrief(c.worldId, applyLocks(brief, old, old?._meta.locked ?? []));
    const style: StyleGuide = {
      formatVersion: FORMAT_VERSION,
      prose: {
        pov: oldStyle?.prose.pov ?? 'second',
        description: value.proseStyle,
        samples: oldStyle?.prose.samples ?? [],
        ...(oldStyle?.prose.profile ? { profile: oldStyle.prose.profile } : {}),
      },
      art: { prompt: value.artStyle.trim(), negative: value.artNegative.trim() },
      music: { description: value.musicStyle.trim() },
      // 从原作学来的文风（同人世界）：锁住的还算原作的
      _meta: { locked: oldStyle?._meta.locked ?? [], ...carryCanon(oldStyle?._meta, oldStyle?._meta.locked ?? []) },
    };
    await this.store.writeStyle(c.worldId, applyLocks(style, oldStyle, oldStyle?._meta.locked ?? []));
    await this.store.updateManifest(c.worldId, (x) => ({
      ...x,
      title: x.locked.includes('title') ? x.title : fixedTitle || value.title,
      logline: x.locked.includes('logline') ? x.logline : value.logline,
    }));
    return true;
  }

  private async worldview(c: StepContext): Promise<boolean> {
    // 世界观整篇锁
    if (c.data.manifest.locked.includes('worldview') && c.data.worldview.trim()) return false;
    let chars = 0;
    const result = await this.gateway.run(
      c.handle,
      {
        messages: [
          { role: 'system', content: GENESIS_SYSTEM },
          { role: 'user', content: withFanfic(worldviewPrompt(c.data, c.seed.options, c.note), c) },
        ],
      },
      {
        signal: c.signal,
        onText: (d) => {
          chars += d.length;
          c.progress(chars);
        },
      },
    );
    const text = stripThinking(result.text).trim();
    if (text.length < 50) throw new Error('模型返回的世界观太短，请重试');
    await this.store.writeWorldview(c.worldId, text);
    // 同人世界（不是平行世界）：世界观按原作写的，标成原作，出处和原作前情一样
    const fan = c.data.manifest.fanfic;
    if (fan && fan.entry !== 'parallel') {
      await this.store.updateManifest(c.worldId, (m) =>
        m.fanfic ? { ...m, fanfic: { ...m.fanfic, parts: { ...m.fanfic.parts, worldview: { origin: 'canon', refs: m.fanfic.parts.canon?.refs ?? [] } } } } : m,
      );
    }
    return true;
  }

  private async cast(c: StepContext): Promise<boolean> {
    const old = c.data.characters;
    const none = c.seed.options.cast.protagonist === 'none';
    const fan = c.data.manifest.fanfic;
    const pinned = pinCanon(old, fan);
    // 同人世界：原作角色都算上，「角色数量」是另加的原创角色；主角是原作角色时不另算
    const canonCount = fan ? old.filter((x) => x._meta.origin && x._meta.canon?.source === fan.source.id).length : 0;
    const n = fan ? canonCount + Math.max(0, Math.min(12, c.seed.options.cast.count ?? 0)) : otherCount(c.seed.options);
    const lead = none || fan?.protagonist.kind === 'canon' ? 0 : 1;
    const total = Math.max(n + lead, pinned.filter((x) => x._meta.locked.length).length);
    const plan = keepPlan(pinned, CHARACTER_FIELDS(old), CHARACTER_MODEL_FIELDS, [total, total]);
    const keptCount = plan.full.length + plan.partial.length;
    const allocate = idAllocator('char', [...old.map((x) => x.id), ...(await this.store.historyIds(c.worldId, 'character'))]);
    const outs = new Map<string, CharacterOut>();
    let fresh: CharacterOut[] = [];
    const called = !keptCount || plan.partial.length > 0 || plan.fresh[0] > 0;
    if (called) {
      const { value } = await generateJson(this.gateway, c.handle, {
        system: GENESIS_SYSTEM,
        user: withFanfic(castPrompt(c.data, c.seed.options, keptCount ? { ...plan, total } : undefined, c.note), c),
        spec: keptCount ? castRerollSpec : castSpec,
        signal: c.signal,
        onProgress: c.progress,
      });
      fresh = keptCount ? splitKept(plan, old, value.characters, (o) => o.name, outs) : value.characters;
    }
    // 名字对照（关系按名字找）：留下的、新写的都算，新写的先占好 id
    const keptBase = keptOf(plan, old);
    const freshIds = fresh.map(() => allocate());
    const named = [
      ...keptBase.map((x) => ({ id: x.id, name: renamed(x, outs.get(x.id)?.name), aliases: x.aliases })),
      ...fresh.map((x, i) => ({ id: freshIds[i] as string, name: x.name, aliases: x.aliases })),
    ];
    const kept = keptBase.map((x) => {
      const o = outs.get(x.id);
      return o ? applyLocks(toCharacter(o, x.id, named, c.handle.model, x), x, x._meta.locked) : x;
    });
    const created = fresh.map((x, i) => toCharacter(x, freshIds[i] as string, named, c.handle.model));
    let list = [...kept, ...created];
    if (!list.length) throw new Error('模型没有给出任何角色');

    // 恰好一个主角，排在第一个；锁住了定位的不改。选了"没有固定主角"的，模型写的主角改成普通角色
    const keptIds = new Set(kept.map((x) => x.id));
    const roleLocked = (x: Character) => keptIds.has(x.id) && isLockedPath(x._meta.locked, 'role');
    if (none) {
      for (const x of list) if (x.role === 'protagonist' && !roleLocked(x)) x.role = 'npc';
    } else {
      const wanted = c.seed.options.cast.protagonistName?.trim();
      const protagonist =
        list.find((x) => x.role === 'protagonist' && roleLocked(x)) ??
        (wanted ? list.find((x) => x.name === wanted) : undefined) ??
        list.find((x) => x.role === 'protagonist') ??
        list.find((x) => !roleLocked(x)) ??
        (list[0] as Character);
      for (const x of list) if (x !== protagonist && x.role === 'protagonist' && !roleLocked(x)) x.role = 'npc';
      if (!roleLocked(protagonist)) protagonist.role = 'protagonist';
      if (wanted && !keptIds.has(protagonist.id)) protagonist.name = wanted;
      list = [protagonist, ...list.filter((x) => x !== protagonist)];
    }
    list = remapCharacterIds(list, sameNameIds(created, old.filter((x) => !keptIds.has(x.id))));
    await this.store.writeCharacters(c.worldId, pruneCharacterRefs(list));
    return called;
  }

  private async locations(c: StepContext): Promise<boolean> {
    const old = c.data.locations;
    const plan = keepPlan(pinCanon(old, c.data.manifest.fanfic), LOCATION_FIELDS(old), LOCATION_MODEL_FIELDS, locationRange(c.seed.options));
    const keptCount = plan.full.length + plan.partial.length;
    const allocate = idAllocator('loc', [...old.map((x) => x.id), ...(await this.store.historyIds(c.worldId, 'location'))]);
    const outs = new Map<string, LocationOut>();
    let fresh: LocationOut[] = [];
    const called = !keptCount || plan.partial.length > 0 || plan.fresh[1] > 0;
    if (called) {
      const { value } = await generateJson(this.gateway, c.handle, {
        system: GENESIS_SYSTEM,
        user: withFanfic(locationsPrompt(c.data, c.seed.options, keptCount ? plan : undefined, c.note), c),
        spec: keptCount ? locationsRerollSpec : locationsSpec,
        signal: c.signal,
        onProgress: c.progress,
      });
      fresh = keptCount ? splitKept(plan, old, value.locations, (o) => o.name, outs) : value.locations;
    }
    const keptBase = keptOf(plan, old);
    const freshIds = fresh.map(() => allocate());
    const named = [
      ...keptBase.map((x) => ({ id: x.id, name: renamed(x, outs.get(x.id)?.name) })),
      ...fresh.map((x, i) => ({ id: freshIds[i] as string, name: x.name })),
    ];
    const kept = keptBase.map((x) => {
      const o = outs.get(x.id);
      return o ? applyLocks(toLocation(o, x.id, named, c.handle.model, x), x, x._meta.locked) : x;
    });
    const created = fresh.map((x, i) => toLocation(x, freshIds[i] as string, named, c.handle.model));
    if (!kept.length && !created.length) throw new Error('模型没有给出任何地点');
    const keptIds = new Set(kept.map((x) => x.id));
    const list = remapLocationIds([...kept, ...created], sameNameIds(created, old.filter((x) => !keptIds.has(x.id))));
    await this.store.writeLocations(c.worldId, pruneLocationRefs(list));
    return called;
  }

  private async lore(c: StepContext): Promise<boolean> {
    const old = c.data.lore;
    const range = loreRange(c.seed.options);
    // 选了 0 条：不要设定集（锁住的留下）
    const pinned = pinCanon(old, c.data.manifest.fanfic);
    if (range[1] === 0) {
      const keep = new Set(pinned.filter((x) => x._meta.locked.length).map((x) => x.id));
      await this.store.writeLore(c.worldId, old.filter((x) => keep.has(x.id)));
      return false;
    }
    const plan = keepPlan(pinned, LORE_FIELDS, LORE_MODEL_FIELDS, range);
    const keptCount = plan.full.length + plan.partial.length;
    const allocate = idAllocator('lore', [...old.map((x) => x.id), ...(await this.store.historyIds(c.worldId, 'lore'))]);
    const outs = new Map<string, LoreEntryOut>();
    let fresh: LoreEntryOut[] = [];
    const called = !keptCount || plan.partial.length > 0 || plan.fresh[1] > 0;
    if (called) {
      const { value } = await generateJson(this.gateway, c.handle, {
        system: GENESIS_SYSTEM,
        user: withFanfic(lorePrompt(c.data, c.seed.options, keptCount ? plan : undefined, c.note), c),
        spec: keptCount ? loreRerollSpec : loreSpec,
        signal: c.signal,
        onProgress: c.progress,
      });
      fresh = keptCount ? splitKept(plan, old, value.entries, (o) => o.title, outs) : value.entries;
    }
    const kept = keptOf(plan, old).map((x) => {
      const o = outs.get(x.id);
      return o ? applyLocks(toLore(o, x.id, c.handle.model, x), x, x._meta.locked) : x;
    });
    const created = fresh.map((x) => toLore(x, allocate(), c.handle.model));
    await this.store.writeLore(c.worldId, [...kept, ...created]);
    return called;
  }

  /** 剧情图和数值：结构检查不过时把问题反馈给模型重写（最多重写 2 次）。整张锁住的不重写；数值表锁住时只能用已有的数值。 */
  /**
   * 剧情图和数值：结构检查不过时把问题反馈给模型重写（最多重写 2 次）。整张锁住的不重写；
   * 锁住的幕 id 不变、锁住的字段盖回去，它们的出口指向的幕也要写出来（20.4、21.3）；
   * 数值表锁住了、或者有锁住的幕（条件里可能用到）时，只能用已有的数值。
   */
  private async plot(c: StepContext): Promise<boolean> {
    const old = c.data.graph;
    if (old && old._meta.locked.includes('*')) return false;
    const fixed = (old?.scenes ?? []).filter((s) => s._meta?.locked.length);
    const fixedById = new Map(fixed.map((s) => [s.id, s]));
    // 锁住的出口（或者整幕锁住）指向的、自己没锁的幕：id 要保留
    const need = [
      ...new Set(
        fixed
          .filter((s) => isLockedPath(s._meta?.locked ?? [], 'exits'))
          .flatMap((s) => s.exits.map((e) => e.to))
          .filter((to) => !fixedById.has(to)),
      ),
    ];
    // 选项里选了不用数值：数值表当作定了的空表
    const noVariables = c.seed.options.plot.variables === false;
    const fixedVariables = noVariables || c.data.manifest.locked.includes('variables') || fixed.length > 0;
    const data: WorldData = noVariables ? { ...c.data, variables: [] } : c.data;
    const merge = (g: PlotGraph): PlotGraph => {
      if (!fixed.length) return g;
      const scenes = g.scenes.map((s) => {
        const f = fixedById.get(s.id);
        return f ? { ...applyLocks(s, f, f._meta?.locked ?? []), _meta: f._meta } : s;
      });
      for (const f of fixed) if (!scenes.some((s) => s.id === f.id)) scenes.push(f);
      return { ...g, scenes, start: old && fixedById.has(old.start) ? old.start : g.start };
    };
    const ctx = {
      world: data,
      ...(fixedVariables ? { variables: data.variables } : {}),
      ...(fixed.length ? { keep: new Set([...fixedById.keys(), ...need]), merge } : {}),
    };
    const { value } = await generateJson(this.gateway, c.handle, {
      system: GENESIS_SYSTEM,
      user: withFanfic(plotPrompt(data, c.seed.options, fixedVariables, c.note, fixedScenesText(c.data, fixed, need)), c),
      spec: graphSpec,
      signal: c.signal,
      onProgress: c.progress,
      validate: (v) => checkGraphOut(v, ctx).problem,
    });
    const { graph, variables } = checkGraphOut(value, ctx);
    graph._meta = { locked: old?._meta.locked ?? [], generatedBy: c.handle.model };
    const fan = c.data.manifest.fanfic;
    if (fan && c.followEvents?.length) markCanonScenes(graph, value.scenes, c.followEvents, fan.source.id, c.handle.model);
    // 选项里定了推进方式就用它（剧情图里锁住了的除外）
    const control = c.seed.options.plot.control;
    if (old && isLockedPath(old._meta.locked, 'control')) graph.control = old.control;
    else if (control) graph.control = control;
    if (!fixedVariables) await this.store.writeVariables(c.worldId, variables);
    else if (noVariables && !c.data.manifest.locked.includes('variables')) await this.store.writeVariables(c.worldId, []);
    await this.store.writePlot(c.worldId, graph);
    // 换掉的幕原来的手写剧本不能接到同 id 的新幕上：删掉（进历史）
    for (const s of old?.scenes ?? []) {
      if (fixedById.has(s.id) || c.data.scripts[s.id] === undefined) continue;
      await this.store.deleteScript(c.worldId, s.script ?? `${s.id}.adv`);
    }
    return true;
  }

  private async opening(c: StepContext): Promise<boolean> {
    const old = c.data.opening;
    const locked = old?._meta.locked ?? [];
    if (old && locked.includes('*')) return false;
    const fields = old ? openingFixed(c.data, old, locked) : [];
    const { value } = await generateJson(this.gateway, c.handle, {
      system: GENESIS_SYSTEM,
      user: withFanfic(openingPrompt(c.data, c.seed.options, fields, c.note), c),
      spec: openingSpec,
      signal: c.signal,
      onProgress: c.progress,
    });
    const protagonist = c.data.characters.find((x) => x.role === 'protagonist');
    const others = c.data.characters.filter((x) => x !== protagonist);
    // 选项里定了开场地点和在场角色就用它们（20.2）
    const want = c.seed.options.opening;
    const wantLoc = want.location?.trim() ? matchByName(want.location, c.data.locations) : undefined;
    const wantPresent = (want.present ?? []).flatMap((n) => matchByName(n, others)?.id ?? []);
    const location = wantLoc ?? matchByName(value.location, c.data.locations) ?? c.data.locations[0];
    const present = [...new Set([...wantPresent, ...(wantPresent.length ? [] : value.present.flatMap((n) => matchByName(n, others)?.id ?? []))])];
    const lines: StoryOpening['lines'] = [];
    for (const line of value.lines) {
      const who = matchByName(line.speaker, others);
      if (!who) continue;
      lines.push({ characterId: who.id, text: line.text });
      if (!present.includes(who.id)) present.push(who.id);
    }
    if (!present.length && others[0]) present.push(others[0].id);
    const fresh: StoryOpening = {
      formatVersion: FORMAT_VERSION,
      ...(location ? { locationId: location.id } : {}),
      presentCharacterIds: present,
      narration: value.narration,
      lines,
      _meta: { locked, generatedBy: c.handle.model },
    };
    await this.store.writeOpening(c.worldId, applyLocks(fresh, old, locked));
    return true;
  }

  // ───────────── 只重写一个实体（20.4"一个实体"） ─────────────

  /**
   * 只重写一个角色、地点或设定条目：世界的其余部分作为上下文，id 不变，锁住的字段原样保留。
   * 重写之前的版本进历史。这期间这个世界不能编辑。
   */
  rewriteEntity(
    worldId: string,
    p: { kind: EntityKind; id: string; note?: string },
    emit: (c: RewriteChunk) => void,
    outer: AbortSignal,
  ): Promise<void> {
    return this.exclusive(worldId, outer, async (signal) => {
      const data = await this.store.load(worldId);
      const step = ({ character: 'cast', location: 'locations', lore: 'lore' } as const)[p.kind];
      const handle = await this.handleFor(step, `rewrite.${p.kind}`, migrateGenesisOptions(data.manifest.genesis.options));
      const fan = await this.fanficContext(data);
      const common = { system: GENESIS_SYSTEM, signal, onProgress: (chars: number) => emit({ type: 'progress', chars }) };
      const model = handle.model;
      if (p.kind === 'character') {
        const base = data.characters.find((x) => x.id === p.id);
        if (!base) throw new Error('要重写的角色不存在');
        if (allLocked(base._meta.locked, CHARACTER_MODEL_FIELDS)) throw Object.assign(new Error('这个角色整个锁住了，先解锁再重抽'), { code: 'invalid' });
        const fixed = fixedItems(base, base._meta.locked, CHARACTER_FIELDS(data.characters));
        const { value } = await generateJson(this.gateway, handle, { ...common, user: withFanfic(characterPrompt(data, base, fixed, p.note), fan), spec: characterSpec });
        const next = applyLocks(toCharacter(value, base.id, data.characters, model, base), base, base._meta.locked);
        // 主角还是主角；别人不能变成主角
        if (!isLockedPath(base._meta.locked, 'role')) next.role = base.role === 'protagonist' ? 'protagonist' : next.role === 'protagonist' ? 'npc' : next.role;
        await this.store.writeCharacter(worldId, pruneCharacterRefs([...data.characters.filter((x) => x.id !== base.id), next]).at(-1) as Character);
      } else if (p.kind === 'location') {
        const base = data.locations.find((x) => x.id === p.id);
        if (!base) throw new Error('要重写的地点不存在');
        if (allLocked(base._meta.locked, LOCATION_MODEL_FIELDS)) throw Object.assign(new Error('这个地点整个锁住了，先解锁再重抽'), { code: 'invalid' });
        const fixed = fixedItems(base, base._meta.locked, LOCATION_FIELDS(data.locations));
        const { value } = await generateJson(this.gateway, handle, { ...common, user: withFanfic(locationPrompt(data, base, fixed, p.note), fan), spec: locationSpec });
        await this.store.writeLocation(worldId, applyLocks(toLocation(value, base.id, data.locations, model, base), base, base._meta.locked));
      } else {
        const base = data.lore.find((x) => x.id === p.id);
        if (!base) throw new Error('要重写的设定条目不存在');
        if (allLocked(base._meta.locked, LORE_MODEL_FIELDS)) throw Object.assign(new Error('这条设定整个锁住了，先解锁再重抽'), { code: 'invalid' });
        const fixed = fixedItems(base, base._meta.locked, LORE_FIELDS);
        const { value } = await generateJson(this.gateway, handle, { ...common, user: withFanfic(loreEntryPrompt(data, base, fixed, p.note), fan), spec: loreEntrySpec });
        await this.store.writeLoreEntry(worldId, applyLocks(toLore(value, base.id, model, base), base, base._meta.locked));
      }
      const label = `${handle.endpoint.name} / ${handle.model}`;
      await this.store.updateManifest(worldId, (m) => (m.models.includes(label) ? m : { ...m, models: [...m.models, label] }));
    });
  }

  /**
   * 让 AI 加一个角色、地点或设定条目（20.3"手动"）：世界里已有的当上下文，写一个新的，分配新 id（不用历史里出现过的），写进世界。
   * 模型写的不加锁。返回新的 id。
   */
  addEntity(worldId: string, p: { kind: EntityKind; note?: string }, emit: (c: RewriteChunk) => void, outer: AbortSignal): Promise<string> {
    return this.exclusive(worldId, outer, async (signal) => {
      const data = await this.store.load(worldId);
      const step = ({ character: 'cast', location: 'locations', lore: 'lore' } as const)[p.kind];
      const options = migrateGenesisOptions(data.manifest.genesis.options);
      const handle = await this.handleFor(step, `add.${p.kind}`, options);
      const stepNote = await this.stepNote(step, options);
      const note = [p.note?.trim(), stepNote].filter(Boolean).join('；');
      const fan = await this.fanficContext(data);
      const common = { system: GENESIS_SYSTEM, signal, onProgress: (chars: number) => emit({ type: 'progress', chars }), user: withFanfic(addPrompt(data, p.kind, note), fan) };
      const model = handle.model;
      let id: string;
      if (p.kind === 'character') {
        id = idAllocator('char', [...data.characters.map((x) => x.id), ...(await this.store.historyIds(worldId, 'character'))])();
        const { value } = await generateJson(this.gateway, handle, { ...common, spec: characterSpec });
        const next = toCharacter(value, id, data.characters, model);
        if (next.role === 'protagonist' && data.characters.some((x) => x.role === 'protagonist')) next.role = 'npc';
        await this.store.writeCharacter(worldId, pruneCharacterRefs([...data.characters, next]).at(-1) as Character);
      } else if (p.kind === 'location') {
        id = idAllocator('loc', [...data.locations.map((x) => x.id), ...(await this.store.historyIds(worldId, 'location'))])();
        const { value } = await generateJson(this.gateway, handle, { ...common, spec: locationSpec });
        await this.store.writeLocation(worldId, pruneLocationRefs([...data.locations, toLocation(value, id, data.locations, model)]).at(-1) as Location);
      } else {
        id = idAllocator('lore', [...data.lore.map((x) => x.id), ...(await this.store.historyIds(worldId, 'lore'))])();
        const { value } = await generateJson(this.gateway, handle, { ...common, spec: loreEntrySpec });
        await this.store.writeLoreEntry(worldId, toLore(value, id, model));
      }
      const label = `${handle.endpoint.name} / ${handle.model}`;
      await this.store.updateManifest(worldId, (m) => (m.models.includes(label) ? m : { ...m, models: [...m.models, label] }));
      return id;
    });
  }

  /**
   * 剧情图编辑器里的「AI 帮忙」（20.6）：重写一幕、插一幕、加一条支线。改的是编辑器里的草稿，
   * 返回改好的草稿，不保存。结构检查在改到的幕上有新错误时反馈给模型重写。
   */
  async plotAssist(
    worldId: string,
    p: { graph: PlotGraph; scripts?: Record<string, string>; op: PlotAssistOp; note?: string },
    emit: (c: RewriteChunk) => void,
    signal: AbortSignal,
  ): Promise<PlotAssistResult> {
    checkAssistOp(p.graph, p.op);
    const data = await this.store.load(worldId);
    const scripts = p.scripts ?? data.scripts;
    const handle = await this.handleFor('plot', 'rewrite.plot', migrateGenesisOptions(data.manifest.genesis.options));
    const { value } = await generateJson(this.gateway, handle, {
      system: GENESIS_SYSTEM,
      user: assistPrompt(data, p.graph, p.op, p.note, scripts),
      spec: specOf(p.op),
      signal,
      onProgress: (chars) => emit({ type: 'progress', chars }),
      validate: (v) => applyAssist(data, p.graph, scripts, p.op, v as never).problem,
    });
    const { problem: _problem, ...result } = applyAssist(data, p.graph, scripts, p.op, value as never);
    return result;
  }

  /** 只重写一个字段，返回新的文字（不保存，由界面放进表单）。draft 是表单里现在的内容。 */
  async rewriteField(
    worldId: string,
    p: { key: string; path: string; data?: unknown; note?: string },
    emit: (c: RewriteChunk) => void,
    signal: AbortSignal,
  ): Promise<string> {
    const [kind, id] = p.key.split(':') as [string, string | undefined];
    const label = REWRITE_FIELDS[kind]?.[p.path];
    if (!label) throw Object.assign(new Error('这一项不能单独重写'), { code: 'invalid' });
    const data = await this.store.load(worldId);
    let context = '';
    let current: unknown;
    switch (kind) {
      case 'character': {
        const saved = data.characters.find((x) => x.id === id);
        const c = draftOf(Character, p.data && { ...(p.data as object), id: id || 'char_new' }, saved);
        if (!c) throw new Error('要重写的角色不存在');
        const others = data.characters.filter((x) => x.id !== c.id);
        context = `# 其他角色\n${others.map((x) => renderCharacter(x, 'short')).join('\n') || '（没有）'}\n\n# 这个角色\n${renderCharacter(c)}`;
        current = getAt(c, p.path);
        break;
      }
      case 'location': {
        const l = draftOf(Location, p.data && { ...(p.data as object), id: id || 'loc_new' }, data.locations.find((x) => x.id === id));
        if (!l) throw new Error('要重写的地点不存在');
        context = `# 地点\n${data.locations.filter((x) => x.id !== l.id).map((x) => renderLocation(x, 'short')).join('\n')}\n\n# 这个地点\n${renderLocation(l)}`;
        current = l.description;
        break;
      }
      case 'lore': {
        const e = draftOf(LoreEntry, p.data && { ...(p.data as object), id: id || 'lore_new' }, data.lore.find((x) => x.id === id));
        if (!e) throw new Error('要重写的设定条目不存在');
        context = `# 这条设定\n## ${e.title}\n${e.content}`;
        current = e.content;
        break;
      }
      case 'opening': {
        const o = draftOf(StoryOpening, p.data, data.opening);
        context = `# 角色\n${data.characters.map((x) => renderCharacter(x, 'short')).join('\n')}\n\n# 地点\n${data.locations.map((x) => renderLocation(x)).join('\n')}`;
        current = o?.narration ?? '';
        break;
      }
      case 'style': {
        const st = draftOf(StyleGuide, p.data, data.style);
        context = `# 风格\n文风：${st?.prose.description ?? ''}\n画风：${st?.art.prompt ?? ''}\n音乐：${st?.music.description ?? ''}`;
        current = st ? getAt(st, p.path) : '';
        break;
      }
      case 'manifest': {
        const d = (p.data ?? {}) as { title?: string; logline?: string };
        context = `# 世界\n世界名：${d.title ?? data.manifest.title}`;
        current = d.logline ?? data.manifest.logline;
        break;
      }
    }
    const handle = await this.gateway.forRole('worldgen', `rewrite.field`);
    let chars = 0;
    const result = await this.gateway.run(
      handle,
      {
        messages: [
          { role: 'system', content: GENESIS_SYSTEM },
          { role: 'user', content: fieldPrompt(data, context, label, String(current ?? ''), p.note) },
        ],
      },
      {
        signal,
        onText: (d) => {
          chars += d.length;
          emit({ type: 'progress', chars });
        },
      },
    );
    const text = cleanText(result.text);
    if (!text) throw new Error('模型没有写出内容，请重试');
    return text;
  }
}

/** 能单独重写的字段（长文本）：内容类型 → 字段路径 → 给模型看的名称（20.4"一个字段"）。 */
export const REWRITE_FIELDS: Record<string, Record<string, string>> = {
  character: {
    summary: '一句话介绍（20～40 字）',
    'appearance.text': '外貌与衣着',
    'appearance.imagePrompt': '画立绘用的外貌描述（给图像模型看：发型和发色、瞳色、身材、服装和配饰，不写性格、动作和背景）',
    'speech.style': '说话方式',
    background: '经历',
  },
  location: { description: '描述（这里的样子、氛围、常见的人和事）' },
  lore: { content: '正文' },
  opening: { narration: '开场叙述（按风格里的叙述人称指代主角，默认第二人称「你」）' },
  style: { 'prose.description': '文风', 'art.prompt': '画风（给图像模型看）', 'music.description': '音乐风格' },
  manifest: { logline: '一句话简介' },
};

/** 表单里的内容按 schema 补全；读不懂就用存着的。 */
function draftOf<T>(schema: { safeParse: (v: unknown) => { success: boolean; data?: T } }, draft: unknown, saved: T | undefined | null): T | null {
  if (draft !== undefined) {
    const r = schema.safeParse(draft);
    if (r.success) return r.data as T;
  }
  return saved ?? null;
}

/** 去掉模型常加的引号和标签。 */
function cleanText(s: string): string {
  let t = stripThinking(s).trim();
  t = t.replace(/^(?:新的)?(?:内容|版本)[:：]\s*/, '');
  const pairs: [string, string][] = [['「', '」'], ['“', '”'], ['"', '"'], ['『', '』']];
  for (const [a, b] of pairs) if (t.startsWith(a) && t.endsWith(b) && t.length > 2) t = t.slice(1, -1).trim();
  return t;
}

/** 开场里锁住的字段，写成给模型看的样子。 */
function openingFixed(d: WorldData, o: StoryOpening, locked: readonly string[]): FixedItem[] {
  const name = (id: string) => d.characters.find((c) => c.id === id)?.name ?? id;
  return fixedItems(o, locked, [
    ['locationId', '开场地点（location）', (v) => d.locations.find((l) => l.id === v)?.name ?? ''],
    ['presentCharacterIds', '在场角色（present）', (v) => (v as string[]).map(name).join('、')],
    ['narration', '开场叙述（narration）'],
    ['lines', '台词（lines）', (v) => (v as StoryOpening['lines']).map((l) => `${name(l.characterId)}：${l.text}`).join(' / ')],
  ]);
}

/** 留下的实体（整个锁住的和部分锁住的），按原来的顺序。 */
/**
 * 沿原作走（23.5）：模型在幕的 canon 里写了对应的原作事件编号，这一幕就标成原作的，出处是那几件事所在的章。
 * 锁住的幕（原样留下的）不动。
 */
function markCanonScenes(graph: PlotGraph, outs: readonly GraphOut['scenes'][number][], events: readonly IndexEvent[], source: string, model: string): void {
  outs.forEach((o, i) => {
    const nums = [...new Set(o.canon.map((x) => Number(/\d+/.exec(x)?.[0] ?? Number.NaN)).filter((n) => n >= 1 && n <= events.length))];
    if (!nums.length) return;
    const same = graph.scenes[i];
    const sc = same && same.title === o.title.trim() ? same : graph.scenes.find((x) => x.title === o.title.trim());
    if (!sc || sc._meta?.locked.length) return;
    const evs = nums.map((n) => events[n - 1] as IndexEvent);
    sc._meta = {
      locked: [],
      generatedBy: model,
      origin: 'canon',
      canon: { source, id: evs.map((e) => e.id).join(','), refs: [...new Set(evs.map((e) => e.chapter).filter(Boolean))], fields: ['title', 'what'] },
    };
  });
}

function keptOf<T extends { id: string }>(plan: KeepPlan<T>, old: readonly T[]): T[] {
  const ids = new Set([...plan.full.map((x) => x.id), ...plan.partial.map((p) => p.item.id)]);
  return old.filter((x) => ids.has(x.id));
}

/**
 * 模型写回来的列表分成两部分：带 id（或者名字对得上）的是要补全的那几个，记进 outs；其余是新的，
 * 最多留计划里说的个数。
 */
function splitKept<T extends { id: string; _meta: { locked: string[] } }, O extends { id: string }>(
  plan: KeepPlan<T>,
  old: readonly T[],
  list: readonly O[],
  nameOf: (o: O) => string,
  outs: Map<string, O>,
): O[] {
  return mergeKept(plan, old as (T & { name?: string })[], list, nameOf, (o, base) => {
    outs.set(base.id, o);
    return base;
  }).fresh;
}

/** 部分锁住的实体重写以后的名字（名字没锁时模型可能改了）。 */
function renamed(x: { name: string; _meta: { locked: string[] } }, out: string | undefined): string {
  return out && !isLockedPath(x._meta.locked, 'name') ? out : x.name;
}
