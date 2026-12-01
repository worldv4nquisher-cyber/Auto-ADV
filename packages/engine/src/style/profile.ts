/**
 * 文风画像和候选段落（23.6）：引擎自己数，不调模型。
 *
 * - 画像：平均句长和段长、对话占多少、叙述人称、对话的引号、标点习惯、常见的说话动词；
 * - 候选段落：从全文里均匀地挑一批 150～500 字的段落（按段落切，叙述多的、对话多的都有），交给模型挑例段；
 * - 台词候选：从一段文字里找出引号里的话（给"从文字学说话方式"用）。
 */
import type { Pov, ProseProfile } from '@auto-adv/schema';

/** 长文只数均匀取的一部分（最多这么多字），一千万字的书也很快。 */
const SAMPLE_MAX = 400_000;
const WINDOW = 8_000;

const OPEN = new Map([
  ['「', '」'],
  ['『', '』'],
  ['“', '”'],
]);
const CLOSE = new Set(['」', '』', '”']);

/** 常见的说话动词（长的在前，先匹配长的）。 */
const VERBS = [
  '冷笑道', '低声道', '轻声道', '笑着说', '大声说', '小声说', '自言自语',
  '说道', '笑道', '问道', '答道', '叹道', '喝道', '骂道', '叫道', '喊道', '怒道', '哼道', '嚷道', '回道', '接道', '吼道',
  '回答', '嘀咕', '低语', '开口', '补充', '喃喃', '大喊', '大叫', '追问', '反问', '抱怨', '嘟囔',
  '说', '道', '问', '答', '喊', '叫', '笑', '叹', '嚷', '吼', '骂', '哼',
];

/** 长文均匀取几段（对齐到行首行尾）接起来；短的原样返回。 */
export function sampleText(text: string, max = SAMPLE_MAX): string {
  if (text.length <= max) return text;
  const n = Math.max(2, Math.ceil(max / WINDOW));
  const step = (text.length - WINDOW) / (n - 1);
  const parts: string[] = [];
  for (let i = 0; i < n; i++) {
    const at = Math.round(i * step);
    const nl = text.lastIndexOf('\n', at);
    const s = nl < 0 ? 0 : nl + 1;
    let e = text.indexOf('\n', s + WINDOW);
    if (e < 0) e = text.length;
    parts.push(text.slice(s, e));
  }
  return parts.join('\n');
}

const round1 = (x: number) => Math.round(x * 10) / 10;
const round3 = (x: number) => Math.round(x * 1000) / 1000;

/** 数文风画像。 */
export function proseProfile(full: string): ProseProfile {
  const text = sampleText(full);
  // 引号里外分开（引号没配上的，到段尾为止）
  let inside = 0;
  let depth = 0;
  let straight = false;
  const opens = { corner: 0, curly: 0, straight: 0 };
  const outside: string[] = [];
  for (const ch of text) {
    if (OPEN.has(ch)) {
      depth++;
      if (ch === '“') opens.curly++;
      else opens.corner++;
    } else if (CLOSE.has(ch) && depth > 0) depth--;
    else if (ch === '"') {
      if (!straight && depth === 0) opens.straight++;
      straight = !straight;
    } else if (ch === '\n') {
      depth = 0;
      straight = false;
      outside.push(ch);
    } else if (depth > 0 || straight) {
      if (!/\s/.test(ch)) inside++;
    } else outside.push(ch);
  }
  const outsideText = outside.join('');

  const visible = text.replace(/\s+/g, '');
  const chars = visible.length;
  const k = chars / 1000 || 1;
  const outsideChars = outsideText.replace(/\s+/g, '').length;
  const ko = outsideChars / 1000 || 1;

  // 句子：句末标点（后面可以跟引号）或者换行
  const sentences = (text.match(/[^。！？!?…\n]+(?:[。！？!?…]+[」』”"]*)?/g) ?? [])
    .map((s) => s.replace(/\s+/g, ''))
    .filter((s) => s.replace(/[\p{P}\p{S}]/gu, '').length > 0);
  const paragraphs = text
    .split('\n')
    .map((s) => s.replace(/\s+/g, ''))
    .filter(Boolean);

  const count = (re: RegExp, s: string) => s.match(re)?.length ?? 0;
  const first = count(/我/g, outsideText);
  const second = count(/[你您]/g, outsideText);
  const third = count(/[他她]/g, outsideText);
  const persons = { first: round1(first / ko), second: round1(second / ko), third: round1(third / ko) };
  let pov: Pov = 'third';
  if (persons.second >= 6 && persons.second > persons.first) pov = 'second';
  else if (persons.first >= 4 && persons.first >= persons.third * 0.4) pov = 'first';

  const totalOpens = opens.corner + opens.curly + opens.straight;
  let quotes: ProseProfile['quotes'] = 'none';
  if (totalOpens >= Math.max(3, chars / 5000)) {
    const top = Object.entries(opens).sort((a, b) => b[1] - a[1])[0] as [keyof typeof opens, number];
    quotes = top[1] / totalOpens >= 0.8 ? top[0] : 'mixed';
  }

  const verbCount = new Map<string, number>();
  // 说话动词在引号前（他说：「……」）或者引号后（「……」他问道。）
  const verbAt = (s: string) => {
    const v = VERBS.find((x) => s.endsWith(x));
    if (v) verbCount.set(v, (verbCount.get(v) ?? 0) + 1);
  };
  for (const m of text.matchAll(/([\u4e00-\u9fff]{1,6})[：:，,]?\s*[「『“"]/g)) verbAt(m[1] ?? '');
  for (const m of text.matchAll(/[」』”"]([\u4e00-\u9fff]{1,6})[。，,：:！？!?]/g)) verbAt(m[1] ?? '');
  const verbs = [...verbCount.entries()]
    .filter(([, n]) => n >= 2)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 6)
    .map(([v]) => v);

  return {
    chars,
    sentence: round1(sentences.length ? sentences.reduce((n, s) => n + s.length, 0) / sentences.length : 0),
    paragraph: round1(paragraphs.length ? paragraphs.reduce((n, s) => n + s.length, 0) / paragraphs.length : 0),
    dialogue: round3(chars ? inside / chars : 0),
    persons,
    pov,
    quotes,
    marks: {
      ellipsis: round1(count(/…+|\.{3,}/g, text) / k),
      dash: round1(count(/—+|-{2,}/g, text) / k),
      exclaim: round1(count(/[！!]/g, text) / k),
      question: round1(count(/[？?]/g, text) / k),
    },
    verbs,
  };
}

const POV_TEXT: Record<Pov, string> = { first: '第一人称', second: '第二人称', third: '第三人称' };
const QUOTE_TEXT: Record<ProseProfile['quotes'], string> = {
  corner: '「」',
  curly: '“”',
  straight: '""',
  mixed: '几种引号混着用',
  none: '几乎没有对话',
};

/** 画像写成一段话（给模型参考，也给界面的提示用）。 */
export function profileText(p: ProseProfile): string {
  return [
    `平均句长 ${p.sentence} 字，平均段长 ${p.paragraph} 字`,
    `对话占 ${Math.round(p.dialogue * 100)}%`,
    `引号外每千字"我" ${p.persons.first} 次、"你" ${p.persons.second} 次、"他/她" ${p.persons.third} 次（看起来是${POV_TEXT[p.pov]}）`,
    `对话用${QUOTE_TEXT[p.quotes]}`,
    `每千字省略号 ${p.marks.ellipsis} 处、破折号 ${p.marks.dash} 处、感叹号 ${p.marks.exclaim} 个、问号 ${p.marks.question} 个`,
    p.verbs.length ? `常见的说话动词：${p.verbs.join('、')}` : '',
  ]
    .filter(Boolean)
    .join('；');
}

// ───────────── 候选段落 ─────────────

/** 一段可以挑的原文范围（一章正文）。title 是章名：正文第一行就是章名时跳过它。 */
export interface TextRange {
  start: number;
  end: number;
  title?: string;
}

export interface Candidate {
  /** 在全文里的位置。 */
  at: number;
  text: string;
  /** 引号里的字占多少。 */
  dialogue: number;
}

const MIN_LEN = 150;
const MAX_LEN = 500;

/** 引号里的字占多少（粗算）。 */
function dialogueShare(s: string): number {
  let inside = 0;
  let depth = 0;
  let all = 0;
  for (const ch of s) {
    if (OPEN.has(ch)) depth++;
    else if (CLOSE.has(ch)) depth = Math.max(0, depth - 1);
    else if (ch === '\n') depth = 0;
    else if (!/\s/.test(ch)) {
      all++;
      if (depth > 0) inside++;
    }
  }
  return all ? inside / all : 0;
}

/** 去掉每段开头的缩进（全角空格、空格、制表符）：例段只看写法，缩进交给模型是噪音。 */
const unindent = (s: string) => s.replace(/^[ \t\u3000]+/gm, '');

/** 从 pos 所在的行开始，往后凑一段 150～500 字的段落（不出这一章）。 */
function segmentAt(text: string, r: TextRange, pos: number): Candidate | null {
  let s = text.lastIndexOf('\n', pos - 1) + 1;
  if (s < r.start) s = r.start;
  // 章名那一行跳过
  if (r.title && s === r.start) {
    const eol = text.indexOf('\n', s);
    const line = text.slice(s, eol < 0 || eol > r.end ? r.end : eol).trim();
    if (line && line === r.title.trim()) s = eol < 0 ? r.end : eol + 1;
  }
  // 跳过空行
  while (s < r.end && text[s] === '\n') s++;
  if (s >= r.end) return null;
  let e = s;
  for (;;) {
    let eol = text.indexOf('\n', e);
    if (eol < 0 || eol > r.end) eol = r.end;
    const len = eol - s;
    if (len > MAX_LEN) {
      if (e > s && e - 1 - s >= MIN_LEN) {
        e = e - 1; // 上一行行尾
        break;
      }
      // 一行就超了：在句末断开
      const cut = text.slice(s, s + MAX_LEN);
      const m = /[\s\S]*[。！？!?…][」』”"]?/.exec(cut);
      e = s + (m && m[0].length >= MIN_LEN ? m[0].length : MAX_LEN);
      break;
    }
    e = eol;
    if (len >= MIN_LEN || eol >= r.end) break;
    e = eol + 1;
  }
  const lead = /^[ \t\u3000]*/.exec(text.slice(s, e))?.[0].length ?? 0;
  const body = unindent(text.slice(s + lead, e).replace(/\s+$/, ''));
  if (body.replace(/\s+/g, '').length < Math.min(MIN_LEN, 60)) return null;
  return { at: s + lead, text: body, dialogue: dialogueShare(body) };
}

/**
 * 从这些范围里均匀地挑 n 段候选。相邻的位置轮流偏向叙述多的和对话多的：
 * 从目标位置往后看三段，挑和这一轮要的那种最像的。
 */
export function pickCandidates(text: string, ranges: TextRange[], n: number): Candidate[] {
  const rs = ranges.filter((r) => r.end > r.start);
  const total = rs.reduce((x, r) => x + (r.end - r.start), 0);
  if (!total || n <= 0) return [];
  // 整个不到一段的长度：整段就是唯一的候选
  if (total <= MAX_LEN) {
    const r = rs[0] as TextRange;
    const all = unindent(rs.map((x) => text.slice(x.start, x.end)).join('\n').trim());
    return all ? [{ at: r.start, text: all, dialogue: dialogueShare(all) }] : [];
  }
  const out: Candidate[] = [];
  const taken: [number, number][] = [];
  const overlaps = (c: Candidate) => taken.some(([a, b]) => c.at < b && c.at + c.text.length > a);
  const locate = (offset: number): { r: TextRange; pos: number } => {
    let left = offset;
    for (const r of rs) {
      const len = r.end - r.start;
      if (left < len) return { r, pos: r.start + left };
      left -= len;
    }
    const last = rs.at(-1) as TextRange;
    return { r: last, pos: last.end - 1 };
  };
  for (let i = 0; i < n; i++) {
    const { r, pos } = locate(Math.floor(((i + 0.5) * total) / n));
    const wantDialogue = i % 2 === 1;
    const options: Candidate[] = [];
    let p = pos;
    for (let j = 0; j < 3 && p < r.end; j++) {
      const c = segmentAt(text, r, p);
      if (!c) break;
      if (!overlaps(c)) options.push(c);
      p = c.at + c.text.length + 1;
    }
    if (!options.length) continue;
    const best = [...options].sort((a, b) => (wantDialogue ? b.dialogue - a.dialogue : a.dialogue - b.dialogue))[0] as Candidate;
    out.push(best);
    taken.push([best.at, best.at + best.text.length]);
  }
  return out.sort((a, b) => a.at - b.at);
}

// ───────────── 台词候选 ─────────────

/** 从一段文字里找出引号里的话；没有引号就一行一句。最多 max 句（均匀取）。 */
export function quoteCandidates(text: string, max = 40): string[] {
  const found: string[] = [];
  for (const m of text.matchAll(/「([^「」\n]{2,200})」|『([^『』\n]{2,200})』|“([^“”\n]{2,200})”|"([^"\n]{2,200})"/g)) {
    const q = (m[1] ?? m[2] ?? m[3] ?? m[4] ?? '').trim();
    if (q && !found.includes(q)) found.push(q);
  }
  if (!found.length) {
    for (const line of text.split('\n')) {
      const q = line.trim().replace(/^[-*·•]\s*/, '');
      if (q && q.length <= 200 && !found.includes(q)) found.push(q);
    }
  }
  if (found.length <= max) return found;
  return Array.from({ length: max }, (_, i) => found[Math.floor((i * found.length) / max)] as string);
}
