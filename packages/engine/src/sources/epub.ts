import path from 'node:path';
import { ZipReader } from '../world/zip.ts';
import { decodeAs } from './decode.ts';
import { type DocHeading, htmlToLines, LineBuilder, type ParsedDoc } from './markup.ts';
import { children, find, findAll, parseXml, textOf, type XmlNode } from './xml.ts';

/**
 * 读 epub（23.2）：container.xml → OPF → 按 spine 的顺序读每个 XHTML，去掉标签；
 * 目录（EPUB 3 的 nav 或者 EPUB 2 的 NCX）里的标题当章节名，有下一级的目录项当卷。
 * 正文加密了（带 DRM）就说明不支持；只混淆了字体的照常读。
 */

/** 解压出来的单个文件最大多少（防止压缩炸弹）。 */
const MAX_ENTRY = 64 * 1024 * 1024;
const FONT = /\.(ttf|otf|woff2?|eot)$/i;

interface TocEntry {
  title: string;
  /** 指向的文件（zip 里的完整路径）。 */
  file: string;
  anchor?: string;
  depth: number;
  hasChildren: boolean;
}

export async function readEpub(file: string): Promise<ParsedDoc> {
  const zip = await ZipReader.open(file);
  try {
    const byName = new Map(zip.entries.filter((e) => !e.isDir).map((e) => [e.name, e]));
    const read = async (name: string): Promise<string | null> => {
      const e = byName.get(name) ?? [...byName.values()].find((x) => x.name.toLowerCase() === name.toLowerCase());
      if (!e) return null;
      if (e.size > MAX_ENTRY) throw new Error(`epub 里的「${name}」太大了`);
      return decodeXml(await zip.read(e));
    };

    const enc = await read('META-INF/encryption.xml');
    if (enc && isDrm(enc)) throw new Error('这个 epub 带 DRM（正文加密了），读不了。先用别的工具去掉 DRM，或者转成 txt 再导入');

    const container = await read('META-INF/container.xml');
    if (!container) throw new Error('不是有效的 epub（没有 META-INF/container.xml）');
    const rootfile = find(parseXml(container), 'rootfile')?.attrs['full-path'];
    if (!rootfile) throw new Error('不是有效的 epub（找不到 OPF）');
    const opfSrc = await read(rootfile);
    if (!opfSrc) throw new Error(`epub 里少了「${rootfile}」`);
    const opf = parseXml(opfSrc);
    const base = path.posix.dirname(rootfile);
    const resolve = (from: string, href: string) => {
      const [p, anchor] = href.split('#');
      const target = path.posix.normalize(path.posix.join(from === '.' ? '' : from, safeDecode(p ?? '')));
      return { file: target.replace(/^\.\//, ''), anchor: anchor ? safeDecode(anchor) : undefined };
    };

    const metadata = find(opf, 'metadata');
    const title = metadata ? textOf(find(metadata, 'title') ?? { name: '', attrs: {}, children: [] }) : '';
    const author = metadata ? textOf(find(metadata, 'creator') ?? { name: '', attrs: {}, children: [] }) : '';

    const items = new Map<string, { file: string; type: string; props: string }>();
    for (const it of findAll(find(opf, 'manifest') ?? opf, 'item')) {
      if (!it.attrs.id || !it.attrs.href) continue;
      items.set(it.attrs.id, { file: resolve(base, it.attrs.href).file, type: it.attrs['media-type'] ?? '', props: it.attrs.properties ?? '' });
    }
    const spineNode = find(opf, 'spine');
    const spine = findAll(spineNode ?? opf, 'itemref')
      .map((r) => items.get(r.attrs.idref ?? ''))
      .filter((x): x is { file: string; type: string; props: string } => !!x && /html|xml/i.test(x.type) && !/ncx/i.test(x.type));
    if (!spine.length) throw new Error('epub 里没有正文（spine 是空的）');

    // 目录：EPUB 3 的 nav 优先，没有就用 NCX
    let toc: TocEntry[] = [];
    const nav = [...items.values()].find((x) => x.props.split(/\s+/).includes('nav'));
    if (nav) {
      const src = await read(nav.file);
      if (src) toc = navToc(parseXml(src), path.posix.dirname(nav.file), resolve);
    }
    if (!toc.length) {
      const ncx = items.get(spineNode?.attrs.toc ?? '') ?? [...items.values()].find((x) => /ncx/i.test(x.type));
      const src = ncx ? await read(ncx.file) : null;
      if (ncx && src) toc = ncxToc(parseXml(src), path.posix.dirname(ncx.file), resolve);
    }

    const wanted = new Map<string, Set<string>>();
    for (const t of toc) if (t.anchor) (wanted.get(t.file) ?? wanted.set(t.file, new Set()).get(t.file))?.add(t.anchor);

    const b = new LineBuilder();
    const docStart = new Map<string, number>();
    const anchorLine = new Map<string, number>();
    const htmlHeads: { line: number; level: number; title: string }[] = [];
    for (const item of spine) {
      if (docStart.has(item.file)) continue;
      const src = await read(item.file);
      if (src === null) continue;
      const r = htmlToLines(src, wanted.get(item.file));
      if (!r.lines.some(Boolean)) {
        docStart.set(item.file, b.mark());
        continue;
      }
      b.blank();
      const at = b.mark();
      docStart.set(item.file, at);
      for (const [k, v] of r.anchors) anchorLine.set(`${item.file}#${k}`, at + v);
      for (const h of r.headings) htmlHeads.push({ ...h, line: at + h.line });
      for (const line of r.lines) {
        if (line) {
          b.write(line);
          b.newline();
        } else {
          b.blank();
        }
      }
    }
    const lines = b.finish();

    const headings: DocHeading[] = [];
    for (const t of toc) {
      const line = t.anchor ? (anchorLine.get(`${t.file}#${t.anchor}`) ?? docStart.get(t.file)) : docStart.get(t.file);
      if (line === undefined || line >= lines.length) continue;
      headings.push({ line: skipBlank(lines, line), level: t.hasChildren ? 'volume' : 'chapter', title: t.title });
    }
    // 目录没用（没有，或者只有一两项）：用每一页里的 h1～h3，再不行就按文字认
    let use: DocHeading[] | null = headings.filter((h) => h.level === 'chapter').length >= 2 ? dedupe(headings) : null;
    if (!use) {
      const levels = htmlHeads.filter((h) => h.level <= 3);
      if (levels.length >= 2) {
        const top = Math.min(...levels.map((h) => h.level));
        const chapters = levels.filter((h) => h.level === top);
        if (chapters.length >= 2) use = chapters.map((h) => ({ line: h.line, level: 'chapter', title: h.title }));
      }
    }
    return { lines, headings: use, title: title || undefined, author: author || undefined };
  } finally {
    await zip.close();
  }
}

/** 同一行上只留一个标题（卷和它的第一章指到同一页时，两个都留：卷在前）。 */
function dedupe(list: DocHeading[]): DocHeading[] {
  const seen = new Set<string>();
  return list.filter((h) => {
    const key = `${h.line}:${h.level}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function skipBlank(lines: string[], i: number): number {
  while (i < lines.length - 1 && !lines[i]) i++;
  return i;
}

/** encryption.xml 里加密的不只是字体：正文带 DRM。 */
function isDrm(src: string): boolean {
  const root = parseXml(src);
  for (const data of findAll(root, 'encrypteddata')) {
    const uri = find(data, 'cipherreference')?.attrs.uri ?? '';
    const algo = find(data, 'encryptionmethod')?.attrs.algorithm ?? '';
    const fontObfuscation = /idpf\.org\/2008\/embedding|ns\.adobe\.com\/pdf\/enc#RC/i.test(algo);
    if (!(fontObfuscation || FONT.test(uri))) return true;
  }
  return false;
}

type Resolve = (from: string, href: string) => { file: string; anchor?: string };

/** EPUB 3：<nav epub:type="toc"> 里一层层的 ol / li / a。 */
function navToc(root: XmlNode, dir: string, resolve: Resolve): TocEntry[] {
  const navs = findAll(root, 'nav');
  const nav = navs.find((n) => /\btoc\b/.test(n.attrs['epub:type'] ?? n.attrs.type ?? n.attrs.role ?? '')) ?? navs[0];
  const ol = nav && find(nav, 'ol');
  if (!ol) return [];
  const out: TocEntry[] = [];
  const walk = (list: XmlNode, depth: number) => {
    for (const li of children(list, 'li')) {
      const a = children(li, 'a')[0] ?? children(li, 'span')[0];
      const sub = children(li, 'ol')[0];
      const href = a?.attrs.href;
      if (a && href) out.push({ ...resolve(dir, href), title: textOf(a), depth, hasChildren: !!sub && children(sub, 'li').length > 0 });
      if (sub) walk(sub, depth + 1);
    }
  };
  walk(ol, 0);
  return out.filter((t) => t.title);
}

/** EPUB 2：NCX 的 navMap / navPoint。 */
function ncxToc(root: XmlNode, dir: string, resolve: Resolve): TocEntry[] {
  const map = find(root, 'navmap');
  if (!map) return [];
  const out: TocEntry[] = [];
  const walk = (node: XmlNode, depth: number) => {
    for (const p of children(node, 'navpoint')) {
      const label = find(p, 'navlabel');
      const src = children(p, 'content')[0]?.attrs.src;
      const subs = children(p, 'navpoint');
      if (src) out.push({ ...resolve(dir, src), title: label ? textOf(label) : '', depth, hasChildren: subs.length > 0 });
      walk(p, depth + 1);
    }
  };
  walk(map, 0);
  return out.filter((t) => t.title);
}

/** XHTML 一般是 UTF-8；XML 声明里写了别的编码（gb2312、big5……）就按它读。 */
function decodeXml(buf: Uint8Array): string {
  const head = new TextDecoder('latin1').decode(buf.subarray(0, 200));
  const m = /encoding\s*=\s*["']([\w-]+)["']/i.exec(head) ?? /<meta[^>]+charset\s*=\s*["']?([\w-]+)/i.exec(head);
  const enc = m?.[1]?.toLowerCase();
  if (enc && /^(gb2312|gbk|gb18030)$/.test(enc)) return decodeAs(buf, 'gb18030');
  if (enc && /^big5/.test(enc)) return decodeAs(buf, 'big5');
  if (enc && /^utf-?16/.test(enc)) return decodeAs(buf, buf[0] === 0xfe ? 'utf-16be' : 'utf-16le');
  return decodeAs(buf, 'utf-8');
}

function safeDecode(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}
