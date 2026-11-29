/**
 * 剧情图编辑器用的纯计算（docs/ARCHITECTURE.md 20.6）：新幕的 id、删幕时列出和去掉引用、
 * 删数值时列出用到它的地方、自动排版、手写剧本的预览。界面直接调用，不经过引擎。
 */
import type { Condition, PlotGraph, PlotScene, ScriptCommand, VariableDef } from '@auto-adv/schema';
import type { PlayEvent } from '../api.ts';
import { parseAdv, walkScript } from './adv.ts';
import { conditionLeaves } from './conditions.ts';
import { foldPlot, isStuck, maxIdNumber } from './progress.ts';
import { type AdvAction, type AdvWorld, compileScript, type EventDraft, stepAdv } from './runner.ts';

const pad = (n: number) => String(n).padStart(2, '0');

/** 新幕的 id：sc_ 后面接现有最大的编号 + 1。 */
export function nextSceneId(graph: Pick<PlotGraph, 'scenes'>, taken: readonly string[] = []): string {
  let n = maxIdNumber([...graph.scenes, ...taken.map((id) => ({ id }))], 'sc');
  const ids = new Set([...graph.scenes.map((s) => s.id), ...taken]);
  let id = `sc_${pad(++n)}`;
  while (ids.has(id)) id = `sc_${pad(++n)}`;
  return id;
}

const titleOf = (s: PlotScene | undefined, id: string) => `「${s?.title || id}」`;

/** 剧本里的条件和数值变化（含选项和 if 的内部）。 */
function scriptParts(text: string): { line?: number; cond?: Condition; set?: string[]; check?: string; jump?: string }[] {
  const out: { line?: number; cond?: Condition; set?: string[]; check?: string; jump?: string }[] = [];
  walkScript(
    parseAdv(text).commands,
    (c: ScriptCommand) => {
      if (c.op === 'if') out.push({ ...(c.line ? { line: c.line } : {}), cond: c.cond });
      if (c.op === 'set') out.push({ ...(c.line ? { line: c.line } : {}), set: [c.effect.var] });
      if (c.op === 'jump') out.push({ ...(c.line ? { line: c.line } : {}), jump: c.to });
    },
    (o) =>
      out.push({
        ...(o.line ? { line: o.line } : {}),
        ...(o.if ? { cond: o.if } : {}),
        set: o.set.map((x) => x.var),
        ...(o.check?.var ? { check: o.check.var } : {}),
      }),
  );
  return out;
}

/** 一处引用：removable 为 false 的（手写剧本里的）删的时候不会自动去掉，要自己改。 */
export interface PlotRef {
  scene?: string;
  label: string;
  removable: boolean;
}

/** 别处对这一幕的引用：起点、出口、默认出口、条件里的"到过"、伏笔、手写剧本里的跳转和条件。 */
export function sceneRefs(graph: PlotGraph, scripts: Readonly<Record<string, string>>, id: string): PlotRef[] {
  const refs: PlotRef[] = [];
  const byId = new Map(graph.scenes.map((s) => [s.id, s]));
  if (graph.start === id) refs.push({ label: '剧情图的起点（删掉以后换成剩下的第一幕）', removable: true });
  for (const s of graph.scenes) {
    if (s.id === id) continue;
    for (const e of s.exits) {
      if (e.to === id) refs.push({ scene: s.id, label: `${titleOf(s, s.id)}的出口${e.label ? `「${e.label}」` : ''}`, removable: true });
      else if (conditionLeaves(e.if).some((l) => l.kind === 'visited' && l.scene === id))
        refs.push({ scene: s.id, label: `${titleOf(s, s.id)}去${titleOf(byId.get(e.to), e.to)}的条件`, removable: true });
    }
    const text = scripts[s.id];
    if (text) {
      for (const p of scriptParts(text)) {
        if (p.jump === id || conditionLeaves(p.cond).some((l) => l.kind === 'visited' && l.scene === id))
          refs.push({ scene: s.id, label: `${titleOf(s, s.id)}的剧本${p.line ? `第 ${p.line} 行` : ''}`, removable: false });
      }
    }
  }
  for (const t of graph.threads) {
    if (t.plant === id || t.payoff === id) refs.push({ label: `伏笔「${t.text}」的${t.plant === id ? '埋设' : '回收'}`, removable: true });
  }
  return refs;
}

/** 条件里去掉"到过某一幕"：去掉以后没剩下东西就整个不要了。 */
function withoutVisited(c: Condition | undefined, id: string): Condition | undefined {
  if (!c) return undefined;
  if ('visited' in c) return c.visited === id ? undefined : c;
  if ('all' in c || 'any' in c) {
    const list = ('all' in c ? c.all : c.any).flatMap((x) => withoutVisited(x, id) ?? []);
    if (!list.length) return undefined;
    return 'all' in c ? { all: list } : { any: list };
  }
  if ('not' in c) {
    const inner = withoutVisited(c.not, id);
    return inner ? { not: inner } : undefined;
  }
  return c;
}

/** 删掉一幕和能去掉的引用（指向它的出口、默认出口、条件里的"到过"、伏笔）；起点删了换成剩下的第一幕。 */
export function removeScene(
  graph: PlotGraph,
  scripts: Readonly<Record<string, string>>,
  id: string,
): { graph: PlotGraph; scripts: Record<string, string> } {
  const scenes = graph.scenes
    .filter((s) => s.id !== id)
    .map((s) => {
      const exits = s.exits
        .filter((e) => e.to !== id)
        .map((e) => {
          if (!e.if) return e;
          const cond = withoutVisited(e.if, id);
          const { if: _old, ...rest } = e;
          return cond ? { ...rest, if: cond } : { ...rest, auto: false };
        });
      const { default: def, ...rest } = s;
      return { ...rest, exits, ...(def && def !== id && exits.some((e) => e.to === def) ? { default: def } : {}) };
    });
  const threads = graph.threads.map((t) => {
    const { plant, payoff, ...rest } = t;
    return { ...rest, ...(plant && plant !== id ? { plant } : {}), ...(payoff && payoff !== id ? { payoff } : {}) };
  });
  const { [id]: _gone, ...rest } = scripts;
  return {
    graph: { ...graph, scenes, threads, start: graph.start === id ? (scenes[0]?.id ?? graph.start) : graph.start },
    scripts: rest,
  };
}

/** 用到某个数值的地方：出口的条件、走这条路时的变化、检定，手写剧本里的条件、变化和检定。 */
export function variableRefs(graph: PlotGraph, scripts: Readonly<Record<string, string>>, varId: string): PlotRef[] {
  const refs: PlotRef[] = [];
  const byId = new Map(graph.scenes.map((s) => [s.id, s]));
  const inCond = (c: Condition | undefined) =>
    conditionLeaves(c).some((l) => (l.kind === 'compare' || l.kind === 'flag') && l.var === varId);
  for (const s of graph.scenes) {
    for (const e of s.exits) {
      const where = `${titleOf(s, s.id)}去${titleOf(byId.get(e.to), e.to)}的`;
      if (inCond(e.if)) refs.push({ scene: s.id, label: `${where}条件`, removable: false });
      if (e.set.some((x) => x.var === varId)) refs.push({ scene: s.id, label: `${where}数值变化`, removable: false });
      if (e.check?.var === varId) refs.push({ scene: s.id, label: `${where}检定`, removable: false });
    }
    const text = scripts[s.id];
    if (text) {
      for (const p of scriptParts(text)) {
        if (inCond(p.cond) || p.set?.includes(varId) || p.check === varId)
          refs.push({ scene: s.id, label: `${titleOf(s, s.id)}的剧本${p.line ? `第 ${p.line} 行` : ''}`, removable: false });
      }
    }
  }
  return refs;
}

// ───────────── 自动排版 ─────────────

/** 图上一幕的大小和间距（编辑器画图也用这几个数）。 */
export const NODE = { w: 176, h: 64, gapX: 80, gapY: 28 } as const;

export type Positions = Record<string, { x: number; y: number }>;

/**
 * 按从起点出发的步数分层排：第 n 层放在第 n 列，同一列按幕在列表里的顺序往下排；走不到的放在最后一列。
 * all 为 false 时只给还没有位置的幕排（放在对应列已有的幕下面），已有的位置不动。
 */
export function autoLayout(graph: Pick<PlotGraph, 'scenes' | 'start'>, existing: Positions = {}, all = true): Positions {
  const depth = new Map<string, number>();
  const byId = new Map(graph.scenes.map((s) => [s.id, s]));
  if (byId.has(graph.start)) {
    depth.set(graph.start, 0);
    const queue = [graph.start];
    while (queue.length) {
      const id = queue.shift() as string;
      const d = depth.get(id) as number;
      for (const e of byId.get(id)?.exits ?? []) {
        if (!byId.has(e.to) || depth.has(e.to)) continue;
        depth.set(e.to, d + 1);
        queue.push(e.to);
      }
    }
  }
  const last = Math.max(-1, ...depth.values()) + 1;
  const colX = (d: number) => d * (NODE.w + NODE.gapX);
  const rowY = (i: number) => i * (NODE.h + NODE.gapY);
  const out: Positions = all ? {} : { ...existing };
  const used = new Map<number, number>();
  if (!all) {
    // 每一列已经占到哪里了
    for (const s of graph.scenes) {
      const p = existing[s.id];
      if (!p) continue;
      const col = Math.round(p.x / (NODE.w + NODE.gapX));
      used.set(col, Math.max(used.get(col) ?? 0, Math.round(p.y / (NODE.h + NODE.gapY)) + 1));
    }
  }
  for (const s of graph.scenes) {
    if (!all && existing[s.id]) continue;
    const d = depth.get(s.id) ?? last;
    const row = used.get(d) ?? 0;
    used.set(d, row + 1);
    out[s.id] = { x: colX(d), y: rowY(row) };
  }
  return out;
}

// ───────────── 剧本预览 ─────────────

/**
 * 不调模型，把这一幕演一遍给舞台预览用：从这一幕开始（数值用初始值），手写剧本照着播，
 * 遇到选项选第一个能选的，演到离开这一幕为止。没有手写剧本的幕只有占位旁白。
 * 返回的事件交给 buildTimeline。
 */
export function previewScene(input: {
  graph: PlotGraph;
  variables: readonly VariableDef[];
  characters: AdvWorld['characters'];
  scene: string;
  /** 这一幕的剧本（编辑器里还没保存的）；不给就当没有剧本。 */
  script?: string;
  /** 最多演几步（防止写错的剧本一直绕圈）。 */
  limit?: number;
}): PlayEvent[] {
  const sc = input.graph.scenes.find((s) => s.id === input.scene);
  if (!sc) return [];
  const programs = new Map(input.script?.trim() ? [[sc.id, compileScript(parseAdv(input.script).commands)]] : []);
  const w: AdvWorld = { graph: input.graph, variables: input.variables, programs, characters: input.characters, mode: 'adv', ai: false };
  const events: PlayEvent[] = [];
  const add = (d: EventDraft) => {
    events.push({ ...d, id: `preview_${events.length}`, parentId: events.at(-1)?.id ?? null, createdAt: 0 } as PlayEvent);
  };
  add({ kind: 'opening', segments: [], scene: { locationId: sc.location ?? null, presentCharacterIds: sc.cast } });
  add({ kind: 'jump', segments: [], plot: { scene: sc.id } });
  let state = foldPlot(input.graph, input.variables, events);
  for (let i = 0; i < (input.limit ?? 80); i++) {
    if (state.finished || state.scene?.id !== sc.id || isStuck(state)) break;
    let action: AdvAction = { kind: 'continue' };
    if (state.menu) {
      const index = state.menu.options.findIndex((o) => o.enabled);
      if (index < 0) break;
      action = { kind: 'choose', index };
    }
    let r: ReturnType<typeof stepAdv>;
    try {
      r = stepAdv(w, state, action, { playthroughId: 'preview', headId: events.at(-1)?.id ?? '' });
    } catch {
      break;
    }
    if (!r.events.length) break;
    let left = false;
    for (const d of r.events) {
      // 离开这一幕以后的内容不要
      if (d.plot && d.plot.scene !== sc.id) {
        left = true;
        break;
      }
      add(d);
    }
    if (left) break;
    state = r.state;
  }
  return events;
}
