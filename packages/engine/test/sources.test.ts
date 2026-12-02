import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createPortPair, Engine, type EngineContract, MemorySecretStore, RpcClient, serveRpc } from '../src/index.ts';
import { detectHeadings, splitChapters } from '../src/sources/chapters.ts';
import { buildChunks } from '../src/sources/chunks.ts';
import { commonRatio, decodeText, detectEncoding } from '../src/sources/decode.ts';
import { readEpub } from '../src/sources/epub.ts';
import { guessFromName } from '../src/sources/load.ts';
import { htmlToDoc, markdownToDoc, plainToDoc } from '../src/sources/markup.ts';
import { placeChapters } from '../src/sources/chapters.ts';
import { ZipWriter } from '../src/world/zip.ts';

/** M6 第 2 步：原作库和文本导入（23.2）。 */

let tmp = '';
const engines: { engine: Engine; client: RpcClient<EngineContract> }[] = [];

afterEach(async () => {
  for (const e of engines.splice(0)) {
    e.client.close();
    e.engine.close();
  }
  if (tmp) await rm(tmp, { recursive: true, force: true });
  tmp = '';
});

async function boot() {
  tmp = await mkdtemp(path.join(os.tmpdir(), 'auto-adv-sources-'));
  const engine = new Engine({ dataDir: path.join(tmp, 'data'), secrets: new MemorySecretStore(), callLogFile: ':memory:' });
  const [a, b] = createPortPair();
  serveRpc(a, engine.handlers());
  const client = new RpcClient<EngineContract>(b);
  engines.push({ engine, client });
  return { engine, client, dataDir: path.join(tmp, 'data') };
}

/** 用 TextDecoder 反查出 GBK / Big5 的编码表（Node 只能解码这两种，不能编码）。 */
const tables = new Map<string, Map<string, number[]>>();
export function encodeLegacy(text: string, encoding: 'gb18030' | 'big5'): Uint8Array {
  let table = tables.get(encoding);
  if (!table) {
    table = new Map();
    const dec = new TextDecoder(encoding);
    for (let hi = 0x81; hi <= 0xfe; hi++) {
      for (let lo = 0x40; lo <= 0xfe; lo++) {
        if (lo === 0x7f) continue;
        const ch = dec.decode(new Uint8Array([hi, lo]));
        if (ch.length === 1 && ch !== '�' && !table.has(ch)) table.set(ch, [hi, lo]);
      }
    }
    tables.set(encoding, table);
  }
  const out: number[] = [];
  for (const ch of text) {
    const code = ch.codePointAt(0) ?? 0;
    if (code < 0x80) out.push(code);
    else {
      const bytes = table.get(ch);
      if (!bytes) throw new Error(`${encoding} 里没有「${ch}」`);
      out.push(...bytes);
    }
  }
  return new Uint8Array(out);
}

const PARA = '雾从海面上漫过来，码头的灯一盏一盏地亮起来。林夕站在旧书店的门口，看着远处的灯塔，心里想着那封没有寄出去的信。';

/** 一部有卷、有章、开头有书名和作者的小说。每章大约 n 段。 */
function novel(n = 4): string {
  const parts = ['书名：雾港谜灯', '作者：海边的人', ''];
  const chapters = [
    ['第一卷 潮起', ['第一章 旧书店', '第二章 灯塔']],
    ['第二卷 潮落', ['正文 第三章 没寄出的信', '第四章 雾里的人']],
  ] as const;
  for (const [vol, chs] of chapters) {
    parts.push(vol, '');
    for (const ch of chs) {
      parts.push(ch, '');
      for (let i = 0; i < n; i++) parts.push(`　　${PARA}`, '');
      parts.push('第二回合开始了，他说。', '第五章说的是别的事。', '');
    }
  }
  parts.push('尾声', '', `　　${PARA}`);
  return parts.join('\r\n');
}

describe('认编码', () => {
  it('UTF-8、GBK、Big5、UTF-16 都认得出', () => {
    const text = novel(1);
    expect(detectEncoding(Buffer.from(text, 'utf8'))).toBe('utf-8');
    expect(detectEncoding(Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(text, 'utf8')]))).toBe('utf-8');
    const gbk = encodeLegacy(text, 'gb18030');
    expect(detectEncoding(gbk)).toBe('gb18030');
    expect(decodeText(gbk).text).toBe(text);
    const trad = '霧從海面上漫過來，碼頭的燈一盞一盞地亮起來。林夕站在舊書店的門口，看著遠處的燈塔，心裡想著那封沒有寄出去的信。他們說這個時候還會有船來。';
    const big5 = encodeLegacy(trad.repeat(3), 'big5');
    expect(detectEncoding(big5)).toBe('big5');
    expect(decodeText(big5).text).toBe(trad.repeat(3));
    const le = Buffer.from(`第一章 ${PARA}`, 'utf16le');
    expect(detectEncoding(le)).toBe('utf-16le');
    expect(detectEncoding(Buffer.from(`abc ${PARA}`, 'utf16le').swap16())).toBe('utf-16be');
    expect(detectEncoding(Buffer.concat([Buffer.from([0xff, 0xfe]), le]))).toBe('utf-16le');
    // 用错的编码解：解不出来的字很多
    expect(decodeText(gbk, 'big5').garbled).toBe(true);
    expect(decodeText(gbk).garbled).toBe(false);
    expect(commonRatio(PARA)).toBeGreaterThan(0.6);
    expect(commonRatio(decodeText(gbk, 'big5').text)).toBeLessThan(0.15);
    expect(decodeText(big5, 'gb18030').garbled).toBe(true);
  });
});

describe('整理和分章', () => {
  it('去掉零宽字符、行首行尾的全角空格，空行压成一个', () => {
    const doc = plainToDoc('﻿\r\n\r\n　　第一行​ \r\n\r\n\r\n\r\n\t第二行　\r\n');
    expect(doc.lines).toEqual(['第一行', '', '第二行']);
  });

  it('认出卷和章、跳过很短的开头；正文里像标题的句子不算', () => {
    const doc = plainToDoc(novel());
    expect(doc.title).toBe('雾港谜灯');
    expect(doc.author).toBe('海边的人');
    expect(detectHeadings(doc.lines).map((h) => `${h.level}:${h.title}`)).toEqual([
      'volume:第一卷 潮起',
      'chapter:第一章 旧书店',
      'chapter:第二章 灯塔',
      'volume:第二卷 潮落',
      'chapter:正文 第三章 没寄出的信',
      'chapter:第四章 雾里的人',
      'chapter:尾声',
    ]);
    const text = doc.lines.join('\n');
    const chapters = placeChapters(splitChapters(doc, '雾港谜灯'), doc.lines, 0, text.length, 'story');
    expect(chapters.map((c) => [c.title, c.volume, c.skip])).toEqual([
      ['开头', '', true],
      ['第一章 旧书店', '第一卷 潮起', false],
      ['第二章 灯塔', '第一卷 潮起', false],
      ['正文 第三章 没寄出的信', '第二卷 潮落', false],
      ['第四章 雾里的人', '第二卷 潮落', false],
      ['尾声', '第二卷 潮落', false],
    ]);
    // 首尾相接铺满；卷名那一行算进它后面那一章
    expect(chapters[0]?.start).toBe(0);
    for (let i = 1; i < chapters.length; i++) expect(chapters[i]?.start).toBe(chapters[i - 1]?.end);
    expect(chapters.at(-1)?.end).toBe(text.length);
    expect(text.slice(chapters[1]?.start, chapters[1]?.end).startsWith('第一卷 潮起\n\n第一章 旧书店')).toBe(true);
    expect(chapters.every((c) => c.id === `c${c.start}`)).toBe(true);
  });

  it('长文没有标题：按一万字左右分成"段"；短的整份算一章', () => {
    const long = plainToDoc(Array.from({ length: 900 }, () => PARA).join('\n'));
    const built = splitChapters(long, '资料');
    expect(built.length).toBeGreaterThan(3);
    expect(built.every((c) => c.auto)).toBe(true);
    expect(built[1]?.title).toBe('第 2 段');
    expect(splitChapters(plainToDoc(PARA), '资料')).toEqual([{ title: '资料', volume: '', line: 0 }]);
  });

  it('Markdown：两级标题，上一级当卷；去掉强调、链接、图片', () => {
    const doc = markdownToDoc(
      ['# 雾港设定集', '', '## 人物', '', '**林夕**：旧书店的店主，[详见](http://x)。![图](a.png)', '', '## 地点', '', '- 灯塔', '- 码头', '', '## 组织', '', '> 守灯会'].join('\n'),
    );
    expect(doc.lines).toContain('林夕：旧书店的店主，详见。');
    expect(doc.lines).toContain('· 灯塔');
    expect(doc.lines).toContain('守灯会');
    // 只出现一次的最上一级是书名
    expect(doc.headings?.map((h) => `${h.level}:${h.title}`)).toEqual(['chapter:人物', 'chapter:地点', 'chapter:组织']);
  });

  it('HTML：去掉 head、脚本、注音，h2 当章节，实体解开', () => {
    const doc = htmlToDoc(
      '<html><head><title>雾港</title><style>p{}</style></head><body><script>alert(1)</script><h1>雾港</h1>' +
        '<h2>第一章</h2><p>林夕&nbsp;说：&ldquo;<ruby>灯<rt>dēng</rt></ruby>塔&rdquo;</p><p>第二段<br/>换行</p>' +
        '<h2>第二章</h2><div>雾&amp;海&#x3002;</div></body></html>',
    );
    expect(doc.title).toBe('雾港');
    expect(doc.lines).toEqual(['雾港', '第一章', '林夕 说：“灯塔”', '第二段', '换行', '第二章', '雾&海。']);
    expect(doc.headings?.map((h) => [h.line, h.title])).toEqual([
      [1, '第一章'],
      [5, '第二章'],
    ]);
  });

  it('从文件名猜书名和作者', () => {
    expect(guessFromName('《雾港谜灯》作者：林夕.txt')).toEqual({ title: '雾港谜灯', author: '林夕' });
    expect(guessFromName('雾港谜灯_by_林夕.txt')).toEqual({ title: '雾港谜灯', author: '林夕' });
    expect(guessFromName('[www.example.com]雾港谜灯 全本.txt')).toEqual({ title: '雾港谜灯', author: '' });
  });
});

/** 一个 epub：nav 目录有一卷两章（第二章指到第一页中间的锚点），再加一页尾声。 */
async function makeEpub(file: string, opts: { nav?: boolean; ncx?: boolean; drm?: 'text' | 'font' } = {}) {
  const z = await ZipWriter.create(file);
  const xhtml = (body: string) => `<?xml version="1.0" encoding="utf-8"?><html xmlns="http://www.w3.org/1999/xhtml"><head><title>x</title></head><body>${body}</body></html>`;
  await z.add('mimetype', Buffer.from('application/epub+zip'), { compress: false });
  await z.add(
    'META-INF/container.xml',
    Buffer.from('<?xml version="1.0"?><container><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>'),
  );
  if (opts.drm) {
    const uri = opts.drm === 'text' ? 'OEBPS/text/ch1.xhtml' : 'OEBPS/fonts/a.ttf';
    const algo = opts.drm === 'text' ? 'http://www.w3.org/2001/04/xmlenc#aes128-cbc' : 'http://www.idpf.org/2008/embedding';
    await z.add(
      'META-INF/encryption.xml',
      Buffer.from(`<encryption><EncryptedData><EncryptionMethod Algorithm="${algo}"/><CipherData><CipherReference URI="${uri}"/></CipherData></EncryptedData></encryption>`),
    );
  }
  await z.add(
    'OEBPS/content.opf',
    Buffer.from(
      `<package><metadata><dc:title>雾港谜灯</dc:title><dc:creator>海边的人</dc:creator></metadata><manifest>
      ${opts.nav !== false ? '<item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>' : ''}
      <item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>
      <item id="cover" href="text/cover.xhtml" media-type="application/xhtml+xml"/>
      <item id="vol" href="text/vol%201.xhtml" media-type="application/xhtml+xml"/>
      <item id="ch1" href="text/ch1.xhtml" media-type="application/xhtml+xml"/>
      <item id="end" href="text/end.xhtml" media-type="application/xhtml+xml"/>
      </manifest><spine toc="ncx"><itemref idref="cover"/><itemref idref="vol"/><itemref idref="ch1"/><itemref idref="end"/></spine></package>`,
    ),
  );
  await z.add(
    'OEBPS/nav.xhtml',
    Buffer.from(
      xhtml(
        '<nav epub:type="toc"><ol><li><a href="text/vol%201.xhtml">第一卷 潮起</a><ol><li><a href="text/ch1.xhtml">第一章 旧书店</a></li>' +
          '<li><a href="text/ch1.xhtml#s2">第二章 灯塔</a></li></ol></li><li><a href="text/end.xhtml">尾声</a></li></ol></nav>',
      ),
    ),
  );
  if (opts.ncx !== false) {
    await z.add(
      'OEBPS/toc.ncx',
      Buffer.from(
        '<ncx><navMap><navPoint><navLabel><text>第一卷 潮起</text></navLabel><content src="text/vol%201.xhtml"/>' +
          '<navPoint><navLabel><text>第一章 旧书店</text></navLabel><content src="text/ch1.xhtml"/></navPoint>' +
          '<navPoint><navLabel><text>第二章 灯塔</text></navLabel><content src="text/ch1.xhtml#s2"/></navPoint></navPoint>' +
          '<navPoint><navLabel><text>尾声</text></navLabel><content src="text/end.xhtml"/></navPoint></navMap></ncx>',
      ),
    );
  }
  await z.add('OEBPS/text/cover.xhtml', Buffer.from(xhtml('<p>雾港谜灯</p>')));
  await z.add('OEBPS/text/vol 1.xhtml', Buffer.from(xhtml('<h1>第一卷 潮起</h1>')));
  await z.add(
    'OEBPS/text/ch1.xhtml',
    Buffer.from(xhtml(`<h2>第一章 旧书店</h2><p>${PARA}</p><p>${PARA}</p><h2 id="s2">第二章 灯塔</h2><p>灯塔&hellip;</p>`)),
  );
  await z.add('OEBPS/text/end.xhtml', Buffer.from(xhtml(`<h2>尾声</h2><p>${PARA}</p>`)));
  await z.close();
}

describe('epub', () => {
  it('按 spine 读正文，目录当章节，有下一级的当卷，锚点指到页中间', async () => {
    tmp = await mkdtemp(path.join(os.tmpdir(), 'auto-adv-epub-'));
    for (const variant of [{}, { nav: false }] as const) {
      const file = path.join(tmp, `book-${Object.keys(variant).length}.epub`);
      await makeEpub(file, variant);
      const doc = await readEpub(file);
      expect(doc.title).toBe('雾港谜灯');
      expect(doc.author).toBe('海边的人');
      const text = doc.lines.join('\n');
      const chapters = placeChapters(splitChapters(doc, 'x'), doc.lines, 0, text.length, 'story');
      expect(chapters.map((c) => [c.title, c.volume])).toEqual([
        ['开头', ''],
        ['第一章 旧书店', '第一卷 潮起'],
        ['第二章 灯塔', '第一卷 潮起'],
        ['尾声', '第一卷 潮起'],
      ]);
      const ch2 = chapters[2];
      expect(text.slice(ch2?.start, ch2?.end)).toBe('第二章 灯塔\n灯塔…\n\n');
      expect(text.slice(chapters[1]?.start, chapters[1]?.end).startsWith('第一卷 潮起\n\n第一章 旧书店')).toBe(true);
    }
  });

  it('正文加密了（DRM）就说不支持；只混淆字体的照常读', async () => {
    tmp = await mkdtemp(path.join(os.tmpdir(), 'auto-adv-epub-'));
    await makeEpub(path.join(tmp, 'drm.epub'), { drm: 'text' });
    await expect(readEpub(path.join(tmp, 'drm.epub'))).rejects.toThrow(/DRM/);
    await makeEpub(path.join(tmp, 'font.epub'), { drm: 'font' });
    expect((await readEpub(path.join(tmp, 'font.epub'))).lines.length).toBeGreaterThan(3);
  });
});

describe('切块', () => {
  it('按块大小切；短章并在一起；不跨卷；跳过的章节不进；内容不变 id 不变', () => {
    const doc = plainToDoc(novel(30));
    const text = doc.lines.join('\n');
    const chapters = placeChapters(splitChapters(doc, 'x'), doc.lines, 0, text.length, 'story');
    const big = buildChunks(text, chapters, 50_000);
    // 两卷各一块（开头被跳过了，尾声并进第二卷）
    expect(big.map((k) => k.chapters.length)).toEqual([2, 3]);
    const small = buildChunks(text, chapters, 800);
    expect(small.length).toBeGreaterThan(6);
    for (const k of small) {
      const vols = new Set(k.chapters.map((id) => chapters.find((c) => c.id === id)?.volume));
      expect(vols.size).toBe(1);
      expect(k.chars).toBeLessThanOrEqual(1000);
    }
    expect(small.flatMap((k) => k.chapters)).not.toContain(chapters[0]?.id);
    // 跳过第一章：第一卷那块只剩第二章，第二卷那块不变
    const skipped = chapters.map((c, i) => (i === 1 ? { ...c, skip: true } : c));
    const again = buildChunks(text, skipped, 50_000);
    expect(again[0]?.chapters).toEqual([chapters[2]?.id]);
    expect(again[1]?.id).toBe(big[1]?.id);
  });
});

describe('原作库', () => {
  it('导入前看一眼：认出编码、章节；手动换编码；不支持的文件和太大的文件', async () => {
    const { client } = await boot();
    const gbk = path.join(tmp, '《雾港谜灯》作者：海边的人.txt');
    await writeFile(gbk, encodeLegacy(novel(), 'gb18030'));
    const pdf = path.join(tmp, 'a.pdf');
    await writeFile(pdf, 'x');
    const [info, bad] = await client.call('inspectSourceFiles', { files: [gbk, pdf] });
    expect(info).toMatchObject({ format: 'txt', encoding: 'gb18030', detected: 'gb18030', chapters: 6, volumes: 2, title: '雾港谜灯', author: '海边的人', garbled: false });
    expect(info?.titles.slice(0, 2)).toEqual(['第一章 旧书店', '第二章 灯塔']);
    expect(info?.sample.startsWith('书名：雾港谜灯')).toBe(true);
    expect(bad?.error).toMatch(/不支持/);
    const [wrong] = await client.call('inspectSourceFiles', { files: [gbk], encodings: { [gbk]: 'big5' } });
    expect(wrong).toMatchObject({ encoding: 'big5', detected: 'gb18030' });
    expect(wrong?.garbled).toBe(true);
    expect(wrong?.sample).not.toContain('雾港');
    await client.call('saveSourceSettings', { settings: { maxFileMB: 1 } });
    await writeFile(gbk, Buffer.alloc(1024 * 1024 + 1, 0x41));
    const [big] = await client.call('inspectSourceFiles', { files: [gbk] });
    expect(big?.error).toMatch(/文件太大了.*上限 1\.0 MB/);
  });

  it('导入长篇和设定资料，接着贴一段；改章节；切块跟着变', async () => {
    const { client, dataDir } = await boot();
    const txt = path.join(tmp, '雾港谜灯.txt');
    await writeFile(txt, encodeLegacy(novel(30), 'gb18030'));
    const md = path.join(tmp, '设定集.md');
    await writeFile(md, '# 人物\n\n林夕：店主。\n\n# 地点\n\n灯塔。\n');
    const d = await client.call('importSource', { files: [{ file: txt }, { file: md, role: 'reference' }] });
    expect(d.summary).toMatchObject({ title: '雾港谜灯', author: '海边的人', kind: 'novel', files: 2, chapters: 8, skipped: 1, volumes: 2 });
    expect(d.manifest.files.map((f) => [f.name, f.role, f.encoding])).toEqual([
      ['雾港谜灯.txt', 'story', 'gb18030'],
      ['设定集.md', 'reference', 'utf-8'],
    ]);
    expect(d.chapters.slice(-2).map((c) => [c.title, c.role])).toEqual([
      ['人物', 'reference'],
      ['地点', 'reference'],
    ]);
    expect(d.edited).toBe(false);
    const id = d.manifest.id;
    const text = await readFile(path.join(dataDir, 'sources', id, 'text.txt'), 'utf8');
    expect(text.length).toBe(d.summary.chars);
    expect(d.manifest.files[1]?.start).toBe((d.manifest.files[0]?.end ?? 0) + 2);
    expect(d.chunks).toMatchObject({ size: 8000 });
    expect(d.chunks.count).toBeGreaterThanOrEqual(3);

    const ch1 = d.chapters[1];
    if (!ch1) throw new Error('没有第一章');
    const one = await client.call('getSourceChapter', { id, chapterId: ch1.id });
    expect(one.text.startsWith('第一卷 潮起\n\n第一章 旧书店')).toBe(true);

    // 改名、在一行开头拆开、合并、跳过、改卷名
    let e = await client.call('editSourceChapters', { id, op: { kind: 'rename', chapterId: ch1.id, title: '旧书店' } });
    expect(e.chapters[1]?.title).toBe('旧书店');
    expect(e.edited).toBe(true);
    const at = ch1.start + one.text.indexOf(PARA, 30);
    await expect(client.call('editSourceChapters', { id, op: { kind: 'split', chapterId: ch1.id, at: at + 1 } })).rejects.toThrow(/某一行开头/);
    e = await client.call('editSourceChapters', { id, op: { kind: 'split', chapterId: ch1.id, at } });
    expect(e.chapters).toHaveLength(9);
    expect(e.chapters[2]).toMatchObject({ id: `c${at}`, title: PARA.slice(0, 40), volume: '第一卷 潮起', start: at, end: ch1.end });
    e = await client.call('editSourceChapters', { id, op: { kind: 'merge', chapterId: ch1.id } });
    expect(e.chapters[1]).toMatchObject({ id: ch1.id, end: ch1.end });
    const lastStory = e.chapters.findLast((c) => c.role === 'story');
    await expect(client.call('editSourceChapters', { id, op: { kind: 'merge', chapterId: lastStory?.id ?? '' } })).rejects.toThrow(/不能合并/);
    const before = e.chunks.count;
    await client.call('saveSourceSettings', { settings: { chunkSize: 2000 } });
    e = await client.call('getSource', { id });
    expect(e.chunks.size).toBe(2000);
    expect(e.chunks.count).toBeGreaterThan(before);
    e = await client.call('editSourceChapters', { id, op: { kind: 'skip', chapterIds: e.chapters.filter((c) => c.role === 'story').map((c) => c.id), skip: true } });
    expect(e.summary.skipped).toBe(6);
    expect(e.chunks.chars).toBeLessThan(200);
    e = await client.call('editSourceChapters', { id, op: { kind: 'renameVolume', from: '第二卷 潮落', to: '下卷' } });
    expect(e.chapters.filter((c) => c.volume === '下卷')).toHaveLength(3);
    e = await client.call('editSourceChapters', { id, op: { kind: 'reset' } });
    expect(e.edited).toBe(false);
    expect(e.chapters[1]?.title).toBe('第一章 旧书店');

    // 贴一段文字接在后面（默认当设定资料）
    e = await client.call('importSource', { sourceId: id, text: { content: '守灯会：守着灯塔的人。', title: '组织' } });
    expect(e.summary).toMatchObject({ files: 3, chapters: 9, kind: 'novel' });
    expect(e.chapters.at(-1)).toMatchObject({ title: '组织', role: 'reference' });
    e = await client.call('updateSource', { id, title: '雾港谜灯（全）', note: '网络连载版' });
    expect(e.manifest).toMatchObject({ title: '雾港谜灯（全）', note: '网络连载版' });

    const list = await client.call('listSources');
    expect(list.map((s) => s.title)).toEqual(['雾港谜灯（全）']);
    await client.call('deleteSource', { id });
    expect(await client.call('listSources')).toEqual([]);
    await expect(stat(path.join(dataDir, 'sources', id))).rejects.toThrow();
  });

  it('只有作品名；epub；超过字数上限', async () => {
    const { client } = await boot();
    const name = await client.call('importSource', { title: '某部动画', note: '2019 年的 TV 版' });
    expect(name.summary).toMatchObject({ kind: 'name', chars: 0, chapters: 0 });
    expect(name.chunks.count).toBe(0);
    await expect(client.call('importSource', {})).rejects.toThrow(/名字/);

    const epub = path.join(tmp, 'book.epub');
    await makeEpub(epub);
    const e = await client.call('importSource', { files: [{ file: epub }] });
    expect(e.summary).toMatchObject({ title: '雾港谜灯', author: '海边的人', chapters: 4, skipped: 1, volumes: 1 });

    await client.call('saveSourceSettings', { settings: { maxChars: 10_000 } });
    const long = path.join(tmp, 'long.txt');
    await writeFile(long, PARA.repeat(300));
    await expect(client.call('importSource', { files: [{ file: long }] })).rejects.toThrow(/原作太长了/);
    const drm = path.join(tmp, 'drm.epub');
    await makeEpub(drm, { drm: 'text' });
    await expect(client.call('importSource', { files: [{ file: drm }] })).rejects.toThrow(/「drm\.epub」：.*DRM/);
  });
});
