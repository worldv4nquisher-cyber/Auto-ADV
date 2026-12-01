/**
 * 文风学习（23.6）：从原作库里的一部原作、贴的一段文字或者一个文件学文风，从台词学说话方式。
 *
 * - 原作库：学到的文风存在 style.json，各人的说话方式存在 speech.json（用「读原作」职责）；
 * - 编辑器的「从文字学习」：学完交给表单，看过再存（用「创世」职责，用量算在创世和编辑里）。
 */
import { createHash } from 'node:crypto';
import type { Usage } from '@auto-adv/providers';
import {
  type AppSettings,
  type IndexLine,
  type ProseProfile,
  type SourceChapter,
  type SourceSpeech,
  type SourceStyle,
  STYLE_PROMPT_VERSION,
  type SpeechEntry,
} from '@auto-adv/schema';
import type { LearnedSpeech, LearnedStyle, LearnProgress, LearnStyleFrom, SourceStyleView, StyleSpanView } from '../api.ts';
import type { Meter, ModelGateway, ModelHandle } from '../llm/gateway.ts';
import { generateJson } from '../llm/structured.ts';
import type { SettingsStore } from '../settings-store.ts';
import { bookOf } from '../sources/extract.ts';
import { loadSourceFile } from '../sources/load.ts';
import type { SourceReader } from '../sources/reader.ts';
import type { SourceStore } from '../sources/store.ts';
import { checkSpeech, checkStyle, type SpeechPerson, speechPrompt, speechSpec, STYLE_SYSTEM, type StyleSource, stylePrompt, styleSpec, validateStyle } from './learn.ts';
import { type Candidate, pickCandidates, proseProfile, quoteCandidates, type TextRange } from './profile.ts';

export interface StyleDeps {
  store: SourceStore;
  reader: SourceReader;
  gateway: ModelGateway;
  settings: SettingsStore;
}

/** 学说话方式时一次问几个人、最多学多少人、每人最多给几句候选。 */
const SPEECH_BATCH = 8;
const SPEECH_PEOPLE = 40;
const SPEECH_QUOTES = 24;
/** 一个人至少有几句台词才学说话方式。 */
const SPEECH_MIN = 2;

const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const now = () => new Date().toISOString();

export class StyleService {
  private readonly d: StyleDeps;
  private readonly profiles = new Map<string, { key: string; profile: ProseProfile }>();
  private readonly running = new Set<string>();

  constructor(d: StyleDeps) {
    this.d = d;
  }

  /** 正文的章节范围（跳过的、设定资料不算）。 */
  private ranges(chapters: SourceChapter[]): TextRange[] {
    return chapters.filter((c) => c.role === 'story' && !c.skip).map((c) => ({ start: c.start, end: c.end, title: c.title }));
  }

  private async material(id: string): Promise<{ text: string; ranges: TextRange[]; chapters: SourceChapter[]; key: string }> {
    const { chapters } = await this.d.store.chapters(id);
    const ranges = this.ranges(chapters);
    const text = ranges.length ? await this.d.store.text(id) : '';
    const key = sha(`${text.length}\u0000${JSON.stringify(ranges.map((r) => [r.start, r.end]))}`);
    return { text, ranges, chapters, key };
  }

  private profileOf(id: string, m: { text: string; ranges: TextRange[]; key: string }): ProseProfile | null {
    if (!m.ranges.length) return null;
    const hit = this.profiles.get(id);
    if (hit?.key === m.key) return hit.profile;
    const profile = proseProfile(m.ranges.map((r) => m.text.slice(r.start, r.end)).join('\n'));
    this.profiles.set(id, { key: m.key, profile });
    return profile;
  }

  /** 原作改了（章节、加文件）或者删了：画像的缓存不要了。 */
  forget(id: string): void {
    this.profiles.delete(id);
  }

  private async readerLabel(s?: AppSettings): Promise<string | null> {
    const settings = s ?? (await this.d.settings.get());
    const route = settings.roles.reader ?? settings.roles.default;
    const endpoint = route && settings.endpoints.find((e) => e.id === route.endpointId);
    return route && endpoint ? `${endpoint.name} / ${route.model}` : null;
  }

  private styleBasis(cands: Candidate[]): string {
    return sha(`${STYLE_PROMPT_VERSION}\u0000${cands.map((c) => `${c.at}:${c.text}`).join('\u0001')}`);
  }

  private speechBasis(quotes: string[], picks: number): string {
    return sha(`${STYLE_PROMPT_VERSION}\u0000${picks}\u0000${quotes.join('\u0001')}`);
  }

  /** 学说话方式的候选台词：太多时均匀取。 */
  private speechQuotes(lines: IndexLine[]): IndexLine[] {
    if (lines.length <= SPEECH_QUOTES) return lines;
    return Array.from({ length: SPEECH_QUOTES }, (_, i) => lines[Math.floor((i * lines.length) / SPEECH_QUOTES)] as IndexLine);
  }

  // ───────────── 原作库 ─────────────

  async view(id: string): Promise<SourceStyleView> {
    const s = await this.d.settings.get();
    const m = await this.material(id);
    const profile = this.profileOf(id, m);
    const chapterAt = locate(m.chapters);
    const span = (x: { text: string; at: number }): StyleSpanView => ({ text: x.text, at: x.at, chapter: chapterAt(x.at) });
    const saved = await this.d.store.style(id);
    let style: SourceStyleView['style'] = null;
    if (saved) {
      const cands = profile ? pickCandidates(m.text, m.ranges, s.sources.styleCandidates) : [];
      style = {
        description: saved.description,
        pov: saved.pov,
        samples: saved.samples.map(span),
        model: saved.model,
        createdAt: saved.createdAt,
        stale: saved.basis !== this.styleBasis(cands),
      };
    }
    const people = await this.speakers(id);
    const speech = await this.d.store.speech(id);
    return {
      profile,
      style,
      people: people.map((p) => {
        const e = speech.people[p.name];
        const quotes = this.speechQuotes(p.quotes);
        return {
          id: p.id,
          name: p.name,
          quotes: p.quotes.length,
          style: e?.style ?? '',
          examples: (e?.examples ?? []).map(span),
          learned: !!e,
          stale: !!e && e.basis !== this.speechBasis(quotes.map((q) => q.text), s.sources.speechPicks),
        };
      }),
      model: await this.readerLabel(s),
      read: people.length > 0 || !!(await this.d.store.index(id))?.people.length,
      candidates: s.sources.styleCandidates,
      learning: this.running.has(id),
    };
  }

  /** 台词够多、能学说话方式的人（按出现的次数排，最多 40 个）。没读过就没有。 */
  private async speakers(id: string) {
    const m = await this.d.store.manifest(id);
    if (m.kind === 'name') return [];
    const has = (await this.d.store.notes(id)).size > 0;
    if (!has) return [];
    const idx = await this.d.reader.index(id);
    return idx.people.filter((p) => p.quotes.length >= SPEECH_MIN).slice(0, SPEECH_PEOPLE);
  }

  /** 学原作的文风，或者各人的说话方式（names 不给就是还没学过、或者台词变了的人）。 */
  async learnSource(
    p: { sourceId: string; what: 'style' | 'speech'; names?: string[] },
    emit: (x: LearnProgress) => void,
    signal: AbortSignal,
  ): Promise<SourceStyleView> {
    const id = p.sourceId;
    if (this.running.has(id)) throw new Error('这部原作正在学文风');
    if (this.d.reader.reading(id)) throw new Error('正在读这部原作，先暂停再学文风');
    this.running.add(id);
    try {
      if (p.what === 'style') await this.learnSourceStyle(id, emit, signal);
      else await this.learnSourceSpeech(id, p.names, emit, signal);
    } finally {
      this.running.delete(id);
    }
    return this.view(id);
  }

  private async learnSourceStyle(id: string, emit: (x: LearnProgress) => void, signal: AbortSignal): Promise<void> {
    const s = await this.d.settings.get();
    const manifest = await this.d.store.manifest(id);
    const m = await this.material(id);
    const profile = this.profileOf(id, m);
    if (!profile) throw new Error('这部原作没有正文，学不了文风');
    const cands = pickCandidates(m.text, m.ranges, s.sources.styleCandidates);
    if (!cands.length) throw new Error('正文太短，挑不出段落');
    const usage = meterInto();
    const h = await this.d.gateway.forRole('reader', 'source.style', usage.meter);
    const r = await this.styleCall(h, { book: bookOf(manifest) }, profile, cands, emit, signal);
    const saved: SourceStyle = {
      basis: this.styleBasis(cands),
      model: `${h.endpoint.name} / ${h.model}`,
      createdAt: now(),
      profile,
      description: r.description,
      pov: r.pov,
      samples: r.picks.map((c) => ({ text: c.text, at: c.at })),
      usage: usage.value(),
    };
    await this.d.store.writeStyle(id, saved);
  }

  private async learnSourceSpeech(id: string, names: string[] | undefined, emit: (x: LearnProgress) => void, signal: AbortSignal): Promise<void> {
    const s = await this.d.settings.get();
    const manifest = await this.d.store.manifest(id);
    const people = await this.speakers(id);
    if (!people.length) throw new Error('还没有台词够多的人物：先在「读取」里读一遍原作');
    const speech = await this.d.store.speech(id);
    const picks = s.sources.speechPicks;
    const want = names?.length ? new Set(names) : null;
    const todo = people
      .map((p) => ({ p, quotes: this.speechQuotes(p.quotes) }))
      .filter(({ p, quotes }) => {
        if (want) return want.has(p.name);
        const e = speech.people[p.name];
        return !e || e.basis !== this.speechBasis(quotes.map((q) => q.text), picks);
      });
    if (!todo.length) return;
    const batches: (typeof todo)[] = [];
    for (let i = 0; i < todo.length; i += SPEECH_BATCH) batches.push(todo.slice(i, i + SPEECH_BATCH));
    const book = bookOf(manifest);
    let done = 0;
    emit({ chars: 0, done, total: batches.length });
    for (const batch of batches) {
      if (signal.aborted) break;
      const h = await this.d.gateway.forRole('reader', 'source.speech');
      const list: SpeechPerson[] = batch.map(({ p, quotes }) => ({ name: p.name, aliases: p.aliases, line: (p.facts[0]?.text ?? '').slice(0, 60), quotes: quotes.map((q) => q.text) }));
      const r = await generateJson(this.d.gateway, h, {
        system: STYLE_SYSTEM,
        user: speechPrompt({ book }, list, picks),
        spec: speechSpec,
        signal,
        temperature: 0.3,
        onProgress: (chars) => emit({ chars, done, total: batches.length }),
      });
      const results = checkSpeech(r.value, list, picks);
      // 读一次最新的再写（别的批次、别的窗口可能也在写）
      const cur: SourceSpeech = await this.d.store.speech(id);
      for (const [i, { p, quotes }] of batch.entries()) {
        const res = results[i];
        if (!res) continue;
        const entry: SpeechEntry = {
          basis: this.speechBasis(quotes.map((q) => q.text), picks),
          model: `${h.endpoint.name} / ${h.model}`,
          createdAt: now(),
          style: res.style,
          examples: res.picks.map((k) => quotes[k]).filter((q): q is IndexLine => !!q).map((q) => ({ text: q.text, at: q.at })),
        };
        cur.people[p.name] = entry;
      }
      await this.d.store.writeSpeech(id, cur);
      done++;
      emit({ chars: 0, done, total: batches.length });
    }
  }

  private async styleCall(
    h: ModelHandle,
    src: StyleSource,
    profile: ProseProfile,
    cands: Candidate[],
    emit: (x: LearnProgress) => void,
    signal: AbortSignal,
  ) {
    const r = await generateJson(this.d.gateway, h, {
      system: STYLE_SYSTEM,
      user: stylePrompt(src, profile, cands),
      spec: styleSpec,
      signal,
      temperature: 0.4,
      validate: validateStyle,
      onProgress: (chars) => emit({ chars }),
    });
    return checkStyle(r.value, cands, profile.pov);
  }

  // ───────────── 编辑器的「从文字学习」 ─────────────

  /** 学一段文字、一个文件或者原作库里一部原作的文风；结果交给表单，不直接存。 */
  async learnStyle(from: LearnStyleFrom, emit: (x: LearnProgress) => void, signal: AbortSignal): Promise<LearnedStyle> {
    const s = await this.d.settings.get();
    if (from.kind === 'source') {
      const id = from.sourceId;
      const view = await this.view(id);
      if (!view.style || view.style.stale || from.relearn) {
        await this.learnSource({ sourceId: id, what: 'style' }, emit, signal);
      }
      const st = await this.d.store.style(id);
      if (!st) throw new Error('没学成');
      const manifest = await this.d.store.manifest(id);
      return { profile: st.profile, description: st.description, pov: st.pov, samples: st.samples.map((x) => x.text), from: `《${manifest.title}》` };
    }
    let text: string;
    let label: string;
    if (from.kind === 'file') {
      const f = await loadSourceFile(from.path, { maxBytes: s.sources.maxFileMB * 1024 * 1024 });
      text = f.doc.lines.join('\n');
      label = f.name;
    } else {
      text = from.text.replace(/\r\n?/g, '\n');
      label = from.label?.trim() || '贴的一段文字';
    }
    text = text.trim();
    if (text.replace(/\s+/g, '').length < 80) throw new Error('文字太短了：至少贴几段（几百字以上）才学得出文风');
    const profile = proseProfile(text);
    const cands = pickCandidates(text, [{ start: 0, end: text.length }], s.sources.styleCandidates);
    const h = await this.d.gateway.forRole('worldgen', 'rewrite.style');
    const r = await this.styleCall(h, { label }, profile, cands, emit, signal);
    return { profile, description: r.description, pov: r.pov, samples: r.picks.map((c) => c.text), from: label };
  }

  /** 从一段文字（台词）学一个角色的说话方式。 */
  async learnSpeech(p: { name: string; text: string; note?: string }, emit: (x: LearnProgress) => void, signal: AbortSignal): Promise<LearnedSpeech> {
    const s = await this.d.settings.get();
    const quotes = quoteCandidates(p.text.replace(/\r\n?/g, '\n'), 40);
    if (!quotes.length) throw new Error('没找到台词：贴几句这个角色说的话（一行一句，或者带引号的一段）');
    const name = p.name.trim() || '这个角色';
    const picks = s.sources.speechPicks;
    const person: SpeechPerson = { name, line: p.note?.slice(0, 80) ?? '', quotes };
    const h = await this.d.gateway.forRole('worldgen', 'rewrite.speech');
    const r = await generateJson(this.d.gateway, h, {
      system: STYLE_SYSTEM,
      user: speechPrompt({}, [person], picks),
      spec: speechSpec,
      signal,
      temperature: 0.3,
      onProgress: (chars) => emit({ chars }),
    });
    const [res] = checkSpeech(r.value, [person], picks);
    return { style: res?.style ?? '', examples: (res?.picks ?? []).map((i) => quotes[i] as string).filter(Boolean) };
  }
}

/** 位置 → 章节 id。 */
function locate(chapters: SourceChapter[]): (at: number) => string {
  const list = [...chapters].sort((a, b) => a.start - b.start);
  return (at) => {
    let lo = 0;
    let hi = list.length - 1;
    let hit = '';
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

/** 记下这一次的用量和钱。 */
function meterInto(): { meter: Meter; value: () => SourceStyle['usage'] } {
  let input = 0;
  let output = 0;
  let cost: number | null = null;
  let currency: 'CNY' | 'USD' = 'CNY';
  return {
    meter: (u: Usage, c: number | null, cur: string) => {
      input += u.inputTokens;
      output += u.outputTokens;
      if (c !== null) cost = (cost ?? 0) + c;
      currency = cur === 'USD' ? 'USD' : 'CNY';
    },
    value: () => ({ input, output, cost, currency }),
  };
}

