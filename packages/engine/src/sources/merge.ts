/**
 * 合并（23.3）：把各块的抽取结果合并成原作索引。引擎做，不调模型。
 *
 * - 人物按名字和称呼合并：两个条目共用一个名字或称呼就是同一个人。泛称不参与；同一块里指两个人的称呼也不参与。
 * - 然后按顺序用上 AI 复核的建议和你的手动修改（合并、拆开、改名、不是人物），都用名字指人。
 * - 地点、术语按名字合并；时间线就是各块的事件按原文顺序接起来；每章的摘要是这一章各段的摘要接起来。
 */
import { createHash } from 'node:crypto';
import type {
  IndexEvent,
  IndexLine,
  IndexPerson,
  IndexThing,
  SourceChapter,
  SourceChunk,
  SourceIndex,
  SourceNote,
  SourcePeopleOp,
} from '@auto-adv/schema';
import { cleanName, nameKey } from './extract.ts';
import { absoluteAt } from './store.ts';

export interface MergeInput {
  chapters: SourceChapter[];
  /** 现在的块（按原文顺序）。 */
  chunks: SourceChunk[];
  /** 块 id → 抽取结果（只给和块内容对得上的）。 */
  notes: Map<string, SourceNote>;
  /** 凭记忆读的（只有作品名）。 */
  memory: SourceNote[];
  generic: string[];
  /** AI 复核的建议，再加上你的手动修改，按顺序。 */
  ops: SourcePeopleOp[];
  volumes: Record<string, string>;
}

/** 一块里的一个人物条目，带上位置。 */
interface Entry {
  name: string;
  aliases: string[];
  facts: string[];
  changes: string[];
  /** 每条状态变化在全文里的位置（发生的那一章的开头；不知道是哪一章的是这一块的开头）。 */
  changeAt: number[];
  relations: { to: string; relation: string }[];
  chunk: string;
  at: number;
  chapter: string;
  /** 用来合并的名字（第一个不是泛称的名字或称呼）。 */
  anchor: string;
  /** 这个条目能用来合并的称呼（不是泛称、在这一块里不指两个人）。 */
  links: string[];
}

/** 一块的抽取结果和它在全文里的位置。 */
interface Placed {
  note: SourceNote;
  chunk: SourceChunk | null;
  /** 块正文里的位置 → 全文里的位置；凭记忆的是 -1。 */
  abs: (rel: number) => number;
}

export function mergeNotes(input: MergeInput): Omit<SourceIndex, 'basis' | 'builtAt' | 'formatVersion'> {
  const generic = new Set(input.generic.map((g) => nameKey(g)).filter(Boolean));
  const chapterAt = locator(input.chapters);

  const placed: Placed[] = [];
  for (const chunk of input.chunks) {
    const note = input.notes.get(chunk.id);
    if (note) placed.push({ note, chunk, abs: (rel) => absoluteAt(chunk, rel) });
  }
  for (const note of input.memory) placed.push({ note, chunk: null, abs: () => -1 });

  // ───── 人物条目 ─────
  const entries: Entry[] = [];
  let nameless = 0;
  for (const { note, chunk, abs } of placed) {
    const at = chunk ? abs(0) : -1;
    const chapter = chunk ? chapterAt(at) : '';
    // 这一块里指两个人的称呼
    const owners = new Map<string, number>();
    note.people.forEach((p, i) => {
      for (const a of p.aliases) {
        const k = nameKey(a);
        const had = owners.get(k);
        owners.set(k, had === undefined || had === i ? i : -1);
      }
    });
    const primary = new Set(note.people.map((p) => nameKey(p.name)));
    for (const p of note.people) {
      const names = [p.name, ...p.aliases].map(cleanName).filter(Boolean);
      const usable = names.filter((n) => {
        const k = nameKey(n);
        if (generic.has(k)) return false;
        // 称呼指两个人（又不是谁的正名）：不参与合并
        return !(owners.get(k) === -1 && !primary.has(k));
      });
      const anchor = usable[0];
      if (!anchor) {
        nameless++;
        continue;
      }
      entries.push({
        name: cleanName(p.name),
        aliases: p.aliases,
        facts: p.facts,
        changes: p.changes,
        changeAt: p.changes.map((_, i) => {
          const part = note.parts[p.changeParts[i] ?? -1];
          return chunk && part ? abs(part.at) : at;
        }),
        relations: p.relations,
        chunk: note.chunk,
        at,
        chapter,
        anchor: nameKey(anchor),
        links: usable.map(nameKey),
      });
    }
  }

  // ───── 按名字连起来 ─────
  const uf = new UnionFind();
  for (const e of entries) for (const l of e.links) uf.union(e.anchor, l);
  const groups = new Groups();
  for (const e of entries) for (const l of e.links) groups.put(l, uf.find(l));
  const edited = new Set<string>();
  for (const op of input.ops) groups.apply(op, edited);

  // ───── 人物 ─────
  interface Acc {
    gid: string;
    entries: Entry[];
  }
  const accs = new Map<string, Acc>();
  for (const e of entries) {
    const gid = groups.of(e.anchor);
    if (!gid || groups.dropped.has(gid)) continue;
    let a = accs.get(gid);
    if (!a) {
      a = { gid, entries: [] };
      accs.set(gid, a);
    }
    a.entries.push(e);
  }

  const people: IndexPerson[] = [];
  const idOfGroup = new Map<string, string>();
  const usedIds = new Set<string>();
  const sorted = [...accs.values()].sort((x, y) => mentions(y.entries) - mentions(x.entries) || firstAt(x.entries) - firstAt(y.entries));
  for (const a of sorted) {
    const name = groups.renamed.get(a.gid) ?? commonName(a.entries, generic);
    let id = `p${hash(nameKey(name)).slice(0, 10)}`;
    for (let i = 2; usedIds.has(id); i++) id = `p${hash(`${nameKey(name)}#${i}`).slice(0, 10)}`;
    usedIds.add(id);
    idOfGroup.set(a.gid, id);
    const nameK = nameKey(name);
    // 别的称呼：这个人物名下的所有名字（显示原文的写法）
    const display = new Map<string, string>();
    for (const e of a.entries) {
      for (const n of [e.name, ...e.aliases].map(cleanName)) {
        const k = nameKey(n);
        if (!n || k === nameK || display.has(k)) continue;
        if (generic.has(k)) continue;
        if (groups.of(k) !== a.gid) continue;
        display.set(k, n);
      }
    }
    const ordered = [...a.entries].sort((x, y) => x.at - y.at);
    const first = ordered[0] as Entry;
    const last = ordered.at(-1) as Entry;
    people.push({
      id,
      name,
      aliases: [...display.values()],
      mentions: mentions(a.entries),
      first: { at: first.at, chapter: first.chapter },
      last: { at: last.at, chapter: last.chapter },
      facts: lines(ordered.flatMap((e) => e.facts.map((text) => ({ text, at: e.at, chapter: e.chapter })))),
      changes: lines(
        ordered.flatMap((e) =>
          e.changes.map((text, i) => {
            const at = e.changeAt[i] ?? e.at;
            return { text, at, chapter: at === e.at ? e.chapter : chapterAt(at) };
          }),
        ),
      ),
      relations: [],
      quotes: [],
      edited: edited.has(a.gid),
    });
  }
  const byId = new Map(people.map((p) => [p.id, p]));
  const personOf = (n: string): IndexPerson | null => {
    const gid = groups.of(nameKey(n));
    const id = gid ? idOfGroup.get(gid) : undefined;
    return id ? (byId.get(id) ?? null) : null;
  };

  // 关系
  for (const a of sorted) {
    const p = byId.get(idOfGroup.get(a.gid) ?? '');
    if (!p) continue;
    const seen = new Set<string>();
    for (const e of [...a.entries].sort((x, y) => x.at - y.at)) {
      for (const r of e.relations) {
        const other = personOf(r.to);
        if (other?.id === p.id) continue;
        const key = `${other?.id ?? nameKey(r.to)}\u0000${r.relation}`;
        if (seen.has(key)) continue;
        seen.add(key);
        p.relations.push({ to: other?.id ?? '', name: other?.name ?? r.to, relation: r.relation, at: e.at, chapter: e.chapter });
      }
    }
  }

  // 台词
  for (const { note, chunk, abs } of placed) {
    if (!chunk) continue;
    for (const q of note.quotes) {
      const p = personOf(q.speaker);
      if (!p) continue;
      const at = abs(q.at);
      if (p.quotes.some((x) => x.text === q.text)) continue;
      p.quotes.push({ text: q.text, at, chapter: chapterAt(at) });
    }
  }
  for (const p of people) p.quotes.sort((x, y) => x.at - y.at);

  // ───── 地点、术语 ─────
  const things = (pick: (n: SourceNote) => SourceNote['places'], prefix: string): IndexThing[] => {
    const map = new Map<string, { name: string; kinds: Map<string, number>; lines: IndexLine[]; chunks: Set<string>; at: number; chapter: string }>();
    for (const { note, chunk, abs } of placed) {
      const at = chunk ? abs(0) : -1;
      const chapter = chunk ? chapterAt(at) : '';
      for (const t of pick(note)) {
        const k = nameKey(t.name);
        if (!k) continue;
        let cur = map.get(k);
        if (!cur) {
          cur = { name: cleanName(t.name), kinds: new Map(), lines: [], chunks: new Set(), at, chapter };
          map.set(k, cur);
        }
        cur.chunks.add(note.chunk);
        if (t.kind) cur.kinds.set(t.kind, (cur.kinds.get(t.kind) ?? 0) + 1);
        if (t.description) cur.lines.push({ text: t.description, at, chapter });
      }
    }
    return [...map.entries()]
      .map(([k, v]) => ({
        id: `${prefix}${hash(k).slice(0, 10)}`,
        name: v.name,
        kind: [...v.kinds.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? '',
        descriptions: lines(v.lines),
        mentions: v.chunks.size,
        first: { at: v.at, chapter: v.chapter },
      }))
      .sort((a, b) => b.mentions - a.mentions || a.first.at - b.first.at);
  };
  const places = things((n) => n.places, 'l');
  const terms = things((n) => n.terms, 't');

  // ───── 时间线 ─────
  const events: IndexEvent[] = [];
  let seq = 0;
  for (const { note, chunk, abs } of placed) {
    const chunkAt = chunk ? abs(0) : -1;
    for (const e of note.events) {
      const part = e.part >= 0 ? note.parts[e.part] : undefined;
      const at = chunk ? (part ? abs(part.at) : chunkAt) : -1;
      const who: string[] = [];
      for (const n of e.who) {
        const p = personOf(n);
        if (p && !who.includes(p.id)) who.push(p.id);
      }
      events.push({
        id: `e${(seq++).toString(36)}`,
        text: e.text,
        who,
        where: e.where,
        weight: e.weight,
        fork: e.fork,
        at,
        chapter: chunk ? chapterAt(at) : '',
      });
    }
  }
  // 同一块里模型偶尔把章号写乱：按位置排一下（稳定排序，同一章里保持模型写的顺序）
  events.sort((a, b) => a.at - b.at);

  // ───── 每章的摘要 ─────
  const chapterSums = new Map<string, string[]>();
  for (const { note, chunk, abs } of placed) {
    if (!chunk) continue;
    for (const p of note.parts) {
      if (!p.summary) continue;
      const ch = chapterAt(abs(p.at));
      const list = chapterSums.get(ch) ?? [];
      list.push(p.summary);
      chapterSums.set(ch, list);
    }
  }

  return {
    people,
    places,
    terms,
    events,
    chapters: Object.fromEntries([...chapterSums].map(([k, v]) => [k, v.join('')])),
    volumes: input.volumes,
    notes: placed.length,
    nameless,
  };
}

/** 全文里的位置 → 章节 id（章节首尾相接铺满全文）。 */
export function locator(chapters: SourceChapter[]): (at: number) => string {
  const list = [...chapters].sort((a, b) => a.start - b.start);
  return (at) => {
    if (at < 0) return '';
    let lo = 0;
    let hi = list.length - 1;
    let hit = list[0]?.id ?? '';
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      const c = list[mid] as SourceChapter;
      if (c.start <= at) {
        hit = c.id;
        lo = mid + 1;
      } else hi = mid - 1;
    }
    return hit;
  };
}

const mentions = (es: Entry[]) => new Set(es.map((e) => e.chunk)).size;
const firstAt = (es: Entry[]) => Math.min(...es.map((e) => e.at));
const hash = (s: string) => createHash('sha256').update(s).digest('hex');

/** 去掉重复的句子，按位置排。 */
function lines(list: IndexLine[]): IndexLine[] {
  const seen = new Set<string>();
  const out: IndexLine[] = [];
  for (const l of [...list].sort((a, b) => a.at - b.at)) {
    const k = l.text.replace(/[\s，。、；;,.!！?？]/g, '');
    if (!k || seen.has(k)) continue;
    seen.add(k);
    out.push(l);
  }
  return out;
}

/** 最常用的正名（不是泛称）；一样多的取先出现的。 */
function commonName(es: Entry[], generic: Set<string>): string {
  const count = new Map<string, { n: number; at: number; name: string }>();
  for (const e of es) {
    const k = nameKey(e.name);
    if (!k || generic.has(k)) continue;
    const c = count.get(k) ?? { n: 0, at: e.at, name: e.name };
    c.n++;
    c.at = Math.min(c.at, e.at);
    count.set(k, c);
  }
  const best = [...count.values()].sort((a, b) => b.n - a.n || a.at - b.at)[0];
  return best?.name ?? es[0]?.name ?? '';
}

class UnionFind {
  private readonly parent = new Map<string, string>();
  find(x: string): string {
    let p = this.parent.get(x);
    if (p === undefined) {
      this.parent.set(x, x);
      return x;
    }
    while (p !== x) {
      const gp = this.parent.get(p) as string;
      this.parent.set(x, gp);
      x = p;
      p = gp;
    }
    return x;
  }
  union(a: string, b: string): void {
    const ra = this.find(a);
    const rb = this.find(b);
    if (ra !== rb) this.parent.set(rb, ra);
  }
}

/** 名字 → 人物组；在上面做合并、拆开、改名、不是人物。 */
class Groups {
  private readonly byName = new Map<string, string>();
  private next = 0;
  readonly renamed = new Map<string, string>();
  readonly dropped = new Set<string>();

  put(name: string, gid: string): void {
    this.byName.set(name, gid);
  }

  of(name: string): string | undefined {
    return this.byName.get(name);
  }

  private members(gid: string): string[] {
    return [...this.byName].filter(([, g]) => g === gid).map(([n]) => n);
  }

  apply(op: SourcePeopleOp, edited: Set<string>): void {
    if (op.type === 'merge') {
      const gids = [...new Set(op.names.map((n) => this.of(nameKey(n))).filter((g): g is string => !!g))];
      const [target, ...rest] = gids;
      if (!target || !rest.length) return;
      for (const g of rest) {
        for (const n of this.members(g)) this.byName.set(n, target);
        if (!this.renamed.has(target) && this.renamed.has(g)) this.renamed.set(target, this.renamed.get(g) as string);
        if (this.dropped.has(g)) this.dropped.delete(g);
      }
      edited.add(target);
      return;
    }
    if (op.type === 'split') {
      const names = op.names.map(nameKey).filter((n) => this.byName.has(n));
      if (!names.length) return;
      const gid = `split:${this.next++}`;
      for (const n of names) {
        const old = this.byName.get(n);
        if (old) edited.add(old);
        this.byName.set(n, gid);
      }
      edited.add(gid);
      return;
    }
    const gid = this.of(nameKey(op.name));
    if (!gid) return;
    edited.add(gid);
    if (op.type === 'rename') {
      const to = cleanName(op.to);
      if (to) this.renamed.set(gid, to);
      // 新名字也算这个人物的名字（之后的修改能用它指这个人）
      if (to && !this.byName.has(nameKey(to))) this.byName.set(nameKey(to), gid);
    } else this.dropped.add(gid);
  }
}
