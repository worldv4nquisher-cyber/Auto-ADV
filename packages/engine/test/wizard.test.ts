import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { type MockServer, startMockServer } from '@auto-adv/providers/testing';
import { AssetSettings, GenesisOptions, migrateGenesisOptions, stopSteps } from '@auto-adv/schema';
import { afterEach, describe, expect, it } from 'vitest';
import { estimateAssets } from '../src/assets/estimate.ts';
import { createPortPair, Engine, type EngineContract, MemorySecretStore, RpcClient, serveRpc } from '../src/index.ts';

/** M5 第 4 步：更多世界选项、每一步的模型和附加要求、向导、手动模式（20.2、20.3、20.11）。 */

let dir: string;
let server: MockServer;
let engine: Engine;
let client: RpcClient<EngineContract>;
let endpointId: string;

async function boot() {
  dir = await mkdtemp(path.join(os.tmpdir(), 'auto-adv-wizard-'));
  server = await startMockServer({ chunkDelayMs: 0 });
  engine = new Engine({ dataDir: dir, secrets: new MemorySecretStore(), callLogFile: ':memory:' });
  const [a, b] = createPortPair();
  serveRpc(a, engine.handlers());
  client = new RpcClient<EngineContract>(b);
  const ep = await client.call('saveEndpoint', {
    name: '模拟服务',
    baseURL: server.baseURL,
    models: ['mock-chat', 'mock-big'],
    currency: 'CNY',
    pricing: {},
  });
  endpointId = ep.id;
  await client.call('setRole', { role: 'default', route: { endpointId: ep.id, model: 'mock-chat' } });
}

afterEach(async () => {
  client?.close();
  engine?.close();
  await server?.close();
  if (dir) await rm(dir, { recursive: true, force: true });
  (client as unknown) = undefined;
  (engine as unknown) = undefined;
  (server as unknown) = undefined;
  dir = '';
});

const world = (id: string) => client.call('getWorld', { id });
/** 发给模型的、某一步的请求（按结构化输出的名字认）。 */
const requestsOf = (schema: string) => server.requests.filter((r) => new RegExp(`schema 名：${schema}(?!\\w)`).test(JSON.stringify(r)));
const text = (r: unknown) => JSON.stringify(r);
const statusOf = (w: { manifest: { genesis: { steps: Record<string, { status: string } | undefined> } } }) =>
  Object.fromEntries(Object.entries(w.manifest.genesis.steps).map(([k, v]) => [k, v?.status]));

describe('更多世界选项的格式（20.2）', () => {
  it('M5 之前的一层选项迁移成按步骤分组；坏的那组丢掉，别的照读', () => {
    const o = migrateGenesisOptions({ characterCount: 4, protagonistName: '阿远', protagonistDescription: '记者', rating: 'teen', notes: '多写雨' });
    expect(o.cast).toEqual({ count: 4, protagonistName: '阿远', protagonistDescription: '记者', characters: [] });
    expect(o.brief.rating).toBe('teen');
    expect(o.extra).toBe('多写雨');
    expect(o).not.toHaveProperty('characterCount');

    const bad = migrateGenesisOptions({ cast: { count: 99 }, locations: { count: 3 }, plot: { control: 'linear' }, unknown: 1 });
    expect(bad.cast).toEqual({ characters: [] });
    expect(bad.locations.count).toBe(3);
    expect(bad.plot.control).toBe('linear');
    expect(bad).not.toHaveProperty('unknown');
    expect(migrateGenesisOptions(null)).toEqual(GenesisOptions.parse({}));
    // 现在的 notes 是按步骤的表，不当成旧的一句话
    expect(migrateGenesisOptions({ notes: { cast: '反派狠一点' } }).notes).toEqual({ cast: '反派狠一点' });
  });

  it('向导的停靠点：角色和地点一起看，设定集和开场一起看', () => {
    expect([...stopSteps(['castLocations', 'loreOpening'])]).toEqual(['cast', 'locations', 'lore', 'opening']);
    expect(stopSteps([]).size).toBe(0);
  });
});

describe('选项里定了的内容（20.2）', () => {
  it('简报、风格、指定的角色和地点先写进世界并锁住；一键创世以后照样在，提示词里当作已经定了', async () => {
    await boot();
    const summary = await client.stream(
      'createWorld',
      {
        seed: '雾中的灯塔',
        options: {
          brief: { genre: '海港奇幻', themes: '归乡、守望', rating: 'teen', pov: 'first', prose: '多写声音和气味', samples: '雾很浓。\n汽笛响了。' },
          cast: {
            count: 2,
            protagonistName: '阿远',
            characters: [{ name: '灯塔看守', role: 'mentor', summary: '守了三十年灯塔的老人', speech: '说话慢，爱打比方' }],
          },
          locations: { count: 3, locations: [{ name: '旧码头', description: '雾里的木栈桥' }] },
        },
      },
      () => {},
    );
    const w = await world(summary.id);
    expect(w.summary.status).toBe('ready');
    expect(w.summary.mode).toBe('oneClick');
    // 简报：填了的锁住，模型写的没填的
    expect(w.brief?.genre).toBe('海港奇幻');
    expect(w.brief?.themes).toEqual(['归乡', '守望']);
    expect(w.brief?.rating).toBe('teen');
    expect(w.brief?._meta.locked).toEqual(['genre', 'themes']);
    expect(w.brief?.tone).toBe('阴郁中带着温情');
    // 风格：文风锁住，人称和例句直接用
    expect(w.style?.prose.description).toBe('多写声音和气味');
    expect(w.style?.prose.pov).toBe('first');
    expect(w.style?.prose.samples).toEqual(['雾很浓。', '汽笛响了。']);
    expect(w.style?._meta.locked).toEqual(['prose.description']);
    expect(w.style?.art.prompt).toContain('水彩');

    // 角色：主角排第一，名字和定位锁住；指定的角色填了的字段锁住
    const [hero, ...others] = w.characters;
    expect(hero?.name).toBe('阿远');
    expect(hero?.role).toBe('protagonist');
    expect(hero?._meta.locked).toEqual(['role', 'name']);
    const keeper = others.find((x) => x.name === '灯塔看守');
    expect(keeper?.role).toBe('mentor');
    expect(keeper?.summary).toBe('守了三十年灯塔的老人');
    expect(keeper?.speech.style).toBe('说话慢，爱打比方');
    expect(keeper?._meta.locked).toEqual(['name', 'role', 'summary', 'speech.style']);
    // 一共 1 + 2 个（指定的算在其他角色里）
    expect(w.characters).toHaveLength(3);
    const castPrompt = text(requestsOf('world_cast').at(-1));
    expect(castPrompt).toContain('已经定了的角色');
    expect(castPrompt).toContain('灯塔看守');

    // 地点：指定的留着，一共 3 个
    expect(w.locations).toHaveLength(3);
    expect(w.locations.find((x) => x.name === '旧码头')?._meta.locked).toEqual(['name', 'description']);

    // 角色这一步给指定的角色补了别称「守灯人」，世界观里正好有这个词：不算世界观改过
    expect(keeper?.aliases).toEqual(['守灯人']);
    expect(w.stale).toEqual([]);

    // 旧的选项读的时候迁移过来
    expect(w.options.cast.count).toBe(2);
    expect(w.options.brief.genre).toBe('海港奇幻');
  });

  it('没有固定主角（观察模式用）：提示词里说清楚，谁都不是主角', async () => {
    await boot();
    const summary = await client.stream('createWorld', { seed: '雾港群像', options: { cast: { count: 3, protagonist: 'none' } } }, () => {});
    const w = await world(summary.id);
    expect(w.characters.length).toBeGreaterThan(0);
    expect(w.characters.some((x) => x.role === 'protagonist')).toBe(false);
    expect(text(requestsOf('world_cast').at(-1))).toContain('没有固定的主角');
  });

  it('剧情图和设定集的选项：不用数值、线性、设定集 0 条、开场地点', async () => {
    await boot();
    const summary = await client.stream(
      'createWorld',
      {
        seed: '雾中的灯塔',
        options: {
          locations: { locations: [{ name: '旧码头', description: '雾里的木栈桥' }] },
          plot: { variables: false, control: 'linear', endings: 2, branching: 'few' },
          lore: { count: 0 },
          opening: { location: '旧码头' },
        },
      },
      () => {},
    );
    const w = await world(summary.id);
    expect(w.summary.status).toBe('ready');
    expect(w.variables).toEqual([]);
    expect(w.graph?.control).toBe('linear');
    expect(w.lore).toEqual([]);
    expect(requestsOf('world_lore')).toHaveLength(0);
    const plotPrompt = text(requestsOf('plot_graph').at(-1));
    expect(plotPrompt).toContain('这个故事不用数值');
    expect(plotPrompt).toContain('2 个结局');
    expect(w.opening?.locationId).toBe(w.locations.find((x) => x.name === '旧码头')?.id);
  });
});

describe('每一步用哪个模型、附加要求（20.2、20.11）', () => {
  it('世界里选的优先，再退回设置里每一步的默认，都没有用「创世」职责；附加要求只给这一步', async () => {
    await boot();
    await client.call('saveGenesisSettings', {
      settings: {
        models: { worldview: { endpointId, model: 'mock-big' }, lore: { endpointId, model: 'mock-big' } },
        notes: { worldview: '设置里的附加要求', locations: '地点要有一个在水下' },
      },
    });
    expect((await client.call('getSettings')).genesis.models.worldview?.model).toBe('mock-big');
    const summary = await client.stream(
      'createWorld',
      {
        seed: '雾中的灯塔',
        options: {
          models: { lore: { endpointId, model: 'mock-chat' } },
          notes: { worldview: '世界里的附加要求' },
          extra: '整个世界都在下雨',
        },
      },
      () => {},
    );
    const modelOf = (schema: string) => (requestsOf(schema).at(-1) as { model?: string } | undefined)?.model;
    expect((server.requests.find((r) => text(r).includes('世界里的附加要求')) as { model?: string }).model).toBe('mock-big');
    expect(modelOf('world_lore')).toBe('mock-chat');
    expect(modelOf('world_cast')).toBe('mock-chat');
    const wv = server.requests.filter((r) => text(r).includes('世界里的附加要求'));
    expect(wv).toHaveLength(1);
    expect(server.requests.some((r) => text(r).includes('设置里的附加要求'))).toBe(false);
    expect(text(requestsOf('world_locations').at(-1))).toContain('地点要有一个在水下');
    expect(server.requests.filter((r) => text(r).includes('地点要有一个在水下'))).toHaveLength(1);
    // 其他要求每一步都带
    expect(text(requestsOf('world_cast').at(-1))).toContain('整个世界都在下雨');
    const w = await world(summary.id);
    expect(w.manifest.models).toEqual(expect.arrayContaining(['模拟服务 / mock-big', '模拟服务 / mock-chat']));

    // 世界的设置里改每一步的模型和附加要求
    const w2 = await client.call('saveWorldSettings', { worldId: summary.id, models: { cast: { endpointId, model: 'mock-big' } }, notes: { cast: '反派再狠一点', lore: '  ' } });
    expect(w2.options.models).toEqual({ cast: { endpointId, model: 'mock-big' } });
    expect(w2.options.notes).toEqual({ cast: '反派再狠一点' });
    await client.stream('runGenesis', { worldId: summary.id, steps: ['cast'] }, () => {});
    const last = server.requests.at(-1) as { model?: string };
    expect(last.model).toBe('mock-big');
    expect(text(last)).toContain('反派再狠一点');
  });
});

describe('向导（20.3）', () => {
  it('在停靠点停下来等你看；可以重抽；「继续」接着往下；「剩下的一口气生成完」不再停', async () => {
    await boot();
    const summary = await client.stream('createWorld', { seed: '雾中的灯塔', mode: 'wizard', options: { cast: { count: 2 } } }, () => {});
    expect(summary.mode).toBe('wizard');
    let w = await world(summary.id);
    expect(statusOf(w)).toMatchObject({ brief: 'review', worldview: 'pending', cast: 'pending' });
    expect(w.summary.status).toBe('generating');
    expect(w.summary.running).toBe(false);
    expect(w.manifest.genesis.stops).toEqual(['brief', 'worldview', 'castLocations', 'plot', 'loreOpening']);
    const calls = server.requests.length;

    // 重抽这一步：还是停在这里
    await client.stream('runGenesis', { worldId: summary.id, steps: ['brief'], note: '换个基调' }, () => {});
    w = await world(summary.id);
    expect(statusOf(w)).toMatchObject({ brief: 'review', worldview: 'pending' });
    expect(server.requests.length).toBe(calls + 1);

    // 继续：简报算看过了，世界观写完停下
    await client.stream('runGenesis', { worldId: summary.id, confirm: true }, () => {});
    w = await world(summary.id);
    expect(statusOf(w)).toMatchObject({ brief: 'done', worldview: 'review', cast: 'pending' });

    // 继续：角色和地点一起写，一起停
    await client.stream('runGenesis', { worldId: summary.id, confirm: true }, () => {});
    w = await world(summary.id);
    expect(statusOf(w)).toMatchObject({ worldview: 'done', cast: 'review', locations: 'review', plot: 'pending' });
    // 素材默认等你点「继续」才画：这时清单里还没有立绘和背景
    let assets = await client.call('assetsView', { worldId: summary.id });
    expect(assets.slots.filter((s) => s.kind === 'sprite' || s.kind === 'background')).toHaveLength(0);
    // 停在这里也能改：手改的照样锁住
    const lin = w.characters[1];
    if (!lin) throw new Error('角色不够');
    w = (await client.call('saveWorldPart', { worldId: summary.id, part: 'character', base: w.revs[`character:${lin.id}`], data: { ...lin, summary: '我改过的' } })).world;
    expect(w.characters[1]?._meta.locked).toContain('summary');

    // 继续：剧情图停下来；设定集不依赖剧情图，但要等剧情图看过再写（按停靠点的顺序）
    await client.stream('runGenesis', { worldId: summary.id, confirm: true }, () => {});
    w = await world(summary.id);
    expect(statusOf(w)).toMatchObject({ cast: 'done', locations: 'done', plot: 'review', lore: 'pending', opening: 'pending' });

    // 剩下的一口气生成完
    await client.stream('runGenesis', { worldId: summary.id, finish: true }, () => {});
    w = await world(summary.id);
    expect(Object.values(statusOf(w)).every((s) => s === 'done')).toBe(true);
    expect(w.summary.status).toBe('ready');
    expect(w.manifest.genesis.stops).toEqual([]);
    expect(w.characters[1]?.summary).toBe('我改过的');
    assets = await client.call('assetsView', { worldId: summary.id });
    expect(assets.slots.some((s) => s.kind === 'background')).toBe(true);
  });

  it('设置成"写完就画"：停下来的时候素材就进清单；向导只停在选了的几步', async () => {
    await boot();
    await client.call('saveGenesisSettings', { settings: { wizardAssets: 'immediate', stops: ['castLocations'] } });
    const summary = await client.stream('createWorld', { seed: '雾中的灯塔', mode: 'wizard', options: { cast: { count: 2 } } }, () => {});
    const w = await world(summary.id);
    expect(statusOf(w)).toMatchObject({ brief: 'done', worldview: 'done', cast: 'review', locations: 'review', plot: 'pending' });
    const assets = await client.call('assetsView', { worldId: summary.id });
    expect(assets.slots.some((s) => s.kind === 'background')).toBe(true);
    // 不停在剧情图的时候，设定集和剧情图照常一起写
    await client.stream('runGenesis', { worldId: summary.id, confirm: true }, () => {});
    expect(Object.values(statusOf(await world(summary.id))).every((s) => s === 'done')).toBe(true);
    // 新建时另选的停靠点优先
    const s2 = await client.stream('createWorld', { seed: '雾中的灯塔', mode: 'wizard', stops: ['brief'] }, () => {});
    expect(statusOf(await world(s2.id))).toMatchObject({ brief: 'review', worldview: 'pending' });
  });
});

describe('手动模式（20.3）', () => {
  it('不调模型，直接是一个能编辑的空世界；让 AI 写一块只跑这一步；让 AI 加一个', async () => {
    await boot();
    const summary = await client.stream(
      'createWorld',
      { seed: '', title: '我的世界', mode: 'manual', options: { cast: { characters: [{ name: '阿远', summary: '回乡的记者' }] } } },
      () => {},
    );
    expect(server.requests).toHaveLength(0);
    let w = await world(summary.id);
    expect(w.summary.status).toBe('ready');
    expect(w.summary.mode).toBe('manual');
    expect(w.manifest.title).toBe('我的世界');
    expect(w.manifest.locked).toEqual(['title']);
    expect(w.characters.map((x) => x.name)).toEqual(['阿远']);
    expect(Object.values(statusOf(w)).every((s) => s === 'pending')).toBe(true);
    // 还没有风格：素材先不画
    expect((await client.call('assetsView', { worldId: summary.id })).slots).toHaveLength(0);

    // 让 AI 写简报：只跑这一步，世界名锁着不改，世界一直是建好的
    await client.stream('runGenesis', { worldId: summary.id, steps: ['brief'] }, () => {});
    w = await world(summary.id);
    expect(statusOf(w)).toMatchObject({ brief: 'done', worldview: 'pending' });
    expect(w.summary.status).toBe('ready');
    expect(w.manifest.title).toBe('我的世界');
    expect(w.brief?.genre).toBe('海港悬疑');
    expect((await client.call('assetsView', { worldId: summary.id })).slots.some((x) => x.kind === 'sprite')).toBe(true);

    // 让 AI 写地点（依赖的世界观没写也行）
    await client.stream('runGenesis', { worldId: summary.id, steps: ['locations'] }, () => {});
    w = await world(summary.id);
    expect(w.locations.length).toBeGreaterThan(0);
    expect(statusOf(w)).toMatchObject({ locations: 'done', worldview: 'pending', cast: 'pending' });

    // 让 AI 加一个角色、地点、设定条目
    const c = await client.stream('addEntity', { worldId: summary.id, kind: 'character', note: '一个反派' }, () => {});
    expect(c.world.characters.map((x) => x.id)).toContain(c.id);
    expect(c.world.characters.find((x) => x.id === c.id)?.name).toMatch(/^新角色/);
    expect(text(server.requests.at(-1))).toContain('一个反派');
    expect(text(server.requests.at(-1))).toContain('阿远');
    const l = await client.stream('addEntity', { worldId: summary.id, kind: 'location' }, () => {});
    expect(l.world.locations.at(-1)?.id).toBe(l.id);
    const e = await client.stream('addEntity', { worldId: summary.id, kind: 'lore' }, () => {});
    expect(e.world.lore.map((x) => x.id)).toEqual([e.id]);
    expect(e.world.summary.status).toBe('ready');
  });
});

describe('每个世界自己的编辑器设置（20.11）', () => {
  it('世界里另设的盖住全局的；清掉以后又用全局的', async () => {
    await boot();
    const summary = await client.stream('createWorld', { seed: '', mode: 'manual', options: { cast: { characters: [{ name: '阿远' }] } } }, () => {});
    let w = await world(summary.id);
    expect(w.editor.autoLock).toBe(true);
    w = await client.call('saveWorldSettings', { worldId: summary.id, editor: { autoLock: false, historyLimit: 3 } });
    expect(w.editor.autoLock).toBe(false);
    expect(w.manifest.editor).toEqual({ autoLock: false });
    const a = w.characters[0];
    if (!a) throw new Error('没有角色');
    w = (await client.call('saveWorldPart', { worldId: summary.id, part: 'character', base: w.revs[`character:${a.id}`], data: { ...a, summary: '改过' } })).world;
    expect(w.characters[0]?._meta.locked).toEqual(['name']);
    w = await client.call('saveWorldSettings', { worldId: summary.id, editor: null });
    expect(w.editor.autoLock).toBe(true);
    expect(w.manifest.editor).toBeUndefined();
  });
});

describe('素材估算（18.3）', () => {
  it('按分组的选项算：角色（指定的算在内）、地点个数按选项', () => {
    const settings = AssetSettings.parse({});
    const on = { image: true, music: false, voice: false };
    const e = estimateAssets({ cast: { count: 1, characters: [{ name: 'a' }, { name: 'b' }] }, locations: { count: 2 } }, settings, on);
    const more = estimateAssets({ cast: { count: 6 }, locations: { count: 8 } }, settings, on);
    expect(e.images.backgrounds).toEqual([2, 2]);
    expect(more.images.backgrounds).toEqual([8, 8]);
    expect(more.images.sprites[0]).toBeGreaterThan(e.images.sprites[0]);
  });
});
