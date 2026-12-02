/**
 * SillyTavern 世界书（23.7）：卡片里内嵌的 `character_book`（V2 / V3 规范，entries 是数组），
 * 和 SillyTavern 单独导出的世界书 JSON（entries 是以 uid 为键的对象）。
 * 读的时候整理成同一种条目；每个条目留着原样的对象，导出时没改过的字段还原。
 */

/** 次关键词的逻辑，和 SillyTavern 的 selectiveLogic 一一对应：0 且任一、1 非全部、2 非任一、3 且全部。 */
export type StLogic = 0 | 1 | 2 | 3;

export interface StLoreEntry {
  keys: string[];
  secondaryKeys: string[];
  content: string;
  /** 条目名（世界书里的 comment / name）。 */
  comment: string;
  constant: boolean;
  /** 次关键词生不生效（SillyTavern 的 selective）。 */
  selective: boolean;
  logic: StLogic;
  enabled: boolean;
  /** 插入顺序（越大越靠后、越重要）。 */
  order: number;
  /** null 是跟着全局设置。 */
  caseSensitive: boolean | null;
  wholeWords: boolean | null;
  /** 关键词按正则匹配（V3 的 use_regex；SillyTavern 的 `/…/` 写法另外认）。 */
  useRegex: boolean;
  /** 原来的条目对象。 */
  raw: Record<string, unknown>;
  /** 原来是哪种格式：book（character_book）或 worldinfo（单独的世界书）。 */
  format: 'book' | 'worldinfo';
}

export interface StLorebook {
  name: string;
  description: string;
  entries: StLoreEntry[];
  /** 世界书本身除了 entries 以外的字段。 */
  raw: Record<string, unknown>;
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const strs = (v: unknown): string[] =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string').map((s) => s.trim()).filter(Boolean) : typeof v === 'string' && v.trim() ? v.split(',').map((s) => s.trim()).filter(Boolean) : [];
const str = (v: unknown) => (typeof v === 'string' ? v : '');
const num = (v: unknown, d: number) => (typeof v === 'number' && Number.isFinite(v) ? v : typeof v === 'string' && v.trim() && Number.isFinite(Number(v)) ? Number(v) : d);
const boolOr = (v: unknown, d: boolean) => (typeof v === 'boolean' ? v : d);
const triBool = (v: unknown): boolean | null => (typeof v === 'boolean' ? v : null);
const logicOf = (v: unknown): StLogic => {
  const n = num(v, 0);
  return n === 1 || n === 2 || n === 3 ? n : 0;
};

/** character_book 里的一条（V2 / V3 规范；SillyTavern 把自己的字段放在 extensions 里）。 */
function fromBookEntry(e: Record<string, unknown>): StLoreEntry {
  const ext = isObj(e.extensions) ? e.extensions : {};
  return {
    keys: strs(e.keys),
    secondaryKeys: strs(e.secondary_keys),
    content: str(e.content),
    comment: str(e.comment) || str(e.name),
    constant: boolOr(e.constant, false),
    selective: boolOr(e.selective, false),
    logic: logicOf(ext.selectiveLogic),
    enabled: boolOr(e.enabled, true),
    order: num(e.insertion_order, num(e.priority, 100)),
    caseSensitive: triBool(e.case_sensitive) ?? triBool(ext.case_sensitive),
    wholeWords: triBool(ext.match_whole_words),
    useRegex: boolOr(e.use_regex, false),
    raw: e,
    format: 'book',
  };
}

/** SillyTavern 单独导出的世界书里的一条。 */
function fromWorldInfoEntry(e: Record<string, unknown>): StLoreEntry {
  return {
    keys: strs(e.key),
    secondaryKeys: strs(e.keysecondary),
    content: str(e.content),
    comment: str(e.comment),
    constant: boolOr(e.constant, false),
    selective: boolOr(e.selective, false),
    logic: logicOf(e.selectiveLogic),
    enabled: !boolOr(e.disable, false),
    order: num(e.order, 100),
    caseSensitive: triBool(e.caseSensitive),
    wholeWords: triBool(e.matchWholeWords),
    useRegex: false,
    raw: e,
    format: 'worldinfo',
  };
}

/** 解析一本世界书：character_book、`{ spec: 'lorebook_v3', data }`，或 SillyTavern 的世界书 JSON。不是世界书时报错。 */
export function parseLorebook(raw: unknown): StLorebook {
  let book: unknown = raw;
  if (isObj(book) && book.spec === 'lorebook_v3' && isObj(book.data)) book = book.data;
  if (!isObj(book)) throw new Error('不是世界书：内容不是一个 JSON 对象');
  const entries = book.entries;
  let list: StLoreEntry[];
  if (Array.isArray(entries)) {
    list = entries.filter(isObj).map((e) => ('key' in e && !('keys' in e) ? fromWorldInfoEntry(e) : fromBookEntry(e)));
  } else if (isObj(entries)) {
    // 以 uid 为键；按 displayIndex / uid 排回原来的顺序
    const items = Object.entries(entries)
      .filter((x): x is [string, Record<string, unknown>] => isObj(x[1]))
      .sort(([ka, a], [kb, b]) => num(a.displayIndex, num(a.uid, Number(ka))) - num(b.displayIndex, num(b.uid, Number(kb))));
    list = items.map(([, e]) => ('keys' in e && !('key' in e) ? fromBookEntry(e) : fromWorldInfoEntry(e)));
  } else {
    throw new Error('不是世界书：没有条目');
  }
  const { entries: _e, ...rest } = book;
  return { name: str(book.name), description: str(book.description), entries: list, raw: rest };
}

/** 按原来的格式重新读一条（导出时没改过的条目用它）。 */
export function parseLoreEntry(raw: Record<string, unknown>, format: 'book' | 'worldinfo'): StLoreEntry {
  return format === 'book' ? fromBookEntry(raw) : fromWorldInfoEntry(raw);
}

export function parseLorebookJson(text: string): StLorebook {
  let raw: unknown;
  try {
    raw = JSON.parse(text.replace(/^﻿/, ''));
  } catch {
    throw new Error('世界书的 JSON 格式不对');
  }
  return parseLorebook(raw);
}

/** 一个 JSON 是不是世界书（导入时用来区分角色卡和世界书）。 */
export function looksLikeLorebook(raw: unknown): boolean {
  if (!isObj(raw)) return false;
  if (raw.spec === 'lorebook_v3') return true;
  if (raw.spec === 'chara_card_v2' || raw.spec === 'chara_card_v3') return false;
  return Array.isArray(raw.entries) || isObj(raw.entries);
}

// ───────────── 写 ─────────────

/** 写成 character_book 的一条（V2 规范的字段，SillyTavern 的字段放进 extensions）。 */
export function toBookEntry(e: StLoreEntry, id: number): Record<string, unknown> {
  const base = e.format === 'book' ? e.raw : {};
  const ext = isObj(base.extensions) ? base.extensions : {};
  return {
    ...base,
    id,
    keys: e.keys,
    secondary_keys: e.secondaryKeys,
    comment: e.comment,
    content: e.content,
    constant: e.constant,
    selective: e.selective,
    insertion_order: e.order,
    enabled: e.enabled,
    position: typeof base.position === 'string' ? base.position : 'before_char',
    use_regex: e.useRegex,
    extensions: {
      position: 0,
      depth: 4,
      probability: 100,
      useProbability: true,
      ...ext,
      selectiveLogic: e.logic,
      ...(e.caseSensitive !== null ? { case_sensitive: e.caseSensitive } : {}),
      ...(e.wholeWords !== null ? { match_whole_words: e.wholeWords } : {}),
    },
  };
}

export function toCharacterBook(entries: readonly StLoreEntry[], name = '', extra: Record<string, unknown> = {}): Record<string, unknown> {
  return { ...extra, name, entries: entries.map((e, i) => toBookEntry(e, i)) };
}

/** 写成 SillyTavern 单独的世界书 JSON。 */
export function toWorldInfo(entries: readonly StLoreEntry[], extra: Record<string, unknown> = {}): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  entries.forEach((e, uid) => {
    const base = e.format === 'worldinfo' ? e.raw : {};
    const ext = e.format === 'book' && isObj(e.raw.extensions) ? e.raw.extensions : {};
    out[String(uid)] = {
      position: num(ext.position, 0),
      depth: num(ext.depth, 4),
      probability: num(ext.probability, 100),
      useProbability: boolOr(ext.useProbability, true),
      vectorized: false,
      addMemo: true,
      excludeRecursion: false,
      preventRecursion: false,
      group: '',
      ...base,
      uid,
      displayIndex: uid,
      key: e.keys,
      keysecondary: e.secondaryKeys,
      comment: e.comment,
      content: e.content,
      constant: e.constant,
      selective: e.selective,
      selectiveLogic: e.logic,
      order: e.order,
      disable: !e.enabled,
      caseSensitive: e.caseSensitive,
      matchWholeWords: e.wholeWords,
    };
  });
  return { ...extra, entries: out };
}
