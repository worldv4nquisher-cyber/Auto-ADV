import { promises as fs } from 'node:fs';
import path from 'node:path';
import {
  type SourceChapter,
  SourceChapters,
  type SourceChunk,
  SourceChunks,
  type SourceFile,
  type SourceKind,
  SourceManifest,
  type SourceRole,
} from '@auto-adv/schema';
import type { SourceChapterOp } from '../api.ts';
import { readJsonFile, SerialQueue, shortId, writeFileAtomic } from '../util.ts';
import { placeChapters, splitChapters } from './chapters.ts';
import { buildChunks, chaptersHash } from './chunks.ts';
import type { LoadedFile } from './load.ts';

/** 文件之间隔一个空行。 */
const FILE_GAP = '\n\n';

/** 一个要放进原作的文件，和它的作用（正文 / 设定资料）。 */
export interface SourcePart {
  file: LoadedFile;
  role: SourceRole;
}

/** 改章节（23.2）。 */
export type ChapterOp = SourceChapterOp;

/**
 * 原作库（23.2）：<数据目录>/sources/<原作 id>/。
 * source.json、text.txt、chapters.json、chunks.json；后面的抽取结果也放在这里。
 */
export class SourceStore {
  private readonly root: string;
  private readonly queues = new Map<string, SerialQueue>();
  /** 最近读过的全文（一部长篇几十 MB，翻章节时不用每次都读一遍）。 */
  private readonly texts = new Map<string, { chars: number; text: string }>();

  constructor(root: string) {
    this.root = root;
  }

  private dir(id: string): string {
    if (!/^[\w-]+$/.test(id)) throw new Error('原作 id 不对');
    return path.join(this.root, id);
  }

  private queue(id: string): SerialQueue {
    let q = this.queues.get(id);
    if (!q) {
      q = new SerialQueue();
      this.queues.set(id, q);
    }
    return q;
  }

  async list(): Promise<SourceManifest[]> {
    let names: string[];
    try {
      names = await fs.readdir(this.root);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw err;
    }
    const out: SourceManifest[] = [];
    for (const n of names) {
      try {
        out.push(await this.manifest(n));
      } catch {
        // 坏掉的或者别的文件夹：不列出来
      }
    }
    return out.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  async manifest(id: string): Promise<SourceManifest> {
    const raw = await readJsonFile(path.join(this.dir(id), 'source.json'));
    if (raw === undefined) throw new Error('原作不存在，可能已经删掉了');
    return SourceManifest.parse(raw);
  }

  async chapters(id: string): Promise<SourceChapters> {
    return SourceChapters.parse((await readJsonFile(path.join(this.dir(id), 'chapters.json'))) ?? {});
  }

  /** 整理过的全文。 */
  async text(id: string): Promise<string> {
    const m = await this.manifest(id);
    const hit = this.texts.get(id);
    if (hit && hit.chars === m.chars) return hit.text;
    let text = '';
    try {
      text = await fs.readFile(path.join(this.dir(id), 'text.txt'), 'utf8');
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
    }
    this.texts.clear();
    this.texts.set(id, { chars: text.length, text });
    return text;
  }

  /** 新建一部原作。parts 为空就是"只有作品名"。 */
  async create(p: { title: string; author?: string; note?: string; parts: SourcePart[]; maxChars: number }): Promise<SourceManifest> {
    const id = shortId('src');
    const now = new Date().toISOString();
    const { text, files, chapters } = compose('', p.parts);
    checkSize(text.length, p.maxChars);
    const manifest: SourceManifest = SourceManifest.parse({
      id,
      title: cleanTitle(p.title),
      author: (p.author ?? '').trim().slice(0, 200),
      note: (p.note ?? '').trim().slice(0, 2000),
      kind: kindOf(files),
      files,
      chars: text.length,
      createdAt: now,
      updatedAt: now,
    });
    await this.queue(id).run(async () => {
      const dir = this.dir(id);
      await fs.mkdir(dir, { recursive: true });
      if (text) await writeFileAtomic(path.join(dir, 'text.txt'), text);
      await writeFileAtomic(path.join(dir, 'chapters.json'), JSON.stringify({ chapters, detected: chapters }));
      await writeFileAtomic(path.join(dir, 'source.json'), JSON.stringify(manifest, null, 2));
    });
    return manifest;
  }

  /** 往已有的原作后面接几个文件（比如正文后面加一份设定集）。 */
  async append(id: string, parts: SourcePart[], maxChars: number): Promise<SourceManifest> {
    return this.queue(id).run(async () => {
      const m = await this.manifest(id);
      const old = await this.text(id);
      const ch = await this.chapters(id);
      const r = compose(old, parts);
      checkSize(r.text.length, maxChars);
      const next: SourceManifest = { ...m, files: [...m.files, ...r.files], chars: r.text.length, kind: kindOf([...m.files, ...r.files]), updatedAt: new Date().toISOString() };
      const dir = this.dir(id);
      await writeFileAtomic(path.join(dir, 'text.txt'), r.text);
      this.texts.delete(id);
      await writeFileAtomic(
        path.join(dir, 'chapters.json'),
        JSON.stringify({ chapters: [...ch.chapters, ...r.chapters], detected: [...ch.detected, ...r.chapters] }),
      );
      await writeFileAtomic(path.join(dir, 'source.json'), JSON.stringify(next, null, 2));
      return next;
    });
  }

  async updateMeta(id: string, p: { title?: string; author?: string; note?: string }): Promise<SourceManifest> {
    return this.queue(id).run(async () => {
      const m = await this.manifest(id);
      const next: SourceManifest = {
        ...m,
        ...(p.title !== undefined ? { title: cleanTitle(p.title) } : {}),
        ...(p.author !== undefined ? { author: p.author.trim().slice(0, 200) } : {}),
        ...(p.note !== undefined ? { note: p.note.trim().slice(0, 2000) } : {}),
        updatedAt: new Date().toISOString(),
      };
      await writeFileAtomic(path.join(this.dir(id), 'source.json'), JSON.stringify(next, null, 2));
      return next;
    });
  }

  async editChapters(id: string, op: ChapterOp): Promise<SourceChapters> {
    return this.queue(id).run(async () => {
      const ch = await this.chapters(id);
      const text = await this.text(id);
      const chapters = applyChapterOp(ch, op, text);
      const next = { chapters, detected: ch.detected };
      await writeFileAtomic(path.join(this.dir(id), 'chapters.json'), JSON.stringify(next));
      const m = await this.manifest(id);
      await writeFileAtomic(path.join(this.dir(id), 'source.json'), JSON.stringify({ ...m, updatedAt: new Date().toISOString() }, null, 2));
      return next;
    });
  }

  /** 按现在的章节和块大小切好的块；章节或者块大小变了就重新切。 */
  async chunks(id: string, size: number): Promise<SourceChunk[]> {
    return this.queue(id).run(async () => {
      const file = path.join(this.dir(id), 'chunks.json');
      const { chapters } = await this.chapters(id);
      const hash = chaptersHash(chapters);
      const cached = SourceChunks.safeParse(await readJsonFile(file).catch(() => undefined));
      if (cached.success && cached.data.chunkSize === size && cached.data.chaptersHash === hash) return cached.data.chunks;
      const chunks = buildChunks(await this.text(id), chapters, size);
      await writeFileAtomic(file, JSON.stringify({ chunkSize: size, chaptersHash: hash, chunks }));
      return chunks;
    });
  }

  async delete(id: string): Promise<void> {
    await this.queue(id).run(() => fs.rm(this.dir(id), { recursive: true, force: true, maxRetries: 5 }));
    this.texts.delete(id);
  }
}

/** 把几个文件接在已有的文字后面，算出每个文件的位置和章节。 */
function compose(old: string, parts: SourcePart[]): { text: string; files: SourceFile[]; chapters: SourceChapter[] } {
  let text = old;
  const files: SourceFile[] = [];
  const chapters: SourceChapter[] = [];
  for (const { file, role } of parts) {
    const body = file.doc.lines.join('\n');
    if (!body.trim()) throw new Error(`「${file.name}」里没有文字`);
    const start = text ? text.length + FILE_GAP.length : 0;
    text = text ? text + FILE_GAP + body : body;
    const end = text.length;
    files.push({ name: file.name, format: file.format, role, size: file.size, hash: file.hash, ...(file.encoding ? { encoding: file.encoding } : {}), start, end });
    const fallback = (file.format === 'paste' ? file.name : file.name.replace(/\.[^.]+$/, '')).trim() || '正文';
    chapters.push(...placeChapters(splitChapters(file.doc, fallback), file.doc.lines, start, end, role));
  }
  return { text, files, chapters };
}

function kindOf(files: SourceFile[]): SourceKind {
  if (!files.length) return 'name';
  return files.some((f) => f.role === 'story') ? 'novel' : 'reference';
}

function cleanTitle(t: string): string {
  const s = t.trim().slice(0, 200);
  if (!s) throw new Error('原作要有个名字');
  return s;
}

function checkSize(chars: number, max: number): void {
  if (chars > max) throw new Error(`原作太长了（${wan(chars)}，上限 ${wan(max)}，可以在设置的「原作」里改）`);
}

const wan = (n: number) => (n >= 10_000 ? `${(n / 10_000).toFixed(n >= 1_000_000 ? 0 : 1)} 万字` : `${n} 字`);

/** 改章节。所有章节始终首尾相接（不同文件之间隔一个空行）。 */
export function applyChapterOp(ch: SourceChapters, op: ChapterOp, text: string): SourceChapter[] {
  const list = ch.chapters.map((c) => ({ ...c }));
  const find = (id: string): [number, SourceChapter] => {
    const i = list.findIndex((c) => c.id === id);
    const c = list[i];
    if (!c) throw new Error('章节不存在，可能已经改过了');
    return [i, c];
  };
  switch (op.kind) {
    case 'rename': {
      const t = op.title.trim().slice(0, 200);
      if (!t) throw new Error('章节名不能是空的');
      find(op.chapterId)[1].title = t;
      return list;
    }
    case 'renameVolume': {
      const to = op.to.trim().slice(0, 200);
      for (const c of list) if (c.volume === op.from) c.volume = to;
      return list;
    }
    case 'merge': {
      const [i, c] = find(op.chapterId);
      const next = list[i + 1];
      if (!next) throw new Error('这是最后一章，后面没有能合并的');
      if (next.role !== c.role) throw new Error('正文和设定资料不能合并成一章');
      c.end = next.end;
      list.splice(i + 1, 1);
      return list;
    }
    case 'split': {
      const [i, c] = find(op.chapterId);
      if (!(op.at > c.start && op.at < c.end) || text[op.at - 1] !== '\n') throw new Error('只能在这一章中间的某一行开头拆开');
      const line = text.slice(op.at, text.indexOf('\n', op.at) < 0 ? c.end : Math.min(c.end, text.indexOf('\n', op.at))).trim();
      const title = (op.title?.trim() || line.slice(0, 40) || '新的一章').slice(0, 200);
      const tail: SourceChapter = { ...c, id: `c${op.at}`, title, start: op.at, end: c.end };
      delete tail.auto;
      c.end = op.at;
      list.splice(i + 1, 0, tail);
      return list;
    }
    case 'skip': {
      const ids = new Set(op.chapterIds);
      for (const c of list) if (ids.has(c.id)) c.skip = op.skip;
      return list;
    }
    case 'reset':
      return ch.detected.map((c) => ({ ...c }));
  }
}
