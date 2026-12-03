import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { type MockMessage, type MockRequestInfo, schemaNameOf, storyReply } from './mock-story.ts';
import { encodeWav } from '../audio.ts';
import { decodeJpeg, isJpeg } from '../jpeg.ts';
import { decodePng, encodeRgbaPng } from '../png.ts';
import { colorOf, mockImage, mockSprite } from './png.ts';

export type { MockRequestInfo } from './mock-story.ts';
export { storyReply } from './mock-story.ts';
export { colorOf, encodePng, mockImage, mockSprite } from './png.ts';

/**
 * 一个本地的模拟 OpenAI 兼容服务，用于测试和没有 API Key 时的开发调试。
 * 各项开关可以模拟不同服务商的"兼容程度"。
 */
export interface MockServerOptions {
  /** 设置后要求请求带 Authorization: Bearer <apiKey>。 */
  apiKey?: string;
  models?: string[];
  /** 是否支持 stream_options（默认 true）；false 时带 stream_options 的请求返回 400。 */
  streamUsage?: boolean;
  /** 是否按 json_schema 约束输出（默认 true）；false 时忽略 response_format。 */
  jsonSchema?: boolean;
  /** 是否支持 json_object（默认 true）。 */
  jsonObject?: boolean;
  /** 是否支持工具调用（默认 true）。 */
  tools?: boolean;
  /** 模拟只接受 max_completion_tokens 的推理模型。 */
  requireMaxCompletionTokens?: boolean;
  /** 前 N 次对话请求返回 429。 */
  failFirst?: number;
  /** 流式分片之间的间隔，默认 5 毫秒。 */
  chunkDelayMs?: number;
  /** 在正文前输出的推理内容（模拟 DeepSeek 的 reasoning_content）。 */
  reasoning?: string;
  /** 把推理写进正文开头的 <think>…</think>（模拟 MiniMax M2 / M3 等模型）。 */
  thinkInContent?: boolean;
  /** 自定义回复；返回 undefined 时走内置逻辑（故事模型 → 默认回复）。 */
  reply?: (lastUserMessage: string, info: MockRequestInfo) => string | undefined;
  /** 内置的故事模型（认出创世和游玩请求并返回固定内容），默认开启。 */
  story?: boolean;
  /** 图像接口（/v1/images/generations）每张图的延迟，默认 0。 */
  imageDelayMs?: number;
  /** 前 N 次图像请求返回 500。 */
  imageFailFirst?: number;
  /** 提示词里含有这段文字的图像请求总是返回 400（测试失败的槽）。 */
  imageRejectIf?: string;
  /** 图像接口返回 url 而不是 b64_json（模拟 MiniMax 的 OSS 链接）。 */
  imageUrl?: boolean;
  /** 模拟不认识 response_format 的服务（例如 gpt-image-1）：带了就返回 400。 */
  imageNoResponseFormat?: boolean;
  /** 模拟支持透明输出的服务：立绘请求带了 background: "transparent" 就返回透明底的图。默认像 H3 一样忽略这个字段。 */
  imageTransparent?: boolean;
  /** 模拟不认识 background 字段的服务：带了就返回 400。 */
  imageNoBackground?: boolean;
  /** 提示词里含有这段文字的立绘画成杂乱的底（抠图检查不通过）。 */
  imageNoisyIf?: string;
  /** 立绘的文生图返回这张 JPEG（模拟 H3 这类只出 JPEG 的服务）。 */
  spriteJpeg?: Uint8Array;
  /** 提示词里含有 if 的基础立绘画成全身像或者只画上半身（构图检查不通过）；给了 times 就只有前几次这样。 */
  spriteFraming?: { if: string; framing: 'full' | 'bust'; times?: number };
  /** 音乐接口（/v1/music_generation）每首的延迟，默认 0。 */
  musicDelayMs?: number;
  /** 音乐接口返回这个错误（模拟套餐不含音乐之类；http 不给就是 HTTP 200 加 base_resp）。 */
  musicError?: { code: number; message: string; http?: number };
  /** 语音接口（/v1/audio/speech、/v1/t2a_v2）每句的延迟，默认 0。 */
  speechDelayMs?: number;
  /** 模拟不支持情绪的 MiniMax 语音模型：带了 emotion 就报 2013。 */
  speechNoEmotion?: boolean;
  /** 文字里有这段的语音请求返回 500。 */
  speechFailIf?: string;
  /** 异步任务接口（/v1/jobs，测自定义接口的轮询）：查询几次之后才完成，默认 2。 */
  jobPolls?: number;
  /** 假的 ComfyUI（/prompt、/history）：查询几次之后才画完，默认 1。 */
  comfyPolls?: number;
  /** 最后一条用户消息含有这段文字时，模拟拒答或内容审查（OpenAI 是 content_filter，Anthropic 是 refusal，Gemini 是 SAFETY）。 */
  blockIf?: string;
  /** 模拟不认思考强度的服务：带了 reasoning_effort / output_config.effort / thinkingConfig 就返回 400。 */
  noEffort?: boolean;
  /** 模拟不认缓存断点的 Anthropic 兼容服务：带了 cache_control 就返回 400。 */
  noCache?: boolean;
  /** 模拟不认 temperature 的 Anthropic 官方新版接口：带了就返回 400。 */
  noTemperature?: boolean;
  /** 绑定的主机，默认 127.0.0.1。 */
  host?: string;
  port?: number;
}

export interface MockServer {
  /** 形如 http://127.0.0.1:12345/v1 */
  baseURL: string;
  /** 不带 /v1 的根地址，Anthropic、Gemini 格式用它（填 baseURL 也行，客户端会去掉 /v1）。 */
  rootURL: string;
  /** 收到的所有对话请求体（三种格式都在这里，原样保存）。 */
  requests: Record<string, unknown>[];
  /** 每个对话请求的格式和鉴权头，和 requests 一一对应。 */
  requestMeta: { format: 'openai' | 'anthropic' | 'gemini'; auth: string | null; path: string }[];
  /** 收到的所有图像请求体（改图请求带 edit: true 和参考图的字节数 imageBytes）。 */
  imageRequests: Record<string, unknown>[];
  /** 收到的抠图请求（/api/remove）。 */
  cutoutRequests: { model: string; bytes: number }[];
  /** 收到的音乐请求体。 */
  musicRequests: Record<string, unknown>[];
  /** 收到的语音请求体（OpenAI 风格的带 api: 'openai'，MiniMax 的带 api: 'minimax'）。 */
  speechRequests: Record<string, unknown>[];
  /** 异步任务接口收到的提交（请求体）和查询次数。 */
  jobRequests: Record<string, unknown>[];
  jobQueries: number;
  /** 假的 ComfyUI 的地址（没有 /v1），形如 http://127.0.0.1:12345 */
  comfyURL: string;
  /** 假的 ComfyUI 收到的工作流（从节点里取出的提示词、尺寸、种子、模型、重绘幅度、参考图）。 */
  comfyRequests: ComfyMockRequest[];
  /** 假的 ComfyUI 收到的上传（/upload/image）的文件名。 */
  comfyUploads: string[];
  /** 假的 ComfyUI 被删掉的排队任务（/queue）。 */
  comfyDeleted: string[];
  close(): Promise<void>;
}

export interface ComfyMockRequest {
  promptId: string;
  prompt: string;
  negative: string;
  width: number;
  height: number;
  seed: unknown;
  model: unknown;
  denoise: unknown;
  /** LoadImage 的图（改图时是上传后的文件名）。 */
  image: string | null;
  clientId: unknown;
}

/** 假的 ComfyUI 认得的节点（ComfyUI 自带的几个）和模型。 */
const COMFY_NODES = new Set(['CheckpointLoaderSimple', 'CLIPTextEncode', 'EmptyLatentImage', 'KSampler', 'VAEDecode', 'VAEEncode', 'SaveImage', 'PreviewImage', 'LoadImage', 'ImageScale']);
export const MOCK_COMFY_MODELS = ['mock-sdxl.safetensors', 'mock-anime.safetensors'];

type ComfyNode = { class_type: string; inputs: Record<string, unknown> };

type WireMessage = MockMessage;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function defaultReply(last: string): string {
  if (last.includes('只回复两个字母')) return 'OK';
  if (last.includes('从 1 数到 5')) return '1 2 3 4 5';
  return `你好！我是 Auto-ADV 的模拟模型，不会真的思考。你刚才说的是：「${last}」`;
}

function sendJson(res: http.ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', ...headers });
  res.end(JSON.stringify(body));
}

/** 读 multipart 表单（借 fetch 的 Request 解析）。 */
async function readForm(req: http.IncomingMessage): Promise<FormData> {
  const parts: Buffer[] = [];
  for await (const part of req) parts.push(part as Buffer);
  const headers = new Headers();
  for (const [k, v] of Object.entries(req.headers)) if (typeof v === 'string') headers.set(k, v);
  return new Request('http://mock.local/', { method: 'POST', headers, body: Buffer.concat(parts) }).formData();
}

/** 模拟改图：保持参考图不变，只在脸上按提示词换一个颜色的"嘴"（和 mockSprite 的位置一样）。 */
function mockEdit(reference: Uint8Array, prompt: string): Buffer {
  const img = isJpeg(reference) ? decodeJpeg(reference) : decodePng(reference);
  const { width, height, data } = img;
  const [r, g, b] = colorOf(prompt);
  const cx = width / 2;
  const headY = height * 0.26;
  const headR = Math.min(width, height) * 0.16;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const dx = x + 0.5 - cx;
      const dy = y + 0.5 - headY;
      if (Math.abs(dx) < headR * 0.4 && dy > headR * 0.3 && dy < headR * 0.55) data.set([r, g, b, 255], (y * width + x) * 4);
    }
  }
  return encodeRgbaPng(img);
}

/** 模拟的音乐：两秒的正弦波（音高按提示词换），头尾淡入淡出。 */
export function mockMusic(prompt: string, seconds = 2, rate = 8000): Uint8Array {
  const [r, g, b] = colorOf(prompt);
  const freq = 220 + ((r * 7 + g * 3 + b) % 440);
  const n = Math.round(seconds * rate);
  const samples = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const env = Math.min(1, i / (rate * 0.1), (n - i) / (rate * 0.1));
    samples[i] = 0.2 * env * Math.sin((2 * Math.PI * freq * i) / rate);
  }
  return encodeWav(samples, rate);
}

/** 模拟语音的时长：每个字 60 毫秒，最短 0.4 秒。 */
export const speechMs = (text: string) => Math.max(400, [...text].length * 60);

/** 模拟的语音：一段按音色换音高的提示音，长短按字数。 */
export function mockSpeech(text: string, voice: string, rate = 8000): Uint8Array {
  const [r, g, b] = colorOf(voice);
  const freq = 300 + ((r * 5 + g * 3 + b) % 500);
  const n = Math.round((speechMs(text) / 1000) * rate);
  const samples = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const env = Math.min(1, i / (rate * 0.02), (n - i) / (rate * 0.02));
    samples[i] = 0.15 * env * Math.sin((2 * Math.PI * freq * i) / rate);
  }
  return encodeWav(samples, rate);
}

/** 模拟服务的系统音色。 */
export const MOCK_VOICES = [
  { id: 'mock_girl_bright', name: '明亮少女', description: '女声，少女，明亮活泼' },
  { id: 'mock_girl_calm', name: '温柔女声', description: '女声，青年，温柔沉静' },
  { id: 'mock_boy_clear', name: '清爽少年', description: '男声，少年，清爽' },
  { id: 'mock_man_deep', name: '沉稳男声', description: '男声，青年，低沉稳重' },
  { id: 'mock_elder', name: '老年男声', description: '男声，老年，沙哑和蔼' },
  { id: 'mock_narrator', name: '旁白', description: '中性，平稳的叙述' },
];

function chunk(text: string, size: number): string[] {
  const chars = [...text];
  const out: string[] = [];
  for (let i = 0; i < chars.length; i += size) out.push(chars.slice(i, i + size).join(''));
  return out;
}

export async function startMockServer(options: MockServerOptions = {}): Promise<MockServer> {
  const opts = {
    streamUsage: true,
    jsonSchema: true,
    jsonObject: true,
    tools: true,
    chunkDelayMs: 5,
    story: true,
    models: ['mock-chat', 'mock-reasoner'],
    ...options,
  };
  const requests: Record<string, unknown>[] = [];
  const imageRequests: Record<string, unknown>[] = [];
  const cutoutRequests: { model: string; bytes: number }[] = [];
  const musicRequests: Record<string, unknown>[] = [];
  const jobRequests: Record<string, unknown>[] = [];
  const speechRequests: Record<string, unknown>[] = [];
  const jobs = new Map<string, { body: Record<string, unknown>; polls: number }>();
  const comfyRequests: ComfyMockRequest[] = [];
  const comfyUploads: string[] = [];
  const comfyDeleted: string[] = [];
  const comfyJobs = new Map<string, { req: ComfyMockRequest; polls: number; reference: Uint8Array | null; output: string }>();
  const comfyInputs = new Map<string, Uint8Array>();
  let jobQueries = 0;
  const files = new Map<string, Buffer>();
  let chatCount = 0;
  let imageCount = 0;
  let badFraming = 0;

  const requestMeta: MockServer['requestMeta'] = [];
  /** Anthropic 格式的缓存：见过的系统提示（第一次算写入，之后算命中）。 */
  const cachedSystems = new Set<string>();

  /** 三种格式共用的回复逻辑：先认工具调用，再自定义回复、故事模型、结构化输出，最后默认回复。 */
  const compose = (
    messages: WireMessage[],
    body: Record<string, unknown>,
    wantsTool: boolean,
    structured: 'schema' | 'object' | null,
  ) => {
    const lastUser = [...messages].reverse().find((m) => m.role === 'user')?.content ?? '';
    const info: MockRequestInfo = { messages, schemaName: schemaNameOf(body, messages), count: chatCount };
    const custom = opts.reply?.(lastUser, info) ?? (opts.story ? storyReply(info) : undefined);
    let text = '';
    let toolCall: { id: string; name: string; arguments: string } | null = null;
    if (wantsTool) {
      toolCall = { id: 'call_mock_1', name: 'get_weather', arguments: JSON.stringify({ city: '北京' }) };
    } else if (custom !== undefined) {
      text = custom;
    } else if (structured === 'schema' && opts.jsonSchema) {
      text = JSON.stringify({ answer: '2' });
    } else if (structured === 'object' && opts.jsonObject) {
      text = JSON.stringify({ answer: '2' });
    } else {
      text = defaultReply(lastUser);
    }
    let reasoning = opts.reasoning ?? '';
    if (opts.thinkInContent && !toolCall) {
      text = `<think>${reasoning || '先想一想。'}</think>\n\n${text}`;
      reasoning = '';
    }
    const blocked = !!opts.blockIf && lastUser.includes(opts.blockIf);
    // 拦下的请求、离屏推演和「与此同时」插叙（25.3）不占模拟剧情的计数：
    // 不打乱后面按计数轮换的剧情（导演的时间、换地点、CG 等），后台推演和主线谁先谁后也不影响
    const system = messages.find((m) => m.role === 'system')?.content ?? '';
    if (blocked || info.schemaName === 'offscreen_sim' || String(system).includes('写一小段「与此同时」')) chatCount--;
    const promptTokens = messages.reduce((n, m) => n + [...String(m.content)].length, 0);
    return { text, reasoning, toolCall, blocked, promptTokens };
  };

  const readJson = async (req: http.IncomingMessage) => {
    let raw = '';
    for await (const part of req) raw += part;
    return JSON.parse(raw || '{}') as Record<string, unknown>;
  };

  const blockText = (content: unknown): string =>
    typeof content === 'string'
      ? content
      : Array.isArray(content)
        ? content
            .map((b: Record<string, unknown>) =>
              b.type === 'text' ? String(b.text ?? '') : b.type === 'tool_result' ? String(b.content ?? '') : '',
            )
            .join('')
        : '';

  /** Anthropic 格式：POST /v1/messages（流式事件和官方一样带 event: 行）。 */
  const handleAnthropic = async (req: http.IncomingMessage, res: http.ServerResponse) => {
    const body = await readJson(req);
    requests.push(body);
    requestMeta.push({ format: 'anthropic', auth: String(req.headers['x-api-key'] ?? req.headers.authorization ?? '') || null, path: '/v1/messages' });
    chatCount++;
    const bad = (message: string) => sendJson(res, 400, { type: 'error', error: { type: 'invalid_request_error', message } });
    if (opts.failFirst && chatCount <= opts.failFirst) {
      return sendJson(res, 429, { type: 'error', error: { type: 'rate_limit_error', message: 'Rate limit reached' } }, { 'retry-after': '0' });
    }
    const oc = (body.output_config ?? {}) as { effort?: string; format?: { type?: string } };
    const system = (Array.isArray(body.system) ? body.system : body.system ? [{ type: 'text', text: body.system }] : []) as Record<string, unknown>[];
    const hasCache = !!body.cache_control || system.some((b) => b.cache_control);
    if (opts.noCache && hasCache) return bad('cache_control: Extra inputs are not permitted');
    if (opts.noEffort && oc.effort) return bad('output_config.effort: Extra inputs are not permitted');
    if (opts.noTemperature && body.temperature !== undefined) return bad('temperature: Extra inputs are not permitted');
    if (oc.format && !opts.jsonSchema) return bad('output_config.format: json_schema is not supported');
    if (typeof body.max_tokens !== 'number') return bad('max_tokens: Field required');
    const turns = (body.messages as { role: string; content: unknown }[]) ?? [];
    if (turns[0]?.role !== 'user') return bad('messages: first message must use the "user" role');
    for (let i = 1; i < turns.length; i++) {
      if (turns[i]!.role === turns[i - 1]!.role) return bad('messages: roles must alternate between "user" and "assistant"');
    }
    if (turns[turns.length - 1]?.role === 'assistant') return bad('This model does not support assistant message prefill.');
    const systemText = system.map((b) => String(b.text ?? '')).join('\n\n');
    const messages: WireMessage[] = [
      ...(systemText ? [{ role: 'system', content: systemText }] : []),
      ...turns.map((t) => ({ role: t.role, content: blockText(t.content) })),
    ];
    const wantsTool = !!opts.tools && Array.isArray(body.tools) && body.tools.length > 0;
    // 没有原生 JSON 模式：客户端把"只输出 JSON"写进系统提示，模拟模型照做
    const r = compose(messages, body, wantsTool, oc.format ? 'schema' : systemText.includes('只输出一个 JSON 对象') ? 'object' : null);
    // 缓存：系统提示第一次见算写入，之后算命中；其余算普通输入
    const sysTokens = [...systemText].length;
    let cacheWrite = 0;
    let cacheRead = 0;
    if (hasCache && sysTokens) {
      if (cachedSystems.has(systemText)) cacheRead = sysTokens;
      else {
        cachedSystems.add(systemText);
        cacheWrite = sysTokens;
      }
    }
    const usageIn = {
      input_tokens: r.promptTokens - cacheRead - cacheWrite,
      cache_creation_input_tokens: cacheWrite,
      cache_read_input_tokens: cacheRead,
    };
    const outTokens = [...r.text].length + [...r.reasoning].length + (r.toolCall ? 10 : 0);
    const stop = r.blocked ? 'refusal' : r.toolCall ? 'tool_use' : 'end_turn';
    // 拒答常常是写了几个字之后才停下（流式的安全分类器），模拟这种情况
    const text = r.blocked ? [...r.text].slice(0, 4).join('') : r.text;
    const model = String(body.model ?? 'mock-chat');
    const content: Record<string, unknown>[] = [];
    if (r.reasoning) content.push({ type: 'thinking', thinking: r.reasoning, signature: 'mock' });
    if (text) content.push({ type: 'text', text });
    if (r.toolCall) content.push({ type: 'tool_use', id: r.toolCall.id, name: r.toolCall.name, input: JSON.parse(r.toolCall.arguments) });
    const message = {
      id: `msg_mock_${chatCount}`, type: 'message', role: 'assistant', model, content,
      stop_reason: stop, stop_sequence: null, usage: { ...usageIn, output_tokens: outTokens },
    };
    if (!body.stream) return sendJson(res, 200, message);

    res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache' });
    const send = async (type: string, payload: Record<string, unknown>) => {
      res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...payload })}\n\n`);
      if (opts.chunkDelayMs) await sleep(opts.chunkDelayMs);
    };
    await send('message_start', { message: { ...message, content: [], stop_reason: null, usage: { ...usageIn, output_tokens: 1 } } });
    let index = 0;
    if (r.reasoning) {
      await send('content_block_start', { index, content_block: { type: 'thinking', thinking: '', signature: '' } });
      for (const piece of chunk(r.reasoning, 3)) await send('content_block_delta', { index, delta: { type: 'thinking_delta', thinking: piece } });
      await send('content_block_stop', { index });
      index++;
    }
    if (text) {
      await send('content_block_start', { index, content_block: { type: 'text', text: '' } });
      for (const piece of chunk(text, Math.max(2, Math.ceil([...text].length / 200)))) {
        await send('content_block_delta', { index, delta: { type: 'text_delta', text: piece } });
      }
      await send('content_block_stop', { index });
      index++;
    }
    if (r.toolCall) {
      await send('content_block_start', { index, content_block: { type: 'tool_use', id: r.toolCall.id, name: r.toolCall.name, input: {} } });
      for (const piece of chunk(r.toolCall.arguments, 5)) {
        await send('content_block_delta', { index, delta: { type: 'input_json_delta', partial_json: piece } });
      }
      await send('content_block_stop', { index });
    }
    await send('message_delta', { delta: { stop_reason: stop, stop_sequence: null }, usage: { output_tokens: outTokens } });
    await send('message_stop', {});
    res.end();
  };

  /** Gemini 格式：POST /v1beta/models/{model}:generateContent 和 :streamGenerateContent?alt=sse。 */
  const handleGemini = async (req: http.IncomingMessage, res: http.ServerResponse, model: string, stream: boolean) => {
    const body = await readJson(req);
    requests.push(body);
    requestMeta.push({ format: 'gemini', auth: String(req.headers['x-goog-api-key'] ?? '') || null, path: req.url ?? '' });
    chatCount++;
    const bad = (message: string) => sendJson(res, 400, { error: { code: 400, message, status: 'INVALID_ARGUMENT' } });
    if (opts.failFirst && chatCount <= opts.failFirst) {
      return sendJson(res, 429, { error: { code: 429, message: 'Resource has been exhausted', status: 'RESOURCE_EXHAUSTED' } });
    }
    const gen = (body.generationConfig ?? {}) as Record<string, unknown>;
    if (opts.noEffort && gen.thinkingConfig) return bad('Thinking is not supported for this model.');
    if (gen.responseJsonSchema && !opts.jsonSchema) return bad('Invalid JSON payload: response_json_schema is not supported');
    const contents = (body.contents as { role: string; parts: Record<string, unknown>[] }[]) ?? [];
    const sys = (body.systemInstruction as { parts?: { text?: string }[] } | undefined)?.parts?.map((p) => p.text ?? '').join('') ?? '';
    const messages: WireMessage[] = [
      ...(sys ? [{ role: 'system', content: sys }] : []),
      ...contents.map((c) => ({
        role: c.role === 'model' ? 'assistant' : 'user',
        content: c.parts.map((p) => (typeof p.text === 'string' ? p.text : '')).join(''),
      })),
    ];
    const wantsTool = !!opts.tools && Array.isArray(body.tools) && body.tools.length > 0;
    const structured = gen.responseJsonSchema ? 'schema' : gen.responseMimeType === 'application/json' ? 'object' : null;
    const r = compose(messages, body, wantsTool, structured);
    const usageMetadata = {
      promptTokenCount: r.promptTokens,
      candidatesTokenCount: [...r.text].length + (r.toolCall ? 10 : 0),
      thoughtsTokenCount: gen.thinkingConfig ? [...r.reasoning].length || 5 : 0,
      totalTokenCount: 0,
    };
    usageMetadata.totalTokenCount = usageMetadata.promptTokenCount + usageMetadata.candidatesTokenCount + usageMetadata.thoughtsTokenCount;
    const candidate = (parts: Record<string, unknown>[], finishReason?: string) => ({
      candidates: [{ content: { role: 'model', parts }, ...(finishReason ? { finishReason } : {}), index: 0 }],
      modelVersion: model,
    });
    if (r.blocked) {
      const blocked = { candidates: [{ finishReason: 'SAFETY', index: 0, safetyRatings: [{ category: 'HARM_CATEGORY_DANGEROUS_CONTENT', probability: 'HIGH', blocked: true }] }], usageMetadata, modelVersion: model };
      if (!stream) return sendJson(res, 200, blocked);
      res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' });
      res.write(`data: ${JSON.stringify(blocked)}\r\n\r\n`);
      return res.end();
    }
    const finalParts: Record<string, unknown>[] = r.toolCall
      ? [{ functionCall: { id: r.toolCall.id, name: r.toolCall.name, args: JSON.parse(r.toolCall.arguments) } }]
      : [{ text: r.text }];
    if (!stream) return sendJson(res, 200, { ...candidate(finalParts, 'STOP'), usageMetadata });

    // Gemini 的 SSE 用 \r\n 分隔
    res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache' });
    const send = async (payload: unknown) => {
      res.write(`data: ${JSON.stringify(payload)}\r\n\r\n`);
      if (opts.chunkDelayMs) await sleep(opts.chunkDelayMs);
    };
    if (r.toolCall) await send({ ...candidate(finalParts, 'STOP'), usageMetadata });
    else {
      const pieces = chunk(r.text, Math.max(2, Math.ceil([...r.text].length / 200)));
      for (let i = 0; i < pieces.length; i++) {
        const last = i === pieces.length - 1;
        await send({ ...candidate([{ text: pieces[i] }], last ? 'STOP' : undefined), ...(last ? { usageMetadata } : {}) });
      }
      if (!pieces.length) await send({ ...candidate([{ text: '' }], 'STOP'), usageMetadata });
    }
    res.end();
  };

  const server = http.createServer(async (req, res) => {
    try {
      const path = (req.url ?? '').replace(/\?.*$/, '');
      // 本地的 ComfyUI 不要密钥
      const comfyPath = /^\/(object_info|upload\/image|prompt|history|view|queue)(\/|$)/.test(path);
      const keyOk =
        req.headers.authorization === `Bearer ${opts.apiKey}` ||
        req.headers['x-api-key'] === opts.apiKey ||
        req.headers['x-goog-api-key'] === opts.apiKey;
      if (opts.apiKey && !comfyPath && !keyOk) {
        return sendJson(res, 401, { error: { message: 'Incorrect API key provided', type: 'invalid_request_error' } });
      }
      if (req.method === 'GET' && path.startsWith('/files/')) {
        const file = files.get(path.slice('/files/'.length));
        if (!file) return sendJson(res, 404, { error: { message: 'expired' } });
        res.writeHead(200, { 'Content-Type': 'image/png' });
        return res.end(file);
      }
      // ── 假的 ComfyUI：/object_info、/upload/image、/prompt、/history、/view、/queue
      if (req.method === 'GET' && path === '/object_info/CheckpointLoaderSimple') {
        return sendJson(res, 200, { CheckpointLoaderSimple: { input: { required: { ckpt_name: [MOCK_COMFY_MODELS, {}] } } } });
      }
      if (req.method === 'POST' && path === '/upload/image') {
        const form = await readForm(req);
        const file = form.get('image');
        if (!(file instanceof File)) return sendJson(res, 400, { error: 'image is required' });
        comfyInputs.set(file.name, new Uint8Array(await file.arrayBuffer()));
        comfyUploads.push(file.name);
        return sendJson(res, 200, { name: file.name, subfolder: '', type: 'input' });
      }
      if (req.method === 'POST' && path === '/prompt') {
        let raw = '';
        for await (const part of req) raw += part;
        const body = JSON.parse(raw || '{}') as { prompt?: Record<string, ComfyNode>; client_id?: unknown };
        const nodes = body.prompt ?? {};
        const invalid = (message: string, details = '', nodeErrors: Record<string, unknown> = {}) =>
          sendJson(res, 400, { error: { type: 'invalid_prompt', message, details, extra_info: {} }, node_errors: nodeErrors });
        for (const [id, n] of Object.entries(nodes)) {
          if (!COMFY_NODES.has(n.class_type)) return invalid(`Cannot execute because node ${n.class_type} does not exist.`, `Node ID '#${id}'`);
        }
        const find = (t: string) => Object.entries(nodes).find(([, n]) => n.class_type === t);
        const ref = (v: unknown) => (Array.isArray(v) ? nodes[String(v[0])] : undefined);
        const ckpt = find('CheckpointLoaderSimple');
        if (ckpt && !MOCK_COMFY_MODELS.includes(String(ckpt[1].inputs.ckpt_name))) {
          return invalid('Prompt outputs failed validation', '', {
            [ckpt[0]]: {
              class_type: 'CheckpointLoaderSimple',
              errors: [{ type: 'value_not_in_list', message: 'Value not in list', details: `ckpt_name: '${ckpt[1].inputs.ckpt_name}' not in ${JSON.stringify(MOCK_COMFY_MODELS)}` }],
            },
          });
        }
        const load = find('LoadImage');
        const image = load ? String(load[1].inputs.image) : null;
        if (load && !comfyInputs.has(image ?? '')) {
          return invalid('Prompt outputs failed validation', '', {
            [load[0]]: { class_type: 'LoadImage', errors: [{ type: 'custom_validation_failed', message: 'Custom validation failed for node', details: `image - Invalid image file: ${image}` }] },
          });
        }
        const out = find('PreviewImage') ?? find('SaveImage');
        if (!out) return invalid('Prompt has no outputs');
        const sampler = find('KSampler')?.[1].inputs ?? {};
        const size = (find('EmptyLatentImage') ?? find('ImageScale'))?.[1].inputs ?? {};
        const promptId = `mock-prompt-${comfyRequests.length + 1}`;
        const r: ComfyMockRequest = {
          promptId,
          prompt: String(ref(sampler.positive)?.inputs.text ?? ''),
          negative: String(ref(sampler.negative)?.inputs.text ?? ''),
          width: Number(size.width) || 1024,
          height: Number(size.height) || 1024,
          seed: sampler.seed,
          model: ckpt?.[1].inputs.ckpt_name,
          denoise: sampler.denoise,
          image,
          clientId: body.client_id,
        };
        comfyRequests.push(r);
        comfyJobs.set(promptId, { req: r, polls: 0, reference: image ? (comfyInputs.get(image) ?? null) : null, output: out[0] });
        return sendJson(res, 200, { prompt_id: promptId, number: comfyRequests.length, node_errors: {} });
      }
      if (req.method === 'GET' && path.startsWith('/history/')) {
        const id = decodeURIComponent(path.slice('/history/'.length));
        const job = comfyJobs.get(id);
        if (!job) return sendJson(res, 200, {});
        job.polls++;
        if (job.polls < (opts.comfyPolls ?? 1)) return sendJson(res, 200, {});
        if (job.req.prompt.includes('任务失败')) {
          return sendJson(res, 200, {
            [id]: {
              outputs: {},
              status: {
                status_str: 'error',
                completed: false,
                messages: [
                  ['execution_start', { prompt_id: id }],
                  ['execution_error', { prompt_id: id, node_id: '5', node_type: 'KSampler', exception_message: 'mock: CUDA out of memory' }],
                ],
              },
            },
          });
        }
        const name = `ComfyUI_temp_${id}.png`;
        if (!files.has(name)) {
          const { width: w, height: h, prompt } = job.req;
          const scale = 96 / Math.max(w, h);
          const pw = Math.max(8, Math.round(w * scale));
          const ph = Math.max(8, Math.round(h * scale));
          files.set(
            name,
            job.reference ? mockEdit(job.reference, prompt) : prompt.includes('立绘') ? mockSprite(prompt, pw, ph, prompt.includes('纯绿') ? 'green' : 'white') : mockImage(prompt, pw, ph),
          );
        }
        return sendJson(res, 200, {
          [id]: {
            prompt: [],
            outputs: { [job.output]: { images: [{ filename: name, subfolder: '', type: 'temp' }] } },
            status: { status_str: 'success', completed: true, messages: [] },
          },
        });
      }
      if (req.method === 'GET' && path === '/view') {
        const q = new URL(req.url ?? '', 'http://mock.local').searchParams;
        const file = files.get(q.get('filename') ?? '');
        if (!file) return sendJson(res, 404, { error: 'not found' });
        res.writeHead(200, { 'Content-Type': 'image/png' });
        return res.end(file);
      }
      if (req.method === 'POST' && path === '/queue') {
        let raw = '';
        for await (const part of req) raw += part;
        const body = JSON.parse(raw || '{}') as { delete?: string[] };
        comfyDeleted.push(...(body.delete ?? []));
        return sendJson(res, 200, {});
      }
      if (req.method === 'POST' && path === '/api/remove') {
        // 模拟 rembg：接近白色或纯绿的像素变透明
        const form = await readForm(req);
        const file = form.get('file');
        if (!(file instanceof Blob)) return sendJson(res, 400, { detail: 'file is required' });
        const bytes = new Uint8Array(await file.arrayBuffer());
        cutoutRequests.push({ model: String(form.get('model') ?? ''), bytes: bytes.length });
        const img = decodePng(bytes);
        const d = img.data;
        for (let i = 0; i < d.length; i += 4) {
          const [r, g, b] = [d[i] as number, d[i + 1] as number, d[i + 2] as number];
          if ((r > 235 && g > 235 && b > 235) || (g > 200 && r < 60 && b < 60)) d[i + 3] = 0;
        }
        res.writeHead(200, { 'Content-Type': 'image/png' });
        return res.end(encodeRgbaPng(img));
      }
      // 语音：OpenAI 风格返回 WAV 文件，MiniMax 返回 hex；音色列表
      if (req.method === 'POST' && (path === '/v1/audio/speech' || path === '/v1/t2a_v2')) {
        let raw = '';
        for await (const part of req) raw += part;
        const body = JSON.parse(raw || '{}') as Record<string, unknown>;
        const openai = path === '/v1/audio/speech';
        speechRequests.push({ api: openai ? 'openai' : 'minimax', ...body });
        if (opts.speechDelayMs) await sleep(opts.speechDelayMs);
        const text = String((openai ? body.input : body.text) ?? '');
        const vs = (body.voice_setting ?? {}) as Record<string, unknown>;
        const voice = String((openai ? body.voice : vs.voice_id) ?? '');
        if (opts.speechFailIf && text.includes(opts.speechFailIf)) return sendJson(res, 500, { error: { message: 'speech service busy' } });
        if (openai) {
          if (!text || !voice) return sendJson(res, 400, { error: { message: 'input and voice are required' } });
          res.writeHead(200, { 'Content-Type': 'audio/wav' });
          return res.end(Buffer.from(mockSpeech(text, voice)));
        }
        if (!text || !voice) return sendJson(res, 200, { base_resp: { status_code: 2013, status_msg: 'invalid params, text and voice_id are required' } });
        if (opts.speechNoEmotion && vs.emotion !== undefined) {
          return sendJson(res, 200, { base_resp: { status_code: 2013, status_msg: 'invalid params, emotion is not supported by this model' } });
        }
        const audio = mockSpeech(text, voice);
        return sendJson(res, 200, {
          data: { audio: Buffer.from(audio).toString('hex'), status: 2 },
          extra_info: { audio_length: speechMs(text), audio_sample_rate: 8000, audio_size: audio.length, usage_characters: [...text].length },
          trace_id: `mock-speech-${speechRequests.length}`,
          base_resp: { status_code: 0, status_msg: 'success' },
        });
      }
      if (req.method === 'POST' && path === '/v1/get_voice') {
        return sendJson(res, 200, {
          system_voice: MOCK_VOICES.map((v) => ({ voice_id: v.id, voice_name: v.name, description: [v.description] })),
          base_resp: { status_code: 0, status_msg: 'success' },
        });
      }
      // 异步任务（通用的「提交 → 轮询 → 下载链接」，测自定义接口）：
      // 有 instrumental 字段的按音乐处理，否则按图像；提示词里有「任务失败」就失败
      if (req.method === 'POST' && path === '/v1/jobs') {
        let raw = '';
        for await (const part of req) raw += part;
        const body = JSON.parse(raw || '{}') as Record<string, unknown>;
        jobRequests.push(body);
        if (!body.prompt) return sendJson(res, 400, { error: { message: 'prompt is required' } });
        const id = `job-${jobRequests.length}`;
        jobs.set(id, { body, polls: 0 });
        return sendJson(res, 202, { id, status: 'queued' });
      }
      if (req.method === 'GET' && path.startsWith('/v1/jobs/')) {
        jobQueries++;
        const id = decodeURIComponent(path.slice('/v1/jobs/'.length));
        const job = jobs.get(id);
        if (!job) return sendJson(res, 404, { error: { message: `no such job: ${id}` } });
        job.polls++;
        if (job.polls < (opts.jobPolls ?? 2)) return sendJson(res, 200, { id, status: 'running' });
        const prompt = String(job.body.prompt);
        if (prompt.includes('任务失败')) return sendJson(res, 200, { id, status: 'failed', error: { message: 'content policy' } });
        const name = `${id}.bin`;
        if ('instrumental' in job.body) {
          files.set(name, Buffer.from(mockMusic(prompt)));
        } else {
          const w = Number(job.body.width) || 1024;
          const h = Number(job.body.height) || 1024;
          const scale = 96 / Math.max(w, h);
          files.set(name, mockImage(prompt, Math.max(8, Math.round(w * scale)), Math.max(8, Math.round(h * scale))));
        }
        const url = `http://${opts.host ?? '127.0.0.1'}:${(server.address() as AddressInfo).port}/files/${name}`;
        return sendJson(res, 200, { id, status: 'succeeded', output: { url } });
      }
      if (req.method === 'POST' && path === '/v1/music_generation') {
        let raw = '';
        for await (const part of req) raw += part;
        const body = JSON.parse(raw) as Record<string, unknown>;
        musicRequests.push(body);
        if (opts.musicDelayMs) await sleep(opts.musicDelayMs);
        if (opts.musicError) {
          return sendJson(res, opts.musicError.http ?? 200, { base_resp: { status_code: opts.musicError.code, status_msg: opts.musicError.message } });
        }
        const prompt = String(body.prompt ?? '');
        if (!prompt) return sendJson(res, 200, { base_resp: { status_code: 2013, status_msg: 'invalid params, prompt is required' } });
        if (!body.is_instrumental && !body.lyrics) {
          return sendJson(res, 200, { base_resp: { status_code: 2013, status_msg: 'invalid params, lyrics is required' } });
        }
        const audio = mockMusic(prompt);
        return sendJson(res, 200, {
          data: { audio: Buffer.from(audio).toString('hex'), status: 2 },
          extra_info: { music_duration: 2000, music_sample_rate: 8000, music_channel: 1, music_size: audio.length },
          trace_id: `mock-${musicRequests.length}`,
          base_resp: { status_code: 0, status_msg: 'success' },
        });
      }
      const isEdit = path === '/v1/images/edits';
      if (req.method === 'POST' && (path === '/v1/images/generations' || isEdit)) {
        let body: Record<string, unknown>;
        let reference: Uint8Array | null = null;
        if (isEdit) {
          const form = await readForm(req);
          body = { edit: true };
          for (const [k, v] of form.entries()) {
            if (k === 'image' && v instanceof Blob) {
              reference = new Uint8Array(await v.arrayBuffer());
              body.imageBytes = reference.length;
            } else {
              body[k] = typeof v === 'string' ? v : '[file]';
            }
          }
        } else {
          let raw = '';
          for await (const part of req) raw += part;
          body = JSON.parse(raw) as Record<string, unknown>;
        }
        imageRequests.push(body);
        imageCount++;
        if (opts.imageDelayMs) await sleep(opts.imageDelayMs);
        if (opts.imageFailFirst && imageCount <= opts.imageFailFirst) {
          return sendJson(res, 500, { error: { message: 'image service busy' } });
        }
        if (opts.imageNoResponseFormat && body.response_format !== undefined) {
          return sendJson(res, 400, { error: { message: "Unknown parameter: 'response_format'." } });
        }
        if (opts.imageNoBackground && body.background !== undefined) {
          return sendJson(res, 400, { error: { message: "Unknown parameter: 'background'." } });
        }
        const prompt = String(body.prompt ?? '');
        if (opts.imageRejectIf && prompt.includes(opts.imageRejectIf)) {
          return sendJson(res, 400, { error: { message: 'prompt rejected by safety system' } });
        }
        // 按请求的比例出一张小图，测试不用真的传几兆的图片
        const [w, h] = String(body.size ?? '1024x1024').split('x').map(Number) as [number, number];
        const scale = 96 / Math.max(w || 1024, h || 1024);
        const pw = Math.max(8, Math.round((w || 1024) * scale));
        const ph = Math.max(8, Math.round((h || 1024) * scale));
        let png: Buffer;
        if (isEdit) {
          if (!reference) return sendJson(res, 400, { error: { message: 'image is required' } });
          png = mockEdit(reference, prompt);
        } else if (prompt.includes('立绘') && opts.spriteJpeg) {
          png = Buffer.from(opts.spriteJpeg);
        } else if (prompt.includes('立绘')) {
          const backdrop =
            opts.imageNoisyIf && prompt.includes(opts.imageNoisyIf)
              ? 'noisy'
              : opts.imageTransparent && body.background === 'transparent'
                ? 'transparent'
                : prompt.includes('纯绿')
                  ? 'green'
                  : 'white';
          const bad = opts.spriteFraming;
          const framing = bad && prompt.includes(bad.if) && (bad.times === undefined || badFraming++ < bad.times) ? bad.framing : 'knee';
          png = mockSprite(prompt, pw, ph, backdrop, '', framing);
        } else {
          png = mockImage(prompt, pw, ph);
        }
        const item: Record<string, unknown> = { revised_prompt: `（改写）${prompt.slice(0, 40)}` };
        if (opts.imageUrl) {
          const id = `img${imageCount}.png`;
          files.set(id, png);
          item.url = `http://${opts.host ?? '127.0.0.1'}:${(server.address() as AddressInfo).port}/files/${id}`;
        } else {
          item.b64_json = png.toString('base64');
        }
        return sendJson(res, 200, { created: Math.floor(Date.now() / 1000), data: [item] });
      }
      if (req.method === 'GET' && path === '/v1/models') {
        // OpenAI 和 Anthropic 的模型列表都是 data 数组；has_more 等是 Anthropic 分页用的
        const data = opts.models.map((id) => ({ id, object: 'model', type: 'model', display_name: id, created_at: '2026-01-01T00:00:00Z' }));
        return sendJson(res, 200, { object: 'list', data, has_more: false, first_id: data[0]?.id ?? null, last_id: data.at(-1)?.id ?? null });
      }
      if (req.method === 'POST' && path === '/v1/messages') return await handleAnthropic(req, res);
      if (req.method === 'GET' && path === '/v1beta/models') {
        return sendJson(res, 200, {
          models: [
            ...opts.models.map((id) => ({ name: `models/${id}`, supportedGenerationMethods: ['generateContent', 'countTokens'] })),
            { name: 'models/mock-embedding', supportedGenerationMethods: ['embedContent'] },
          ],
        });
      }
      const gm = /^\/v1beta\/models\/([^/:]+):(generateContent|streamGenerateContent)$/.exec(path);
      if (req.method === 'POST' && gm) return await handleGemini(req, res, decodeURIComponent(gm[1]!), gm[2] === 'streamGenerateContent');
      if (req.method !== 'POST' || path !== '/v1/chat/completions') {
        return sendJson(res, 404, { error: { message: `Not found: ${req.method} ${path}` } });
      }

      const body = await readJson(req);
      requests.push(body);
      requestMeta.push({ format: 'openai', auth: req.headers.authorization ?? null, path });
      chatCount++;

      if (opts.failFirst && chatCount <= opts.failFirst) {
        return sendJson(res, 429, { error: { message: 'Rate limit reached' } }, { 'retry-after': '0' });
      }
      if (opts.requireMaxCompletionTokens && body.max_tokens !== undefined) {
        return sendJson(res, 400, {
          error: {
            message: "Unsupported parameter: 'max_tokens' is not supported with this model. Use 'max_completion_tokens' instead.",
          },
        });
      }
      if (body.stream && body.stream_options && !opts.streamUsage) {
        return sendJson(res, 400, { error: { message: 'Unrecognized request argument supplied: stream_options' } });
      }

      if (opts.noEffort && body.reasoning_effort !== undefined) {
        return sendJson(res, 400, { error: { message: 'Unrecognized request argument supplied: reasoning_effort' } });
      }

      const messages = (body.messages as WireMessage[]) ?? [];
      const rf = body.response_format as { type?: string } | undefined;
      const wantsTool = !!opts.tools && Array.isArray(body.tools) && body.tools.length > 0;
      const structured = rf?.type === 'json_schema' ? 'schema' : rf?.type === 'json_object' ? 'object' : null;
      const composed = compose(messages, body, wantsTool, structured);
      const { toolCall, reasoning } = composed;
      const text = composed.blocked ? '' : composed.text;
      const model = String(body.model ?? 'mock-chat');
      const usage = {
        prompt_tokens: composed.promptTokens,
        completion_tokens: [...text].length + [...reasoning].length + (toolCall ? 10 : 0),
        total_tokens: 0,
        prompt_tokens_details: { cached_tokens: 0 },
        // 推理内容算在输出里，另外标出来（和 OpenAI 一样）
        ...(reasoning ? { completion_tokens_details: { reasoning_tokens: [...reasoning].length } } : {}),
      };
      usage.total_tokens = usage.prompt_tokens + usage.completion_tokens;
      const finish = composed.blocked ? 'content_filter' : toolCall ? 'tool_calls' : 'stop';

      if (!body.stream) {
        const message: Record<string, unknown> = { role: 'assistant', content: toolCall ? null : text };
        if (reasoning) message.reasoning_content = reasoning;
        if (toolCall) {
          message.tool_calls = [
            { id: toolCall.id, type: 'function', function: { name: toolCall.name, arguments: toolCall.arguments } },
          ];
        }
        return sendJson(res, 200, {
          id: 'chatcmpl-mock',
          object: 'chat.completion',
          model,
          choices: [{ index: 0, message, finish_reason: finish }],
          usage,
        });
      }

      res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache' });
      const send = async (payload: unknown) => {
        res.write(`data: ${typeof payload === 'string' ? payload : JSON.stringify(payload)}\n\n`);
        if (opts.chunkDelayMs) await sleep(opts.chunkDelayMs);
      };
      const base = { id: 'chatcmpl-mock', object: 'chat.completion.chunk', model };
      await send({ ...base, choices: [{ index: 0, delta: { role: 'assistant', content: '' }, finish_reason: null }] });
      for (const piece of chunk(reasoning, 3)) {
        await send({ ...base, choices: [{ index: 0, delta: { reasoning_content: piece }, finish_reason: null }] });
      }
      if (toolCall) {
        await send({
          ...base,
          choices: [
            {
              index: 0,
              delta: { tool_calls: [{ index: 0, id: toolCall.id, type: 'function', function: { name: toolCall.name, arguments: '' } }] },
              finish_reason: null,
            },
          ],
        });
        for (const piece of chunk(toolCall.arguments, 5)) {
          await send({
            ...base,
            choices: [{ index: 0, delta: { tool_calls: [{ index: 0, function: { arguments: piece } }] }, finish_reason: null }],
          });
        }
      }
      // 长文本分成大约 200 片，避免测试太慢
      for (const piece of chunk(text, Math.max(2, Math.ceil([...text].length / 200)))) {
        await send({ ...base, choices: [{ index: 0, delta: { content: piece }, finish_reason: null }] });
      }
      await send({ ...base, choices: [{ index: 0, delta: {}, finish_reason: finish }] });
      const so = body.stream_options as { include_usage?: boolean } | undefined;
      if (so?.include_usage) await send({ ...base, choices: [], usage });
      await send('[DONE]');
      res.end();
    } catch (err) {
      if (!res.headersSent) sendJson(res, 500, { error: { message: String(err) } });
      else res.end();
    }
  });

  await new Promise<void>((resolve) => server.listen(opts.port ?? 0, opts.host ?? '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return {
    baseURL: `http://${opts.host ?? '127.0.0.1'}:${port}/v1`,
    rootURL: `http://${opts.host ?? '127.0.0.1'}:${port}`,
    requests,
    requestMeta,
    imageRequests,
    cutoutRequests,
    musicRequests,
    jobRequests,
    speechRequests,
    comfyURL: `http://${opts.host ?? '127.0.0.1'}:${port}`,
    comfyRequests,
    comfyUploads,
    comfyDeleted,
    get jobQueries() {
      return jobQueries;
    },
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}
