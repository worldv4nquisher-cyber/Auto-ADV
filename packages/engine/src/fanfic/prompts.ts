/**
 * 同人创世（docs/ARCHITECTURE.md 23.5）的提示词和要求的输出：
 * 「原作」这一步写人物、地点和设定、原作前情；后面每一步多一段"原作"；「让 AI 想几个如果」。
 * 原作资料都来自原作索引（23.3），而且只取分歧点之前的。台词例句由模型按编号挑，引擎照编号取原文。
 */
import { FANFIC_ENTRY_LABELS, type FanficInfo, type GenesisStepId, type IndexEvent, type IndexLine, type IndexThing, type SourceChapter, type SourceIndex } from '@auto-adv/schema';
import { z } from 'zod';
import { GENESIS_SYSTEM } from '../genesis/prompts.ts';
import { CharacterOut, LocationOut, LoreEntryOut, text } from '../genesis/specs.ts';
import type { JsonSpec } from '../llm/structured.ts';
import { type BookInfo, bookLine } from '../sources/extract.ts';
import { nums } from '../style/learn.ts';
import { clip } from '../world/render.ts';
import { type Cut, lineBefore, type PersonAt, pointLabel } from './moment.ts';

export const FANFIC_SYSTEM = `${GENESIS_SYSTEM}
你现在是在把一部已有的作品改编成互动故事世界（同人）：
- 原作里写了的照原作：名字、外貌、性格、说话方式、经历、关系都以给你的原作资料为准，不要编造原作没有的东西冒充原作。
- 资料里没写到的可以合理补全，但要和原作相容。
- 只用给你的到这一刻为止的资料：这一刻以后才发生的事，世界里的人还不知道，不要写进去。`;

/** 章节 id → 显示用的章名。 */
export type ChapterTitles = (id: string) => string;

export function chapterTitles(chapters: readonly SourceChapter[]): ChapterTitles {
  const map = new Map(chapters.map((c) => [c.id, c.title]));
  return (id) => (id ? (map.get(id) ?? '') : '');
}

/** 均匀取 n 条（最后几条一定留着：离这一刻最近）。 */
export function spread<T>(xs: readonly T[], n: number, tail = Math.ceil(n / 4)): T[] {
  if (xs.length <= n) return [...xs];
  const head = n - tail;
  const front = xs.slice(0, xs.length - tail);
  const picked = Array.from({ length: head }, (_, i) => front[Math.floor((i * front.length) / head)] as T);
  return [...picked, ...xs.slice(xs.length - tail)];
}

const lineText = (x: IndexLine, title: ChapterTitles) => {
  const t = title(x.chapter);
  return `- ${x.text}${t ? ` [${t}]` : ''}`;
};

/** 每一步都带的"这是哪部原作的同人、怎么切进去的"。 */
export function fanficHead(f: FanficInfo, book: BookInfo): string {
  const lines = [`这是 ${bookLine(book)} 的同人。`, `切入方式：${FANFIC_ENTRY_LABELS[f.entry].name}（${FANFIC_ENTRY_LABELS[f.entry].hint}）。`];
  lines.push(`${f.entry === 'follow' ? '起点' : f.entry === 'parallel' ? '人物取自' : '分歧点'}：${pointLabel(f.point, f.entry)}`);
  if (f.entry === 'whatif' && f.change.trim()) lines.push(`这次改变了什么：${f.change.trim()}`);
  if (f.entry === 'parallel' && f.setting.trim()) lines.push(`平行世界的新设定：${f.setting.trim()}`);
  const p = f.protagonist;
  lines.push(
    p.kind === 'canon'
      ? `主角（玩家扮演）：原作角色「${p.name}」。`
      : p.kind === 'original'
        ? `主角（玩家扮演）：原创角色${p.name.trim() ? `「${p.name.trim()}」` : ''}${p.description.trim() ? `，${p.description.trim()}` : ''}，加入原作的世界。`
        : '没有固定主角（玩家以旁观者的身份看一群原作角色）。',
  );
  return lines.join('\n');
}

// ───────────── 「原作」这一步：人物 ─────────────

export const CanonCharacterOut = CharacterOut.omit({ id: true, name: true, speechExamples: true }).extend({ picks: nums });
export type CanonCharacterOut = z.infer<typeof CanonCharacterOut>;

export const canonCharacterSpec: JsonSpec<CanonCharacterOut> = {
  name: 'fanfic_character',
  schema: CanonCharacterOut,
  example: {
    aliases: ['原作里别人怎么叫他'],
    role: 'heroine / hero / rival / antagonist / mentor / npc 之一（主角另外说明）',
    gender: '性别',
    age: '这一刻的年龄或年龄段',
    summary: '一句话介绍（20～40 字），写他在这一刻的身份和处境',
    appearance: '外貌与衣着（40～80 字），照原作写；原作没写的按身份合理补',
    imagePrompt: '画立绘用的外貌描述（40～80 字）：发型和发色、瞳色、脸型、身材、服装和配饰的样式与颜色',
    traits: ['性格特点1', '性格特点2', '性格特点3'],
    values: ['看重的东西'],
    fears: ['害怕的东西'],
    speechStyle: '说话方式：口癖、用词、语气（照原文台词总结）',
    picks: [2, 5, 9],
    background: '到这一刻为止的经历（100～200 字），照原作写',
    goals: ['这一刻想达成的目标'],
    secret: '这一刻别人不知道的事（原作里有就写，可以为空）',
    relationships: [{ to: '另一个原作人物的名字', type: '关系，照原作写', affinity: 30 }],
  },
};

export interface CanonCharacterInput {
  head: string;
  person: PersonAt;
  /** 世界里的其他原作人物（名字 → 一句话）。 */
  others: { name: string; line: string }[];
  title: ChapterTitles;
  protagonist: boolean;
  follow: boolean;
  /** 原文台词，按编号（1 开始）。 */
  quotes: string[];
  picks: number;
  note?: string;
}

/** 写一个原作人物：只给这个人的事实、关系和台词，所以长篇也装得下。 */
export function canonCharacterPrompt(x: CanonCharacterInput): string {
  const p = x.person.person;
  const parts = [`# 原作\n${x.head}`];
  const head = [`# 要写的原作人物：${p.name}${p.aliases.length ? `（又叫 ${p.aliases.join('、')}）` : ''}`];
  if (x.person.presence) head.push(`到这一刻为止出现在 ${x.person.presence} 章${x.title(x.person.lastChapter) ? `，最近一次在「${x.title(x.person.lastChapter)}」` : ''}。`);
  parts.push(head.join('\n'));
  if (x.person.facts.length) parts.push(`## 原作里写到的（按时间顺序）\n${spread(x.person.facts, 80).map((l) => lineText(l, x.title)).join('\n')}`);
  if (x.person.changes.length) parts.push(`## 状态变化（按时间顺序）\n${spread(x.person.changes, 30).map((l) => lineText(l, x.title)).join('\n')}`);
  // 和每个人最近的关系
  const rel = new Map<string, PersonAt['relations'][number]>();
  for (const r of x.person.relations) rel.set(r.to || r.name, r);
  if (rel.size) {
    parts.push(
      `## 和别人的关系（每个人取最近的一条）\n${[...rel.values()]
        .slice(-24)
        .map((r) => `- 和 ${r.name}：${r.relation}${x.title(r.chapter) ? ` [${x.title(r.chapter)}]` : ''}`)
        .join('\n')}`,
    );
  }
  if (x.quotes.length) parts.push(`## 原文台词（引擎核对过，都是原文）\n${x.quotes.map((q, i) => `〔${i + 1}〕「${q}」`).join('\n')}`);
  if (x.follow && x.person.later.length) {
    parts.push(`## 后面的原作里才写到的（只用来补外貌、性格和说话方式；经历、目标、秘密只写到这一刻为止）\n${spread(x.person.later, 30, 0).map((l) => lineText(l, x.title)).join('\n')}`);
  }
  if (x.others.length) parts.push(`# 世界里还有这些原作人物\n${x.others.map((o) => `- ${o.name}${o.line ? `：${o.line}` : ''}`).join('\n')}`);
  const ask = [
    '# 要求',
    `- 按原作写${p.name}在这一刻的样子：外貌、性格、说话方式照原作；经历写到这一刻为止，目标是这一刻的目标。`,
    x.quotes.length
      ? `- 台词例句不要自己写：从上面编号的原文台词里挑 ${Math.min(x.picks, x.quotes.length)} 句最能体现他说话方式的，把编号写进 picks。`
      : '- 原作里没有他的台词：picks 留空，说话方式按性格和身份写。',
    '- relationships 只写和上面列出的原作人物之间的关系，to 写对方的名字。',
    x.protagonist ? '- 这个人物是玩家扮演的主角：role 写 protagonist。' : '- role 不要写 protagonist（主角另有其人）。',
    '- 原作资料里没有的（比如外貌没写）可以按身份和性格合理补，但不要和原作矛盾。',
  ];
  if (x.note?.trim()) ask.push(`- ${x.note.trim()}`);
  parts.push(ask.join('\n'));
  return parts.join('\n\n');
}

/** 挑台词例句：编号有效、不重复，最多 n 句；模型一句都没挑对就取前几句。 */
export function pickQuotes(picks: readonly number[], quotes: readonly string[], n: number): string[] {
  const out: string[] = [];
  for (const k of picks) {
    const q = quotes[k - 1];
    if (q && !out.includes(q)) out.push(q);
    if (out.length >= n) break;
  }
  return out.length ? out : quotes.slice(0, Math.min(n, 3));
}

// ───────────── 「原作」这一步：地点和设定集 ─────────────

const CanonWorldOut = z.object({
  locations: z.array(LocationOut).catch([]).default([]),
  lore: z.array(LoreEntryOut).catch([]).default([]),
});
export type CanonWorldOut = z.infer<typeof CanonWorldOut>;

export const canonWorldSpec: JsonSpec<CanonWorldOut> = {
  name: 'fanfic_world',
  schema: CanonWorldOut,
  example: {
    locations: [{ name: '地点名（照抄原作）', description: '描述（60～120 字）：样子、氛围、在故事里的作用，照原作写', connections: ['相连的地点名'] }],
    lore: [{ title: '条目名（照抄原作）', category: '分类：组织、物品、能力、地名、习俗……', content: '正文（60～150 字），照原作写', keys: ['触发词'], always: false }],
  },
};

/** 一个地点或术语到这一刻为止的说明。 */
export const thingLines = (t: IndexThing, cut: Cut) => t.descriptions.filter((d) => lineBefore(d.at, cut, { place: t.name }));

const thingText = (t: IndexThing, cut: Cut, title: ChapterTitles) => {
  const lines = thingLines(t, cut);
  return [`## ${t.name}${t.kind ? `（${t.kind}）` : ''}`, ...spread(lines, 6, 2).map((l) => lineText(l, title))].join('\n');
};

/** 这一刻之前出现过的地点、术语，按出现次数排。 */
export function thingsBefore(list: readonly IndexThing[], cut: Cut): IndexThing[] {
  return list.filter((t) => thingLines(t, cut).length > 0).sort((a, b) => b.mentions - a.mentions);
}

export function canonWorldPrompt(x: { head: string; places: IndexThing[]; terms: IndexThing[]; cut: Cut; title: ChapterTitles; locations: number; lore: number; note?: string }): string {
  const parts = [`# 原作\n${x.head}`];
  if (x.places.length) parts.push(`# 原作的地点（到这一刻为止出现过的，按出现次数排）\n\n${x.places.map((t) => thingText(t, x.cut, x.title)).join('\n\n')}`);
  if (x.terms.length) parts.push(`# 原作的术语（组织、物品、能力……）\n\n${x.terms.map((t) => thingText(t, x.cut, x.title)).join('\n\n')}`);
  const ask = [
    '# 要求',
    x.places.length
      ? `- 从上面的地点里挑出故事最可能用到的 ${Math.min(x.locations, x.places.length)} 个写成地点：name 照抄原作的名字，描述照原作写；connections 写相连的地点（也是这几个里的）。`
      : '- 原作里没有可用的地点：locations 留空。',
    x.terms.length
      ? `- 从上面的术语里挑出最重要的 ${Math.min(x.lore, x.terms.length)} 个写成设定集条目：title 照抄原作的名字，正文照原作写，keys 写对话里会提到它的词。`
      : '- 原作里没有可用的术语：lore 留空。',
    '- 只写到这一刻为止的样子。',
  ];
  if (x.note?.trim()) ask.push(`- ${x.note.trim()}`);
  parts.push(ask.join('\n'));
  return parts.join('\n\n');
}

// ───────────── 「原作」这一步：原作前情 ─────────────

/**
 * 这一刻之前的章节摘要。太长时，较早的卷换成卷的摘要，只留最近的章。
 * budget 是大致的字数上限。
 */
export function summariesText(index: SourceIndex, chapters: readonly SourceChapter[], budget = 14_000): { text: string; refs: string[] } {
  const rows = chapters.map((c) => ({ c, s: index.chapters[c.id] ?? '' })).filter((r) => r.s);
  const total = rows.reduce((n, r) => n + r.s.length + r.c.title.length, 0);
  if (total <= budget) return { text: rows.map((r) => `- ${r.c.title}：${r.s}`).join('\n'), refs: rows.map((r) => r.c.id) };
  // 从后往前留章节，前面的按卷收起来
  const kept: typeof rows = [];
  let used = 0;
  for (let i = rows.length - 1; i >= 0; i--) {
    const r = rows[i] as (typeof rows)[number];
    if (used + r.s.length > budget * 0.6) break;
    kept.unshift(r);
    used += r.s.length;
  }
  const earlier = rows.slice(0, rows.length - kept.length);
  const vols: string[] = [];
  for (const r of earlier) if (r.c.volume && !vols.includes(r.c.volume)) vols.push(r.c.volume);
  const volText = vols.map((v) => (index.volumes[v] ? `- ${v}：${index.volumes[v]}` : '')).filter(Boolean);
  // 没有卷摘要的早期章节：均匀挑一些
  const loose = earlier.filter((r) => !r.c.volume || !index.volumes[r.c.volume]);
  const room = Math.max(0, Math.floor((budget - used) / 120));
  const sampled = spread(loose, room, 0).map((r) => `- ${r.c.title}：${clip(r.s, 120)}`);
  const text = [
    ...(volText.length ? ['（较早的卷）', ...volText] : []),
    ...(sampled.length ? ['（较早的章节，节选）', ...sampled] : []),
    '（最近的章节）',
    ...kept.map((r) => `- ${r.c.title}：${r.s}`),
  ].join('\n');
  return { text, refs: rows.map((r) => r.c.id) };
}

export function canonStoryPrompt(x: { head: string; summaries: string; events: IndexEvent[]; title: ChapterTitles; partial?: string; note?: string }): string {
  const parts = [`# 原作\n${x.head}`, `# 到这一刻为止的章节摘要\n${x.summaries}`];
  const key = x.events.filter((e) => e.weight >= 3).slice(-20);
  if (key.length) parts.push(`# 到这一刻为止的关键事件\n${key.map((e) => `- ${e.text}${x.title(e.chapter) ? ` [${x.title(e.chapter)}]` : ''}`).join('\n')}`);
  parts.push(
    [
      '# 要求',
      '写一篇「原作前情」：到这一刻为止原作里发生了什么。800～1500 字，按时间顺序，写清楚主要人物现在的处境、彼此的关系和悬而未决的事。',
      '只写到这一刻为止；不要评论，不要写标题，直接输出正文。',
      ...(x.partial ? [`分歧点在「${x.partial}」中间：这一章的摘要里分歧点之后的事不要写。`] : []),
      ...(x.note?.trim() ? [x.note.trim()] : []),
    ].join('\n'),
  );
  return parts.join('\n\n');
}

/** 原作后来的发展（给导演看）：引擎从后面章节的摘要拼出来，不调模型。 */
export function laterText(index: SourceIndex, after: readonly SourceChapter[], budget = 3000): string {
  const rows = after.map((c) => ({ c, s: index.chapters[c.id] ?? '' })).filter((r) => r.s);
  if (!rows.length) return '';
  const per = Math.max(60, Math.floor(budget / rows.length));
  const picked = rows.length * per > budget * 1.5 ? spread(rows, Math.floor(budget / per), 0) : rows;
  return picked.map((r) => `- ${r.c.title}：${clip(r.s, per)}`).join('\n');
}

// ───────────── 后面每一步多一段"原作" ─────────────

export interface FanficMaterial {
  head: string;
  /** 原作前情（「原作」这一步写的，world 里的 story/canon.md）。 */
  story: string;
  /** 这一刻之前的地点、术语（世界观那一步用）。 */
  things: string;
  /** 各卷摘要（世界观那一步用）。 */
  volumes: string;
  /** 沿原作走：起点之后的关键事件，带编号（剧情图那一步用）。 */
  events: IndexEvent[];
  title: ChapterTitles;
  /** 原作后来的发展（给导演看时才有）。 */
  later: string;
}

/** 沿原作走：剧情图里的幕对应哪几件原作事件（编号从 1 开始）。 */
export function followEventsText(events: readonly IndexEvent[], title: ChapterTitles): string {
  return events.map((e, i) => `E${i + 1} ${e.text}${title(e.chapter) ? ` [${title(e.chapter)}]` : ''}${e.fork ? '（岔路口）' : ''}`).join('\n');
}

/** 交给创世后面每一步的"原作"一段。 */
export function fanficSection(f: FanficInfo, step: GenesisStepId, m: FanficMaterial): string {
  const parallel = f.entry === 'parallel';
  const parts = [`# 原作\n${m.head}`];
  parts.push(
    parallel
      ? '原作角色的性格、说话方式和彼此的关系已经写好并锁住，照着演；世界观、地点、时代按新设定写，不要搬用原作的地名、组织和事件。'
      : '标了「原作」的角色、地点和设定来自原作，已经写好并锁住：不要改它们；新写的内容要和它们相容，不要编造和原作矛盾的事。',
  );
  if (!parallel && m.story.trim()) parts.push(`## 原作前情\n${clip(m.story.trim(), step === 'brief' ? 1200 : 2000)}`);
  switch (step) {
    case 'brief':
      parts.push(
        parallel
          ? '简报的题材、基调、时代按新设定写；文风照原作（已经学好了）。世界名要能看出是哪部作品的平行世界。'
          : '简报的题材、基调、时代照原作；文风已经从原作学好了。世界名可以就用原作名，也可以点出这次的分歧。',
      );
      break;
    case 'worldview':
      if (parallel) {
        parts.push('世界观按新设定重写：人物还是原作的人物，但世界换成新设定。');
      } else {
        if (m.volumes) parts.push(`## 原作各卷的摘要\n${m.volumes}`);
        if (m.things) parts.push(`## 原作的地点和设定（到这一刻为止）\n${m.things}`);
        parts.push(
          f.entry === 'follow'
            ? '按原作写世界观（历史、势力、规则、现在的局势），写到起点那一刻为止。'
            : '按原作写世界观（历史、势力、规则），最后一节写「现在的局势」：这次的改变之后是什么局面。',
        );
      }
      break;
    case 'cast':
      parts.push(
        f.protagonist.kind === 'original'
          ? '原作角色已经写好（见「已经定了的角色」）。主角是原创角色：按上面的说明写主角，要能放进原作的世界里；新加的其他角色也是原创的。'
          : '原作角色已经写好（见「已经定了的角色」）。新加的角色是原创的，要能放进原作的世界里，和原作角色有联系。',
      );
      break;
    case 'locations':
    case 'lore':
      if (!parallel) parts.push(`原作的${step === 'lore' ? '设定' : '地点'}已经写好，只补原作里没有、但这个故事需要的。`);
      break;
    case 'plot':
      if (f.entry === 'follow' && m.events.length) {
        parts.push(`## 原作接下来的关键事件（按顺序）\n${followEventsText(m.events, m.title)}`);
        parts.push(
          [
            '主线的幕按这些事件的顺序排：一幕对应一件或几件事，在这一幕的 canon 里写对应的事件编号（例如 ["E1", "E2"]）。',
            '标了岔路口的事件，那一幕加一个出口，通向原作没写的支线（你来写，canon 留空）；支线可以回到主线，也可以有自己的结局。',
            '跟着原作的选择一直走，最后走到原作的结局。',
          ].join('\n'),
        );
      } else if (f.entry === 'whatif') {
        parts.push('剧情从分歧那一刻开始：第一幕就是这次改变直接带来的局面；之后的走向按这次改变新写，不要写回原作的老路。');
      }
      if (m.later && f.later === 'director' && f.entry !== 'follow') {
        parts.push(`## 原作后来的发展（给你参考：可以借后面的伏笔和人物，但走向由这次的改变决定）\n${m.later}`);
      }
      break;
    case 'opening':
      parts.push(
        f.entry === 'follow' ? '开场放在起点那一刻，引向第一幕。' : f.entry === 'whatif' ? '开场放在分歧的那一刻：这次的改变刚刚发生。' : '开场按新设定写，引向第一幕。',
      );
      break;
    case 'canon':
      break;
  }
  return parts.join('\n\n');
}

/** 世界观那一步用的地点、术语（名字和一句说明）。 */
export function thingsLine(list: readonly IndexThing[], cut: Cut, n: number): string {
  return list
    .slice(0, n)
    .map((t) => {
      const d = thingLines(t, cut).at(-1);
      return `- ${t.name}${t.kind ? `（${t.kind}）` : ''}${d ? `：${clip(d.text, 80)}` : ''}`;
    })
    .join('\n');
}

// ───────────── 让 AI 想几个如果 ─────────────

const WhatIfOut = z.object({
  ideas: z
    .array(
      z.preprocess(
        (v) => (typeof v === 'string' ? { text: v } : v),
        z.object({ text: text.default(''), why: text.default('') }),
      ),
    )
    .catch([])
    .default([]),
});
export type WhatIfOut = z.infer<typeof WhatIfOut>;

export const whatIfSpec: JsonSpec<WhatIfOut> = {
  name: 'fanfic_whatif',
  schema: WhatIfOut,
  example: {
    ideas: [{ text: '如果她那天没有上车（一句话，20～40 字，以"如果"开头）', why: '为什么有意思：会改变什么（20～40 字）' }],
  },
};

export function whatIfPrompt(x: { book: BookInfo; label: string; around: IndexEvent[]; at: IndexEvent | null; summary: string; title: ChapterTitles; n: number }): string {
  const parts = [`# 原作\n${bookLine(x.book)}`, `# 选的时刻\n${x.label}`];
  if (x.summary) parts.push(`# 这一章的摘要\n${x.summary}`);
  if (x.around.length) {
    parts.push(
      `# 这一刻前后的事\n${x.around
        .map((e) => `${e === x.at ? '→ ' : '- '}${e.text}${x.title(e.chapter) ? ` [${x.title(e.chapter)}]` : ''}${e.fork ? '（岔路口）' : ''}`)
        .join('\n')}`,
    );
  }
  parts.push(
    [
      '# 要求',
      `写 ${x.n} 个"如果……"：在这一刻改变一件事，让之后的故事走上和原作不同的路。`,
      '- 每个都要具体（改的是谁、做了什么不一样的决定、发生了什么不一样的事），能直接拿来开一个故事；',
      '- 彼此要不一样：有改人物选择的，有改意外的，有改关系的；',
      '- 改变要发生在这一刻，不要用这一刻之后才知道的事。',
    ].join('\n'),
  );
  return parts.join('\n\n');
}

