/**
 * 同人世界（docs/ARCHITECTURE.md 23.4、23.5）：新建时整理选项，创世的「原作」这一步，
 * 后面每一步的"原作"一段，选分歧点时的局面，「让 AI 想几个如果」。
 */
import { createHash } from 'node:crypto';
import {
  type Character,
  type FanficEntry,
  FanficInfo,
  FanficInput,
  type FanficPoint,
  FORMAT_VERSION,
  type IndexPerson,
  type Location,
  type LoreEntry,
  type SourceChapter,
  type SourceIndex,
  type SourceManifest,
  type StyleGuide,
} from '@auto-adv/schema';
import { idAllocator, pruneCharacterRefs, pruneLocationRefs, toCharacter, toLocation, toLore } from '../genesis/convert.ts';
import { CHARACTER_MODEL_FIELDS, LOCATION_MODEL_FIELDS, LORE_MODEL_FIELDS, locationRange, loreRange } from '../genesis/prompts.ts';
import type { StepOptions } from '../genesis/prompts.ts';
import type { ModelGateway, ModelHandle } from '../llm/gateway.ts';
import { generateJson, stripThinking } from '../llm/structured.ts';
import type { SettingsStore } from '../settings-store.ts';
import type { SourceReader } from '../sources/reader.ts';
import type { SourceStore } from '../sources/store.ts';
import type { StyleService } from '../style/service.ts';
import { clip } from '../world/render.ts';
import type { WorldData, WorldStore } from '../world/store.ts';
import { chapterRefs, chaptersAfter, chaptersBefore, type Cut, type CutSource, cutOf, type Moment, momentOf, personAt, pointLabel, rankPeople } from './moment.ts';
import {
  canonCharacterPrompt,
  canonCharacterSpec,
  canonStoryPrompt,
  canonWorldPrompt,
  canonWorldSpec,
  type ChapterTitles,
  chapterTitles,
  FANFIC_SYSTEM,
  type FanficMaterial,
  fanficHead,
  laterText,
  pickQuotes,
  spread,
  summariesText,
  thingLines,
  thingsBefore,
  thingsLine,
  whatIfPrompt,
  whatIfSpec,
} from './prompts.ts';

export interface FanficDeps {
  sources: SourceStore;
  reader: SourceReader;
  style: StyleService;
  gateway: ModelGateway;
  settings: SettingsStore;
  worlds: WorldStore;
}

/** 「原作」这一步：世界、这一步的模型、进度。 */
export interface CanonStepContext {
  worldId: string;
  data: WorldData;
  options: StepOptions;
  handle: ModelHandle;
  signal: AbortSignal;
  progress: (chars: number) => void;
  note?: string;
}

/** 选分歧点时显示的局面（新建世界页）。 */
export interface SourceMomentView extends Omit<Moment, 'cut'> {
  /** 分歧点那件事（开头、读到的最后没有）。 */
  event: { id: string; text: string; chapter: string; at: number; who: string[]; fork: boolean; weight: number } | null;
  side: Moment['cut']['side'];
  /** 默认带进世界的人物（按设置里的"默认带几个"取前几个）。 */
  defaults: string[];
  /** 原作是凭 AI 的记忆读的（只有作品名）：写出来的可能不准。 */
  memory: boolean;
}

/** 一次「原作」最多同时写几个人物。 */
const CHARACTER_CONCURRENCY = 3;
/** 每个人最多给几句原文台词让模型挑。 */
const QUOTE_CANDIDATES = 24;
/** 原作人物的出处最多记几章。 */
const MAX_REFS = 40;
/** 平行世界里锁住的字段：人物照原作，世界换成新设定。 */
const PARALLEL_LOCKS = ['name', 'aliases', 'personality.traits', 'personality.values', 'personality.fears', 'speech.style', 'speech.examples', 'relationships'];
const STYLE_FIELDS = ['prose.description', 'prose.pov', 'prose.samples'];

const sha = (s: string) => createHash('sha256').update(s).digest('hex').slice(0, 16);

/** 出处：这些位置所在的章节，按顺序、去重、最多 n 个。 */
function refsOf(lines: readonly { chapter: string; at: number }[], n = MAX_REFS): string[] {
  const out: string[] = [];
  for (const l of [...lines].sort((a, b) => a.at - b.at)) if (l.chapter && !out.includes(l.chapter)) out.push(l.chapter);
  return out.length > n ? spread(out, n) : out;
}

/** 几个任务，最多同时跑 n 个。 */
async function pool<T>(items: readonly T[], n: number, fn: (x: T, i: number) => Promise<void>): Promise<void> {
  let next = 0;
  const workers = Array.from({ length: Math.min(n, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      await fn(items[i] as T, i);
    }
  });
  await Promise.all(workers);
}

/** 几个调用（可能同时跑）收到的字数加起来报给界面。 */
class Progress {
  private done = 0;
  private readonly live = new Map<object, number>();
  private readonly emit: (chars: number) => void;

  constructor(emit: (chars: number) => void) {
    this.emit = emit;
  }

  track(): { tick: (n: number) => void; end: () => void } {
    const key = {};
    return {
      tick: (n) => {
        this.live.set(key, n);
        this.emit(this.done + [...this.live.values()].reduce((a, b) => a + b, 0));
      },
      end: () => {
        this.done += this.live.get(key) ?? 0;
        this.live.delete(key);
      },
    };
  }
}

export class FanficService {
  private readonly d: FanficDeps;

  constructor(d: FanficDeps) {
    this.d = d;
  }

  private async source(id: string): Promise<{ manifest: SourceManifest; index: SourceIndex; chapters: SourceChapter[]; where: CutSource }> {
    const manifest = await this.d.sources.manifest(id).catch(() => null);
    if (!manifest) throw Object.assign(new Error('原作库里找不到这部原作'), { code: 'not_found' });
    const s = await this.d.settings.get();
    const memory = manifest.kind === 'name';
    const [index, { chapters }, chunks, text] = await Promise.all([
      this.d.reader.index(id),
      this.d.sources.chapters(id),
      memory ? Promise.resolve([]) : this.d.sources.chunks(id, s.sources.chunkSize),
      memory ? Promise.resolve('') : this.d.sources.text(id),
    ]);
    if (!index.notes) throw Object.assign(new Error(`《${manifest.title}》还没读：先在原作库里读一遍`), { code: 'invalid' });
    const spans = chunks.flatMap((c) => {
      const first = c.ranges[0];
      const last = c.ranges.at(-1);
      return first && last ? [{ start: first[0], end: last[1] }] : [];
    });
    return { manifest, index, chapters, where: { chunks: spans, chapters, text } };
  }

  /** 选分歧点时旁边显示的局面：谁在场、谁已经不在了、主要的关系，和默认带进世界的人物。 */
  async moment(p: { sourceId: string; entry: FanficEntry; point?: FanficPoint }): Promise<SourceMomentView> {
    const [{ manifest, index, chapters, where }, s] = await Promise.all([this.source(p.sourceId), this.d.settings.get()]);
    const m = momentOf(index, chapters, cutOf(index, p.point, p.entry, where), p.entry);
    const ev = m.cut.event;
    return {
      chapter: m.chapter,
      people: m.people,
      relations: m.relations,
      eventsBefore: m.eventsBefore,
      chaptersBefore: m.chaptersBefore,
      event: ev ? { id: ev.id, text: ev.text, chapter: ev.chapter, at: ev.at, who: ev.who, fork: ev.fork, weight: ev.weight } : null,
      side: m.cut.side,
      defaults: m.people.filter((x) => !x.gone).slice(0, s.fanfic.people).map((x) => x.id),
      memory: manifest.kind === 'name',
    };
  }

  /** 新建同人世界：把界面上选的整理成 world.json 的 fanfic（分歧点补上文字和章节，人物补上名字）。 */
  async prepare(raw: FanficInput): Promise<FanficInfo> {
    const input = FanficInput.parse(raw);
    const [{ manifest, index, chapters, where }, s] = await Promise.all([this.source(input.sourceId), this.d.settings.get()]);
    const cut = cutOf(index, input.point, input.entry, where);
    const ev = cut.event;
    const point: FanficPoint | undefined = ev
      ? {
          event: ev.id,
          side: cut.side === 'before' ? 'before' : 'after',
          text: ev.text,
          chapter: ev.chapter,
          chapterTitle: chapters.find((c) => c.id === ev.chapter)?.title ?? '',
          at: ev.at,
        }
      : undefined;
    const byId = new Map(index.people.map((x) => [x.id, x]));
    const ranked = rankPeople(index, cut, input.entry);
    let ids = input.people ? input.people.filter((id) => byId.has(id)) : ranked.slice(0, s.fanfic.people).map((x) => x.person.id);
    let protagonist = input.protagonist;
    if (protagonist.kind === 'canon') {
      const who = byId.get(protagonist.person);
      if (!who) throw Object.assign(new Error('选的主角不在原作的人物表里'), { code: 'invalid' });
      protagonist = { kind: 'canon', person: who.id, name: who.name };
      // 主角一定带进世界，排第一个
      ids = [who.id, ...ids.filter((id) => id !== who.id)];
    }
    if (!ids.length) throw Object.assign(new Error('至少带一个原作人物进世界'), { code: 'invalid' });
    return FanficInfo.parse({
      source: {
        id: manifest.id,
        title: manifest.title,
        author: manifest.author,
        kind: manifest.kind,
        hash: sha(manifest.files.map((f) => f.hash).join(',') || `${manifest.title}\u0000${manifest.note}`),
      },
      entry: input.entry,
      ...(point ? { point } : {}),
      change: input.entry === 'whatif' ? input.change.trim() : '',
      setting: input.entry === 'parallel' ? input.setting.trim() : '',
      protagonist,
      people: ids.map((id) => ({ id, name: byId.get(id)?.name ?? id })),
      later: input.later ?? s.fanfic.later,
      parts: {},
    });
  }

  /** 后面每一步"原作"一段要用的材料（一次创世读一次索引）。原作删了也能接着建：只剩这个世界里存着的。 */
  async material(world: WorldData): Promise<FanficMaterial> {
    const f = world.manifest.fanfic as FanficInfo;
    const book = { title: f.source.title, author: f.source.author, note: '' };
    const head = fanficHead(f, book);
    const base: FanficMaterial = { head, story: world.canon ?? '', things: '', volumes: '', events: [], title: () => '', later: (world.canonLater ?? '').trim() };
    let src: Awaited<ReturnType<FanficService['source']>>;
    try {
      src = await this.source(f.source.id);
    } catch {
      return base;
    }
    const { index, chapters, manifest, where } = src;
    const cut = cutOf(index, f.point, f.entry, where);
    const title = chapterTitles(chapters);
    const things = [...thingsBefore(index.places, cut).slice(0, 15), ...thingsBefore(index.terms, cut).slice(0, 25)];
    const vols: string[] = [];
    for (const c of chaptersBefore(index, chapters, cut)) if (c.volume && !vols.includes(c.volume)) vols.push(c.volume);
    return {
      ...base,
      head: fanficHead(f, { title: manifest.title, author: manifest.author, note: manifest.note }),
      things: thingsLine(things, cut, 40),
      volumes: vols.map((v) => (index.volumes[v] ? `- ${v}：${clip(index.volumes[v] ?? '', 400)}` : '')).filter(Boolean).join('\n'),
      events: f.entry === 'follow' ? spread(index.events.slice(cut.events).filter((e) => e.weight >= 2), 40, 4) : [],
      title,
    };
  }

  // ───────────── 「原作」这一步 ─────────────

  /**
   * 从原作索引取这一刻之前的内容写进世界：人物（每人一次调用）、地点和设定集、没带进来的人物（设定集的"人物"条目）、
   * 原作前情、原作后来的发展（只在给导演看时用）、文风。都标上原作和出处；设置里开着就锁住。
   * 重抽这一步时，你改过的（改编）留着，没改过的按原作重写。
   */
  async canonStep(c: CanonStepContext): Promise<boolean> {
    const f = c.data.manifest.fanfic;
    if (!f) return false;
    const s = await this.d.settings.get();
    const src = await this.source(f.source.id).catch((err: Error) => {
      throw new Error(`《${f.source.title}》：${err.message}。这个世界是从它建的，重写「原作」这一步要先把它放回原作库并读一遍`);
    });
    const { manifest, index, chapters, where } = src;
    const cut = cutOf(index, f.point, f.entry, where);
    const title = chapterTitles(chapters);
    const head = fanficHead(f, { title: manifest.title, author: manifest.author, note: manifest.note });
    const parallel = f.entry === 'parallel';
    const prog = new Progress(c.progress);

    await this.canonCharacters(c, f, index, cut, title, head, s.fanfic.lock, s.sources.speechPicks, prog);
    if (!parallel) {
      await this.canonWorld(c, f, index, cut, title, head, s.fanfic.lock, s.fanfic.lorePeople, prog);
      await this.canonStory(c, f, index, chapters, cut, title, head, prog);
    }
    // 原作后来的发展：引擎拼出来，不调模型；只在选了给导演看时交给导演（世界设置里随时能改）
    // 你锁住（改过）的留着
    if (!c.data.manifest.locked.includes('canonLater')) {
      const later = f.entry === 'follow' ? '' : laterText(index, chaptersAfter(index, chapters, cut));
      await this.d.worlds.writeCanonText(c.worldId, 'canonLater', later);
    }
    if (manifest.kind !== 'name') await this.canonStyle(c, f, s.fanfic.lock, prog);
    return true;
  }

  private async canonCharacters(
    c: CanonStepContext,
    f: FanficInfo,
    index: SourceIndex,
    cut: Cut,
    title: ChapterTitles,
    head: string,
    lock: boolean,
    picks: number,
    prog: Progress,
  ): Promise<void> {
    const parallel = f.entry === 'parallel';
    const follow = f.entry === 'follow';
    const byId = new Map(index.people.map((x) => [x.id, x]));
    const chosen: IndexPerson[] = [];
    for (const want of f.people) {
      const p = byId.get(want.id) ?? index.people.find((x) => x.name === want.name || x.aliases.includes(want.name));
      if (p && !chosen.includes(p)) chosen.push(p);
    }
    if (!chosen.length) throw new Error('原作的人物表里找不到要带进世界的人物（原作重读过？）：重新选一下要带的人物');
    const old = c.data.characters;
    const ours = (x: Character) => x._meta.canon?.source === f.source.id;
    // 你改过的（改编）和原创的留着；没改过的原作人物按原作重写（同一个人沿用原来的 id）
    const keep = old.filter((x) => !(ours(x) && x._meta.origin === 'canon'));
    const keptPeople = new Set(keep.flatMap((x) => (ours(x) && x._meta.canon?.id ? [x._meta.canon.id] : [])));
    const replaced = new Map(old.filter((x) => ours(x) && x._meta.origin === 'canon' && x._meta.canon?.id).map((x) => [x._meta.canon?.id as string, x]));
    const todo = chosen.filter((p) => !keptPeople.has(p.id));
    const allocate = idAllocator('char', [...old.map((x) => x.id), ...(await this.d.worlds.historyIds(c.worldId, 'character'))]);
    const ids = new Map(todo.map((p) => [p.id, replaced.get(p.id)?.id ?? allocate()]));
    const named = [
      ...keep.map((x) => ({ id: x.id, name: x.name, aliases: x.aliases })),
      ...todo.map((p) => ({ id: ids.get(p.id) as string, name: p.name, aliases: p.aliases })),
    ];
    const others = chosen.map((p) => {
      const at = personAt(p, cut);
      return { name: p.name, line: clip(at.facts[0]?.text ?? '', 40) };
    });
    const protagonistId = f.protagonist.kind === 'canon' ? f.protagonist.person : null;
    const fields = [...CHARACTER_MODEL_FIELDS];
    const created: Character[] = [];
    await pool(todo, CHARACTER_CONCURRENCY, async (p) => {
      const at = personAt(p, cut);
      // 沿原作走：这一刻之前台词太少，就从全书挑（只用来学说话的口气）
      const lines = follow && at.quotes.length < 3 ? p.quotes : at.quotes;
      const quotes = spread(lines, QUOTE_CANDIDATES).map((q) => q.text);
      const protagonist = p.id === protagonistId;
      const t = prog.track();
      const { value } = await generateJson(this.d.gateway, c.handle, {
        system: FANFIC_SYSTEM,
        user: canonCharacterPrompt({
          head,
          person: at,
          others: others.filter((o) => o.name !== p.name),
          title,
          protagonist,
          follow,
          quotes,
          picks,
          note: [c.options.stepNote, c.note].filter(Boolean).join('；'),
        }),
        spec: canonCharacterSpec,
        signal: c.signal,
        onProgress: t.tick,
      });
      t.end();
      const id = ids.get(p.id) as string;
      const base = replaced.get(p.id);
      const aliases = [...new Set([...p.aliases, ...value.aliases].map((a) => a.trim()).filter((a) => a && a !== p.name))];
      const ch = toCharacter({ ...value, id: '', name: p.name, aliases, speechExamples: pickQuotes(value.picks, quotes, picks) }, id, named, c.handle.model, base);
      ch.role = protagonist ? 'protagonist' : ch.role === 'protagonist' ? 'npc' : ch.role;
      const locked = parallel ? [...PARALLEL_LOCKS, ...(protagonist ? ['role'] : [])] : lock ? fields : protagonist ? ['role'] : [];
      ch._meta = {
        ...ch._meta,
        locked,
        origin: 'canon',
        canon: { source: f.source.id, id: p.id, refs: refsOf([...chapterRefs([...at.facts, ...at.changes], [p.name, ...p.aliases], cut), ...at.quotes]), fields },
      };
      created.push(ch);
    });
    // 原作的顺序（出现多的在前），主角排第一
    const order = new Map(chosen.map((p, i) => [ids.get(p.id) ?? '', i]));
    created.sort((a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0));
    const list = [...created, ...keep];
    const lead = list.find((x) => x.role === 'protagonist' && ours(x));
    await this.d.worlds.writeCharacters(c.worldId, pruneCharacterRefs(lead ? [lead, ...list.filter((x) => x !== lead)] : list));
  }

  private async canonWorld(
    c: CanonStepContext,
    f: FanficInfo,
    index: SourceIndex,
    cut: Cut,
    title: ChapterTitles,
    head: string,
    lock: boolean,
    lorePeople: number,
    prog: Progress,
  ): Promise<void> {
    const places = thingsBefore(index.places, cut).slice(0, 30);
    const terms = thingsBefore(index.terms, cut).slice(0, 40);
    const nLoc = locationRange(c.options)[1];
    const nLore = loreRange(c.options)[1];
    const ours = (x: { _meta: { canon?: { source: string } } }) => x._meta.canon?.source === f.source.id;
    const oldLocs = c.data.locations;
    const oldLore = c.data.lore;
    const keepLocs = oldLocs.filter((x) => !(ours(x) && x._meta.origin === 'canon'));
    const keepLore = oldLore.filter((x) => !(ours(x) && x._meta.origin === 'canon'));
    const replacedLoc = new Map(oldLocs.filter((x) => ours(x) && x._meta.origin === 'canon' && x._meta.canon?.id).map((x) => [x._meta.canon?.id as string, x]));
    const replacedLore = new Map(oldLore.filter((x) => ours(x) && x._meta.origin === 'canon' && x._meta.canon?.id).map((x) => [x._meta.canon?.id as string, x]));
    const keptIds = new Set([...keepLocs, ...keepLore].flatMap((x) => (ours(x) && x._meta.canon?.id ? [x._meta.canon.id] : [])));

    const locs: Location[] = [];
    const lore: LoreEntry[] = [];
    const findThing = (list: typeof places, name: string) => {
      const n = name.trim();
      return list.find((t) => t.name === n) ?? list.find((t) => n.includes(t.name) || t.name.includes(n));
    };
    if ((places.length && nLoc > 0) || (terms.length && nLore > 0)) {
      const t = prog.track();
      const { value } = await generateJson(this.d.gateway, c.handle, {
        system: FANFIC_SYSTEM,
        user: canonWorldPrompt({ head, places, terms: nLore > 0 ? terms : [], cut, title, locations: nLoc, lore: nLore, note: [c.options.stepNote, c.note].filter(Boolean).join('；') }),
        spec: canonWorldSpec,
        signal: c.signal,
        onProgress: t.tick,
      });
      t.end();
      const allocLoc = idAllocator('loc', [...oldLocs.map((x) => x.id), ...(await this.d.worlds.historyIds(c.worldId, 'location'))]);
      const outs = value.locations.slice(0, Math.max(nLoc, 1));
      const things = outs.map((o) => findThing(places, o.name));
      const locIds = outs.map((_, i) => {
        const t = things[i];
        return (t && replacedLoc.get(t.id)?.id) ?? allocLoc();
      });
      const named = [...keepLocs.map((x) => ({ id: x.id, name: x.name })), ...outs.map((o, i) => ({ id: locIds[i] as string, name: o.name }))];
      outs.forEach((o, i) => {
        const t = things[i];
        if (t && keptIds.has(t.id)) return;
        const loc = toLocation(o, locIds[i] as string, named, c.handle.model, t ? replacedLoc.get(t.id) : undefined);
        const fields = [...LOCATION_MODEL_FIELDS];
        loc._meta = t
          ? { ...loc._meta, locked: lock ? fields : [], origin: 'canon', canon: { source: f.source.id, id: t.id, refs: refsOf(chapterRefs(thingLines(t, cut), [t.name], cut)), fields } }
          : { locked: [], generatedBy: c.handle.model };
        locs.push(loc);
      });
      const allocLore = idAllocator('lore', [...oldLore.map((x) => x.id), ...(await this.d.worlds.historyIds(c.worldId, 'lore'))]);
      for (const o of value.lore.slice(0, Math.max(nLore, 0))) {
        const t = findThing(terms, o.title);
        if (t && keptIds.has(t.id)) continue;
        const base = t ? replacedLore.get(t.id) : undefined;
        const e = toLore({ ...o, keys: t ? [t.name, ...o.keys] : o.keys }, base?.id ?? allocLore(), c.handle.model, base);
        const fields = [...LORE_MODEL_FIELDS];
        e._meta = t
          ? { ...e._meta, locked: lock ? fields : [], origin: 'canon', canon: { source: f.source.id, id: t.id, refs: refsOf(chapterRefs(thingLines(t, cut), [t.name], cut)), fields } }
          : { locked: [], generatedBy: c.handle.model };
        lore.push(e);
      }
    }

    // 没带进来的原作人物：设定集里的"人物"条目（名字当关键词），引擎写，不调模型
    const brought = new Set([...f.people.map((x) => x.id), ...c.data.characters.flatMap((x) => (ours(x) && x._meta.canon?.id ? [x._meta.canon.id] : []))]);
    const allocLore = idAllocator('lore', [...oldLore.map((x) => x.id), ...lore.map((x) => x.id), ...(await this.d.worlds.historyIds(c.worldId, 'lore'))]);
    for (const at of rankPeople(index, cut, f.entry)
      .filter((x) => !brought.has(x.person.id) && !keptIds.has(x.person.id) && x.presence >= 2)
      .slice(0, lorePeople)) {
      const p = at.person;
      const facts = at.facts.length > 3 ? [...at.facts.slice(0, 2), ...at.facts.slice(-1)] : at.facts;
      const gone = [...at.changes].reverse().find((x) => /死|亡|去世|牺牲|离开|失踪/.test(x.text));
      const text = [...facts.map((x) => x.text), ...(gone ? [gone.text] : [])].join('；');
      if (!text) continue;
      const base = replacedLore.get(p.id);
      const fields = [...LORE_MODEL_FIELDS];
      lore.push({
        formatVersion: FORMAT_VERSION,
        id: base?.id ?? allocLore(),
        title: p.name,
        category: '人物',
        content: clip(`${p.name}：${text}`, 240),
        keys: [...new Set([p.name, ...p.aliases.filter((a) => a.length >= 2)])],
        secondaryKeys: [],
        logic: 'andAny',
        caseSensitive: false,
        wholeWord: false,
        enabled: true,
        activation: 'keyword',
        scope: 'global',
        priority: 40,
        knownBy: 'public',
        _meta: { locked: lock ? fields : [], generatedBy: 'engine', origin: 'canon', canon: { source: f.source.id, id: p.id, refs: refsOf(chapterRefs([...at.facts, ...at.changes], [p.name, ...p.aliases], cut)), fields } },
      });
    }
    await this.d.worlds.writeLocations(c.worldId, pruneLocationRefs([...locs, ...keepLocs]));
    await this.d.worlds.writeLore(c.worldId, [...lore, ...keepLore]);
  }

  private async canonStory(
    c: CanonStepContext,
    f: FanficInfo,
    index: SourceIndex,
    chapters: SourceChapter[],
    cut: Cut,
    title: ChapterTitles,
    head: string,
    prog: Progress,
  ): Promise<void> {
    // 你改过的、锁住的前情留着
    if ((f.parts.canon?.origin === 'adapted' || c.data.manifest.locked.includes('canon')) && (c.data.canon ?? '').trim()) return;
    const before = chaptersBefore(index, chapters, cut);
    if (!before.length) {
      await this.d.worlds.writeCanonText(c.worldId, 'canon', '');
      await this.setPart(c.worldId, 'canon', null);
      return;
    }
    const sums = summariesText(index, before);
    const last = before.at(-1);
    const t = prog.track();
    let chars = 0;
    const result = await this.d.gateway.run(
      c.handle,
      {
        messages: [
          { role: 'system', content: FANFIC_SYSTEM },
          {
            role: 'user',
            content: canonStoryPrompt({
              head,
              summaries: sums.text,
              events: index.events.slice(0, cut.events),
              title,
              partial: last && last.end > cut.at ? last.title : '',
              note: [c.options.stepNote, c.note].filter(Boolean).join('；'),
            }),
          },
        ],
      },
      {
        signal: c.signal,
        onText: (d) => {
          chars += d.length;
          t.tick(chars);
        },
      },
    );
    t.end();
    const text = stripThinking(result.text).trim();
    if (text.length < 100) throw new Error('模型写的原作前情太短，请重试');
    await this.d.worlds.writeCanonText(c.worldId, 'canon', text);
    await this.setPart(c.worldId, 'canon', { origin: 'canon', refs: refsOf(before.map((x) => ({ chapter: x.id, at: x.start })), MAX_REFS) });
  }

  private async setPart(worldId: string, part: 'canon' | 'worldview', v: FanficInfo['parts'][string] | null): Promise<void> {
    await this.d.worlds.updateManifest(worldId, (m) => {
      if (!m.fanfic) return m;
      const parts = { ...m.fanfic.parts };
      if (v) parts[part] = v;
      else delete parts[part];
      return { ...m, fanfic: { ...m.fanfic, parts } };
    });
  }

  /** 文风：原作库里学过的直接用（没学过、原作改过就学一次），写进风格并标上原作。你改过的留着。 */
  private async canonStyle(c: CanonStepContext, f: FanficInfo, lock: boolean, prog: Progress): Promise<void> {
    const old = c.data.style;
    if (old?._meta.origin === 'adapted' && old._meta.canon?.source === f.source.id) return;
    const t = prog.track();
    const learned = await this.d.style.learnStyle({ kind: 'source', sourceId: f.source.id }, (x) => t.tick(x.chars), c.signal);
    t.end();
    const locked = [...new Set([...(old?._meta.locked ?? []).filter((x) => !STYLE_FIELDS.includes(x)), ...(lock ? STYLE_FIELDS : [])])];
    const style: StyleGuide = {
      formatVersion: FORMAT_VERSION,
      prose: { pov: learned.pov, description: learned.description, samples: learned.samples, profile: learned.profile },
      art: old?.art ?? { prompt: '', negative: '' },
      music: old?.music ?? { description: '' },
      _meta: { locked, generatedBy: c.handle.model, origin: 'canon', canon: { source: f.source.id, refs: [], fields: [...STYLE_FIELDS] } },
    };
    await this.d.worlds.writeStyle(c.worldId, style);
  }

  // ───────────── 让 AI 想几个如果 ─────────────

  async whatIfs(
    p: { sourceId: string; point?: FanficPoint; n?: number },
    progress: (chars: number) => void,
    signal: AbortSignal,
  ): Promise<{ ideas: { text: string; why: string }[] }> {
    const { manifest, index, chapters, where } = await this.source(p.sourceId);
    const cut = cutOf(index, p.point, 'whatif', where);
    const i = cut.event ? index.events.indexOf(cut.event) : index.events.length - 1;
    const around = index.events.slice(Math.max(0, i - 8), i + 5);
    const title = chapterTitles(chapters);
    const n = Math.min(Math.max(p.n ?? 4, 2), 6);
    const h = await this.d.gateway.forRole('worldgen', 'fanfic.whatif');
    const label = cut.event
      ? `${title(cut.event.chapter) ? `「${title(cut.event.chapter)}」` : ''}${cut.side === 'before' ? '这件事之前' : '这件事之后'}：${cut.event.text}`
      : pointLabel(undefined, 'whatif');
    const { value } = await generateJson(this.d.gateway, h, {
      system: FANFIC_SYSTEM,
      user: whatIfPrompt({ book: { title: manifest.title, author: manifest.author, note: manifest.note }, label, around, at: cut.event, summary: cut.event ? (index.chapters[cut.event.chapter] ?? '') : '', title, n }),
      spec: whatIfSpec,
      signal,
      onProgress: progress,
      validate: (v) => (v.ideas.some((x) => x.text.trim()) ? null : '一个"如果"都没写'),
    });
    return { ideas: value.ideas.filter((x) => x.text.trim()).slice(0, n).map((x) => ({ text: x.text.trim(), why: x.why.trim() })) };
  }
}

