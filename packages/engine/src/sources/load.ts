import { createHash } from 'node:crypto';
import { createReadStream, promises as fs } from 'node:fs';
import path from 'node:path';
import type { SourceFormat, TextEncoding } from '@auto-adv/schema';
import { decodeText, looksGarbled } from './decode.ts';
import { readEpub } from './epub.ts';
import { htmlToDoc, markdownToDoc, type ParsedDoc, plainToDoc } from './markup.ts';

/** 一个读进来、整理好的文件。 */
export interface LoadedFile {
  name: string;
  format: SourceFormat;
  size: number;
  hash: string;
  encoding?: TextEncoding;
  /** 自动认出来的编码（手动换了编码时和 encoding 不一样）。 */
  detected?: TextEncoding;
  /** 看起来像乱码（编码多半不对）。 */
  garbled: boolean;
  doc: ParsedDoc;
  /** 从文件名或者文件里猜的书名、作者。 */
  title: string;
  author: string;
}

export const SOURCE_EXTENSIONS = ['txt', 'epub', 'md', 'markdown', 'html', 'htm', 'xhtml'];

export function formatOf(file: string): SourceFormat | null {
  const ext = path.extname(file).slice(1).toLowerCase();
  if (ext === 'txt' || ext === '') return 'txt';
  if (ext === 'epub') return 'epub';
  if (ext === 'md' || ext === 'markdown') return 'md';
  if (ext === 'html' || ext === 'htm' || ext === 'xhtml') return 'html';
  return null;
}

/** 读一个文件：认格式和编码、去掉标记、整理文字。只在本地处理，不调模型。 */
export async function loadSourceFile(file: string, opts: { encoding?: TextEncoding; maxBytes: number }): Promise<LoadedFile> {
  const name = path.basename(file);
  const format = formatOf(file);
  if (!format) throw new Error('不支持这种文件（支持 txt、epub、Markdown、HTML）');
  const stat = await fs.stat(file);
  if (!stat.isFile()) throw new Error('不是文件');
  if (stat.size > opts.maxBytes) throw new Error(`文件太大了（${mb(stat.size)}，上限 ${mb(opts.maxBytes)}，可以在设置的「原作」里改）`);
  if (stat.size === 0) throw new Error('文件是空的');
  const guess = guessFromName(name);
  if (format === 'epub') {
    const hash = await hashFile(file);
    const doc = await readEpub(file);
    return {
      name,
      format,
      size: stat.size,
      hash,
      garbled: looksGarbled(doc.lines.join('\n')),
      doc,
      title: doc.title ?? guess.title,
      author: doc.author ?? guess.author,
    };
  }
  const buf = await fs.readFile(file);
  const hash = createHash('sha256').update(buf).digest('hex');
  const auto = decodeText(buf, format === 'html' ? (htmlCharset(buf) ?? undefined) : undefined);
  const r = opts.encoding && opts.encoding !== auto.encoding ? decodeText(buf, opts.encoding) : auto;
  const doc = format === 'md' ? markdownToDoc(r.text) : format === 'html' ? htmlToDoc(r.text) : plainToDoc(r.text);
  return {
    name,
    format,
    size: stat.size,
    hash,
    encoding: r.encoding,
    detected: auto.encoding,
    garbled: r.garbled,
    doc,
    title: doc.title ?? guess.title,
    author: doc.author ?? guess.author,
  };
}

/** 贴进来的一段文字。 */
export function loadPastedText(text: string, title: string): LoadedFile {
  const doc = plainToDoc(text);
  return {
    name: title,
    format: 'paste',
    size: Buffer.byteLength(text),
    hash: createHash('sha256').update(text).digest('hex'),
    garbled: false,
    doc,
    title,
    author: '',
  };
}

/** HTML 自己写了编码（<meta charset>）就按它读。 */
function htmlCharset(buf: Uint8Array): TextEncoding | null {
  const head = new TextDecoder('latin1').decode(buf.subarray(0, 2048));
  const m = /<meta[^>]+charset\s*=\s*["']?([\w-]+)/i.exec(head);
  const enc = m?.[1]?.toLowerCase();
  if (!enc) return null;
  if (/^utf-?8$/.test(enc)) return 'utf-8';
  if (/^(gb2312|gbk|gb18030)$/.test(enc)) return 'gb18030';
  if (/^big5/.test(enc)) return 'big5';
  return null;
}

/**
 * 从文件名猜书名和作者：《书名》作者：某某.txt、书名 作者：某某.txt、书名_by_某某……
 * 网站加的 [www.xxx.com] 之类去掉。
 */
export function guessFromName(name: string): { title: string; author: string } {
  let base = name.replace(/\.[^.]+$/, '').trim();
  base = base.replace(/^[[【(（][^\]】)）]*(?:www\.|\.com|\.net|\.org|网|網)[^\]】)）]*[\]】)）]\s*/i, '');
  const quoted = /《(.+?)》/.exec(base);
  const author = /(?:作者|作\s*者|著)\s*[:：_\-\s]\s*([^_\-\s（(【[]+)/.exec(base)?.[1] ?? /[_\s]by[_\s]+(.+)$/i.exec(base)?.[1] ?? '';
  let title = quoted?.[1] ?? base.replace(/(?:作者|作\s*者|著)\s*[:：_\-\s].*$/, '').replace(/[_\s]by[_\s].*$/i, '');
  title = title.replace(/[_\s\-（(【[]*(?:全本|全集|完本|精校版?|校对版|完结|全文|txt)[)）】\]]*\s*$/i, '').trim();
  return { title: title || base, author: author.trim() };
}

async function hashFile(file: string): Promise<string> {
  const h = createHash('sha256');
  for await (const chunk of createReadStream(file)) h.update(chunk as Buffer);
  return h.digest('hex');
}

const mb = (n: number) => `${(n / 1024 / 1024).toFixed(n < 10 * 1024 * 1024 ? 1 : 0)} MB`;
