import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { buildCardV3, cardTextFromPng, parseCardJson, parseLorebookJson, readPngCard, writePngCard, CardData } from '@auto-adv/compat';
import { encodeRgbaPng } from '@auto-adv/providers';
import { type MockServer, startMockServer } from '@auto-adv/providers/testing';
import { AssetSettings, AssetIndex } from '@auto-adv/schema';
import { afterEach, describe, expect, it } from 'vitest';
import type { ImportCardsParams } from '../src/api.ts';
import { createPortPair, Engine, type EngineContract, MemorySecretStore, RpcClient, serveRpc } from '../src/index.ts';
import { planAssets } from '../src/assets/plan.ts';
import { ZipReader, ZipWriter } from '../src/world/zip.ts';

/** M6 第 1 步：SillyTavern 角色卡和世界书（23.7）。 */

let tmp = '';
let server: MockServer | null = null;
const engines: { engine: Engine; client: RpcClient<EngineContract> }[] = [];

afterEach(async () => {
  for (const e of engines.splice(0)) {
    e.client.close();
    e.engine.close();
  }
  await server?.close();
  server = null;
  if (tmp) await rm(tmp, { recursive: true, force: true });
  tmp = '';
});

/** model 为 true 时配好文本和图像模型（模拟服务）。 */
async function boot(model = false) {
  tmp = await mkdtemp(path.join(os.tmpdir(), 'auto-adv-cards-'));
  const engine = new Engine({ dataDir: path.join(tmp, 'data'), secrets: new MemorySecretStore(), callLogFile: ':memory:', assetRetryBaseMs: 1 });
  const [a, b] = createPortPair();
  serveRpc(a, engine.handlers());
  const client = new RpcClient<EngineContract>(b);
  engines.push({ engine, client });
  if (model) {
    server = await startMockServer({ chunkDelayMs: 0 });
    const ep = await client.call('saveEndpoint', { name: '模拟服务', baseURL: server.baseURL, models: ['mock-chat'], currency: 'CNY', pricing: {} });
    await client.call('setRole', { role: 'default', route: { endpointId: ep.id, model: 'mock-chat' } });
    await client.call('setMediaRole', { role: 'image', route: { endpointId: ep.id, model: 'mock-image', api: 'openai' } });
  }
  return { engine, client };
}

const ORIGINAL_DESCRIPTION = '{{char}}是港口小镇图书馆的管理员，银色长发，绿色眼睛。{{char}}和{{user}}从小就认识。';

/** 一张 V2 卡：带内嵌世界书、两句开场白、示例对话、看不懂的扩展字段。 */
function cardJson(over: Record<string, unknown> = {}) {
  return {
    spec: 'chara_card_v2',
    spec_version: '2.0',
    data: {
      name: '林檎',
      description: ORIGINAL_DESCRIPTION,
      personality: '温柔，固执，好奇',
      scenario: '下雨的夜里，{{user}}走进了老图书馆。',
      first_mes: '*林檎从柜台后抬起头。*「啊，{{user}}，你都淋湿了。」',
      alternate_greetings: ['「又来借书了？」*她笑了笑。*'],
      mes_example: '<START>\n{{user}}：你好\n{{char}}：欢迎来到图书馆。\n{{char}}：请保持安静哦。',
      creator_notes: '测试用',
      system_prompt: '你是林檎。',
      post_history_instructions: '',
      tags: ['图书馆', '日常'],
      creator: '某人',
      character_version: '1.2',
      extensions: { talkativeness: '0.5', depth_prompt: { prompt: '记得她怕打雷', depth: 4 } },
      character_book: {
        name: '港口',
        entries: [
          { keys: ['图书馆'], content: '图书馆有两百年历史。', enabled: true, insertion_order: 10, comment: '图书馆', secondary_keys: [], selective: false, constant: false, extensions: { position: 1, depth: 4, selectiveLogic: 0 } },
          { keys: ['港口', '码头'], secondary_keys: ['夜'], selective: true, content: '夜里港口关闭。', enabled: false, insertion_order: 5, comment: '', extensions: { selectiveLogic: 3, probability: 50 } },
        ],
      },
      ...over,
    },
  };
}

async function writeJson(name: string, v: unknown) {
  const file = path.join(tmp, name);
  await writeFile(file, JSON.stringify(v));
  return file;
}

/** 4×4 的纯色 PNG，写进卡片。 */
function cardPng(data: Record<string, unknown>) {
  const px = new Uint8Array(4 * 4 * 4).fill(200);
  return writePngCard(encodeRgbaPng({ width: 4, height: 4, data: px }), CardData.parse(data));
}

async function importOne(client: RpcClient<EngineContract>, p: ImportCardsParams) {
  const chunks: unknown[] = [];
  const r = await client.stream('importCards', p, (c) => chunks.push(c));
  return { r, chunks };
}

describe('导入角色卡', () => {
  it('JSON 卡导入成新世界：角色、设定集、开场、世界观都有了，不调模型', async () => {
    const { client } = await boot();
    const file = await writeJson('lily.json', cardJson());

    const info = await client.call('inspectCardFile', { file });
    expect(info).toMatchObject({ kind: 'card', format: 'json', spec: 'chara_card_v2', name: '林檎', lore: 2, hasPrompt: true, image: null });
    if (info.kind !== 'card') throw new Error('不是卡');
    expect(info.greetings).toHaveLength(2);

    const { r, chunks } = await importOne(client, { files: [file], userName: '阿明', structure: 'raw', greeting: 0 });
    expect(r).toMatchObject({ created: true, lore: 2, skipped: 0, structured: 0 });
    expect(r.characterIds).toHaveLength(1);
    expect(chunks.at(-1)).toMatchObject({ type: 'progress', done: 1, total: 1 });

    const w = await client.call('getWorld', { id: r.worldId });
    expect(w.manifest.title).toBe('林檎');
    expect(w.manifest.genesis.mode).toBe('manual');
    const me = w.characters.find((c) => c.role === 'protagonist');
    expect(me?.name).toBe('阿明');
    const lily = w.characters.find((c) => c.id === r.characterIds[0]);
    expect(lily?.name).toBe('林檎');
    expect(lily?.background).toContain('林檎和阿明从小就认识');
    expect(lily?.personality.traits).toEqual(['温柔', '固执', '好奇']);
    expect(lily?.speech.examples).toEqual(['欢迎来到图书馆。', '请保持安静哦。']);
    expect(lily?._meta.locked).toContain('name');
    expect(lily?._meta.generatedBy).toBe('import:st');
    expect((lily?._meta.st as { kind?: string } | undefined)?.kind).toBe('card');

    expect(w.lore).toHaveLength(2);
    expect(w.lore.every((e) => e.scope === 'global')).toBe(true);
    const night = w.lore.find((e) => e.keys.includes('港口'));
    expect(night).toMatchObject({ secondaryKeys: ['夜'], logic: 'andAll', enabled: false });

    expect(w.opening?.narration).toContain('林檎从柜台后抬起头');
    expect(w.opening?.lines[0]?.text).toContain('阿明');
    expect(w.worldview).toContain('## 场景');
    expect(w.worldview).toContain('阿明走进了老图书馆');
  });

  it('选第二句开场白；不填名字时主角叫"你"', async () => {
    const { client } = await boot();
    const file = await writeJson('lily.json', cardJson());
    const { r } = await importOne(client, { files: [file], structure: 'raw', greeting: 1 });
    const w = await client.call('getWorld', { id: r.worldId });
    expect(w.characters.find((c) => c.role === 'protagonist')?.name).toBe('你');
    expect(w.opening?.lines[0]?.text).toBe('又来借书了？');
  });

  it('设置是 AI 整理但没配模型：按原文导入，说一声', async () => {
    const { client } = await boot();
    const file = await writeJson('lily.json', cardJson());
    const { r } = await importOne(client, { files: [file] });
    expect(r.structured).toBe(0);
    expect(r.notes.join('\n')).toContain('还没有配文本模型');
  });

  it('有模型时用 AI 整理成字段，名字和卡片原文留着', async () => {
    const { client } = await boot(true);
    const file = await writeJson('lily.json', cardJson());
    const { r } = await importOne(client, { files: [file], userName: '阿明' });
    expect(r.structured).toBe(1);
    const w = await client.call('getWorld', { id: r.worldId });
    const lily = w.characters.find((c) => c.id === r.characterIds[0]);
    expect(lily?.name).toBe('林檎');
    expect(lily?.summary).toContain('从角色卡整理');
    // 整理时没给台词：用示例对话里的
    expect(lily?.speech.examples).toEqual(['欢迎来到图书馆。', '请保持安静哦。']);
    expect((lily?._meta.st as { kind?: string } | undefined)?.kind).toBe('card');
  });

  it('PNG 卡片的图默认当参考图：基础立绘拿它改图', async () => {
    const { client, engine } = await boot();
    const file = path.join(tmp, 'lily.png');
    await writeFile(file, cardPng(cardJson().data));
    const info = await client.call('inspectCardFile', { file });
    expect(info.kind === 'card' && info.image?.startsWith('data:image/png;base64,')).toBe(true);

    const { r } = await importOne(client, { files: [file], structure: 'raw' });
    const w = await engine.worlds.load(r.worldId);
    const lily = w.characters.find((c) => c.id === r.characterIds[0]);
    const ref = lily?.appearance.referenceImage ?? '';
    expect(ref).toMatch(/^assets\/cards\/.+\.png$/);
    expect((await stat(engine.worlds.assetPath(r.worldId, ref))).isFile()).toBe(true);

    const slots = planAssets(w, AssetSettings.parse({}), AssetIndex.parse({}));
    const base = slots.find((s) => s.id === `sprite/${lily?.id}/neutral`);
    expect(base?.params.mode).toBe('edit');
    expect(base?.refImage).toBe(ref);
    // 没有参考图的角色：哈希和以前一样（不会因为升级变成过期）
    const plain = planAssets({ ...w, characters: w.characters.map((c) => ({ ...c, appearance: { ...c.appearance, referenceImage: undefined } })) }, AssetSettings.parse({}), AssetIndex.parse({}));
    const before = plain.find((s) => s.id === `sprite/${lily?.id}/neutral`);
    expect(before?.params.mode).toBe('generate');
    expect(before?.refImage).toBeUndefined();
  });

  it('图直接当立绘：登记成上传的基础立绘，锁定', async () => {
    const { client, engine } = await boot(true);
    const file = path.join(tmp, 'lily.png');
    await writeFile(file, cardPng(cardJson().data));
    const { r } = await importOne(client, { files: [file], structure: 'raw', image: 'sprite' });
    // 手动建的世界还没有画风，素材不排队：立绘照样登记好
    const index = await engine.worlds.readAssetIndex(r.worldId);
    const rec = index.slots[`sprite/${r.characterIds[0]}/neutral`];
    expect(rec).toMatchObject({ source: 'uploaded', locked: true });
    expect((await stat(engine.worlds.assetPath(r.worldId, rec?.file ?? ''))).isFile()).toBe(true);
    // 纯色的图抠不出人：留着原图，标成要看一下
    expect(rec?.review).toBeTruthy();
    // 还没有画风也能用：素材页、舞台上都有这张立绘（别的素材等有了画风再画）
    const v = await client.call('assetsView', { worldId: r.worldId });
    expect(v.slots.map((x) => x.id)).toEqual([`sprite/${r.characterIds[0]}/neutral`]);
    expect(v.slots[0]).toMatchObject({ source: 'uploaded', locked: true });
    const summary = (await client.call('listWorlds')).find((x) => x.id === r.worldId);
    expect(summary?.cast.find((c) => c.id === r.characterIds[0])?.sprite).toBe(rec?.file);
    const w = await client.call('getWorld', { id: r.worldId });
    expect(w.characters.find((c) => c.id === r.characterIds[0])?.appearance.referenceImage).toBeUndefined();
  });

  it('CharX：zip 里的 card.json 和内嵌的图', async () => {
    const { client } = await boot();
    const file = path.join(tmp, 'lily.charx');
    const zip = await ZipWriter.create(file);
    const v3 = buildCardV3(CardData.parse({ ...cardJson().data, assets: [{ type: 'icon', uri: 'embeded://assets/icon/images/main.png', name: 'main', ext: 'png' }] }));
    await zip.add('card.json', Buffer.from(JSON.stringify(v3)));
    await zip.add('assets/icon/images/main.png', encodeRgbaPng({ width: 2, height: 2, data: new Uint8Array(16).fill(90) }));
    await zip.close();
    const info = await client.call('inspectCardFile', { file });
    expect(info).toMatchObject({ kind: 'card', format: 'charx', spec: 'chara_card_v3', name: '林檎' });
    expect(info.kind === 'card' && info.image).toBeTruthy();
  });

  it('加进已有世界：内嵌世界书只在这个角色在场时带上，重复的条目跳过', async () => {
    const { client } = await boot();
    const first = await writeJson('lily.json', cardJson());
    const { r: made } = await importOne(client, { files: [first], userName: '阿明', structure: 'raw' });
    const second = await writeJson('rin.json', cardJson({ name: '凛', description: '{{char}}是灯塔看守。', first_mes: '', alternate_greetings: [] }));
    const { r } = await importOne(client, { files: [second], worldId: made.worldId, structure: 'raw' });
    expect(r.created).toBe(false);
    // 两条和林檎带来的完全一样：都跳过
    expect(r).toMatchObject({ lore: 0, skipped: 2 });
    const w = await client.call('getWorld', { id: made.worldId });
    const rin = w.characters.find((c) => c.id === r.characterIds[0]);
    expect(rin?.name).toBe('凛');
    // 卡片的场景写成这个角色现在的处境
    expect(rin?.background).toContain('现在的处境：下雨的夜里，阿明走进了老图书馆。');

    const third = await writeJson('sora.json', cardJson({ name: '空', character_book: { entries: [{ keys: ['灯塔'], content: '灯塔在北边。', comment: '灯塔', enabled: true, insertion_order: 1 }] } }));
    const { r: r3 } = await importOne(client, { files: [third], worldId: made.worldId, structure: 'raw' });
    expect(r3.lore).toBe(1);
    const w3 = await client.call('getWorld', { id: made.worldId });
    expect(w3.lore.find((e) => e.title === '灯塔')?.scope).toBe(`character:${r3.characterIds[0]}`);
  });

  it('单独的世界书并进设定集；只有世界书时要先选世界', async () => {
    const { client } = await boot();
    const card = await writeJson('lily.json', cardJson());
    const { r } = await importOne(client, { files: [card], structure: 'raw' });
    const book = await writeJson('world.json', {
      name: '雾港',
      entries: {
        '0': { uid: 0, key: ['钟楼'], keysecondary: [], comment: '钟楼', content: '钟楼每到午夜会响。', order: 100, disable: false, selectiveLogic: 0, caseSensitive: null, matchWholeWords: true, constant: false, selective: true, depth: 2, group: '地标' },
      },
    });
    const info = await client.call('inspectCardFile', { file: book });
    expect(info).toMatchObject({ kind: 'lorebook', name: '雾港', entries: 1, titles: ['钟楼'] });

    const a = await client.call('importLorebook', { worldId: r.worldId, file: book });
    expect(a).toMatchObject({ added: 1, skipped: 0 });
    expect(a.world.lore.find((e) => e.title === '钟楼')).toMatchObject({ wholeWord: true, scope: 'global', priority: 100 });
    const again = await client.call('importLorebook', { worldId: r.worldId, file: book });
    expect(again).toMatchObject({ added: 0, skipped: 1 });

    await expect(importOne(client, { files: [book] })).rejects.toThrow('只有世界书');
  });

  it('看不懂的文件说清楚', async () => {
    const { client } = await boot();
    const txt = path.join(tmp, 'note.txt');
    await writeFile(txt, '这不是卡片');
    await expect(client.call('inspectCardFile', { file: txt })).rejects.toThrow('看不懂这个文件');
    const notCard = await writeJson('x.json', { hello: 1 });
    await expect(client.call('inspectCardFile', { file: notCard })).rejects.toThrow('不是角色卡');
  });
});

describe('导出角色卡', () => {
  async function imported(model = false) {
    const env = await boot(model);
    const file = await writeJson('lily.json', cardJson());
    const { r } = await importOne(env.client, { files: [file], userName: '阿明', structure: 'raw' });
    return { ...env, worldId: r.worldId, lilyId: r.characterIds[0] as string };
  }

  it('没改过的字段用卡片原文，看不懂的字段还原；PNG 里 V2、V3 两个块都有', async () => {
    const { client, worldId, lilyId } = await imported();
    const out = await client.stream('exportCard', { worldId, characterId: lilyId, file: path.join(tmp, 'out') }, () => {});
    expect(out.file).toMatch(/out\.png$/);
    const png = await readFile(out.file);
    const card = readPngCard(png);
    expect(card.spec).toBe('chara_card_v3');
    expect(card.data.name).toBe('林檎');
    expect(card.data.description).toBe(ORIGINAL_DESCRIPTION);
    expect(card.data.personality).toBe('温柔，固执，好奇');
    expect(card.data.first_mes).toBe('*林檎从柜台后抬起头。*「啊，{{user}}，你都淋湿了。」');
    expect(card.data.extensions.talkativeness).toBe('0.5');
    expect(card.data.system_prompt).toBe('你是林檎。');
    const book = card.data.character_book as { entries: Record<string, unknown>[] };
    expect(book.entries).toHaveLength(2);
    const night = book.entries.find((e) => (e.keys as string[]).includes('港口'));
    expect(night).toMatchObject({ enabled: false, secondary_keys: ['夜'] });
    expect((night?.extensions as Record<string, unknown>).probability).toBe(50);
    expect((night?.extensions as Record<string, unknown>).selectiveLogic).toBe(3);
    // V2 块也在（老版本 SillyTavern 读这个）
    const text = cardTextFromPng(png);
    expect(text).toBeTruthy();
  });

  it('改过的字段按结构化写；JSON 格式；不带设定', async () => {
    const { client, worldId, lilyId } = await imported();
    const w = await client.call('getWorld', { id: worldId });
    const lily = w.characters.find((c) => c.id === lilyId);
    if (!lily) throw new Error('没有林檎');
    await client.call('saveWorldPart', {
      worldId,
      part: 'character',
      base: w.revs[`character:${lilyId}`],
      data: { ...lily, personality: { ...lily.personality, traits: ['温柔', '倔强'] } },
    });
    const out = await client.stream('exportCard', { worldId, characterId: lilyId, file: path.join(tmp, 'lily.json'), format: 'json', lore: 'none' }, () => {});
    const card = parseCardJson(await readFile(out.file, 'utf8'));
    expect(card.data.personality).toContain('倔强');
    expect(card.data.description).toBe(ORIGINAL_DESCRIPTION);
    expect(card.data.character_book).toBeUndefined();
  });

  it('没有开场白时可以让 AI 写一段', async () => {
    const env = await boot(true);
    const file = await writeJson('rin.json', cardJson({ name: '凛', first_mes: '', alternate_greetings: [] }));
    const { r } = await importOne(env.client, { files: [file], structure: 'raw' });
    const id = r.characterIds[0] as string;
    const plain = await env.client.stream('exportCard', { worldId: r.worldId, characterId: id, file: path.join(tmp, 'a.json'), format: 'json' }, () => {});
    expect(parseCardJson(await readFile(plain.file, 'utf8')).data.first_mes).toBe('');
    const ai = await env.client.stream('exportCard', { worldId: r.worldId, characterId: id, file: path.join(tmp, 'b.json'), format: 'json', greeting: true }, () => {});
    expect(parseCardJson(await readFile(ai.file, 'utf8')).data.first_mes.trim()).not.toBe('');
  });

  it('设定集导出成世界书，所有角色卡打成 zip', async () => {
    const { client, worldId } = await imported();
    const book = await writeJson('world.json', { entries: { '0': { uid: 0, key: ['钟楼'], comment: '钟楼', content: '钟楼每到午夜会响。', order: 100 } } });
    await client.call('importLorebook', { worldId, file: book });

    const lb = await client.call('exportLorebook', { worldId, file: path.join(tmp, 'book') });
    expect(lb).toMatchObject({ entries: 3 });
    const parsed = parseLorebookJson(await readFile(lb.file, 'utf8'));
    expect(parsed.entries.map((e) => e.keys[0])).toEqual(['图书馆', '港口', '钟楼']);
    expect(parsed.entries[1]).toMatchObject({ secondaryKeys: ['夜'], logic: 3, enabled: false });

    const all = await client.call('exportCards', { worldId, file: path.join(tmp, 'cards') });
    expect(all.cards).toBe(1);
    const z = await ZipReader.open(all.file);
    try {
      const names = z.entries.map((e) => e.name).sort();
      expect(names).toEqual(['林檎.lorebook.json', '林檎.png']);
      const png = z.entries.find((e) => e.name === '林檎.png');
      if (!png) throw new Error('没有卡');
      const card = readPngCard(await z.read(png));
      // 每张卡只带这个角色自己的设定
      expect((card.data.character_book as { entries: unknown[] }).entries).toHaveLength(2);
    } finally {
      await z.close();
    }
  });
});

describe('剧情设置（23.8）', () => {
  it('全局一份，每个世界可以另设，null 清掉', async () => {
    const { client } = await boot();
    await client.call('saveStorySettings', { settings: { loreScanDepth: 8 } });
    expect((await client.call('getSettings')).story).toEqual({ loreScanDepth: 8, loreRecursion: false, proseSamples: 2, speechExamples: 5 });
    await client.call('saveCompatSettings', { settings: { exportFormat: 'json', creator: '我' } });
    expect((await client.call('getSettings')).compat).toMatchObject({ exportFormat: 'json', creator: '我', structure: 'ai' });

    const file = await writeJson('lily.json', cardJson());
    const { r } = await importOne(client, { files: [file], structure: 'raw' });
    let w = await client.call('saveWorldSettings', { worldId: r.worldId, story: { loreRecursion: true } });
    expect(w.story).toEqual({ loreScanDepth: 8, loreRecursion: true, proseSamples: 2, speechExamples: 5 });
    expect(w.storyOverride).toEqual({ loreRecursion: true });
    w = await client.call('saveWorldSettings', { worldId: r.worldId, story: { loreScanDepth: 2 } });
    expect(w.storyOverride).toEqual({ loreRecursion: true, loreScanDepth: 2 });
    w = await client.call('saveWorldSettings', { worldId: r.worldId, story: null });
    expect(w.storyOverride).toEqual({});
    expect(w.story).toEqual({ loreScanDepth: 8, loreRecursion: false, proseSamples: 2, speechExamples: 5 });
    // 文风例段、台词例句也能另设
    w = await client.call('saveWorldSettings', { worldId: r.worldId, story: { proseSamples: 0, speechExamples: 9 } });
    expect(w.story).toMatchObject({ proseSamples: 0, speechExamples: 9 });
  });
});
