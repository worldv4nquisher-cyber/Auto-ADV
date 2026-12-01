/**
 * 学文风和说话方式（23.6）的提示词、要求的输出和引擎的核对。
 * 例段、例句都由模型按编号挑，引擎照编号取原文，所以一定是原文。
 */
import type { Pov, ProseProfile } from '@auto-adv/schema';
import { z } from 'zod';
import { text } from '../genesis/specs.ts';
import type { JsonSpec } from '../llm/structured.ts';
import { type BookInfo, bookLine } from '../sources/extract.ts';
import { type Candidate, profileText } from './profile.ts';

export const STYLE_SYSTEM = [
  '你在帮一个视觉小说生成器学一段文字的写法。之后 AI 演出时会照着你写的文风说明、挑的例段和例句来写，',
  '所以说明要具体、能照着写；例段和例句要最能代表这种写法。只看写法，不评价、不复述情节。',
].join('\n');

/** 编号列表：模型可能写成字符串、"1、3、5"、带〔〕的。 */
export const nums = z
  .preprocess((v) => {
    if (typeof v === 'number') return [v];
    if (typeof v === 'string') return (v.match(/\d+/g) ?? []).map(Number);
    if (Array.isArray(v)) return v.map((x) => (typeof x === 'number' ? x : Number(String(x).match(/\d+/)?.[0] ?? NaN))).filter((x) => Number.isFinite(x));
    return [];
  }, z.array(z.number()))
  .catch([]);

const povOut = z
  .preprocess((v) => {
    const s = String(v ?? '').toLowerCase();
    if (s.includes('first') || s.includes('第一')) return 'first';
    if (s.includes('second') || s.includes('第二')) return 'second';
    if (s.includes('third') || s.includes('第三')) return 'third';
    return null;
  }, z.enum(['first', 'second', 'third']).nullable())
  .catch(null);

// ───────────── 文风 ─────────────

const StyleOut = z.object({
  picks: nums,
  description: text.default(''),
  pov: povOut,
});
export type StyleOut = z.infer<typeof StyleOut>;

export const styleSpec: JsonSpec<StyleOut> = {
  name: 'style_learn',
  schema: StyleOut,
  example: {
    picks: [2, 7, 13, 21],
    description: '文风说明，200～400 字：叙述视角、句式和节奏、描写的侧重、对话怎么写、常用的修辞、不用的写法',
    pov: 'first | second | third',
  },
};

export interface StyleSource {
  /** 原作的书名、作者（贴的文字、文件没有就不写）。 */
  book?: BookInfo | null;
  /** 贴的文字或文件名。 */
  label?: string;
}

export function stylePrompt(src: StyleSource, profile: ProseProfile, cands: Candidate[]): string {
  const few = cands.length <= 3;
  return [
    src.book ? `# 作品\n${bookLine(src.book)}\n` : src.label ? `# 文字\n${src.label}\n` : '',
    '# 引擎数的文风画像',
    profileText(profile),
    '',
    '# 候选段落（都是原文）',
    ...cands.map((c, i) => `〔${i + 1}〕\n${c.text}`),
    '',
    '# 要写的',
    few
      ? `1. picks：候选段落里能当例段的写编号（最多 ${cands.length} 段）；`
      : '1. picks：从候选段落里挑 3～6 段最能代表这种写法的（叙述多的、对话多的都要有），写编号；',
    '2. description：文风说明，200～400 字。写成能照着写的要求：叙述视角、句式（长短、节奏）、描写的侧重（动作、心理、环境、感官）、对话怎么写（引号、说话动词、口语的程度）、常用的修辞、不用的写法。不要评价，不要复述情节，不要提人名和地名；',
    '3. pov：叙述人称。first 是"我"在叙述，second 是用"你"叙述，third 是第三人称。',
  ]
    .filter((x) => x !== '')
    .join('\n');
}

export interface StyleResult {
  description: string;
  pov: Pov;
  /** 挑中的候选（按原文顺序）。 */
  picks: Candidate[];
}

/** 核对：编号必须在范围里，去重，最多 6 段；一段也没挑就按顺序取前三段。说明太短的算没写。 */
export function checkStyle(out: StyleOut, cands: Candidate[], fallbackPov: Pov): StyleResult {
  const seen = new Set<number>();
  const picks: Candidate[] = [];
  for (const n of out.picks) {
    const i = Math.round(n) - 1;
    const c = cands[i];
    if (!c || seen.has(i)) continue;
    seen.add(i);
    picks.push(c);
    if (picks.length >= 6) break;
  }
  if (!picks.length) picks.push(...cands.slice(0, 3));
  picks.sort((a, b) => a.at - b.at);
  return { description: out.description.trim().slice(0, 1200), pov: out.pov ?? fallbackPov, picks };
}

/** 说明为空时让模型重写。 */
export function validateStyle(v: StyleOut): string | null {
  return v.description.trim().length < 30 ? 'description 太短了：写 200～400 字的文风说明' : null;
}

// ───────────── 说话方式 ─────────────

const SpeechPersonOut = z.object({
  name: text.default(''),
  style: text.default(''),
  picks: nums,
});
const SpeechOut = z.object({ people: z.array(SpeechPersonOut.catch({ name: '', style: '', picks: [] })).catch([]) });
export type SpeechOut = z.infer<typeof SpeechOut>;

export const speechSpec: JsonSpec<SpeechOut> = {
  name: 'speech_learn',
  schema: SpeechOut,
  example: {
    people: [{ name: '名单里的名字', style: '说话方式，一句话，30～80 字', picks: [1, 4, 6] }],
  },
};

export interface SpeechPerson {
  name: string;
  aliases?: string[];
  /** 一句话介绍（知道的第一件事）。 */
  line?: string;
  quotes: string[];
}

export function speechPrompt(src: StyleSource, people: SpeechPerson[], picks: number): string {
  return [
    src.book ? `# 作品\n${bookLine(src.book)}\n` : '',
    '# 人物和他们的原文台词',
    ...people.flatMap((p) => [
      `## ${p.name}${p.aliases?.length ? `（又叫${p.aliases.slice(0, 6).join('、')}）` : ''}${p.line ? `：${p.line}` : ''}`,
      ...p.quotes.map((q, i) => `〔${i + 1}〕${q}`),
      '',
    ]),
    '# 要写的',
    `每个人一条：name 照上面写；picks 挑 ${picks} 句最能体现他说话特点的台词（口癖、语气、自称和怎么称呼别人），写这个人名下的编号，不够就全挑；style 写一句话的说话方式（30～80 字）：语气、口癖、自称和称呼、句子长短。`,
  ]
    .filter((x) => x !== '')
    .join('\n');
}

export interface SpeechResult {
  name: string;
  style: string;
  /** 挑中的台词在这个人台词里的下标。 */
  picks: number[];
}

/** 核对：名字要对得上，编号要在这个人的台词范围里；一句也没挑的按顺序取 picks 句。 */
export function checkSpeech(out: SpeechOut, people: SpeechPerson[], picks: number): SpeechResult[] {
  const res: SpeechResult[] = [];
  for (const p of people) {
    const hit = out.people.find((x) => x.name.trim() === p.name) ?? (people.length === 1 ? out.people[0] : undefined);
    const idx: number[] = [];
    for (const n of hit?.picks ?? []) {
      const i = Math.round(n) - 1;
      if (i >= 0 && i < p.quotes.length && !idx.includes(i)) idx.push(i);
      if (idx.length >= picks) break;
    }
    if (!idx.length) for (let i = 0; i < Math.min(picks, p.quotes.length); i++) idx.push(i);
    res.push({ name: p.name, style: (hit?.style ?? '').trim().slice(0, 300), picks: idx });
  }
  return res;
}
