import type { GeminiSafety, GeminiSafetyThreshold } from '@auto-adv/schema';
import { estimateMessagesTokens, estimateTokens } from './estimate.ts';
import {
  ProviderError,
  abortedError,
  applyFix,
  describeHttpError,
  isRetryableStatus,
  parseRetryAfter,
  readSSE,
  serverMessage,
  sleep,
} from './openai-compatible.ts';
import {
  JSON_ONLY_INSTRUCTION,
  type TextClient,
  type TextClientConfig,
  type Turn,
  parseArgs,
  toTurns,
} from './text-client.ts';
import type {
  ChatRequest,
  ChatResult,
  ExchangeRecord,
  FetchLike,
  ParamFix,
  RequestOptions,
  StreamEvent,
  ToolCall,
  Usage,
} from './types.ts';

/** 用户常会填到 /v1beta 甚至整个 generateContent 地址，统一成服务根地址。 */
export function normalizeGeminiBaseURL(input: string): string {
  return input
    .trim()
    .replace(/\/+$/, '')
    .replace(/\/models\/.*$/, '')
    .replace(/\/(v1beta|v1alpha|v1)$/, '')
    .replace(/\/+$/, '');
}

const CATEGORY: Record<keyof GeminiSafety, string> = {
  harassment: 'HARM_CATEGORY_HARASSMENT',
  hate: 'HARM_CATEGORY_HATE_SPEECH',
  sexual: 'HARM_CATEGORY_SEXUALLY_EXPLICIT',
  dangerous: 'HARM_CATEGORY_DANGEROUS_CONTENT',
};
const THRESHOLD: Record<Exclude<GeminiSafetyThreshold, 'default'>, string> = {
  off: 'OFF',
  none: 'BLOCK_NONE',
  high: 'BLOCK_ONLY_HIGH',
  medium: 'BLOCK_MEDIUM_AND_ABOVE',
  low: 'BLOCK_LOW_AND_ABOVE',
};

export function safetySettings(safety: GeminiSafety | undefined): Record<string, string>[] {
  if (!safety) return [];
  const out: Record<string, string>[] = [];
  for (const [k, cat] of Object.entries(CATEGORY) as [keyof GeminiSafety, string][]) {
    const v = safety[k];
    if (v && v !== 'default') out.push({ category: cat, threshold: THRESHOLD[v] });
  }
  return out;
}

/** 2.x 的模型用思考预算（token 数），3 以后用思考档位。 */
const THINKING_BUDGET: Record<'low' | 'medium' | 'high', number> = { low: 1024, medium: 4096, high: 16384 };

export function thinkingConfig(model: string, effort: 'low' | 'medium' | 'high'): Record<string, unknown> {
  if (/gemini-(1|2)\./.test(model)) return { thinkingBudget: THINKING_BUDGET[effort] };
  return { thinkingLevel: effort };
}

function modelPath(model: string): string {
  return model.replace(/^models\//, '');
}

function toWireTurn(t: Turn): Record<string, unknown> {
  const parts = t.parts.map((p) => {
    if (p.kind === 'tool_call') {
      return { functionCall: { ...(p.id ? { id: p.id } : {}), name: p.name, args: parseArgs(p.arguments) } };
    }
    if (p.kind === 'tool_result') {
      const parsed = parseArgs(p.text);
      const response = Object.keys(parsed).length ? parsed : { result: p.text };
      return { functionResponse: { ...(p.id ? { id: p.id } : {}), name: p.name ?? '', response } };
    }
    return { text: p.text };
  });
  return { role: t.role === 'assistant' ? 'model' : 'user', parts };
}

/** 构造实际发送的请求体（25.2）。导出是为了测试和日志。 */
export function buildGeminiBody(
  req: ChatRequest,
  opts: RequestOptions,
  safety: GeminiSafety | undefined,
): Record<string, unknown> {
  const { system, turns } = toTurns(req.messages);
  const gen: Record<string, unknown> = {};
  if (req.temperature !== undefined && !opts.noTemperature) gen.temperature = req.temperature;
  if (req.topP !== undefined && !opts.noTemperature) gen.topP = req.topP;
  if (req.maxTokens !== undefined) gen.maxOutputTokens = req.maxTokens;
  if (req.stop?.length) gen.stopSequences = req.stop;
  if (req.seed !== undefined) gen.seed = req.seed;
  const rf = req.responseFormat;
  if (rf && rf.type !== 'text') {
    gen.responseMimeType = 'application/json';
    if (rf.type === 'json_schema' && !opts.noJsonSchema) gen.responseJsonSchema = rf.schema;
    else system.push(JSON_ONLY_INSTRUCTION);
  }
  if (req.effort && !opts.noEffort) gen.thinkingConfig = thinkingConfig(req.model, req.effort);

  const body: Record<string, unknown> = { contents: turns.map(toWireTurn) };
  if (system.length) body.systemInstruction = { parts: [{ text: system.join('\n\n') }] };
  if (Object.keys(gen).length) body.generationConfig = gen;
  const ss = safetySettings(safety);
  if (ss.length) body.safetySettings = ss;
  if (req.tools?.length) {
    body.tools = [
      {
        functionDeclarations: req.tools.map((t) => ({
          name: t.name,
          description: t.description ?? '',
          parametersJsonSchema: t.parameters,
        })),
      },
    ];
    const tc = req.toolChoice;
    const mode = tc === 'none' ? 'NONE' : tc === 'required' || typeof tc === 'object' ? 'ANY' : 'AUTO';
    body.toolConfig = {
      functionCallingConfig: { mode, ...(typeof tc === 'object' ? { allowedFunctionNames: [tc.name] } : {}) },
    };
  }
  Object.assign(body, req.extra ?? {});
  return body;
}

/** 从 400 错误里判断该去掉哪个参数。 */
export function detectGeminiFix(
  status: number | null,
  bodyText: string,
  opts: RequestOptions,
  body: Record<string, unknown>,
): ParamFix | null {
  if (status !== 400 && status !== 422) return null;
  const t = bodyText.toLowerCase();
  const gen = (body.generationConfig ?? {}) as Record<string, unknown>;
  if (!opts.noEffort && gen.thinkingConfig && /thinking/.test(t)) return 'noEffort';
  if (!opts.noJsonSchema && gen.responseJsonSchema && /schema/.test(t)) return 'noJsonSchema';
  if (!opts.noTemperature && ('temperature' in gen || 'topP' in gen) && /temperature|top_?p/.test(t)) {
    return 'noTemperature';
  }
  return null;
}

const BLOCKED_FINISH = new Set(['SAFETY', 'PROHIBITED_CONTENT', 'BLOCKLIST', 'SPII', 'RECITATION', 'IMAGE_SAFETY']);
const FINISH: Record<string, string> = { STOP: 'stop', MAX_TOKENS: 'length' };

interface RawUsage {
  promptTokenCount?: number;
  candidatesTokenCount?: number;
  thoughtsTokenCount?: number;
  cachedContentTokenCount?: number;
}

/** 流式和非流式共用的累积器：非流式就是只有一块的流。 */
class Accumulator {
  text = '';
  reasoning = '';
  model: string | null = null;
  finish: string | null = null;
  blockReason: string | null = null;
  usage: RawUsage | null = null;
  ttftMs: number | null = null;
  readonly toolCalls: ToolCall[] = [];

  readonly startedAt: number;

  constructor(startedAt: number) {
    this.startedAt = startedAt;
  }

  apply(json: Record<string, unknown>): StreamEvent[] {
    const out: StreamEvent[] = [];
    const mark = () => {
      this.ttftMs ??= Date.now() - this.startedAt;
    };
    if (typeof json.modelVersion === 'string') this.model = json.modelVersion;
    if (json.usageMetadata) this.usage = json.usageMetadata as RawUsage;
    const fb = json.promptFeedback as { blockReason?: string } | undefined;
    if (fb?.blockReason) this.blockReason = fb.blockReason;
    const cand = (json.candidates as Record<string, unknown>[] | undefined)?.[0];
    if (!cand) return out;
    if (typeof cand.finishReason === 'string') this.finish = cand.finishReason;
    const parts = ((cand.content as { parts?: Record<string, unknown>[] } | undefined)?.parts ?? []) as {
      text?: string;
      thought?: boolean;
      functionCall?: { id?: string; name?: string; args?: unknown };
    }[];
    for (const p of parts) {
      if (p.functionCall) {
        const index = this.toolCalls.length;
        const call: ToolCall = {
          id: p.functionCall.id ?? `call_${index}`,
          name: p.functionCall.name ?? '',
          arguments: JSON.stringify(p.functionCall.args ?? {}),
        };
        this.toolCalls.push(call);
        mark();
        out.push({ type: 'tool_call', index, id: call.id, name: call.name, argumentsDelta: call.arguments });
      } else if (typeof p.text === 'string' && p.text) {
        mark();
        if (p.thought) {
          this.reasoning += p.text;
          out.push({ type: 'reasoning', delta: p.text });
        } else {
          this.text += p.text;
          out.push({ type: 'text', delta: p.text });
        }
      }
    }
    return out;
  }

  /** 被安全过滤拦下：提示词被拦（blockReason），或者输出因为安全原因停下且什么都没给。 */
  blocked(): ProviderError | null {
    if (this.blockReason) {
      return new ProviderError(`Gemini 的安全过滤拦下了这次请求（${this.blockReason}）`, { reason: 'blocked' });
    }
    if (this.finish && BLOCKED_FINISH.has(this.finish) && !this.text.trim() && !this.toolCalls.length) {
      return new ProviderError(`Gemini 的安全过滤拦下了这次输出（${this.finish}）`, { reason: 'blocked' });
    }
    return null;
  }

  result(req: ChatRequest, fixes: ParamFix[]): ChatResult {
    const u = this.usage;
    let usage: Usage;
    if (u && typeof u.promptTokenCount === 'number') {
      const thoughts = u.thoughtsTokenCount ?? 0;
      usage = {
        inputTokens: u.promptTokenCount,
        outputTokens: (u.candidatesTokenCount ?? 0) + thoughts,
        cachedInputTokens: u.cachedContentTokenCount ?? 0,
        reasoningTokens: thoughts,
        estimated: false,
      };
    } else {
      usage = {
        inputTokens: estimateMessagesTokens(req.messages),
        outputTokens: estimateTokens(this.text + this.reasoning),
        cachedInputTokens: 0,
        reasoningTokens: 0,
        estimated: true,
      };
    }
    const finishReason = this.toolCalls.length
      ? 'tool_calls'
      : this.finish
        ? (FINISH[this.finish] ?? this.finish.toLowerCase())
        : null;
    return {
      text: this.text,
      reasoning: this.reasoning,
      toolCalls: this.toolCalls.map((t) => ({ ...t })),
      finishReason,
      usage,
      model: this.model,
      latencyMs: Date.now() - this.startedAt,
      ttftMs: this.ttftMs,
      fixes: [...fixes],
    };
  }
}

/**
 * Gemini 格式的客户端（25.2）。直接基于 fetch 写 REST 调用：官方 SDK 依赖很多（鉴权库、protobuf、websocket……），
 * 而我们只用到 generateContent、streamGenerateContent 和模型列表三个接口。
 */
export class GeminiClient implements TextClient {
  readonly kind = 'gemini' as const;
  readonly baseURL: string;
  private readonly apiKey: string | undefined;
  private readonly headers: Record<string, string>;
  private readonly fetchImpl: FetchLike;
  private readonly safety: GeminiSafety | undefined;
  private readonly timeoutMs: number;
  private readonly maxRetries: number;
  private readonly retryBaseDelayMs: number;
  private readonly onExchange: ((record: ExchangeRecord) => void) | undefined;

  constructor(cfg: TextClientConfig) {
    this.baseURL = normalizeGeminiBaseURL(cfg.baseURL);
    this.apiKey = cfg.apiKey || undefined;
    this.headers = cfg.headers ?? {};
    this.fetchImpl = cfg.fetch ?? ((url, init) => fetch(url, init));
    this.safety = cfg.safety;
    this.timeoutMs = cfg.timeoutMs ?? 120_000;
    this.maxRetries = cfg.maxRetries ?? 2;
    this.retryBaseDelayMs = cfg.retryBaseDelayMs ?? 1000;
    this.onExchange = cfg.onExchange;
  }

  private urlFor(model: string, stream: boolean): string {
    const m = encodeURIComponent(modelPath(model));
    return stream
      ? `${this.baseURL}/v1beta/models/${m}:streamGenerateContent?alt=sse`
      : `${this.baseURL}/v1beta/models/${m}:generateContent`;
  }

  private buildHeaders(stream: boolean): Record<string, string> {
    const h: Record<string, string> = {
      'Content-Type': 'application/json',
      Accept: stream ? 'text/event-stream' : 'application/json',
      ...this.headers,
    };
    if (this.apiKey) h['x-goog-api-key'] = this.apiKey;
    return h;
  }

  private emit(record: ExchangeRecord): void {
    try {
      this.onExchange?.(record);
    } catch {
      // 日志回调出错不能影响调用本身
    }
  }

  /** 发出请求并等到响应头。超时只覆盖等响应头这一段。 */
  private async request(
    url: string,
    init: { method: string; body?: string; stream: boolean },
    signal?: AbortSignal,
  ): Promise<Response> {
    if (signal?.aborted) throw abortedError();
    const ctrl = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      ctrl.abort();
    }, this.timeoutMs);
    const onAbort = () => ctrl.abort();
    signal?.addEventListener('abort', onAbort, { once: true });
    let res: Response;
    try {
      res = await this.fetchImpl(url, {
        method: init.method,
        headers: this.buildHeaders(init.stream),
        body: init.body,
        signal: ctrl.signal,
      });
    } catch (err) {
      if (signal?.aborted) throw abortedError();
      if (timedOut) {
        throw new ProviderError(`等待响应超过 ${Math.round(this.timeoutMs / 1000)} 秒`, { retryable: true, cause: err });
      }
      const code = (err as { cause?: { code?: string } }).cause?.code;
      const hint = code === 'ECONNREFUSED' ? '，服务是否已经启动？' : '';
      throw new ProviderError(`无法连接到 ${this.baseURL}${code ? `（${code}）` : ''}${hint}`, {
        retryable: true,
        cause: err,
      });
    } finally {
      clearTimeout(timer);
    }
    if (!res.ok) {
      signal?.removeEventListener('abort', onAbort);
      const text = await res.text().catch(() => '');
      throw new ProviderError(describeHttpError(res.status, text), {
        status: res.status,
        body: text,
        retryable: isRetryableStatus(res.status),
        retryAfterMs: parseRetryAfter(res),
      });
    }
    return res;
  }

  private retryDelay(retry: number, err: ProviderError): number {
    if (err.retryAfterMs !== null) return err.retryAfterMs;
    return this.retryBaseDelayMs * 2 ** (retry - 1) * (0.8 + Math.random() * 0.4);
  }

  /** 拉取模型列表，只留能生成文本的。 */
  async listModels(signal?: AbortSignal): Promise<string[]> {
    const ids: string[] = [];
    let pageToken = '';
    for (let page = 0; page < 10; page++) {
      const q = `pageSize=1000${pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : ''}`;
      const res = await this.request(`${this.baseURL}/v1beta/models?${q}`, { method: 'GET', stream: false }, signal);
      const json = (await res.json()) as {
        models?: { name?: string; supportedGenerationMethods?: string[] }[];
        nextPageToken?: string;
      };
      for (const m of json.models ?? []) {
        const methods = m.supportedGenerationMethods;
        if (methods && !methods.includes('generateContent')) continue;
        if (m.name) ids.push(modelPath(m.name));
      }
      if (!json.nextPageToken) break;
      pageToken = json.nextPageToken;
    }
    return [...new Set(ids)].sort();
  }

  async chat(req: ChatRequest, options: RequestOptions = {}): Promise<ChatResult> {
    let opts = { ...options };
    const fixes: ParamFix[] = [];
    let retries = 0;
    const url = this.urlFor(req.model, false);
    for (let attempt = 1; ; attempt++) {
      const body = buildGeminiBody(req, opts, this.safety);
      const startedAt = Date.now();
      let httpStatus: number | null = null;
      try {
        const res = await this.request(url, { method: 'POST', body: JSON.stringify(body), stream: false }, opts.signal);
        httpStatus = res.status;
        const text = await res.text();
        let json: Record<string, unknown>;
        try {
          json = JSON.parse(text) as Record<string, unknown>;
        } catch {
          throw new ProviderError(`接口返回的不是 JSON：${text.slice(0, 200)}`, { status: res.status, body: text });
        }
        if (json.error) {
          throw new ProviderError(`接口返回错误：${serverMessage(text)}`, { body: text });
        }
        const acc = new Accumulator(startedAt);
        acc.apply(json);
        const blocked = acc.blocked();
        if (blocked) throw blocked;
        const result = { ...acc.result(req, fixes), ttftMs: null };
        this.emit({
          kind: 'chat', url, request: body, status: 'ok', httpStatus, result, partialText: '',
          error: null, startedAt, latencyMs: result.latencyMs, ttftMs: null, attempt,
        });
        return result;
      } catch (err) {
        const pe = err instanceof ProviderError ? err : new ProviderError(String(err), { cause: err });
        this.emit({
          kind: 'chat', url, request: body, status: pe.aborted ? 'aborted' : 'error',
          httpStatus: pe.status ?? httpStatus, result: null, partialText: '', error: pe.message,
          startedAt, latencyMs: Date.now() - startedAt, ttftMs: null, attempt,
        });
        if (pe.aborted) throw pe;
        const fix = opts.autoFixParams !== false ? detectGeminiFix(pe.status, pe.body, opts, body) : null;
        if (fix && !fixes.includes(fix)) {
          fixes.push(fix);
          opts = applyFix(opts, fix);
          continue;
        }
        if (pe.retryable && retries < this.maxRetries) {
          retries++;
          await sleep(this.retryDelay(retries, pe), opts.signal);
          continue;
        }
        throw pe;
      }
    }
  }

  async *chatStream(req: ChatRequest, options: RequestOptions = {}): AsyncGenerator<StreamEvent, ChatResult> {
    let opts = { ...options };
    const fixes: ParamFix[] = [];
    let retries = 0;
    const url = this.urlFor(req.model, true);

    let res: Response | undefined;
    let body: Record<string, unknown> = {};
    let startedAt = Date.now();
    let attempt = 0;
    while (!res) {
      attempt++;
      body = buildGeminiBody(req, opts, this.safety);
      startedAt = Date.now();
      try {
        res = await this.request(url, { method: 'POST', body: JSON.stringify(body), stream: true }, opts.signal);
      } catch (err) {
        const pe = err instanceof ProviderError ? err : new ProviderError(String(err), { cause: err });
        this.emit({
          kind: 'chat_stream', url, request: body, status: pe.aborted ? 'aborted' : 'error', httpStatus: pe.status,
          result: null, partialText: '', error: pe.message, startedAt, latencyMs: Date.now() - startedAt,
          ttftMs: null, attempt,
        });
        if (pe.aborted) throw pe;
        const fix = opts.autoFixParams !== false ? detectGeminiFix(pe.status, pe.body, opts, body) : null;
        if (fix && !fixes.includes(fix)) {
          fixes.push(fix);
          opts = applyFix(opts, fix);
          continue;
        }
        if (pe.retryable && retries < this.maxRetries) {
          retries++;
          await sleep(this.retryDelay(retries, pe), opts.signal);
          continue;
        }
        throw pe;
      }
    }

    const httpStatus = res.status;
    const acc = new Accumulator(startedAt);
    let settled = false;
    const fail = (err: unknown): ProviderError => {
      const aborted = opts.signal?.aborted ?? false;
      const pe =
        err instanceof ProviderError
          ? err
          : aborted
            ? abortedError()
            : new ProviderError(`读取流式响应失败：${String(err)}`, { cause: err });
      settled = true;
      this.emit({
        kind: 'chat_stream', url, request: body, status: pe.aborted ? 'aborted' : 'error', httpStatus,
        result: acc.result(req, fixes), partialText: acc.text, error: pe.message, startedAt,
        latencyMs: Date.now() - startedAt, ttftMs: acc.ttftMs, attempt,
      });
      return pe;
    };

    if (!res.body) throw fail(new ProviderError('接口没有返回响应体'));

    let completed = false;
    try {
      for await (const data of readSSE(res.body, this.timeoutMs, opts.signal)) {
        let json: Record<string, unknown>;
        try {
          json = JSON.parse(data) as Record<string, unknown>;
        } catch {
          continue;
        }
        if (json.error) throw new ProviderError(`接口返回错误：${serverMessage(data)}`, { body: data });
        for (const ev of acc.apply(json)) yield ev;
      }
      completed = true;
    } catch (err) {
      throw fail(err);
    } finally {
      if (!completed && !settled) fail(abortedError());
    }

    const blocked = acc.blocked();
    if (blocked) throw fail(blocked);
    const result = acc.result(req, fixes);
    settled = true;
    this.emit({
      kind: 'chat_stream', url, request: body, status: 'ok', httpStatus, result, partialText: '',
      error: null, startedAt, latencyMs: result.latencyMs, ttftMs: acc.ttftMs, attempt,
    });
    return result;
  }
}
