import { afterEach, describe, expect, it } from 'vitest';
import {
  buildGeminiBody,
  createTextClient,
  detectGeminiFix,
  type ExchangeRecord,
  GeminiClient,
  normalizeGeminiBaseURL,
  probeCapabilities,
  ProviderError,
  safetySettings,
  type StreamEvent,
  thinkingConfig,
} from '../src/index.ts';
import { type MockServer, type MockServerOptions, startMockServer } from '../src/testing/mock-server.ts';

let server: MockServer | undefined;
afterEach(async () => {
  await server?.close();
  server = undefined;
});

const SAFETY = { harassment: 'none', hate: 'none', sexual: 'default', dangerous: 'off' } as const;

async function setup(opts: MockServerOptions = {}) {
  server = await startMockServer({ chunkDelayMs: 0, ...opts });
  const records: ExchangeRecord[] = [];
  const client = new GeminiClient({
    baseURL: server.rootURL,
    apiKey: opts.apiKey,
    safety: SAFETY,
    retryBaseDelayMs: 1,
    onExchange: (r) => records.push(r),
  });
  return { client, records, server };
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

describe('Gemini 请求体', () => {
  it('系统提示、角色、生成参数、思考和安全设置', () => {
    const body = buildGeminiBody(
      {
        model: 'gemini-3-flash',
        messages: [
          { role: 'system', content: '你是导演' },
          { role: 'user', content: '开始' },
          { role: 'assistant', content: '雾起了' },
          { role: 'user', content: '继续写' },
        ],
        temperature: 0.9,
        maxTokens: 300,
        effort: 'high',
        stop: ['END'],
      },
      {},
      SAFETY,
    );
    expect(body.systemInstruction).toEqual({ parts: [{ text: '你是导演' }] });
    expect((body.contents as { role: string }[]).map((c) => c.role)).toEqual(['user', 'model', 'user']);
    expect(body.generationConfig).toEqual({
      temperature: 0.9,
      maxOutputTokens: 300,
      stopSequences: ['END'],
      thinkingConfig: { thinkingLevel: 'high' },
    });
    // default 不发
    expect(body.safetySettings).toEqual([
      { category: 'HARM_CATEGORY_HARASSMENT', threshold: 'BLOCK_NONE' },
      { category: 'HARM_CATEGORY_HATE_SPEECH', threshold: 'BLOCK_NONE' },
      { category: 'HARM_CATEGORY_DANGEROUS_CONTENT', threshold: 'OFF' },
    ]);
  });

  it('2.x 模型用思考预算', () => {
    expect(thinkingConfig('gemini-2.5-flash', 'medium')).toEqual({ thinkingBudget: 4096 });
    expect(thinkingConfig('models/gemini-3-pro', 'low')).toEqual({ thinkingLevel: 'low' });
  });

  it('json_schema 用 responseJsonSchema；去掉 schema 后只留 JSON 模式加提示', () => {
    const req = {
      model: 'g',
      messages: [{ role: 'user' as const, content: 'hi' }],
      responseFormat: { type: 'json_schema' as const, name: 's', schema: { type: 'object' } },
    };
    expect(buildGeminiBody(req, {}, undefined).generationConfig).toEqual({
      responseMimeType: 'application/json',
      responseJsonSchema: { type: 'object' },
    });
    const fixed = buildGeminiBody(req, { noJsonSchema: true }, undefined);
    expect(fixed.generationConfig).toEqual({ responseMimeType: 'application/json' });
    expect(JSON.stringify(fixed.systemInstruction)).toContain('只输出一个 JSON 对象');
  });

  it('工具调用与结果', () => {
    const body = buildGeminiBody(
      {
        model: 'g',
        messages: [
          { role: 'user', content: '查' },
          { role: 'assistant', content: '', toolCalls: [{ id: 'c1', name: 'get_weather', arguments: '{"city":"北京"}' }] },
          { role: 'tool', toolCallId: 'c1', content: '晴' },
        ],
        tools: [{ name: 'get_weather', parameters: { type: 'object' } }],
        toolChoice: { name: 'get_weather' },
      },
      {},
      undefined,
    );
    const contents = body.contents as { role: string; parts: Record<string, unknown>[] }[];
    expect(contents[1]!.parts[0]).toEqual({ functionCall: { id: 'c1', name: 'get_weather', args: { city: '北京' } } });
    expect(contents[2]!.parts[0]).toEqual({ functionResponse: { id: 'c1', name: 'get_weather', response: { result: '晴' } } });
    expect(body.toolConfig).toEqual({ functionCallingConfig: { mode: 'ANY', allowedFunctionNames: ['get_weather'] } });
  });

  it('按 400 的说明决定去掉哪个参数', () => {
    const body = buildGeminiBody(
      {
        model: 'g',
        messages: [{ role: 'user', content: 'hi' }],
        effort: 'low',
        responseFormat: { type: 'json_schema', name: 's', schema: { type: 'object' } },
      },
      {},
      undefined,
    );
    expect(detectGeminiFix(400, 'Thinking is not supported for this model.', {}, body)).toBe('noEffort');
    expect(detectGeminiFix(400, 'response_json_schema: invalid', {}, body)).toBe('noJsonSchema');
    expect(detectGeminiFix(503, 'thinking', {}, body)).toBeNull();
  });

  it('地址规整与安全设置', () => {
    expect(normalizeGeminiBaseURL('https://generativelanguage.googleapis.com/v1beta/')).toBe(
      'https://generativelanguage.googleapis.com',
    );
    expect(normalizeGeminiBaseURL('https://x.com/v1beta/models/gemini-3:generateContent')).toBe('https://x.com');
    expect(safetySettings(undefined)).toEqual([]);
  });
});

describe('GeminiClient', () => {
  it('非流式对话：文本、用量（思考 token 算输出），密钥放在 x-goog-api-key', async () => {
    const { client, records, server } = await setup({ apiKey: 'g-key' });
    const r = await client.chat({ model: 'mock-chat', messages: [{ role: 'user', content: '只回复两个字母：OK' }], effort: 'low' });
    expect(r.text).toBe('OK');
    expect(r.finishReason).toBe('stop');
    expect(r.usage).toMatchObject({ outputTokens: 2 + 5, reasoningTokens: 5, estimated: false });
    expect(server.requestMeta[0]).toMatchObject({ format: 'gemini', auth: 'g-key' });
    expect(server.requestMeta[0]!.path).toContain('/v1beta/models/mock-chat:generateContent');
    expect(records[0]).toMatchObject({ kind: 'chat', status: 'ok' });
  });

  it('流式对话逐段产出，最后一块带用量', async () => {
    const { client } = await setup({ reply: () => '雾从海面上漫过来，煤气灯的光晕被揉成一团团昏黄。' });
    const { events, result } = await drain(client.chatStream({ model: 'mock-chat', messages: [{ role: 'user', content: '写' }] }));
    expect(events.length).toBeGreaterThan(3);
    const r = result as Awaited<ReturnType<typeof client.chat>>;
    expect(r.text).toBe('雾从海面上漫过来，煤气灯的光晕被揉成一团团昏黄。');
    expect(r.usage.estimated).toBe(false);
  });

  it('安全过滤拦下变成 reason 为 blocked 的错误', async () => {
    const { client } = await setup({ blockIf: '危险' });
    const err = await client.chat({ model: 'mock-chat', messages: [{ role: 'user', content: '危险的事' }] }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ProviderError);
    expect((err as ProviderError).reason).toBe('blocked');
    const streamErr = await drain(client.chatStream({ model: 'mock-chat', messages: [{ role: 'user', content: '危险' }] })).catch(
      (e: unknown) => e,
    );
    expect((streamErr as ProviderError).reason).toBe('blocked');
  });

  it('不认思考设置的模型自动去掉', async () => {
    const { client } = await setup({ noEffort: true });
    const r = await client.chat({ model: 'gemini-2.0-flash', messages: [{ role: 'user', content: 'hi' }], effort: 'low' });
    expect(r.fixes).toEqual(['noEffort']);
  });

  it('429 自动重试', async () => {
    const { client, records } = await setup({ failFirst: 1 });
    await client.chat({ model: 'mock-chat', messages: [{ role: 'user', content: 'hi' }] });
    expect(records.map((x) => x.status)).toEqual(['error', 'ok']);
  });

  it('拉取模型列表，只留能生成文本的', async () => {
    const { client } = await setup({ models: ['gemini-b', 'gemini-a'] });
    expect(await client.listModels()).toEqual(['gemini-a', 'gemini-b']);
  });

  it('能力探测', async () => {
    const { server } = await setup();
    const client = createTextClient('gemini', { baseURL: `${server.rootURL}/v1beta`, retryBaseDelayMs: 1 });
    const caps = await probeCapabilities(client, 'mock-chat');
    expect(caps).toMatchObject({ chat: true, streaming: true, streamUsage: true, jsonSchema: true, jsonObject: true, tools: true });
  });
});
