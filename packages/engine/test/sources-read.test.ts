import { readdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { type MockServer, startMockServer, type MockServerOptions } from '@auto-adv/providers/testing';
import type { SourceChapter, SourceChunk, SourceNote } from '@auto-adv/schema';
import { afterEach, describe, expect, it } from 'vitest';
import type { SourceReadView } from '../src/api.ts';
import { createPortPair, Engine, type EngineContract, MemorySecretStore, RpcClient, serveRpc } from '../src/index.ts';
import { ChunkOut, chunkParts, findQuote, markedBody, matchForm, verify } from '../src/sources/extract.ts';
import { mergeNotes } from '../src/sources/merge.ts';

/** M6 第 3 步：分块抽取（23.3）。 */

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

async function boot(opts: MockServerOptions & { noModel?: boolean } = {}) {
  tmp = await mkdtemp(path.join(os.tmpdir(), 'auto-adv-read-'));
  const dataDir = path.join(tmp, 'data');
  const engine = new Engine({ dataDir, secrets: new MemorySecretStore(), callLogFile: ':memory:', sourceRetryBaseMs: 1 });
  const [a, b] = createPortPair();
  serveRpc(a, engine.handlers());
  const client = new RpcClient<EngineContract>(b);
  engines.push({ engine, client });
  server = await startMockServer({ chunkDelayMs: 0, ...opts });
  const ep = await client.call('saveEndpoint', {
    name: '模拟服务',
    baseURL: server.baseURL,
    models: ['mock-chat', 'mock-cheap'],
    currency: 'CNY',
    pricing: { 'mock-cheap': { input: 1, output: 2 } },
  });
  if (!opts.noModel) await client.call('setRole', { role: 'default', route: { endpointId: ep.id, model: 'mock-chat' } });
  return { engine, client, dataDir, endpointId: ep.id };
}

const FILLER = '雨水顺着屋檐滴下来，街上没有什么人，远处传来几声汽笛。';
const fill = (n: number) => Array.from({ length: n }, () => `　　${FILLER}`).join('\n\n');

/** 两卷六章，每章一千多字：分块大小 2000 时两章并成一块，一共四块。 */
function novel(): string {
  const lines = ['书名：潮汐旧信', '作者：灯塔看守', '', '第一卷 潮起', ''];
  const ch = (title: string, body: string[]) => lines.push(title, '', ...body.map((b) => `　　${b}`), '', fill(36), '');
  ch('第1章 雾港', ['沈遥站在旧邮局的门口，看着远处的灯塔。', '沈遥说：「今晚的潮水来得早。」', '老周把最后一箱货搬上船。', '老周说：“别在外面待太久，小遥。”']);
  ch('第2章 旧信', ['小遥打开了一封旧信。', '林夕说：「这封信没有寄出去……」']);
  ch('第3章 钟楼', ['林夕在钟楼上等了一夜。']);
  lines.push('第二卷 潮落', '');
  ch('第4章 修船', ['周叔在码头修船。', '周叔说：「灯塔又亮了！」']);
  ch('第5章 决定', ['沈遥决定去灯塔看看。', '林夕离开了雾港。']);
  ch('第6章 尾声', ['雾散了。']);
  return lines.join('\n');
}

async function importNovel(client: RpcClient<EngineContract>, text = novel()) {
  const file = path.join(tmp, '潮汐旧信.txt');
  await writeFile(file, text);
  await client.call('saveSourceSettings', { settings: { chunkSize: 2000 } });
  return client.call('importSource', { files: [{ file }] });
}

async function idle(client: RpcClient<EngineContract>, sourceId: string): Promise<SourceReadView> {
  for (let i = 0; i < 500; i++) {
    const v = await client.call('getSourceRead', { sourceId });
    if (v.state === 'idle') return v;
    await new Promise((r) => setTimeout(r, 20));
  }
  throw new Error('一直没读完');
}

/** 模拟服务收到的读块请求（prompt 里写着 schema 名）。 */
function chunkCalls(schema = 'source_chunk'): number {
  return (server?.requests ?? []).filter((b) => JSON.stringify(b).includes(`schema 名：${schema}`)).length;
}

describe('核对', () => {
  const chapters: SourceChapter[] = [
    { id: 'c0', title: '第1章', volume: '', start: 0, end: 40, role: 'story', skip: false },
    { id: 'c40', title: '第2章', volume: '', start: 40, end: 80, role: 'story', skip: false },
  ];
  const text = `${'沈遥说：「今晚的潮水来得早……」'.padEnd(40, '。')}${'老周说：“别待太久！”'.padEnd(40, '。')}`;
  const chunk: SourceChunk = { id: 'k1', hash: 'h', chapters: ['c0', 'c40'], ranges: [[0, 80]], chars: 80, role: 'story' };

  it('块里的几章用〔1〕〔2〕标出来', () => {
    const parts = chunkParts(chunk, chapters);
    expect(parts.map((p) => p.at)).toEqual([0, 40]);
    expect(markedBody(text, parts)).toMatch(/^〔1〕\n沈遥说[\s\S]*\n\n〔2〕\n老周说/);
  });

  it('台词比对不管引号、空白、全角半角、省略号的写法', () => {
    const form = matchForm(text);
    expect(findQuote(form, '今晚的潮水来得早...')).toBe(text.indexOf('今晚'));
    expect(findQuote(form, '「别待 太久!」')).toBe(text.indexOf('别待'));
    expect(findQuote(form, '今晚的潮水来得晚')).toBe(-1);
    expect(findQuote(form, '早')).toBe(-1);
  });

  it('找不到的台词、不在这一块的人丢掉，格式不对的条目丢掉，章号超出范围的算进第一章', () => {
    const parts = chunkParts(chunk, chapters);
    const v = verify(
      {
        people: [
          {
            name: '沈遥',
            aliases: ['小遥', '师父'],
            facts: ['邮递员', '邮递员'],
            relations: [{ to: '老周', relation: '邻居' }, { to: '不在这里的人', relation: '朋友' }],
            changes: [{ text: '受了伤', part: 2 }, { text: '迷了路' }, { text: '受了伤', part: 1 }, { text: '离开了', part: 9 }],
          },
          { name: '「老周」', aliases: [], facts: [], relations: [], changes: [] },
          { name: '', aliases: [], facts: ['没有名字'], relations: [], changes: [] },
        ],
        places: [{ name: '雾港', description: '港口' }, { name: '雾港', description: '重复的' }],
        terms: [],
        events: [
          { text: '沈遥看潮水', who: ['小遥', '路人甲'], where: '码头', weight: 5, fork: false, part: 9 },
          { text: '', who: [], where: '', weight: 1, fork: false },
        ],
        quotes: [
          { speaker: '小遥', text: '今晚的潮水来得早……' },
          { speaker: '老周', text: '别待太久!' },
          { speaker: '老周', text: '原文里没有这一句' },
          { speaker: '路人甲', text: '今晚的潮水来得早' },
        ],
        parts: [{ part: 2, summary: '老周劝她' }],
      },
      { mode: 'story', body: text, parts, generic: new Set(['师父']) },
    );
    expect(v.people.map((p) => p.name)).toEqual(['沈遥', '老周']);
    expect(v.people[0]?.facts).toEqual(['邮递员']);
    expect(v.people[0]?.relations).toEqual([{ to: '老周', relation: '邻居' }]);
    // 状态变化记下发生在第几章（从 0 数）；没写的算第一章，超出范围的算最后一章
    expect(v.people[0]?.changes).toEqual(['受了伤', '迷了路', '离开了']);
    expect(v.people[0]?.changeParts).toEqual([1, 0, 1]);
    // 模型写成一句话也认
    expect(ChunkOut.parse({ people: [{ name: '沈遥', changes: ['迷了路', { text: '受了伤', part: '2' }] }] }).people[0]?.changes).toEqual([{ text: '迷了路' }, { text: '受了伤', part: 2 }]);
    expect(v.places).toHaveLength(1);
    expect(v.events).toEqual([{ text: '沈遥看潮水', who: ['沈遥'], where: '码头', weight: 3, fork: false, part: 1 }]);
    // 台词存原文的样子，说话人换成正名
    expect(v.quotes).toEqual([
      { speaker: '沈遥', text: '今晚的潮水来得早……', at: text.indexOf('今晚') },
      { speaker: '老周', text: '别待太久！', at: text.indexOf('别待') },
    ]);
    expect(v.dropped).toEqual({ quotes: 2, names: 2, items: 2 });
    expect(v.parts.map((p) => p.summary)).toEqual(['', '老周劝她']);
  });
});

describe('合并', () => {
  const chapters: SourceChapter[] = [0, 100, 200, 300].map((start, i) => ({ id: `c${start}`, title: `第${i + 1}章`, volume: '', start, end: start + 100, role: 'story', skip: false }));
  const chunks: SourceChunk[] = [0, 100, 200, 300].map((start) => ({ id: `k${start}`, hash: `h${start}`, chapters: [`c${start}`], ranges: [[start, start + 100]], chars: 100, role: 'story' }));
  const note = (i: number, over: Partial<SourceNote>): SourceNote => ({
    formatVersion: 1,
    chunk: `k${i * 100}`,
    hash: `h${i * 100}`,
    prompt: 1,
    mode: 'story',
    model: 'e/m',
    modelLabel: 'm',
    createdAt: '',
    parts: [{ at: 0, chapter: `c${i * 100}`, summary: `第${i + 1}章的事` }],
    people: [],
    places: [],
    terms: [],
    events: [],
    quotes: [],
    dropped: { quotes: 0, names: 0, items: 0 },
    usage: { input: 0, output: 0, cost: null, currency: 'CNY' },
    ...over,
  });
  const P = (name: string, aliases: string[] = [], facts: string[] = []) => ({ name, aliases, facts, relations: [], changes: [], changeParts: [] });
  const notes = new Map<string, SourceNote>([
    ['k0', note(0, { people: [P('沈遥', ['小遥'], ['邮递员']), P('李青山', ['师父'])], places: [{ name: '雾港', kind: '', description: '港口' }], events: [{ text: '开头', who: ['沈遥'], where: '', weight: 2, fork: false, part: 0 }], quotes: [{ speaker: '沈遥', text: '潮水来了', at: 5 }] })],
    ['k100', note(1, { people: [P('小遥', [], ['会游泳']), P('王五', ['师父']), P('小王', [])], places: [{ name: '雾港', kind: '', description: '起雾的港口' }], events: [{ text: '小遥游泳', who: ['小遥', '王五'], where: '', weight: 3, fork: true, part: 0 }] })],
    // 同一块里两个人都被叫"阿王"：这个称呼不参与合并
    ['k200', note(2, { people: [P('王五', ['阿王']), P('王六', ['阿王'])] })],
    ['k300', note(3, { people: [P('阿王', []), P('沈遥', ['邮差'])] })],
  ]);
  const merge = (ops: Parameters<typeof mergeNotes>[0]['ops'] = []) =>
    mergeNotes({ chapters, chunks, notes, memory: [], generic: ['师父'], ops, volumes: {} });

  it('按名字和称呼并成一个人，泛称和同一块里指两个人的称呼不参与', () => {
    const m = merge();
    const names = m.people.map((p) => p.name);
    expect(names).toContain('沈遥');
    expect(names).toContain('李青山');
    expect(names).toContain('王五');
    expect(names).toContain('王六');
    expect(names).toContain('阿王');
    const yao = m.people.find((p) => p.name === '沈遥');
    expect(yao?.aliases.sort()).toEqual(['小遥', '邮差'].sort());
    expect(yao?.mentions).toBe(3);
    expect(yao?.facts.map((f) => f.text)).toEqual(['邮递员', '会游泳']);
    expect(yao?.first.chapter).toBe('c0');
    expect(yao?.last.chapter).toBe('c300');
    expect(yao?.quotes).toEqual([{ text: '潮水来了', at: 5, chapter: 'c0' }]);
    // 出现次数多的排前面
    expect(m.people[0]?.name).toBe('沈遥');
    // 地点按名字并
    expect(m.places).toHaveLength(1);
    expect(m.places[0]?.descriptions.map((d) => d.text)).toEqual(['港口', '起雾的港口']);
    expect(m.places[0]?.mentions).toBe(2);
    // 时间线：参与的人换成人物 id，带章节
    expect(m.events.map((e) => [e.text, e.chapter, e.fork])).toEqual([
      ['开头', 'c0', false],
      ['小遥游泳', 'c100', true],
    ]);
    expect(m.events[1]?.who).toEqual([yao?.id, m.people.find((p) => p.name === '王五')?.id]);
    expect(m.chapters).toEqual({ c0: '第1章的事', c100: '第2章的事', c200: '第3章的事', c300: '第4章的事' });
  });

  it('状态变化记在发生的那一章；不知道是哪一章的记在这一块的开头', () => {
    // 一块两章：第 3、4 章
    const two: SourceChunk = { id: 'k200', hash: 'h200', chapters: ['c200', 'c300'], ranges: [[200, 400]], chars: 200, role: 'story' };
    const n = note(2, {
      parts: [
        { at: 0, chapter: 'c200', summary: '' },
        { at: 100, chapter: 'c300', summary: '' },
      ],
      people: [{ ...P('林夕'), changes: ['离开了雾港', '受了伤'], changeParts: [1] }],
    });
    const m = mergeNotes({ chapters, chunks: [two], notes: new Map([['k200', n]]), memory: [], generic: [], ops: [], volumes: {} });
    expect(m.people[0]?.changes).toEqual([
      { text: '受了伤', at: 200, chapter: 'c200' },
      { text: '离开了雾港', at: 300, chapter: 'c300' },
    ]);
  });

  it('手动合并、拆开、改名、不是人物', () => {
    let m = merge([{ type: 'merge', names: ['阿王', '王五'] }]);
    expect(m.people.find((p) => p.name === '王五')?.aliases).toEqual(['阿王']);
    expect(m.people.some((p) => p.name === '阿王')).toBe(false);
    expect(m.people.find((p) => p.name === '王五')?.edited).toBe(true);

    // 拆出一个称呼：用这个称呼当正名的条目跟着走，别的条目还在原来的人物下面
    m = merge([{ type: 'split', names: ['小遥'] }]);
    expect(m.people.find((p) => p.name === '沈遥')?.aliases).toEqual(['邮差']);
    expect(m.people.find((p) => p.name === '沈遥')?.mentions).toBe(2);
    expect(m.people.find((p) => p.name === '小遥')?.facts.map((f) => f.text)).toEqual(['会游泳']);
    // 只是一个称呼（没有条目用它当正名）：从这个人物身上去掉
    m = merge([{ type: 'split', names: ['邮差'] }]);
    expect(m.people.find((p) => p.name === '沈遥')?.aliases).toEqual(['小遥']);
    expect(m.people.some((p) => p.name === '邮差')).toBe(false);

    m = merge([
      { type: 'rename', name: '小遥', to: '沈小遥' },
      { type: 'merge', names: ['沈小遥', '李青山'] },
      { type: 'drop', name: '小王' },
    ]);
    const renamed = m.people.find((p) => p.name === '沈小遥');
    expect(renamed?.aliases).toContain('李青山');
    expect(m.people.some((p) => p.name === '小王')).toBe(false);
    // 名字不在了的修改跳过
    expect(() => merge([{ type: 'merge', names: ['谁也不是', '沈遥'] }])).not.toThrow();
  });
});

describe('读原作', () => {
  it('预估、读、核对、合并、卷的摘要、AI 复核；接着读只读没读过的块', async () => {
    const { client, dataDir, endpointId } = await boot();
    const d = await importNovel(client);
    const id = d.summary.id;
    expect(d.summary.read).toEqual({ done: 0, total: 4 });

    const est = await client.call('estimateSourceRead', { sourceId: id });
    expect(est.chunks).toBe(4);
    // 四块，加两卷的摘要，加一次复核
    expect(est.calls).toBe(7);
    expect(est.input[0]).toBeGreaterThan(4000);
    expect(est.output[1]).toBeGreaterThan(est.output[0]);
    expect(est.cost).toBeNull();
    expect(est.model).toBe('模拟服务 / mock-chat');

    const v0 = await client.call('startSourceRead', { sourceId: id });
    expect(v0.state).toBe('running');
    await expect(client.call('startSourceRead', { sourceId: id })).rejects.toThrow(/正在读/);
    await expect(client.call('editSourceChapters', { id, op: { kind: 'skip', chapterIds: [d.chapters[0]?.id ?? ''], skip: true } })).rejects.toThrow(/正在读/);
    const v = await idle(client, id);
    expect(v.last?.end).toBe('done');
    expect(v.done).toBe(4);
    expect(v.last?.chunks).toBe(4);
    expect(v.chunks.every((c) => c.status === 'read' && c.model === '模拟服务 / mock-chat')).toBe(true);
    // 有人物的块都有一句编出来的台词被丢掉（最后一块没有人物）
    expect(v.chunks.map((c) => c.dropped?.quotes)).toEqual([1, 1, 1, 0]);
    expect(chunkCalls()).toBe(4);
    expect(chunkCalls('source_volume')).toBe(2);
    expect(chunkCalls('source_review')).toBe(1);
    expect((await readdir(path.join(dataDir, 'sources', id, 'notes'))).length).toBe(4);
    expect((await client.call('listSources')).find((s) => s.id === id)?.read).toEqual({ done: 4, total: 4 });

    const idx = await client.call('getSourceIndex', { sourceId: id });
    expect(idx.notes).toBe(4);
    const yao = idx.people.find((p) => p.name === '沈遥');
    expect(yao?.aliases).toEqual(['小遥']);
    // 老周和周叔：复核建议合并
    const zhou = idx.people.find((p) => p.name === '老周');
    expect(zhou?.aliases).toEqual(['周叔']);
    expect(zhou?.edited).toBe(true);
    expect(idx.review?.merges).toBe(1);
    expect(idx.review?.stale).toBe(false);
    const detail = await client.call('getSourcePerson', { sourceId: id, personId: zhou?.id ?? '' });
    expect(detail.quotes.map((q) => q.text)).toEqual(['别在外面待太久，小遥。', '灯塔又亮了！']);
    expect(detail.quotes.every((q) => q.chapter)).toBe(true);
    // 林夕的台词存原文的样子（省略号）
    const xi = await client.call('getSourcePerson', { sourceId: id, personId: idx.people.find((p) => p.name === '林夕')?.id ?? '' });
    expect(xi.quotes.map((q) => q.text)).toEqual(['这封信没有寄出去……']);
    expect(xi.changes.map((c) => c.text)).toEqual(['离开了雾港']);
    expect(idx.places.map((p) => p.name)).toContain('灯塔');
    expect(idx.terms.map((p) => p.name)).toEqual(['旧信']);
    expect(idx.events).toHaveLength(6);
    expect(idx.events.find((e) => e.fork)?.text).toBe('「第5章 决定」里发生的事');
    expect(idx.chapters.filter((c) => c.summary)).toHaveLength(6);
    expect(idx.volumes.map((x) => x.name)).toEqual(['第一卷 潮起', '第二卷 潮落']);
    expect(idx.volumes.every((x) => x.summary.includes('的摘要'))).toBe(true);

    // 接着读：都读过了，不再调读块的模型
    await client.call('startSourceRead', { sourceId: id });
    expect((await idle(client, id)).last?.chunks).toBe(0);
    expect(chunkCalls()).toBe(4);
    expect(chunkCalls('source_review')).toBe(1);

    // 跳过第 3 章：那一块没了，不用读；在第 4 章中间拆开：块的内容没变，也不用重读
    const chs = (await client.call('getSource', { id })).chapters;
    await client.call('editSourceChapters', { id, op: { kind: 'skip', chapterIds: [chs.find((c) => c.title === '第3章 钟楼')?.id ?? ''], skip: true } });
    expect((await client.call('estimateSourceRead', { sourceId: id })).chunks).toBe(0);
    const c4 = chs.find((c) => c.title === '第4章 修船') as SourceChapter;
    const line = (await client.call('getSourceChapter', { id, chapterId: c4.id })).text.indexOf('周叔说');
    await client.call('editSourceChapters', { id, op: { kind: 'split', chapterId: c4.id, at: c4.start + line } });
    expect((await client.call('estimateSourceRead', { sourceId: id })).chunks).toBe(0);
    // 跳过第 2 章：第一块的内容变了，只重读这一块
    await client.call('editSourceChapters', { id, op: { kind: 'skip', chapterIds: [chs.find((c) => c.title === '第2章 旧信')?.id ?? ''], skip: true } });
    expect((await client.call('estimateSourceRead', { sourceId: id })).chunks).toBe(1);
    await client.call('startSourceRead', { sourceId: id });
    await idle(client, id);
    expect(chunkCalls()).toBe(5);
    const idx2 = await client.call('getSourceIndex', { sourceId: id });
    // 拆出来的那一章也有时间线（按位置算章节）
    expect(idx2.chapters.map((c) => c.title)).toContain('周叔说：「灯塔又亮了！」');
    expect(idx2.events.some((e) => e.text.includes('第2章'))).toBe(false);

    // 换了模型：读过的算读完了，可以选重读
    await client.call('setRole', { role: 'reader', route: { endpointId, model: 'mock-cheap' } });
    const v2 = await client.call('getSourceRead', { sourceId: id });
    expect(v2.otherModel).toBe(v2.total);
    expect(v2.model).toBe('模拟服务 / mock-cheap');
    expect((await client.call('estimateSourceRead', { sourceId: id })).chunks).toBe(0);
    const e4 = await client.call('estimateSourceRead', { sourceId: id, rereadOtherModel: true });
    expect(e4.chunks).toBe(v2.total);
    // 开了用量估算：按单价折成钱
    expect(e4.cost).toBeNull();
    const assets = (await client.call('getSettings')).assets;
    await client.call('saveAssetSettings', { settings: { ...assets, estimate: { ...assets.estimate, enabled: true } } });
    const e5 = await client.call('estimateSourceRead', { sourceId: id, rereadOtherModel: true });
    expect(e5.cost?.currency).toBe('CNY');
    expect(e5.cost?.range[0]).toBeGreaterThan(0);
  }, 30_000);

  it('人物的手动修改：改名、拆开、不是人物、撤销、清空', async () => {
    const { client } = await boot();
    await client.call('saveSourceSettings', { settings: { review: false } });
    const id = (await importNovel(client)).summary.id;
    await client.call('startSourceRead', { sourceId: id });
    await idle(client, id);
    expect(chunkCalls('source_review')).toBe(0);
    let idx = await client.call('getSourceIndex', { sourceId: id });
    expect(idx.review).toBeNull();
    expect(idx.people.some((p) => p.name === '周叔')).toBe(true);

    idx = await client.call('editSourcePeople', { sourceId: id, edit: { type: 'merge', names: ['老周', '周叔'] } });
    expect(idx.people.find((p) => p.name === '老周')?.aliases).toEqual(['周叔']);
    idx = await client.call('editSourcePeople', { sourceId: id, edit: { type: 'rename', name: '小遥', to: '遥' } });
    expect(idx.people.some((p) => p.name === '遥' && p.aliases.includes('沈遥'))).toBe(true);
    idx = await client.call('editSourcePeople', { sourceId: id, edit: { type: 'split', names: ['小遥'] } });
    expect(idx.people.some((p) => p.name === '小遥')).toBe(false);
    expect(idx.people.find((p) => p.name === '遥')?.aliases).toEqual(['沈遥']);
    idx = await client.call('editSourcePeople', { sourceId: id, edit: { type: 'drop', name: '林夕' } });
    expect(idx.people.some((p) => p.name === '林夕')).toBe(false);
    expect(idx.edits).toHaveLength(4);
    idx = await client.call('editSourcePeople', { sourceId: id, edit: { type: 'undo' } });
    expect(idx.people.some((p) => p.name === '林夕')).toBe(true);
    idx = await client.call('editSourcePeople', { sourceId: id, edit: { type: 'reset' } });
    expect(idx.edits).toHaveLength(0);
    expect(idx.people.some((p) => p.name === '周叔')).toBe(true);

    // 手动让 AI 复核
    idx = await client.call('reviewSourcePeople', { sourceId: id });
    expect(idx.review?.merges).toBe(1);
    expect(idx.people.some((p) => p.name === '周叔')).toBe(false);
  }, 30_000);

  it('预算到了就停，之后接着读；暂停；读失败的块标出来，能单独重读', async () => {
    let broken = true;
    const { client } = await boot({
      reply: (_last, info) =>
        broken && info.schemaName === 'source_chunk' && info.messages.some((m) => m.content.includes('第5章 决定')) ? '这不是 JSON' : undefined,
    });
    await client.call('saveSourceSettings', { settings: { concurrency: 1, retries: 1, budgetTokens: 1 } });
    const id = (await importNovel(client)).summary.id;
    await client.call('startSourceRead', { sourceId: id });
    let v = await idle(client, id);
    expect(v.last?.end).toBe('budget');
    expect(v.last?.chunks).toBe(1);
    expect(v.done).toBe(1);

    // 这一次不限预算：第 5 章那块一直坏，重试以后标成失败，其余读完
    await client.call('startSourceRead', { sourceId: id, budgetTokens: 0 });
    v = await idle(client, id);
    expect(v.last?.end).toBe('failed');
    expect(v.last?.message).toMatch(/1 块没读成/);
    const bad = v.chunks.find((c) => c.status === 'failed');
    expect(bad?.title).toMatch(/第4章/);
    expect(bad?.error).toMatch(/JSON/);
    // 两次（重试一次），每次模型自己又重来两次
    expect(chunkCalls()).toBe(1 + 2 + 6);
    expect((await client.call('getSourceRead', { sourceId: id })).chunks.find((c) => c.id === bad?.id)?.status).toBe('failed');

    broken = false;
    await client.call('startSourceRead', { sourceId: id, chunks: [bad?.id ?? ''], budgetTokens: 0 });
    v = await idle(client, id);
    expect(v.last?.end).toBe('done');
    expect(v.done).toBe(4);
  }, 30_000);

  it('暂停：正在读的块中断，之后接着读', async () => {
    const { client } = await boot({ chunkDelayMs: 40 });
    const id = (await importNovel(client)).summary.id;
    await client.call('startSourceRead', { sourceId: id });
    await new Promise((r) => setTimeout(r, 30));
    const s = await client.call('stopSourceRead', { sourceId: id });
    expect(['stopping', 'idle']).toContain(s.state);
    const v = await idle(client, id);
    expect(v.last?.end).toBe('paused');
    expect(v.done).toBeLessThan(4);
    expect(v.chunks.some((c) => c.status === 'pending')).toBe(true);
  }, 30_000);

  it('读到第几章为止', async () => {
    const { client } = await boot();
    const d = await importNovel(client);
    const id = d.summary.id;
    const until = d.chapters.find((c) => c.title === '第2章 旧信')?.id ?? '';
    expect((await client.call('estimateSourceRead', { sourceId: id, until })).chunks).toBe(1);
    await client.call('startSourceRead', { sourceId: id, until });
    const v = await idle(client, id);
    expect(v.until).toBe(until);
    expect(v.chunks.map((c) => c.status)).toEqual(['read', 'out', 'out', 'out']);
    // 记住了读到哪：接着读还是到第 2 章；改成整本
    expect((await client.call('estimateSourceRead', { sourceId: id })).chunks).toBe(0);
    expect((await client.call('estimateSourceRead', { sourceId: id, until: null })).chunks).toBe(3);
  }, 30_000);

  it('只有作品名：凭模型的记忆问三次；不知道就停下说明', async () => {
    const { client } = await boot();
    const id = (await client.call('importSource', { title: '星之城', note: '2019 年的动画' })).summary.id;
    const est = await client.call('estimateSourceRead', { sourceId: id });
    expect(est.chunks).toBe(3);
    await client.call('startSourceRead', { sourceId: id });
    const v = await idle(client, id);
    expect(v.last?.end).toBe('done');
    expect(v.chunks.map((c) => c.title)).toEqual(['人物', '地点和术语', '主要事件']);
    const idx = await client.call('getSourceIndex', { sourceId: id });
    expect(idx.memory).toBe(true);
    expect(idx.people.find((p) => p.name === '星野')?.aliases).toEqual(['小星']);
    expect(idx.events.map((e) => e.text)).toEqual(['星野来到天空城', '星野决定和月岛组队']);
    expect(idx.events[1]?.who).toHaveLength(2);
    expect(idx.places.map((p) => p.name)).toEqual(['天空城']);

    const unknown = (await client.call('importSource', { title: '没听过', note: '模型不知道这部' })).summary.id;
    await client.call('startSourceRead', { sourceId: unknown });
    const u = await idle(client, unknown);
    expect(u.last?.end).toBe('error');
    expect(u.last?.message).toMatch(/不知道《没听过》/);
  }, 30_000);

  it('设定资料只抽人物、地点、术语；没配模型不能开始', async () => {
    const { client } = await boot({ noModel: true });
    const id = (await client.call('importSource', { title: '设定集', text: { content: '守灯会：守着灯塔的人。沈遥是邮递员，住在雾港。', title: '设定' } })).summary.id;
    await expect(client.call('startSourceRead', { sourceId: id })).rejects.toThrow(/读原作/);
    const settings = await client.call('getSettings');
    await client.call('setRole', { role: 'reader', route: { endpointId: settings.endpoints[0]?.id ?? '', model: 'mock-chat' } });
    await client.call('startSourceRead', { sourceId: id });
    const v = await idle(client, id);
    expect(v.chunks[0]?.mode).toBe('reference');
    expect(chunkCalls('source_reference')).toBe(1);
    const idx = await client.call('getSourceIndex', { sourceId: id });
    expect(idx.people.map((p) => p.name)).toEqual(['沈遥']);
    expect(idx.terms.map((t) => t.name)).toEqual(['守灯会']);
    expect(idx.events).toHaveLength(0);

    // 删掉原作：一起删掉抽取结果
    await client.call('deleteSource', { id });
    expect(await client.call('listSources')).toHaveLength(0);
  }, 30_000);
});
