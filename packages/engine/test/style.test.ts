import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { type MockServer, startMockServer } from '@auto-adv/providers/testing';
import { StorySettings, StyleGuide } from '@auto-adv/schema';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { SourceReadView } from '../src/api.ts';
import { createPortPair, Engine, type EngineContract, MemorySecretStore, RpcClient, serveRpc } from '../src/index.ts';
import { systemPrompt } from '../src/play/context.ts';
import { narratorMessages, writerSystem } from '../src/play/observer/prompts.ts';
import { pickCandidates, proseProfile, quoteCandidates } from '../src/style/profile.ts';
import { type WorldData, WorldStore } from '../src/world/store.ts';

/** M6 第 4 步：文风学习（23.6）。 */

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
  tmp = await mkdtemp(path.join(os.tmpdir(), 'auto-adv-style-'));
  const dataDir = path.join(tmp, 'data');
  const engine = new Engine({ dataDir, secrets: new MemorySecretStore(), callLogFile: ':memory:', sourceRetryBaseMs: 1 });
  const [a, b] = createPortPair();
  serveRpc(a, engine.handlers());
  const client = new RpcClient<EngineContract>(b);
  engines.push({ engine, client });
  server = await startMockServer({ chunkDelayMs: 0 });
  const ep = await client.call('saveEndpoint', { name: '模拟服务', baseURL: server.baseURL, models: ['mock-chat'], currency: 'CNY', pricing: {} });
  await client.call('setRole', { role: 'default', route: { endpointId: ep.id, model: 'mock-chat' } });
  return { engine, client, dataDir };
}

function calls(schema: string): number {
  return (server?.requests ?? []).filter((b) => JSON.stringify(b).includes(`schema 名：${schema}`)).length;
}

const NARRATION = [
  '雨水顺着屋檐滴下来，街上没有什么人，远处传来几声汽笛。',
  '灯塔的光一圈一圈扫过海面，雾很浓，看不清对岸。',
  '码头上堆着没人要的木箱，绳子在风里轻轻晃。',
  '他把领子竖起来，沿着石阶往下走，鞋底沾满了泥。',
];
const para = (i: number) => `　　${Array.from({ length: 6 }, (_, k) => NARRATION[(i + k) % NARRATION.length]).join('')}`;

/** 两章，每章叙述和对话交替，每个人说好几句。 */
function novel(): string {
  const lines = ['书名：雾港', '作者：守灯人', ''];
  const ch = (title: string, talk: string[]) => {
    lines.push(title, '');
    for (let i = 0; i < 12; i++) {
      lines.push(para(i), '');
      const t = talk[i % talk.length];
      if (t) lines.push(`　　${t}`, '');
    }
  };
  ch('第1章 雾港', ['沈遥说：「今晚的潮水来得早。」', '老周说：「别在外面待太久。」', '沈遥说：「你也早点回去吧？」', '老周说：「我还要修船呢。」']);
  ch('第2章 旧信', ['沈遥说：「这封信是谁写的？」', '老周说：「别问了，烧了吧。」', '沈遥说：「我偏要问。」', '老周说：「你这孩子！」']);
  return lines.join('\n');
}

async function importNovel(client: RpcClient<EngineContract>) {
  const file = path.join(tmp, '雾港.txt');
  await writeFile(file, novel());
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

/** 去掉每段开头的缩进（候选段落是这样存的）。 */
const flat = (s: string) => s.replace(/^[ \t\u3000]+/gm, '');

describe('文风画像和候选段落（不调模型）', () => {
  it('数句长、段长、对话占比、人称、引号、标点、说话动词', () => {
    const first = Array.from({ length: 30 }, (_, i) => `我走到窗前，看着外面的雨。我想起了她说过的话……她说：「你会回来的！」我没有回答。${i}`).join('\n');
    const p = proseProfile(first);
    expect(p.pov).toBe('first');
    expect(p.quotes).toBe('corner');
    expect(p.dialogue).toBeGreaterThan(0.05);
    expect(p.dialogue).toBeLessThan(0.4);
    expect(p.verbs).toContain('说');
    expect(p.marks.ellipsis).toBeGreaterThan(0);
    expect(p.sentence).toBeGreaterThan(3);
    expect(p.paragraph).toBeGreaterThan(p.sentence);

    const third = Array.from({ length: 30 }, () => '他推开门，屋里很暗。“谁在那里？”他问道。没有人回答，她站在角落里。').join('\n');
    const q = proseProfile(third);
    expect(q.pov).toBe('third');
    expect(q.quotes).toBe('curly');
    expect(q.verbs[0]).toBe('问道');

    const none = proseProfile('风吹过山岗，草低下去又抬起来。'.repeat(40));
    expect(none.quotes).toBe('none');
    expect(none.dialogue).toBe(0);
  });

  it('候选段落：均匀地挑、150～500 字、是原文、跳过章名、不重叠', () => {
    const text = novel();
    const start = text.indexOf('第1章 雾港');
    const mid = text.indexOf('第2章 旧信');
    const ranges = [
      { start, end: mid, title: '第1章 雾港' },
      { start: mid, end: text.length, title: '第2章 旧信' },
    ];
    const c = pickCandidates(text, ranges, 8);
    expect(c.length).toBeGreaterThanOrEqual(6);
    for (const x of c) {
      // 原文，只是每段开头的缩进去掉了
      expect(flat(text.slice(x.at)).startsWith(x.text)).toBe(true);
      expect(x.text.length).toBeLessThanOrEqual(500);
      expect(x.text.replace(/\s+/g, '').length).toBeGreaterThanOrEqual(60);
      expect(x.text.startsWith('第')).toBe(false);
    }
    for (let i = 1; i < c.length; i++) expect((c[i]?.at ?? 0) >= (c[i - 1]?.at ?? 0) + (c[i - 1]?.text.length ?? 0)).toBe(true);
    // 两章都挑到了
    expect(c.some((x) => x.at < mid)).toBe(true);
    expect(c.some((x) => x.at > mid)).toBe(true);
    // 很短的文字整段就是唯一的候选
    expect(pickCandidates('短短的一段。', [{ start: 0, end: 6 }], 5)).toEqual([{ at: 0, text: '短短的一段。', dialogue: 0 }]);
  });

  it('台词候选：引号里的话；没有引号就一行一句', () => {
    expect(quoteCandidates('他说：「走吧。」她说：“等等。”「走吧。」')).toEqual(['走吧。', '等等。']);
    expect(quoteCandidates('第一句\n- 第二句\n\n第三句')).toEqual(['第一句', '第二句', '第三句']);
    expect(quoteCandidates(Array.from({ length: 100 }, (_, i) => `第${i}句`).join('\n'), 10)).toHaveLength(10);
  });
});

describe('原作的文风和说话方式', () => {
  it('画像不调模型；学文风挑出的例段都是原文；原文变了标成过期', async () => {
    const { client, dataDir } = await boot();
    const d = await importNovel(client);
    const id = d.summary.id;
    const v0 = await client.call('getSourceStyle', { sourceId: id });
    expect(v0.profile?.quotes).toBe('corner');
    expect(v0.profile?.verbs).toContain('说');
    expect(v0.style).toBeNull();
    expect(v0.read).toBe(false);
    expect(v0.people).toEqual([]);
    expect(v0.candidates).toBe(30);

    const progress: number[] = [];
    const v1 = await client.stream('learnSourceStyle', { sourceId: id, what: 'style' }, (p) => progress.push(p.chars));
    expect(calls('style_learn')).toBe(1);
    expect(progress.length).toBeGreaterThan(0);
    expect(v1.style?.description).toContain('模拟文风');
    expect(v1.style?.pov).toBe('third');
    expect(v1.style?.samples.length).toBe(3);
    expect(v1.style?.stale).toBe(false);
    const text = await readFile(path.join(dataDir, 'sources', id, 'text.txt'), 'utf8');
    for (const s of v1.style?.samples ?? []) {
      expect(text.slice(s.at, s.at + s.text.length)).toBe(s.text);
      expect(s.chapter).toMatch(/^c\d+/);
    }
    // 跳过一章：候选段落变了，学的算过期
    await client.call('editSourceChapters', { id, op: { kind: 'skip', chapterIds: [d.chapters.at(-1)?.id ?? ''], skip: true } });
    const v2 = await client.call('getSourceStyle', { sourceId: id });
    expect(v2.style?.stale).toBe(true);
  });

  it('说话方式：读过才能学；每 8 个人一次；学过的、台词没变的不再学', async () => {
    const { client } = await boot();
    const d = await importNovel(client);
    const id = d.summary.id;
    await expect(client.stream('learnSourceStyle', { sourceId: id, what: 'speech' }, () => {})).rejects.toThrow(/先在「读取」里读一遍/);
    await client.call('startSourceRead', { sourceId: id });
    await idle(client, id);
    const v0 = await client.call('getSourceStyle', { sourceId: id });
    expect(v0.read).toBe(true);
    const names = v0.people.map((p) => p.name).sort();
    expect(names).toEqual(['沈遥', '老周']);
    expect(v0.people.every((p) => !p.learned && p.quotes >= 2)).toBe(true);

    const v1 = await client.stream('learnSourceStyle', { sourceId: id, what: 'speech' }, () => {});
    expect(calls('speech_learn')).toBe(1);
    const yao = v1.people.find((p) => p.name === '沈遥');
    expect(yao?.learned).toBe(true);
    expect(yao?.stale).toBe(false);
    expect(yao?.style).toContain('沈遥说话简短直接');
    expect(yao?.examples.map((e) => e.text)).toEqual(['今晚的潮水来得早。', '你也早点回去吧？']);
    expect(yao?.examples.every((e) => e.chapter)).toBe(true);

    // 再学一次：没有要学的
    await client.stream('learnSourceStyle', { sourceId: id, what: 'speech' }, () => {});
    expect(calls('speech_learn')).toBe(1);
    // 点名重学一个人
    await client.stream('learnSourceStyle', { sourceId: id, what: 'speech', names: ['老周'] }, () => {});
    expect(calls('speech_learn')).toBe(2);
    const req = (server?.requests ?? []).filter((b) => JSON.stringify(b).includes('schema 名：speech_learn')).at(-1);
    expect(JSON.stringify(req)).not.toContain('## 沈遥');
  });
});

describe('编辑器的「从文字学习」', () => {
  it('贴一段文字、选一个文件、从原作库里选一部（学过的不再调模型）', async () => {
    const { client } = await boot();
    const text = novel();
    const r = await client.stream('learnStyle', { from: { kind: 'text', text } }, () => {});
    expect(r.description).toContain('模拟文风');
    expect(r.samples).toHaveLength(3);
    for (const s of r.samples) expect(flat(text)).toContain(s);
    expect(r.profile.quotes).toBe('corner');
    expect(r.from).toBe('贴的一段文字');
    await expect(client.stream('learnStyle', { from: { kind: 'text', text: '太短。' } }, () => {})).rejects.toThrow(/太短/);

    const file = path.join(tmp, '片段.txt');
    await writeFile(file, text);
    const f = await client.stream('learnStyle', { from: { kind: 'file', path: file } }, () => {});
    expect(f.from).toBe('片段.txt');
    expect(f.samples.length).toBeGreaterThan(0);
    expect(calls('style_learn')).toBe(2);

    const d = await importNovel(client);
    const s1 = await client.stream('learnStyle', { from: { kind: 'source', sourceId: d.summary.id } }, () => {});
    expect(s1.from).toBe('《雾港》');
    expect(calls('style_learn')).toBe(3);
    const s2 = await client.stream('learnStyle', { from: { kind: 'source', sourceId: d.summary.id } }, () => {});
    expect(s2.samples).toEqual(s1.samples);
    expect(calls('style_learn')).toBe(3);
    await client.stream('learnStyle', { from: { kind: 'source', sourceId: d.summary.id, relearn: true } }, () => {});
    expect(calls('style_learn')).toBe(4);
  });

  it('从几句台词学一个角色的说话方式', async () => {
    const { client } = await boot();
    const r = await client.stream('learnSpeech', { name: '林夕', text: '林夕说：「这封信没有寄出去……」\n她又说：「算了，我自己去。」\n「谁要你管！」' }, () => {});
    expect(r.style).toContain('林夕说话简短直接');
    expect(r.examples).toEqual(['这封信没有寄出去……', '算了，我自己去。']);
    await expect(client.stream('learnSpeech', { name: '林夕', text: '   ' }, () => {})).rejects.toThrow(/没找到台词/);
  });
});

describe('演出时用上文风和例句', () => {
  let world: WorldData;
  beforeAll(async () => {
    world = await new WorldStore(path.resolve(import.meta.dirname, '../../../examples/worlds')).load('old_library');
  });

  const withStyle = (story: Partial<StorySettings>): WorldData => ({
    ...world,
    style: StyleGuide.parse({ prose: { pov: 'third', description: '冷峻的短句，只写动作和对白。', samples: ['第一段例段。', '第二段例段。', '第三段例段。'] } }),
    characters: world.characters.map((c, i) => (i === 0 ? { ...c, speech: { style: c.speech.style, examples: ['一', '二', '三', '四'] } } : c)),
    story: StorySettings.parse(story),
  });

  it('自由对话：「文风」一节带说明和设置里的段数；简介里不再重复；台词例句按句数截', () => {
    const w = withStyle({ proseSamples: 2, speechExamples: 2 });
    const first = w.characters[0];
    const sys = systemPrompt({ world: w, protagonist: null, scene: { locationId: w.locations[0]?.id ?? null, presentCharacterIds: first ? [first.id] : [] }, memory: null, history: [] });
    expect(sys).toContain('# 文风\n冷峻的短句');
    expect(sys.match(/冷峻的短句/g)).toHaveLength(1);
    expect(sys).toContain('〔例 2〕\n第二段例段。');
    expect(sys).not.toContain('〔例 3〕');
    expect(sys).toContain('不要照抄内容');
    expect(sys).toContain('台词示例（学说话的口气，不照抄）：「一」 「二」');
    expect(sys).not.toContain('「三」');

    const none = systemPrompt({ world: withStyle({ proseSamples: 0 }), protagonist: null, scene: { locationId: null, presentCharacterIds: [] }, memory: null, history: [] });
    expect(none).toContain('# 文风\n冷峻的短句');
    expect(none).not.toContain('〔例');
  });

  it('观察模式的合并写手和旁白也带上；没有文风时旁白按默认写', () => {
    const w = withStyle({ proseSamples: 1 });
    const state = { scene: { locationId: null, presentCharacterIds: [] }, time: '' } as unknown as Parameters<typeof writerSystem>[1];
    const ws = writerSystem(w, state, null, {}, '主角');
    expect(ws).toContain('〔例 1〕\n第一段例段。');
    expect(ws).not.toContain('〔例 2〕');
    const plan = { plan: '安排', speakers: [], reveals: [], time: '' } as unknown as Parameters<typeof narratorMessages>[2];
    const nm = narratorMessages(w, state, plan, null, '');
    expect(nm[0]?.content).toContain('照下面「文风」一节写');
    expect(nm[0]?.content).toContain('〔例 1〕');
    const plain = narratorMessages({ ...world, style: null }, state, plan, null, '');
    expect(plain[0]?.content).toContain('文风：简洁、有画面感');
  });
});
