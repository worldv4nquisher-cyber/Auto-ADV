import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { type MockServer, type MockServerOptions, startMockServer } from '@auto-adv/providers/testing';
import { afterEach, describe, expect, it } from 'vitest';
import { Engine, MemorySecretStore } from '../src/index.ts';

/** 25.2：Anthropic / Gemini 接入点、思考强度默认值、备用模型。 */

let dir: string | undefined;
let engine: Engine | undefined;
const servers: MockServer[] = [];

afterEach(async () => {
  engine?.close();
  engine = undefined;
  await Promise.all(servers.splice(0).map((s) => s.close()));
  if (dir) await rm(dir, { recursive: true, force: true });
  dir = undefined;
});

async function mock(opts: MockServerOptions = {}) {
  const s = await startMockServer({ chunkDelayMs: 0, ...opts });
  servers.push(s);
  return s;
}

async function setup() {
  dir = await mkdtemp(path.join(os.tmpdir(), 'auto-adv-gw-'));
  engine = new Engine({ dataDir: dir, secrets: new MemorySecretStore(), callLogFile: ':memory:' });
  return engine;
}

async function endpoint(e: Engine, kind: 'openai-compatible' | 'anthropic' | 'gemini', s: MockServer, name: string = kind) {
  return e.saveEndpoint({
    name,
    kind,
    // 用户常把 /v1 一起贴进来，Anthropic 和 Gemini 格式会去掉
    baseURL: s.baseURL,
    models: ['mock-chat'],
    currency: 'USD',
    pricing: { 'mock-chat': { input: 1, output: 2 } },
    apiKey: 'k',
  });
}

const ask = (text = '只回复两个字母：OK') => [{ role: 'user' as const, content: text }];

async function run(e: Engine, role: 'director' | 'narrator' | 'default', text?: string, onRestart?: () => void) {
  const h = await e.gateway.forRole(role, 'test');
  let streamed = '';
  const result = await e.gateway.run(
    h,
    { messages: ask(text) },
    {
      onText: (d) => {
        streamed += d;
      },
      onRestart: () => {
        streamed = '';
        onRestart?.();
      },
    },
  );
  return { h, result, streamed };
}

describe('Anthropic、Gemini 接入点', () => {
  it('保存时按格式规整地址，对话走对应格式，缓存写入记进日志', async () => {
    const e = await setup();
    const s = await mock();
    const ep = await endpoint(e, 'anthropic', s);
    expect(ep.kind).toBe('anthropic');
    expect(ep.baseURL).toBe(s.rootURL);
    expect(ep.promptCache).toBe(true);
    expect(ep.safety).toEqual({ harassment: 'none', hate: 'none', sexual: 'none', dangerous: 'none' });
    await e.setRole('default', { endpointId: ep.id, model: 'mock-chat' });
    const h = await e.gateway.forRole('narrator', 'test');
    await e.gateway.run(h, { messages: [{ role: 'system', content: '一段稳定的系统提示' }, ...ask()] });
    expect(s.requestMeta[0]!.format).toBe('anthropic');
    const calls = e.calls.list();
    expect(calls.items[0]).toMatchObject({ status: 'ok', cacheWriteTokens: 9, fallback: false });
  });

  it('Gemini：安全设置照存，请求里带上', async () => {
    const e = await setup();
    const s = await mock();
    const ep = await e.saveEndpoint({
      name: 'g',
      kind: 'gemini',
      baseURL: `${s.rootURL}/v1beta/`,
      models: ['mock-chat'],
      currency: 'USD',
      pricing: {},
      safety: { harassment: 'off', hate: 'default', sexual: 'none', dangerous: 'high' },
    });
    expect(ep.baseURL).toBe(s.rootURL);
    await e.setRole('default', { endpointId: ep.id, model: 'mock-chat' });
    await run(e, 'narrator');
    expect(s.requests[0]!.safetySettings).toEqual([
      { category: 'HARM_CATEGORY_HARASSMENT', threshold: 'OFF' },
      { category: 'HARM_CATEGORY_SEXUALLY_EXPLICIT', threshold: 'BLOCK_NONE' },
      { category: 'HARM_CATEGORY_DANGEROUS_CONTENT', threshold: 'BLOCK_ONLY_HIGH' },
    ]);
  });

  it('换了格式，之前的能力探测结果作废', async () => {
    const e = await setup();
    const s = await mock();
    const ep = await endpoint(e, 'openai-compatible', s);
    await e.gateway.forEndpoint(ep.id, 'mock-chat', 'probe');
    const gen = e.probe(ep.id, 'mock-chat', { signal: new AbortController().signal });
    for (let n = await gen.next(); !n.done; n = await gen.next());
    expect(Object.keys((await e.getSettingsView()).endpoints[0]!.capabilities)).toEqual(['mock-chat']);
    await e.saveEndpoint({ id: ep.id, name: ep.name, kind: 'anthropic', baseURL: s.rootURL, models: ['mock-chat'], currency: 'USD', pricing: {} });
    expect((await e.getSettingsView()).endpoints[0]!.capabilities).toEqual({});
  });

  it('拉模型列表按格式', async () => {
    const e = await setup();
    const s = await mock({ models: ['g-1'] });
    expect(await e.fetchModels({ kind: 'gemini', baseURL: s.rootURL })).toEqual(['g-1']);
    expect(await e.fetchModels({ kind: 'anthropic', baseURL: s.rootURL })).toEqual(['g-1']);
  });
});

describe('思考强度（25.2）', () => {
  it('Anthropic、Gemini 按职责给默认值；OpenAI 兼容不发；"模型默认"不发；设了就用设的', async () => {
    const e = await setup();
    const a = await mock();
    const o = await mock();
    const epA = await endpoint(e, 'anthropic', a);
    const epO = await endpoint(e, 'openai-compatible', o);
    await e.setRole('director', { endpointId: epA.id, model: 'mock-chat' });
    await e.setRole('narrator', { endpointId: epA.id, model: 'mock-chat', effort: 'auto' });
    await e.setRole('default', { endpointId: epO.id, model: 'mock-chat' });
    await run(e, 'director');
    await run(e, 'narrator');
    await run(e, 'default');
    expect(a.requests[0]!.output_config).toEqual({ effort: 'medium' });
    expect(a.requests[1]).not.toHaveProperty('output_config');
    expect(o.requests[0]).not.toHaveProperty('reasoning_effort');
    await e.setRole('default', { endpointId: epO.id, model: 'mock-chat', effort: 'high' });
    await run(e, 'default');
    expect(o.requests[1]!.reasoning_effort).toBe('high');
  });

  it('不认思考强度的模型自动去掉，探测过的记进能力', async () => {
    const e = await setup();
    const a = await mock({ noEffort: true });
    const ep = await endpoint(e, 'anthropic', a);
    const gen = e.probe(ep.id, 'mock-chat', { signal: new AbortController().signal });
    for (let n = await gen.next(); !n.done; n = await gen.next());
    await e.setRole('default', { endpointId: ep.id, model: 'mock-chat' });
    const { result } = await run(e, 'narrator');
    expect(result.fixes).toEqual(['noEffort']);
    expect((await e.getSettingsView()).endpoints[0]!.capabilities['mock-chat']!.noEffort).toBe(true);
    await run(e, 'narrator');
    expect(a.requests.at(-1)).not.toHaveProperty('output_config');
  });
});

describe('备用模型（25.2）', () => {
  async function pair(primary: MockServerOptions, backup: MockServerOptions = {}) {
    const e = await setup();
    const p = await mock(primary);
    const b = await mock(backup);
    const epP = await endpoint(e, 'anthropic', p, '主');
    const epB = await endpoint(e, 'openai-compatible', b, '备');
    await e.setRole('default', { endpointId: epP.id, model: 'mock-chat', fallback: { endpointId: epB.id, model: 'mock-chat' } });
    return { e, p, b };
  }

  it('主模型拒答：这一次换备用，丢掉已经流出来的字；下一次还是先用主模型', async () => {
    const { e, p, b } = await pair({ blockIf: '危险' });
    let restarts = 0;
    const r = await run(e, 'default', '写一段危险的情节', () => restarts++);
    expect(restarts).toBe(1);
    expect(r.result.text).toContain('模拟模型');
    expect(r.streamed).toBe(r.result.text);
    expect(p.requests).toHaveLength(1);
    expect(b.requests).toHaveLength(1);
    // 调用 id 指向备用模型那次
    const calls = e.calls.list().items;
    expect(calls.find((c) => c.id === r.h.lastCallId())).toMatchObject({ endpointName: '备', fallback: true });
    expect(calls.find((c) => c.endpointName === '主')).toMatchObject({ status: 'error', fallback: false });
    expect(e.gateway.servedBy(r.h).endpoint.name).toBe('备');
    const again = await run(e, 'default', '普通的一段');
    expect(p.requests).toHaveLength(2);
    expect(b.requests).toHaveLength(1);
    expect(e.gateway.servedBy(again.h).endpoint.name).toBe('主');
  });

  it('主模型服务出错：换备用，之后一段时间直接用备用', async () => {
    const { e, p, b } = await pair({ failFirst: 100 });
    await run(e, 'default');
    const tried = p.requests.length;
    expect(tried).toBe(3); // 重试 2 次
    expect(b.requests).toHaveLength(1);
    await run(e, 'default');
    expect(p.requests).toHaveLength(tried);
    expect(b.requests).toHaveLength(2);
  });

  it('两个都失败时把两边的原因都说出来', async () => {
    const { e } = await pair({ blockIf: '危险' }, { failFirst: 100 });
    await expect(run(e, 'default', '危险')).rejects.toThrow(/拒绝.*备用模型（mock-chat）也失败了.*请求过于频繁/);
  });

  it('删掉备用的接入点：职责里只去掉备用，主模型照用', async () => {
    const { e, b } = await pair({ blockIf: '危险' });
    const backup = (await e.getSettingsView()).endpoints.find((x) => x.name === '备')!;
    await e.deleteEndpoint(backup.id);
    const route = (await e.getSettingsView()).roles.default!;
    expect(route).not.toHaveProperty('fallback');
    await expect(run(e, 'default', '危险')).rejects.toThrow(/拒绝/);
    expect(b.requests).toHaveLength(0);
  });

  it('设置职责时：没选备用模型、或和主模型一样，就不存备用', async () => {
    const e = await setup();
    const s = await mock();
    const ep = await endpoint(e, 'anthropic', s);
    await e.setRole('director', { endpointId: ep.id, model: 'mock-chat', fallback: { endpointId: ep.id, model: 'mock-chat' } });
    await e.setRole('narrator', { endpointId: ep.id, model: 'mock-chat', fallback: { endpointId: ep.id, model: ' ' } });
    const roles = (await e.getSettingsView()).roles;
    expect(roles.director).not.toHaveProperty('fallback');
    expect(roles.narrator).not.toHaveProperty('fallback');
    await expect(
      e.setRole('actor', { endpointId: ep.id, model: 'mock-chat', fallback: { endpointId: 'ep_gone', model: 'x' } }),
    ).rejects.toThrow(/接入点不存在/);
  });
});
