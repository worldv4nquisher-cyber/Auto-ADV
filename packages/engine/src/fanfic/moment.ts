/**
 * 原作时间线上的一刻（docs/ARCHITECTURE.md 23.5）：分歧点在哪、这一刻之前有什么。
 *
 * 索引里每条事实、关系、台词都带全文里的位置 `at`。人物的事实、关系按块记位置（块的起点），
 * 分歧点所在的那一块按原文里谁在分歧点之前出场过来分；事件按章记位置（同一章的几件事按顺序平分这一章）；台词的位置是准的。
 * 凭记忆读的（只有作品名）位置是 -1：没法按时间切，都算在之前。
 */
import type { FanficEntry, FanficPoint, IndexEvent, IndexLine, IndexPerson, SourceChapter, SourceIndex } from '@auto-adv/schema';

/** 切在哪：位置在 at 之前的算"这一刻之前"；events 是之前有几件事（时间线的下标）。 */
export interface Cut {
  at: number;
  events: number;
  /** 分歧点那件事（开头、读到的最后没有）。 */
  event: IndexEvent | null;
  side: 'before' | 'after' | 'start' | 'end';
  /**
   * 分歧点所在的那一块：块里的人物事实、地点说明只记了块的起点，分不出在分歧点前后。
   * 这一块里分歧点之前出场过的（原文里提到名字、事件里有、说过台词）算之前，其余的算之后。
   */
  chunk: { start: number; end: number } | null;
  /** 这一块里分歧点之前出场过的人物（id）。 */
  early: Set<string>;
  /** 这一块里分歧点之前提到过的地点、术语（名字）。 */
  earlyPlaces: Set<string>;
  /** 原作的块、章节和全文（出处准到章时用，见 `chapterRefs`）。 */
  src?: CutSource;
}

/** 块的起止（text.txt 里的位置）。 */
export interface ChunkSpan {
  start: number;
  end: number;
}

const WHOLE = (events: number): Cut => ({ at: Number.POSITIVE_INFINITY, events, event: null, side: 'end', chunk: null, early: new Set(), earlyPlaces: new Set() });

/**
 * 一件事在全文里大概占哪一段。事件只记了它在哪一章（那一章在这一块里的起点），
 * 同一章里有几件事就按顺序把这一章平分给它们：第 j 件（共 k 件）占 [起点 + j/k, 起点 + (j+1)/k)。
 * 这一章的终点取：下一件位置更靠后的事、这一章的结尾、这一块的结尾，哪个先到算哪个。
 */
function eventSpan(events: readonly IndexEvent[], i: number, chunks: readonly ChunkSpan[], chapters: readonly ChunkSpan[]): { start: number; end: number } {
  const ev = events[i] as IndexEvent;
  const same = events.filter((e) => e.at === ev.at);
  const j = same.indexOf(ev);
  const next = events.find((e) => e.at > ev.at)?.at ?? Number.POSITIVE_INFINITY;
  const chapterEnd = chapters.find((c) => c.start <= ev.at && ev.at < c.end)?.end ?? Number.POSITIVE_INFINITY;
  const chunkEnd = chunks.find((c) => c.start <= ev.at && ev.at < c.end)?.end ?? Number.POSITIVE_INFINITY;
  const end = Math.min(next, chapterEnd, chunkEnd);
  if (!Number.isFinite(end) || end <= ev.at) return { start: ev.at, end: ev.at + 1 };
  const len = end - ev.at;
  return { start: ev.at + Math.round((len * j) / same.length), end: ev.at + Math.round((len * (j + 1)) / same.length) };
}

/** 原作的块、章节的起止和全文（算分歧点在哪一块、占这一章的哪一段、块里谁在分歧点之前出场过）。 */
export interface CutSource {
  chunks?: readonly ChunkSpan[];
  chapters?: readonly ChunkSpan[];
  text?: string;
}

/** 名字在这段原文里出现过没有（单字的别名不算，太容易误中）。 */
const mentioned = (body: string, names: readonly string[]) => names.some((n) => n.length >= 2 && body.includes(n));

/** 分歧点 → 切的位置。事件 id 对不上（原作重读过）时按文字找，再按位置找最近的。 */
export function cutOf(index: SourceIndex, point: FanficPoint | undefined, entry: FanficEntry, src: CutSource = {}): Cut {
  const chunks = src.chunks ?? [];
  const chapters = src.chapters ?? [];
  const events = index.events;
  if (!point || (!point.event && !point.text)) {
    return entry === 'follow' ? { ...WHOLE(0), at: 0, side: 'start', src } : { ...WHOLE(events.length), src };
  }
  let i = point.event ? events.findIndex((e) => e.id === point.event && (!point.text || e.text === point.text)) : -1;
  if (i < 0 && point.text) i = events.findIndex((e) => e.text === point.text);
  if (i < 0 && point.at >= 0 && events.length) {
    let best = 0;
    events.forEach((e, k) => {
      if (Math.abs(e.at - point.at) < Math.abs((events[best] as IndexEvent).at - point.at)) best = k;
    });
    i = best;
  }
  const ev = events[i];
  if (!ev) return { ...WHOLE(events.length), src };
  const after = point.side !== 'before';
  // 凭记忆读的没有位置：只按时间线切
  const span = ev.at >= 0 ? eventSpan(events, i, chunks, chapters) : null;
  const at = span ? (after ? span.end : span.start) : Number.POSITIVE_INFINITY;
  const chunk = ev.at >= 0 ? (chunks.find((c) => c.start <= ev.at && ev.at < c.end) ?? null) : null;
  const early = new Set<string>();
  const earlyPlaces = new Set<string>();
  // 分歧点在一块的中间：这一块里分歧点之前出场过的人、提到过的地方和东西
  if (chunk && at < chunk.end) {
    const inside = (x: number) => x >= chunk.start && x < at;
    events.slice(0, after ? i + 1 : i).forEach((e) => {
      if (e.at < chunk.start || e.at >= chunk.end) return;
      for (const w of e.who) early.add(w);
      if (e.where) earlyPlaces.add(e.where);
    });
    for (const p of index.people) if (p.quotes.some((q) => inside(q.at))) early.add(p.id);
    // 有原文就按原文找名字，准一些
    const body = src.text?.slice(chunk.start, at) ?? '';
    if (body) {
      for (const p of index.people) if (mentioned(body, [p.name, ...p.aliases])) early.add(p.id);
      for (const t of [...index.places, ...index.terms]) if (mentioned(body, [t.name])) earlyPlaces.add(t.name);
    }
  }
  return { at, events: after ? i + 1 : i, event: ev, side: after ? 'after' : 'before', chunk, early, earlyPlaces, src };
}

/**
 * 出处准到章。人物的事实、关系，地点和术语的说明只记了块的起点，按位置算章就总是那一块的第一章：
 * 有原文时换成这一块里（这一刻之前）真的提到这些名字的那几章；一章都没提到（比如只用单字的称呼）就还是块的第一章。
 * 台词、事件、记了段号的状态变化本来就准到章，原样留着。
 */
export function chapterRefs<T extends { chapter: string; at: number }>(lines: readonly T[], names: readonly string[], cut: Cut): { chapter: string; at: number }[] {
  const text = cut.src?.text;
  const chunks = cut.src?.chunks ?? [];
  const chapters = (cut.src?.chapters ?? []) as readonly (ChunkSpan & { id?: string })[];
  if (!text || !chunks.length || !chapters.length) return [...lines];
  const memo = new Map<number, { chapter: string; at: number }[]>();
  const out: { chapter: string; at: number }[] = [];
  for (const l of lines) {
    const chunk = l.at >= 0 ? chunks.find((c) => c.start === l.at) : undefined;
    if (!chunk) {
      out.push(l);
      continue;
    }
    let hits = memo.get(chunk.start);
    if (!hits) {
      const end = Math.min(chunk.end, cut.at);
      hits = chapters
        .filter((c) => c.id && c.end > chunk.start && c.start < end && mentioned(text.slice(Math.max(c.start, chunk.start), Math.min(c.end, end)), names))
        .map((c) => ({ chapter: c.id as string, at: Math.max(c.start, chunk.start) }));
      memo.set(chunk.start, hits);
    }
    out.push(...(hits.length ? hits : [l]));
  }
  return out;
}

/** 有准确位置的（事件、台词）在这一刻之前吗。凭记忆的（-1）都算之前。 */
export const isBefore = (at: number, cut: Cut): boolean => at < 0 || at < cut.at;

/**
 * 只记了块起点的（人物的事实、状态变化、关系，地点和术语的说明）在这一刻之前吗：
 * 分歧点所在的那一块，看这个人（或者这个地方）在分歧点之前出场过没有。
 */
export function lineBefore(at: number, cut: Cut, owner: { person?: string; place?: string }): boolean {
  if (at < 0) return true;
  if (cut.chunk && at === cut.chunk.start && at < cut.at && cut.at < cut.chunk.end) {
    return owner.person ? cut.early.has(owner.person) : owner.place ? cut.earlyPlaces.has(owner.place) : false;
  }
  return at < cut.at;
}

/** 一个人物到这一刻为止的样子。 */
export interface PersonAt {
  person: IndexPerson;
  facts: IndexLine[];
  changes: IndexLine[];
  relations: IndexPerson['relations'];
  quotes: IndexLine[];
  /** 之后才写到的事实（沿原作走时拿来补外貌、性格、说话方式）。 */
  later: IndexLine[];
  /** 到这一刻为止出现在几章（凭记忆的按出现的块数）。 */
  presence: number;
  /** 最后一次出现的章节。 */
  lastChapter: string;
}

export function personAt(p: IndexPerson, cut: Cut): PersonAt {
  const keep = <T extends { at: number }>(xs: readonly T[]) => xs.filter((x) => lineBefore(x.at, cut, { person: p.id }));
  const facts = keep(p.facts);
  const changes = keep(p.changes);
  const relations = keep(p.relations);
  const quotes = p.quotes.filter((x) => isBefore(x.at, cut));
  const lines = [...facts, ...changes, ...quotes, ...relations];
  const chapters = new Set(lines.map((x) => x.chapter).filter(Boolean));
  const memory = lines.some((x) => x.at < 0);
  const last = lines.reduce<{ at: number; chapter: string } | null>((a, x) => (!a || x.at > a.at ? { at: x.at, chapter: x.chapter } : a), null);
  return {
    person: p,
    facts,
    changes,
    relations,
    quotes,
    later: p.facts.filter((x) => !facts.includes(x)),
    presence: chapters.size || (memory || lines.length ? p.mentions : 0),
    lastChapter: last?.chapter ?? '',
  };
}

/** 排在前面的多少个人按原文重数章数（`chapterRefs`）：长篇几百个人都重数太慢，后面的只是设定集里的名字。 */
const EXACT_TOP = 120;

/** 按原文数的章数和最后出现的章：只记了块起点的事实落到这一块里真的提到他的那几章。 */
function exactPresence(x: PersonAt, cut: Cut): { presence: number; lastChapter: string } {
  const p = x.person;
  const lines = [...chapterRefs([...x.facts, ...x.changes, ...x.relations], [p.name, ...p.aliases], cut), ...x.quotes];
  const chapters = new Set(lines.map((l) => l.chapter).filter(Boolean));
  if (!chapters.size) return { presence: x.presence, lastChapter: x.lastChapter };
  const last = lines.reduce((a, l) => (l.chapter && l.at > a.at ? l : a), { at: Number.NEGATIVE_INFINITY, chapter: x.lastChapter });
  return { presence: chapters.size, lastChapter: last.chapter };
}

/** 到这一刻为止出现过的人物，按出现的章数排（沿原作走按全书排：后面要登场的也要带）。 */
export function rankPeople(index: SourceIndex, cut: Cut, entry: FanficEntry): PersonAt[] {
  const whole: Cut = { ...WHOLE(index.events.length), src: cut.src };
  const order = (a: PersonAt, b: PersonAt) => b.presence - a.presence || b.person.mentions - a.person.mentions;
  const rows = index.people
    .map((p) => {
      const now = personAt(p, cut);
      const basis = entry === 'follow' ? personAt(p, whole) : now;
      return { ...now, presence: basis.presence, basis };
    })
    .filter((x) => x.presence > 0)
    .sort(order);
  if (!cut.src?.text) return rows.map(({ basis: _b, ...x }) => x);
  return rows
    .map(({ basis, ...x }, i) => {
      if (i >= EXACT_TOP) return x;
      const exact = exactPresence(basis, entry === 'follow' ? whole : cut);
      return { ...x, presence: exact.presence, lastChapter: entry === 'follow' ? x.lastChapter : exact.lastChapter };
    })
    .sort(order);
}

/** 写到"不在了"的状态变化（去世、离开、失踪……）。 */
const GONE = /死|亡|去世|过世|身故|牺牲|遇害|被杀|丧命|离开了|离去|出走|失踪|下落不明|消失/;

export interface MomentPerson {
  id: string;
  name: string;
  aliases: string[];
  presence: number;
  lastChapter: string;
  /** 到这一刻为止写到他不在了（去世、离开……）：那一句。 */
  gone: string;
  /** 这一刻在场（分歧点那件事里有他）。 */
  here: boolean;
}

export interface Moment {
  cut: Cut;
  /** 分歧点那一章（开头、读到的最后没有）。 */
  chapter: { id: string; title: string; volume: string; summary: string } | null;
  people: MomentPerson[];
  /** 主要人物之间最近的关系。 */
  relations: { from: string; to: string; relation: string; chapter: string }[];
  /** 之前有几件事、几章。 */
  eventsBefore: number;
  chaptersBefore: number;
}

/** 选中一件事时旁边显示的局面：谁在场、谁已经不在了、主要的关系。 */
export function momentOf(index: SourceIndex, chapters: readonly SourceChapter[], cut: Cut, entry: FanficEntry, limit = 60): Moment {
  const ranked = rankPeople(index, cut, entry).slice(0, limit);
  const here = new Set(cut.event?.who ?? []);
  const people: MomentPerson[] = ranked.map((x) => {
    const gone = [...x.changes].reverse().find((c) => GONE.test(c.text));
    return {
      id: x.person.id,
      name: x.person.name,
      aliases: x.person.aliases,
      presence: x.presence,
      lastChapter: x.lastChapter,
      gone: gone?.text ?? '',
      here: here.has(x.person.id),
    };
  });
  // 前 12 个人之间最近的关系（同一对只留最后一条）
  const top = new Set(ranked.slice(0, 12).map((x) => x.person.id));
  const pairs = new Map<string, Moment['relations'][number] & { at: number }>();
  for (const x of ranked) {
    if (!top.has(x.person.id)) continue;
    for (const r of x.relations) {
      if (!top.has(r.to) || r.to === x.person.id) continue;
      const k = [x.person.id, r.to].sort().join('|');
      const had = pairs.get(k);
      if (!had || r.at >= had.at) pairs.set(k, { from: x.person.name, to: r.name, relation: r.relation, chapter: r.chapter, at: r.at });
    }
  }
  const relations = [...pairs.values()]
    .sort((a, b) => b.at - a.at)
    .slice(0, 16)
    .map(({ at: _at, ...r }) => r);
  const ch = cut.event ? chapters.find((c) => c.id === cut.event?.chapter) : undefined;
  return {
    cut,
    chapter: ch ? { id: ch.id, title: ch.title, volume: ch.volume, summary: index.chapters[ch.id] ?? '' } : null,
    people,
    relations,
    eventsBefore: cut.events,
    chaptersBefore: chapters.filter((c) => !c.skip && c.role === 'story' && c.end <= (Number.isFinite(cut.at) ? cut.at : Number.POSITIVE_INFINITY)).length,
  };
}

/** 这一刻之前的章节（有摘要的），按顺序。 */
export function chaptersBefore(index: SourceIndex, chapters: readonly SourceChapter[], cut: Cut): SourceChapter[] {
  return chapters.filter((c) => !c.skip && c.start < cut.at && index.chapters[c.id]);
}

/** 这一刻之后的章节（有摘要的）。分歧点在一章中间时，这一章前后都算。 */
export function chaptersAfter(index: SourceIndex, chapters: readonly SourceChapter[], cut: Cut): SourceChapter[] {
  return chapters.filter((c) => !c.skip && c.end > cut.at && index.chapters[c.id]);
}

/** 显示用的分歧点："第 12 章「……」之后：……"。 */
export function pointLabel(point: FanficPoint | undefined, entry: FanficEntry): string {
  if (!point || (!point.event && !point.text)) return entry === 'follow' ? '从开头' : '读到的最后';
  const where = point.chapterTitle ? `「${point.chapterTitle}」` : '';
  return `${where}${point.side === 'before' ? '这件事之前' : '这件事之后'}：${point.text}`;
}
