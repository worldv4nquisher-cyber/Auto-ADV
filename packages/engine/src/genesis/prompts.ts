import { type Character, GENESIS_PRESETS, type GenesisOptions, type Location, type LoreEntry, type PlotScene } from '@auto-adv/schema';
import type { FixedItem } from '../world/locks.ts';
import { clip, povText, ratingText, renderBrief, renderCharacter, renderLocation, renderRelationships } from '../world/render.ts';
import type { WorldData } from '../world/store.ts';
import { GRAPH_RULES } from './graph.ts';

export const GENESIS_SYSTEM = `你是一位经验丰富的视觉小说、文字冒险游戏编剧，也是世界观设计师。
你在为一个由 AI 驱动的互动故事应用创作世界：玩家会进入这个世界，和其中的角色自由对话、经历故事。
要求：
- 一律使用简体中文。
- 具体、有画面感，能直接拿来讲故事；少用空泛的形容词和套话，避免俗套设定。
- 处处留下冲突、悬念和人物之间的张力，让故事有东西可演。
- 名字要有特色，并且符合这个世界的风格。`;

/** 没有种子时随机抽几个灵感词，避免每次都生成差不多的世界。 */
const INSPIRATIONS = [
  '灯塔', '失落的信', '雨季', '契约', '钟表', '旧照片', '列车', '面具', '海底', '雪原', '图书馆', '双胞胎',
  '遗产', '流星', '禁忌之歌', '人偶', '药剂师', '废墟', '花园', '剧团', '赌约', '迷宫', '月蚀', '集市',
  '机械心脏', '狐狸', '浮空岛', '旅馆', '最后一天', '盲眼画家', '无人车站', '樱花', '沙漠', '记忆交易', '墨水', '星图',
];

function pick<T>(arr: readonly T[], n: number): T[] {
  const copy = [...arr];
  const out: T[] = [];
  while (out.length < n && copy.length) out.push(copy.splice(Math.floor(Math.random() * copy.length), 1)[0] as T);
  return out;
}

/** 交给提示词的选项：世界的"更多世界选项"，加上这一步的附加要求。 */
export type StepOptions = GenesisOptions & { stepNote?: string };

export interface SeedInput {
  seed: string;
  /** 题材预设的 id（内置的或你自己的）。 */
  preset?: string;
  /** 建世界时存下来的题材方向；旧世界没有，按内置预设的 id 找。 */
  presetPrompt?: string;
  options: StepOptions;
}

// ───────────── 锁住的内容、这次的要求（20.4） ─────────────

/** 已经定了的内容：原样交给模型，模型写回来以后引擎还会再盖一遍。 */
export function fixedText(items: readonly FixedItem[], intro = '这些已经定了，照着写（原样放进对应的字段，不要改），其余的围绕它们来写：'): string {
  if (!items.length) return '';
  return `\n${intro}\n${items.map((x) => `- ${x.label}：${x.value}`).join('\n')}`;
}

/** 重抽时附的一句说明。 */
export function noteText(note?: string): string {
  return note?.trim() ? `\n这次重写的要求：${note.trim()}` : '';
}

/** 字段表：[路径, 给模型看的名称, 自定义的写法]。锁住的字段按这张表列出来。 */
export type FieldTable = readonly (readonly [string, string, ((v: unknown) => string)?])[];

export const CHARACTER_FIELDS = (all: readonly Character[]): FieldTable => [
  ['name', '名字'],
  ['aliases', '别称'],
  ['role', '定位（role）'],
  ['gender', '性别'],
  ['age', '年龄'],
  ['summary', '一句话介绍'],
  ['appearance.text', '外貌'],
  ['appearance.imagePrompt', '画立绘用的外貌描述'],
  ['personality.traits', '性格特点'],
  ['personality.values', '看重的东西'],
  ['personality.fears', '害怕的东西'],
  ['speech.style', '说话方式'],
  ['speech.examples', '台词例句'],
  ['background', '经历'],
  ['goals', '目标'],
  ['secrets', '秘密'],
  [
    'relationships',
    '关系',
    (v) =>
      (v as Character['relationships'])
        .map((r) => `${all.find((c) => c.id === r.to)?.name ?? r.to}：${r.type}`)
        .join('；'),
  ],
];

/** 模型能写的角色字段（全锁了就不用重写这个角色）。 */
export const CHARACTER_MODEL_FIELDS = CHARACTER_FIELDS([]).map(([p]) => p);

export const LOCATION_FIELDS = (all: readonly Location[]): FieldTable => [
  ['name', '名字'],
  ['description', '描述'],
  ['connections', '连着的地点', (v) => (v as string[]).map((id) => all.find((l) => l.id === id)?.name ?? id).join('、')],
];
export const LOCATION_MODEL_FIELDS = LOCATION_FIELDS([]).map(([p]) => p);

export const LORE_FIELDS: FieldTable = [
  ['title', '条目名'],
  ['category', '分类'],
  ['content', '正文'],
  ['keys', '触发词'],
];
export const LORE_MODEL_FIELDS = LORE_FIELDS.map(([p]) => p);

/** 重抽一整步时已经有、要留下的实体（20.4 的表）：整个锁住的原样留下，部分锁住的补全没锁的字段。 */
export interface KeepPlan<T> {
  full: T[];
  partial: { item: T; fixed: FixedItem[] }[];
  /** 还要写几个新的（最少、最多）。 */
  fresh: [number, number];
}

function keptBlock<T extends { id: string }>(plan: KeepPlan<T>, what: string, render: (x: T) => string): string {
  const parts: string[] = [`# 已经定了的${what}`];
  for (const x of plan.full) parts.push(`${render(x)}\n（整个定了，原样保留，不用再写）`);
  for (const { item, fixed } of plan.partial) {
    parts.push(
      `## 要补全的${what}（id：${item.id}）\n写进输出时 id 填 ${item.id}。下面这些已经定了，照抄（不要改），其余字段重新写：\n${fixed
        .map((f) => `- ${f.label}：${f.value}`)
        .join('\n')}`,
    );
  }
  return parts.join('\n\n');
}

function freshText([min, max]: [number, number]): string {
  return min === max ? `${min}` : `${min}～${max}`;
}

export function briefPrompt({ seed, preset, presetPrompt: stored, options }: SeedInput, fixed: readonly FixedItem[] = [], note?: string): string {
  const presetPrompt = stored?.trim() || (GENESIS_PRESETS.find((p) => p.id === preset)?.prompt ?? '');
  const parts = ['请为一个新的互动故事世界写一份世界简报。'];
  if (seed.trim()) parts.push(`玩家给出的灵感：${seed.trim()}`);
  if (presetPrompt) parts.push(`题材方向：${presetPrompt}`);
  if (!seed.trim() && !presetPrompt) {
    parts.push(`玩家没有给出灵感，请自由构思一个新颖、有趣、适合互动故事的世界。可以从这几个词里找灵感（不必全用）：${pick(INSPIRATIONS, 3).join('、')}`);
  }
  const cast = options.cast;
  if (cast.protagonist === 'none') parts.push('这个故事没有固定的主角（玩家以旁观者的身份看故事），围绕一群角色展开。');
  else if (cast.protagonistName || cast.protagonistGender || cast.protagonistDescription) {
    parts.push(`主角（玩家扮演）：${[cast.protagonistName, cast.protagonistGender, cast.protagonistDescription].filter(Boolean).join('，')}`);
  }
  const named = designatedText(options);
  if (named) parts.push(named);
  parts.push(`内容分级：${ratingText(options.brief.rating ?? 'teen')}`);
  return parts.join('\n') + extraNotes(options) + fixedText(fixed) + noteText(note);
}

/** 选项里指定的角色和地点（给简报、世界观参考，让世界容得下他们）。 */
function designatedText(o: GenesisOptions): string {
  const chars = o.cast.characters.filter((c) => c.name?.trim() || c.summary?.trim());
  const locs = o.locations.locations.filter((l) => l.name?.trim() || l.description?.trim());
  const lines: string[] = [];
  if (chars.length) lines.push(`指定的角色：${chars.map((c) => [c.name?.trim(), c.summary?.trim()].filter(Boolean).join('（') + (c.summary?.trim() && c.name?.trim() ? '）' : '')).join('、')}`);
  if (locs.length) lines.push(`指定的地点：${locs.map((l) => l.name?.trim() || l.description?.trim()).join('、')}`);
  return lines.join('\n');
}

/** 手动建的世界里可以先让 AI 写后面的块（20.3"手动"）：前面的还没写就照实说，让模型按已有的内容来。 */
function briefOf(d: WorldData): string {
  if (!d.brief) {
    const head = [d.manifest.title && d.manifest.title !== '新世界' ? `标题：${d.manifest.title}` : '', d.manifest.logline ? `一句话简介：${d.manifest.logline}` : '']
      .filter(Boolean)
      .join('\n');
    return `# 世界简报\n${head || '（还没写简报：按下面已有的内容和要求来定题材和基调）'}`;
  }
  return `# 世界简报\n${renderBrief(d.manifest, d.brief, d.style)}`;
}

function worldviewOf(d: WorldData, max: number): string {
  if (!d.worldview.trim()) return '# 世界观\n（还没写世界观：按简报和已有的角色、地点来）';
  return `# 世界观\n${clip(d.worldview.trim(), max)}`;
}

/** 整个世界的其他要求和这一步的附加要求（20.2），原样交给模型。 */
function extraNotes(o: StepOptions): string {
  const parts: string[] = [];
  if (o.extra?.trim()) parts.push(`\n其他要求：${o.extra.trim()}`);
  if (o.stepNote?.trim()) parts.push(`\n这一步的附加要求：${o.stepNote.trim()}`);
  return parts.join('');
}

const WORLDVIEW_LENGTH = { short: '400～800', medium: '800～1500', long: '1500～2500' } as const;

export function worldviewPrompt(d: WorldData, o: StepOptions, note?: string): string {
  const must = o.worldview.must?.trim();
  const named = designatedText(o);
  return `${briefOf(d)}
${named ? `\n${named}\n世界观里要给他们留出位置。\n` : ''}
请写出这个世界的世界观正文，用 Markdown，${WORLDVIEW_LENGTH[o.worldview.length ?? 'medium']} 字，包含以下小节：${must ? `\n（这些设定必须写进去：${must}）` : ''}
## 概况
## 历史
## 社会与势力
## 规则（魔法、科技、超自然或社会规则，按题材取舍）
## 当前局势
要求：具体、可以直接用来讲故事；埋下 2～3 个能发展成剧情的矛盾或谜团。直接输出正文，不要写前言和总结。${extraNotes(o)}${noteText(note)}`;
}

/** 除主角外几个角色（选项里没给就是 3 个）；没有固定主角时至少 2 个。 */
export function otherCount(o: GenesisOptions): number {
  const n = Math.max(0, Math.min(12, o.cast.count ?? 3));
  return o.cast.protagonist === 'none' ? Math.max(2, n) : n;
}

export function castPrompt(d: WorldData, o: StepOptions, plan?: KeepPlan<Character> & { total: number }, note?: string): string {
  const n = otherCount(o);
  const none = o.cast.protagonist === 'none';
  const protagonist = [o.cast.protagonistName && `名字是「${o.cast.protagonistName}」`, o.cast.protagonistGender, o.cast.protagonistDescription]
    .filter(Boolean)
    .join('，');
  const common = `- 其他角色要个性鲜明、说话方式各不相同，各有自己的目标，最好各有一个秘密。
- 角色之间要有张力：爱慕、竞争、误会、利益冲突……relationships 里的 to 填其他角色的名字。${extraNotes(o)}${noteText(note)}`;
  if (!plan || (!plan.full.length && !plan.partial.length)) {
    if (none) {
      return `${briefOf(d)}

${worldviewOf(d, 4000)}

请设计这个故事的角色，一共 ${n} 个。这个故事没有固定的主角：玩家以旁观者的身份看故事，所有角色的 role 都不要填 protagonist。
- 至少两三个角色都能撑起一条故事线，彼此的目标互相牵制。
${common}`;
    }
    return `${briefOf(d)}

${worldviewOf(d, 4000)}

请设计这个故事的角色：1 个主角，加上 ${n} 个其他角色，一共 ${n + 1} 个。
- 主角由玩家扮演，role 填 protagonist，放在第一个。${protagonist ? `主角设定：${protagonist}。` : ''}主角的性格可以留一些空白，给玩家代入的空间，但身份和处境要清楚，并且和故事的核心冲突直接相关。
${common}`;
  }
  const keptAll = [...plan.full, ...plan.partial.map((p) => p.item)];
  const hasProtagonist = keptAll.some((c) => c.role === 'protagonist');
  const fresh = plan.fresh[0];
  return `${briefOf(d)}

${worldviewOf(d, 4000)}

${keptBlock(plan, '角色', (c) => renderCharacter(c))}

请设计这个故事的角色：一共 ${plan.total} 个${none ? '' : '（含主角）'}，上面已经定了的 ${keptAll.length} 个算在内。
- characters 里写${plan.partial.length ? `上面要补全的 ${plan.partial.length} 个（id 照填）` : ''}${plan.partial.length && fresh ? '，' : ''}${fresh ? `另外再写 ${fresh} 个新角色（id 留空）` : ''}；整个定了的不要再写。
- ${none ? '这个故事没有固定的主角（玩家以旁观者的身份看故事），所有角色的 role 都不要填 protagonist。' : hasProtagonist ? '主角已经定了，新角色的 role 不要填 protagonist。' : `主角由玩家扮演，role 填 protagonist。${protagonist ? `主角设定：${protagonist}。` : ''}`}
- 新角色要和已经定了的角色有关系、有张力，不要和他们重复。
${common}`;
}

/** 地点个数：选项里给了就是这么多，没给 4～6 个。 */
export function locationRange(o: GenesisOptions): [number, number] {
  return o.locations.count ? [o.locations.count, o.locations.count] : [4, 6];
}

export function locationsPrompt(d: WorldData, o: StepOptions, plan?: KeepPlan<Location>, note?: string): string {
  const range = freshText(locationRange(o));
  if (!plan || (!plan.full.length && !plan.partial.length)) {
    return `${briefOf(d)}

${worldviewOf(d, 4000)}

请列出故事主要发生的 ${range} 个地点。第一个地点是故事开始的地方。每个地点都要有鲜明的氛围，并且适合发生对话和事件。${extraNotes(o)}${noteText(note)}`;
  }
  const kept = plan.full.length + plan.partial.length;
  return `${briefOf(d)}

${worldviewOf(d, 4000)}

${keptBlock(plan, '地点', (l) => renderLocation(l))}

请列出故事主要发生的地点，一共 ${range} 个，上面已经定了的 ${kept} 个算在内。
- locations 里写${plan.partial.length ? `上面要补全的 ${plan.partial.length} 个（id 照填）` : ''}${plan.partial.length && plan.fresh[1] ? '，' : ''}${plan.fresh[1] ? `另外再写 ${freshText(plan.fresh)} 个新地点（id 留空）` : ''}；整个定了的不要再写。
- 每个地点都要有鲜明的氛围，并且适合发生对话和事件；connections 可以写已经定了的地点。${extraNotes(o)}${noteText(note)}`;
}

/** 设定集条目数：选项里给了就是这么多，没给 8～12 条。 */
export function loreRange(o: GenesisOptions): [number, number] {
  return o.lore.count !== undefined ? [o.lore.count, o.lore.count] : [8, 12];
}

export function lorePrompt(d: WorldData, o: StepOptions, plan?: KeepPlan<LoreEntry>, note?: string): string {
  const kept = plan ? plan.full.length + plan.partial.length : 0;
  const range = freshText(loreRange(o));
  const must = o.lore.must?.trim() ? `\n这些条目必须有：${o.lore.must.trim()}` : '';
  const ask = !plan || !kept
    ? `请整理 ${range} 条设定集条目。${must}`
    : `${keptBlock(plan, '设定条目', (e) => `## ${e.title}\n${e.content}`)}

请整理设定集条目，一共 ${range} 条，上面已经定了的 ${kept} 条算在内。${must}entries 里写${plan.partial.length ? `上面要补全的 ${plan.partial.length} 条（id 照填）` : ''}${plan.partial.length && plan.fresh[1] ? '，' : ''}${plan.fresh[1] ? `另外再写 ${freshText(plan.fresh)} 条新的（id 留空），不要和已经有的重复` : ''}；整个定了的不要再写。`;
  return `${briefOf(d)}

${worldviewOf(d, 5000)}

# 角色
${d.characters.map((c) => renderCharacter(c, 'short')).join('\n')}

# 地点
${d.locations.map((l) => renderLocation(l, 'short')).join('\n')}

${ask}对话时，引擎会在对话里出现 keys 中的词时把这条设定交给演员参考。
- 每条 content 50～200 字，自成一体。
- keys 是对话里可能出现的词：专有名词、别称、简称，2～5 个。
- 只有最核心、每一幕都必须知道的世界规则才把 always 设为 true（不超过 2 条）。
- 不要为角色本身建条目（角色另有角色卡），但可以写角色所属的组织、物品、事件。${extraNotes(o)}${noteText(note)}`;
}

/** 剧情图的规模：按简报里的篇幅。 */
const GRAPH_SIZE: Record<string, string> = {
  short: '5～7 幕（含 2 个结局），2 章',
  medium: '8～12 幕（含 2～3 个结局），2～3 章',
  long: '12～16 幕（含 3～4 个结局），3～4 章',
  endless: '8～12 幕（含 2～3 个结局），2～3 章（之后观察模式会接着续写新的篇章）',
};

/** 角色名和 id 的对照（变量 id 里用角色 id）。 */
export function castIds(d: Pick<WorldData, 'characters'>): string {
  return d.characters.map((c) => `- ${c.id}：${c.name}${c.role === 'protagonist' ? '（主角，玩家扮演）' : ''}`).join('\n');
}

/** 一幕写成模型输出的样子（地点、角色用名字），只留 keys 里的字段；keys 为空时整幕。 */
export function sceneOutOf(d: Pick<WorldData, 'characters' | 'locations'>, s: PlotScene, keys?: ReadonlySet<string>): Record<string, unknown> {
  const all: Record<string, unknown> = {
    title: s.title,
    chapter: s.chapter ?? '',
    what: s.what,
    points: s.points.map((p) => p.text),
    done: s.done,
    location: s.location ? (d.locations.find((l) => l.id === s.location)?.name ?? s.location) : '',
    cast: s.cast.map((id) => d.characters.find((c) => c.id === id)?.name ?? id),
    exits: s.exits.map((e) => ({ to: e.to, label: e.label, when: e.when, ...(e.if ? { if: e.if } : {}), ...(e.auto ? { auto: true } : {}) })),
    default: s.default ?? '',
    ...(s.ending ? { ending: s.ending } : {}),
  };
  const pick = keys && !keys.has('*') ? Object.fromEntries(Object.entries(all).filter(([k]) => keys.has(k))) : all;
  return { id: s.id, ...pick };
}

/**
 * 重抽剧情图时锁住的幕（20.4）：id 不变，锁住的字段照抄；锁住的出口指向的幕也要写出来（内容可以重写）。
 */
export function fixedScenesText(d: Pick<WorldData, 'characters' | 'locations'>, fixed: readonly PlotScene[], need: readonly string[]): string {
  if (!fixed.length) return '';
  const blocks = fixed.map((s) => {
    const keys = new Set((s._meta?.locked ?? []).map((p) => p.split('.')[0] as string));
    const whole = keys.has('*');
    return `## ${s.id}「${s.title || s.id}」${whole ? '（整幕照抄）' : ''}
写进 scenes 时 id 填 ${s.id}。${whole ? '下面是这一幕的全部内容，原样写：' : '下面这些已经定了，原样写；没列出来的字段由你来写：'}
${JSON.stringify(sceneOutOf(d, s, keys), null, 1)}`;
  });
  return `

# 已经定了的幕
别的幕可以把出口连到这几幕（用它们的 id）。
${blocks.join('\n\n')}${need.length ? `\n\n另外，上面的出口指向 ${need.join('、')}：这几个 id 也要各写一幕（id 照写，内容由你来写）。` : ''}`;
}

const BRANCHING = { few: '岔路少一些：主线清楚，只在关键处让玩家选', some: '岔路适中', many: '岔路多一些：大部分幕都让玩家做选择，路线差别明显' } as const;
const CONTROL = {
  sandbox: '沙盒：幕之间比较松散，玩家可以按自己的顺序去做',
  guided: '引导：有一条主线，允许绕一点路',
  linear: '线性：基本按顺序一幕接一幕',
} as const;

/** 选项里对剧情图的要求（20.2）：规模、结局、岔路、数值和检定。 */
export function plotOptionsText(d: Pick<WorldData, 'brief'>, o: GenesisOptions): string {
  const p = o.plot;
  const length = d.brief?.length ?? 'medium';
  const base = GRAPH_SIZE[length] ?? (GRAPH_SIZE.medium as string);
  const scenes = { short: '5～7', medium: '8～12', long: '12～16', endless: '8～12' }[length] ?? '8～12';
  const size =
    p.scenes || p.chapters || p.endings
      ? `${p.scenes ? `大约 ${p.scenes}` : scenes} 幕${p.endings ? `（含 ${p.endings} 个结局）` : ''}，${p.chapters ? `${p.chapters} 章` : '章数自己定'}`
      : base;
  const lines = [`- 规模：${size}。至少有一处让玩家做选择的岔路，不同的选择${p.variables === false ? '' : '和数值'}通往不同的结局。`];
  if (p.variables === false) lines.push('- 这个故事不用数值：variables 写空数组，出口不要写 if 条件，岔路只靠玩家的选择。');
  if (p.control) lines.push(`- 推进方式：${CONTROL[p.control]}（control 填 ${p.control}）。`);
  if (p.branching) lines.push(`- ${BRANCHING[p.branching]}。`);
  if (p.hiddenEnding === true) lines.push('- 要有一个隐藏结局（ending.hidden 为 true），条件苛刻一些。');
  if (p.hiddenEnding === false) lines.push('- 不要隐藏结局。');
  if (p.badEnding === true) lines.push('- 要有坏结局（ending.kind 为 bad）。');
  if (p.badEnding === false) lines.push('- 不要坏结局。');
  if (p.variables !== false && p.variableHints?.trim()) lines.push(`- 想要的数值：${p.variableHints.trim()}。`);
  if (p.variables === false || p.checks === false) lines.push('- 不用掷骰检定：出口不要写 check。');
  return lines.join('\n');
}

export function plotPrompt(d: WorldData, o: StepOptions, fixedVariables = false, note?: string, fixedScenes = ''): string {
  const vars = fixedVariables
    ? `- variables 已经定了，只能用下面这些（variables 字段原样照抄）：
${d.variables.map((v) => `  - ${v.id}（${v.label}，${v.type === 'boolean' ? '开关' : `数值${v.min !== undefined || v.max !== undefined ? ` ${v.min ?? ''}～${v.max ?? ''}` : ''}`}，初始 ${String(v.initial)}）`).join('\n') || '  （没有数值）'}`
    : `- variables：2～5 个数值或标记。关系类（category: relationship）用 0～100，id 写成 affinity.<角色 id> 或 trust.<角色 id>；
  属性类（category: attribute）是检定时的修正值，范围 -2～5，比如 skill.insight；标记用 boolean，比如 flag.found_log。`;
  return `${briefOf(d)}

${worldviewOf(d, 3000)}

# 角色
${d.characters.map((c) => renderCharacter(c)).join('\n\n')}

# 角色 id
${castIds(d)}

# 角色关系
${renderRelationships(d.characters) || '（无）'}

# 地点
${d.locations.map((l) => renderLocation(l)).join('\n')}

请设计这个故事的剧情图。
${GRAPH_RULES}

这一次的要求：
${plotOptionsText(d, o)}
${vars}
- 充分利用角色的目标、秘密和彼此之间的张力，让每个重要角色都有自己的戏份。埋下 2～4 条伏笔，写明在哪一幕回收。
- 第一幕要能在开场后马上展开。${extraNotes(o)}${fixedScenes}${noteText(note)}`;
}

export function openingPrompt(d: WorldData, o: StepOptions, fixed: readonly FixedItem[] = [], note?: string): string {
  const protagonist = d.characters.find((c) => c.role === 'protagonist');
  const others = d.characters.filter((c) => c !== protagonist);
  return `${briefOf(d)}

${worldviewOf(d, 2500)}

# 主角（玩家扮演）
${protagonist ? renderCharacter(protagonist) : '（未设定）'}

# 其他角色
${others.map((c) => renderCharacter(c)).join('\n\n')}

# 角色关系
${renderRelationships(d.characters) || '（无）'}

# 地点
${d.locations.map((l) => renderLocation(l)).join('\n')}
${openingPlotHint(d)}
请设计故事的开场场景。
- location 必须是上面的地点之一；present 是在场的其他角色（不含主角），1～3 个。
- narration 是开场叙述，200～400 字，${povText(d.style, protagonist ? `主角${protagonist.name}` : '主角')}：交代时间、地点、氛围和主角的处境，以一个需要主角回应的钩子收尾。
- lines 是在场角色的 1～3 句台词，最后一句最好直接对主角说，让玩家自然地接话。
- 不要替主角说话或做决定。${openingOptionsText(o)}${extraNotes(o)}${fixedText(fixed, '开场里这些已经定了，照着写（原样放进对应的字段，不要改）：')}${noteText(note)}`;
}

/** 选项里对开场的要求：地点、在场角色、要发生什么。 */
function openingOptionsText(o: GenesisOptions): string {
  const x = o.opening;
  const lines: string[] = [];
  if (x.location?.trim()) lines.push(`- 开场地点：${x.location.trim()}（location 填它）`);
  if (x.present?.length) lines.push(`- 在场角色：${x.present.join('、')}（present 填他们）`);
  if (x.what?.trim()) lines.push(`- 开场要发生的事：${x.what.trim()}`);
  return lines.length ? `\n${lines.join('\n')}` : '';
}

function openingPlotHint(d: WorldData): string {
  const g = d.graph;
  const sc = g?.scenes.find((s) => s.id === g.start);
  if (!sc) return '';
  const points = sc.points.map((p) => `- ${p.text}`).join('\n');
  return `\n# 第一幕\n「${sc.title || sc.id}」：${sc.what}${points ? `\n要点：\n${points}` : ''}\n开场要自然地引向这一幕，但不要提前把要点演完。\n`;
}

// ───────────── 只重写一个角色、地点、设定条目或者一个字段（20.4） ─────────────

function rewriteAsk(note: string | undefined, what: string): string {
  return note?.trim()
    ? `按这次的要求改写${what}：${note.trim()}`
    : `重新构思${what}，写一个和原来不一样的版本`;
}

export function characterPrompt(d: WorldData, c: Character, fixed: readonly FixedItem[], note?: string): string {
  const others = d.characters.filter((x) => x.id !== c.id);
  return `${briefOf(d)}

${worldviewOf(d, 3000)}

# 其他角色
${others.map((x) => renderCharacter(x, 'short')).join('\n') || '（没有）'}

# 要重写的角色（原来的样子）
${renderCharacter(c)}

请${rewriteAsk(note, '这一个角色')}。${c.role === 'protagonist' ? '这是主角，由玩家扮演，role 填 protagonist。' : '他不是主角，role 不要填 protagonist。'}
- 要和其他角色、世界观对得上；relationships 里的 to 填其他角色的名字。${fixedText(fixed)}`;
}

export function locationPrompt(d: WorldData, l: Location, fixed: readonly FixedItem[], note?: string): string {
  const others = d.locations.filter((x) => x.id !== l.id);
  return `${briefOf(d)}

${worldviewOf(d, 3000)}

# 其他地点
${others.map((x) => renderLocation(x)).join('\n') || '（没有）'}

# 要重写的地点（原来的样子）
${renderLocation(l)}

请${rewriteAsk(note, '这一个地点')}。connections 填其他地点的名字。${fixedText(fixed)}`;
}

export function loreEntryPrompt(d: WorldData, e: LoreEntry, fixed: readonly FixedItem[], note?: string): string {
  const others = d.lore.filter((x) => x.id !== e.id);
  return `${briefOf(d)}

${worldviewOf(d, 3000)}

# 角色
${d.characters.map((c) => renderCharacter(c, 'short')).join('\n')}

# 地点
${d.locations.map((l) => renderLocation(l, 'short')).join('\n')}

# 其他设定条目
${others.map((x) => `- ${x.title}`).join('\n') || '（没有）'}

# 要重写的设定条目（原来的样子）
## ${e.title}
${e.content}

请${rewriteAsk(note, '这一条设定')}。content 50～200 字，自成一体；keys 是对话里可能出现的词，2～5 个；不要和其他条目重复。${fixedText(fixed)}`;
}

// ───────────── 让 AI 加一个（20.3"手动"） ─────────────

/** 新加一个角色、地点或设定条目：世界里已有的当上下文，写一个不重复的新的。缺简报、世界观也能写（手动的世界可能还没有）。 */
export function addPrompt(d: WorldData, kind: 'character' | 'location' | 'lore', note?: string): string {
  const parts: string[] = [];
  if (d.brief) parts.push(briefOf(d));
  else parts.push(`# 世界\n${d.manifest.title}${d.manifest.logline ? `：${d.manifest.logline}` : ''}`);
  if (d.worldview.trim()) parts.push(worldviewOf(d, 3000));
  parts.push(`# 已有的角色\n${d.characters.map((c) => renderCharacter(c, 'short')).join('\n') || '（还没有）'}`);
  parts.push(`# 已有的地点\n${d.locations.map((l) => renderLocation(l, 'short')).join('\n') || '（还没有）'}`);
  if (kind === 'lore') parts.push(`# 已有的设定条目\n${d.lore.map((x) => `- ${x.title}`).join('\n') || '（还没有）'}`);
  const ask = note?.trim() ? `要求：${note.trim()}` : '';
  if (kind === 'character') {
    const hasHero = d.characters.some((c) => c.role === 'protagonist');
    parts.push(`# 要新加的角色
请为这个世界新加一个角色，和已有的角色不重复，并且和他们有关系、有张力。${ask}
- ${hasHero ? '主角已经有了，role 不要填 protagonist。' : '如果这个世界需要一个由玩家扮演的主角，可以把 role 填 protagonist。'}
- relationships 里的 to 填已有角色的名字。`);
  } else if (kind === 'location') {
    parts.push(`# 要新加的地点
请为这个世界新加一个地点，和已有的地点不重复，要有鲜明的氛围，适合发生对话和事件。${ask}
- connections 填已有地点的名字。`);
  } else {
    parts.push(`# 要新加的设定条目
请为这个世界新加一条设定集条目，不要和已有的重复。${ask}
- content 50～200 字，自成一体；keys 是对话里可能出现的词，2～5 个。
- 不要为角色本身建条目（角色另有角色卡），可以写组织、物品、事件、规则。`);
  }
  return parts.join('\n\n');
}

/** 只重写一个字段：context 是这块内容给模型看的样子。直接输出新的文字。 */
export function fieldPrompt(d: WorldData, context: string, label: string, current: string, note?: string): string {
  const brief = d.brief ? `${briefOf(d)}\n\n` : '';
  const view = d.worldview.trim() ? `${worldviewOf(d, 2000)}\n\n` : '';
  return `${brief}${view}${context}

请只重写「${label}」这一项：${note?.trim() ? `要求：${note.trim()}` : '写一个和现在不一样的版本'}。
现在写的是：
${current.trim() || '（空）'}

长度和现在差不多，和上面的内容对得上。直接输出新的内容，不要加引号、标题和解释。`;
}
