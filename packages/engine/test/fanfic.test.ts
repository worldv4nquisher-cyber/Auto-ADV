import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { type MockServer, startMockServer } from '@auto-adv/providers/testing';
import type { FanficInfo, FanficPoint, SourceIndex } from '@auto-adv/schema';
import { afterEach, describe, expect, it } from 'vitest';
import type { SourceReadView } from '../src/api.ts';
import { cutOf, momentOf } from '../src/fanfic/moment.ts';
import { createPortPair, Engine, type EngineContract, MemorySecretStore, RpcClient, serveRpc } from '../src/index.ts';
import { carryCanon, editCanon } from '../src/world/canon.ts';
import { ZipReader } from '../src/world/zip.ts';
import { renderFanfic } from '../src/world/render.ts';

/** M6 第 5 步：原作标注、切入方式、同人创世（23.4、23.5）。 */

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

async function boot() {
  tmp = await mkdtemp(path.join(os.tmpdir(), 'auto-adv-fanfic-'));
  const engine = new Engine({ dataDir: path.join(tmp, 'data'), secrets: new MemorySecretStore(), callLogFile: ':memory:', sourceRetryBaseMs: 1 });
  const [a, b] = createPortPair();
  serveRpc(a, engine.handlers());
  const client = new RpcClient<EngineContract>(b);
  engines.push({ engine, client });
  server = await startMockServer({ chunkDelayMs: 0 });
  const ep = await client.call('saveEndpoint', { name: '模拟服务', baseURL: server.baseURL, models: ['mock-chat'], currency: 'CNY', pricing: {} });
  await client.call('setRole', { role: 'default', route: { endpointId: ep.id, model: 'mock-chat' } });
  return { engine, client };
}

const FILLER = '雨水顺着屋檐滴下来，街上没有什么人，远处传来几声汽笛。';
const fill = (n: number) => Array.from({ length: n }, () => `　　${FILLER}`).join('\n\n');

/**
 * 五章：分块大小 2000 时两章一块。林夕第 3 章离开雾港；顾长风第 4 章、苏芷第 5 章才出场。
 * 第 3 章是"决定"的岔路口（模拟读块时写了"决定"的算岔路口）。
 */
function novel(): string {
  const lines = ['书名：雾港旧事', '作者：灯塔看守', ''];
  const ch = (title: string, body: string[]) => lines.push(title, '', ...body.map((b) => `　　${b}`), '', fill(36), '');
  ch('第1章 雾港', ['沈遥站在旧邮局的门口，看着远处的灯塔。', '沈遥说：「今晚的潮水来得早。」', '老周把最后一箱货搬上船。', '老周说：「别在外面待太久。」']);
  ch('第2章 旧信', ['沈遥在旧邮局找到一封旧信。', '林夕说：「这封信没有寄出去。」', '沈遥说：「那就由我们送过去。」', '老周说：「守灯会的事少打听。」']);
  ch('第3章 钟楼', ['林夕在钟楼上等了一夜。', '沈遥决定去灯塔看看。', '林夕离开了雾港。']);
  ch('第4章 码头', ['顾长风在码头修船。', '顾长风说：「守灯会的人又来了。」', '老周说：「随他们去吧。」']);
  ch('第5章 尾声', ['苏芷说：「灯塔又亮了！」', '沈遥说：「我们回来了。」', '苏芷在灯塔下等着。']);
  return lines.join('\n');
}

async function readNovel(client: RpcClient<EngineContract>): Promise<string> {
  const file = path.join(tmp, '雾港旧事.txt');
  await writeFile(file, novel());
  await client.call('saveSourceSettings', { settings: { chunkSize: 2000 } });
  const src = (await client.call('importSource', { files: [{ file }] })).summary;
  await client.call('startSourceRead', { sourceId: src.id });
  let v: SourceReadView | null = null;
  for (let i = 0; i < 500; i++) {
    v = await client.call('getSourceRead', { sourceId: src.id });
    if (v.state === 'idle') break;
    await new Promise((r) => setTimeout(r, 20));
  }
  if (v?.state !== 'idle') throw new Error('一直没读完');
  return src.id;
}

async function indexOf(client: RpcClient<EngineContract>, sourceId: string) {
  return client.call('getSourceIndex', { sourceId });
}

/** 分歧点：第几章的那件事之后（模拟读块时每章写一件事）。 */
async function pointAt(client: RpcClient<EngineContract>, sourceId: string, chapter: number, side: 'before' | 'after' = 'after'): Promise<FanficPoint> {
  const ix = await indexOf(client, sourceId);
  const e = ix.events.find((x) => x.text.includes(`第${chapter}章`));
  if (!e) throw new Error(`第${chapter}章没有事件`);
  return { event: e.id, side, text: e.text, chapter: e.chapter, chapterTitle: '', at: e.at };
}

const personId = async (client: RpcClient<EngineContract>, sourceId: string, name: string) => {
  const p = (await indexOf(client, sourceId)).people.find((x) => x.name === name);
  if (!p) throw new Error(`索引里没有${name}`);
  return p.id;
};

const requestsOf = (schema: string) => (server?.requests ?? []).filter((r) => new RegExp(`schema 名：${schema}(?!\\w)`).test(JSON.stringify(r)));
const userOf = (r: unknown) => {
  const msgs = (r as { messages: { role: string; content: string }[] }).messages;
  return msgs.filter((m) => m.role === 'user').map((m) => m.content).join('\n');
};

/** 包里的 JSON 文件：路径 → 内容。 */
async function unzipJson(file: string): Promise<Map<string, { speech?: { examples: string[] }; prose?: { samples: string[] } }>> {
  const z = await ZipReader.open(file);
  const out = new Map();
  for (const e of z.entries) if (e.name.endsWith('.json')) out.set(e.name, JSON.parse((await z.read(e)).toString('utf8')));
  await z.close();
  return out;
}

async function createFanfic(client: RpcClient<EngineContract>, sourceId: string, fanfic: Record<string, unknown>, options: Record<string, unknown> = {}) {
  const summary = await client.stream('createWorld', { seed: '', options, fanfic: { sourceId, ...fanfic } as never }, () => {});
  return client.call('getWorld', { id: summary.id });
}

describe('分歧点那一刻（23.5）', () => {
  it('分歧点之后才出场的人不算；分歧点所在那一块里，只算分歧点之前出场过的人', async () => {
    const { client } = await boot();
    const sourceId = await readNovel(client);
    const after2 = await client.call('getSourceMoment', { sourceId, entry: 'whatif', point: await pointAt(client, sourceId, 2) });
    expect(after2.people.map((p) => p.name).sort()).toEqual(['林夕', '沈遥', '老周'].sort());
    expect(after2.people.find((p) => p.name === '林夕')?.gone).toBe('');
    // 出场几章按原文数：林夕和第 1 章在同一块里读的，但只在第 2 章出现
    expect(Object.fromEntries(after2.people.map((p) => [p.name, p.presence]))).toEqual({ 沈遥: 2, 老周: 2, 林夕: 1 });
    expect(after2.defaults).toHaveLength(3);
    expect(after2.event?.text).toContain('第2章');
    expect(after2.chapter?.title).toBe('第2章 旧信');
    expect(after2.chaptersBefore).toBe(2);
    expect(after2.memory).toBe(false);

    // 第 3 章之后：林夕已经离开了雾港；第 4 章的顾长风和同一块里只在第 4 章说话的人不算进来
    const after3 = await client.call('getSourceMoment', { sourceId, entry: 'whatif', point: await pointAt(client, sourceId, 3) });
    const names = after3.people.map((p) => p.name);
    expect(names).not.toContain('顾长风');
    expect(names).not.toContain('苏芷');
    const lin = after3.people.find((p) => p.name === '林夕');
    expect(lin?.gone).toBe('离开了雾港');
    // 离开了的不默认带进世界
    expect(after3.defaults).not.toContain(lin?.id);
    expect(after3.event?.fork).toBe(true);

    // 第 3 章之前：林夕还没离开
    const before3 = await client.call('getSourceMoment', { sourceId, entry: 'whatif', point: await pointAt(client, sourceId, 3, 'before') });
    expect(before3.people.find((p) => p.name === '林夕')?.gone).toBe('');
    expect(before3.chaptersBefore).toBe(2);

    // 读到的最后：所有人；沿原作走从开头，按全书排
    const end = await client.call('getSourceMoment', { sourceId, entry: 'whatif' });
    expect(end.people.map((p) => p.name)).toEqual(expect.arrayContaining(['顾长风', '苏芷']));
    const follow = await client.call('getSourceMoment', { sourceId, entry: 'follow' });
    expect(follow.side).toBe('start');
    expect(follow.people.map((p) => p.name)).toEqual(expect.arrayContaining(['顾长风', '苏芷']));
    expect(follow.chaptersBefore).toBe(0);
  });

  it('同一章里有几件事：按顺序把这一章平分，"之后"切到这件事那一段的末尾', () => {
    const ev = (id: string, at: number) => ({ id, text: id, who: [], where: '', weight: 2, fork: false, at, chapter: 'c' });
    const index = { events: [ev('a', 100), ev('b', 100), ev('c', 300)], people: [] } as unknown as SourceIndex;
    const chapters = [{ start: 100, end: 300 }, { start: 300, end: 500 }];
    const p = (event: string, side: 'before' | 'after'): FanficPoint => ({ event, side, text: '', chapter: '', chapterTitle: '', at: -1 });
    expect(cutOf(index, p('a', 'before'), 'whatif', { chapters }).at).toBe(100);
    expect(cutOf(index, p('a', 'after'), 'whatif', { chapters }).at).toBe(200);
    expect(cutOf(index, p('b', 'after'), 'whatif', { chapters }).at).toBe(300);
    expect(cutOf(index, p('c', 'after'), 'whatif', { chapters }).at).toBe(500);
    expect(cutOf(index, p('b', 'after'), 'whatif', { chapters }).events).toBe(2);
    // 原作重读过、id 对不上：按文字找，再按位置找最近的
    expect(cutOf(index, { ...p('x', 'after'), text: 'c' }, 'whatif', { chapters }).event?.id).toBe('c');
    expect(cutOf(index, { ...p('x', 'after'), at: 290 }, 'whatif', { chapters }).event?.id).toBe('c');
    // 凭记忆读的（没有位置）：只按时间线切，人物的内容都算之前
    const mem = { events: [ev('m1', -1), ev('m2', -1)], people: [] } as unknown as SourceIndex;
    const cut = cutOf(mem, p('m1', 'after'), 'whatif');
    expect(cut.events).toBe(1);
    expect(momentOf(mem, [], cut, 'whatif').eventsBefore).toBe(1);
  });

  it('让 AI 想几个"如果"', async () => {
    const { client } = await boot();
    const sourceId = await readNovel(client);
    const chars: number[] = [];
    const r = await client.stream('suggestWhatIfs', { sourceId, point: await pointAt(client, sourceId, 3), n: 3 }, (x) => chars.push(x.chars));
    expect(r.ideas).toHaveLength(3);
    expect(r.ideas[0]?.text).toContain('如果');
    expect(chars.length).toBeGreaterThan(0);
    const prompt = userOf(requestsOf('fanfic_whatif')[0]);
    expect(prompt).toContain('第3章');
  });

  it('没读过的原作、找不到的原作、手动模式都不行', async () => {
    const { client } = await boot();
    const file = path.join(tmp, '没读.txt');
    await writeFile(file, novel());
    const src = (await client.call('importSource', { files: [{ file }] })).summary;
    await expect(client.call('getSourceMoment', { sourceId: src.id, entry: 'whatif' })).rejects.toThrow(/还没读/);
    await expect(client.call('getSourceMoment', { sourceId: 'nope', entry: 'whatif' })).rejects.toThrow(/找不到/);
    const sourceId = await readNovel(client);
    await expect(client.stream('createWorld', { seed: '', mode: 'manual', fanfic: { sourceId, entry: 'whatif' } as never }, () => {})).rejects.toThrow(/不能手动建/);
    await expect(
      client.stream('createWorld', { seed: '', fanfic: { sourceId, entry: 'whatif', protagonist: { kind: 'canon', person: 'p_nope' } } as never }, () => {}),
    ).rejects.toThrow(/主角不在/);
  });
});

describe('同人创世：如果……（23.5）', () => {
  it('「原作」这一步：原作人物带原文台词、地点、设定、没带进来的人物、前情、后来的发展、文风，都标上原作；后面每一步都看得到原作', async () => {
    const { client } = await boot();
    const sourceId = await readNovel(client);
    const shen = await personId(client, sourceId, '沈遥');
    const w = await createFanfic(client, sourceId, {
      entry: 'whatif',
      point: await pointAt(client, sourceId, 2),
      change: '林夕没有离开雾港',
      protagonist: { kind: 'canon', person: shen },
    });
    expect(w.summary.status).toBe('ready');
    const f = w.manifest.fanfic as FanficInfo;
    expect(f.source.title).toBe('雾港旧事');
    expect(f.source.hash).toMatch(/^[0-9a-f]{16}$/);
    expect(f.point?.chapterTitle).toBe('第2章 旧信');
    expect(f.change).toBe('林夕没有离开雾港');
    expect(f.later).toBe('hidden');
    expect(f.protagonist).toEqual({ kind: 'canon', person: shen, name: '沈遥' });
    expect(f.people.map((p) => p.name)[0]).toBe('沈遥');
    expect(Object.keys(w.manifest.genesis.steps)[0]).toBe('canon');

    // 人物：原作的三个人，主角排第一；台词例句是原文里的；都锁住、标上原作和出处
    expect(w.characters.map((c) => c.name)).toEqual(['沈遥', ...f.people.slice(1).map((p) => p.name)]);
    expect(w.characters.map((c) => c.name).sort()).toEqual(['林夕', '沈遥', '老周'].sort());
    const s = w.characters[0];
    expect(s?.role).toBe('protagonist');
    expect(s?._meta.origin).toBe('canon');
    expect(s?._meta.canon?.id).toBe(shen);
    expect(s?._meta.canon?.refs.length).toBeGreaterThan(0);
    // 出处准到章：林夕和第 1 章在同一块，但第 1 章里没有她
    const chapterIds = new Map((await client.call('getSource', { id: sourceId })).chapters.map((c) => [c.title, c.id]));
    const lin = w.characters.find((c) => c.name === '林夕');
    expect(lin?._meta.canon?.refs).toEqual([chapterIds.get('第2章 旧信')]);
    expect(s?._meta.canon?.refs).toEqual([chapterIds.get('第1章 雾港'), chapterIds.get('第2章 旧信')]);
    expect(s?._meta.locked).toContain('speech.examples');
    expect(s?.speech.examples.length).toBeGreaterThan(0);
    for (const line of s?.speech.examples ?? []) expect(novel()).toContain(line);
    // 第 5 章的台词在分歧点之后，不给模型挑
    const shenPrompt = userOf(requestsOf('fanfic_character').find((r) => userOf(r).includes('要写的原作人物：沈遥')));
    expect(shenPrompt).toContain('那就由我们送过去');
    expect(shenPrompt).not.toContain('我们回来了');
    // 原作人物算进角色里：角色那一步不用再调模型
    expect(requestsOf('world_cast')).toHaveLength(0);

    // 地点和设定：原作的标上原作；后面才出场的人物不进设定集
    const canonLocs = w.locations.filter((l) => l._meta.origin === 'canon');
    expect(canonLocs.length).toBeGreaterThan(0);
    expect(canonLocs.map((l) => l.name)).not.toContain('码头');
    expect(w.lore.some((l) => l._meta.origin === 'canon' && l.title === '旧信')).toBe(true);
    expect(w.lore.map((l) => l.title)).not.toContain('顾长风');

    // 原作前情、后来的发展（默认不给导演看，但存着）
    expect(w.canon?.length).toBeGreaterThan(100);
    expect(f.parts.canon?.origin).toBe('canon');
    expect(w.canonLater).toContain('第4章');
    expect(w.canonLater).not.toContain('第1章');
    expect(f.parts.worldview?.origin).toBe('canon');
    // 文风：从原作学的
    expect(w.style?._meta.origin).toBe('canon');
    expect(w.style?.prose.samples.length).toBeGreaterThan(0);

    // 后面每一步的提示词都有"原作"一段，原作后来的发展不给
    for (const schema of ['world_brief', 'world_locations', 'plot_graph']) {
      const prompt = userOf(requestsOf(schema)[0]);
      expect(prompt).toContain('# 原作');
      expect(prompt).toContain('林夕没有离开雾港');
      expect(prompt).not.toContain('第4章');
    }

    // 游玩时：原作的一段写进提示词；后来的发展只有选了给导演看才给导演
    const fw = { ...w, manifest: w.manifest } as never;
    expect(renderFanfic(fw)).toContain('雾港旧事');
    expect(renderFanfic(fw, true)).not.toContain('原作后来');
    // 世界设置和界面上一样把每一步的模型、附加要求原样带上：选项没变，步骤不能算成过期
    const shown = await client.call('saveWorldSettings', { worldId: w.summary.id, models: w.options.models, notes: w.options.notes, later: 'director' });
    expect(shown.manifest.fanfic?.later).toBe('director');
    expect(shown.stale).toEqual([]);
    expect(renderFanfic(shown as never, true)).toContain('第4章');
    expect(renderFanfic(shown as never, false)).not.toContain('第4章');
  });

  it('改了原作字段就变成改编；世界观、原作前情改了也一样', async () => {
    const { client } = await boot();
    const sourceId = await readNovel(client);
    let w = await createFanfic(client, sourceId, { entry: 'whatif', point: await pointAt(client, sourceId, 2) });
    const worldId = w.summary.id;
    const c = w.characters.find((x) => x.name === '林夕');
    if (!c) throw new Error('没有林夕');
    await client.call('saveWorldPart', { worldId, part: 'character', base: w.revs[`character:${c.id}`], data: { ...c, appearance: { ...c.appearance, text: '剪了短发' } } });
    await client.call('saveWorldPart', { worldId, part: 'worldview', base: w.revs.worldview, data: `${w.worldview}\n\n雾港多了一座新码头。` });
    await client.call('saveWorldPart', { worldId, part: 'canon', base: w.revs.canon, data: `${w.canon}\n\n（改写）林夕留下了。` });
    await client.call('saveWorldPart', { worldId, part: 'canonLater', base: w.revs.canonLater, data: '（我写的）后来雾港起了大火。' });
    w = await client.call('getWorld', { id: worldId });
    expect(w.manifest.locked).toEqual(expect.arrayContaining(['canon', 'canonLater']));
    const lin = w.characters.find((x) => x.id === c.id);
    expect(lin?._meta.origin).toBe('adapted');
    expect(lin?._meta.canon?.fields).not.toContain('appearance.text');
    expect(lin?._meta.canon?.fields).toContain('speech.examples');
    expect(w.manifest.fanfic?.parts.worldview?.origin).toBe('adapted');
    expect(w.manifest.fanfic?.parts.canon?.origin).toBe('adapted');
    expect(w.canon).toContain('林夕留下了');

    // 重抽「原作」：改编的林夕和改过的前情留着，没改过的按原作重写（id 不变）
    const before = w.characters.map((x) => x.id).sort();
    const calls = requestsOf('fanfic_character').length;
    await client.stream('runGenesis', { worldId, steps: ['canon'] }, () => {});
    w = await client.call('getWorld', { id: worldId });
    expect(requestsOf('fanfic_character').length - calls).toBe(2);
    expect(w.characters.map((x) => x.id).sort()).toEqual(before);
    expect(w.characters.find((x) => x.id === c.id)?.appearance.text).toBe('剪了短发');
    expect(w.canon).toContain('林夕留下了');
    expect(w.canonLater?.trim()).toBe('（我写的）后来雾港起了大火。');

    // 重抽角色：原作人物原样留着（没锁也一样）
    await client.call('saveFanficSettings', { settings: { lock: false } });
    await client.stream('runGenesis', { worldId, steps: ['canon'] }, () => {});
    w = await client.call('getWorld', { id: worldId });
    const unlocked = w.characters.find((x) => x._meta.origin === 'canon');
    expect(unlocked?._meta.locked).toEqual([]);
    const snapshot = JSON.stringify(w.characters.filter((x) => x._meta.origin));
    await client.stream('runGenesis', { worldId, steps: ['cast'] }, () => {});
    w = await client.call('getWorld', { id: worldId });
    expect(JSON.stringify(w.characters.filter((x) => x._meta.origin))).toBe(snapshot);
  });

  it('导出时可以不带原作摘录：原样的台词例句、文风例段去掉，改过的留着', async () => {
    const { client } = await boot();
    const sourceId = await readNovel(client);
    let w = await createFanfic(client, sourceId, { entry: 'whatif', point: await pointAt(client, sourceId, 2) });
    const worldId = w.summary.id;
    const c = w.characters[1];
    if (!c) throw new Error('没有角色');
    await client.call('saveWorldPart', { worldId, part: 'character', base: w.revs[`character:${c.id}`], data: { ...c, speech: { ...c.speech, examples: ['我自己写的一句。'] } } });
    w = await client.call('getWorld', { id: worldId });

    const file = path.join(tmp, 'fanfic.advworld');
    await client.call('exportWorld', { worldId, file, parts: { quotes: false } });
    const zip = await unzipJson(file);
    const chars = [...zip.keys()].filter((k) => /^characters\/[^/]+\/character\.json$/.test(k));
    expect(chars).toHaveLength(w.characters.length);
    for (const k of chars) {
      const id = k.split('/')[1];
      expect(zip.get(k)?.speech?.examples).toEqual(id === c.id ? ['我自己写的一句。'] : []);
    }
    expect(zip.get('style/style.json')?.prose?.samples).toEqual([]);

    const info = await client.call('inspectWorldPackage', { path: file });
    expect(info.parts.quotes).toBe(false);
    expect(info.fanfic).toBe(true);
    // 默认带着
    const full = path.join(tmp, 'full.advworld');
    await client.call('exportWorld', { worldId, file: full });
    const zip2 = await unzipJson(full);
    const s2 = { prose: { samples: zip2.get('style/style.json')?.prose?.samples ?? [] } };
    expect(s2.prose.samples.length).toBeGreaterThan(0);
  });
});

describe('沿原作走、平行世界（23.5）', () => {
  it('沿原作走：主线按原作排成幕，对应原作事件的幕标上原作；没有原作后来的发展', async () => {
    const { client } = await boot();
    const sourceId = await readNovel(client);
    const w = await createFanfic(client, sourceId, { entry: 'follow' });
    const f = w.manifest.fanfic as FanficInfo;
    expect(f.point).toBeUndefined();
    // 按全书排：后面才出场的人也带
    expect(f.people.map((p) => p.name)).toEqual(expect.arrayContaining(['顾长风', '苏芷']));
    expect(w.canonLater ?? '').toBe('');
    // 从开头：没有前情
    expect(w.canon ?? '').toBe('');
    const plot = userOf(requestsOf('plot_graph')[0]);
    expect(plot).toContain('## 原作接下来的关键事件');
    const canonScenes = (w.graph?.scenes ?? []).filter((s) => s._meta?.origin === 'canon');
    expect(canonScenes.length).toBeGreaterThan(0);
    expect(canonScenes[0]?._meta?.canon?.refs.length).toBeGreaterThan(0);
    expect(canonScenes[0]?._meta?.canon?.fields).toEqual(['title', 'what']);
  });

  it('平行世界：人物锁住名字、性格、说话方式，别的按新设定写；没有原作地点和前情', async () => {
    const { client } = await boot();
    const sourceId = await readNovel(client);
    const w = await createFanfic(client, sourceId, { entry: 'parallel', setting: '现代都市，全员是大学生', protagonist: { kind: 'original', name: '阿远', description: '转学生' } });
    const f = w.manifest.fanfic as FanficInfo;
    expect(f.setting).toBe('现代都市，全员是大学生');
    expect(w.canon ?? '').toBe('');
    expect(w.locations.some((l) => l._meta.origin)).toBe(false);
    const canon = w.characters.filter((c) => c._meta.origin);
    expect(canon.length).toBeGreaterThan(0);
    for (const c of canon) {
      expect(c._meta.locked).toContain('speech.style');
      expect(c._meta.locked).not.toContain('background');
    }
    // 原创主角另写
    const hero = w.characters[0];
    expect(hero?.name).toBe('阿远');
    expect(hero?._meta.origin).toBeUndefined();
    expect(userOf(requestsOf('world_cast')[0])).toContain('现代都市');
  });
});

describe('原作标记的规则', () => {
  const meta = { locked: ['speech.examples'], origin: 'canon' as const, canon: { source: 's', refs: [], fields: ['appearance.text', 'speech.examples', 'speech.style'] } };

  it('改了哪个原作字段就去掉哪个，变成改编；没改原作字段不变', () => {
    expect(editCanon(meta, ['appearance'])).toMatchObject({ origin: 'adapted', canon: { fields: ['speech.examples', 'speech.style'] } });
    expect(editCanon(meta, ['goals'])).toBe(meta);
    expect(editCanon({ locked: [] }, ['appearance'])).toEqual({ locked: [] });
  });

  it('模型重写时只有锁住的原作字段还算原作的', () => {
    expect(carryCanon(meta, ['speech'])).toEqual({ origin: 'adapted', canon: { ...meta.canon, fields: ['speech.examples', 'speech.style'] } });
    expect(carryCanon(meta, ['*'])).toEqual({ origin: 'canon', canon: meta.canon });
    expect(carryCanon(undefined, [])).toEqual({});
  });
});

describe('估算', () => {
  it('同人世界多算「原作」这一步，人物越多越贵', async () => {
    const { client } = await boot();
    const s = await client.call('getSettings');
    await client.call('saveAssetSettings', { settings: { ...s.assets, estimate: { ...s.assets.estimate, enabled: true } } });
    const plain = await client.call('estimateAssets', { options: {} });
    const few = await client.call('estimateAssets', { options: {}, fanfic: { people: 2, entry: 'whatif' } });
    const many = await client.call('estimateAssets', { options: {}, fanfic: { people: 10, entry: 'whatif' } });
    const tokens = (e: typeof plain) => (e.text?.input[1] ?? 0) + (e.text?.output[1] ?? 0);
    expect(tokens(few)).toBeGreaterThan(tokens(plain));
    expect(tokens(many)).toBeGreaterThan(tokens(few));
  });
});
