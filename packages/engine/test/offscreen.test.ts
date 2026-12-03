import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { type MockServer, startMockServer, storyReply } from '@auto-adv/providers/testing';
import { Character, Location, StorySettings, WorldManifest } from '@auto-adv/schema';
import { afterEach, describe, expect, it } from 'vitest';
import {
  createPortPair,
  Engine,
  type EngineContract,
  MemorySecretStore,
  type OffscreenRecord,
  type PlayEvent,
  type PlayRef,
  type PlayView,
  RpcClient,
  serveRpc,
} from '../src/index.ts';
import {
  arrivalNotes,
  experiencesOf,
  foldOffscreen,
  isTimeSkip,
  judgeOffscreen,
  leaksSecret,
  meanwhileSection,
  meanwhileSegments,
  OffscreenOut,
  offscreenDue,
  pickMeanwhile,
  pickOffscreen,
  returningSection,
} from '../src/play/offscreen.ts';
import { analyzeOffscreen, runTranscript } from '../src/play/observer/report.ts';
import { buildTimeline } from '../src/plot/stage.ts';
import type { WorldData } from '../src/world/store.ts';

// ───────────── 手拼的世界 ─────────────

const hero = Character.parse({ id: 'char_01', name: '沈默', role: 'protagonist' });
const lin = Character.parse({
  id: 'char_lin',
  name: '林夕',
  role: 'heroine',
  secrets: [{ id: 's1', text: '她的姐姐十年前在灯塔失踪，其实是自己离开的', knownBy: [] }],
  relationships: [{ to: 'char_01', type: '青梅竹马', affinity: 30 }],
});
const bai = Character.parse({ id: 'char_bai', name: '白鸦', role: 'rival' });
const zhou = Character.parse({ id: 'char_zhou', name: '老周', role: 'npc' });
const gu = Character.parse({ id: 'char_gu', name: '顾长风', role: 'npc' });
const library = Location.parse({ id: 'loc_lib', name: '图书馆', connections: ['loc_archive'] });
const archive = Location.parse({ id: 'loc_archive', name: '旧书库' });
const sea = Location.parse({ id: 'loc_sea', name: '海堤' });

const world: WorldData = {
  manifest: WorldManifest.parse({ id: 'w', title: '旧书库的约定', createdAt: '2026-01-01', updatedAt: '2026-01-01' }),
  brief: null,
  style: null,
  worldview: '',
  characters: [hero, lin, bai, zhou, gu],
  locations: [library, archive, sea],
  lore: [],
  graph: null,
  variables: [],
  scripts: {},
  opening: null,
};

let seq = 0;
const ev = (kind: PlayEvent['kind'], extra: Partial<PlayEvent> = {}): PlayEvent => ({
  id: `e${++seq}`,
  parentId: null,
  kind,
  createdAt: seq,
  ...extra,
});
const at = (present: string[], locationId = 'loc_lib') => ({ locationId, presentCharacterIds: present });
/** 一条路径：开场在图书馆（沈默、林夕），然后 n 拍。 */
const pathOf = (n: number, present = ['char_01', 'char_lin']): PlayEvent[] => [
  ev('opening', { scene: at(present) }),
  ...Array.from({ length: n }, () => ev('ai', { segments: [{ kind: 'narration' as const, text: '雾很大。' }] })),
];

const out = (characters: unknown[], worldText = '') => OffscreenOut.parse({ characters, world: worldText });
const judgeCtx = (over: Partial<Parameters<typeof judgeOffscreen>[1]> = {}) => ({
  world,
  picked: [bai, zhou],
  protagonist: hero,
  scene: at(['char_01', 'char_lin']),
  beat: 6,
  major: false,
  reveals: new Map<string, Set<string>>(),
  ...over,
});

const record = (eventId: string, beat: number, entries: Partial<OffscreenRecord['entries'][number]>[], worldText = ''): OffscreenRecord => ({
  id: `off_${eventId}`,
  eventId,
  beat,
  time: null,
  entries: entries.map((e) => ({
    characterId: 'char_bai',
    locationId: 'loc_sea',
    where: '海堤',
    did: '在海堤上等一艘船',
    mood: '焦躁',
    condition: '',
    goal: '',
    relations: [],
    learned: [],
    hook: null,
    show: false,
    ...e,
  })),
  world: worldText,
  rejected: [],
  callId: null,
  createdAt: beat,
});

describe('离屏推演：命令行的报告和全文记录（25.3）', () => {
  it('推演几次、驳回几处、「与此同时」几段、回场后提没提', () => {
    const p = pathOf(2);
    const off = { ...record(p[1]?.id ?? '', 1, [{ did: '去码头打听那艘没有名字的船' }], '起雾了'), rejected: ['老周：没写这段时间做了什么'] };
    const other = record('不在路径上', 1, [{ did: '另一条分支' }]);
    const mw = ev('meanwhile', {
      meanwhile: { recordId: off.id, characterId: 'char_bai', locationId: 'loc_sea' },
      segments: [{ kind: 'narration', text: '海堤上风很大。' }],
    });
    const back = ev('ai', {
      scene: at(['char_01', 'char_lin', 'char_bai']),
      segments: [{ kind: 'line', characterId: 'char_bai', name: '白鸦', text: '我去码头打听过了，那艘船没有名字。' }],
    });
    const full = [...p, mw, back];
    expect(analyzeOffscreen(world, full, [off, other])).toEqual({ runs: 1, entries: 1, rejected: 1, meanwhile: 1, returned: 1, mentioned: 1 });
    const md = runTranscript(world, full, [off]);
    expect(md).toContain('### 与此同时 · 白鸦');
    expect(md).toContain('> 🌐 离屏推演（第 1 拍）');
    expect(md).toContain('> 白鸦 @ 海堤：去码头打听那艘没有名字的船（焦躁）');
    expect(md).toContain('> 驳回：老周：没写这段时间做了什么');
    // 「与此同时」不算一拍
    expect(md).toContain('## 第 3 拍');
    expect(md).not.toContain('## 第 4 拍');
  });
});

describe('离屏推演：什么时候推演、推演谁（25.3）', () => {
  it('故事时间往前跳', () => {
    expect(isTimeSkip('第 1 天夜里', '第 2 天夜里')).toBe(true);
    expect(isTimeSkip('第二天傍晚', '第二天夜里')).toBe(false);
    expect(isTimeSkip('傍晚', '三天后')).toBe(true);
    expect(isTimeSkip('傍晚', '第二天清晨')).toBe(true);
    expect(isTimeSkip(null, '夜里')).toBe(false);
    expect(isTimeSkip('夜里', '夜里')).toBe(false);
    expect(isTimeSkip('上午', '过了两个月')).toBe(true);
  });

  it('每隔几拍推演一次；时间跳过时马上推演；同一拍不推演两次', () => {
    const story = { offscreenEvery: 3, offscreenOnTimeSkip: true };
    const p2 = pathOf(2);
    expect(offscreenDue(p2, foldOffscreen(p2, []), story)).toBe(false);
    const p3 = pathOf(3);
    expect(offscreenDue(p3, foldOffscreen(p3, []), story)).toBe(true);
    const done = foldOffscreen(p3, [record(p3.at(-1)?.id ?? '', 3, [])]);
    expect(offscreenDue(p3, done, story)).toBe(false);
    // 第 4 拍故事时间跳到第二天：不用等满 3 拍
    const p4 = [...p3, ev('ai', { beat: { plan: '', strategy: 'merged', time: '第 2 天' } })];
    (p3[1] as PlayEvent).beat = { plan: '', strategy: 'merged', time: '第 1 天' };
    expect(offscreenDue(p4, foldOffscreen(p4, [record(p3.at(-1)?.id ?? '', 3, [])]), story)).toBe(true);
    expect(offscreenDue(p4, foldOffscreen(p4, [record(p3.at(-1)?.id ?? '', 3, [])]), { ...story, offscreenOnTimeSkip: false })).toBe(false);
  });

  it('挑不在场的主要角色，出场过两拍的配角排在后面；主角、在场的、离开故事的不推演', () => {
    const p = [
      ev('opening', { scene: at(['char_01', 'char_lin', 'char_zhou']) }),
      ev('ai'),
      ev('ai'),
      ev('ai', { scene: at(['char_01', 'char_lin']) }),
      ev('ai', { segments: [{ kind: 'narration', text: '顾长风的名字又被提起。' }] }),
    ];
    const fold = foldOffscreen(p, []);
    const pick = (max: number, f = fold) =>
      pickOffscreen({ world, path: p, fold: f, scene: at(['char_01', 'char_lin']), protagonistId: 'char_01', max }).map((c) => c.id);
    // 白鸦是主要角色；老周出场过 3 拍；顾长风只被提到、没出场过，不算
    expect(pick(4)).toEqual(['char_bai', 'char_zhou']);
    expect(pick(1)).toEqual(['char_bai']);
    const gone = foldOffscreen(p, [record(p[2]?.id ?? '', 2, [{ major: true, did: '离开了雾港，再也不会回来' }])]);
    expect(pick(4, gone)).toEqual(['char_zhou']);
  });
});

describe('离屏推演：引擎裁决（25.3）', () => {
  it('地点、主角、在主线所在的地方', () => {
    const j = judgeOffscreen(
      out([
        { name: '白鸦', where: '海堤', did: '在海堤上等船', show: true, hook: { what: '托人送来一封信', inBeats: 50, target: '沈默' } },
        { name: '老周', where: '图书馆', did: '在家里修钟' },
        { name: '林夕', where: '旧书库', did: '翻书' },
      ]),
      judgeCtx(),
    );
    expect(j.entries).toHaveLength(2);
    expect(j.entries[0]).toMatchObject({ characterId: 'char_bai', locationId: 'loc_sea', where: '海堤', show: true });
    // 找上门的事：最多 20 拍以后，找的人对应到 id
    expect(j.entries[0]?.hook).toEqual({ what: '托人送来一封信', dueBeat: 26, targetId: 'char_01', locationId: null });
    // 主线就在图书馆：老周要在那里就该出场了
    expect(j.entries[1]).toMatchObject({ characterId: 'char_zhou', locationId: null, where: '不明' });
    expect(j.rejected.join('\n')).toMatch(/老周.*图书馆/);
    expect(j.rejected.join('\n')).toMatch(/林夕」不是这一次要推演的角色/);
  });

  it('不能写主角在场的事；不能死去或永久离开（设置里打开了才行）', () => {
    const j = judgeOffscreen(out([{ name: '白鸦', where: '海堤', did: '和沈默在海堤吵了一架' }, { name: '老周', did: '旧病复发，去世了' }]), judgeCtx());
    expect(j.entries).toEqual([]);
    expect(j.rejected).toHaveLength(2);
    expect(j.rejected[1]).toMatch(/死去或者永久离开/);
    const ok = judgeOffscreen(out([{ name: '老周', where: '路上', did: '旧病复发，去世了' }]), judgeCtx({ major: true }));
    expect(ok.entries[0]).toMatchObject({ characterId: 'char_zhou', major: true, locationId: null, where: '路上' });
    // "累死了"不算
    expect(judgeOffscreen(out([{ name: '老周', where: '海堤', did: '搬了一天货，累死了' }]), judgeCtx()).entries).toHaveLength(1);
  });

  it('别人的秘密不能就这样知道；已经揭开给他的可以', () => {
    expect(leaksSecret('听说林夕的姐姐其实是自己离开的', lin.secrets[0]?.text ?? '')).toBe(false);
    const said = '林夕的姐姐十年前在灯塔失踪，其实是自己离开的';
    const j = judgeOffscreen(out([{ name: '白鸦', where: '海堤', did: '在海堤上等船', learned: [said, '码头来了新的渡船'] }]), judgeCtx());
    expect(j.entries[0]?.learned).toEqual(['码头来了新的渡船']);
    expect(j.rejected[0]).toMatch(/秘密/);
    const known = judgeOffscreen(
      out([{ name: '白鸦', where: '海堤', did: '在海堤上等船', learned: [said] }]),
      judgeCtx({ reveals: new Map([['char_lin', new Set(['char_bai'])]]) }),
    );
    expect(known.entries[0]?.learned).toEqual([said]);
  });

  it('关系只变一点，最多两条；名字对不上的、没写做了什么的丢掉', () => {
    const j = judgeOffscreen(
      out([
        {
          name: '白鸦',
          where: '在路上',
          did: '去码头',
          relations: [
            { with: '老周', change: '近了', note: '一起喝了酒' },
            { with: '老周', change: '远了', note: '重复的' },
            { with: '不存在的人', change: '近了' },
            { with: '林夕', change: '冷淡了', note: '' },
            { with: '沈默', change: '近了', note: '超过两条' },
          ],
        },
        { name: '老周', where: '海堤' },
        { name: '白鸦', did: '重复的一条' },
      ]),
      judgeCtx(),
    );
    expect(j.entries).toHaveLength(1);
    expect(j.entries[0]?.relations).toEqual([
      { characterId: 'char_zhou', change: 'closer', note: '一起喝了酒' },
      { characterId: 'char_lin', change: 'colder', note: '' },
    ]);
    expect(j.rejected.join('\n')).toMatch(/老周：没写这段时间做了什么/);
  });
});

describe('离屏推演：折叠和用上（25.3）', () => {
  it('只算路径上的；回到场上或者过期以后，找上门的事就过去了；到期了标出来', () => {
    const p = pathOf(6);
    const off = record(p[2]?.id ?? '', 2, [{ hook: { what: '送来一封信', dueBeat: 4, targetId: 'char_01', locationId: null } }], '起风了');
    const other = record('不在路径上', 3, [{ did: '另一条分支上的事' }]);
    const fold = foldOffscreen(p, [off, other]);
    expect(fold.records).toHaveLength(1);
    expect(fold.states.get('char_bai')).toMatchObject({ where: '海堤', did: '在海堤上等一艘船', beat: 2, hook: { due: true, dueBeat: 4 } });
    expect(fold.world).toEqual([{ beat: 2, time: null, text: '起风了' }]);
    const section = meanwhileSection(world, fold, at(['char_01', 'char_lin']));
    expect(section).toContain('# 与此同时');
    expect(section).toContain('白鸦：在「海堤」；在海堤上等一艘船；心情：焦躁');
    expect(section).toContain('送来一封信（找沈默）——到期了，这一拍可以让它发生');
    expect(section).toContain('世界动态：起风了');
    // 第 5 拍白鸦回到场上：找上门的事算发生了
    const back = [...p.slice(0, 5), ev('ai', { scene: at(['char_01', 'char_lin', 'char_bai']) }), ev('ai')];
    expect(foldOffscreen(back, [off]).states.get('char_bai')?.hook).toBeNull();
    // 过期很久了
    expect(foldOffscreen(pathOf(30), [{ ...off, eventId: '' }]).states.size).toBe(0);
  });

  it('回到场上的人记得自己不在场时做的事；之后再离开又是新的一段', () => {
    const p = pathOf(4);
    const r1 = record(p[2]?.id ?? '', 2, [{ did: '去码头打听船', learned: ['船每逢雾潮出现'] }]);
    const away = foldOffscreen(p, [r1]);
    expect(experiencesOf(away, 'char_bai', false)).toEqual(['去码头打听船', '知道了：船每逢雾潮出现']);
    // 第 5 拍他登场
    const back = [...p, ev('ai', { scene: at(['char_01', 'char_lin', 'char_bai']) })];
    const fold = foldOffscreen(back, [r1]);
    expect(experiencesOf(fold, 'char_bai', true)).toEqual(['去码头打听船', '知道了：船每逢雾潮出现']);
    expect(returningSection(world, fold, ['char_01', 'char_bai'])).toContain('- 白鸦：去码头打听船；知道了：船每逢雾潮出现');
    // 从开场一直在场的人没有离屏经历
    expect(experiencesOf(fold, 'char_lin', true)).toEqual([]);
  });

  it('很远的人突然出现时提醒导演；相连的地点不算', () => {
    const p = pathOf(3);
    const fold = foldOffscreen(p, [record(p[1]?.id ?? '', 1, [{}]), record(p[2]?.id ?? '', 2, [{ characterId: 'char_zhou', locationId: 'loc_archive', where: '旧书库' }])]);
    const notes = arrivalNotes(world, fold, at(['char_01']), at(['char_01', 'char_bai', 'char_zhou']));
    expect(notes).toHaveLength(1);
    expect(notes[0]).toMatch(/白鸦离屏时在「海堤」，这一拍突然出现在「图书馆」/);
  });

  it('「与此同时」：够了拍数、最近一次推演里标了值得一看、还没演过、不在场', () => {
    const p = pathOf(8);
    const r = record(p[6]?.id ?? '', 6, [{ show: true }, { characterId: 'char_zhou', show: true }]);
    const fold = foldOffscreen(p, [r]);
    expect(pickMeanwhile(p, fold, { every: 8, present: ['char_01'] })?.entry.characterId).toBe('char_bai');
    expect(pickMeanwhile(p, fold, { every: 9, present: ['char_01'] })).toBeNull();
    expect(pickMeanwhile(p, fold, { every: 8, present: ['char_bai'] })?.entry.characterId).toBe('char_zhou');
    const shown = [...p, ev('meanwhile', { meanwhile: { recordId: r.id, characterId: 'char_bai', locationId: 'loc_sea' } }), ...pathOf(8).slice(1)];
    expect(pickMeanwhile(shown, foldOffscreen(shown, [r]), { every: 8, present: [] })?.entry.characterId).toBe('char_zhou');
    expect(pickMeanwhile(shown, foldOffscreen(shown, [r]), { every: 9, present: [] })).toBeNull();
  });

  it('插叙的正文：他自己的台词认出来，其余是旁白', () => {
    expect(meanwhileSegments('与此同时，海堤。\n白鸦：「再等一晚。」\n沈默：不是他的台词', bai)).toEqual([
      { kind: 'narration', text: '与此同时，海堤。' },
      { kind: 'line', characterId: 'char_bai', name: '白鸦', text: '再等一晚。' },
      { kind: 'narration', text: '沈默：不是他的台词' },
    ]);
  });

  it('舞台：标题卡「与此同时」，换到他所在的地方、只有他的立绘，演完回到主线的画面', () => {
    const p: PlayEvent[] = [
      ev('opening', { scene: at(['char_01', 'char_lin']), segments: [{ kind: 'narration', text: '图书馆里很安静。' }] }),
      ev('meanwhile', {
        segments: [
          { kind: 'narration', text: '海风很冷。' },
          { kind: 'line', characterId: 'char_bai', name: '白鸦', text: '再等一晚。' },
        ],
        meanwhile: { recordId: 'r', characterId: 'char_bai', locationId: 'loc_sea' },
      }),
      ev('ai', { segments: [{ kind: 'narration', text: '回到图书馆。' }] }),
    ];
    const t = buildTimeline(p, { characters: world.characters, auto: { protagonistId: null } });
    const card = t.steps.find((s) => s.kind === 'card');
    expect(card?.card).toEqual({ title: '与此同时', chapter: '白鸦' });
    const inside = t.steps.filter((s) => s.eventId === p[1]?.id && s.kind === 'text');
    expect(inside.map((s) => s.view.bg?.id)).toEqual(['loc_sea', 'loc_sea']);
    expect(inside[1]?.view.sprites.map((s) => s.characterId)).toEqual(['char_bai']);
    const after = t.steps.at(-1);
    expect(after?.view.bg?.id).toBe('loc_lib');
    expect(after?.view.sprites.map((s) => s.characterId).sort()).toEqual(['char_01', 'char_lin']);
    expect(t.backlog.some((b) => b.kind === 'note' && b.label === '与此同时')).toBe(true);
  });
});

// ───────────── 接上引擎 ─────────────

let dir: string;
let server: MockServer;
let engine: Engine;
let client: RpcClient<EngineContract>;
let open = false;
/** 模拟导演：白鸦一直不在场，放行以后他登场。 */
let baiBack = false;

async function teardown() {
  if (!open) return;
  open = false;
  client.close();
  engine.close();
  await server.close();
  await rm(dir, { recursive: true, force: true });
}
afterEach(teardown);

async function boot() {
  await teardown();
  open = true;
  baiBack = false;
  dir = await mkdtemp(path.join(os.tmpdir(), 'auto-adv-offscreen-'));
  server = await startMockServer({
    chunkDelayMs: 0,
    reply: (_last, info) => {
      if (info.schemaName !== 'director_plan') return undefined;
      const plan = JSON.parse(storyReply(info) ?? '{}') as { present: string[] };
      plan.present = plan.present.filter((n) => n !== '白鸦');
      if (baiBack) plan.present.push('白鸦');
      return JSON.stringify(plan);
    },
  });
  engine = new Engine({ dataDir: dir, secrets: new MemorySecretStore(), callLogFile: ':memory:' });
  const [a, b] = createPortPair();
  serveRpc(a, engine.handlers());
  client = new RpcClient<EngineContract>(b);
  const ep = await client.call('saveEndpoint', { name: '模拟服务', baseURL: server.baseURL, models: ['mock-chat'], currency: 'CNY', pricing: {} });
  await client.call('setRole', { role: 'default', route: { endpointId: ep.id, model: 'mock-chat' } });
  const summary = await client.stream('createWorld', { seed: '雾中的灯塔', preset: 'mystery', options: { cast: { count: 2, protagonistName: '阿远' } } }, () => {});
  // 白鸦改成主要角色
  const w = await client.call('getWorld', { id: summary.id });
  const c = w.characters.find((x) => x.name === '白鸦');
  if (!c) throw new Error('没有白鸦');
  await client.call('saveWorldPart', { worldId: summary.id, part: 'character', base: w.revs[`character:${c.id}`], data: { ...c, role: 'rival' } });
  return { worldId: summary.id, baiId: c.id };
}

async function until<T>(get: () => Promise<T> | T, pred: (v: T) => boolean, ms = 10_000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = await get();
    if (pred(v)) return v;
    if (Date.now() > end) throw new Error(`等待超时：${JSON.stringify(v).slice(0, 300)}`);
    await new Promise((r) => setTimeout(r, 10));
  }
}

type Req = { messages: { role: string; content: string }[] };
const reqs = () => server.requests as unknown as Req[];
const textOf = (r: Req) => r.messages.map((m) => m.content).join('\n');

describe('离屏推演：接上观察模式（25.3）', () => {
  it('每隔几拍在后台推演；导演看到「与此同时」；插叙一段；回到场上的人说得出自己做了什么；回退以后推演跟着消失', async () => {
    const { worldId, baiId } = await boot();
    await client.call('saveWorldSettings', { worldId, story: { offscreenEvery: 2, meanwhileEvery: 3 } });
    const v0 = await client.call('startPlaythrough', { worldId, mode: 'observer', observer: { maxBeatsPerMinute: 0, bufferAhead: 6 } });
    const ref: PlayRef = { worldId, playthroughId: v0.playthrough.id };
    const view = () => client.call('getPlaythrough', ref);
    await client.call('observerControl', { ...ref, action: 'play' });
    let v = await until(view, (x) => x.observer?.activity === 'buffered');
    await client.call('observerControl', { ...ref, action: 'pause' });
    await engine.play.flush(ref);

    // 推演请求：世界推演职责（没配用书记 → 默认），要推演的是不在场的白鸦
    const sims = reqs().filter((r) => JSON.stringify(r).includes('offscreen_sim'));
    expect(sims.length).toBeGreaterThan(0);
    expect(textOf(sims[0] as Req)).toContain('# 要推演的角色\n## 白鸦');
    expect(engine.calls.list().items.some((c) => c.tag === 'play.offscreen')).toBe(true);

    // 推演之后的导演提示词里有「与此同时」
    const directors = reqs().filter((r) => JSON.stringify(r).includes('director_plan'));
    expect(directors.some((r) => textOf(r).includes('# 与此同时（不在场的人，只有导演知道）\n- 白鸦：在「'))).toBe(true);

    // 「与此同时」插叙：白鸦在他推演时所在的地方
    v = await view();
    const mw = v.path.find((e) => e.kind === 'meanwhile');
    expect(mw?.meanwhile?.characterId).toBe(baiId);
    expect(mw?.segments?.some((s) => s.kind === 'line' && s.characterId === baiId)).toBe(true);
    expect(v.path.filter((e) => e.kind === 'ai').length).toBe(6);

    // 世界动态：观众读到哪里算到哪里
    expect(v.offscreen?.runs ?? 0).toBe(0);
    await client.call('observerRead', { ...ref, eventId: v.path.at(-1)?.id ?? '' });
    v = await view();
    expect(v.offscreen?.runs ?? 0).toBeGreaterThan(0);
    expect(v.offscreen?.characters[0]).toMatchObject({ characterId: baiId, mood: '心事重重' });
    expect(v.offscreen?.world.at(-1)?.text).toContain('港务局贴出告示');

    // 白鸦回到场上：写手的提示词里有他不在场时做的事，他自己说了出来
    baiBack = true;
    const before = reqs().length;
    await client.call('observerControl', { ...ref, action: 'play' });
    v = await until(view, (x) => x.path.filter((e) => e.kind === 'ai').length >= 7);
    await client.call('observerControl', { ...ref, action: 'pause' });
    await engine.play.flush(ref);
    const writers = reqs()
      .slice(before)
      .filter((r) => r.messages[0]?.content.includes('演员兼旁白'));
    expect(writers.some((r) => (r.messages[0]?.content ?? '').includes('# 刚回到场上的人不在场时做了什么'))).toBe(true);
    v = await view();
    const lines = v.path.flatMap((e) => (e.kind === 'ai' ? (e.segments ?? []) : []));
    expect(lines.some((s) => s.kind === 'line' && s.characterId === baiId && s.text.includes('我这几天没闲着'))).toBe(true);

    // 回退到第一拍：推演和插叙都不在路径上了
    const first = v.path.find((e) => e.kind === 'ai');
    v = await client.call('rewind', { ...ref, eventId: first?.id ?? '' });
    await client.call('observerRead', { ...ref, eventId: first?.id ?? '' });
    v = await view();
    expect(v.path.some((e) => e.kind === 'meanwhile')).toBe(false);
    expect(v.offscreen?.runs).toBe(0);
  });

  it('关掉观察模式的离屏模拟：不推演，没有世界动态', async () => {
    const { worldId } = await boot();
    await client.call('saveWorldSettings', { worldId, story: { offscreenEvery: 1, offscreenObserver: false } });
    const v0 = await client.call('startPlaythrough', { worldId, mode: 'observer', observer: { maxBeatsPerMinute: 0, bufferAhead: 3 } });
    const ref: PlayRef = { worldId, playthroughId: v0.playthrough.id };
    await client.call('observerControl', { ...ref, action: 'play' });
    const v: PlayView = await until(
      () => client.call('getPlaythrough', ref),
      (x) => x.observer?.activity === 'buffered',
    );
    await client.call('observerControl', { ...ref, action: 'pause' });
    await engine.play.flush(ref);
    expect(v.offscreen).toBeNull();
    expect(reqs().some((r) => JSON.stringify(r).includes('offscreen_sim'))).toBe(false);
  });

  it('自由对话默认不推演；打开以后推演，回复的提示词里带上', async () => {
    const { worldId } = await boot();
    expect(StorySettings.parse({}).offscreenChat).toBe(false);
    await client.call('saveWorldSettings', { worldId, story: { offscreenEvery: 1, offscreenChat: true } });
    const v0 = await client.call('startPlaythrough', { worldId, mode: 'chat' });
    const ref: PlayRef = { worldId, playthroughId: v0.playthrough.id };
    await client.stream('send', { ...ref, text: '我们去海边看看。' }, () => {});
    await engine.play.flush(ref);
    expect(reqs().some((r) => JSON.stringify(r).includes('offscreen_sim'))).toBe(true);
    await client.stream('send', { ...ref, text: '继续。' }, () => {});
    const last = reqs().filter((r) => r.messages[0]?.content.includes('演员兼旁白')).at(-1);
    expect(last?.messages[0]?.content).toContain('# 与此同时');
    // 自由对话没有侧栏
    expect((await client.call('getPlaythrough', ref)).offscreen).toBeNull();
  });
});
