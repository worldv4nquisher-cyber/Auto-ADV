import type { SourceChapter, SourceRole } from '@auto-adv/schema';
import type { DocHeading, ParsedDoc } from './markup.ts';

/**
 * 分章（23.2）：按单独成行、不太长的标题认章节和卷；认出来的太少就按一万字左右分成"段"。
 * 所有章节首尾相接铺满文字：标题那一行就是一章的开头，卷名那一行算进它后面那一章。
 */

const NUM = '[0-9０-９零〇○一二三四五六七八九十百千万两壹贰叁肆伍陆柒捌玖拾佰仟]+';
const SEP = '[\\s:：、.．·•—\\-_|]';
/** 第……章 / 回 / 节 / 话 / 幕。 */
const CHAPTER = new RegExp(`^第\\s*${NUM}\\s*[章回节節话話幕](?!合)(?:${SEP}*(.*))?$`);
/** 第……卷 / 部 / 篇 / 集，卷……，上中下卷。 */
const VOLUME = new RegExp(`^(?:第\\s*${NUM}\\s*[卷部篇集]|卷\\s*${NUM}|[上中下]\\s*[卷部])(?:${SEP}*(.*))?$`);
/** 序章、楔子、尾声、番外…… */
const SPECIAL =
  /^(?:序章|序言|序幕|序|楔子|引子|引言|前言|开篇|開篇|尾声|尾聲|终章|終章|大结局|大結局|后记|後記|番外|外传|外傳|附录|附錄|完本感言|作者的话|作者的話)(?:[\s:：、.．·—\-_]*.{0,30})?$/;
const EN_CHAPTER = /^(?:chapter|ch\.)\s*(?:\d+|[ivxlcdm]+)\b.*$|^(?:prologue|epilogue|interlude|afterword)\b.*$/i;
const EN_VOLUME = /^(?:volume|vol\.|book|part)\s+(?:\d+|[ivxlcdm]+|one|two|three|four|five|six|seven|eight|nine|ten)\b.*$/i;

/** 标题最多多少字（再长就是正文里的一句话）。 */
const MAX_TITLE = 40;
/** 卷名和下一章之间超过这么多字，卷首这段自己算一章。 */
const VOLUME_INTRO = 200;
/** 第一个标题前面的"开头"不到这么多字时默认跳过（多半是书名、作者、网站的话）。 */
const PREAMBLE_SKIP = 300;
/** 没认出章节时，每一"段"大约多少字。 */
export const SEGMENT = 10_000;

/** 去掉网文 txt 常见的「正文」前缀和【】括号。 */
function headingText(line: string): string {
  return line
    .replace(/^正文\s*/, '')
    .replace(/^[【\[〖「]\s*(.+?)\s*[】\]〗」]\s*/, '$1 ')
    .trim();
}

/** 这一行是不是标题。 */
export function classifyLine(line: string): 'chapter' | 'volume' | null {
  if (!line || line.length > MAX_TITLE + 4) return null;
  const t = headingText(line);
  if (!t || t.length > MAX_TITLE || /[。，、；]$/.test(t)) return null;
  if (VOLUME.test(t) || EN_VOLUME.test(t)) return 'volume';
  if (CHAPTER.test(t) || SPECIAL.test(t) || EN_CHAPTER.test(t)) return 'chapter';
  return null;
}

/** 按文字认标题。只有卷没有章时（"第一集"其实是章），卷都当章。 */
export function detectHeadings(lines: string[]): DocHeading[] {
  const out: DocHeading[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? '';
    const kind = classifyLine(line);
    if (kind) out.push({ line: i, level: kind, title: line });
  }
  if (out.length && !out.some((h) => h.level === 'chapter')) for (const h of out) h.level = 'chapter';
  return out;
}

interface Built {
  title: string;
  volume: string;
  line: number;
  skip?: boolean;
  auto?: boolean;
}

/**
 * 一份文字分成章节（还没加上在 text.txt 里的位置）。
 * fallbackTitle：没有标题、又不长时整份算一章用的名字。
 */
export function splitChapters(doc: ParsedDoc, fallbackTitle: string): Built[] {
  const { lines } = doc;
  const offsets = lineOffsets(lines);
  const total = pos(offsets, lines.length);
  if (!total) return [];
  let headings = doc.headings;
  if (!headings || headings.filter((h) => h.level === 'chapter').length < 2) {
    const found = detectHeadings(lines);
    if (!tooFew(found, total)) headings = found;
    else if (!headings || headings.filter((h) => h.level === 'chapter').length === 0) headings = null;
  }
  if (!headings?.length) {
    return total > SEGMENT * 3 ? segments(lines, offsets) : [{ title: fallbackTitle, volume: '', line: 0 }];
  }
  const sorted = [...headings].sort((a, b) => a.line - b.line || (a.level === 'volume' ? -1 : 1));
  const out: Built[] = [];
  let volume = '';
  let pending: { line: number; title: string } | null = null;
  const charsBetween = (from: number, to: number) => {
    let n = 0;
    for (let i = from; i < to; i++) n += lines[i]?.length ?? 0;
    return n;
  };
  const first = sorted[0]?.line ?? 0;
  if (first > 0) {
    const n = charsBetween(0, first);
    if (n > 0) out.push({ title: '开头', volume: '', line: 0, skip: n < PREAMBLE_SKIP });
  }
  for (const h of sorted) {
    if (h.level === 'volume') {
      // 上一个卷名后面没跟章，又有不少字：它自己算一章
      if (pending) out.push({ title: pending.title, volume: pending.title, line: pending.line });
      volume = h.title;
      pending = { line: h.line, title: h.title };
      continue;
    }
    if (pending) {
      if (charsBetween(pending.line + 1, h.line) > VOLUME_INTRO) {
        out.push({ title: pending.title, volume, line: pending.line });
        out.push({ title: h.title, volume, line: h.line });
      } else {
        out.push({ title: h.title, volume, line: pending.line });
      }
      pending = null;
      continue;
    }
    if (out.at(-1)?.line === h.line) continue;
    out.push({ title: h.title, volume, line: h.line });
  }
  if (pending) out.push({ title: pending.title, volume: pending.title, line: pending.line });
  // 第一章从第 0 行开始的话就没有"开头"
  return out.filter((c, i) => i === 0 || c.line > (out[i - 1]?.line ?? -1));
}

/** 认出来的标题太少（几十万字只认出一两个）：不可信。 */
function tooFew(found: DocHeading[], total: number): boolean {
  const n = found.filter((h) => h.level === 'chapter').length;
  if (n === 0) return true;
  if (n < 2 && total > SEGMENT * 3) return true;
  return total / n > SEGMENT * 8;
}

/** 按一万字左右在行尾切成"段"。 */
function segments(lines: string[], offsets: number[]): Built[] {
  const out: Built[] = [];
  let start = 0;
  for (let i = 0; i < lines.length; i++) {
    if (pos(offsets, i + 1) - pos(offsets, start) >= SEGMENT || i === lines.length - 1) {
      out.push({ title: `第 ${out.length + 1} 段`, volume: '', line: start, auto: true });
      start = i + 1;
    }
  }
  // 最后一段太短就并进前一段
  const last = out.at(-1);
  if (out.length > 1 && last && pos(offsets, lines.length) - pos(offsets, last.line) < SEGMENT / 3) out.pop();
  return out;
}

/** 每一行在 lines.join('\n') 里的起点；最后多一项是总长度。 */
export function lineOffsets(lines: string[]): number[] {
  const out = new Array<number>(lines.length + 1);
  let at = 0;
  for (let i = 0; i < lines.length; i++) {
    out[i] = at;
    at += (lines[i]?.length ?? 0) + 1;
  }
  out[lines.length] = Math.max(0, at - 1);
  return out;
}

/** 分好的章节换算成 text.txt 里的位置。base：这份文字在 text.txt 里的起点；end：终点。 */
export function placeChapters(built: Built[], lines: string[], base: number, end: number, role: SourceRole): SourceChapter[] {
  const offsets = lineOffsets(lines);
  return built.map((c, i) => {
    const start = base + pos(offsets, c.line);
    const next = built[i + 1];
    const stop = next ? base + pos(offsets, next.line) : end;
    return {
      id: chapterId(start),
      title: c.title.slice(0, 200),
      volume: c.volume.slice(0, 200),
      start,
      end: stop,
      role,
      skip: c.skip ?? false,
      ...(c.auto ? { auto: true } : {}),
    };
  });
}

export const chapterId = (start: number) => `c${start}`;

/** 数组里一定有的那一项。 */
const pos = (list: number[], i: number) => list[i] ?? 0;
