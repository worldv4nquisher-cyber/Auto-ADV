import { afterEach, describe, expect, it } from 'vitest';
import {
  AnthropicClient,
  anthropicSchema,
  buildAnthropicBody,
  computeCost,
  createTextClient,
  detectAnthropicFix,
  type ExchangeRecord,
  isOfficialAnthropic,
  normalizeAnthropicBaseURL,
  probeCapabilities,
  ProviderError,
  type StreamEvent,
  toTurns,
} from '../src/index.ts';
import { type MockServer, type MockServerOptions, startMockServer } from '../src/testing/mock-server.ts';

let server: MockServer | undefined;
afterEach(async () => {
  await server?.close();
  server = undefined;
});

async function setup(opts: MockServerOptions = {}, client: { promptCache?: boolean; baseURL?: string } = {}) {
  server = await startMockServer({ chunkDelayMs: 0, ...opts });
  const records: ExchangeRecord[] = [];
  const c = new AnthropicClient({
    baseURL: client.baseURL ?? server.rootURL,
    apiKey: opts.apiKey,
    promptCache: client.promptCache,
    retryBaseDelayMs: 1,
    onExchange: (r) => records.push(r),
  });
  return { client: c, records, server };
}

async function drain(gen: AsyncGenerator<StreamEvent, unknown>) {
  const events: StreamEvent[] = [];
  let next = await gen.next();
  while (!next.done) {
    events.push(next.value);
    next = await gen.next();
  }
  return { events, result: next.value };
}

describe('消息整理（toTurns）', () => {
  it('开头的 system 进系统提示，中途的 system 当用户消息，相邻同角色合并', () => {
    const { system, turns } = toTurns([
      { role: 'system', content: '你是旁白' },
      { role: 'system', content: '世界设定' },
      { role: 'user', content: '开始' },
      { role: 'system', content: '注意节奏' },
      { role: 'assistant', content: '雾起了' },
      { role: 'assistant', content: '' },
    ]);
    expect(system).toEqual(['你是旁白', '世界设定']);
    expect(turns.map((t) => t.role)).toEqual(['user', 'assistant', 'user']);
    expect(turns[0]!.parts.map((p) => p.text)).toEqual(['开始', '（系统提示）注意节奏']);
    // 最后是 assistant 时补一句"继续"（新模型不支持预填）
    expect(turns[2]!.parts[0]!.text).toBe('继续');
    // 空文本换成占位
    expect(turns[1]!.parts[1]!.text).toBe('（空）');
  });

  it('第一条是 assistant 时在前面补一条 user', () => {
    const { turns } = toTurns([{ role: 'assistant', content: '你好' }]);
    expect(turns.map((t) => t.role)).toEqual(['user', 'assistant', 'user']);
  });

  it('工具调用和结果配对', () => {
    const { turns } = toTurns([
      { role: 'user', content: '查天气' },
      { role: 'assistant', content: '', toolCalls: [{ id: 't1', name: 'get_weather', arguments: '{"city":"北京"}' }] },
      { role: 'tool', toolCallId: 't1', content: '晴' },
    ]);
    expect(turns[1]!.parts).toEqual([{ kind: 'tool_call', id: 't1', name: 'get_weather', arguments: '{"city":"北京"}', text: '' }]);
    expect(turns[2]!.parts[0]).toMatchObject({ kind: 'tool_result', id: 't1', name: 'get_weather', text: '晴' });
  });
});

describe('Anthropic 请求体', () => {
  const req = {
    model: 'claude-x',
    messages: [
      { role: 'system' as const, content: '你是导演' },
      { role: 'user' as const, content: '下一拍' },
    ],
    temperature: 0.8,
    maxTokens: 500,
    effort: 'medium' as const,
  };

  it('系统提示打缓存断点，顶层自动缓存，思考强度进 output_config', () => {
    const body = buildAnthropicBody(req, {}, { official: false, promptCache: true });
    expect(body.system).toEqual([{ type: 'text', text: '你是导演', cache_control: { type: 'ephemeral' } }]);
    expect(body.cache_control).toEqual({ type: 'ephemeral' });
    expect(body.output_config).toEqual({ effort: 'medium' });
    expect(body).toMatchObject({ model: 'claude-x', max_tokens: 500, temperature: 0.8 });
    expect(body.messages).toEqual([{ role: 'user', content: [{ type: 'text', text: '下一拍' }] }]);
  });

  it('官方服务不发 temperature；关掉缓存或修正后不打断点', () => {
    const official = buildAnthropicBody(req, {}, { official: true, promptCache: true });
    expect(official).not.toHaveProperty('temperature');
    const off = buildAnthropicBody(req, {}, { official: false, promptCache: false });
    expect(off).not.toHaveProperty('cache_control');
    expect((off.system as Record<string, unknown>[])[0]).not.toHaveProperty('cache_control');
    const fixed = buildAnthropicBody(req, { noCache: true, noEffort: true, noTemperature: true }, { official: false, promptCache: true });
    expect(fixed).not.toHaveProperty('cache_control');
    expect(fixed).not.toHaveProperty('output_config');
    expect(fixed).not.toHaveProperty('temperature');
  });

  it('没给 maxTokens 用默认上限', () => {
    const body = buildAnthropicBody({ model: 'm', messages: [{ role: 'user', content: 'hi' }] }, {}, { official: true, promptCache: true });
    expect(body.max_tokens).toBe(8192);
  });

  it('json_schema 转成严格 schema；表达不了的（record、无类型）退回提示词', () => {
    const schema = { type: 'object', properties: { a: { type: 'string', minLength: 2 } }, required: ['a'] };
    const body = buildAnthropicBody(
      { model: 'm', messages: [{ role: 'user', content: 'hi' }], responseFormat: { type: 'json_schema', name: 's', schema } },
      {},
      { official: true, promptCache: false },
    );
    const format = (body.output_config as { format: { schema: Record<string, unknown> } }).format;
    expect(format.schema.additionalProperties).toBe(false);
    expect(anthropicSchema({ type: 'object', additionalProperties: { type: 'number' } })).toBeNull();
    expect(anthropicSchema({ type: 'object', properties: { x: {} } })).toBeNull();

    const recordBody = buildAnthropicBody(
      {
        model: 'm',
        messages: [{ role: 'user', content: 'hi' }],
        responseFormat: { type: 'json_schema', name: 's', schema: { type: 'object', additionalProperties: { type: 'number' } } },
      },
      {},
      { official: true, promptCache: false },
    );
    expect(recordBody).not.toHaveProperty('output_config');
    expect(JSON.stringify(recordBody.system)).toContain('只输出一个 JSON 对象');
  });

  it('工具与工具选择', () => {
    const body = buildAnthropicBody(
      {
        model: 'm',
        messages: [{ role: 'user', content: 'hi' }],
        tools: [{ name: 'f', parameters: { type: 'object' } }],
        toolChoice: 'required',
      },
      {},
      { official: true, promptCache: false },
    );
    expect(body.tools).toEqual([{ name: 'f', description: '', input_schema: { type: 'object' } }]);
    expect(body.tool_choice).toEqual({ type: 'any' });
  });

  it('按 400 的说明决定去掉哪个参数', () => {
    const body = buildAnthropicBody(
      { ...req, responseFormat: { type: 'json_schema', name: 's', schema: { type: 'object', properties: {} } } },
      {},
      { official: false, promptCache: true },
    );
    expect(detectAnthropicFix(400, 'cache_control: Extra inputs are not permitted', {}, body)).toBe('noCache');
    expect(detectAnthropicFix(400, 'output_config.effort: Extra inputs are not permitted', {}, body)).toBe('noEffort');
    expect(detectAnthropicFix(400, 'output_config: Extra inputs', {}, body)).toBe('noEffort');
    expect(detectAnthropicFix(400, 'output_config: Extra inputs', { noEffort: true }, body)).toBe('noJsonSchema');
    expect(detectAnthropicFix(400, 'output_config.format.schema: invalid', {}, body)).toBe('noJsonSchema');
    expect(detectAnthropicFix(400, 'temperature is deprecated', {}, body)).toBe('noTemperature');
    expect(detectAnthropicFix(500, 'cache_control', {}, body)).toBeNull();
  });

  it('地址规整与官方识别', () => {
    expect(normalizeAnthropicBaseURL('https://api.anthropic.com/v1/messages/')).toBe('https://api.anthropic.com');
    expect(normalizeAnthropicBaseURL('https://api.minimaxi.com/anthropic')).toBe('https://api.minimaxi.com/anthropic');
    expect(normalizeAnthropicBaseURL('https://api.deepseek.com/anthropic/v1')).toBe('https://api.deepseek.com/anthropic');
    expect(isOfficialAnthropic('https://api.anthropic.com')).toBe(true);
    expect(isOfficialAnthropic('https://api.minimaxi.com/anthropic')).toBe(false);
  });
});

describe('AnthropicClient', () => {
  it('非流式对话返回文本与用量（缓存写入、命中分开算），带上密钥', async () => {
    const { client, records, server } = await setup({ apiKey: 'sk-test' });
    const req = {
      model: 'mock-chat',
      messages: [
        { role: 'system' as const, content: '一段很长的系统提示' },
        { role: 'user' as const, content: '只回复两个字母：OK' },
      ],
    };
    const first = await client.chat(req);
    expect(first.text).toBe('OK');
    expect(first.finishReason).toBe('stop');
    expect(first.usage.estimated).toBe(false);
    expect(first.usage.cacheWriteTokens).toBe(9);
    expect(first.usage.cachedInputTokens).toBe(0);
    const second = await client.chat(req);
    expect(second.usage.cachedInputTokens).toBe(9);
    expect(second.usage.cacheWriteTokens).toBe(0);
    expect(second.usage.inputTokens).toBe(first.usage.inputTokens);
    // 兼容服务额外带 x-api-key
    expect(server.requestMeta[0]).toMatchObject({ format: 'anthropic', auth: 'sk-test' });
    expect(records).toHaveLength(2);
    expect(records[0]).toMatchObject({ kind: 'chat', status: 'ok', httpStatus: 200, url: `${server.rootURL}/v1/messages` });
    // 缓存写入按 1.25 倍计价
    const cost = computeCost(first.usage, { input: 1, output: 0 });
    expect(cost).toBeCloseTo((first.usage.inputTokens - 9 + 9 * 1.25) / 1e6, 10);
  });

  it('流式对话逐字产出，并拿到思考内容', async () => {
    const { client, records } = await setup({ reasoning: '先想想', reply: () => '雾从海面上漫过来。' });
    const { events, result } = await drain(client.chatStream({ model: 'mock-chat', messages: [{ role: 'user', content: '写' }] }));
    expect(events.filter((e) => e.type === 'text').map((e) => (e as { delta: string }).delta).join('')).toBe('雾从海面上漫过来。');
    expect(events.some((e) => e.type === 'reasoning')).toBe(true);
    const r = result as Awaited<ReturnType<typeof client.chat>>;
    expect(r.reasoning).toBe('先想想');
    expect(r.ttftMs).not.toBeNull();
    expect(records[0]).toMatchObject({ kind: 'chat_stream', status: 'ok' });
  });

  it('工具调用拼出完整参数', async () => {
    const { client } = await setup();
    const r = await client.chat({
      model: 'mock-chat',
      messages: [{ role: 'user', content: '天气' }],
      tools: [{ name: 'get_weather', parameters: { type: 'object' } }],
    });
    expect(r.finishReason).toBe('tool_calls');
    expect(r.toolCalls).toEqual([{ id: 'call_mock_1', name: 'get_weather', arguments: '{"city":"北京"}' }]);
  });

  it('拒答变成 reason 为 refusal 的错误，不重试', async () => {
    const { client, records } = await setup({ blockIf: '危险' });
    const err = await client.chat({ model: 'mock-chat', messages: [{ role: 'user', content: '危险的事' }] }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ProviderError);
    expect((err as ProviderError).reason).toBe('refusal');
    expect(records).toHaveLength(1);
    const streamErr = await drain(client.chatStream({ model: 'mock-chat', messages: [{ role: 'user', content: '危险的事' }] })).catch(
      (e: unknown) => e,
    );
    expect((streamErr as ProviderError).reason).toBe('refusal');
  });

  it('不认缓存断点、思考强度、temperature 的服务自动去掉并报告修正', async () => {
    const { client, server } = await setup({ noCache: true, noEffort: true, noTemperature: true });
    const r = await client.chat({
      model: 'mock-chat',
      messages: [
        { role: 'system', content: 's' },
        { role: 'user', content: 'hi' },
      ],
      effort: 'low',
      temperature: 0.5,
    });
    expect(r.fixes.sort()).toEqual(['noCache', 'noEffort', 'noTemperature']);
    const last = server.requests.at(-1)!;
    expect(last).not.toHaveProperty('cache_control');
    expect(last).not.toHaveProperty('output_config');
    expect(last).not.toHaveProperty('temperature');
  });

  it('429 自动重试', async () => {
    const { client, records } = await setup({ failFirst: 1 });
    const r = await client.chat({ model: 'mock-chat', messages: [{ role: 'user', content: 'hi' }] });
    expect(r.text).toContain('模拟模型');
    expect(records.map((x) => x.status)).toEqual(['error', 'ok']);
    expect(records[0]!.httpStatus).toBe(429);
  });

  it('密钥错误给出中文说明', async () => {
    server = await startMockServer({ apiKey: 'right', chunkDelayMs: 0 });
    const client = new AnthropicClient({ baseURL: server.rootURL, apiKey: 'wrong' });
    await expect(client.chat({ model: 'm', messages: [{ role: 'user', content: 'hi' }] })).rejects.toThrow(/API Key 无效/);
  });

  it('不填密钥也能用（本地代理），不会去读环境变量里的凭据', async () => {
    const saved = process.env.ANTHROPIC_API_KEY;
    process.env.ANTHROPIC_API_KEY = 'from-env';
    try {
      const { client, server } = await setup();
      const r = await client.chat({ model: 'mock-chat', messages: [{ role: 'user', content: '只回复两个字母：OK' }] });
      expect(r.text).toBe('OK');
      expect(server.requestMeta[0]!.auth).toBeNull();
    } finally {
      if (saved === undefined) delete process.env.ANTHROPIC_API_KEY;
      else process.env.ANTHROPIC_API_KEY = saved;
    }
  });

  it('中途取消记为 aborted', async () => {
    const { client, records } = await setup({ chunkDelayMs: 20, reply: () => '一'.repeat(400) });
    const ctrl = new AbortController();
    const gen = client.chatStream({ model: 'mock-chat', messages: [{ role: 'user', content: 'x' }] }, { signal: ctrl.signal });
    await gen.next();
    ctrl.abort();
    await expect(drain(gen)).rejects.toMatchObject({ aborted: true });
    expect(records.at(-1)).toMatchObject({ status: 'aborted' });
  });

  it('流式响应太久没有新数据就断开并报错', async () => {
    server = await startMockServer({ chunkDelayMs: 400, reply: () => '一二三四五六' });
    const client = new AnthropicClient({ baseURL: server.rootURL, timeoutMs: 150, maxRetries: 0 });
    await expect(drain(client.chatStream({ model: 'm', messages: [{ role: 'user', content: 'x' }] }))).rejects.toThrow(
      /没有新数据/,
    );
  });

  it('连不上服务时提示检查服务', async () => {
    const client = new AnthropicClient({ baseURL: 'http://127.0.0.1:9', maxRetries: 0 });
    await expect(client.chat({ model: 'm', messages: [{ role: 'user', content: 'hi' }] })).rejects.toThrow(/无法连接/);
  });

  it('拉取模型列表', async () => {
    const { client } = await setup({ models: ['b-model', 'a-model'] });
    expect(await client.listModels()).toEqual(['a-model', 'b-model']);
  });

  it('能力探测：结构化输出、工具都能认出来', async () => {
    const { server } = await setup();
    const client = createTextClient('anthropic', { baseURL: server.baseURL, retryBaseDelayMs: 1 });
    expect(client.kind).toBe('anthropic');
    const caps = await probeCapabilities(client, 'mock-chat');
    expect(caps).toMatchObject({ chat: true, streaming: true, streamUsage: true, jsonSchema: true, jsonObject: true, tools: true });
  });
});
