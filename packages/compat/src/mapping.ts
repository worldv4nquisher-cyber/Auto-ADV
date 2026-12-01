import { createHash } from 'node:crypto';
import { Character, type CharacterRole, LoreEntry } from '@auto-adv/schema';
import type { z } from 'zod';
import { CardData, type CardSpec, type ParsedCard } from './card.ts';
import { parseLoreEntry, type StLogic, type StLoreEntry } from './lorebook.ts';

/**
 * 角色卡、世界书和 Auto-ADV 的角色、设定集互转（23.7 的字段对应表）。
 * 导入时把原来的卡片（条目）和"导入时各组字段的哈希"记在 `_meta.st`；
 * 导出时没改过的那组用卡片原文（占位符也是原来的），改过的按现在的内容重写。
 */

/** `{{char}}`、`{{user}}` 换成什么。 */
export interface CardNames {
  char: string;
  user: string;
}

const CHAR_RE = /\{\{char\}\}|<BOT>/gi;
const USER_RE = /\{\{user\}\}|<USER>/gi;

export function fillNames(text: string, n: CardNames): string {
  return text.replace(CHAR_RE, n.char).replace(USER_RE, n.user);
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** 反过来：名字换回占位符（导出用）。名字太短（一个字）或者是"你"就不换，免得换掉别的词。 */
export function toPlaceholders(text: string, n: Partial<CardNames>): string {
  const map = new Map<string, string>();
  const add = (name: string | undefined, ph: string) => {
    const t = name?.trim() ?? '';
    if ([...t].length >= 2 && t !== '你' && !map.has(t)) map.set(t, ph);
  };
  add(n.char, '{{char}}');
  add(n.user, '{{user}}');
  if (!map.size) return text;
  const names = [...map.keys()].sort((a, b) => b.length - a.length);
  return text.replace(new RegExp(names.map(escapeRe).join('|'), 'g'), (m) => map.get(m) ?? m);
}

const clip = (s: string, n: number) => {
  const chars = [...s];
  return chars.length <= n ? s : `${chars.slice(0, n).join('')}…`;
};

/** 第一句话（简介用）。 */
function firstSentence(text: string, max = 60): string {
  const t = text.replace(/\s+/g, ' ').trim();
  const m = /^(.+?[。！？!?.](?=\s|$|[^.\d]))/.exec(t);
  return clip((m?.[1] ?? t).trim(), max);
}

/** `mes_example` 里角色说的话：按 `<START>` 分段，取 `{{char}}:`（或角色名:）开头的那些。 */
export function parseExamples(mes: string, n: CardNames, max = 12): string[] {
  const out: string[] = [];
  const isChar = (label: string) => /^(\{\{char\}\}|<BOT>)$/i.test(label) || label === n.char;
  for (const block of mes.split(/<START>/i)) {
    let cur: string[] | null = null;
    const flush = () => {
      const text = cur ? fillNames(cur.join('\n'), n).trim() : '';
      if (text && !out.includes(text)) out.push(clip(text, 300));
      cur = null;
    };
    for (const line of block.split(/\r?\n/)) {
      const m = /^\s*(\{\{char\}\}|<BOT>|\{\{user\}\}|<USER>|[^:：\s]{1,24})\s*[:：]\s?(.*)$/i.exec(line);
      if (m && (isChar(m[1] as string) || /^(\{\{user\}\}|<USER>)$/i.test(m[1] as string) || m[1] === n.user)) {
        flush();
        if (isChar(m[1] as string)) cur = [m[2] ?? ''];
      } else if (cur) {
        cur.push(line);
      }
    }
    flush();
  }
  return out.slice(0, max);
}

/**
 * 开场白拆成旁白和台词：引号里的是台词，其余是旁白；没有引号时 `*…*` 里的是旁白（动作），其余是台词；
 * 都没有就整段当旁白。
 */
export function parseGreeting(text: string, n: CardNames): { narration: string; lines: string[] } {
  const t = fillNames(text, n).trim();
  if (!t) return { narration: '', lines: [] };
  const tidy = (parts: string[]) =>
    parts
      .map((p) => p.replace(/\*+/g, '').replace(/[ \t]+/g, ' ').trim())
      .filter(Boolean)
      .join('\n')
      .replace(/\n{3,}/g, '\n\n');
  const quote = /“([^”]+)”|"([^"\n]+)"|「([^」]+)」|『([^』]+)』/g;
  if (quote.test(t)) {
    quote.lastIndex = 0;
    const narr: string[] = [];
    const lines: string[] = [];
    let last = 0;
    for (let m = quote.exec(t); m; m = quote.exec(t)) {
      narr.push(t.slice(last, m.index));
      const said = (m[1] ?? m[2] ?? m[3] ?? m[4] ?? '').trim();
      if (said) lines.push(said);
      last = quote.lastIndex;
    }
    narr.push(t.slice(last));
    return { narration: tidy(narr), lines };
  }
  if (/\*[^*\n]+\*/.test(t)) {
    const narr: string[] = [];
    const lines: string[] = [];
    let last = 0;
    const star = /\*+([^*\n]+)\*+/g;
    for (let m = star.exec(t); m; m = star.exec(t)) {
      const said = t.slice(last, m.index).trim();
      if (said) lines.push(said);
      narr.push(m[1] ?? '');
      last = star.lastIndex;
    }
    const tail = t.slice(last).trim();
    if (tail) lines.push(tail);
    return { narration: tidy(narr), lines: lines.map((l) => l.replace(/\s+/g, ' ').trim()).filter(Boolean) };
  }
  return { narration: tidy([t]), lines: [] };
}

/** 性格那一栏拆成特点：用逗号、顿号、分号隔开的短词；拆不出来（是一段话）返回空，由调用方放进经历。 */
export function splitTraits(text: string): string[] {
  const parts = text
    .split(/[,，、;；\n]/)
    .map((s) => s.trim().replace(/^[-*•]\s*/, ''))
    .filter(Boolean);
  if (!parts.length || parts.some((p) => [...p].length > 24)) return [];
  return [...new Set(parts)].slice(0, 12);
}

// ───────────── 哈希：导出时判断改没改过 ─────────────

/** 角色的几组字段，各自对应卡片里的一个字段。 */
export const CARD_GROUPS = {
  name: ['name'],
  description: [
    'aliases',
    'gender',
    'age',
    'summary',
    'appearance.text',
    'background',
    'goals',
    'secrets',
    'relationships',
    'personality.values',
    'personality.fears',
    'speech.style',
  ],
  personality: ['personality.traits'],
  mes_example: ['speech.examples'],
} as const;
export type CardGroup = keyof typeof CARD_GROUPS;

const hashOf = (v: unknown) => createHash('sha1').update(JSON.stringify(v ?? null)).digest('hex').slice(0, 16);
const getAt = (v: unknown, p: string): unknown =>
  p.split('.').reduce<unknown>((x, k) => (x && typeof x === 'object' ? (x as Record<string, unknown>)[k] : undefined), v);

export function cardGroupHashes(c: Character): Record<CardGroup, string> {
  const out = {} as Record<CardGroup, string>;
  for (const [g, paths] of Object.entries(CARD_GROUPS) as [CardGroup, readonly string[]][]) out[g] = hashOf(paths.map((p) => getAt(c, p)));
  return out;
}

/** 角色上记的卡片（`_meta.st`）。 */
export interface CardMeta {
  kind: 'card';
  spec: CardSpec;
  /** 原来卡片的 data（不含内嵌世界书和 assets）。 */
  card: Record<string, unknown>;
  /** 导入时各组字段的哈希。 */
  hashes: Record<CardGroup, string>;
}

/** 角色写好以后（整理过的也算）记下卡片和现在各组字段的哈希。 */
export function stampCard(c: Character, card: ParsedCard): Character {
  const { character_book: _b, assets: _a, ...data } = card.data;
  const meta: CardMeta = { kind: 'card', spec: card.spec, card: data, hashes: cardGroupHashes(c) };
  return { ...c, _meta: { ...c._meta, st: meta as unknown as Record<string, unknown> } };
}

export function cardMetaOf(c: Character): CardMeta | null {
  const st = c._meta.st;
  return st && st.kind === 'card' && st.card && typeof st.card === 'object' && st.hashes && typeof st.hashes === 'object' ? (st as unknown as CardMeta) : null;
}

// ───────────── 卡片 → 角色 ─────────────

export interface CardToCharacterOptions {
  id: string;
  names: CardNames;
  now: string;
  role?: z.infer<typeof CharacterRole>;
}

/** 不用 AI 的对应：描述原文放进经历，性格拆成特点（拆不开也放进经历），台词例句从 mes_example 里取。 */
export function cardToCharacter(card: ParsedCard, o: CardToCharacterOptions): Character {
  const d = card.data;
  const f = (s: string) => fillNames(s, o.names).trim();
  const name = d.name.trim();
  const description = f(d.description);
  const personality = f(d.personality);
  const traits = splitTraits(personality);
  const nickname = d.nickname?.trim();
  const background = [description, !traits.length && personality ? `性格：${personality}` : ''].filter(Boolean).join('\n\n');
  return Character.parse({
    id: o.id,
    name,
    aliases: nickname && nickname !== name ? [nickname] : [],
    role: o.role ?? 'npc',
    summary: firstSentence(description || personality),
    personality: { traits, values: [], fears: [] },
    speech: { style: '', examples: parseExamples(d.mes_example, o.names) },
    background,
    _meta: { locked: [], generatedBy: 'import:st', updatedAt: o.now },
  });
}

// ───────────── 角色 → 卡片 ─────────────

export interface CardExportContext {
  /** 主角的名字（换成 `{{user}}`）；没有主角为 null。 */
  protagonist: { id: string; name: string } | null;
  /** 世界里的其他角色（写关系时取名字）。 */
  others: readonly Character[];
  /** 卡片原来没有 scenario 时用的（世界简介、这个角色眼下的处境）。 */
  scenario: string;
  /** 卡片原来没有开场白时用的。 */
  greeting: string;
  tags: string[];
  creator: string;
  creatorNotes: string;
  /** 内嵌的世界书（character_book），不带为 null。 */
  book: Record<string, unknown> | null;
}

/** 从结构化字段写卡片的 description。 */
export function renderDescription(c: Character, ctx: Pick<CardExportContext, 'protagonist' | 'others'>): string {
  const p = c.personality;
  const nameOf = (id: string) =>
    id === ctx.protagonist?.id ? (ctx.protagonist?.name ?? '主角') : (ctx.others.find((x) => x.id === id)?.name ?? '');
  const rel = c.relationships
    .map((r) => {
      const who = nameOf(r.to);
      return who ? `${who}：${r.type}` : '';
    })
    .filter(Boolean);
  const head = [c.name, c.gender, c.age].filter((x) => x.trim()).join('，');
  const lines = [
    `${head}${c.aliases.length ? `（又名${c.aliases.join('、')}）` : ''}。${c.summary}`.replace(/。。/g, '。'),
    c.appearance.text && `外貌：${c.appearance.text}`,
    p.traits.length ? `性格：${p.traits.join('、')}` : '',
    p.values.length ? `看重：${p.values.join('、')}` : '',
    p.fears.length ? `害怕：${p.fears.join('、')}` : '',
    c.speech.style && `说话方式：${c.speech.style}`,
    c.background && `经历：${c.background}`,
    c.goals.length ? `目标：${c.goals.map((g) => g.text).join('；')}` : '',
    c.secrets.length ? `秘密：${c.secrets.map((s) => s.text).join('；')}` : '',
    rel.length ? `关系：${rel.join('；')}` : '',
  ];
  return lines.filter(Boolean).join('\n');
}

/** 角色写成卡片的 data。从卡片导入、没改过的那组字段用卡片原文。 */
export function characterToCard(c: Character, ctx: CardExportContext): CardData {
  const meta = cardMetaOf(c);
  const orig = meta ? CardData.safeParse(meta.card) : null;
  const o = orig?.success ? orig.data : null;
  const now = cardGroupHashes(c);
  const same = (g: CardGroup) => !!o && meta?.hashes[g] === now[g];
  const ph = (s: string) => toPlaceholders(s, { char: c.name, user: ctx.protagonist?.name ?? '' });
  const extensions: Record<string, unknown> = { ...(o?.extensions ?? {}) };
  const ours = typeof extensions.auto_adv === 'object' && extensions.auto_adv ? (extensions.auto_adv as Record<string, unknown>) : {};
  if (c.notes.trim()) extensions.auto_adv = { ...ours, notes: c.notes };
  else if (extensions.auto_adv) {
    const { notes: _n, ...rest } = ours;
    if (Object.keys(rest).length) extensions.auto_adv = rest;
    else delete extensions.auto_adv;
  }
  const data: Record<string, unknown> = {
    ...(o ?? {}),
    name: c.name,
    description: same('description') && o ? o.description : ph(renderDescription(c, ctx)),
    personality: same('personality') && o ? o.personality : ph(c.personality.traits.join('、')),
    scenario: o?.scenario.trim() ? o.scenario : ph(ctx.scenario),
    first_mes: o?.first_mes.trim() ? o.first_mes : ph(ctx.greeting),
    mes_example:
      same('mes_example') && o
        ? o.mes_example
        : c.speech.examples.map((e) => `<START>\n{{char}}: ${ph(e)}`).join('\n'),
    creator_notes: o ? o.creator_notes : ctx.creatorNotes,
    tags: o?.tags.length ? o.tags : ctx.tags,
    creator: o?.creator.trim() ? o.creator : ctx.creator,
    extensions,
  };
  if (ctx.book) data.character_book = ctx.book;
  else delete data.character_book;
  delete data.assets;
  return CardData.parse(data);
}

// ───────────── 世界书 ↔ 设定集 ─────────────

const LOGIC_TO: Record<StLogic, LoreEntry['logic']> = { 0: 'andAny', 1: 'notAll', 2: 'notAny', 3: 'andAll' };
const LOGIC_FROM: Record<LoreEntry['logic'], StLogic> = { andAny: 0, notAll: 1, notAny: 2, andAll: 3 };

export function loreHash(e: LoreEntry): string {
  return hashOf([e.title, e.content, e.keys, e.secondaryKeys, e.logic, e.caseSensitive, e.wholeWord, e.enabled, e.activation, e.priority]);
}

/** 设定条目上记的世界书条目（`_meta.st`）。 */
export interface LoreMeta {
  kind: 'lore';
  format: 'book' | 'worldinfo';
  entry: Record<string, unknown>;
  hash: string;
  /** 从哪个角色的卡片来的（导出这个角色的卡片时算"这个角色的"）。 */
  owner?: string;
}

export function loreMetaOf(e: LoreEntry): LoreMeta | null {
  const st = e._meta.st;
  return st && st.kind === 'lore' && st.entry && typeof st.entry === 'object' ? (st as unknown as LoreMeta) : null;
}

const isRegexKey = (k: string) => /^\/.+\/[a-z]*$/.test(k);

export interface StToLoreOptions {
  id: string;
  names: CardNames;
  now: string;
  /** 第几条（没有名字和关键词时起名用）。 */
  index: number;
  scope?: string;
  owner?: string;
}

/** 世界书条目 → 设定条目。次关键词只在 selective 打开时生效（和 SillyTavern 一样）。 */
export function stToLore(e: StLoreEntry, o: StToLoreOptions): LoreEntry {
  const f = (s: string) => fillNames(s, o.names);
  const asKey = (k: string) => {
    const t = f(k).trim();
    if (!e.useRegex || isRegexKey(t)) return t;
    return `/${t}/${e.caseSensitive ? '' : 'i'}`;
  };
  const keys = e.keys.map(asKey).filter(Boolean);
  const secondaryKeys = e.selective ? e.secondaryKeys.map(asKey).filter(Boolean) : [];
  const entry = LoreEntry.parse({
    id: o.id,
    title: clip(e.comment.trim() || keys.find((k) => !isRegexKey(k)) || `条目 ${o.index + 1}`, 60),
    content: f(e.content).trim(),
    keys,
    secondaryKeys,
    logic: LOGIC_TO[e.logic],
    caseSensitive: e.caseSensitive ?? false,
    wholeWord: e.wholeWords ?? false,
    enabled: e.enabled,
    activation: e.constant ? 'always' : 'keyword',
    priority: Math.round(e.order),
    scope: o.scope ?? 'global',
    _meta: { locked: [], generatedBy: 'import:st', updatedAt: o.now },
  });
  const meta: LoreMeta = { kind: 'lore', format: e.format, entry: e.raw, hash: loreHash(entry), ...(o.owner ? { owner: o.owner } : {}) };
  return { ...entry, _meta: { ...entry._meta, st: meta as unknown as Record<string, unknown> } };
}

/** 设定条目 → 世界书条目。从世界书导入、没改过的用原来的条目。 */
export function loreToSt(e: LoreEntry, names: Partial<CardNames> = {}): StLoreEntry {
  const meta = loreMetaOf(e);
  if (meta && meta.hash === loreHash(e)) return parseLoreEntry(meta.entry, meta.format);
  const ph = (s: string) => toPlaceholders(s, names);
  return {
    keys: e.keys.map(ph),
    secondaryKeys: e.secondaryKeys.map(ph),
    content: ph(e.content),
    comment: e.title,
    constant: e.activation === 'always',
    selective: e.secondaryKeys.length > 0,
    logic: LOGIC_FROM[e.logic],
    enabled: e.enabled,
    order: e.priority,
    caseSensitive: e.caseSensitive,
    wholeWords: e.wholeWord,
    useRegex: false,
    raw: meta?.entry ?? {},
    format: meta?.format ?? 'book',
  };
}
