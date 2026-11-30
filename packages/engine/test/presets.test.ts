import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { type MockServer, type MockServerOptions, startMockServer } from '@auto-adv/providers/testing';
import {
  AppSettings,
  composeOptions,
  GENESIS_PRESETS,
  GENESIS_STEPS,
  type GenesisStepId,
  GENRE_DEFAULTS,
  listPresets,
  migrateGenesisOptions,
  PRESET_FILE_FORMAT,
  presetOptions,
  presetPrompt,
  STYLE_FIELDS,
  STYLE_PRESETS,
  switchOptions,
} from '@auto-adv/schema';
import { afterEach, describe, expect, it } from 'vitest';
import { estimateGenesisText, type StepModel, stepTokens } from '../src/genesis/estimate.ts';
import { categoryOf } from '../src/llm/scope.ts';
import { createPortPair, Engine, type EngineContract, MemorySecretStore, type PlayRef, RpcClient, serveRpc } from '../src/index.ts';

/** M5 第 5 步：题材和风格预设、自己的预设、创世的文本用量估算、每个世界花了多少（20.7、20.8）。 */

let dir: string;
let server: MockServer;
let engine: Engine;
let client: RpcClient<EngineContract>;
let endpointId: string;
let open = false;

async function teardown() {
  if (!open) return;
  open = false;
  client.close();
  engine.close();
  await server.close();
  await rm(dir, { recursive: true, force: true });
}

/** settings 给了就先写一份 settings.json（测读坏的预设）。 */
async function boot(mock: MockServerOptions = {}, settings?: unknown) {
  await teardown();
  open = true;
  dir = await mkdtemp(path.join(os.tmpdir(), 'auto-adv-presets-'));
  if (settings) await writeFile(path.join(dir, 'settings.json'), JSON.stringify(settings));
  server = await startMockServer({ chunkDelayMs: 0, ...mock });
  engine = new Engine({ dataDir: dir, secrets: new MemorySecretStore(), callLogFile: ':memory:' });
  const [a, b] = createPortPair();
  serveRpc(a, engine.handlers());
  client = new RpcClient<EngineContract>(b);
  const ep = await client.call('saveEndpoint', {
    name: '模拟服务',
    baseURL: server.baseURL,
    models: ['mock-chat', 'mock-big'],
    currency: 'CNY',
    pricing: { 'mock-chat': { input: 1, output: 2 } },
  });
  endpointId = ep.id;
  await client.call('setRole', { role: 'default', route: { endpointId: ep.id, model: 'mock-chat' } });
}

afterEach(teardown);

const presets = async () => (await client.call('getSettings')).presets;
const mine = async () => (await presets()).filter((p) => !p.builtin);
const briefRequests = () => server.requests.filter((r) => /schema 名：world_brief(?!\w)/.test(JSON.stringify(r)));

describe('内置预设（20.7）', () => {
  it('每个题材的默认选项都读得懂、不丢项；风格预设只有画风、文风、音乐', () => {
    for (const p of GENESIS_PRESETS) {
      const raw = GENRE_DEFAULTS[p.id];
      expect(migrateGenesisOptions(raw)).toMatchObject(raw as object);
    }
    for (const p of STYLE_PRESETS) {
      expect(Object.keys(p.options)).toEqual(['brief']);
      for (const k of Object.keys(p.options.brief)) expect(STYLE_FIELDS).toContain(k);
      expect(presetOptions('style', p.options)).toEqual(p.options);
    }
    const list = listPresets();
    expect(list.filter((p) => p.kind === 'genre').map((p) => p.id)).toEqual(GENESIS_PRESETS.map((p) => p.id));
    expect(list.filter((p) => p.kind === 'style').map((p) => p.id)).toEqual(STYLE_PRESETS.map((p) => p.id));
    expect(list.every((p) => p.builtin)).toBe(true);
    expect(list.find((p) => p.id === 'romance')?.options.lore.count).toBe(6);
  });

  it('一层层盖：后面填了的盖住前面的，没填的不盖，数组整个换', () => {
    const o = composeOptions(
      { cast: { count: 3, characters: [{ name: '甲' }, { name: '乙' }] }, brief: { art: '水彩' }, lore: { count: 5 } },
      { cast: { count: 5, characters: [{ name: '丙' }] }, brief: { art: '' }, lore: {} },
      { brief: { prose: '短句' } },
    );
    expect(o.cast.count).toBe(5);
    expect(o.cast.characters.map((c) => c.name)).toEqual(['丙']);
    expect(o.brief.art).toBe('水彩');
    expect(o.brief.prose).toBe('短句');
    expect(o.lore.count).toBe(5);
  });

  it('换题材：还是旧预设的项换成新的，手改过的留着，新预设没有的项回到默认；换风格不动题材的项', () => {
    const base = { brief: { rating: 'teen' } };
    const romance = composeOptions(base, GENRE_DEFAULTS.romance);
    // 你手改了设定集条数，又写了一句世界名
    const edited = { ...romance, lore: { ...romance.lore, count: 8 }, title: '潮汐镇' };
    const fantasy = composeOptions(base, GENRE_DEFAULTS.fantasy);
    const next = switchOptions(edited, romance, fantasy);
    expect(next.lore.count).toBe(8);
    expect(next.title).toBe('潮汐镇');
    expect(next.worldview.length).toBe('long');
    expect(next.locations.count).toBe(6);
    expect(next.plot.checks).toBe(true);
    expect(next.plot.hiddenEnding).toBeUndefined();
    expect(next.notes.cast).toBeUndefined();
    expect(next.brief.rating).toBe('teen');

    const anime = STYLE_PRESETS.find((p) => p.id === 'anime')?.options;
    const ink = STYLE_PRESETS.find((p) => p.id === 'ink')?.options;
    const styled = switchOptions(next, fantasy, composeOptions(base, GENRE_DEFAULTS.fantasy, anime));
    expect(styled.brief.art).toContain('赛璐璐');
    expect(styled.lore.count).toBe(8);
    // 手改了文风：换风格时留着
    const own = { ...styled, brief: { ...styled.brief, prose: '我自己的文风' } };
    const inked = switchOptions(own, composeOptions(base, GENRE_DEFAULTS.fantasy, anime), composeOptions(base, GENRE_DEFAULTS.fantasy, ink));
    expect(inked.brief.art).toBe(ink?.brief.art);
    expect(inked.brief.prose).toBe('我自己的文风');
  });

  it('预设里不存世界名和每一步的模型；题材方向按 id 找', () => {
    const o = presetOptions('genre', { title: '潮汐镇', models: { cast: { endpointId: 'ep', model: 'm' } }, cast: { count: 3 }, brief: { art: '' } });
    expect(o).toEqual({ cast: { count: 3 } });
    expect(presetOptions('style', { cast: { count: 3 }, brief: { art: '水彩', genre: '奇幻' } })).toEqual({ brief: { art: '水彩' } });
    expect(presetPrompt('mystery')).toContain('悬疑推理');
    expect(presetPrompt('random')).toBe('');
    expect(presetPrompt(undefined)).toBe('');
    const user = [{ id: 'preset_a', kind: 'genre' as const, name: '海边', prompt: ' 海边小镇 ', options: {}, updatedAt: '' }];
    expect(presetPrompt('preset_a', user)).toBe('海边小镇');
    expect(presetPrompt('preset_b', user)).toBe('');
  });

  it('设置里读不懂的预设丢掉，别的照读', () => {
    const s = AppSettings.parse({
      presets: [
        { id: 'preset_ok', kind: 'style', name: '我的水彩', options: { brief: { art: '水彩' } }, updatedAt: '2026-11-29T00:00:00Z' },
        { id: 'preset_bad', kind: 'nope', name: '' },
        'garbage',
      ],
    });
    expect(s.presets.map((p) => p.id)).toEqual(['preset_ok']);
    expect(s.presets[0]?.prompt).toBe('');
  });
});

describe('自己的预设（20.7）', () => {
  it('存、改、删；内置的不能改不能删；复制来的记着出处', async () => {
    await boot();
    const saved = await client.call('savePreset', {
      kind: 'genre',
      name: ' 海边奇幻 ',
      prompt: '海边小镇的奇幻冒险，潮汐有魔力',
      from: 'fantasy',
      options: { title: '潮汐镇', models: { cast: { endpointId, model: 'mock-big' } }, cast: { count: 3 }, lore: { count: 7 } },
    });
    expect(saved).toMatchObject({ kind: 'genre', name: '海边奇幻', builtin: false, from: 'fantasy', prompt: '海边小镇的奇幻冒险，潮汐有魔力' });
    expect(saved.options.title).toBeUndefined();
    expect(saved.options.models).toEqual({});
    expect(saved.options.lore.count).toBe(7);
    // 内置的在前，你的在后
    const all = await presets();
    expect(all.at(-1)?.id).toBe(saved.id);
    expect(all.findIndex((p) => !p.builtin)).toBe(GENESIS_PRESETS.length + STYLE_PRESETS.length);

    // 改：种类不变，出处留着
    const updated = await client.call('savePreset', { id: saved.id, kind: 'style', name: '海边奇幻 2', options: { lore: { count: 9 } } });
    expect(updated).toMatchObject({ id: saved.id, kind: 'genre', name: '海边奇幻 2', from: 'fantasy', prompt: '海边小镇的奇幻冒险，潮汐有魔力' });
    expect(updated.options.lore.count).toBe(9);
    expect(updated.options.cast.count).toBeUndefined();
    expect((await mine()).length).toBe(1);

    // 风格预设只存画风、文风、音乐，没有题材方向
    const style = await client.call('savePreset', { kind: 'style', name: '我的水彩', prompt: '不该存', options: { brief: { art: '淡彩', genre: '奇幻' }, cast: { count: 2 } } });
    expect(style.prompt).toBe('');
    expect(style.options.brief.art).toBe('淡彩');
    expect(style.options.brief.genre).toBeUndefined();
    expect(style.options.cast.count).toBeUndefined();

    await expect(client.call('savePreset', { id: 'romance', kind: 'genre', name: '改内置', options: {} })).rejects.toThrow('内置的预设不能改');
    await expect(client.call('savePreset', { kind: 'genre', name: '  ', options: {} })).rejects.toThrow('要有个名字');
    await expect(client.call('savePreset', { kind: 'genre', name: '复制我的', from: saved.id, options: {} })).rejects.toThrow('只能从内置的预设复制');
    await expect(client.call('savePreset', { id: 'preset_gone', kind: 'genre', name: '没了', options: {} })).rejects.toThrow('预设不存在');
    await expect(client.call('deletePreset', { id: 'anime' })).rejects.toThrow('内置的预设不能删');

    await client.call('deletePreset', { id: saved.id });
    expect((await mine()).map((p) => p.name)).toEqual(['我的水彩']);
  });

  it('导出成文件再导入：换新的 id，重名的加后缀；坏文件报错，不动设置', async () => {
    await boot();
    const a = await client.call('savePreset', { kind: 'genre', name: '海边奇幻', prompt: '潮汐有魔力', from: 'fantasy', options: { lore: { count: 7 } } });
    const b = await client.call('savePreset', { kind: 'style', name: '我的水彩', options: { brief: { art: '淡彩' } } });
    const file = path.join(dir, 'presets.json');
    await expect(client.call('exportPresets', { ids: ['romance'], file })).rejects.toThrow('没有选要导出的预设');
    expect(await client.call('exportPresets', { ids: [a.id, b.id, 'anime'], file })).toEqual({ count: 2 });
    const exported = JSON.parse(await readFile(file, 'utf8'));
    expect(exported.format).toBe(PRESET_FILE_FORMAT);
    expect(exported.presets.map((p: { name: string }) => p.name)).toEqual(['海边奇幻', '我的水彩']);
    expect(JSON.stringify(exported)).not.toContain(a.id);

    const first = await client.call('importPresets', { file });
    expect(first.imported.map((p) => p.name)).toEqual(['海边奇幻（导入）', '我的水彩（导入）']);
    expect(first.imported[0]).toMatchObject({ kind: 'genre', prompt: '潮汐有魔力', from: 'fantasy' });
    expect(first.imported[0]?.options.lore.count).toBe(7);
    expect(first.imported.map((p) => p.id)).not.toContain(a.id);
    const second = await client.call('importPresets', { file });
    expect(second.imported.map((p) => p.name)).toEqual(['海边奇幻（导入 2）', '我的水彩（导入 2）']);
    expect((await mine()).length).toBe(6);

    const bad = path.join(dir, 'bad.json');
    await writeFile(bad, '{ 不是 json');
    await expect(client.call('importPresets', { file: bad })).rejects.toThrow('不是 JSON');
    await writeFile(bad, JSON.stringify({ format: 'something-else', version: 1, presets: [] }));
    await expect(client.call('importPresets', { file: bad })).rejects.toThrow('不是 Auto-ADV 的预设文件');
    await expect(client.call('importPresets', { file: path.join(dir, 'missing.json') })).rejects.toThrow('找不到这个文件');
    expect((await mine()).length).toBe(6);
  });

  it('settings.json 里有读不懂的预设：丢掉那一个，别的预设和设置照读', async () => {
    await boot({}, {
      presets: [
        { id: 'preset_ok', kind: 'genre', name: '旧的预设', prompt: '雨夜', options: { cast: { count: 3 } }, updatedAt: '2026-11-29T00:00:00Z' },
        { id: 'preset_bad', kind: 'genre' },
      ],
      editor: {},
    });
    expect((await mine()).map((p) => [p.id, p.name, p.options.cast.count])).toEqual([['preset_ok', '旧的预设', 3]]);
    expect((await client.call('getSettings')).endpoints.length).toBe(1);
  });

  it('用自己的题材预设建世界：题材方向交给模型并存在世界里，预设删了重写简报还是按原来的', async () => {
    await boot();
    const p = await client.call('savePreset', { kind: 'genre', name: '海边奇幻', prompt: '海边小镇的奇幻冒险，潮汐有魔力', options: {} });
    const summary = await client.stream('createWorld', { seed: '雾中的灯塔', preset: p.id, options: { cast: { count: 2 } } }, () => {});
    let w = await client.call('getWorld', { id: summary.id });
    expect(w.manifest.genesis.preset).toBe(p.id);
    expect(w.manifest.genesis.presetPrompt).toBe('海边小镇的奇幻冒险，潮汐有魔力');
    expect(JSON.stringify(briefRequests()[0])).toContain('题材方向：海边小镇的奇幻冒险，潮汐有魔力');

    await client.call('deletePreset', { id: p.id });
    await client.stream('runGenesis', { worldId: summary.id, steps: ['brief'] }, () => {});
    expect(briefRequests().length).toBe(2);
    expect(JSON.stringify(briefRequests()[1])).toContain('题材方向：海边小镇的奇幻冒险，潮汐有魔力');
    w = await client.call('getWorld', { id: summary.id });
    expect(w.manifest.genesis.presetPrompt).toBe('海边小镇的奇幻冒险，潮汐有魔力');

    // 内置预设照旧：不存也找得到（旧世界）
    const builtin = await client.stream('createWorld', { seed: '', preset: 'mystery', options: { cast: { count: 2 } } }, () => {});
    expect((await client.call('getWorld', { id: builtin.id })).manifest.genesis.presetPrompt).toContain('悬疑推理');
    expect(JSON.stringify(briefRequests().at(-1))).toContain('题材方向：悬疑推理');
  });
});

describe('创世的文本用量估算（20.8）', () => {
  const model = (over: Partial<StepModel> = {}): StepModel => ({ label: '模拟 / m', currency: 'CNY', pricing: { input: 1, output: 2 }, reasoning: 0, ...over });
  const all = (m: StepModel | null) => Object.fromEntries(GENESIS_STEPS.map((s) => [s.id, m])) as Record<GenesisStepId, StepModel | null>;

  it('按选项放大：角色、幕数、设定集越多，对应的步骤越多；设定集 0 条不算', () => {
    const small = stepTokens({ cast: { count: 2 }, plot: { scenes: 6 }, lore: { count: 4 } });
    const big = stepTokens({ cast: { count: 6 }, plot: { scenes: 14 }, lore: { count: 20 } });
    expect(big.cast.output[0]).toBeGreaterThan(small.cast.output[0]);
    expect(big.plot.output[0]).toBeGreaterThan(small.plot.output[0]);
    expect(big.plot.input[0]).toBeGreaterThan(small.plot.input[0]);
    expect(big.lore.output[0]).toBeGreaterThan(small.lore.output[0]);
    expect(big.brief).toEqual(small.brief);
    expect(small.plot.output[0]).toBe(small.plot.output[1]);
    // 没定幕数：按篇幅给一个范围
    const range = stepTokens({ brief: { length: 'long' } });
    expect(range.plot.output[1]).toBeGreaterThan(range.plot.output[0]);
    expect(stepTokens({ worldview: { length: 'long' } }).worldview.output[0]).toBeGreaterThan(stepTokens({ worldview: { length: 'short' } }).worldview.output[0]);
    expect(stepTokens({ lore: { count: 0 } }).lore).toEqual({ input: [0, 0], output: [0, 0] });
  });

  it('按单价算钱；推理模型的输出按以前的思考比例放大；不知道的、没单价的、没模型的都标出来', () => {
    const o = { cast: { count: 3 }, plot: { scenes: 6 }, lore: { count: 4 } };
    const t = stepTokens(o);
    const plain = estimateGenesisText(o, all(model()));
    expect(plain.unpriced || plain.reasoningUnknown || plain.missingModel).toBe(false);
    const brief = plain.steps.find((s) => s.step === 'brief');
    expect(brief?.cost?.[0]).toBeCloseTo((t.brief.input[0] * 1 + t.brief.output[0] * 2) / 1e6, 6);
    expect(plain.costs).toHaveLength(1);
    expect(plain.costs[0]?.currency).toBe('CNY');
    expect(plain.output[0]).toBe(Object.values(t).reduce((a, s) => a + s.output[0], 0));

    const thinking = estimateGenesisText(o, all(model({ reasoning: 2 })));
    expect(thinking.output[0]).toBeCloseTo(plain.output[0] * 3, -1);
    expect(thinking.costs[0]?.range[0]).toBeGreaterThan(plain.costs[0]?.range[0] ?? 0);

    expect(estimateGenesisText(o, all(model({ reasoning: null }))).reasoningUnknown).toBe(true);
    const unpriced = estimateGenesisText(o, all(model({ pricing: { input: 0, output: 0 } })));
    expect(unpriced.unpriced).toBe(true);
    expect(unpriced.costs).toEqual([]);
    const none = estimateGenesisText(o, all(null));
    expect(none.missingModel).toBe(true);
    expect(none.steps.every((s) => s.cost === null && s.model === null)).toBe(true);

    // 两个币种分开合计
    const mixed = estimateGenesisText(o, { ...all(model()), plot: model({ currency: 'USD' }) });
    expect(mixed.costs.map((c) => c.currency).sort()).toEqual(['CNY', 'USD']);
  });

  it('引擎按每一步实际会用的模型估：没调用过先标"不知道会不会先想"，调用过推理模型就按比例放大；设置里能关掉文本', async () => {
    // 回复大约 35 个字，思考 105 个字：输出按 4 倍左右估
    await boot({ reasoning: '想'.repeat(105) });
    const o = { cast: { count: 3 }, plot: { scenes: 6 } };
    let e = await client.call('estimateAssets', { options: o });
    // 估算默认关着
    expect(e.text).toBeNull();
    const s = await client.call('getSettings');
    await client.call('saveAssetSettings', { settings: { ...s.assets, estimate: { ...s.assets.estimate, enabled: true } } });
    e = await client.call('estimateAssets', { options: o });
    expect(e.text?.reasoningUnknown).toBe(true);
    expect(e.text?.steps.every((x) => x.model === '模拟服务 / mock-chat')).toBe(true);
    const before = e.text?.output[0] ?? 0;

    await client.stream('chat', { target: { role: 'default' }, messages: [{ role: 'user', content: '你好' }] }, () => {});
    e = await client.call('estimateAssets', { options: o });
    expect(e.text?.reasoningUnknown).toBe(false);
    expect(e.text?.output[0]).toBeGreaterThan(before * 3);
    expect(e.text?.costs[0]?.currency).toBe('CNY');

    // 世界里给一步换了没单价的模型：标出来
    e = await client.call('estimateAssets', { options: { ...o, models: { plot: { endpointId, model: 'mock-big' } } } });
    expect(e.text?.steps.find((x) => x.step === 'plot')?.model).toBe('模拟服务 / mock-big');
    expect(e.text?.unpriced).toBe(true);

    const s2 = await client.call('getSettings');
    await client.call('saveAssetSettings', { settings: { ...s2.assets, estimate: { ...s2.assets.estimate, text: false } } });
    expect((await client.call('estimateAssets', { options: o })).text).toBeNull();
  });
});

describe('每个世界花了多少（20.8）', () => {
  it('调用记到世界上：创世、游玩分开算；周目记每拍平均；删掉世界就清掉', async () => {
    expect([categoryOf('genesis.cast'), categoryOf('rewrite.field'), categoryOf('add.character')]).toEqual(['genesis', 'genesis', 'genesis']);
    expect([categoryOf('assets.sprite'), categoryOf('voice.line'), categoryOf('assets.test'), categoryOf('voice.test')]).toEqual(['assets', 'assets', null, null]);
    expect([categoryOf('adv.director'), categoryOf('observer.writer'), categoryOf('play.reply'), categoryOf(null), categoryOf('chat')]).toEqual([
      'play',
      'play',
      'play',
      null,
      null,
    ]);

    await boot();
    const summary = await client.stream('createWorld', { seed: '雾中的灯塔', preset: 'mystery', options: { cast: { count: 2, protagonistName: '阿远' } } }, () => {});
    const worldId = summary.id;
    let u = await client.call('worldUsage', { worldId });
    const genesis = u.rows.find((r) => r.category === 'genesis');
    expect(genesis?.calls).toBeGreaterThanOrEqual(7);
    expect(genesis?.costs.CNY).toBeGreaterThan(0);
    expect(u.rows.find((r) => r.category === 'play')).toBeUndefined();
    const logs = await client.call('listCalls', {});
    expect(logs.items.filter((c) => c.tag?.startsWith('genesis.')).every((c) => c.worldId === worldId)).toBe(true);

    // 调试台的调用不算在世界上
    await client.stream('chat', { target: { role: 'default' }, messages: [{ role: 'user', content: '你好' }] }, () => {});
    expect((await client.call('listCalls', { limit: 1 })).items[0]?.worldId).toBeNull();

    let v = await client.call('startPlaythrough', { worldId, mode: 'adv' });
    const ref: PlayRef = { worldId, playthroughId: v.playthrough.id };
    expect(v.playthrough.usage.beats ?? 0).toBe(0);
    expect(v.playthrough.usage.perBeat ?? null).toBeNull();
    v = await client.stream('advNext', ref, () => {});
    const one = v.playthrough.usage;
    expect(one.beats).toBe(1);
    expect(one.perBeat).toMatchObject({ tokens: one.inputTokens + one.outputTokens, window: 1 });
    v = await client.stream('advChoose', { ...ref, index: 0 }, () => {});
    expect(v.playthrough.usage.beats).toBe(2);
    expect(v.playthrough.usage.perBeat?.window).toBe(1);
    expect(v.playthrough.usage.perBeat?.tokens).toBe(v.playthrough.usage.inputTokens + v.playthrough.usage.outputTokens - (one.inputTokens + one.outputTokens));

    u = await client.call('worldUsage', { worldId });
    const play = u.rows.find((r) => r.category === 'play');
    expect(play?.calls).toBe(v.playthrough.usage.calls);
    expect(play?.costs.CNY).toBeCloseTo(v.playthrough.usage.costs.CNY ?? 0, 6);
    expect(u.media).toBeNull();

    await client.call('deleteWorld', { id: worldId });
    expect((await client.call('worldUsage', { worldId })).rows).toEqual([]);
    // 调用日志本身留着（只是世界没了）
    expect((await client.call('listCalls', {})).items.some((c) => c.worldId === worldId)).toBe(true);
  });
});
