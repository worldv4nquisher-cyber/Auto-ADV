/**
 * 剧情图编辑器里的「AI 帮忙」（docs/ARCHITECTURE.md 20.6）：重写一幕、在一条路中间插一幕、加一条支线。
 * 改的是编辑器里还没保存的剧情图：模型写回来的幕换成正式的 id、名字换成 id、锁住的字段盖回去，
 * 结构检查在改到的幕上出了新错误就反馈给模型重写。结果交回界面放进草稿，看过再保存。
 */
import { PLOT_LIMITS, type PlotExit, type PlotGraph, type PlotScene, type VariableDef } from '@auto-adv/schema';
import { z } from 'zod';
import type { JsonSpec } from '../llm/structured.ts';
import { parseAdv } from '../plot/adv.ts';
import { checkPlot } from '../plot/check.ts';
import { maxIdNumber } from '../plot/progress.ts';
import { applyLocks, isLockedPath } from '../world/locks.ts';
import { clip, renderBrief, renderCharacter, renderLocation } from '../world/render.ts';
import type { WorldData } from '../world/store.ts';
import { GRAPH_RULES, type GraphOut, SceneOut, toGraph } from './graph.ts';
import { castIds, noteText, sceneOutOf } from './prompts.ts';
import { text } from './specs.ts';

/** 要 AI 做的事。 */
export type PlotAssistOp =
  /** 重写这一幕；withExits 时出口也可以重新连（只能连到已有的幕）。 */
  | { kind: 'rewrite'; scene: string; withExits?: boolean }
  /** 在 from → to 这条路中间插一幕。 */
  | { kind: 'insert'; from: string; to: string }
  /** 从 from 多开一条支线（1～3 幕），最后回到 to；不给 to 就以一个新结局收尾。 */
  | { kind: 'branch'; from: string; to?: string };

export interface PlotAssistResult {
  graph: PlotGraph;
  /** 新加的和改过的幕。 */
  changed: string[];
  /** 模型写的字段（`<幕 id>:<字段>`）：保存时不算手改，不自动上锁。 */
  written: string[];
}

export const sceneSpec: JsonSpec<z.infer<typeof SceneOut>> = {
  name: 'plot_scene',
  schema: SceneOut,
  example: {
    id: 'sc_new',
    title: '幕的标题',
    what: '这一幕要发生什么（一两句）',
    points: ['要点：这一幕里陆续要出现的事（1～4 条）'],
    done: '演到什么程度算这一幕演完了（一句话）',
    location: '建议的地点名',
    cast: ['建议出场的角色名'],
    exits: [{ to: 'sc_05', label: '给玩家看的选项文字（只有一个出口时可以空着）', when: '给导演看的条件' }],
  },
};

const BranchOut = z.object({
  label: text.default(''),
  when: text.default(''),
  oldLabel: text.default(''),
  oldWhen: text.default(''),
  scenes: z.array(SceneOut).min(1).max(3),
});
type BranchOut = z.infer<typeof BranchOut>;

export const branchSpec: JsonSpec<BranchOut> = {
  name: 'plot_branch',
  schema: BranchOut,
  example: {
    label: '给玩家看的选项文字（通往这条支线）',
    when: '给导演看的条件（什么情况下走这条支线）',
    oldLabel: '原来那条路给玩家看的选项文字（原来那条路已经有就留空）',
    oldWhen: '原来那条路给导演看的条件（已经有就留空）',
    scenes: [
      {
        id: 'b1',
        title: '支线第一幕的标题',
        what: '……',
        points: ['……'],
        done: '……',
        location: '建议的地点名',
        cast: ['建议出场的角色名'],
        exits: [{ to: 'b2', label: '', when: '' }],
      },
      { id: 'b2', title: '……', what: '……', exits: [{ to: 'sc_05', label: '', when: '' }] },
    ],
  },
};

/** 模型写的字段（保存时不算手改）。 */
const MODEL_FIELDS = ['title', 'what', 'points', 'done', 'location', 'cast', 'exits', 'default', 'ending'] as const;

const invalid = (message: string) => Object.assign(new Error(message), { code: 'invalid' });
const name = (s: PlotScene | undefined, id: string) => `「${s?.title || id}」（${id}）`;

/** 要做的事能不能做：不能做时报错（不调模型）。 */
export function checkAssistOp(graph: PlotGraph, op: PlotAssistOp): void {
  const byId = new Map(graph.scenes.map((s) => [s.id, s]));
  const need = (id: string) => {
    const s = byId.get(id);
    if (!s) throw invalid(`幕 ${id} 不存在`);
    return s;
  };
  if (op.kind === 'rewrite') {
    const s = need(op.scene);
    if (s._meta?.locked.includes('*')) throw invalid(`${name(s, s.id)}整幕锁住了，先解锁再重写`);
    return;
  }
  const from = need(op.from);
  if (op.to) need(op.to);
  if (from.ending) throw invalid(`${name(from, from.id)}是结局，没有出口`);
  if (isLockedPath(from._meta?.locked ?? [], 'exits')) throw invalid(`${name(from, from.id)}的出口锁住了，先解锁`);
  if (op.kind === 'insert' && !from.exits.some((e) => e.to === op.to)) throw invalid(`${name(from, from.id)}没有通往 ${op.to} 的出口`);
  if (op.kind === 'branch' && from.exits.length >= PLOT_LIMITS.exits) throw invalid(`${name(from, from.id)}已经有 ${PLOT_LIMITS.exits} 个出口了`);
}

function varsText(variables: readonly VariableDef[]): string {
  return (
    variables
      .map((v) => `- ${v.id}（${v.label}，${v.type === 'boolean' ? '开关' : `数值${v.min !== undefined || v.max !== undefined ? ` ${v.min ?? ''}～${v.max ?? ''}` : ''}`}）`)
      .join('\n') || '（没有数值，不要写 if 条件）'
  );
}

/** 整张图给模型看的样子：每一幕一行，出口缩进列在下面。 */
function graphText(graph: PlotGraph): string {
  const byId = new Map(graph.scenes.map((s) => [s.id, s]));
  return graph.scenes
    .map((s) => {
      const head = `- ${s.id}「${s.title || s.id}」${s.id === graph.start ? '（第一幕）' : ''}${s.ending ? `（结局：${s.ending.kind}）` : ''}：${s.what}`;
      const exits = s.exits.map((e) => `  → ${e.to}「${byId.get(e.to)?.title || e.to}」${e.label ? `（选项：${e.label}）` : ''}`);
      return [head, ...exits].join('\n');
    })
    .join('\n');
}

function contextText(d: WorldData, graph: PlotGraph): string {
  const parts: string[] = [];
  if (d.brief) parts.push(`# 世界简报\n${renderBrief(d.manifest, d.brief, d.style)}`);
  else parts.push(`# 世界\n${d.manifest.title}${d.manifest.logline ? `：${d.manifest.logline}` : ''}`);
  if (d.worldview.trim()) parts.push(`# 世界观\n${clip(d.worldview.trim(), 1500)}`);
  parts.push(`# 角色\n${d.characters.map((c) => renderCharacter(c, 'short')).join('\n') || '（没有）'}`);
  parts.push(`# 角色 id\n${castIds(d) || '（没有）'}`);
  parts.push(`# 地点\n${d.locations.map((l) => renderLocation(l, 'short')).join('\n') || '（没有）'}`);
  parts.push(`# 数值（条件只能用这些）\n${varsText(d.variables)}`);
  if (graph.premise.trim()) parts.push(`# 故事核心\n${graph.premise.trim()}`);
  parts.push(`# 剧情图（现在的样子）\n${graphText(graph)}`);
  return parts.join('\n\n');
}

const json = (v: unknown) => JSON.stringify(v, null, 1);

/** 给模型的要求。 */
export function assistPrompt(d: WorldData, graph: PlotGraph, op: PlotAssistOp, note?: string, scripts: Readonly<Record<string, string>> = {}): string {
  const byId = new Map(graph.scenes.map((s) => [s.id, s]));
  const hasScript = op.kind === 'rewrite' && !!scripts[op.scene]?.trim();
  const ctx = contextText(d, graph);
  if (op.kind === 'rewrite') {
    const s = byId.get(op.scene) as PlotScene;
    const locked = s._meta?.locked ?? [];
    const keys = new Set(locked.map((p) => p.split('.')[0] as string));
    const fixed = locked.length ? `\n这些字段已经定了，原样写（不要改）：\n${json(sceneOutOf(d, s, keys))}` : '';
    const script = hasScript && s.points.length ? `\n- 这一幕有手写剧本，剧本里按顺序用到了这 ${s.points.length} 个要点：points 也写 ${s.points.length} 条，意思和原来的对得上。` : '';
    const exits = s.ending
      ? '这是结局幕：写 ending（kind 照旧，text 是收场要求），exits 写空列表。'
      : op.withExits
        ? `出口可以重新安排：exits 只能连到图里已有的幕（用它们的 id），1～${PLOT_LIMITS.exits} 个；两个以上时每个都要写 label 和 when。`
        : '出口不改：exits 和 default 照原来的写（这次只改内容）。';
    return `${ctx}

# 要重写的幕（原来的样子）
${json(sceneOutOf(d, s))}

请${note?.trim() ? `按这次的要求重写这一幕：${note.trim()}` : '重新构思这一幕，写一个和原来不一样的版本'}。id 填 ${s.id}。
- 要和前后的幕接得上：上一幕怎么来到这里、出口去的幕要从这里接着往下演。
- ${exits}${script}${fixed}

${GRAPH_RULES}`;
  }
  const from = byId.get(op.from) as PlotScene;
  const to = op.to ? byId.get(op.to) : undefined;
  if (op.kind === 'insert') {
    return `${ctx}

# 前一幕
${json(sceneOutOf(d, from))}

# 后一幕
${json(sceneOutOf(d, to as PlotScene))}

请在 ${from.id}「${from.title || from.id}」和 ${op.to}「${to?.title || op.to}」之间插入一幕：${from.id} 原来通往 ${op.to} 的那条路改成通往新的这一幕，新的这一幕演完接着去 ${op.to}。
- id 随便写一个（会重新编号）；exits 只写一个：{"to": "${op.to}"}。
- 新的这一幕要承上启下：接住前一幕的结尾，给后一幕做铺垫，不要提前把后一幕的事演完。${noteText(note)}

${GRAPH_RULES}`;
  }
  const back = to
    ? `支线最后一幕的出口指向 ${op.to}「${to.title || op.to}」（回到主线），也可以在中途通往图里已有的结局。`
    : '支线以一个新的结局收尾：最后一幕写 ending（kind 是 good / normal / bad，text 是收场要求），exits 写空列表。';
  const single = from.exits.filter((e) => !e.auto).length === 1 && !from.exits.find((e) => !e.auto)?.label;
  return `${ctx}

# 支线从这一幕分出去
${json(sceneOutOf(d, from))}

请从 ${from.id}「${from.title || from.id}」多开一条支线：${from.id} 多一个出口，通往 1～3 个新的幕（scenes，按顺序写，第一个是支线的入口）。
- label 是给玩家看的选项文字，when 是给导演看的条件（什么情况下走这条支线）。
- 新的幕的 id 自己起（比如 b1、b2，会重新编号），彼此之间用 exits 连起来；${back}
- ${single ? `${from.id} 原来只有一条路，加了支线就变成岔路了：oldLabel 和 oldWhen 写原来那条路的选项文字和条件。` : 'oldLabel 和 oldWhen 留空。'}
- 支线要有自己的看点（新的信息、关系的变化或者代价），不要只是绕一圈回到原地。${noteText(note)}

${GRAPH_RULES}`;
}

/** 结构检查里"走不到"一类的错误：只要原来就有同样的话，就不算这次改出来的。 */
const isReach = (m: string) => m.includes('走不到');

function errorsOf(graph: PlotGraph, d: WorldData, variables: readonly VariableDef[], scripts: Readonly<Record<string, string>>) {
  const parsed = new Map(Object.entries(scripts).filter(([id, t]) => t.trim() && graph.scenes.some((s) => s.id === id)).map(([id, t]) => [id, parseAdv(t)]));
  return checkPlot({ graph, variables, scripts: parsed, characters: d.characters, locations: d.locations }).errors;
}

/** 把模型写的一幕转成正式格式（id、名字换成正式的）。 */
function convert(
  d: WorldData,
  graph: PlotGraph,
  scenes: readonly z.infer<typeof SceneOut>[],
  keep: ReadonlySet<string> = new Set(),
): { scenes: PlotScene[]; problems: string[] } {
  const value: GraphOut = { premise: '', chapters: [], variables: [], scenes: [...scenes], threads: [] };
  const taken = graph.scenes.map((s) => ({ id: s.id }));
  const r = toGraph(value, {
    world: d,
    variables: d.variables,
    sceneOffset: maxIdNumber(taken, 'sc'),
    known: graph.scenes.map((s) => ({ id: s.id, title: s.title })),
    keep,
  });
  return { scenes: r.graph.scenes, problems: r.problems };
}

/** 模型写回来的内容放进草稿：返回新的图和给模型看的修改意见（没问题为 null）。 */
export function applyAssist(
  d: WorldData,
  graph: PlotGraph,
  scripts: Readonly<Record<string, string>>,
  op: PlotAssistOp,
  value: z.infer<typeof SceneOut> | BranchOut,
): PlotAssistResult & { problem: string | null } {
  const byId = new Map(graph.scenes.map((s) => [s.id, s]));
  const problems: string[] = [];
  let next: PlotGraph;
  let changed: string[];
  let written: string[];

  if (op.kind === 'rewrite') {
    const old = byId.get(op.scene) as PlotScene;
    const out = value as z.infer<typeof SceneOut>;
    const relink = !!op.withExits && !old.ending;
    const c = convert(d, graph, [{ ...out, id: old.id, ending: null, ...(relink ? {} : { exits: [], default: '' }) }], new Set([old.id]));
    problems.push(...c.problems);
    const fresh = c.scenes[0] as PlotScene;
    // 要点 id 尽量沿用原来的（手写剧本里的 point 用的是它们）
    const used = new Set(graph.scenes.filter((s) => s.id !== old.id).flatMap((s) => s.points.map((p) => p.id)));
    const points = fresh.points.map((p, i) => {
      const keepId = old.points[i]?.id;
      let id = keepId && !used.has(keepId) ? keepId : p.id;
      for (let n = i + 1; used.has(id); n++) id = `${old.id}_${n + old.points.length}`;
      used.add(id);
      return { ...p, id };
    });
    // 有手写剧本的幕：剧本里按 id 用着原来的要点，少写的照原来的补上
    if (scripts[old.id]?.trim()) for (const p of old.points.slice(points.length)) if (!points.some((x) => x.id === p.id)) points.push(p);
    let exits = old.exits;
    let def = old.default;
    if (relink) {
      // 走这条路时的变化和检定是作者定的，连到同一幕的出口沿用
      exits = fresh.exits.map((e) => {
        const was = old.exits.find((x) => x.to === e.to);
        return was ? { ...e, set: was.set, ...(was.check ? { check: was.check } : {}) } : e;
      });
      def = fresh.default;
      if (!exits.length) problems.push(`幕「${fresh.title || old.id}」不是结局，至少要有一个出口`);
    }
    const ending = old.ending ? { ...old.ending, ...(out.ending?.text ? { text: out.ending.text } : {}) } : undefined;
    const { default: _d, ending: _e, ...base } = { ...old, ...fresh };
    let scene: PlotScene = {
      ...base,
      id: old.id,
      points,
      exits: old.ending ? [] : exits,
      ...(def && !old.ending ? { default: def } : {}),
      ...(ending ? { ending } : {}),
      chapter: old.chapter,
      minBeats: old.minBeats,
      maxBeats: old.maxBeats,
      ...(old.script ? { script: old.script } : {}),
      ...(old._meta ? { _meta: old._meta } : {}),
    };
    if (!old.chapter) delete scene.chapter;
    const locked = old._meta?.locked ?? [];
    scene = applyLocks(scene, old, locked);
    next = { ...graph, scenes: graph.scenes.map((s) => (s.id === old.id ? scene : s)) };
    changed = [old.id];
    written = MODEL_FIELDS.filter((f) => (f !== 'exits' && f !== 'default') || op.withExits).filter((f) => !isLockedPath(locked, f)).map((f) => `${old.id}:${f}`);
  } else if (op.kind === 'insert') {
    const from = byId.get(op.from) as PlotScene;
    const out = value as z.infer<typeof SceneOut>;
    const c = convert(d, graph, [{ ...out, exits: [{ to: op.to, label: '', when: '', auto: false }], default: '', ending: null }]);
    problems.push(...c.problems);
    const fresh = { ...(c.scenes[0] as PlotScene), ...(from.chapter ? { chapter: from.chapter } : {}) };
    const retarget = (s: PlotScene): PlotScene => ({
      ...s,
      exits: s.exits.map((e) => (e.to === op.to ? { ...e, to: fresh.id } : e)),
      ...(s.default === op.to ? { default: fresh.id } : {}),
    });
    const scenes = graph.scenes.flatMap((s) => (s.id === from.id ? [retarget(s), fresh] : [s]));
    next = { ...graph, scenes };
    changed = [fresh.id, from.id];
    written = [...MODEL_FIELDS.map((f) => `${fresh.id}:${f}`), `${from.id}:exits`, `${from.id}:default`];
  } else {
    const from = byId.get(op.from) as PlotScene;
    const out = value as BranchOut;
    const c = convert(d, graph, out.scenes);
    problems.push(...c.problems);
    const fresh = c.scenes.map((s) => ({ ...s, ...(from.chapter ? { chapter: from.chapter } : {}) }));
    const entry = fresh[0] as PlotScene;
    if (op.to && !fresh.some((s) => s.ending || s.exits.some((e) => e.to === op.to)))
      problems.push(`支线最后要回到 ${op.to}（最后一幕的出口指向 ${op.to}），或者以结局收尾`);
    if (!op.to && !fresh.some((s) => s.ending)) problems.push('支线要以一个新的结局收尾（最后一幕写 ending）');
    if (!out.label) problems.push('label（给玩家看的选项文字）不能空着');
    const forks = from.exits.filter((e) => !e.auto);
    const exits: PlotExit[] = from.exits.map((e) =>
      forks.length === 1 && e === forks[0] ? { ...e, label: e.label || out.oldLabel, when: e.when || out.oldWhen } : e,
    );
    exits.push({ to: entry.id, label: out.label, when: out.when, auto: false, set: [] });
    const scenes = graph.scenes.flatMap((s) => (s.id === from.id ? [{ ...s, exits }, ...fresh] : [s]));
    next = { ...graph, scenes };
    changed = [from.id, ...fresh.map((s) => s.id)];
    written = [...fresh.flatMap((s) => MODEL_FIELDS.map((f) => `${s.id}:${f}`)), `${from.id}:exits`];
  }

  // 结构检查：只看改到的幕上新出来的错误（草稿里原来就有的不算）
  const before = errorsOf(graph, d, d.variables, scripts);
  const seen = new Set(before.map((e) => `${e.scene ?? ''}|${e.message}`));
  const seenText = new Set(before.map((e) => e.message));
  const touched = new Set(changed);
  const after = errorsOf(next, d, d.variables, scripts).filter(
    (e) => (!e.scene || touched.has(e.scene)) && !seen.has(`${e.scene ?? ''}|${e.message}`) && !(isReach(e.message) && seenText.has(e.message)),
  );
  for (const e of after) {
    const s = e.scene ? next.scenes.find((x) => x.id === e.scene) : undefined;
    problems.push(s ? `幕「${s.title || s.id}」：${e.message}` : e.message);
  }
  return {
    graph: next,
    changed,
    written,
    problem: problems.length ? `有这些问题，请修改：\n${problems.map((x) => `- ${x}`).join('\n')}` : null,
  };
}

/** 要哪种输出结构。 */
export const specOf = (op: PlotAssistOp): JsonSpec<unknown> => (op.kind === 'branch' ? branchSpec : sceneSpec) as JsonSpec<unknown>;
