import { z } from 'zod';
import { isPngData, readPngText, writePngText } from './png.ts';

/**
 * SillyTavern 角色卡（23.7）：V1（字段平铺在最外层）、V2（`chara_card_v2`）、V3（`chara_card_v3`）。
 * 读的时候一律整理成 V3 的 `data`；看不懂的字段原样留着，导出时还原。
 */

/** 卡片 JSON 最多多大（字节）。 */
export const MAX_CARD_JSON = 16 * 1024 * 1024;

const str = z.preprocess(
  (v) => (typeof v === 'string' ? v : typeof v === 'number' || typeof v === 'boolean' ? String(v) : ''),
  z.string(),
);
const strList = z.preprocess(
  (v) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : typeof v === 'string' && v.trim() ? [v] : []),
  z.array(z.string()),
);
const record = z.preprocess(
  (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : {}),
  z.record(z.string(), z.unknown()),
);

/** 卡片的 `data`（V3 的字段是 V2 的超集）。 */
export const CardData = z.looseObject({
  name: str,
  description: str,
  personality: str,
  scenario: str,
  first_mes: str,
  mes_example: str,
  creator_notes: str,
  system_prompt: str,
  post_history_instructions: str,
  alternate_greetings: strList,
  tags: strList,
  creator: str,
  character_version: str,
  extensions: record,
  /** 内嵌的世界书（格式见 lorebook.ts），原样留着由调用方解析。 */
  character_book: z.unknown().optional(),
  // V3
  nickname: str.optional(),
  group_only_greetings: strList.optional(),
  assets: z.unknown().optional(),
});
export type CardData = z.infer<typeof CardData>;

export type CardSpec = 'chara_card_v1' | 'chara_card_v2' | 'chara_card_v3';

export interface ParsedCard {
  spec: CardSpec;
  data: CardData;
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** 从卡片 JSON（已经 JSON.parse 过）读出卡片；不是角色卡时报错。 */
export function parseCard(raw: unknown): ParsedCard {
  if (!isObj(raw)) throw new Error('不是角色卡：内容不是一个 JSON 对象');
  let spec: CardSpec;
  let data: Record<string, unknown>;
  if ((raw.spec === 'chara_card_v3' || raw.spec === 'chara_card_v2') && isObj(raw.data)) {
    spec = raw.spec;
    data = raw.data;
  } else if (isObj(raw.data) && typeof raw.data.name === 'string') {
    // 没写 spec、但长得像 V2 的
    spec = 'chara_card_v2';
    data = raw.data;
  } else if (typeof raw.name === 'string' || typeof raw.char_name === 'string') {
    spec = 'chara_card_v1';
    // 更早的 TavernAI / Pygmalion 写法
    data = {
      ...raw,
      name: raw.name ?? raw.char_name,
      description: raw.description ?? raw.char_persona,
      scenario: raw.scenario ?? raw.world_scenario,
      first_mes: raw.first_mes ?? raw.char_greeting,
      mes_example: raw.mes_example ?? raw.example_dialogue,
    };
    for (const k of ['char_name', 'char_persona', 'world_scenario', 'char_greeting', 'example_dialogue']) delete data[k];
  } else {
    throw new Error('不是角色卡：找不到角色名');
  }
  const parsed = CardData.parse(data);
  if (!parsed.name.trim()) throw new Error('角色卡没有名字');
  return { spec, data: parsed };
}

/** 解析卡片 JSON 文本。 */
export function parseCardJson(text: string): ParsedCard {
  if (text.length > MAX_CARD_JSON) throw new Error('角色卡太大了');
  let raw: unknown;
  try {
    raw = JSON.parse(text.replace(/^﻿/, ''));
  } catch {
    throw new Error('角色卡的 JSON 格式不对');
  }
  return parseCard(raw);
}

function decodeBase64Json(text: string): string {
  const clean = text.replace(/\s+/g, '');
  if (clean.length > MAX_CARD_JSON * 1.4) throw new Error('角色卡太大了');
  return Buffer.from(clean, 'base64').toString('utf8');
}

/** PNG 卡片里的卡片 JSON 文本：有 `ccv3`（V3）用它，否则用 `chara`（V2）；都没有返回 null。 */
export function cardTextFromPng(png: Uint8Array): string | null {
  const texts = readPngText(png);
  const pick = texts.find((t) => t.keyword.toLowerCase() === 'ccv3') ?? texts.find((t) => t.keyword.toLowerCase() === 'chara');
  return pick ? decodeBase64Json(pick.text) : null;
}

/** 读 PNG 卡片。 */
export function readPngCard(png: Uint8Array): ParsedCard {
  if (!isPngData(png)) throw new Error('不是 PNG 图片');
  const text = cardTextFromPng(png);
  if (!text) throw new Error('这张图片里没有角色卡');
  return parseCardJson(text);
}

// ───────────── 写 ─────────────

const V2_FIELDS = [
  'name',
  'description',
  'personality',
  'scenario',
  'first_mes',
  'mes_example',
  'creator_notes',
  'system_prompt',
  'post_history_instructions',
  'alternate_greetings',
  'tags',
  'creator',
  'character_version',
  'extensions',
] as const;

/** V2 卡片 JSON（最外层也放一份 V1 的字段，老的工具也能读）。 */
export function buildCardV2(data: CardData): Record<string, unknown> {
  const v2: Record<string, unknown> = {};
  for (const k of V2_FIELDS) v2[k] = data[k];
  if (data.character_book !== undefined) v2.character_book = data.character_book;
  return {
    name: data.name,
    description: data.description,
    personality: data.personality,
    scenario: data.scenario,
    first_mes: data.first_mes,
    mes_example: data.mes_example,
    spec: 'chara_card_v2',
    spec_version: '2.0',
    data: v2,
  };
}

/** V3 卡片 JSON。 */
export function buildCardV3(data: CardData, now = new Date()): Record<string, unknown> {
  const seconds = Math.floor(now.getTime() / 1000);
  const out: Record<string, unknown> = { ...data };
  if (out.group_only_greetings === undefined) out.group_only_greetings = [];
  if (out.assets === undefined) out.assets = [{ type: 'icon', uri: 'ccdefault:', name: 'main', ext: 'png' }];
  if (typeof out.creation_date !== 'number') out.creation_date = seconds;
  out.modification_date = seconds;
  return { spec: 'chara_card_v3', spec_version: '3.0', data: out };
}

/** 把卡片写进 PNG：`chara`（V2）和 `ccv3`（V3）两个块都写，去掉原来的。 */
export function writePngCard(png: Uint8Array, data: CardData, now = new Date()): Buffer {
  const b64 = (v: unknown) => Buffer.from(JSON.stringify(v), 'utf8').toString('base64');
  return writePngText(
    png,
    [
      { keyword: 'chara', text: b64(buildCardV2(data)) },
      { keyword: 'ccv3', text: b64(buildCardV3(data, now)) },
    ],
    ['chara', 'ccv3'],
  );
}

/** V3 卡片里的头像（`assets` 里 type 为 icon、名字是 main 的那个）的地址；没有就是 null。 */
export function mainIconUri(data: CardData): string | null {
  if (!Array.isArray(data.assets)) return null;
  const icons = data.assets.filter((a): a is { type: string; uri: string; name?: string } => isObj(a) && a.type === 'icon' && typeof a.uri === 'string');
  return (icons.find((a) => a.name === 'main') ?? icons[0])?.uri ?? null;
}
