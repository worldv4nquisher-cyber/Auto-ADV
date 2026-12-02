import { createHash } from 'node:crypto';
import type { SourceChapter, SourceChunk } from '@auto-adv/schema';

/**
 * 切块（23.3）：在章节里按段落切，每块大约 size 字；短的章节和后面的章节并成一块；不跨卷，
 * 也不把正文和设定资料并在一块里。跳过的章节不进任何一块。
 */
export function buildChunks(text: string, chapters: SourceChapter[], size: number): SourceChunk[] {
  const out: SourceChunk[] = [];
  const seen = new Map<string, number>();
  let buf: { chapters: string[]; ranges: [number, number][]; chars: number; role: SourceChapter['role'] } | null = null;
  let group = '';
  const flush = () => {
    if (!buf?.chars) {
      buf = null;
      return;
    }
    const body = buf.ranges.map(([a, b]) => text.slice(a, b)).join('\n');
    const hash = createHash('sha256').update(body).digest('hex');
    const n = (seen.get(hash) ?? 0) + 1;
    seen.set(hash, n);
    out.push({ id: `k${hash.slice(0, 12)}${n > 1 ? `-${n}` : ''}`, hash, chapters: buf.chapters, ranges: buf.ranges, chars: buf.chars, role: buf.role });
    buf = null;
  };
  const limit = Math.round(size * 1.25);
  for (const ch of chapters) {
    if (ch.skip) continue;
    const key = `${ch.role}\u0000${ch.volume}`;
    if (key !== group) {
      flush();
      group = key;
    }
    const len = ch.end - ch.start;
    if (len > limit) {
      flush();
      for (const [a, b] of splitRange(text, ch.start, ch.end, size)) {
        buf = { chapters: [ch.id], ranges: [[a, b]], chars: b - a, role: ch.role };
        flush();
      }
      continue;
    }
    if (buf && buf.chars + len > limit) flush();
    buf ??= { chapters: [], ranges: [], chars: 0, role: ch.role };
    buf.chapters.push(ch.id);
    const last = buf.ranges[buf.ranges.length - 1];
    // 挨着的章节接成一段
    if (last && last[1] === ch.start) last[1] = ch.end;
    else buf.ranges.push([ch.start, ch.end]);
    buf.chars += len;
  }
  flush();
  return out;
}

/** 一章太长：切成差不多一样长的几块，每块在换行处断开。 */
function splitRange(text: string, start: number, end: number, size: number): [number, number][] {
  const n = Math.max(1, Math.round((end - start) / size));
  const target = (end - start) / n;
  const out: [number, number][] = [];
  let a = start;
  for (let i = 1; i < n; i++) {
    const want = Math.round(start + target * i);
    if (want <= a) continue;
    const cut = nearestBreak(text, want, a, end);
    if (cut <= a || cut >= end) continue;
    out.push([a, cut]);
    a = cut;
  }
  out.push([a, end]);
  return out;
}

/** 离 at 最近的换行后面（找不到就在 at 处硬切）。 */
function nearestBreak(text: string, at: number, min: number, max: number): number {
  const reach = 2000;
  for (let d = 0; d < reach; d++) {
    const f = at + d;
    if (f < max && text[f - 1] === '\n') return f;
    const b = at - d;
    if (b > min && text[b - 1] === '\n') return b;
  }
  return at;
}

/** 章节列表的哈希：章节变了才重新切块。 */
export function chaptersHash(chapters: SourceChapter[]): string {
  const h = createHash('sha256');
  for (const c of chapters) h.update(`${c.start},${c.end},${c.skip ? 1 : 0},${c.role},${c.volume}\n`);
  return h.digest('hex').slice(0, 16);
}
