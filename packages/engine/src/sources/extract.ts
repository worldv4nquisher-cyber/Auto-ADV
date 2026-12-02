/**
 * 分块抽取（23.3）：每一块的提示词、要求的输出、引擎的核对。
 * 每块调一次「读原作」模型；块和块之间互不依赖。台词必须能在这一块的原文里找到，找不到的丢掉；
 * 关系、事件里提到的人必须是这一块里的人；格式不对的条目丢掉，不让整块失败。
 */
import type { NoteEvent, NotePart, NotePerson, NoteQuote, NoteThing, SourceChapter, SourceChunk, SourceManifest, SourceReadMode } from '@auto-adv/schema';
import { z } from 'zod';
import { bool, list, text } from '../genesis/specs.ts';
import type { JsonSpec } from '../llm/structured.ts';

/** 读原作的系统提示词。 */
export const READER_SYSTEM = [
  '你在帮一个视觉小说生成器读小说原文，把人物、地点、术语、事件和台词整理成结构化的笔记，后面会用这些笔记建同人世界。',
  '只写给你的这一段原文里写到的内容：不要补充你知道的、这一段没写的东西，不要猜后面的剧情。',
  '名字、称呼、台词都照原文写，不要翻译、不要改写。',
].join('\n');

// ───────────── 块里的几段 ─────────────

/** 块里的一段（一章，或者一章被切开的一部分）。 */
export interface ChunkPart {
  /** 在块正文里的起点。 */
  at: number;
  chapter: SourceChapter;
}

/** 块正文里每一章从哪里开始（块正文是几段原文用换行接起来的）。 */
export function chunkParts(chunk: SourceChunk, chapters: SourceChapter[]): ChunkPart[] {
  const byId = new Map(chapters.map((c) => [c.id, c]));
  const out: ChunkPart[] = [];
  for (const id of chunk.chapters) {
    const ch = byId.get(id);
    if (!ch) continue;
    let base = 0;
    for (const [a, b] of chunk.ranges) {
      if (ch.start < b && ch.end > a) {
        out.push({ at: base + Math.max(0, ch.start - a), chapter: ch });
        break;
      }
      base += b - a + 1;
    }
  }
  return out.sort((x, y) => x.at - y.at);
}

/** 块正文前面标上〔1〕〔2〕……，告诉模型每一章从哪里开始。 */
export function markedBody(body: string, parts: ChunkPart[]): string {
  if (!parts.length) return body;
  const out: string[] = [];
  parts.forEach((p, i) => {
    const end = parts[i + 1]?.at ?? body.length;
    out.push(`〔${i + 1}〕\n${body.slice(p.at, end).replace(/^\n+|\n+$/g, '')}`);
  });
  // 第一段前面的文字（正常不会有）
  const head = body.slice(0, parts[0]?.at ?? 0).trim();
  return [head, ...out].filter(Boolean).join('\n\n');
}

// ───────────── 提示词 ─────────────

export interface BookInfo {
  title: string;
  author: string;
  note: string;
}

export function bookLine(b: BookInfo): string {
  return [`《${b.title}》`, b.author ? `作者：${b.author}` : '', b.note ? `（${b.note}）` : ''].filter(Boolean).join(' ');
}

function rangeLine(parts: ChunkPart[]): string {
  const first = parts[0]?.chapter;
  const last = parts.at(-1)?.chapter;
  if (!first || !last) return '';
  const vol = first.volume ? `${first.volume} · ` : '';
  return first.id === last.id ? `${vol}「${first.title}」` : `${vol}「${first.title}」到「${last.title}」`;
}

/** 人物的写法；正文（story）里状态变化还要写发生在第几章（同人的分歧点按它判断谁那时已经不在了）。 */
const peopleRules = (story: boolean) =>
  [
    '- people：这一段里出场或者被提到的、有名字的人物（只有"老板""那个少年"这类称呼、没有名字的路人不写）。',
    '  - name：这一段里最常用的叫法（一般是全名）；aliases：这一段里对他的其他叫法（小名、外号、"姓+头衔"、敬称……），没有就空着；',
    '  - facts：这一段里知道的关于他的事，一条一句：外貌、身份、性格、经历、能力，最多 8 条；',
    '  - relations：和这一段里其他人物的关系（to 写对方在 people 里的 name，relation 写一个词或一句话）；',
    story
      ? '  - changes：这一段里他的状态变化（受伤、死去、离开、加入某一方、身份或关系改变……），每条写 text（一句话）和 part（发生在第几章，〔〕里的数字），没有就空着。'
      : '  - changes：这一段里他的状态变化（受伤、死去、离开、加入某一方、身份或关系改变……），没有就空着。',
  ].join('\n');
const THING_RULES = [
  '- places：地点，name 加一句 description。',
  '- terms：组织、门派、功法、物品、种族、专有名词……，name、kind（类别，两三个字）、description（一句话解释）。',
].join('\n');

/** 一块正文的提示词。 */
export function storyPrompt(book: BookInfo, parts: ChunkPart[], marked: string): string {
  const n = parts.length;
  return [
    '# 作品',
    bookLine(book),
    '',
    '# 这一段',
    `${rangeLine(parts)}${n > 1 ? `，共 ${n} 章，原文里用〔1〕到〔${n}〕标出每一章开始的地方` : '，原文开头标着〔1〕'}`,
    '',
    '# 原文',
    marked,
    '',
    '# 要写的',
    peopleRules(true),
    THING_RULES,
    '- events：这一段里发生的事，按发生的顺序，一件一句（谁做了什么、结果怎样）；',
    '  - who 写参与的人（people 里的 name），where 写地点；',
    '  - weight：1 普通、2 重要、3 关键（改变主线的大事）；',
    '  - fork：有人做了一个会改变后面走向的决定（选了一条路、没选另一条），写 true；',
    `  - part：发生在第几章（〔〕里的数字，1 到 ${n}）。`,
    '- quotes：说话多的人各挑 1～3 句最有代表性、最能看出他说话方式的台词。只抄引号里面的话，一个字都不要改，不要加引号，不要省略；speaker 写说话人在 people 里的 name。',
    `- parts：每一章写一段摘要（50～150 字），part 是〔〕里的数字，${n} 章都要写。`,
  ].join('\n');
}

/** 设定资料的提示词：只要人物、地点、术语。 */
export function referencePrompt(book: BookInfo, marked: string): string {
  return [
    '# 作品',
    bookLine(book),
    '',
    '# 这一段',
    '这一段是设定资料（设定集、百科、人物介绍这类），不是正文，没有时间顺序。',
    '',
    '# 原文',
    marked,
    '',
    '# 要写的',
    peopleRules(false),
    THING_RULES,
  ].join('\n');
}

/** 只有作品名：凭模型的记忆，分三次问。 */
export function memoryPrompt(book: BookInfo, what: 'm-people' | 'm-world' | 'm-events'): string {
  const head = [
    '# 作品',
    bookLine(book),
    '',
    '这部作品没有给原文，请凭你的记忆整理。只写你确定的；不确定的不写，不要编，不要混进别的作品。',
    '如果你不知道这部作品（或者分不清是哪一部），known 写 false，其余留空。',
    '',
    '# 要写的',
  ];
  if (what === 'm-people') {
    return [
      ...head,
      '- people：主要人物，按重要程度排，最多 30 个。',
      '  - name：最常用的叫法；aliases：其他叫法；',
      '  - facts：关于他的事，一条一句（外貌、身份、性格、经历、能力），最多 10 条；',
      '  - relations：和其他人物的关系（to 写对方在 people 里的 name）；',
      '  - changes：故事里他经历的大变化（按发生的顺序），没有就空着。',
    ].join('\n');
  }
  if (what === 'm-world') {
    return [
      ...head,
      '- places：主要地点，最多 30 个，name 加一句 description。',
      '- terms：组织、门派、功法、物品、种族、专有名词……，最多 40 个，name、kind（类别，两三个字）、description（一句话解释）。',
    ].join('\n');
  }
  return [
    ...head,
    '- events：主线上的事件，按发生的顺序，最多 60 件，一件一句；',
    '  - who 写参与的人（用最常用的叫法），where 写地点；',
    '  - weight：1 普通、2 重要、3 关键；fork：有人做了一个会改变后面走向的决定，写 true。',
  ].join('\n');
}

// ───────────── 输出结构（宽松） ─────────────

const num = (fallback: number) => z.coerce.number().catch(fallback);

/** 状态变化：一句话，或者 { text, part }（正文里写发生在第几章）。 */
const ChangeOut = z
  .preprocess((v) => (v && typeof v === 'object' ? v : { text: v }), z.object({ text, part: num(0).optional() }))
  .catch({ text: '' });
const changeList = z
  .preprocess((v) => (typeof v === 'string' ? [v] : v), z.array(ChangeOut))
  .catch([])
  .default([]);

const PersonOut = z
  .object({
    name: text,
    aliases: list,
    facts: list,
    relations: z
      .array(z.object({ to: text, relation: text }).catch({ to: '', relation: '' }))
      .catch([])
      .default([]),
    changes: changeList,
  })
  .catch({ name: '', aliases: [], facts: [], relations: [], changes: [] });
const ThingOut = z.object({ name: text, kind: text.optional(), description: text }).catch({ name: '', description: '' });
const EventOut = z
  .object({ text, who: list, where: text, weight: num(1), fork: bool, part: num(1).optional() })
  .catch({ text: '', who: [], where: '', weight: 1, fork: false });
const QuoteOut = z.object({ speaker: text, text }).catch({ speaker: '', text: '' });
const PartOut = z.object({ part: num(0), summary: text }).catch({ part: 0, summary: '' });

const arr = <T extends z.ZodType>(item: T) => z.array(item).catch([]).default([]);

export const ChunkOut = z.object({
  people: arr(PersonOut),
  places: arr(ThingOut),
  terms: arr(ThingOut),
  events: arr(EventOut),
  quotes: arr(QuoteOut),
  parts: arr(PartOut),
});
export type ChunkOut = z.infer<typeof ChunkOut>;

export const ReferenceOut = ChunkOut.pick({ people: true, places: true, terms: true });
export const MemoryOut = z.object({
  known: z.preprocess((v) => (typeof v === 'string' ? !['false', '否', 'no', '0'].includes(v.trim().toLowerCase()) : v), z.boolean()).catch(true).default(true),
  people: arr(PersonOut),
  places: arr(ThingOut),
  terms: arr(ThingOut),
  events: arr(EventOut),
});
export type MemoryOut = z.infer<typeof MemoryOut>;

const personExample = {
  name: '人物最常用的叫法',
  aliases: ['这一段里的其他叫法'],
  facts: ['一条一句：外貌、身份、性格、经历'],
  relations: [{ to: '另一个人物的 name', relation: '关系' }],
  changes: ['这一段里的状态变化'],
};
/** 正文的人物：状态变化带上发生在第几章。 */
const storyPersonExample = { ...personExample, changes: [{ text: '这一段里的状态变化', part: 1 }] };
const placeExample = { name: '地点名', description: '一句话' };
const termExample = { name: '术语', kind: '类别', description: '一句话解释' };

export const chunkSpec: JsonSpec<ChunkOut> = {
  name: 'source_chunk',
  schema: ChunkOut,
  example: {
    people: [storyPersonExample],
    places: [placeExample],
    terms: [termExample],
    events: [{ text: '一件事，一句话', who: ['人物的 name'], where: '地点', weight: 2, fork: false, part: 1 }],
    quotes: [{ speaker: '人物的 name', text: '原文里引号中的一句话，一字不改' }],
    parts: [{ part: 1, summary: '这一章的摘要' }],
  },
};

export const referenceSpec: JsonSpec<z.infer<typeof ReferenceOut>> = {
  name: 'source_reference',
  schema: ReferenceOut,
  example: { people: [personExample], places: [placeExample], terms: [termExample] },
};

export const memorySpecs: Record<'m-people' | 'm-world' | 'm-events', JsonSpec<MemoryOut>> = {
  'm-people': { name: 'source_memory_people', schema: MemoryOut, example: { known: true, people: [personExample] } },
  'm-world': { name: 'source_memory_world', schema: MemoryOut, example: { known: true, places: [placeExample], terms: [termExample] } },
  'm-events': {
    name: 'source_memory_events',
    schema: MemoryOut,
    example: { known: true, events: [{ text: '一件事，一句话', who: ['人物'], where: '地点', weight: 2, fork: false }] },
  },
};

// ───────────── 核对 ─────────────

/** 名字整理：去掉首尾空白、引号、括号里的注释。 */
export function cleanName(s: string): string {
  return s
    .replace(/[（(][^）)]*[）)]\s*$/, '')
    .replace(/^[\s"'“”‘’「」『』《》【】]+|[\s"'“”‘’「」『』《》【】]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 60);
}

/** 比较名字用的键（英文不分大小写）。 */
export function nameKey(s: string): string {
  return cleanName(s).toLowerCase();
}

const clip = (s: string, n: number) => s.replace(/\s+/g, ' ').trim().slice(0, n);

const QUOTE_MARKS = /["'“”‘’「」『』〝〞﹁﹂﹃﹄＂＇`]/;
const DASHES = /[—–―－‐-]/;

/**
 * 比对台词用的整理：去掉空白和引号，全角转半角，省略号、破折号连着的算一个。
 * 返回整理后的文字，和每个字对应原文里的位置。
 */
export function matchForm(s: string): { norm: string; map: number[] } {
  let norm = '';
  const map: number[] = [];
  let i = 0;
  for (const ch of s) {
    const at = i;
    i += ch.length;
    if (/\s/.test(ch) || QUOTE_MARKS.test(ch)) continue;
    for (let c of ch.normalize('NFKC').toLowerCase()) {
      if (DASHES.test(c)) c = '-';
      if (c === '…' || c === '⋯') c = '.';
      if ((c === '.' || c === '-' || c === '~' || c === '～') && norm.endsWith(c)) continue;
      if (/\s/.test(c) || QUOTE_MARKS.test(c)) continue;
      norm += c;
      map.push(at);
    }
  }
  return { norm, map };
}

/** 台词在块正文里的位置；找不到是 -1。 */
export function findQuote(body: { norm: string; map: number[] }, quote: string): number {
  const q = matchForm(quote).norm;
  if ([...q].length < 2) return -1;
  const hit = body.norm.indexOf(q);
  return hit < 0 ? -1 : (body.map[hit] ?? -1);
}

export interface Verified {
  parts: NotePart[];
  people: NotePerson[];
  places: NoteThing[];
  terms: NoteThing[];
  events: NoteEvent[];
  quotes: NoteQuote[];
  dropped: { quotes: number; names: number; items: number };
}

/**
 * 核对一块的抽取结果。mode 是 memory 时没有原文：台词不收，事件没有章。
 * body 是块正文（没有标记的），parts 是块里的几章。
 */
export function verify(
  out: Partial<ChunkOut>,
  ctx: { mode: SourceReadMode; body: string; parts: ChunkPart[]; generic: Set<string> },
): Verified {
  const dropped = { quotes: 0, names: 0, items: 0 };

  // 人物：同名的并成一条
  const people: NotePerson[] = [];
  const byKey = new Map<string, NotePerson>();
  for (const p of out.people ?? []) {
    const name = cleanName(p.name);
    if (!name) {
      dropped.items++;
      continue;
    }
    const key = nameKey(name);
    let cur = byKey.get(key);
    if (!cur) {
      cur = { name, aliases: [], facts: [], relations: [], changes: [], changeParts: [] };
      byKey.set(key, cur);
      people.push(cur);
    }
    for (const a of p.aliases.map(cleanName)) if (a && nameKey(a) !== key && !cur.aliases.some((x) => nameKey(x) === nameKey(a))) cur.aliases.push(a);
    for (const f of p.facts.map((x) => clip(x, 300))) if (f && !cur.facts.includes(f)) cur.facts.push(f);
    for (const ch of p.changes) {
      const c = clip(ch.text, 300);
      if (!c || cur.changes.includes(c)) continue;
      cur.changes.push(c);
      // 发生在这一块的第几章（从 0 数）；没写、超出范围的算第一章
      if (ctx.mode === 'story') cur.changeParts.push(Math.min(Math.max(Math.round(ch.part || 1), 1), Math.max(ctx.parts.length, 1)) - 1);
    }
    for (const r of p.relations) {
      const to = cleanName(r.to);
      const relation = clip(r.relation, 100);
      if (to && relation) cur.relations.push({ to, relation });
    }
  }
  for (const p of people) {
    p.aliases = p.aliases.slice(0, 20);
    p.facts = p.facts.slice(0, 12);
    p.changes = p.changes.slice(0, 8);
    p.changeParts = p.changeParts.slice(0, 8);
  }
  // 名字或称呼 → 这一块里的人物（指两个人的称呼不算）
  const who = new Map<string, NotePerson>();
  const twice = new Set<string>();
  for (const p of people) {
    for (const n of [p.name, ...p.aliases]) {
      const k = nameKey(n);
      const had = who.get(k);
      if (had && had !== p) twice.add(k);
      else who.set(k, p);
    }
  }
  for (const k of twice) who.delete(k);
  const resolve = (n: string): string | null => {
    const p = who.get(nameKey(n));
    return p ? p.name : null;
  };
  for (const p of people) {
    const rel: NotePerson['relations'] = [];
    for (const r of p.relations) {
      const to = resolve(r.to);
      if (!to || to === p.name) {
        dropped.names++;
        continue;
      }
      if (!rel.some((x) => x.to === to && x.relation === r.relation)) rel.push({ to, relation: r.relation });
    }
    p.relations = rel.slice(0, 20);
  }

  const things = (list: z.infer<typeof ThingOut>[] | undefined, kind: boolean): NoteThing[] => {
    const res: NoteThing[] = [];
    const seen = new Set<string>();
    for (const t of list ?? []) {
      const name = cleanName(t.name);
      if (!name) {
        dropped.items++;
        continue;
      }
      if (seen.has(nameKey(name))) continue;
      seen.add(nameKey(name));
      res.push({ name, kind: kind ? clip(t.kind ?? '', 20) : '', description: clip(t.description, 300) });
    }
    return res;
  };
  const places = things(out.places, false);
  const terms = things(out.terms, true);

  // 事件：参与的人必须是这一块里的人；章号超出范围的算第一章
  const story = ctx.mode !== 'reference';
  const events: NoteEvent[] = [];
  if (story) {
    for (const e of out.events ?? []) {
      const t = clip(e.text, 300);
      if (!t) {
        dropped.items++;
        continue;
      }
      const names: string[] = [];
      for (const n of e.who) {
        if (ctx.mode === 'memory') {
          const c = cleanName(n);
          if (c && !names.includes(c)) names.push(c);
          continue;
        }
        const r = resolve(n);
        if (!r) dropped.names++;
        else if (!names.includes(r)) names.push(r);
      }
      const part = ctx.mode === 'memory' ? -1 : Math.min(Math.max(Math.round(e.part ?? 1), 1), Math.max(ctx.parts.length, 1)) - 1;
      events.push({
        text: t,
        who: names,
        where: clip(e.where, 60),
        weight: Math.min(Math.max(Math.round(e.weight) || 1, 1), 3),
        fork: e.fork,
        part,
      });
    }
  }

  // 台词：必须在原文里找得到，说话的人必须是这一块里的人
  const quotes: NoteQuote[] = [];
  if (ctx.mode === 'story') {
    const form = matchForm(ctx.body);
    for (const q of out.quotes ?? []) {
      const t = q.text.trim();
      if (!t) continue;
      const speaker = resolve(q.speaker);
      const at = speaker ? findQuote(form, t) : -1;
      if (!speaker || at < 0 || t.length > 400) {
        dropped.quotes++;
        continue;
      }
      // 存原文里的样子（模型可能改了标点）
      const exact = originalSpan(ctx.body, form, t, at) ?? t;
      if (!quotes.some((x) => x.speaker === speaker && x.text === exact)) quotes.push({ speaker, text: exact, at });
    }
  }

  // 每章的摘要
  const parts: NotePart[] = story && ctx.mode === 'story'
    ? ctx.parts.map((p, i) => {
        const hit = (out.parts ?? []).find((x) => Math.round(x.part) === i + 1);
        return { at: p.at, chapter: p.chapter.id, summary: clip(hit?.summary ?? '', 600) };
      })
    : ctx.parts.map((p) => ({ at: p.at, chapter: p.chapter.id, summary: '' }));

  return { parts, people, places, terms, events, quotes, dropped };
}

/** 台词在原文里的原样：从 at 开始，到整理后和台词一样长的地方（连着的省略号、破折号算进去，结尾的引号不算）。 */
function originalSpan(body: string, form: { norm: string; map: number[] }, quote: string, at: number): string | null {
  const q = matchForm(quote).norm;
  const start = form.map.indexOf(at);
  if (start < 0) return null;
  const last = form.map[start + q.length - 1];
  if (last === undefined) return null;
  let end = form.map[start + q.length] ?? body.length;
  while (end > last + 1 && (/\s/.test(body[end - 1] ?? '') || QUOTE_MARKS.test(body[end - 1] ?? ''))) end--;
  return body.slice(at, end);
}

// ───────────── 卷的摘要、合并复核 ─────────────

export const VolumeOut = z.object({ summary: text });
export const volumeSpec: JsonSpec<z.infer<typeof VolumeOut>> = {
  name: 'source_volume',
  schema: VolumeOut,
  example: { summary: '这一卷的摘要，300～600 字' },
};

export function volumePrompt(book: BookInfo, volume: string, chapters: { title: string; summary: string }[]): string {
  return [
    '# 作品',
    bookLine(book),
    '',
    `# 「${volume}」各章的摘要`,
    ...chapters.map((c) => `## ${c.title}\n${c.summary || '（没有摘要）'}`),
    '',
    '# 要写的',
    `summary：把「${volume}」写成一段 300～600 字的摘要：主要人物、发生了什么、到这一卷结尾局面怎样。只根据上面的摘要写。`,
  ].join('\n');
}

export const ReviewOut = z.object({
  merges: z
    .array(z.object({ names: list, reason: text }).catch({ names: [], reason: '' }))
    .catch([])
    .default([]),
  splits: z
    .array(z.object({ person: text, names: list, reason: text }).catch({ person: '', names: [], reason: '' }))
    .catch([])
    .default([]),
});
export type ReviewOut = z.infer<typeof ReviewOut>;

export const reviewSpec: JsonSpec<ReviewOut> = {
  name: 'source_review',
  schema: ReviewOut,
  example: {
    merges: [{ names: ['名单里的一个名字', '名单里的另一个名字'], reason: '为什么是同一个人' }],
    splits: [{ person: '名单里的名字', names: ['要拆出去的称呼'], reason: '为什么这些称呼说的是另一个人' }],
  },
};

export function reviewPrompt(book: BookInfo, people: { name: string; aliases: string[]; mentions: number; range: string; line: string }[]): string {
  return [
    '# 作品',
    bookLine(book),
    '',
    '# 人物名单',
    '下面是按名字和称呼自动合并出来的人物（括号里是别的叫法），按出现的次数排。',
    ...people.map((p, i) => `${i + 1}. ${p.name}${p.aliases.length ? `（${p.aliases.join('、')}）` : ''}：出现 ${p.mentions} 次，${p.range}。${p.line}`),
    '',
    '# 要写的',
    '- merges：名单里其实是同一个人的几条（比如一个用全名、一个用外号），names 写名单里各条的名字；',
    '- splits：某一条里混进了另一个人的称呼（比如两个人都被叫"小王"），person 写这一条的名字，names 写要拆出去的称呼。',
    '只写你有把握的，没有就空着。名字一定要照名单里的写。',
  ].join('\n');
}

/** 给模型看的书名信息。 */
export function bookOf(m: SourceManifest): BookInfo {
  return { title: m.title, author: m.author, note: m.note };
}
