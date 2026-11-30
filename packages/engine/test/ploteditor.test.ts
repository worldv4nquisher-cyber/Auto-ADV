/**
 * M5 第 3 步：剧情图编辑器（docs/ARCHITECTURE.md 20.6）。
 * 编辑用的纯计算（新幕 id、删幕和引用、用到数值的地方、自动排版、剧本预览），
 * 保存剧情图和剧本（幕的锁）、幕的位置、重抽剧情图时留下锁住的幕、AI 帮忙改剧情图、试玩、当前幕被删了。
 */
import { access, mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { type MockServer, startMockServer } from '@auto-adv/providers/testing';
import { type PlotGraph, PlotScene } from '@auto-adv/schema';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createPortPair, Engine, type EngineContract, MemorySecretStore, RpcClient, serveRpc, type WorldDetail } from '../src/index.ts';
import { autoLayout, NODE, nextSceneId, previewScene, removeScene, sceneRefs, variableRefs } from '../src/plot/edit.ts';
import { checkPlot } from '../src/plot/check.ts';
import { type WorldData, WorldStore } from '../src/world/store.ts';

const EXAMPLES = path.resolve(import.meta.dirname, '../../../examples/worlds');

const scene = (id: string, extra: Partial<PlotScene> = {}): PlotScene => PlotScene.parse({ id, title: id.toUpperCase(), ...extra });
const exit = (to: string, extra: Record<string, unknown> = {}) => ({ to, label: '', when: '', auto: false, set: [], ...extra });

/** a → b / c（c 带"到过 b"的条件），b → d，c → d，d 是结局。 */
function small(): PlotGraph {
  return {
    formatVersion: 1,
    premise: '',
    control: 'guided',
    start: 'sc_01',
    chapters: [{ id: 'ch_01', title: '一' }],
    scenes: [
      scene('sc_01', { exits: [exit('sc_02', { label: '去 B' }), exit('sc_03', { label: '去 C', set: [{ var: 'n', op: '+', value: 1 }] })], default: 'sc_02' }),
      scene('sc_02', { exits: [exit('sc_04')] }),
      scene('sc_03', { exits: [exit('sc_04', { if: { all: [{ visited: 'sc_02' }, { gte: ['n', 1] }] } }), exit('sc_02')] }),
      scene('sc_04', { ending: { kind: 'good', hidden: false, text: '' } }),
    ],
    threads: [{ id: 'thread_01', text: '伏笔', plant: 'sc_02', payoff: 'sc_04' }],
    _meta: { locked: [] },
  };
}

describe('编辑用的纯计算', () => {
  it('新幕的 id 接着最大的编号，跳过已经占用的', () => {
    const g = small();
    expect(nextSceneId(g)).toBe('sc_05');
    expect(nextSceneId(g, ['sc_05', 'sc_09'])).toBe('sc_10');
    expect(nextSceneId({ scenes: [] })).toBe('sc_01');
  });

  it('删幕之前列出引用；删掉以后指向它的出口、"到过"条件、默认出口、伏笔都去掉，剧本里的只列出来', () => {
    const g = small();
    const scripts = { sc_03: 'jump sc_02\n' };
    const refs = sceneRefs(g, scripts, 'sc_02');
    expect(refs.map((r) => [r.label, r.removable])).toEqual([
      ['「SC_01」的出口「去 B」', true],
      ['「SC_03」去「SC_04」的条件', true],
      ['「SC_03」的出口', true],
      ['「SC_03」的剧本第 1 行', false],
      ['伏笔「伏笔」的埋设', true],
    ]);
    const r = removeScene(g, scripts, 'sc_02');
    const byId = new Map(r.graph.scenes.map((s) => [s.id, s]));
    expect(byId.has('sc_02')).toBe(false);
    expect(byId.get('sc_01')?.exits.map((e) => e.to)).toEqual(['sc_03']);
    // 默认出口指向删掉的幕：去掉
    expect(byId.get('sc_01')?.default).toBeUndefined();
    // 条件里只去掉"到过 sc_02"，别的留下
    expect(byId.get('sc_03')?.exits).toEqual([exit('sc_04', { if: { all: [{ gte: ['n', 1] }] } })]);
    expect(r.graph.threads).toEqual([{ id: 'thread_01', text: '伏笔', payoff: 'sc_04' }]);
    expect(r.scripts).toEqual(scripts);
    // 删起点：换成剩下的第一幕；它自己的剧本也删掉
    const r2 = removeScene(g, { sc_01: 'narrate "a"\n' }, 'sc_01');
    expect(r2.graph.start).toBe('sc_02');
    expect(r2.scripts).toEqual({});
    expect(sceneRefs(g, {}, 'sc_01')[0]?.label).toContain('起点');
  });

  it('条件只剩"到过"那一项时整个去掉，auto 也关掉', () => {
    const g = small();
    const s3 = g.scenes[2] as PlotScene;
    s3.exits[0] = exit('sc_04', { if: { visited: 'sc_02' }, auto: true });
    const r = removeScene(g, {}, 'sc_02');
    expect(r.graph.scenes.find((s) => s.id === 'sc_03')?.exits).toEqual([exit('sc_04')]);
  });

  it('删数值之前列出用到它的地方', () => {
    const g = small();
    const refs = variableRefs(g, { sc_02: 'if {"gte": ["n", 2]}\n  narrate "x"\nset n +1\n' }, 'n');
    expect(refs.map((r) => r.label)).toEqual([
      '「SC_01」去「SC_03」的数值变化',
      '「SC_02」的剧本第 1 行',
      '「SC_02」的剧本第 3 行',
      '「SC_03」去「SC_04」的条件',
    ]);
    expect(variableRefs(g, {}, 'other')).toEqual([]);
  });

  it('自动排版：按从起点出发的步数分列，走不到的放最后一列；只排新的时已有的位置不动', () => {
    const g = small();
    g.scenes.push(scene('sc_09'));
    const col = NODE.w + NODE.gapX;
    const row = NODE.h + NODE.gapY;
    const all = autoLayout(g);
    expect(all).toEqual({
      sc_01: { x: 0, y: 0 },
      sc_02: { x: col, y: 0 },
      sc_03: { x: col, y: row },
      sc_04: { x: 2 * col, y: 0 },
      sc_09: { x: 3 * col, y: 0 },
    });
    const some = autoLayout(g, { sc_01: { x: 5, y: 7 }, sc_02: { x: col, y: 3 * row } }, false);
    expect(some.sc_01).toEqual({ x: 5, y: 7 });
    expect(some.sc_02).toEqual({ x: col, y: 3 * row });
    // 同一列已经排到第 3 行：新的放在下面
    expect(some.sc_03).toEqual({ x: col, y: 4 * row });
  });

  describe('剧本预览（不调模型）', () => {
    let world: WorldData;
    beforeAll(async () => {
      world = await new WorldStore(EXAMPLES).load('old_library');
    });

    it('照着手写剧本播到离开这一幕，选项选第一个能选的', () => {
      const graph = world.graph as PlotGraph;
      const events = previewScene({ graph, variables: world.variables, characters: world.characters, scene: 'sc_01', script: world.scripts.sc_01 });
      expect(events[0]?.kind).toBe('opening');
      expect(events[1]?.kind).toBe('jump');
      const lines = events.flatMap((e) => e.segments ?? []).filter((s) => s.kind === 'line');
      expect(lines[0]).toMatchObject({ characterId: 'char_lin', text: '……你也来找那本书？' });
      expect(lines.some((l) => l.kind === 'line' && l.text === '……找我？你这人真奇怪。')).toBe(true);
      // 没有离开这一幕
      expect(events.every((e) => !e.plot || e.plot.scene === 'sc_01')).toBe(true);
      // 链起来的事件，每个都接在上一个后面
      expect(events.every((e, i) => e.parentId === (i ? events[i - 1]?.id : null))).toBe(true);
    });

    it('编辑器里还没保存的剧本也能预览；没有剧本的幕只有开场', () => {
      const graph = world.graph as PlotGraph;
      const events = previewScene({ graph, variables: world.variables, characters: world.characters, scene: 'sc_04', script: 'narrate "试一试"\n' });
      expect(events.flatMap((e) => e.segments ?? []).some((s) => s.kind === 'narration' && s.text === '试一试')).toBe(true);
      expect(previewScene({ graph, variables: world.variables, characters: world.characters, scene: 'nope' })).toEqual([]);
      const ai = previewScene({ graph, variables: world.variables, characters: world.characters, scene: 'sc_04' });
      expect(ai.map((e) => e.kind).slice(0, 2)).toEqual(['opening', 'jump']);
    });
  });
});

// ───────────── 引擎 ─────────────

let dir: string;
let server: MockServer;
let engine: Engine;
let client: RpcClient<EngineContract>;

async function setup() {
  dir = await mkdtemp(path.join(os.tmpdir(), 'auto-adv-ploteditor-'));
  server = await startMockServer({ chunkDelayMs: 0 });
  engine = new Engine({ dataDir: dir, secrets: new MemorySecretStore(), callLogFile: ':memory:' });
  const [a, b] = createPortPair();
  serveRpc(a, engine.handlers());
  client = new RpcClient<EngineContract>(b);
  const ep = await client.call('saveEndpoint', { name: '模拟服务', baseURL: server.baseURL, models: ['mock-chat'], currency: 'CNY', pricing: {} });
  await client.call('setRole', { role: 'default', route: { endpointId: ep.id, model: 'mock-chat' } });
  const summary = await client.stream('createWorld', { seed: '雾中的灯塔', preset: 'mystery', options: { cast: { count: 2 } } }, () => {});
  return summary.id;
}

afterEach(async () => {
  client?.close();
  engine?.close();
  await server?.close();
  if (dir) await rm(dir, { recursive: true, force: true, maxRetries: 5 });
  (client as unknown) = undefined;
  (engine as unknown) = undefined;
  (server as unknown) = undefined;
  dir = '';
});

const world = (id: string) => client.call('getWorld', { id });
const graphOf = (w: WorldDetail) => w.graph as PlotGraph;
const savePlot = (w: WorldDetail, graph: PlotGraph, scripts: Record<string, string> = w.scripts, unlocked?: string[]) =>
  client.call('saveWorldPart', { worldId: w.manifest.id, part: 'plot', base: w.revs.plot, data: { graph, scripts }, ...(unlocked ? { unlocked } : {}) });
const exists = (p: string) =>
  access(p).then(
    () => true,
    () => false,
  );
const lastPrompt = (marker: string) => JSON.stringify([...server.requests].reverse().find((r) => JSON.stringify(r).includes(marker)) ?? null);

describe('保存剧情图（20.6）', () => {
  it('手改的字段自动锁住（改了剧本算 script），点开过锁的不锁；剧本写进文件，清空了就删掉；幕的位置单独存', async () => {
    const worldId = await setup();
    let w = await world(worldId);
    expect(w.scripts).toEqual({});
    expect(w.layout).toEqual({});
    const g = structuredClone(graphOf(w));
    const s2 = g.scenes.find((s) => s.id === 'sc_02') as PlotScene;
    s2.title = '手改的标题';
    s2.what = '手改的内容';
    let r = await savePlot(w, g, { sc_02: 'narrate "手写的"\n' }, ['sc_02:what']);
    w = r.world;
    const saved = graphOf(w).scenes.find((s) => s.id === 'sc_02');
    expect(saved?.title).toBe('手改的标题');
    expect(saved?._meta?.locked).toEqual(['title', 'script']);
    expect(saved?._meta?.generatedBy).toBe('user');
    // 没改的幕没有 _meta
    expect(graphOf(w).scenes.find((s) => s.id === 'sc_03')?._meta).toBeUndefined();
    const file = path.join(dir, 'worlds', worldId, 'plot', 'scenes', 'sc_02.adv');
    expect(await readFile(file, 'utf8')).toBe('narrate "手写的"\n');
    expect(w.scripts).toEqual({ sc_02: 'narrate "手写的"\n' });
    // 版本号对不上：被别处改过
    await expect(savePlot({ ...w, revs: { ...w.revs, plot: 'old' } }, graphOf(w))).rejects.toThrow();
    // 清空剧本：文件删掉（进历史）
    r = await savePlot(w, graphOf(w), {});
    w = r.world;
    expect(await exists(file)).toBe(false);
    expect(w.scripts).toEqual({});
    // 两幕用同一个剧本文件、幕 id 重复：不能存
    const dup = structuredClone(graphOf(w));
    dup.scenes.push({ ...(dup.scenes[0] as PlotScene) });
    await expect(savePlot(w, dup)).rejects.toThrow('重复');
    // 幕的位置：不进历史，也不改剧情图的版本号
    await client.call('savePlotLayout', { worldId, scenes: { sc_01: { x: 10, y: 20 } } });
    const w2 = await world(worldId);
    expect(w2.layout).toEqual({ sc_01: { x: 10, y: 20 } });
    expect(w2.revs.plot).toBe(w.revs.plot);
  });

  it('重抽剧情图：锁住的幕 id 和锁住的字段不变，锁住的出口指向的幕还在，数值表不变', async () => {
    const worldId = await setup();
    let w = await world(worldId);
    const g = structuredClone(graphOf(w));
    const s4 = g.scenes.find((s) => s.id === 'sc_04') as PlotScene;
    s4.title = '我定的标题';
    s4._meta = { locked: ['exits'] };
    w = (await savePlot(w, g)).world;
    expect(graphOf(w).scenes.find((s) => s.id === 'sc_04')?._meta?.locked).toEqual(['exits', 'title']);
    const vars = w.variables;
    await client.stream('runGenesis', { worldId, steps: ['plot'] }, () => {});
    expect(lastPrompt('已经定了的幕')).toContain('写进 scenes 时 id 填 sc_04');
    w = await world(worldId);
    const after = graphOf(w).scenes.find((s) => s.id === 'sc_04');
    expect(after?.title).toBe('我定的标题');
    expect(after?.exits).toEqual(s4.exits);
    for (const e of after?.exits ?? []) expect(graphOf(w).scenes.some((s) => s.id === e.to)).toBe(true);
    expect(w.variables).toEqual(vars);
    expect(checkPlot({ graph: graphOf(w), variables: w.variables }).errors).toEqual([]);
  });
});

describe('AI 帮忙改剧情图（20.6）', () => {
  it('重写一幕：id、出口、要点 id 不变，锁住的字段盖回去；不保存，只返回草稿和模型写的字段', async () => {
    const worldId = await setup();
    const w = await world(worldId);
    const g = structuredClone(graphOf(w));
    const s2 = g.scenes.find((s) => s.id === 'sc_02') as PlotScene;
    s2.done = '草稿里手改的';
    s2._meta = { locked: ['done'] };
    const chunks: number[] = [];
    const r = await client.stream('plotAssist', { worldId, graph: g, op: { kind: 'rewrite', scene: 'sc_02' }, note: '更紧张一点' }, (c) => chunks.push(c.chars));
    expect(chunks.length).toBeGreaterThan(0);
    expect(lastPrompt('要重写的幕')).toContain('更紧张一点');
    const next = r.graph.scenes.find((s) => s.id === 'sc_02');
    expect(next?.title).toBe('同行·改');
    expect(next?.done).toBe('草稿里手改的');
    expect(next?.exits).toEqual(s2.exits);
    expect(next?.points.map((p) => p.id)).toEqual([s2.points[0]?.id]);
    expect(next?.chapter).toBe(s2.chapter);
    expect(r.changed).toEqual(['sc_02']);
    expect(r.written).toContain('sc_02:title');
    expect(r.written).not.toContain('sc_02:done');
    expect(r.written).not.toContain('sc_02:exits');
    // 别的幕原样
    expect(r.graph.scenes.filter((s) => s.id !== 'sc_02')).toEqual(g.scenes.filter((s) => s.id !== 'sc_02'));
    // 没保存
    expect(graphOf(await world(worldId)).scenes.find((s) => s.id === 'sc_02')?.title).toBe('同行');
    // 整幕锁住的不能重写
    s2._meta = { locked: ['*'] };
    await expect(client.stream('plotAssist', { worldId, graph: g, op: { kind: 'rewrite', scene: 'sc_02' } }, () => {})).rejects.toThrow('整幕锁住');
  });

  it('重写有手写剧本的幕：模型少写了要点，按原来的补上，剧本里用到的要点 id 都还在', async () => {
    const worldId = await setup();
    const g = structuredClone(graphOf(await world(worldId)));
    const s2 = g.scenes.find((s) => s.id === 'sc_02') as PlotScene;
    s2.points = [
      { id: 'sc_02_1', text: '甲' },
      { id: 'sc_02_2', text: '乙' },
    ];
    const r = await client.stream('plotAssist', { worldId, graph: g, scripts: { sc_02: 'point sc_02_1\n旁白：一\npoint sc_02_2\n旁白：二\n' }, op: { kind: 'rewrite', scene: 'sc_02' } }, () => {});
    expect(lastPrompt('要重写的幕')).toContain('points 也写 2 条');
    expect(r.graph.scenes.find((s) => s.id === 'sc_02')?.points.map((p) => p.id)).toEqual(['sc_02_1', 'sc_02_2']);
    // 没有剧本时照模型写的
    const r2 = await client.stream('plotAssist', { worldId, graph: g, scripts: {}, op: { kind: 'rewrite', scene: 'sc_02' } }, () => {});
    expect(r2.graph.scenes.find((s) => s.id === 'sc_02')?.points.map((p) => p.id)).toEqual(['sc_02_1']);
  });

  it('插一幕：前一幕的出口改成通往新幕，新幕接着去原来的后一幕', async () => {
    const worldId = await setup();
    const w = await world(worldId);
    const g = graphOf(w);
    const r = await client.stream('plotAssist', { worldId, graph: g, op: { kind: 'insert', from: 'sc_02', to: 'sc_04' } }, () => {});
    expect(r.changed).toEqual(['sc_07', 'sc_02']);
    const ids = r.graph.scenes.map((s) => s.id);
    expect(ids.indexOf('sc_07')).toBe(ids.indexOf('sc_02') + 1);
    expect(r.graph.scenes.find((s) => s.id === 'sc_02')?.exits.map((e) => e.to)).toEqual(['sc_07']);
    const fresh = r.graph.scenes.find((s) => s.id === 'sc_07');
    expect(fresh?.title).toMatch(/^过渡/);
    expect(fresh?.chapter).toBe('ch_01');
    expect(fresh?.exits.map((e) => e.to)).toEqual(['sc_04']);
    expect(checkPlot({ graph: r.graph, variables: w.variables }).errors).toEqual([]);
    await expect(client.stream('plotAssist', { worldId, graph: g, op: { kind: 'insert', from: 'sc_02', to: 'sc_05' } }, () => {})).rejects.toThrow('没有通往');
  });

  it('加一条支线：多一个出口，原来只有一条路时补上选项文字；支线回到主线或者以结局收尾', async () => {
    const worldId = await setup();
    const w = await world(worldId);
    const g = graphOf(w);
    const r = await client.stream('plotAssist', { worldId, graph: g, op: { kind: 'branch', from: 'sc_02', to: 'sc_04' } }, () => {});
    expect(r.changed).toEqual(['sc_02', 'sc_07', 'sc_08']);
    const from = r.graph.scenes.find((s) => s.id === 'sc_02');
    expect(from?.exits.map((e) => [e.to, e.label])).toEqual([
      ['sc_04', '照原来的打算'],
      ['sc_07', expect.stringMatching(/^走另一条路/)],
    ]);
    expect(r.graph.scenes.find((s) => s.id === 'sc_07')?.exits.map((e) => e.to)).toEqual(['sc_08']);
    expect(r.graph.scenes.find((s) => s.id === 'sc_08')?.exits.map((e) => e.to)).toEqual(['sc_04']);
    expect(checkPlot({ graph: r.graph, variables: w.variables }).errors).toEqual([]);
    // 不给回到哪：以新结局收尾
    const r2 = await client.stream('plotAssist', { worldId, graph: g, op: { kind: 'branch', from: 'sc_03' } }, () => {});
    expect(r2.graph.scenes.find((s) => s.id === 'sc_08')?.ending?.kind).toBe('bad');
    expect(checkPlot({ graph: r2.graph, variables: w.variables }).errors).toEqual([]);
    // 结局没有出口，不能分支
    await expect(client.stream('plotAssist', { worldId, graph: g, op: { kind: 'branch', from: 'sc_05' } }, () => {})).rejects.toThrow('结局');
  });
});

describe('试玩和当前幕被删了（20.6、20.12 第 5 条）', () => {
  it('从某一幕试玩：数值按给的改，不进周目列表，下次列周目时清掉', async () => {
    const worldId = await setup();
    const w = await world(worldId);
    const aff = w.variables.find((v) => v.id.startsWith('affinity.'))?.id as string;
    const v = await client.call('startPlaythrough', { worldId, trial: { scene: 'sc_04', vars: { [aff]: 55 } } });
    expect(v.playthrough.trial).toBe(true);
    expect(v.playthrough.title).toBe('试玩：雾潮之夜');
    expect(v.adv?.scene?.id).toBe('sc_04');
    expect(v.adv?.vars[aff]).toBe(55);
    expect(v.path.map((e) => e.kind)).toEqual(['opening', 'jump']);
    expect(await client.call('listPlaythroughs', { worldId })).toEqual([]);
    await expect(client.call('getPlaythrough', { worldId, playthroughId: v.playthrough.id })).rejects.toThrow();
    // 数值类型不对、幕不存在：不能开始
    await expect(client.call('startPlaythrough', { worldId, trial: { scene: 'sc_04', vars: { [aff]: 'x' } } })).rejects.toThrow();
    await expect(client.call('startPlaythrough', { worldId, trial: { scene: 'nope' } })).rejects.toThrow();
  });

  it('当前幕在编辑器里删掉了：周目里提示选跳到哪一幕，跳过去接着演', async () => {
    const worldId = await setup();
    let w = await world(worldId);
    const v0 = await client.call('startPlaythrough', { worldId, mode: 'adv' });
    const ref = { worldId, playthroughId: v0.playthrough.id };
    expect(v0.adv?.scene?.id).toBe('sc_01');
    expect(v0.adv?.lost).toBeNull();
    await expect(client.call('advJump', { ...ref, scene: 'sc_02' })).rejects.toThrow();
    // 在第一幕里演了一拍
    await client.stream('advNext', ref, () => {});
    // 删掉第一幕，换一个新的第一幕
    const g = removeScene(graphOf(w), {}, 'sc_01').graph;
    g.scenes.unshift(scene('sc_09', { title: '新的开头', exits: [exit('sc_02', { label: '甲', when: '甲' }), exit('sc_03', { label: '乙', when: '乙' })] }));
    g.start = 'sc_09';
    w = (await savePlot(w, g)).world;
    expect(w.plotCheck?.errors ?? []).toEqual([]);
    const v1 = await client.call('getPlaythrough', ref);
    expect(v1.adv?.lost?.scene).toBe('sc_01');
    expect(v1.adv?.lost?.options.map((o) => o.id)).toEqual(['sc_09', 'sc_02', 'sc_03', 'sc_04']);
    const v2 = await client.call('advJump', { ...ref, scene: 'sc_03' });
    expect(v2.adv?.lost).toBeNull();
    expect(v2.adv?.scene?.id).toBe('sc_03');
    expect(v2.path.at(-1)?.kind).toBe('jump');
  });
});
