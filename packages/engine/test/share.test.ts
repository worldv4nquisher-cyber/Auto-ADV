import { mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { type MockServer, startMockServer } from '@auto-adv/providers/testing';
import { AssetIndex, ExportManifest } from '@auto-adv/schema';
import { afterEach, describe, expect, it } from 'vitest';
import { createPortPair, Engine, type EngineContract, MemorySecretStore, RpcClient, serveRpc } from '../src/index.ts';
import { classifyFile, safeRel, stripAssetIndex } from '../src/world/package.ts';
import { ZipReader, ZipWriter } from '../src/world/zip.ts';

/** M5 第 6 步：.advworld 导出导入（20.9）。 */

let tmp: string;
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

async function newTmp() {
  tmp = await mkdtemp(path.join(os.tmpdir(), 'auto-adv-share-'));
  return tmp;
}

/** 一台"电脑"：自己的数据目录。media 为 true 时配好图像、音乐、语音职责。 */
async function machine(name: string, media = false) {
  const dataDir = path.join(tmp, name);
  const engine = new Engine({ dataDir, secrets: new MemorySecretStore(), callLogFile: ':memory:', assetRetryBaseMs: 1 });
  const [a, b] = createPortPair();
  serveRpc(a, engine.handlers());
  const client = new RpcClient<EngineContract>(b);
  engines.push({ engine, client });
  if (media) {
    server ??= await startMockServer({ chunkDelayMs: 0 });
    const ep = await client.call('saveEndpoint', { name: '模拟服务', baseURL: server.baseURL, models: ['mock-chat'], currency: 'CNY', pricing: {} });
    await client.call('setRole', { role: 'default', route: { endpointId: ep.id, model: 'mock-chat' } });
    await client.call('setMediaRole', { role: 'image', route: { endpointId: ep.id, model: 'mock-image', api: 'openai' } });
    await client.call('setMediaRole', { role: 'music', route: { endpointId: ep.id, model: 'mock-music', api: 'minimax' } });
    await client.call('setMediaRole', { role: 'voice', route: { endpointId: ep.id, model: 'mock-speech', api: 'minimax' } });
  }
  return { client, dataDir, worldsDir: path.join(dataDir, 'worlds') };
}

async function idle(client: RpcClient<EngineContract>, worldId: string) {
  for (let i = 0; i < 400; i++) {
    const v = await client.call('assetsView', { worldId });
    if (!v.state.working && v.counts.running === 0 && i > 3) return v;
    await new Promise((r) => setTimeout(r, 20));
  }
  throw new Error('素材一直没画完');
}

/** 在 A 上做一个什么都有的世界：图、BGM、念过一句、一个周目（去过一幕）、改过一次世界观（有历史版本）。 */
async function richWorld() {
  await newTmp();
  const a = await machine('a', true);
  const s = await a.client.stream('createWorld', { seed: '雾中的灯塔', preset: 'mystery', options: { cast: { count: 2 } } }, () => {});
  const worldId = s.id;
  await idle(a.client, worldId);
  const w = await a.client.call('getWorld', { id: worldId });
  const ch = w.characters.find((c) => c.role !== 'protagonist');
  await a.client.call('voiceLine', { worldId, line: { speaker: { characterId: ch?.id ?? '', name: ch?.name ?? '' }, kind: 'say', text: '雾又起来了。' } });
  const v = await a.client.call('startPlaythrough', { worldId, mode: 'adv' });
  await a.client.stream('advNext', { worldId, playthroughId: v.playthrough.id }, () => {});
  await a.client.call('saveWorldPart', { worldId, part: 'worldview', base: w.revs.worldview ?? null, data: '雾港的世界观（改过一次）' });
  return { a, worldId, world: await a.client.call('getWorld', { id: worldId }) };
}

async function entries(file: string): Promise<string[]> {
  const z = await ZipReader.open(file);
  try {
    return z.entries.map((e) => e.name).sort();
  } finally {
    await z.close();
  }
}

/** 照着一个包另做一个：改 / 删 / 加文件（测坏包用）。 */
async function rewrite(src: string, dest: string, edit: (files: Map<string, Buffer>) => void) {
  const z = await ZipReader.open(src);
  const files = new Map<string, Buffer>();
  for (const e of z.entries) files.set(e.name, await z.read(e));
  await z.close();
  edit(files);
  const w = await ZipWriter.create(dest);
  for (const [name, data] of files) await w.add(name, data);
  await w.close();
}

/** 改 zip 目录里某一项的字段（测符号链接、加密、压缩炸弹）。 */
async function patchCentral(file: string, name: string, fn: (b: Buffer, at: number) => void) {
  const b = await readFile(file);
  const nameBytes = Buffer.from(name, 'utf8');
  for (let i = 0; i + 46 < b.length; i++) {
    if (b.readUInt32LE(i) === 0x02014b50 && b.readUInt16LE(i + 28) === nameBytes.length && b.subarray(i + 46, i + 46 + nameBytes.length).equals(nameBytes)) {
      fn(b, i);
      await writeFile(file, b);
      return;
    }
  }
  throw new Error(`zip 里没有 ${name}`);
}

describe('zip 读写', () => {
  it('写进去的原样读出来：能压的压，压不小的原样存，中文名、空文件都行', async () => {
    await newTmp();
    const file = path.join(tmp, 'a.zip');
    const text = Buffer.from('雾港的灯塔。'.repeat(500));
    const noise = Buffer.from(Array.from({ length: 4096 }, (_, i) => (i * 2654435761) >>> 24));
    const w = await ZipWriter.create(file);
    await w.add('characters/char_01/character.json', text);
    await w.add('assets/bg/雾港.png', noise, { compress: false });
    await w.add('empty.md', Buffer.alloc(0));
    await expect(w.add('empty.md', Buffer.alloc(1))).rejects.toThrow('重复');
    await w.close();
    const z = await ZipReader.open(file);
    expect(z.entries.map((e) => [e.name, e.method])).toEqual([
      ['characters/char_01/character.json', 8],
      ['assets/bg/雾港.png', 0],
      ['empty.md', 0],
    ]);
    expect((z.entries[0]?.compressedSize ?? 0) < text.length).toBe(true);
    expect((await z.read(z.entries[0] as never)).equals(text)).toBe(true);
    expect((await z.read(z.entries[1] as never)).equals(noise)).toBe(true);
    expect((await z.read(z.entries[2] as never)).length).toBe(0);
    await z.close();
  });

  it('坏的 zip：不是 zip、校验和不对、解压出来比写的大', async () => {
    await newTmp();
    const bad = path.join(tmp, 'bad.zip');
    await writeFile(bad, 'not a zip at all, just some text that is long enough');
    await expect(ZipReader.open(bad)).rejects.toThrow('不是 zip');

    const file = path.join(tmp, 'a.zip');
    const w = await ZipWriter.create(file);
    await w.add('a.json', Buffer.from('x'.repeat(10_000)));
    await w.close();
    // 目录里把大小写小：解压出来超过了，算坏文件（压缩炸弹）
    await patchCentral(file, 'a.json', (b, at) => b.writeUInt32LE(100, at + 24));
    let z = await ZipReader.open(file);
    await expect(z.read(z.entries[0] as never)).rejects.toThrow('解压失败');
    await z.close();
    await patchCentral(file, 'a.json', (b, at) => {
      b.writeUInt32LE(10_000, at + 24);
      b.writeUInt32LE(12345, at + 16);
    });
    z = await ZipReader.open(file);
    await expect(z.read(z.entries[0] as never)).rejects.toThrow('校验和不对');
    await z.close();
  });
});

describe('哪些文件算世界的', () => {
  it('按路径分：内容、图片、BGM、语音缓存、周目数据库、历史版本；别的不要', () => {
    expect(classifyFile('world.json')).toBe('world');
    expect(classifyFile('characters/char_01/character.json')).toBe('world');
    expect(classifyFile('plot/scenes/sc_01.adv')).toBe('world');
    expect(classifyFile('assets/sprite/char_01/neutral-abc.png')).toBe('images');
    expect(classifyFile('assets/uploads/bg-loc_01-abc.jpg')).toBe('images');
    expect(classifyFile('assets/bgm/theme-abc.wav')).toBe('bgm');
    expect(classifyFile('assets/uploads/bgm-theme-abc.mp3')).toBe('bgm');
    expect(classifyFile('assets/voice/abc.wav')).toBe('voice');
    expect(classifyFile('playthroughs/play.db')).toBe('db');
    expect(classifyFile('.history/setting/worldview.md/20261129T120000000Z-edit.md')).toBe('history');
    expect(classifyFile('.history/world.json/20261129T120000000Z-edit.json')).toBeNull();
    expect(classifyFile('.history/setting/worldview.md/evil.sh')).toBeNull();
    expect(classifyFile('playthroughs/play.db-wal')).toBeNull();
    expect(classifyFile('characters/Char/character.json')).toBeNull();
    expect(classifyFile('assets/bg/run.exe')).toBeNull();
    expect(classifyFile('notes.txt')).toBeNull();
  });

  it('不安全的路径', () => {
    expect(safeRel('characters/char_01/character.json')).toBe('characters/char_01/character.json');
    for (const bad of ['../evil.json', 'a/../../b', '/etc/passwd', 'C:/Windows/x', 'a\\b', 'a//b', 'con/x.json', 'a/nul.json', 'a/b.', './a']) {
      expect(safeRel(bad), bad).toBeNull();
    }
  });

  it('没带的素材从登记里去掉，只留改过的提示词', () => {
    const index = AssetIndex.parse({
      slots: {
        'bg/loc_01': { id: 'bg/loc_01', file: 'assets/bg/a.png', prompt: '我改的', locked: true, history: [{ file: 'assets/bg/old.png', at: 'x' }] },
        'bgm/theme': { id: 'bgm/theme', file: 'assets/bgm/t.wav', source: 'generated' },
      },
    });
    const out = stripAssetIndex(index, (f) => f.startsWith('assets/bgm/'));
    expect(out.slots['bg/loc_01']).toEqual({ id: 'bg/loc_01', prompt: '我改的', locked: false, variant: 0, requested: false, history: [] });
    expect(out.slots['bgm/theme']?.file).toBe('assets/bgm/t.wav');
  });
});

describe('导出（20.9）', () => {
  it('默认带世界、图片、BGM；不带语音缓存、周目、历史版本；export.json 记下每个文件的哈希', async () => {
    const { a, worldId } = await richWorld();
    const file = path.join(tmp, '雾港');
    const r = await a.client.call('exportWorld', { worldId, file });
    expect(r.file).toBe(`${file}.advworld`);
    const names = await entries(r.file);
    expect(names).toContain('world.json');
    expect(names).toContain('export.json');
    expect(names.some((n) => n.startsWith('assets/bg/'))).toBe(true);
    expect(names.some((n) => n.startsWith('assets/sprite/'))).toBe(true);
    expect(names.some((n) => n.startsWith('assets/bgm/'))).toBe(true);
    expect(names.some((n) => n.startsWith('assets/voice/'))).toBe(false);
    expect(names.some((n) => n.startsWith('playthroughs/'))).toBe(false);
    expect(names.some((n) => n.startsWith('.history/'))).toBe(false);
    expect(r.files).toBe(names.length - 1);
    const z = await ZipReader.open(r.file);
    const manifest = ExportManifest.parse(JSON.parse((await z.read(z.entries.find((e) => e.name === 'export.json') as never)).toString('utf8')));
    await z.close();
    expect(manifest).toMatchObject({ format: 'auto-adv-world', version: 1, world: { id: worldId }, parts: { images: true, voice: false } });
    expect(Object.keys(manifest.files).sort()).toEqual(names.filter((n) => n !== 'export.json'));
    // 应用设置、密钥不在包里
    expect(names.some((n) => /settings\.json$|secrets/.test(n) && n !== 'assets/settings.json')).toBe(false);
  });

  it('全带：周目数据库是另做的一份（不带试玩），历史版本、语音缓存都在；不带图片时登记里也没有图', async () => {
    const { a, worldId } = await richWorld();
    const all = await a.client.call('exportWorld', {
      worldId,
      file: path.join(tmp, 'all.advworld'),
      parts: { voice: true, playthroughs: true, progress: true, history: true },
    });
    const names = await entries(all.file);
    expect(names).toContain('playthroughs/play.db');
    expect(names).not.toContain('playthroughs/play.db-wal');
    expect(names.some((n) => n.startsWith('assets/voice/'))).toBe(true);
    expect(names.some((n) => n.startsWith('.history/setting/worldview.md/'))).toBe(true);

    const bare = await a.client.call('exportWorld', { worldId, file: path.join(tmp, 'bare.advworld'), parts: { images: false, bgm: false }, remember: true });
    const bareNames = await entries(bare.file);
    expect(bareNames.some((n) => n.startsWith('assets/') && !n.endsWith('.json'))).toBe(false);
    const z = await ZipReader.open(bare.file);
    const index = AssetIndex.parse(JSON.parse((await z.read(z.entries.find((e) => e.name === 'assets/index.json') as never)).toString('utf8')));
    await z.close();
    expect(Object.values(index.slots).every((s) => !s.file)).toBe(true);
    // 记住了这次的选择
    expect((await a.client.call('getSettings')).share.export).toMatchObject({ images: false, bgm: false, voice: false });
  });
});

describe('导入（20.9）', () => {
  it('换一台电脑导入：角色、剧情、素材、周目都在，直接能玩', async () => {
    const { a, worldId, world } = await richWorld();
    const { file } = await a.client.call('exportWorld', { worldId, file: path.join(tmp, 'w.advworld'), parts: { playthroughs: true, progress: true } });
    const b = await machine('b');
    const info = await b.client.call('inspectWorldPackage', { path: file });
    expect(info).toMatchObject({ id: worldId, title: world.manifest.title, exists: null, fanfic: false, parts: { images: true, bgm: true, voice: false, playthroughs: true } });
    const r = await b.client.call('importWorldPackage', { path: file });
    expect(r).toMatchObject({ problems: [], replaced: false });
    expect(r.world.id).toBe(worldId);
    const got = await b.client.call('getWorld', { id: worldId });
    expect(got.characters.map((c) => c.name)).toEqual(world.characters.map((c) => c.name));
    expect(got.worldview).toBe(world.worldview);
    expect(got.graph?.scenes.length).toBe(world.graph?.scenes.length);
    const view = await b.client.call('assetsView', { worldId });
    expect(view.slots.filter((s) => s.kind === 'background' && s.status === 'done').length).toBeGreaterThan(0);
    const pts = await b.client.call('listPlaythroughs', { worldId });
    expect(pts.length).toBe(1);
    expect((await b.client.call('worldProgress', { worldId }))?.scenes.visited).toBeGreaterThan(0);
    // 接着玩
    const v = await b.client.call('startPlaythrough', { worldId, mode: 'adv' });
    expect(v.adv?.scene?.id).toBeTruthy();
  });

  it('已经有这个世界：先要选；另存为新世界换新 id；覆盖时改之前的内容进历史，包里没带的周目、图片留着原来的', async () => {
    const { a, worldId, world } = await richWorld();
    const { file } = await a.client.call('exportWorld', { worldId, file: path.join(tmp, 'w.advworld'), parts: { images: false } });
    expect((await a.client.call('inspectWorldPackage', { path: file })).exists).toEqual({ title: world.manifest.title });
    await expect(a.client.call('importWorldPackage', { path: file })).rejects.toThrow('另存为新世界，还是覆盖原来的');

    const copy = await a.client.call('importWorldPackage', { path: file, conflict: 'new' });
    expect(copy.world.id).toBe(`${worldId}_2`);
    expect(copy.world.title).toBe(`${world.manifest.title}（2）`);
    const named = await a.client.call('importWorldPackage', { path: file, conflict: 'new', title: '  雾港·另一份  ' });
    expect(named.world).toMatchObject({ id: `${worldId}_3`, title: '雾港·另一份' });
    // 设置成"另存为新世界"：不用再说
    await a.client.call('saveShareSettings', { settings: { conflict: 'new' } });
    expect((await a.client.call('importWorldPackage', { path: file })).world.id).toBe(`${worldId}_4`);
    await a.client.call('saveShareSettings', { settings: { conflict: 'ask' } });
    expect((await a.client.call('listWorlds')).length).toBe(4);

    // 本地又改了世界观，再用包覆盖回去
    const cur = await a.client.call('getWorld', { id: worldId });
    await a.client.call('saveWorldPart', { worldId, part: 'worldview', base: cur.revs.worldview ?? null, data: '本地后来又改的世界观' });
    const bgBefore = (await a.client.call('assetsView', { worldId })).slots.filter((s) => s.kind === 'background' && s.status === 'done').length;
    const over = await a.client.call('importWorldPackage', { path: file, conflict: 'overwrite' });
    expect(over.replaced).toBe(true);
    expect(over.world.id).toBe(worldId);
    const after = await a.client.call('getWorld', { id: worldId });
    expect(after.worldview).toBe(world.worldview);
    const hist = await a.client.call('worldHistory', { worldId, key: 'worldview' });
    expect(hist[0]?.reason).toBe('import');
    expect(await a.client.call('worldHistoryRead', { worldId, key: 'worldview', name: hist[0]?.name ?? '' })).toMatchObject({ text: expect.stringContaining('本地后来又改的世界观') });
    // 包里没带周目和图片：原来的留着
    expect((await a.client.call('listPlaythroughs', { worldId })).length).toBe(1);
    const view = await a.client.call('assetsView', { worldId });
    expect(view.slots.filter((s) => s.kind === 'background' && s.status === 'done').length).toBe(bgBefore);
    // 临时目录收拾干净了
    expect((await readdir(a.worldsDir)).filter((n) => n.startsWith('.')).length).toBe(0);
  });

  it('本地曲库的文件夹不带出去；覆盖导入时留着这台电脑上原来的', async () => {
    const { a, worldId } = await richWorld();
    const dir = path.join(tmp, 'someone', 'Music');
    await a.client.call('saveWorldAssetSettings', { worldId, patch: { bgm: { libraryDir: dir, volume: 40 } } });
    const { file } = await a.client.call('exportWorld', { worldId, file: path.join(tmp, 'w.advworld') });
    const z = await ZipReader.open(file);
    const e = z.entries.find((x) => x.name === 'assets/settings.json');
    const text = e ? (await z.read(e)).toString('utf8') : '';
    await z.close();
    expect(text).toContain('"volume": 40');
    expect(text).not.toContain('libraryDir');
    expect(text).not.toContain('someone');

    // 另一台电脑导入：没有本地曲库
    const b = await machine('b');
    const got = await b.client.call('importWorldPackage', { path: file });
    expect((await b.client.call('assetsView', { worldId: got.world.id })).settings.world.bgm).toEqual({ volume: 40 });
    // 自己覆盖回去：本地曲库还是原来的
    await a.client.call('importWorldPackage', { path: file, conflict: 'overwrite' });
    expect((await a.client.call('assetsView', { worldId })).settings.world.bgm).toEqual({ volume: 40, libraryDir: dir });
  });

  it('包里校验不过的文件列出来、不导入，其余照样导入；世界格式里没有的文件不解压', async () => {
    const { a, worldId, world } = await richWorld();
    const { file } = await a.client.call('exportWorld', { worldId, file: path.join(tmp, 'w.advworld') });
    const bad = path.join(tmp, 'bad.advworld');
    const victim = world.characters.find((c) => c.role !== 'protagonist')?.id as string;
    await rewrite(file, bad, (files) => {
      files.set(`characters/${victim}/character.json`, Buffer.from('{"id": 3}'));
      const bg = [...files.keys()].find((n) => n.startsWith('assets/bg/')) as string;
      files.set(bg, Buffer.from('not a png'));
      files.set('notes.txt', Buffer.from('hi'));
      files.set('__MACOSX/._world.json', Buffer.from('junk'));
      files.set('run.exe', Buffer.from('MZ'));
    });
    const b = await machine('b');
    const info = await b.client.call('inspectWorldPackage', { path: bad });
    expect(info.skipped.sort()).toEqual(['__MACOSX/._world.json', 'notes.txt', 'run.exe']);
    const r = await b.client.call('importWorldPackage', { path: bad });
    expect(r.problems.some((p) => p.startsWith(`characters/${victim}/character.json：格式不对`))).toBe(true);
    expect(r.problems.some((p) => p.startsWith('assets/bg/') && p.includes('不是图片'))).toBe(true);
    // 改过的文件和导出时的哈希对不上
    expect(r.problems.some((p) => p.includes('和导出时不一样'))).toBe(true);
    const got = await b.client.call('getWorld', { id: worldId });
    expect(got.characters.some((c) => c.id === victim)).toBe(false);
    expect(got.characters.length).toBe(world.characters.length - 1);
    expect(await stat(path.join(b.worldsDir, worldId, 'notes.txt')).catch(() => null)).toBeNull();
  });

  it('自己压缩的世界文件夹（没有 export.json、外面套一层文件夹）也能导入', async () => {
    const { a, worldId } = await richWorld();
    const { file } = await a.client.call('exportWorld', { worldId, file: path.join(tmp, 'w.advworld'), parts: { images: false, bgm: false } });
    const zipped = path.join(tmp, 'folder.zip');
    await rewrite(file, zipped, (files) => {
      const all = [...files];
      files.clear();
      for (const [n, d] of all) if (n !== 'export.json') files.set(`my-world/${n}`, d);
    });
    const b = await machine('b');
    const info = await b.client.call('inspectWorldPackage', { path: zipped });
    expect(info).toMatchObject({ id: worldId, appVersion: null, skipped: [] });
    const r = await b.client.call('importWorldPackage', { path: zipped });
    expect(r.problems).toEqual([]);
  });

  it('不安全的包整个拒绝：路径穿越、绝对路径、符号链接、加密、太大、文件太多、不是世界包', async () => {
    const { a, worldId } = await richWorld();
    const { file } = await a.client.call('exportWorld', { worldId, file: path.join(tmp, 'w.advworld'), parts: { images: false, bgm: false } });
    const b = await machine('b');
    const attempt = async (name: string, edit: (files: Map<string, Buffer>) => void, patch?: (f: string) => Promise<void>) => {
      const out = path.join(tmp, `${name}.advworld`);
      await rewrite(file, out, edit);
      if (patch) await patch(out);
      return b.client.call('importWorldPackage', { path: out });
    };
    await expect(attempt('slip', (f) => f.set('../../evil.json', Buffer.from('{}')))).rejects.toThrow('不安全的路径');
    await expect(attempt('abs', (f) => f.set('/tmp/evil.json', Buffer.from('{}')))).rejects.toThrow('不安全的路径');
    await expect(attempt('win', (f) => f.set('C:/evil.json', Buffer.from('{}')))).rejects.toThrow('不安全的路径');
    await expect(
      attempt(
        'link',
        (f) => f.set('assets/link.png', Buffer.from('/etc/passwd')),
        (out) => patchCentral(out, 'assets/link.png', (buf, at) => buf.writeUInt32LE((0o120777 << 16) >>> 0, at + 38)),
      ),
    ).rejects.toThrow('符号链接');
    await expect(
      attempt('enc', () => {}, (out) => patchCentral(out, 'world.json', (buf, at) => buf.writeUInt16LE(buf.readUInt16LE(at + 8) | 1, at + 8))),
    ).rejects.toThrow('加密');
    await expect(attempt('noworld', (f) => f.delete('world.json'))).rejects.toThrow('没有 world.json');
    await expect(attempt('badworld', (f) => f.set('world.json', Buffer.from('{"formatVersion": 999}')))).rejects.toThrow('更新版本');
    await b.client.call('saveShareSettings', { settings: { maxImportFiles: 100 } });
    await expect(
      attempt('many', (f) => {
        for (let i = 0; i < 120; i++) f.set(`setting/lore/x${i}.json`, Buffer.from('{}'));
      }),
    ).rejects.toThrow('文件太多');
    await b.client.call('saveShareSettings', { settings: { maxImportFiles: 20_000, maxImportMB: 1 } });
    await expect(attempt('big', (f) => f.set('assets/bg/huge.png', Buffer.alloc(2 * 1024 * 1024)))).rejects.toThrow('太大');
    // 什么都没导入进来
    expect(await b.client.call('listWorlds')).toEqual([]);
    expect((await readdir(b.worldsDir).catch(() => [])).length).toBe(0);
  });
});
