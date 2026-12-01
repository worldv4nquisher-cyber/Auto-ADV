import type { SourceChapter, SourceManifest, SourceSettings, TextEncoding } from '@auto-adv/schema';
import type { ImportSourceParams, SourceChapterOp, SourceDetail, SourceFileInfo, SourceSummary } from '../api.ts';
import { placeChapters, splitChapters } from './chapters.ts';
import { formatOf, loadPastedText, loadSourceFile } from './load.ts';
import { type SourcePart, SourceStore } from './store.ts';

interface Deps {
  store: SourceStore;
  settings: () => Promise<SourceSettings>;
}

/** 原作库（23.2）：导入、整理、分章、切块。只在本地处理，不调模型。 */
export class SourceService {
  private readonly d: Deps;

  constructor(d: Deps) {
    this.d = d;
  }

  async list(): Promise<SourceSummary[]> {
    const out: SourceSummary[] = [];
    for (const m of await this.d.store.list()) {
      const { chapters } = await this.d.store.chapters(m.id).catch(() => ({ chapters: [] as SourceChapter[] }));
      out.push(summarize(m, chapters));
    }
    return out;
  }

  async inspect(files: string[], encodings: Record<string, TextEncoding> = {}): Promise<SourceFileInfo[]> {
    const s = await this.d.settings();
    const out: SourceFileInfo[] = [];
    for (const file of files) {
      const name = file.split(/[\\/]/).pop() ?? file;
      try {
        const f = await loadSourceFile(file, { encoding: encodings[file], maxBytes: s.maxFileMB * 1024 * 1024 });
        const text = f.doc.lines.join('\n');
        const fallback = name.replace(/\.[^.]+$/, '');
        const chapters = placeChapters(splitChapters(f.doc, fallback), f.doc.lines, 0, text.length, 'story');
        out.push({
          file,
          name,
          format: f.format,
          size: f.size,
          ...(f.encoding ? { encoding: f.encoding } : {}),
          ...(f.detected ? { detected: f.detected } : {}),
          garbled: f.garbled,
          chars: text.length,
          chapters: chapters.length,
          volumes: new Set(chapters.map((c) => c.volume).filter(Boolean)).size,
          titles: chapters.filter((c) => !c.skip).slice(0, 6).map((c) => c.title),
          sample: sampleOf(f.doc.lines),
          title: f.title,
          author: f.author,
        });
      } catch (err) {
        out.push({
          file,
          name,
          ...(formatOf(file) ? { format: formatOf(file) ?? undefined } : {}),
          size: 0,
          garbled: false,
          chars: 0,
          chapters: 0,
          volumes: 0,
          titles: [],
          sample: '',
          title: '',
          author: '',
          error: (err as Error).message,
        });
      }
    }
    return out;
  }

  async import(p: ImportSourceParams): Promise<SourceDetail> {
    const s = await this.d.settings();
    const parts: SourcePart[] = [];
    for (const f of p.files ?? []) {
      try {
        parts.push({ file: await loadSourceFile(f.file, { encoding: f.encoding, maxBytes: s.maxFileMB * 1024 * 1024 }), role: f.role ?? 'story' });
      } catch (err) {
        throw new Error(`「${f.file.split(/[\\/]/).pop()}」：${(err as Error).message}`);
      }
    }
    if (p.text) {
      const title = p.text.title.trim() || '贴进来的资料';
      if (!p.text.content.trim()) throw new Error('贴进来的文字是空的');
      parts.push({ file: loadPastedText(p.text.content, title), role: p.text.role ?? 'reference' });
    }
    let m: SourceManifest;
    if (p.sourceId) {
      if (!parts.length) throw new Error('没有要加进去的文件');
      m = await this.d.store.append(p.sourceId, parts, s.maxChars);
      if (p.title !== undefined || p.author !== undefined || p.note !== undefined) {
        m = await this.d.store.updateMeta(p.sourceId, { title: p.title, author: p.author, note: p.note });
      }
    } else {
      const first = parts[0]?.file;
      const title = p.title?.trim() || first?.title || '';
      if (!title) throw new Error('原作要有个名字');
      m = await this.d.store.create({ title, author: p.author ?? first?.author ?? '', note: p.note, parts, maxChars: s.maxChars });
    }
    return this.get(m.id);
  }

  async get(id: string): Promise<SourceDetail> {
    const s = await this.d.settings();
    const m = await this.d.store.manifest(id);
    const ch = await this.d.store.chapters(id);
    const chunks = m.chars ? await this.d.store.chunks(id, s.chunkSize) : [];
    return {
      summary: summarize(m, ch.chapters),
      manifest: m,
      chapters: ch.chapters,
      edited: !sameChapters(ch.chapters, ch.detected),
      chunks: { count: chunks.length, chars: chunks.reduce((n, c) => n + c.chars, 0), size: s.chunkSize },
    };
  }

  async chapter(id: string, chapterId: string): Promise<{ chapter: SourceChapter; text: string }> {
    const { chapters } = await this.d.store.chapters(id);
    const chapter = chapters.find((c) => c.id === chapterId);
    if (!chapter) throw new Error('章节不存在，可能已经改过了');
    const text = await this.d.store.text(id);
    return { chapter, text: text.slice(chapter.start, chapter.end) };
  }

  async edit(id: string, op: SourceChapterOp): Promise<SourceDetail> {
    await this.d.store.editChapters(id, op);
    return this.get(id);
  }

  async update(id: string, p: { title?: string; author?: string; note?: string }): Promise<SourceDetail> {
    await this.d.store.updateMeta(id, p);
    return this.get(id);
  }

  async delete(id: string): Promise<void> {
    await this.d.store.manifest(id);
    await this.d.store.delete(id);
  }
}

function summarize(m: SourceManifest, chapters: SourceChapter[]): SourceSummary {
  return {
    id: m.id,
    title: m.title,
    author: m.author,
    note: m.note,
    kind: m.kind,
    chars: m.chars,
    files: m.files.length,
    chapters: chapters.length,
    skipped: chapters.filter((c) => c.skip).length,
    volumes: new Set(chapters.map((c) => c.volume).filter(Boolean)).size,
    createdAt: m.createdAt,
    updatedAt: m.updatedAt,
  };
}

function sameChapters(a: SourceChapter[], b: SourceChapter[]): boolean {
  if (a.length !== b.length) return false;
  return a.every((c, i) => {
    const d = b[i];
    return !!d && c.start === d.start && c.end === d.end && c.title === d.title && c.volume === d.volume && c.skip === d.skip;
  });
}

/** 开头一段（跳过空行），看是不是乱码用。 */
function sampleOf(lines: string[]): string {
  const out: string[] = [];
  let n = 0;
  for (const line of lines) {
    if (!line) continue;
    out.push(line);
    n += line.length;
    if (n > 240 || out.length >= 6) break;
  }
  return out.join('\n').slice(0, 300);
}
