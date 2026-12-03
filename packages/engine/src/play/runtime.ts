import { existsSync } from 'node:fs';
import path from 'node:path';
import {
  DEFAULT_EXPRESSIONS,
  type ExpressionDef,
  type GenesisStepId,
  type MoodDef,
  ObserverSettings,
  type Scalar,
  StorySettings,
} from '@auto-adv/schema';
import type {
  ObserverChunk,
  ObserverStatus,
  OffscreenRecord,
  OffscreenView,
  PathEvent,
  PlayBrief,
  PlayChunk,
  PlayEvent,
  PlaythroughInfo,
  PlayRef,
  PlayUsage,
  PlayView,
  SaveInfo,
  SceneState,
  Segment,
  SendParams,
  StagePos,
  StartPlaythroughParams,
  WorldProgress,
} from '../api.ts';
import { freshStamps } from '../genesis/inputs.ts';
import type { Meter, ModelGateway } from '../llm/gateway.ts';
import { inWorld } from '../llm/scope.ts';
import { generateJson, stripThinking } from '../llm/structured.ts';
import type { AdvAction } from '../plot/runner.ts';
import { AdvSession, advView, loadAdvWorld, recordCgShown, worldProgress } from '../plot/session.ts';
import { buildTimeline, DRIFT_LABELS, findStep, stageFromSegments, stepText } from '../plot/stage.ts';
import { SerialQueue, shortId } from '../util.ts';
import { matchByName } from '../world/render.ts';
import type { WorldData, WorldStore } from '../world/store.ts';
import { buildMessages, eventText, protagonistOf, sceneAt, summaryPrompt } from './context.ts';
import { runAdvBeat, runAdvDetour } from './adv.ts';
import type { CgRules, PlannedBeat } from './cg.ts';
import { extraCharacter, extraPrompt, extrasOf, extraSpec } from './extras.ts';
import { PlayDb, type PlaythroughRow, type StoredUsage } from './db.ts';
import { runBeat } from './observer/beat.ts';
import { memoryPrompt, memorySpec } from './observer/prompts.ts';
import { ObserverService, overBudget } from './observer/runner.ts';
import {
  beatsOf,
  experiencesBetween,
  foldOffscreen,
  judgeOffscreen,
  meanwhileInfo,
  meanwhileMessages,
  meanwhileSection,
  meanwhileSegments,
  type OffscreenFold,
  offscreenDue,
  offscreenEnabled,
  offscreenPrompt,
  offscreenSpec,
  offscreenView,
  pickMeanwhile,
  pickOffscreen,
  recordsOnPath,
  returningSection,
} from './offscreen.ts';
import { parseScript, ScriptStream, type ScriptOptions } from './script.ts';
import { foldState, plotProgress } from './state.ts';
import { initialValues } from '../plot/vars.ts';

type Emit = (chunk: PlayChunk) => void;
type ObserverEmit = (chunk: ObserverChunk) => void;

/** 摘要之后的原始事件超过这么多条（或这么多字）时，整理一次前情提要。 */
export const MEMORY = {
  triggerEvents: 24,
  triggerChars: 16000,
  /** 整理后保留最近这么多条原文不压缩。 */
  keepEvents: 10,
};

function preview(e: PlayEvent | undefined, max = 40): string {
  if (!e) return '';
  const t =
    e.kind === 'player'
      ? (e.text ?? '')
      : e.kind === 'scene'
        ? '（换场景）'
        : e.kind === 'directive'
          ? `（导演指令）${e.text ?? ''}`
          : e.kind === 'whisper'
            ? `（悄悄话）${e.text ?? ''}`
            : e.kind === 'choice'
              ? `▶ ${e.choice?.label ?? ''}`
              : e.kind === 'check'
                ? `检定「${e.check?.label ?? ''}」`
                : e.kind === 'drift'
                  ? `（剧情图）${DRIFT_LABELS[e.drift ?? 'pull']}${e.drift === 'detour' && e.text ? `：${e.text}` : ''}`
                : (e.segments ?? []).map((s) => (s.kind === 'line' ? `${s.name}：${s.text}` : s.text)).join(' ');
  const chars = [...t.replace(/\s+/g, ' ').trim()];
  return chars.length > max ? `${chars.slice(0, max).join('')}…` : chars.join('');
}

function openingSegments(world: WorldData): Segment[] {
  const o = world.opening;
  if (!o) return [];
  const segs: Segment[] = o.narration
    .split(/\n+/)
    .map((t) => t.trim())
    .filter(Boolean)
    .map((text) => ({ kind: 'narration', text }));
  for (const l of o.lines) {
    const c = world.characters.find((x) => x.id === l.characterId);
    segs.push({ kind: 'line', characterId: c?.id ?? null, name: c?.name ?? '？', text: l.text });
  }
  return segs;
}

export const emptyUsage = (): StoredUsage => ({ calls: 0, inputTokens: 0, outputTokens: 0, costs: {} });
/** 最近几拍平均：按记下的累计算最近最多 20 拍（中间写记忆这类后台调用也摊进去）。 */
const MARKS = 21;
/** 是不是这个周目的画面（exclusive 里返回的东西不一定是）。 */
const isViewOf = (v: unknown, ref: PlayRef): v is { playthrough: { id: string; usage: PlayUsage } } =>
  typeof v === 'object' && v !== null && 'playthrough' in v && (v as { playthrough?: { id?: unknown } }).playthrough?.id === ref.playthroughId;
const usageOf = (pt: PlaythroughRow): PlayUsage => {
  const { marks = [], ...u } = pt.data.usage ?? emptyUsage();
  const beats = u.beats ?? 0;
  let perBeat: PlayUsage['perBeat'] = null;
  const first = marks[0];
  const last = marks.at(-1);
  if (first && last && last.beats > first.beats) {
    const n = last.beats - first.beats;
    const costs: Record<string, number> = {};
    for (const [c, v] of Object.entries(last.costs)) costs[c] = (v - (first.costs[c] ?? 0)) / n;
    perBeat = { tokens: Math.round((last.tokens - first.tokens) / n), costs, window: n };
  } else if (beats > 0) {
    perBeat = {
      tokens: Math.round((u.inputTokens + u.outputTokens) / beats),
      costs: Object.fromEntries(Object.entries(u.costs).map(([c, v]) => [c, v / beats])),
      window: beats,
    };
  }
  return { ...u, beats, perBeat };
};
const settingsOf = (pt: PlaythroughRow): ObserverSettings => ObserverSettings.parse(pt.data.observer ?? {});
export const totalCost = (u: PlayUsage) => Object.values(u.costs).reduce((a, b) => a + b, 0);

/** 玩家当前控制的角色：自由对话默认是主角；观察模式只有接管时才有。 */
function controlledOf(pt: PlaythroughRow): string | null {
  if (pt.data.controlledId !== undefined) return pt.data.controlledId;
  return pt.mode === 'observer' ? null : pt.protagonistId;
}

/** 观察模式的进度推送转成自由对话的进度（重抽观察模式的一拍时用）。 */
function toPlayChunk(c: ObserverChunk): PlayChunk | null {
  if (c.type === 'seg' || c.type === 'restart') return c;
  if (c.type !== 'phase') return null;
  if (c.phase === 'memory') return { type: 'phase', phase: 'memory' };
  return { type: 'phase', phase: c.phase === 'arc' || c.phase === 'director' ? 'thinking' : 'writing' };
}

/**
 * 游玩运行时。
 * 自由对话：玩家说一句，模型回一段（合并模式）。
 * 观察模式：后台循环一拍一拍地生成（导演 → 引擎校验 → 演出），观众可以随时下指令、说悄悄话、接管角色。
 */
export class PlayService {
  private readonly store: WorldStore;
  private readonly gateway: ModelGateway;
  private readonly dbs = new Map<string, PlayDb>();
  private readonly busy = new Set<string>();
  private readonly memoryJobs = new Map<string, Promise<void>>();
  private disposed = false;
  readonly observer: ObserverService;
  /** 每次算出周目的画面后调用（素材管线据此排"马上要用"的优先级）。 */
  onView: ((worldId: string, view: PlayView) => void) | null = null;
  /** 这个世界的表情表（素材设置里的，18.5）：AI 演出时按台词前括号里的第一个词换表情。 */
  expressionTable: (worldId: string) => Promise<readonly ExpressionDef[]> = async () => DEFAULT_EXPRESSIONS;
  /** 这个世界的情绪表（导演报告 mood 用）；BGM 关掉了就是 undefined，导演不报。 */
  moodTable: (worldId: string) => Promise<readonly MoodDef[] | undefined> = async () => undefined;
  /** AI 演出时导演能不能标 CG、每幕每章最多几张（18.6）；CG 关掉了、没配图像模型就是 null。 */
  cgRules: (worldId: string) => Promise<CgRules | null> = async () => null;
  /** 导演安排好一拍（还没演出）时调用：素材管线马上开始画这一拍的 CG 和时段背景。 */
  onBeatPlanned: ((worldId: string, b: PlannedBeat) => void) | null = null;
  /** 临时人物的规则（18.5）：上不上台（剪影）、开口满几拍升级成正式角色（0 不升级）。 */
  extrasRules: (worldId: string) => Promise<{ silhouette: boolean; upgradeAfter: number }> = async () => ({ silhouette: false, upgradeAfter: 0 });
  /** 世界的内容被游玩改了（临时人物升级成了正式角色）：素材管线重算清单。 */
  onWorldChanged: ((worldId: string) => void) | null = null;
  private readonly extraJobs = new Map<string, Promise<void>>();
  /** 后台的离屏推演（25.3），每个周目同时只有一个。 */
  private readonly offscreenJobs = new Map<string, Promise<void>>();
  /** 改世界内容串行（不同周目可能同时升级同一个临时人物）。 */
  private readonly worldWrites = new Map<string, SerialQueue>();

  constructor(store: WorldStore, gateway: ModelGateway) {
    this.store = store;
    this.gateway = gateway;
    this.observer = new ObserverService(
      {
        runBeat: (ref, signal, emit) => this.autoBeat(ref, signal, emit),
        settings: (ref) => settingsOf(this.pt(ref)),
        usage: (ref) => usageOf(this.pt(ref)),
        cursor: (ref) => this.cursor(ref),
      },
      (ref) => this.status(ref),
    );
  }

  private db(worldId: string): PlayDb {
    if (this.disposed) throw new Error('引擎已关闭');
    let db = this.dbs.get(worldId);
    if (!db) {
      db = new PlayDb(path.join(this.store.dir(worldId), 'playthroughs', 'play.db'));
      this.dbs.set(worldId, db);
    }
    return db;
  }

  /** 最近玩的周目（不算试玩）；这个世界还没玩过（没有数据库）时不建数据库，直接返回 null。 */
  latest(worldId: string): PlaythroughInfo | null {
    if (!this.dbs.has(worldId) && !existsSync(path.join(this.store.dir(worldId), 'playthroughs', 'play.db'))) return null;
    const db = this.db(worldId);
    let best: PlaythroughRow | null = null;
    for (const pt of db.listPlaythroughs()) if (!pt.data.trial && (!best || pt.updatedAt > best.updatedAt)) best = pt;
    return best ? this.info(worldId, db, best) : null;
  }

  /** 主页「继续上次的故事」的简报（22.5）：只读，不像 view 那样通知素材管线预取。 */
  async brief(ref: PlayRef): Promise<PlayBrief> {
    const world = await this.store.load(ref.worldId);
    const db = this.db(ref.worldId);
    const pt = db.getPlaythrough(ref.playthroughId);
    const s = foldState(world, db.path(pt.id, pt.headId));
    const p = s.plot;
    const scenes = p?.graph.scenes ?? [];
    const sceneOf = (id: string) => scenes.find((x) => x.id === id);
    const scene = p?.scene ?? null;
    const ending = p?.ending ? sceneOf(p.ending) : undefined;
    return {
      scene: scene ? { title: scene.title || scene.id, chapter: p?.graph.chapters.find((c) => c.id === scene.chapter)?.title || null } : null,
      visited: p ? p.visited.filter((id) => !sceneOf(id)?.ending).length : 0,
      total: scenes.filter((x) => !x.ending).length,
      ending: ending ? ending.title || ending.id : null,
      location: world.locations.find((l) => l.id === s.scene.locationId)?.name ?? null,
      time: s.time,
      present: s.scene.presentCharacterIds,
      vars: p
        ? world.variables
            .filter((v) => v.visible && v.type === 'number')
            .slice(0, 4)
            .map((v) => {
              const raw = p.vars[v.id] ?? v.initial;
              return { id: v.id, label: v.label, value: typeof raw === 'number' ? raw : Number(raw) || 0, min: v.min ?? null, max: v.max ?? null };
            })
        : [],
    };
  }

  private pt(ref: PlayRef): PlaythroughRow {
    return this.db(ref.worldId).getPlaythrough(ref.playthroughId);
  }

  /** 关闭某个世界的数据库（删除世界前必须先关，Windows 上文件被占用删不掉）。 */
  async closeWorld(worldId: string): Promise<void> {
    await this.observer.haltWorld(worldId);
    await Promise.all(
      [...this.memoryJobs.entries(), ...this.offscreenJobs.entries()]
        .filter(([k]) => k.startsWith(`${worldId}/`))
        .map(([, p]) => p.catch(() => {})),
    );
    this.dbs.get(worldId)?.close();
    this.dbs.delete(worldId);
  }

  /** 立即关闭所有数据库（引擎退出时）。 */
  dispose(): void {
    this.observer.haltAll();
    this.disposed = true;
    for (const db of this.dbs.values()) db.close();
    this.dbs.clear();
  }

  /** 等待后台的记忆整理、临时人物升级和离屏推演完成（测试用）。 */
  async flush(ref: PlayRef): Promise<void> {
    await this.memoryJobs.get(this.key(ref));
    await this.extraJobs.get(this.key(ref));
    await this.offscreenJobs.get(this.key(ref));
  }

  // ───────────── 周目 ─────────────

  /** 周目列表。剩下的试玩（关掉时没删成的）在这里清掉。 */
  list(worldId: string): PlaythroughInfo[] {
    const db = this.db(worldId);
    const all = db.listPlaythroughs();
    for (const pt of all) {
      if (pt.data.trial && !this.busy.has(this.key({ worldId, playthroughId: pt.id }))) db.deletePlaythrough(pt.id);
    }
    return all.filter((pt) => !pt.data.trial).map((pt) => this.info(worldId, db, pt));
  }

  private info(worldId: string, db: PlayDb, pt: PlaythroughRow): PlaythroughInfo {
    let head: PlayEvent | undefined;
    try {
      head = db.getEvent(pt.id, pt.headId);
    } catch {
      head = undefined;
    }
    const { data: _data, ...row } = pt;
    return {
      ...row,
      worldId,
      preview: preview(head),
      controlledId: controlledOf(pt),
      observer: pt.mode === 'observer' ? settingsOf(pt) : null,
      usage: usageOf(pt),
      trial: !!pt.data.trial,
    };
  }

  async start(p: StartPlaythroughParams): Promise<PlayView> {
    const world = await this.store.load(p.worldId);
    // 试玩总是剧情 ADV
    const mode = p.trial ? 'adv' : (p.mode ?? 'chat');
    if (mode === 'adv' && world.manifest.status === 'ready') return this.startAdv(world, p);
    if (world.manifest.status !== 'ready' || !world.opening) throw new Error('这个世界还没有生成完，不能开始游玩');
    const protagonist = protagonistOf(world, null);
    let present = world.opening.presentCharacterIds;
    // 观察模式没有玩家，主角也是由 AI 扮演的在场角色
    if (mode === 'observer' && protagonist && !present.includes(protagonist.id)) present = [protagonist.id, ...present];
    const db = this.db(p.worldId);
    const now = Date.now();
    const root: PlayEvent = {
      id: shortId('ev'),
      parentId: null,
      kind: 'opening',
      createdAt: now,
      segments: openingSegments(world),
      scene: {
        locationId: world.opening.locationId ?? world.locations[0]?.id ?? null,
        presentCharacterIds: present,
      },
    };
    const pt: PlaythroughRow = {
      id: shortId('pt'),
      title: p.title?.trim() || `周目 ${db.listPlaythroughs().length + 1}`,
      mode,
      protagonistId: protagonist?.id ?? null,
      headId: root.id,
      createdAt: now,
      updatedAt: now,
      data: mode === 'observer' ? { observer: ObserverSettings.parse(p.observer ?? {}), readId: root.id } : {},
    };
    db.createPlaythrough(pt, root);
    return this.view({ worldId: p.worldId, playthroughId: pt.id });
  }

  /**
   * 剧情 ADV：按剧情图从起始幕开始。生成的世界把开场白放在树根；
   * 第一幕是手写剧本（或者没配模型）时第一拍直接演出来，交给 AI 演的第一拍由界面接着调 advNext（流式）。
   */
  private async startAdv(world: WorldData, p: StartPlaythroughParams): Promise<PlayView> {
    const ai = await this.gateway.configured('director');
    const { adv } = loadAdvWorld(world);
    const db = this.db(p.worldId);
    const session = new AdvSession(db, { ...adv, ai });
    if (p.trial) return this.startTrial(world, db, session, p.trial, ai);
    const title = p.title?.trim() || `周目 ${db.listPlaythroughs().length + 1}`;
    const protagonist = protagonistOf(world, null);
    let opening: Parameters<AdvSession['start']>[2];
    if (world.opening) {
      const segments = openingSegments(world);
      const scene: SceneState = {
        locationId: world.opening.locationId ?? world.locations[0]?.id ?? null,
        presentCharacterIds: world.opening.presentCharacterIds,
      };
      const stage = stageFromSegments(segments, {
        characters: world.characters,
        before: { bg: null, sprites: [], cg: null, bgm: null },
        scene,
        protagonistId: protagonist?.id ?? null,
        expressions: await this.expressionTable(p.worldId),
      });
      opening = { segments, stage, scene };
    }
    const id = session.start(title, protagonist?.id ?? null, opening);
    const start = adv.graph.scenes.find((s) => s.id === adv.graph.start);
    if (!ai || (start && adv.programs.has(start.id))) session.next(id);
    return this.view({ worldId: p.worldId, playthroughId: id });
  }

  /**
   * 从某一幕试玩（20.6）：树根是空的开场（地点和出场角色按这一幕），接一个跳到这一幕的事件（带改过的数值）。
   * 手写剧本的幕（或者没配模型）第一拍直接演出来，AI 演的由界面接着调 advNext。
   */
  private startTrial(
    world: WorldData,
    db: PlayDb,
    session: AdvSession,
    trial: NonNullable<StartPlaythroughParams['trial']>,
    ai: boolean,
  ): Promise<PlayView> {
    const scene = world.graph?.scenes.find((s) => s.id === trial.scene);
    if (!scene) throw new Error('剧情图里没有这一幕');
    const initial = initialValues(world.variables);
    const changes = Object.entries(trial.vars ?? {}).flatMap(([id, to]) => {
      const def = world.variables.find((v) => v.id === id);
      if (!def) throw new Error(`没有这个数值：${id}`);
      if (typeof to !== def.type) throw new Error(`数值「${def.label}」的值类型不对`);
      return initial[id] === to ? [] : [{ var: id, from: initial[id] as Scalar, to }];
    });
    const protagonist = protagonistOf(world, null);
    const id = session.start(`试玩：${scene.title || scene.id}`, protagonist?.id ?? null, {
      segments: [],
      scene: { locationId: scene.location ?? null, presentCharacterIds: scene.cast },
    });
    db.updateData(id, (d) => ({ ...d, trial: true }));
    session.jump(id, scene.id, changes);
    if (!ai || session.adv.programs.has(scene.id)) session.next(id);
    return this.view({ worldId: world.manifest.id, playthroughId: id });
  }

  /** 当前这一幕被删掉了（AdvView.lost）：跳到玩家选的一幕接着玩。 */
  advJump(ref: PlayRef, scene: string): Promise<PlayView> {
    return this.exclusive(ref, async () => {
      const world = await this.store.load(ref.worldId);
      const db = this.db(ref.worldId);
      const pt = db.getPlaythrough(ref.playthroughId);
      if (pt.mode !== 'adv') throw new Error('这个周目不是剧情 ADV 模式');
      const ai = await this.gateway.configured('director');
      const session = new AdvSession(db, { ...loadAdvWorld(world).adv, ai });
      if (session.state(pt.id).scene) throw new Error('当前这一幕还在剧情图里，不用跳');
      session.jump(pt.id, scene);
      if (!ai || session.adv.programs.has(scene)) session.next(pt.id);
      return this.view(ref);
    });
  }

  /**
   * 剧情 ADV 的一步：往下演、选一个选项，或者输入一句自由行动。
   * 手写剧本的幕不调模型；AI 演出的幕先把玩家的行动和检定写进树，再调模型演这一拍（中途失败可以"继续"重试）。
   * regenerate：重抽 AI 演的最后一拍，先退到它的上一个事件再往下演；失败时回到原来那一拍。
   */
  advAct(ref: PlayRef, action: AdvAction, emit: Emit, signal: AbortSignal, opts: { regenerate?: boolean } = {}): Promise<PlayView> {
    return this.exclusive(
      ref,
      async () => {
        const world = await this.store.load(ref.worldId);
        const db = this.db(ref.worldId);
        const pt = db.getPlaythrough(ref.playthroughId);
        if (pt.mode !== 'adv') throw new Error('这个周目不是剧情 ADV 模式');
        const ai = await this.gateway.configured('director');
        const session = new AdvSession(db, { ...loadAdvWorld(world).adv, ai });
        if (opts.regenerate) {
          const last = db.getEvent(pt.id, pt.headId);
          if (last.kind !== 'ai' || !last.plot || !last.parentId) throw new Error('只能重抽 AI 演的一拍');
          if (!ai) throw new Error('重抽要调模型，先在设置里配好模型');
          db.setHead(pt.id, last.parentId);
          try {
            return await this.advRun(ref, world, db, session, action, emit, signal);
          } catch (err) {
            db.setHead(pt.id, last.id);
            throw err;
          }
        }
        return this.advRun(ref, world, db, session, action, emit, signal);
      },
      () => emit({ type: 'phase', phase: 'memory' }),
    );
  }

  private async advRun(
    ref: PlayRef,
    world: WorldData,
    db: PlayDb,
    session: AdvSession,
    action: AdvAction,
    emit: Emit,
    signal: AbortSignal,
  ): Promise<PlayView> {
    const pt = db.getPlaythrough(ref.playthroughId);
    const r = session.act(pt.id, action);
    if (r.detour) {
      // 跑偏时选了"就这样走"：导演把这一段写成新的一幕
      const head = db.getPlaythrough(pt.id).headId;
      const events = db.path(pt.id, head);
      const draft = await runAdvDetour({
        gateway: this.gateway,
        world,
        path: events,
        protagonist: protagonistOf(world, pt.protagonistId),
        summary: db.latestSummary(
          pt.id,
          events.map((e) => e.id),
        ),
        signal,
        meter: this.meter(ref),
        emit,
      });
      signal.throwIfAborted();
      session.commit(pt.id, draft);
    }
    if (r.ai) {
      const head = db.getPlaythrough(pt.id).headId;
      const events = db.path(pt.id, head);
      const out = await runAdvBeat({
        gateway: this.gateway,
        world,
        expressions: await this.expressionTable(ref.worldId),
        moods: await this.moodTable(ref.worldId),
        cg: await this.cgRules(ref.worldId),
        onPlanned: (b) => this.onBeatPlanned?.(ref.worldId, b),
        extras: (await this.extrasRules(ref.worldId)).silhouette,
        offscreen: this.offscreenFold(world, db, pt, events),
        playthroughId: pt.id,
        path: events,
        request: r.ai,
        protagonist: protagonistOf(world, pt.protagonistId),
        summary: db.latestSummary(
          pt.id,
          events.map((e) => e.id),
        ),
        signal,
        meter: this.meter(ref),
        emit,
      });
      signal.throwIfAborted();
      session.commit(pt.id, out.draft, out.unlocks);
      this.scheduleMemory(ref);
      this.scheduleExtras(ref);
      this.scheduleOffscreen(ref);
    }
    return this.view(ref);
  }

  /** 世界的跨周目收集：结局、CG 画廊、走过的幕。 */
  async progress(worldId: string): Promise<WorldProgress | null> {
    const world = await this.store.load(worldId);
    return worldProgress(world, this.db(worldId).listUnlocks());
  }

  /** 剧情 ADV：舞台第一次显示了某张 CG。 */
  advShown(ref: PlayRef, eventId: string, cg: string): { unlocked: boolean } {
    return { unlocked: !!recordCgShown(this.db(ref.worldId), ref.playthroughId, eventId, cg) };
  }

  async delete(ref: PlayRef): Promise<void> {
    await this.observer.drop(ref);
    this.guard(ref);
    this.db(ref.worldId).deletePlaythrough(ref.playthroughId);
  }

  async view(ref: PlayRef): Promise<PlayView> {
    // 先读世界再读周目：读世界要等 IO，期间后台可能又写进了一拍
    const world = await this.store.load(ref.worldId);
    const db = this.db(ref.worldId);
    const pt = db.getPlaythrough(ref.playthroughId);
    const events = db.path(pt.id, pt.headId);
    const children = db.childrenOf(pt.id, [...new Set(events.map((e) => e.parentId))]);
    const path: PathEvent[] = events.map((e) => {
      const siblingIds = children.get(e.parentId) ?? [e.id];
      return { ...e, siblingIds, siblingIndex: Math.max(0, siblingIds.indexOf(e.id)) };
    });
    const summary = db.latestSummary(
      pt.id,
      events.map((e) => e.id),
    );
    const view: PlayView = {
      playthrough: this.info(ref.worldId, db, pt),
      path,
      scene: sceneAt(events),
      memory: summary ? { text: summary.text, coveredEvents: summary.covered } : null,
      saves: db.listSaves(pt.id),
      plot: plotProgress(foldState(world, events)),
      observer: pt.mode === 'observer' ? this.status(ref) : null,
      adv: pt.mode === 'adv' ? advView(world, events, db.listUnlocks(), { ai: await this.gateway.configured('director') }) : null,
      offscreen: this.worldView(world, db, pt, events),
    };
    try {
      this.onView?.(ref.worldId, view);
    } catch (err) {
      console.error('[engine] onView 出错：', err);
    }
    return view;
  }

  /** 当前路径上的离屏推演记录（命令行的报告和全文记录用，含驳回的部分）。 */
  offscreenRecords(ref: PlayRef): OffscreenRecord[] {
    const db = this.db(ref.worldId);
    const pt = db.getPlaythrough(ref.playthroughId);
    return recordsOnPath(db.path(pt.id, pt.headId), db.offscreenOn(pt.id, db.path(pt.id, pt.headId).map((e) => e.id)));
  }

  /** 「世界动态」（25.3）：界面单独取，观察模式读到哪算到哪。 */
  async worldDynamics(ref: PlayRef): Promise<OffscreenView | null> {
    const world = await this.store.load(ref.worldId);
    const db = this.db(ref.worldId);
    const pt = db.getPlaythrough(ref.playthroughId);
    return this.worldView(world, db, pt, db.path(pt.id, pt.headId));
  }

  /**
   * 「世界动态」（25.3）：观察模式只算到观众读到的位置（没看到的不剧透）；剧情 ADV 要在设置里打开才有；
   * 自由对话没有侧栏。没开离屏模拟的玩法也没有。
   */
  private worldView(world: WorldData, db: PlayDb, pt: PlaythroughRow, events: PlayEvent[]): OffscreenView | null {
    if (pt.mode === 'chat' || !offscreenEnabled(world.story, pt.mode)) return null;
    if (pt.mode === 'adv' && !world.story?.advWorldPanel) return null;
    let upTo: string | null = null;
    let path = events;
    if (pt.mode === 'observer') {
      const i = events.findIndex((e) => e.id === pt.data.readId);
      if (i >= 0) {
        path = events.slice(0, i + 1);
        upTo = pt.data.readId ?? null;
      }
    }
    const fold = foldOffscreen(path, db.offscreenOn(pt.id, path.map((e) => e.id)));
    return offscreenView(world, fold, sceneAt(path).presentCharacterIds, upTo);
  }

  /** 路径上的离屏推演折叠出来的状态；这种玩法没开离屏模拟时为 null。 */
  private offscreenFold(world: WorldData, db: PlayDb, pt: PlaythroughRow, events: PlayEvent[]): OffscreenFold | null {
    if (!offscreenEnabled(world.story, pt.mode)) return null;
    return foldOffscreen(events, db.offscreenOn(pt.id, events.map((e) => e.id)));
  }

  private pathEvent(db: PlayDb, pt: string, e: PlayEvent): PathEvent {
    const siblingIds = db.childrenOf(pt, [e.parentId]).get(e.parentId) ?? [e.id];
    return { ...e, siblingIds, siblingIndex: Math.max(0, siblingIds.indexOf(e.id)) };
  }

  // ───────────── 生成 ─────────────

  private key(ref: PlayRef): string {
    return `${ref.worldId}/${ref.playthroughId}`;
  }

  /** 同一个周目同时只能有一个生成任务；开始前等后台的记忆整理做完。 */
  private async exclusive<T>(ref: PlayRef, fn: () => Promise<T>, onWait?: () => void): Promise<T> {
    const key = this.key(ref);
    if (this.busy.has(key)) throw new Error('上一条回复还在生成中');
    this.busy.add(key);
    try {
      const job = this.memoryJobs.get(key);
      if (job) {
        onWait?.();
        await job;
      }
      const before = this.usageCalls(ref);
      // 这期间的调用记在这个世界名下（20.8）；观察模式自动演出的循环不经过 RPC，也在这里包上
      const out = await inWorld(ref.worldId, fn);
      // 返回的画面是这一拍记下之前做的：把用量换成记下之后的（演了几拍、每拍平均）
      if (this.markBeat(ref, before) && isViewOf(out, ref)) out.playthrough.usage = usageOf(this.pt(ref));
      return out;
    } finally {
      this.busy.delete(key);
    }
  }

  private usageCalls(ref: PlayRef): number {
    try {
      return this.pt(ref).data.usage?.calls ?? 0;
    } catch {
      return 0;
    }
  }

  /** 这次调了模型就算演了一拍：记下现在的累计，算最近几拍的平均用。记下了返回 true。 */
  private markBeat(ref: PlayRef, callsBefore: number): boolean {
    let marked = false;
    try {
      this.db(ref.worldId).updateData(ref.playthroughId, (d) => {
        const u = d.usage ?? emptyUsage();
        if (u.calls <= callsBefore) return d;
        marked = true;
        const beats = (u.beats ?? 0) + 1;
        const marks = [...(u.marks ?? []), { beats, tokens: u.inputTokens + u.outputTokens, costs: { ...u.costs } }].slice(-MARKS);
        return { ...d, usage: { ...u, beats, marks } };
      });
    } catch (err) {
      console.error('[engine] 记录这一拍的用量失败：', err);
      marked = false;
    }
    return marked;
  }

  /** 每次模型调用后累计这个周目的用量（预算按它算）。 */
  private meter(ref: PlayRef): Meter {
    return (usage, cost, currency) => {
      try {
        this.db(ref.worldId).updateData(ref.playthroughId, (d) => {
          const u = d.usage ?? emptyUsage();
          const costs = { ...u.costs };
          if (cost !== null) costs[currency] = (costs[currency] ?? 0) + cost;
          return {
            ...d,
            usage: {
              ...u,
              calls: u.calls + 1,
              inputTokens: u.inputTokens + usage.inputTokens,
              outputTokens: u.outputTokens + usage.outputTokens,
              costs,
            },
          };
        });
      } catch (err) {
        console.error('[engine] 记录用量失败：', err);
      }
    };
  }

  /** 玩家发言（或空输入"继续"），然后生成回复。观察模式下需要先接管一个角色。 */
  send(p: SendParams, emit: Emit, signal: AbortSignal): Promise<PlayView> {
    return this.exclusive(
      p,
      async () => {
        const db = this.db(p.worldId);
        const pt = db.getPlaythrough(p.playthroughId);
        const controlled = controlledOf(pt);
        if (pt.mode === 'adv') throw new Error('剧情 ADV 模式请用选项推进，或者在 AI 演出的幕里输入行动');
        if (pt.mode === 'observer' && !controlled) throw new Error('观察模式下请先接管一个角色，或者给导演下指令');
        let parentId = p.parentId ?? pt.headId;
        db.getEvent(pt.id, parentId);
        const text = p.text.trim();
        if (text) {
          const ev: PlayEvent = { id: shortId('ev'), parentId, kind: 'player', createdAt: Date.now(), text };
          if (controlled) ev.characterId = controlled;
          db.insertEvent(pt.id, ev);
          db.setHead(pt.id, ev.id);
          emit({ type: 'player', event: { ...ev, siblingIds: [ev.id], siblingIndex: 0 } });
          parentId = ev.id;
        }
        const reply = await this.reply(p, parentId, emit, signal);
        // 接管期间自己演的部分，观众当然都看过了
        if (pt.mode === 'observer') db.updateData(pt.id, (d) => ({ ...d, readId: reply.id }));
        return this.view(p);
      },
      () => emit({ type: 'phase', phase: 'memory' }),
    );
  }

  /** 重抽一条回复：在同一个父节点下生成新的分支。观察模式的一拍会重新走一遍导演和演出。 */
  async regenerate(ref: PlayRef, eventId: string, emit: Emit, signal: AbortSignal): Promise<PlayView> {
    const db = this.db(ref.worldId);
    const ev = db.getEvent(ref.playthroughId, eventId);
    if (ev.kind !== 'ai' || !ev.parentId) throw new Error('只能重抽角色的回复');
    const parentId = ev.parentId;
    if (!ev.beat) {
      return this.exclusive(
        ref,
        async () => {
          await this.reply(ref, parentId, emit, signal);
          return this.view(ref);
        },
        () => emit({ type: 'phase', phase: 'memory' }),
      );
    }
    await this.observer.halt(ref);
    return this.exclusive(
      ref,
      async () => {
        await this.generateBeat(ref, parentId, signal, (c) => {
          this.observer.emit(ref, c);
          const pc = toPlayChunk(c);
          if (pc) emit(pc);
        });
        return this.view(ref);
      },
      () => emit({ type: 'phase', phase: 'memory' }),
    );
  }

  private async reply(ref: PlayRef, parentId: string, emit: Emit, signal: AbortSignal): Promise<PlayEvent> {
    const db = this.db(ref.worldId);
    const pt = db.getPlaythrough(ref.playthroughId);
    const world = await this.store.load(ref.worldId);
    const protagonist = protagonistOf(world, controlledOf(pt) ?? pt.protagonistId);
    const events = db.path(pt.id, parentId);
    const scene = sceneAt(events);
    const summary = db.latestSummary(
      pt.id,
      events.map((e) => e.id),
    );
    const from = summary ? events.findIndex((e) => e.id === summary.eventId) + 1 : 0;
    const fold = this.offscreenFold(world, db, pt, events);
    const messages = buildMessages({
      world,
      protagonist,
      scene,
      memory: summary?.text ?? null,
      history: events.slice(from),
      offscreen: fold
        ? [meanwhileSection(world, fold, scene), returningSection(world, fold, scene.presentCharacterIds)].filter(Boolean).join('\n\n')
        : '',
    });

    const opts: ScriptOptions = {
      cast: world.characters.filter((c) => c.id !== protagonist?.id),
      protagonist,
    };
    let stream = new ScriptStream(opts);
    const h = await this.gateway.forRole('actor', 'play.reply', this.meter(ref));
    emit({ type: 'phase', phase: 'thinking' });
    let writing = false;
    const result = await this.gateway.run(
      h,
      { messages },
      {
        signal,
        onText: (delta) => {
          if (!writing) {
            writing = true;
            emit({ type: 'phase', phase: 'writing' });
          }
          for (const c of stream.push(delta)) emit({ type: 'seg', ...c });
        },
        onRestart: () => {
          stream = new ScriptStream(opts);
          emit({ type: 'restart' });
        },
      },
    );
    let segments = stream.finish();
    if (!segments.length) segments = parseScript(stripThinking(result.text), opts);
    if (!segments.length) throw new Error('模型没有返回内容，请重试');

    // 有不在场的角色开口了：视为登场
    const joined = segments.flatMap((s) =>
      s.kind === 'line' && s.characterId && !scene.presentCharacterIds.includes(s.characterId) ? [s.characterId] : [],
    );
    const ev: PlayEvent = {
      id: shortId('ev'),
      parentId,
      kind: 'ai',
      createdAt: Date.now(),
      segments,
      callId: h.lastCallId(),
    };
    if (joined.length) {
      ev.scene = { ...scene, presentCharacterIds: [...new Set([...scene.presentCharacterIds, ...joined])] };
    }
    db.insertEvent(pt.id, ev);
    db.setHead(pt.id, ev.id);
    this.scheduleMemory(ref);
    this.scheduleOffscreen(ref);
    return ev;
  }

  // ───────────── 观察模式 ─────────────

  /** 在 parentId 后面生成一拍并设为当前位置。调用方负责加锁。 */
  private async generateBeat(ref: PlayRef, parentId: string, signal: AbortSignal, emit: ObserverEmit): Promise<PlayEvent> {
    const db = this.db(ref.worldId);
    const pt = db.getPlaythrough(ref.playthroughId);
    const world = await this.store.load(ref.worldId);
    const events = db.path(pt.id, parentId);
    const summary = db.latestSummary(
      pt.id,
      events.map((e) => e.id),
    );
    emit({ type: 'beat-start', parentId });
    const ev = await runBeat(
      {
        gateway: this.gateway,
        world,
        expressions: await this.expressionTable(ref.worldId),
        moods: await this.moodTable(ref.worldId),
        cg: await this.cgRules(ref.worldId),
        onPlanned: (b) => this.onBeatPlanned?.(ref.worldId, b),
        offscreen: this.offscreenFold(world, db, pt, events),
        playthroughId: pt.id,
        path: events,
        summary,
        settings: settingsOf(pt),
        protagonist: protagonistOf(world, pt.protagonistId),
        signal,
        meter: this.meter(ref),
        emit,
      },
      parentId,
    );
    signal.throwIfAborted();
    db.insertEvent(pt.id, ev);
    db.setHead(pt.id, ev.id);
    emit({ type: 'event', event: this.pathEvent(db, pt.id, ev) });
    this.scheduleMemory(ref);
    this.scheduleExtras(ref);
    this.scheduleOffscreen(ref);
    return ev;
  }

  /**
   * 「与此同时」插叙（25.3）：最近一次离屏推演里有标了值得一看的人、离上一段够了拍数，就在两拍之间插一小段
   * （那个地点的背景、那个人的立绘、旁白两到四句，旁白职责写）。插了返回 true。
   */
  private async generateMeanwhile(ref: PlayRef, parentId: string, signal: AbortSignal, emit: ObserverEmit): Promise<boolean> {
    const db = this.db(ref.worldId);
    const pt = db.getPlaythrough(ref.playthroughId);
    const world = await this.store.load(ref.worldId);
    const story = world.story ?? StorySettings.parse({});
    if (!story.meanwhile) return false;
    const events = db.path(pt.id, parentId);
    const fold = this.offscreenFold(world, db, pt, events);
    if (!fold) return false;
    const scene = sceneAt(events);
    const pick = pickMeanwhile(events, fold, { every: story.meanwhileEvery, present: scene.presentCharacterIds });
    if (!pick) return false;
    const me = world.characters.find((c) => c.id === pick.entry.characterId);
    emit({ type: 'beat-start', parentId });
    emit({ type: 'phase', phase: 'meanwhile', ...(me ? { name: me.name } : {}) });
    const h = await this.gateway.forRole('narrator', 'observer.meanwhile', this.meter(ref));
    let acc = '';
    const push = () => meanwhileSegments(stripThinking(acc), me).forEach((seg, index) => emit({ type: 'seg', index, seg }));
    const result = await this.gateway.run(
      h,
      { messages: meanwhileMessages(world, pick.record, pick.entry) },
      {
        signal,
        onText: (d) => {
          acc += d;
          push();
        },
        onRestart: () => {
          acc = '';
          emit({ type: 'restart' });
        },
      },
    );
    signal.throwIfAborted();
    const segments = meanwhileSegments(stripThinking(result.text), me);
    if (!segments.length) return false;
    const ev: PlayEvent = {
      id: shortId('ev'),
      parentId,
      kind: 'meanwhile',
      createdAt: Date.now(),
      segments,
      callId: h.lastCallId(),
      meanwhile: meanwhileInfo(pick.record, pick.entry),
    };
    db.insertEvent(pt.id, ev);
    db.setHead(pt.id, ev.id);
    emit({ type: 'event', event: this.pathEvent(db, pt.id, ev) });
    return true;
  }

  /** 后台循环的一拍：先把排队的指令写进树，再接着当前位置生成。 */
  private autoBeat(ref: PlayRef, signal: AbortSignal, emit: ObserverEmit): Promise<void> {
    return this.exclusive(
      ref,
      async () => {
        const pt = this.pt(ref);
        if (pt.mode !== 'observer') throw new Error('这个周目不是观察模式');
        this.flushPending(ref);
        const head = this.pt(ref).headId;
        if (await this.generateMeanwhile(ref, head, signal, emit)) return;
        await this.generateBeat(ref, head, signal, emit);
      },
      () => emit({ type: 'phase', phase: 'memory' }),
    );
  }

  private flushPending(ref: PlayRef): void {
    const db = this.db(ref.worldId);
    const pt = db.getPlaythrough(ref.playthroughId);
    const pending = pt.data.pending ?? [];
    if (!pending.length) return;
    let head = pt.headId;
    for (const p of pending) {
      const ev: PlayEvent = { id: shortId('ev'), parentId: head, kind: p.kind, createdAt: p.createdAt, text: p.text };
      if (p.characterId) ev.characterId = p.characterId;
      db.insertEvent(pt.id, ev);
      head = ev.id;
      this.observer.emit(ref, { type: 'event', event: this.pathEvent(db, pt.id, ev) });
    }
    db.setHead(pt.id, head);
    db.updateData(pt.id, (d) => ({ ...d, pending: [] }));
  }

  /** 观众读到的位置，以及之后还有几拍没看。读到的位置不在当前分支上时（回退、换分支后）算作读到了最新。 */
  private cursor(ref: PlayRef): { readId: string; ahead: number } {
    const db = this.db(ref.worldId);
    const pt = db.getPlaythrough(ref.playthroughId);
    const events = db.path(pt.id, pt.headId);
    let i = events.findIndex((e) => e.id === pt.data.readId);
    if (i < 0) {
      i = events.length - 1;
      db.updateData(pt.id, (d) => ({ ...d, readId: pt.headId }));
    }
    const ahead = events.slice(i + 1).filter((e) => e.kind === 'ai').length;
    return { readId: (events[i] as PlayEvent).id, ahead };
  }

  private status(ref: PlayRef): ObserverStatus {
    const pt = this.pt(ref);
    const st = this.observer.state(ref);
    const { readId, ahead } = this.cursor(ref);
    const u = usageOf(pt);
    return {
      running: st.running,
      activity: st.activity,
      stopReason: st.stopReason,
      lastError: st.lastError,
      failures: st.failures,
      readId,
      ahead,
      queued: pt.data.pending?.length ?? 0,
      budget: { cost: totalCost(u), tokens: u.inputTokens + u.outputTokens, calls: u.calls },
    };
  }

  private observerPt(ref: PlayRef): PlaythroughRow {
    const pt = this.pt(ref);
    if (pt.mode !== 'observer') throw new Error('这个周目不是观察模式');
    return pt;
  }

  /** 播放 / 暂停。播放时如果正接管着角色，先交还给 AI。 */
  async observerControl(ref: PlayRef, action: 'play' | 'pause'): Promise<PlayView> {
    const pt = this.observerPt(ref);
    if (action === 'play') {
      if (pt.data.controlledId) this.db(ref.worldId).updateData(pt.id, (d) => ({ ...d, controlledId: null }));
      this.observer.play(ref);
    } else {
      await this.observer.pause(ref);
    }
    return this.view(ref);
  }

  async observerSettings(ref: PlayRef, settings: Partial<ObserverSettings>): Promise<PlayView> {
    const pt = this.observerPt(ref);
    const next = ObserverSettings.parse({ ...settingsOf(pt), ...settings });
    this.db(ref.worldId).updateData(pt.id, (d) => ({ ...d, observer: next }));
    this.observer.poke(ref);
    return this.view(ref);
  }

  /** 观众读到了 eventId（必须在当前分支上）。 */
  observerRead(ref: PlayRef, eventId: string): ObserverStatus {
    const pt = this.observerPt(ref);
    const db = this.db(ref.worldId);
    if (!db.path(pt.id, pt.headId).some((e) => e.id === eventId)) throw new Error('这条内容不在当前分支上');
    db.updateData(pt.id, (d) => ({ ...d, readId: eventId }));
    this.observer.poke(ref);
    return this.status(ref);
  }

  observerWatch(ref: PlayRef, emit: ObserverEmit, signal: AbortSignal): Promise<void> {
    this.observerPt(ref);
    return this.observer.watch(ref, emit, signal);
  }

  /** 导演指令 / 悄悄话：空闲时直接写进树；正在生成时排队，下一拍开始前写入。 */
  async note(ref: PlayRef, kind: 'directive' | 'whisper', text: string, characterId?: string): Promise<PlayView> {
    const t = text.trim();
    if (!t) throw new Error('内容不能为空');
    this.observerPt(ref);
    if (kind === 'whisper') {
      const world = await this.store.load(ref.worldId);
      if (!world.characters.some((c) => c.id === characterId)) throw new Error('角色不存在');
    }
    const db = this.db(ref.worldId);
    const pt = db.getPlaythrough(ref.playthroughId);
    if (this.busy.has(this.key(ref))) {
      db.updateData(pt.id, (d) => ({
        ...d,
        pending: [...(d.pending ?? []), { kind, text: t, characterId, createdAt: Date.now() }],
      }));
    } else {
      const ev: PlayEvent = { id: shortId('ev'), parentId: pt.headId, kind, createdAt: Date.now(), text: t };
      if (characterId) ev.characterId = characterId;
      db.insertEvent(pt.id, ev);
      db.setHead(pt.id, ev.id);
      this.observer.emit(ref, { type: 'event', event: this.pathEvent(db, pt.id, ev) });
    }
    this.observer.poke(ref);
    return this.view(ref);
  }

  /** 接管一个角色（自动暂停），或交还给 AI（因接管而暂停的会继续播放）。 */
  async takeover(ref: PlayRef, characterId: string | null): Promise<PlayView> {
    this.observerPt(ref);
    if (characterId) {
      const world = await this.store.load(ref.worldId);
      if (!world.characters.some((c) => c.id === characterId)) throw new Error('角色不存在');
      await this.observer.halt(ref, 'takeover');
      // 接管时跳过还没看的部分：玩家要在最新的位置上行动
      this.db(ref.worldId).updateData(ref.playthroughId, (d) => ({ ...d, controlledId: characterId }));
      const pt = this.pt(ref);
      this.db(ref.worldId).updateData(pt.id, (d) => ({ ...d, readId: pt.headId }));
    } else {
      this.db(ref.worldId).updateData(ref.playthroughId, (d) => ({ ...d, controlledId: null }));
      if (this.observer.state(ref).stopReason === 'takeover') this.observer.play(ref);
    }
    this.observer.poke(ref);
    return this.view(ref);
  }

  // ───────────── 记忆 ─────────────

  private scheduleMemory(ref: PlayRef): void {
    const key = this.key(ref);
    if (this.memoryJobs.has(key)) return;
    const job = this.updateMemory(ref)
      .catch((err) => console.error('[engine] 整理前情提要失败：', err))
      .finally(() => this.memoryJobs.delete(key));
    this.memoryJobs.set(key, job);
  }

  /** 这一拍之后该推演了就在后台推演一次（不挡着演出，25.3）。 */
  private scheduleOffscreen(ref: PlayRef): void {
    const key = this.key(ref);
    if (this.offscreenJobs.has(key) || this.disposed) return;
    const job = this.simulateOffscreen(ref)
      .catch((err) => console.error('[engine] 离屏推演失败：', err))
      .finally(() => this.offscreenJobs.delete(key));
    this.offscreenJobs.set(key, job);
  }

  /**
   * 离屏推演（25.3）：挑几个不在场的主要角色，「世界推演」职责一次调用写出他们这段时间的经历，
   * 引擎裁决以后记成挂在当前位置上的一条记录。观察模式超了预算就先不推演。
   */
  private async simulateOffscreen(ref: PlayRef): Promise<void> {
    const db = this.db(ref.worldId);
    const pt = db.getPlaythrough(ref.playthroughId);
    const world = await this.store.load(ref.worldId);
    const story = world.story ?? StorySettings.parse({});
    if (!offscreenEnabled(story, pt.mode)) return;
    if (pt.mode === 'observer' && overBudget(settingsOf(pt), usageOf(pt))) return;
    const events = db.path(pt.id, pt.headId);
    const head = events.at(-1);
    if (!head) return;
    const fold = foldOffscreen(events, db.offscreenOn(pt.id, events.map((e) => e.id)));
    if (!offscreenDue(events, fold, story)) return;
    const state = foldState(world, events);
    const protagonist = protagonistOf(world, pt.protagonistId);
    const picked = pickOffscreen({
      world,
      path: events,
      fold,
      scene: state.scene,
      protagonistId: protagonist?.id ?? null,
      sceneCast: state.plot?.scene?.cast ?? [],
      max: story.offscreenMax,
    });
    if (!picked.length) return;
    const summary = db.latestSummary(
      pt.id,
      events.map((e) => e.id),
    );
    const from = summary ? events.findIndex((e) => e.id === summary.eventId) + 1 : 0;
    const h = await this.gateway.forRole('simulator', 'play.offscreen', this.meter(ref));
    const { system, user } = offscreenPrompt({
      world,
      picked,
      protagonist,
      state,
      fold,
      knowledge: summary?.characters ?? {},
      memory: summary?.text ?? null,
      recent: events.slice(from).slice(-12),
      major: story.offscreenMajor,
    });
    const { value, callIds } = await generateJson(this.gateway, h, { system, user, spec: offscreenSpec });
    const judged = judgeOffscreen(value, {
      world,
      picked,
      protagonist,
      scene: state.scene,
      beat: fold.beat,
      major: story.offscreenMajor,
      reveals: state.reveals,
    });
    if (this.disposed) return;
    const rec: OffscreenRecord = {
      id: shortId('off'),
      eventId: head.id,
      beat: fold.beat,
      time: state.time,
      entries: judged.entries,
      world: judged.world,
      rejected: judged.rejected,
      callId: callIds.at(-1) ?? h.lastCallId(),
      createdAt: Date.now(),
    };
    try {
      db.getPlaythrough(pt.id);
    } catch {
      return; // 推演期间周目被删了
    }
    db.putOffscreen(pt.id, rec);
  }

  private scheduleExtras(ref: PlayRef): void {
    const key = this.key(ref);
    if (this.extraJobs.has(key)) return;
    const job = this.upgradeExtras(ref)
      .catch((err) => console.error('[engine] 临时人物升级失败：', err))
      .finally(() => this.extraJobs.delete(key));
    this.extraJobs.set(key, job);
  }

  /**
   * 临时人物升级成正式角色（18.5）：这个周目里开口满几拍的，让书记补一张角色卡写进世界（或者认出是已有角色的别称），
   * 素材管线随后给他画立绘、配音时分配音色。每个名字在一个周目里只试一次。
   */
  private async upgradeExtras(ref: PlayRef): Promise<void> {
    const { upgradeAfter } = await this.extrasRules(ref.worldId);
    if (!upgradeAfter || this.disposed) return;
    const db = this.db(ref.worldId);
    const pt = db.getPlaythrough(ref.playthroughId);
    const tried = pt.data.extras ?? {};
    const world = await this.store.load(ref.worldId);
    const due = extrasOf(db.path(pt.id, pt.headId), world.characters).filter((x) => x.beats >= upgradeAfter && !tried[x.name]);
    for (const x of due) {
      if (this.disposed) return;
      // 先记成失败：中途出错不会每一拍都重试
      db.updateData(pt.id, (d) => ({ ...d, extras: { ...d.extras, [x.name]: 'failed' } }));
      const h = await this.gateway.forRole('archivist', 'play.extra', this.meter(ref));
      const { value } = await generateJson(this.gateway, h, {
        system: '你是一部互动故事的书记，负责维护世界设定：角色、地点和设定集。',
        user: extraPrompt(await this.store.load(ref.worldId), x),
        spec: extraSpec,
      });
      let queue = this.worldWrites.get(ref.worldId);
      if (!queue) {
        queue = new SerialQueue();
        this.worldWrites.set(ref.worldId, queue);
      }
      await queue.run(async () => {
        const now = await this.store.load(ref.worldId);
        if (matchByName(x.name, now.characters)) return; // 别的周目已经升级过了
        await this.store.writeCharacter(ref.worldId, extraCharacter(now, x, value).character);
        // 玩出来的角色不算改了上游：剧情图、设定集、开场不因为它标成过期
        const stamps = freshStamps(now, await this.store.load(ref.worldId));
        if (Object.keys(stamps).length) {
          await this.store.updateManifest(ref.worldId, (m) => ({
            ...m,
            genesis: {
              ...m.genesis,
              steps: Object.fromEntries(Object.entries(m.genesis.steps).map(([k, st]) => [k, { ...st, ...stamps[k as GenesisStepId] }])),
            },
          }));
        }
      });
      db.updateData(pt.id, (d) => ({ ...d, extras: { ...d.extras, [x.name]: 'done' } }));
      this.onWorldChanged?.(ref.worldId);
    }
  }

  /** 摘要之后的原文太长时，把较旧的部分并入前情提要（观察模式还会整理每个角色各自的记忆）。 */
  private async updateMemory(ref: PlayRef): Promise<void> {
    const db = this.db(ref.worldId);
    const pt = db.getPlaythrough(ref.playthroughId);
    const events = db.path(pt.id, pt.headId);
    const summary = db.latestSummary(
      pt.id,
      events.map((e) => e.id),
    );
    const from = summary ? events.findIndex((e) => e.id === summary.eventId) + 1 : 0;
    const raw = events.slice(from);
    const chars = raw.reduce((n, e) => n + eventText(e, '').length, 0);
    if (raw.length <= MEMORY.keepEvents + 2) return;
    if (raw.length <= MEMORY.triggerEvents && chars <= MEMORY.triggerChars) return;

    const world = await this.store.load(ref.worldId);
    const protagonist = protagonistOf(world, pt.protagonistId);
    const cut = events.length - MEMORY.keepEvents - 1;
    const chunk = events.slice(from, cut + 1);
    const h = await this.gateway.forRole('archivist', 'play.memory', this.meter(ref));
    let text = '';
    const characters = { ...(summary?.characters ?? {}) };
    if (pt.mode === 'observer') {
      try {
        // 这段时间里各角色自己的离屏经历写进他自己的记忆（25.3）
        const fold = this.offscreenFold(world, db, pt, events);
        const off = fold ? experiencesBetween(fold, beatsOf(events.slice(0, from)), beatsOf(events.slice(0, cut + 1))) : {};
        const { system, user } = memoryPrompt(world, protagonist, summary, chunk, off);
        const { value } = await generateJson(this.gateway, h, { system, user, spec: memorySpec });
        text = value.summary.trim();
        for (const c of value.characters) {
          const m = matchByName(c.name, world.characters);
          if (m && c.knows.trim()) characters[m.id] = c.knows.trim();
        }
      } catch (err) {
        console.error('[engine] 整理角色记忆失败，改用普通的前情提要：', err);
      }
    }
    if (!text) {
      const { system, user } = summaryPrompt(world, protagonist, summary?.text ?? null, chunk);
      const result = await this.gateway.run(
        h,
        {
          messages: [
            { role: 'system', content: system },
            { role: 'user', content: user },
          ],
        },
        { stream: false },
      );
      text = stripThinking(result.text).trim();
    }
    if (!text) throw new Error('模型返回了空的前情提要');
    const target = events[cut] as PlayEvent;
    db.putSummary(pt.id, { eventId: target.id, text, covered: cut + 1, characters });
  }

  // ───────────── 分支与存档 ─────────────

  private guard(ref: PlayRef): void {
    if (this.busy.has(this.key(ref))) throw new Error('正在生成中，请稍等');
  }

  /** 会改变当前位置的操作：先让观察模式停下（丢弃正在生成的一拍）。 */
  private async settle(ref: PlayRef): Promise<void> {
    await this.observer.halt(ref);
    this.guard(ref);
  }

  async edit(ref: PlayRef, eventId: string, text?: string, segments?: Segment[]): Promise<PlayView> {
    const db = this.db(ref.worldId);
    const ev = db.getEvent(ref.playthroughId, eventId);
    if (ev.kind === 'player' || ev.kind === 'directive' || ev.kind === 'whisper') {
      if (!text?.trim()) throw new Error('内容不能为空');
      ev.text = text.trim();
    } else if (ev.kind === 'ai' || ev.kind === 'opening' || ev.kind === 'meanwhile') {
      let next = segments;
      if (!next && text !== undefined) {
        // 编辑时按文本格式重新解析；名字对不上的保留原名
        const world = await this.store.load(ref.worldId);
        next = parseScript(text, { cast: world.characters });
      }
      if (!next?.length) throw new Error('内容不能为空');
      ev.segments = next;
    } else {
      throw new Error('这条内容不能编辑');
    }
    ev.edited = true;
    db.updateEvent(ref.playthroughId, ev);
    return this.view(ref);
  }

  async switchBranch(ref: PlayRef, eventId: string): Promise<PlayView> {
    await this.settle(ref);
    const db = this.db(ref.worldId);
    db.setHead(ref.playthroughId, db.latestLeaf(ref.playthroughId, eventId));
    return this.view(ref);
  }

  async rewind(ref: PlayRef, eventId: string): Promise<PlayView> {
    await this.settle(ref);
    this.db(ref.worldId).setHead(ref.playthroughId, eventId);
    return this.view(ref);
  }

  async deleteBranch(ref: PlayRef, eventId: string): Promise<PlayView> {
    await this.settle(ref);
    const db = this.db(ref.worldId);
    const pt = db.getPlaythrough(ref.playthroughId);
    const ev = db.getEvent(pt.id, eventId);
    if (!ev.parentId) throw new Error('不能删除开场');
    const headPath = db.path(pt.id, pt.headId).map((e) => e.id);
    db.deleteSubtree(pt.id, eventId);
    if (headPath.includes(eventId)) {
      // 当前位置被删了：退到父节点，如果父节点还有别的分支就走过去
      db.setHead(pt.id, db.latestLeaf(pt.id, ev.parentId));
    }
    return this.view(ref);
  }

  async setScene(ref: PlayRef, scene: SceneState): Promise<PlayView> {
    await this.settle(ref);
    const world = await this.store.load(ref.worldId);
    if (scene.locationId && !world.locations.some((l) => l.id === scene.locationId)) throw new Error('地点不存在');
    const ids = scene.presentCharacterIds.filter((id) => world.characters.some((c) => c.id === id));
    const db = this.db(ref.worldId);
    const pt = db.getPlaythrough(ref.playthroughId);
    const ev: PlayEvent = {
      id: shortId('ev'),
      parentId: pt.headId,
      kind: 'scene',
      createdAt: Date.now(),
      scene: { locationId: scene.locationId, presentCharacterIds: [...new Set(ids)] },
    };
    db.insertEvent(pt.id, ev);
    db.setHead(pt.id, ev.id);
    return this.view(ref);
  }

  async save(ref: PlayRef, name?: string, at?: StagePos): Promise<PlayView> {
    const db = this.db(ref.worldId);
    const pt = db.getPlaythrough(ref.playthroughId);
    const head = db.getEvent(pt.id, pt.headId);
    const info: SaveInfo = {
      id: shortId('sv'),
      name: name?.trim() || `存档 ${db.listSaves(pt.id).length + 1}`,
      eventId: head.id,
      preview: preview(head, 60),
      createdAt: Date.now(),
    };
    if (pt.mode === 'adv' && at) {
      // 舞台播到的那一句做预览，当时的画面做缩略图
      const world = await this.store.load(ref.worldId);
      const events = db.path(pt.id, pt.headId);
      if (!events.some((e) => e.id === at.eventId)) throw new Error('存档位置不在当前路径上');
      const t = buildTimeline(events, { characters: world.characters, graph: world.graph });
      const step = t.steps[findStep(t, at)];
      const upto = events.slice(0, events.findIndex((e) => e.id === at.eventId) + 1);
      const sceneId = upto.findLast((e) => e.plot)?.plot?.scene;
      const scene = world.graph?.scenes.find((x) => x.id === sceneId);
      const v = step?.view ?? t.end;
      info.at = { eventId: at.eventId, index: at.index };
      info.preview = [...stepText(step)].slice(0, 60).join('') || info.preview;
      info.thumb = {
        bg: v.bg?.id ?? null,
        cg: v.cg,
        chars: v.sprites.map((x) => x.characterId ?? x.name),
        scene: scene ? scene.title || scene.id : null,
      };
    }
    db.addSave(pt.id, info);
    return this.view(ref);
  }

  async load(ref: PlayRef, saveId: string): Promise<PlayView> {
    await this.settle(ref);
    const db = this.db(ref.worldId);
    const s = db.getSave(ref.playthroughId, saveId);
    db.setHead(ref.playthroughId, s.eventId);
    return this.view(ref);
  }

  deleteSave(ref: PlayRef, saveId: string): Promise<PlayView> {
    this.db(ref.worldId).deleteSave(ref.playthroughId, saveId);
    return this.view(ref);
  }
}
