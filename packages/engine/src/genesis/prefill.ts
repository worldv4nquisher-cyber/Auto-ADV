import { Character, FORMAT_VERSION, type GenesisOptions, Location, StyleGuide, WorldBrief } from '@auto-adv/schema';
import type { WorldStore } from '../world/store.ts';
import { idAllocator } from './convert.ts';

/**
 * "更多世界选项"里填了的内容（20.2）：在第一步之前写进世界，只锁填了的字段。
 * 之后的步骤按锁定规则处理（20.4）：锁住的照抄，没锁的模型补，不需要另一条代码路径。
 */

const filled = (v: string | undefined): v is string => !!v?.trim();

/** 主题、例句这类"一串"的写法：顿号、逗号、换行都算分隔。 */
export function splitList(v: string | undefined, by: RegExp = /[、，,；;\n]/): string[] {
  return (v ?? '')
    .split(by)
    .map((x) => x.trim())
    .filter(Boolean);
}

/** 简报：填了的字段锁住。分级、篇幅、默认模式模型不写，直接用。没填任何一项就不写。 */
export function prefillBrief(o: GenesisOptions): WorldBrief | null {
  const b = o.brief;
  const locked: string[] = [];
  if (filled(b.genre)) locked.push('genre');
  if (filled(b.tone)) locked.push('tone');
  if (filled(b.era)) locked.push('era');
  if (filled(b.themes)) locked.push('themes');
  if (!locked.length && !b.rating && !b.length && !b.defaultMode) return null;
  return WorldBrief.parse({
    formatVersion: FORMAT_VERSION,
    genre: b.genre?.trim() ?? '',
    tone: b.tone?.trim() ?? '',
    era: b.era?.trim() ?? '',
    themes: splitList(b.themes),
    ...(b.rating ? { rating: b.rating } : {}),
    length: b.length ?? 'endless',
    ...(b.defaultMode ? { defaultMode: b.defaultMode } : {}),
    _meta: { locked },
  });
}

/** 风格：文风、画风、音乐填了的锁住；人称、例句模型不写，直接用。 */
export function prefillStyle(o: GenesisOptions): StyleGuide | null {
  const b = o.brief;
  const locked: string[] = [];
  if (filled(b.prose)) locked.push('prose.description');
  if (filled(b.art)) locked.push('art.prompt');
  if (filled(b.artNegative)) locked.push('art.negative');
  if (filled(b.music)) locked.push('music.description');
  const samples = splitList(b.samples, /\n/);
  if (!locked.length && !b.pov && !samples.length) return null;
  return StyleGuide.parse({
    formatVersion: FORMAT_VERSION,
    prose: { pov: b.pov ?? 'second', description: b.prose?.trim() ?? '', samples },
    art: { prompt: b.art?.trim() ?? '', negative: b.artNegative?.trim() ?? '' },
    music: { description: b.music?.trim() ?? '' },
    _meta: { locked },
  });
}

/** 指定的角色（主角放第一个）：名字和填了的字段锁住。 */
export function prefillCharacters(o: GenesisOptions, now: string, taken: readonly string[] = []): Character[] {
  const allocate = idAllocator('char', taken);
  const out: Character[] = [];
  const c = o.cast;
  if (c.protagonist !== 'none' && (filled(c.protagonistName) || filled(c.protagonistGender) || filled(c.protagonistDescription))) {
    const locked = ['role'];
    if (filled(c.protagonistName)) locked.push('name');
    if (filled(c.protagonistGender)) locked.push('gender');
    if (filled(c.protagonistDescription)) locked.push('summary');
    out.push(
      Character.parse({
        id: allocate(),
        // 名字没定的先占个位置，角色这一步会写
        name: c.protagonistName?.trim() || '主角',
        role: 'protagonist',
        gender: c.protagonistGender?.trim() ?? '',
        summary: c.protagonistDescription?.trim() ?? '',
        _meta: { locked, generatedBy: 'user', updatedAt: now },
      }),
    );
  }
  for (const d of c.characters) {
    if (!filled(d.name) && !filled(d.summary)) continue;
    const locked: string[] = [];
    if (filled(d.name)) locked.push('name');
    // 指定的角色不会是主角（主角在上面单独填）
    if (d.role && d.role !== 'protagonist') locked.push('role');
    if (filled(d.gender)) locked.push('gender');
    if (filled(d.age)) locked.push('age');
    if (filled(d.summary)) locked.push('summary');
    if (filled(d.appearance)) locked.push('appearance.text');
    if (filled(d.speech)) locked.push('speech.style');
    if (filled(d.background)) locked.push('background');
    if (filled(d.goals)) locked.push('goals');
    out.push(
      Character.parse({
        id: allocate(),
        name: d.name.trim() || `角色 ${out.length + 1}`,
        role: d.role && d.role !== 'protagonist' ? d.role : 'npc',
        gender: d.gender?.trim() ?? '',
        age: d.age?.trim() ?? '',
        summary: d.summary?.trim() ?? '',
        appearance: { text: d.appearance?.trim() ?? '', imagePrompt: '' },
        speech: { style: d.speech?.trim() ?? '', examples: [] },
        background: d.background?.trim() ?? '',
        goals: splitList(d.goals, /[；;\n]/).map((text) => ({ text, priority: 1, public: true })),
        _meta: { locked, generatedBy: 'user', updatedAt: now },
      }),
    );
  }
  return out;
}

/** 指定的地点：名字和描述填了的锁住。 */
export function prefillLocations(o: GenesisOptions, now: string, taken: readonly string[] = []): Location[] {
  const allocate = idAllocator('loc', taken);
  return o.locations.locations
    .filter((d) => filled(d.name) || filled(d.description))
    .map((d, i) => {
      const locked: string[] = [];
      if (filled(d.name)) locked.push('name');
      if (filled(d.description)) locked.push('description');
      return Location.parse({
        id: allocate(),
        name: d.name.trim() || `地点 ${i + 1}`,
        description: d.description?.trim() ?? '',
        _meta: { locked, generatedBy: 'user', updatedAt: now },
      });
    });
}

/** 新建世界时把选项里定了的内容写进去。 */
export async function prefillWorld(store: WorldStore, worldId: string, o: GenesisOptions, now: string): Promise<void> {
  const brief = prefillBrief(o);
  if (brief) await store.writeBrief(worldId, brief);
  const style = prefillStyle(o);
  if (style) await store.writeStyle(worldId, style);
  const chars = prefillCharacters(o, now);
  if (chars.length) await store.writeCharacters(worldId, chars);
  const locs = prefillLocations(o, now);
  if (locs.length) await store.writeLocations(worldId, locs);
}
