import { tokenize } from './xml.ts';

/**
 * 整理文字（23.2）：统一换行，去掉零宽字符和行首行尾的空白（包括全角空格），连续的空行压成一个。
 * 各种格式先变成一行一行的文字（ParsedDoc），再统一分章。
 */

/** 一份整理好的文字。headings 是格式自己带的标题（epub 的目录、HTML 和 Markdown 的标题）；没有就按文字认。 */
export interface ParsedDoc {
  lines: string[];
  headings: DocHeading[] | null;
  title?: string;
  author?: string;
}

export interface DocHeading {
  /** 标题所在（或者开始）的那一行。 */
  line: number;
  level: 'volume' | 'chapter';
  title: string;
}

const ZERO_WIDTH = /[​-‍⁠﻿­]/g;
const EDGE_SPACE = /^[\s　 ]+|[\s　 ]+$/g;

export function cleanLine(s: string): string {
  return s.replace(ZERO_WIDTH, '').replace(/\t/g, ' ').replace(EDGE_SPACE, '');
}

/** 一行一行地收文字：空行最多留一个，开头不留空行。 */
export class LineBuilder {
  readonly lines: string[] = [];
  private cur = '';

  write(s: string): void {
    this.cur += s;
  }

  /** 结束当前这一行（空的不算一行）。 */
  newline(): void {
    const line = cleanLine(this.cur);
    this.cur = '';
    if (line) this.lines.push(line);
  }

  /** 段落之间的空行。 */
  blank(): void {
    this.newline();
    if (this.lines.length && this.lines[this.lines.length - 1] !== '') this.lines.push('');
  }

  /** 下一行的行号（当前这一行还没写完的话先结束它）。 */
  mark(): number {
    if (cleanLine(this.cur)) this.newline();
    return this.lines.length;
  }

  finish(): string[] {
    this.newline();
    while (this.lines.length && this.lines[this.lines.length - 1] === '') this.lines.pop();
    return this.lines;
  }
}

/** 纯文本：按行整理。 */
export function plainToDoc(raw: string): ParsedDoc {
  const b = new LineBuilder();
  for (const line of raw.split(/\r\n|\r|\n|\u2028|\u2029/)) {
    if (cleanLine(line)) {
      b.write(line);
      b.newline();
    } else {
      b.blank();
    }
  }
  const lines = b.finish();
  return { lines, headings: null, ...guessMeta(lines) };
}

/** txt 开头常有「书名：」「作者：」。 */
function guessMeta(lines: string[]): { title?: string; author?: string } {
  const out: { title?: string; author?: string } = {};
  for (const line of lines.slice(0, 30)) {
    const t = /^(?:书名|書名|作品名称|作品名稱|作品名|标题|標題)\s*[:：]\s*《?(.{1,80}?)》?$/.exec(line);
    if (t?.[1] && !out.title) out.title = t[1].trim();
    const a = /^(?:作者|作\s+者|著)\s*[:：]\s*(.{1,60})$/.exec(line);
    if (a?.[1] && !out.author) out.author = a[1].trim();
  }
  return out;
}

const BLOCK = new Set([
  'p', 'div', 'section', 'article', 'header', 'footer', 'main', 'aside', 'nav', 'blockquote', 'pre', 'li', 'ul', 'ol', 'dl', 'dt', 'dd',
  'table', 'tr', 'figure', 'figcaption', 'hr', 'body', 'center', 'address', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
]);
const SKIP = new Set(['head', 'script', 'style', 'title', 'svg', 'math', 'rt', 'rp', 'template', 'noscript', 'object', 'iframe']);

export interface HtmlText {
  lines: string[];
  /** h1～h6：所在的行、级别、文字。 */
  headings: { line: number; level: number; title: string }[];
  /** 要找的 id（目录里指到这一页中间的锚点）在哪一行。 */
  anchors: Map<string, number>;
  /** <title> 的文字。 */
  title?: string;
}

/** HTML / XHTML 变成文字：段落、换行、标题各占一行；跳过 head、脚本、样式和注音（ruby 的 rt）。 */
export function htmlToLines(html: string, wanted?: Set<string>): HtmlText {
  const b = new LineBuilder();
  const headings: HtmlText['headings'] = [];
  const anchors = new Map<string, number>();
  let skip = 0;
  let skipName = '';
  let pre = 0;
  let heading: { level: number; line: number; start: number } | null = null;
  let title: string | undefined;
  let inTitle = false;
  let titleText = '';
  for (const t of tokenize(html)) {
    // <title> 在 <head> 里，head 整个跳过，书名单独收
    if (t.type === 'open' && t.name === 'title' && !t.selfClosing) {
      inTitle = true;
      titleText = '';
    } else if (t.type === 'close' && t.name === 'title' && inTitle) {
      inTitle = false;
      title ??= titleText.replace(/\s+/g, ' ').trim() || undefined;
    } else if (inTitle && t.type === 'text') {
      titleText += t.text;
    }
    if (skip) {
      if (t.type === 'open' && t.name === skipName && !t.selfClosing) skip++;
      else if (t.type === 'close' && t.name === skipName) skip--;
      continue;
    }
    if (t.type === 'text') {
      if (!pre) {
        b.write(t.text.replace(/\s+/g, ' '));
        continue;
      }
      // <pre> 里的换行是真的换行
      t.text.split(/\r\n|\r|\n/).forEach((part, i) => {
        if (i) b.newline();
        b.write(part);
      });
      continue;
    }
    const name = t.name;
    if (t.type === 'open') {
      if (wanted && (t.attrs.id || t.attrs.name)) {
        for (const key of [t.attrs.id, t.attrs.name]) if (key && wanted.has(key) && !anchors.has(key)) anchors.set(key, b.mark());
      }
      if (SKIP.has(name) && !t.selfClosing) {
        skip = 1;
        skipName = name;
        continue;
      }
      if (name === 'br') {
        b.newline();
        continue;
      }
      if (name === 'img') {
        continue;
      }
      if (BLOCK.has(name)) b.newline();
      if (name === 'pre') pre++;
      const h = /^h([1-6])$/.exec(name);
      if (h && !t.selfClosing) heading = { level: Number(h[1]), line: b.mark(), start: b.lines.length };
    } else {
      if (BLOCK.has(name)) b.newline();
      if (name === 'pre' && pre) pre--;
      const h = /^h([1-6])$/.exec(name);
      if (h && heading && Number(h[1]) === heading.level) {
        const text = b.lines.slice(heading.start).filter(Boolean).join(' ').trim();
        if (text) headings.push({ line: heading.line, level: heading.level, title: text.slice(0, 200) });
        heading = null;
      }
    }
  }
  return { lines: b.finish(), headings, anchors, title };
}

/** 一整个 HTML 文件：h1～h3 当章节（用了两级的话，上一级当卷）。 */
export function htmlToDoc(html: string): ParsedDoc {
  const r = htmlToLines(html);
  return { lines: r.lines, headings: headingsFromLevels(r.headings), title: r.title };
}

/**
 * 标题有几级时，取最上面两级：上一级是卷，下一级是章；只出现一次的最上一级是书名，不当卷。
 * 认出来的章节少于 2 个时返回 null（改按文字认）。
 */
export function headingsFromLevels(list: { line: number; level: number; title: string }[]): DocHeading[] | null {
  let levels = [...new Set(list.filter((h) => h.level <= 3).map((h) => h.level))].sort((a, b) => a - b);
  if (levels.length >= 2 && list.filter((h) => h.level === levels[0]).length === 1) levels = levels.slice(1);
  if (!levels.length) return null;
  const volume = levels.length >= 2 ? levels[0] : null;
  const chapter = levels.length >= 2 ? levels[1] : levels[0];
  const out: DocHeading[] = [];
  for (const h of list) {
    if (h.level === chapter) out.push({ line: h.line, level: 'chapter', title: h.title });
    else if (h.level === volume) out.push({ line: h.line, level: 'volume', title: h.title });
  }
  return out.filter((h) => h.level === 'chapter').length >= 2 ? out : null;
}

/** Markdown：去掉标记，# 标题当章节。 */
export function markdownToDoc(md: string): ParsedDoc {
  const b = new LineBuilder();
  const heads: { line: number; level: number; title: string }[] = [];
  const src = md.split(/\r\n|\r|\n/);
  let fence = false;
  for (let i = 0; i < src.length; i++) {
    const raw = src[i] ?? '';
    if (/^\s{0,3}(```|~~~)/.test(raw)) {
      fence = !fence;
      continue;
    }
    if (fence) {
      b.write(raw);
      b.newline();
      continue;
    }
    if (!raw.trim()) {
      b.blank();
      continue;
    }
    const atx = /^\s{0,3}(#{1,6})\s+(.*?)\s*#*\s*$/.exec(raw);
    const next = src[i + 1] ?? '';
    const setext = !atx && /^\s{0,3}(=+|-+)\s*$/.exec(next) && !/^\s{0,3}([-*_]\s*){3,}$/.test(raw);
    if (atx || setext) {
      const level = atx ? (atx[1]?.length ?? 1) : next.trim()[0] === '=' ? 1 : 2;
      const title = inlineMd(atx ? (atx[2] ?? '') : raw).trim();
      if (setext) i++;
      if (title) {
        b.blank();
        const line = b.mark();
        b.write(title);
        b.newline();
        heads.push({ line, level, title });
      }
      continue;
    }
    if (/^\s{0,3}([-*_]\s*){3,}$/.test(raw)) {
      b.blank();
      continue;
    }
    let line = raw.replace(/^\s{0,3}>\s?/, '').replace(/^\s*>\s?/, '');
    line = line.replace(/^\s*[-*+]\s+(\[[ xX]\]\s+)?/, '· ');
    if (/^\s*\|.*\|\s*$/.test(line)) {
      if (/^\s*\|?\s*:?-{2,}/.test(line)) continue;
      line = line.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim()).join('　');
    }
    b.write(inlineMd(line));
    b.newline();
  }
  const lines = b.finish();
  return { lines, headings: headingsFromLevels(heads), ...guessMeta(lines) };
}

/** 行内的 Markdown：图片去掉，链接留文字，强调、代码的记号去掉，HTML 标签去掉。 */
function inlineMd(s: string): string {
  return s
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]*)\]\[[^\]]*\]/g, '$1')
    .replace(/<\/?[a-zA-Z][^>]*>/g, '')
    .replace(/(\*\*|__)(?=\S)(.+?)(?<=\S)\1/g, '$2')
    .replace(/(^|[^\w*])\*(?=\S)(.+?)(?<=\S)\*/g, '$1$2')
    .replace(/~~(.+?)~~/g, '$1')
    .replace(/`([^`]*)`/g, '$1')
    .replace(/\\([\\`*_{}[\]()#+\-.!>|])/g, '$1');
}
