/**
 * SillyTavern 角色卡和世界书（docs/ARCHITECTURE.md 23.7）：导入成新世界或加进已有世界、导出。
 * 卡片和世界书的格式在 @auto-adv/compat 里；这里是读文件、写世界、AI 整理和图片。
 * 文件里的东西只当数据：有大小上限，HTML 和脚本不执行，看不懂的字段原样留着。
 */
import { createHash, randomBytes } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import {
  buildCardV3,
  type CardData,
  characterToCard,
  cardMetaOf,
  cardToCharacter,
  isPngData,
  loreMetaOf,
  loreToSt,
  looksLikeLorebook,
  mainIconUri,
  type ParsedCard,
  parseCard,
  parseGreeting,
  parseLorebook,
  readPngCard,
  stampCard,
  type StLorebook,
  stToLore,
  toCharacterBook,
  toWorldInfo,
  writePngCard,
} from '@auto-adv/compat';
import { decodeJpeg, encodeRgbaPng, IMAGE_EXT, sniffImage } from '@auto-adv/providers';
import {
  Character,
  type CompatSettings,
  FORMAT_VERSION,
  GENESIS_STEPS,
  type LoreEntry,
  StoryOpening,
  WorldManifest,
} from '@auto-adv/schema';
import type { CardFileInfo, ImportCardsChunk, ImportCardsParams, ImportCardsResult } from '../api.ts';
import { idAllocator, toCharacter } from '../genesis/convert.ts';
import { CHARACTER_MODEL_FIELDS, GENESIS_SYSTEM } from '../genesis/prompts.ts';
import { cardCharacterSpec } from '../genesis/specs.ts';
import type { ModelGateway, ModelHandle } from '../llm/gateway.ts';
import { inWorld } from '../llm/scope.ts';
import { generateJson } from '../llm/structured.ts';
import { getAt } from '../world/locks.ts';
import type { WorldData, WorldStore } from '../world/store.ts';
import { shortId, writeFileAtomic } from '../util.ts';
import { ZipReader, ZipWriter } from '../world/zip.ts';

/** 角色卡、世界书文件最大多少（CharX 里带图，给大一点）。 */
export const CARD_FILE_LIMIT = 64 * 1024 * 1024;
/** 卡片里的一张图最大多少。 */
const IMAGE_LIMIT = 30 * 1024 * 1024;
/** CharX 里最多多少个文件。 */
const CHARX_MAX_ENTRIES = 2000;

export type LoadedFile =
  | { kind: 'card'; file: string; format: 'png' | 'json' | 'charx'; card: ParsedCard; image: { data: Uint8Array; mime: string } | null }
  | { kind: 'lorebook'; file: string; book: StLorebook };

const isZip = (d: Uint8Array) => d.length >= 4 && d[0] === 0x50 && d[1] === 0x4b && d[2] === 0x03 && d[3] === 0x04;

function imageOf(data: Uint8Array): { data: Uint8Array; mime: string } | null {
  if (data.length > IMAGE_LIMIT) return null;
  const mime = sniffImage(data);
  return mime ? { data, mime } : null;
}

/** V3 卡片 assets 里的 data: 地址。网络地址不去下载。 */
function dataUriImage(uri: string | null): { data: Uint8Array; mime: string } | null {
  const m = uri ? /^data:image\/[a-z+]+;base64,(.+)$/is.exec(uri) : null;
  if (!m) return null;
  try {
    return imageOf(Buffer.from(m[1] as string, 'base64'));
  } catch {
    return null;
  }
}

async function readCharx(file: string): Promise<LoadedFile> {
  const zip = await ZipReader.open(file);
  try {
    if (zip.entries.length > CHARX_MAX_ENTRIES) throw new Error('CharX 里的文件太多了');
    const cardEntry = zip.entries.find((e) => !e.isDir && e.name.replace(/^\.?\//, '') === 'card.json');
    if (!cardEntry) throw new Error('这个 zip 里没有 card.json，不是 CharX 角色卡');
    if (cardEntry.size > 16 * 1024 * 1024) throw new Error('角色卡太大了');
    const raw = JSON.parse((await zip.read(cardEntry)).toString('utf8').replace(/^﻿/, '')) as unknown;
    const card = parseCard(raw);
    let image: { data: Uint8Array; mime: string } | null = null;
    const uri = mainIconUri(card.data);
    if (uri?.startsWith('embeded://') || uri?.startsWith('embedded://')) {
      const name = uri.replace(/^embedd?ed:\/\//, '');
      const e = zip.entries.find((x) => !x.isDir && !x.isSymlink && x.name.replace(/^\.?\//, '') === name);
      if (e && e.size <= IMAGE_LIMIT) image = imageOf(await zip.read(e));
    }
    image ??= dataUriImage(uri);
    return { kind: 'card', file, format: 'charx', card, image };
  } finally {
    await zip.close();
  }
}

/** 读一个角色卡或世界书文件：PNG、JSON、CharX。 */
export async function loadCardFile(file: string): Promise<LoadedFile> {
  if (!path.isAbsolute(file)) throw new Error('请给出文件的完整路径');
  const stat = await fs.stat(file);
  if (!stat.isFile()) throw new Error('这不是一个文件');
  if (stat.size > CARD_FILE_LIMIT) throw new Error('文件太大了（超过 64 MB）');
  const head = Buffer.alloc(8);
  const fh = await fs.open(file, 'r');
  try {
    await fh.read(head, 0, 8, 0);
  } finally {
    await fh.close();
  }
  if (isZip(head)) return readCharx(file);
  const data = await fs.readFile(file);
  if (isPngData(data)) return { kind: 'card', file, format: 'png', card: readPngCard(data), image: imageOf(data) };
  let raw: unknown;
  try {
    raw = JSON.parse(data.toString('utf8').replace(/^﻿/, ''));
  } catch {
    throw new Error('看不懂这个文件：不是 PNG 角色卡、JSON 角色卡、CharX 或世界书');
  }
  if (looksLikeLorebook(raw)) return { kind: 'lorebook', file, book: parseLorebook(raw) };
  const card = parseCard(raw);
  return { kind: 'card', file, format: 'json', card, image: dataUriImage(mainIconUri(card.data)) };
}

const clip = (s: string, n: number) => {
  const c = [...s.replace(/\s+/g, ' ').trim()];
  return c.length <= n ? c.join('') : `${c.slice(0, n).join('')}…`;
};

/** 导入前给界面看的样子。 */
export function describeFile(f: LoadedFile): CardFileInfo {
  if (f.kind === 'lorebook') {
    return {
      kind: 'lorebook',
      file: f.file,
      name: f.book.name || path.basename(f.file).replace(/\.[^.]+$/, ''),
      entries: f.book.entries.length,
      titles: f.book.entries.slice(0, 8).map((e, i) => e.comment.trim() || e.keys[0] || `条目 ${i + 1}`),
    };
  }
  const d = f.card.data;
  let lore = 0;
  try {
    lore = d.character_book ? parseLorebook(d.character_book).entries.length : 0;
  } catch {
    lore = 0;
  }
  return {
    kind: 'card',
    file: f.file,
    format: f.format,
    spec: f.card.spec,
    name: d.name.trim(),
    description: clip(d.description, 200),
    greetings: [d.first_mes, ...d.alternate_greetings].filter((g) => g.trim()).map((g) => clip(g, 300)),
    tags: d.tags.slice(0, 12),
    creator: d.creator,
    lore,
    image: f.image ? `data:${f.image.mime};base64,${Buffer.from(f.image.data).toString('base64')}` : null,
    hasPrompt: !!(d.system_prompt.trim() || d.post_history_instructions.trim() || depthPrompt(d)),
  };
}

/** SillyTavern 的角色备注（extensions.depth_prompt）。 */
function depthPrompt(d: CardData): string {
  const dp = d.extensions.depth_prompt;
  return dp && typeof dp === 'object' && typeof (dp as { prompt?: unknown }).prompt === 'string' ? ((dp as { prompt: string }).prompt.trim()) : '';
}

/** 交给模型整理的卡片内容。 */
function cardPrompt(card: CardData, names: { char: string; user: string }, others: readonly string[]): string {
  const f = (s: string) => s.replace(/\{\{char\}\}|<BOT>/gi, names.char).replace(/\{\{user\}\}|<USER>/gi, names.user).trim();
  const parts = [
    `下面是一张 SillyTavern 角色卡。请把它整理成结构化的角色字段。`,
    `要求：
- 只整理卡片里写了的内容，不要编新的设定；卡片里没写的字段留空（空字符串或空列表）。
- 画立绘用的外貌描述（imagePrompt）按卡片里写的外貌和衣着来写；卡片完全没写外貌就留空。
- 保持卡片原文的语言和用词，不要翻译，不要改变口吻。
- 「经历」写卡片里的背景故事和眼下的处境；「一句话介绍」20～40 字。
- 台词例句从示例对话和开场白里挑这个角色说的话，原样照抄，最多 5 句。
- 名字写「${names.char}」。${names.user !== '你' ? `「${names.user}」是玩家扮演的主角。` : '「你」指玩家扮演的主角。'}${others.length ? `\n- 关系只写对这些人的：${[names.user !== '你' ? names.user : '', ...others].filter(Boolean).join('、')}。` : ''}`,
    `# 卡片`,
    `名字：${card.name}`,
    card.nickname?.trim() ? `昵称：${card.nickname.trim()}` : '',
    card.description.trim() ? `描述：\n${f(card.description)}` : '',
    card.personality.trim() ? `性格：\n${f(card.personality)}` : '',
    card.scenario.trim() ? `场景：\n${f(card.scenario)}` : '',
    card.mes_example.trim() ? `示例对话：\n${f(card.mes_example)}` : '',
    card.first_mes.trim() ? `开场白：\n${f(card.first_mes)}` : '',
  ];
  return parts.filter(Boolean).join('\n\n');
}

/** 填了内容的字段（锁住：之后重抽角色这一步时原样留下，和"指定的角色"一样）。 */
function filledFields(c: Character): string[] {
  return CHARACTER_MODEL_FIELDS.filter((p) => {
    const v = getAt(c, p);
    return Array.isArray(v) ? v.length > 0 : typeof v === 'string' ? v.trim() !== '' : v !== undefined && v !== null;
  });
}

interface Deps {
  store: WorldStore;
  gateway: ModelGateway;
  settings: () => Promise<{ compat: CompatSettings }>;
  /** 把图换成某个角色的基础立绘（素材页的"换成自己的图"）。 */
  uploadSprite: (worldId: string, characterId: string, file: string) => Promise<void>;
}

export class CardService {
  private readonly d: Deps;

  constructor(deps: Deps) {
    this.d = deps;
  }

  async inspect(file: string): Promise<CardFileInfo> {
    return describeFile(await loadCardFile(file));
  }

  /** 世界书条目重复的判断：条目名和关键词都一样。 */
  private static loreKey(e: Pick<LoreEntry, 'title' | 'keys'>): string {
    return JSON.stringify([e.title.trim(), [...e.keys].map((k) => k.trim()).sort()]);
  }

  /**
   * 导入角色卡（一张或几张，也可以夹着世界书）：给了 worldId 就加进那个世界，否则新建一个世界。
   * 新世界是"手动"建的：角色、设定集、开场都有了，不调模型就能自由对话；空着的块之后可以让 AI 写。
   */
  async importCards(p: ImportCardsParams, emit: (c: ImportCardsChunk) => void, signal: AbortSignal): Promise<Omit<ImportCardsResult, 'world'>> {
    if (!p.files.length) throw new Error('没有选文件');
    const loaded = await Promise.all(p.files.map((f) => loadCardFile(f)));
    const cards = loaded.filter((x): x is Extract<LoadedFile, { kind: 'card' }> => x.kind === 'card');
    const books = loaded.filter((x): x is Extract<LoadedFile, { kind: 'lorebook' }> => x.kind === 'lorebook');
    if (!cards.length && !p.worldId) throw new Error('只有世界书：先选一个世界，再把世界书导进去');
    const s = (await this.d.settings()).compat;
    const structure = p.structure ?? s.structure;
    const imageMode = p.image ?? s.image;
    const now = new Date().toISOString();
    const notes: string[] = [];

    // 目标世界
    let world: WorldData | null = null;
    let worldId: string;
    const created = !p.worldId;
    if (p.worldId) {
      world = await this.d.store.load(p.worldId);
      worldId = p.worldId;
    } else {
      worldId = shortId('w');
      const first = cards[0]?.card.data;
      const title = p.title?.trim() || (cards.length > 1 ? `${first?.name.trim()}等${cards.length}人` : (first?.name.trim() ?? '新世界'));
      const scenario = cards.map((c) => c.card.data.scenario.trim()).find(Boolean) ?? '';
      const manifest = WorldManifest.parse({
        formatVersion: FORMAT_VERSION,
        id: worldId,
        title,
        logline: clip(scenario || first?.description || '', 60).replace(/\{\{char\}\}|<BOT>/gi, first?.name ?? '').replace(/\{\{user\}\}|<USER>/gi, p.userName?.trim() || '你'),
        status: 'ready',
        createdAt: now,
        updatedAt: now,
        genesis: {
          seed: clip(cards.map((c) => c.card.data.scenario.trim()).filter(Boolean).join('\n'), 2000),
          options: {},
          steps: Object.fromEntries(GENESIS_STEPS.map((x) => [x.id, { status: 'pending' }])),
          mode: 'manual',
        },
        locked: ['title'],
      });
      await this.d.store.create(manifest);
    }

    return inWorld(worldId, async () => {
      const taken = world ? [...world.characters.map((c) => c.id), ...(await this.d.store.historyIds(worldId, 'character'))] : [];
      const nextChar = idAllocator('char', taken);
      const loreTaken = world ? [...world.lore.map((e) => e.id), ...(await this.d.store.historyIds(worldId, 'lore'))] : [];
      const nextLore = idAllocator('lore', loreTaken);

      // 主角：已有世界用它的主角；新世界建一个（名字默认"你"）
      let protagonist: Character | null = world?.characters.find((c) => c.role === 'protagonist') ?? null;
      const written: Character[] = [];
      if (!world) {
        protagonist = Character.parse({
          id: nextChar(),
          name: p.userName?.trim() || '你',
          role: 'protagonist',
          _meta: { locked: ['name', 'role'], generatedBy: 'user', updatedAt: now },
        });
        written.push(protagonist);
      }
      const user = protagonist?.name ?? '你';

      // 整理用的模型：没有就不整理
      let handle: ModelHandle | null = null;
      if (structure === 'ai' && cards.length) {
        try {
          handle = await this.d.gateway.forRole('worldgen', 'add.card');
        } catch {
          notes.push('还没有配文本模型，卡片按原文导入（描述放在经历里）；配好以后可以在角色页让 AI 重写');
        }
      }

      const existingNames = (world?.characters ?? []).filter((c) => c.role !== 'protagonist').map((c) => c.name);
      const cardNames = cards.map((c) => c.card.data.name.trim());
      const characterIds: string[] = [];
      const loreOut: LoreEntry[] = [];
      const seen = new Set((world?.lore ?? []).map((e) => CardService.loreKey(e)));
      let skipped = 0;
      let structured = 0;
      const sprites: { id: string; file: string }[] = [];

      const addLore = (book: StLorebook, owner: string | null, charName: string) => {
        book.entries.forEach((e, index) => {
          const entry = stToLore(e, {
            id: nextLore(),
            names: { char: charName, user },
            now,
            index,
            // 加进已有世界：只在这个角色在场时带上；新世界里就是全局的
            scope: owner && !created ? `character:${owner}` : 'global',
            ...(owner ? { owner } : {}),
          });
          const key = CardService.loreKey(entry);
          if (seen.has(key)) {
            skipped++;
            return;
          }
          seen.add(key);
          loreOut.push(entry);
        });
      };

      for (const [i, f] of cards.entries()) {
        signal.throwIfAborted();
        const d = f.card.data;
        emit({ type: 'progress', done: i, total: cards.length, name: d.name.trim() });
        const id = nextChar();
        const names = { char: d.name.trim(), user };
        let c = cardToCharacter(f.card, { id, names, now });
        // 加进已有世界：卡片的场景是这个角色现在的处境（新世界的场景写进世界观）
        const situation = created ? '' : d.scenario.replace(/\{\{char\}\}|<BOT>/gi, names.char).replace(/\{\{user\}\}|<USER>/gi, user).trim();
        if (situation) c = { ...c, background: [c.background, `现在的处境：${situation}`].filter(Boolean).join('\n\n') };
        if (handle) {
          try {
            const others = [...existingNames, ...cardNames.filter((n) => n !== names.char)];
            const r = await generateJson(this.d.gateway, handle, {
              system: GENESIS_SYSTEM,
              user: cardPrompt(d, names, others),
              spec: cardCharacterSpec,
              signal,
            });
            const named = [...(world?.characters ?? []), ...written, ...(protagonist && !written.includes(protagonist) ? [protagonist] : [])];
            const ai = toCharacter(r.value, id, named, handle.model, c);
            c = Character.parse({
              ...ai,
              name: names.char,
              aliases: [...new Set([...c.aliases, ...ai.aliases.filter((a) => a.trim() && a !== names.char)])],
              // 整理时漏了台词就用示例对话里的
              speech: { style: ai.speech.style, examples: ai.speech.examples.length ? ai.speech.examples : c.speech.examples },
              background: ai.background.trim() || c.background,
              summary: ai.summary.trim() || c.summary,
            });
            structured++;
          } catch (err) {
            if (signal.aborted) throw err;
            notes.push(`「${names.char}」没整理成（${(err as Error).message}），按原文导入`);
          }
        }
        // 卡片的图
        if (f.image && imageMode !== 'none') {
          const sum = createHash('sha256').update(f.image.data).digest('hex').slice(0, 10);
          const rel = `assets/cards/${id}-${sum}.${IMAGE_EXT[f.image.mime] ?? 'png'}`;
          await writeFileAtomic(this.d.store.assetPath(worldId, rel), f.image.data);
          if (imageMode === 'sprite') sprites.push({ id, file: this.d.store.assetPath(worldId, rel) });
          else c = { ...c, appearance: { ...c.appearance, referenceImage: rel } };
        }
        c = { ...c, _meta: { ...c._meta, locked: filledFields(c), generatedBy: 'import:st', updatedAt: now } };
        c = stampCard(c, f.card);
        written.push(c);
        characterIds.push(id);
        // 内嵌的世界书
        if (d.character_book) {
          try {
            addLore(parseLorebook(d.character_book), id, names.char);
          } catch {
            notes.push(`「${names.char}」卡片里的世界书读不懂，没有导入`);
          }
        }
      }
      emit({ type: 'progress', done: cards.length, total: cards.length, name: '' });
      for (const b of books) addLore(b.book, null, '');

      // 写进世界
      for (const c of written) await this.d.store.writeCharacter(worldId, c, 'edit');
      for (const e of loreOut) await this.d.store.writeLoreEntry(worldId, e, 'edit');
      if (created) {
        const first = cards[0];
        const firstId = characterIds[0];
        if (first && firstId) {
          const d = first.card.data;
          const greetings = [d.first_mes, ...d.alternate_greetings].filter((g) => g.trim());
          const greeting = greetings[Math.max(0, Math.min(p.greeting ?? 0, greetings.length - 1))] ?? '';
          const g = parseGreeting(greeting, { char: d.name.trim(), user });
          if (g.narration || g.lines.length) {
            await this.d.store.writeOpening(
              worldId,
              StoryOpening.parse({
                presentCharacterIds: characterIds,
                narration: g.narration,
                lines: g.lines.map((text) => ({ characterId: firstId, text })),
                _meta: { locked: [], generatedBy: 'import:st', updatedAt: now },
              }),
              'edit',
            );
          }
          const scenarios = cards
            .map((c) => ({ name: c.card.data.name.trim(), text: c.card.data.scenario.replace(/\{\{char\}\}|<BOT>/gi, c.card.data.name.trim()).replace(/\{\{user\}\}|<USER>/gi, user).trim() }))
            .filter((x) => x.text);
          if (scenarios.length) {
            const text = scenarios.length === 1 ? `## 场景\n\n${scenarios[0]?.text}\n` : scenarios.map((x) => `## ${x.name}\n\n${x.text}\n`).join('\n');
            await this.d.store.writeWorldview(worldId, text, 'edit');
          }
        }
      }
      await this.d.store.updateManifest(worldId, (m) => m);
      for (const sp of sprites) {
        try {
          await this.d.uploadSprite(worldId, sp.id, sp.file);
        } catch (err) {
          notes.push(`卡片的图没能当成立绘（${(err as Error).message}）`);
        }
      }
      return { worldId, created, characterIds, lore: loreOut.length, skipped, structured, notes };
    });
  }

  /** 把一本世界书并进世界的设定集（条目名和关键词都一样的算重复，跳过）。 */
  async importLorebook(file: string, worldId: string): Promise<{ added: number; skipped: number }> {
    const f = await loadCardFile(file);
    const book = f.kind === 'lorebook' ? f.book : f.card.data.character_book ? parseLorebook(f.card.data.character_book) : null;
    if (!book) throw new Error('这张角色卡里没有世界书');
    const world = await this.d.store.load(worldId);
    const nextLore = idAllocator('lore', [...world.lore.map((e) => e.id), ...(await this.d.store.historyIds(worldId, 'lore'))]);
    const seen = new Set(world.lore.map((e) => CardService.loreKey(e)));
    const user = world.characters.find((c) => c.role === 'protagonist')?.name ?? '你';
    const charName = f.kind === 'card' ? f.card.data.name.trim() : '';
    const now = new Date().toISOString();
    let added = 0;
    let skipped = 0;
    for (const [index, e] of book.entries.entries()) {
      const entry = stToLore(e, { id: nextLore(), names: { char: charName, user }, now, index });
      const key = CardService.loreKey(entry);
      if (seen.has(key)) {
        skipped++;
        continue;
      }
      seen.add(key);
      await this.d.store.writeLoreEntry(worldId, entry, 'edit');
      added++;
    }
    await this.d.store.updateManifest(worldId, (m) => m);
    return { added, skipped };
  }

  // ───────────── 导出 ─────────────

  /** 导出一个角色时卡片里带的设定。 */
  private static loreFor(world: WorldData, characterId: string, mode: CompatSettings['exportLore']): LoreEntry[] {
    if (mode === 'none') return [];
    return world.lore.filter((e) => {
      const own = e.scope === `character:${characterId}` || loreMetaOf(e)?.owner === characterId;
      if (own) return true;
      return mode === 'all' && e.scope === 'global';
    });
  }

  /** 角色在开场里说的话（导出卡片的开场白用）。 */
  private static greetingOf(world: WorldData, c: Character): string {
    const o = world.opening;
    if (!o) return '';
    const lines = o.lines.filter((l) => l.characterId === c.id).map((l) => `“${l.text}”`);
    if (!lines.length) return '';
    return [o.narration.trim() ? `*${o.narration.trim().replace(/\n+/g, ' ')}*` : '', ...lines].filter(Boolean).join('\n\n');
  }

  /** 卡片的图：基础立绘（转成 PNG），没有就用卡片原来的图，再没有就画一张占位图。 */
  private async cardImage(world: WorldData, c: Character): Promise<Buffer> {
    const tryRead = async (rel: string | undefined | null): Promise<Buffer | null> => {
      if (!rel) return null;
      try {
        const data = await fs.readFile(this.d.store.assetPath(world.manifest.id, rel));
        const mime = sniffImage(data);
        if (mime === 'image/png') return data;
        if (mime === 'image/jpeg') return encodeRgbaPng(decodeJpeg(data));
        return null; // WebP 解不了
      } catch {
        return null;
      }
    };
    const index = await this.d.store.readAssetIndex(world.manifest.id);
    const sprite = index.slots[`sprite/${c.id}/neutral`];
    return (await tryRead(sprite?.file)) ?? (await tryRead(c.appearance.referenceImage)) ?? placeholderPng(c.name);
  }

  /** 角色写成卡片的 data（导出和"所有角色卡"共用）。 */
  private async cardData(world: WorldData, c: Character, s: CompatSettings, lore: CompatSettings['exportLore'], greeting: string): Promise<CardData> {
    const protagonist = world.characters.find((x) => x.role === 'protagonist');
    const entries = CardService.loreFor(world, c.id, lore);
    const names = { char: c.name, user: protagonist?.name ?? '' };
    const book = entries.length ? toCharacterBook(entries.map((e) => loreToSt(e, names)), world.manifest.title) : null;
    const rel = c.relationships.find((r) => r.to === protagonist?.id);
    const scenario = [world.manifest.logline.trim(), rel && protagonist ? `${c.name}和${protagonist.name}是${rel.type}。` : ''].filter(Boolean).join('\n');
    return characterToCard(c, {
      protagonist: protagonist ? { id: protagonist.id, name: protagonist.name } : null,
      others: world.characters.filter((x) => x.id !== c.id),
      scenario,
      greeting: greeting || CardService.greetingOf(world, c),
      tags: [world.brief?.genre ?? '', ...(world.brief?.themes ?? [])].map((t) => t.trim()).filter(Boolean),
      creator: s.creator,
      creatorNotes: `由 Auto-ADV 从世界「${world.manifest.title}」导出。`,
      book,
    });
  }

  /** 让 AI 写一句开场白（卡片里没有、开场里这个角色也没有台词时）。 */
  private async writeGreeting(world: WorldData, c: Character, signal: AbortSignal): Promise<string> {
    const h = await this.d.gateway.forRole('worldgen', 'add.greeting');
    const protagonist = world.characters.find((x) => x.role === 'protagonist');
    const r = await this.d.gateway.run(
      h,
      {
        messages: [
          { role: 'system', content: GENESIS_SYSTEM },
          {
            role: 'user',
            content: `为角色「${c.name}」写一段开场白（120～250 字）：${c.name}主动和${protagonist?.name ?? '玩家'}说话，交代眼下的处境，留一个让对方接话的口子。动作写在 *星号* 里，台词用引号。只输出开场白本身。\n\n# 世界\n${world.manifest.logline}\n\n# 角色\n${c.summary}\n${c.background}\n说话方式：${c.speech.style}`,
          },
        ],
        maxTokens: 800,
      },
      { signal },
    );
    return r.text.trim();
  }

  async exportCard(
    p: { worldId: string; characterId: string; file: string; format?: CompatSettings['exportFormat']; lore?: CompatSettings['exportLore']; greeting?: boolean },
    signal: AbortSignal,
  ): Promise<{ file: string }> {
    if (!path.isAbsolute(p.file)) throw new Error('请给出完整的保存路径');
    const s = (await this.d.settings()).compat;
    const world = await this.d.store.load(p.worldId);
    const c = world.characters.find((x) => x.id === p.characterId);
    if (!c) throw new Error('角色不存在');
    const format = p.format ?? s.exportFormat;
    const wantGreeting = p.greeting ?? s.exportGreeting;
    const original = cardMetaOf(c)?.card;
    const hasGreeting = (typeof original?.first_mes === 'string' && original.first_mes.trim()) || CardService.greetingOf(world, c);
    const greeting = wantGreeting && !hasGreeting ? await inWorld(p.worldId, () => this.writeGreeting(world, c, signal)) : '';
    const data = await this.cardData(world, c, s, p.lore ?? s.exportLore, greeting);
    const ext = format === 'png' ? 'png' : 'json';
    const file = new RegExp(`\\.${ext}$`, 'i').test(p.file) ? p.file : `${p.file}.${ext}`;
    if (format === 'png') await writeFileAtomic(file, writePngCard(await this.cardImage(world, c), data));
    else await writeFileAtomic(file, `${JSON.stringify(buildCardV3(data), null, 2)}\n`);
    return { file };
  }

  /** 设定集导出成 SillyTavern 的世界书 JSON（ids 不给就是全部）。 */
  async exportLorebook(p: { worldId: string; file: string; ids?: string[] }): Promise<{ file: string; entries: number }> {
    if (!path.isAbsolute(p.file)) throw new Error('请给出完整的保存路径');
    const world = await this.d.store.load(p.worldId);
    const entries = p.ids ? world.lore.filter((e) => p.ids?.includes(e.id)) : world.lore;
    const user = world.characters.find((c) => c.role === 'protagonist')?.name ?? '';
    const file = /\.json$/i.test(p.file) ? p.file : `${p.file}.json`;
    const out = toWorldInfo(entries.map((e) => loreToSt(e, { user })), { name: world.manifest.title });
    await writeFileAtomic(file, `${JSON.stringify(out, null, 2)}\n`);
    return { file, entries: entries.length };
  }

  /** 所有角色卡打成一个 zip：每个角色一张 PNG 卡（主角除外），加一份世界书。 */
  async exportCards(p: { worldId: string; file: string }): Promise<{ file: string; cards: number }> {
    if (!path.isAbsolute(p.file)) throw new Error('请给出完整的保存路径');
    const s = (await this.d.settings()).compat;
    const world = await this.d.store.load(p.worldId);
    const file = /\.zip$/i.test(p.file) ? p.file : `${p.file}.zip`;
    const tmp = `${file}.${randomBytes(4).toString('hex')}.part`;
    const zip = await ZipWriter.create(tmp);
    let cards = 0;
    try {
      const used = new Set<string>();
      for (const c of world.characters) {
        if (c.role === 'protagonist') continue;
        // 每张卡只带这个角色自己的设定，全局的放在单独的世界书里
        const data = await this.cardData(world, c, s, s.exportLore === 'none' ? 'none' : 'character', '');
        let name = safeName(c.name) || c.id;
        while (used.has(name)) name = `${name}_`;
        used.add(name);
        await zip.add(`${name}.png`, writePngCard(await this.cardImage(world, c), data), { compress: false });
        cards++;
      }
      const user = world.characters.find((c) => c.role === 'protagonist')?.name ?? '';
      const global = world.lore.filter((e) => e.scope === 'global' && !loreMetaOf(e)?.owner);
      if (global.length) {
        const wi = toWorldInfo(global.map((e) => loreToSt(e, { user })), { name: world.manifest.title });
        await zip.add(`${safeName(world.manifest.title) || 'world'}.lorebook.json`, Buffer.from(`${JSON.stringify(wi, null, 2)}\n`));
      }
      await zip.close();
      await fs.rename(tmp, file);
    } catch (err) {
      await zip.abort().catch(() => {});
      await fs.rm(tmp, { force: true }).catch(() => {});
      throw err;
    }
    return { file, cards };
  }
}

/** 文件名里不能用的字符去掉。 */
function safeName(s: string): string {
  return s.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '').trim().slice(0, 60);
}

/** 没有图的角色：一张 400×600 的渐变占位图（颜色按名字取）。 */
export function placeholderPng(name: string): Buffer {
  const width = 400;
  const height = 600;
  const h = createHash('sha1').update(name).digest();
  const hue = ((h[0] as number) / 255) * 360;
  const rgb = (l: number) => {
    // HSL → RGB，饱和度 0.35
    const s = 0.35;
    const c = (1 - Math.abs(2 * l - 1)) * s;
    const x = c * (1 - Math.abs(((hue / 60) % 2) - 1));
    const m = l - c / 2;
    const [r, g, b] = hue < 60 ? [c, x, 0] : hue < 120 ? [x, c, 0] : hue < 180 ? [0, c, x] : hue < 240 ? [0, x, c] : hue < 300 ? [x, 0, c] : [c, 0, x];
    return [Math.round((r + m) * 255), Math.round((g + m) * 255), Math.round((b + m) * 255)];
  };
  const data = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    const [r, g, b] = rgb(0.18 + 0.22 * (1 - y / height));
    for (let x = 0; x < width; x++) {
      const o = (y * width + x) * 4;
      data[o] = r as number;
      data[o + 1] = g as number;
      data[o + 2] = b as number;
      data[o + 3] = 255;
    }
  }
  return encodeRgbaPng({ width, height, data });
}
