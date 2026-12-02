import Anthropic from '@anthropic-ai/sdk';
import { transformJSONSchema } from '@anthropic-ai/sdk/lib/transform-json-schema';
import { estimateMessagesTokens, estimateTokens } from './estimate.ts';
import {
  ProviderError,
  abortedError,
  applyFix,
  describeHttpError,
  isRetryableStatus,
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

/** 不读本机的 Anthropic 配置文件和环境变量里的凭据：密钥只来自用户在设置里填的那一个。 */
class IsolatedAnthropic extends Anthropic {
  protected override _shouldResolveDefaultCredentials(): boolean {
    return false;
  }
}

/** 调用方没给 maxTokens 时用的上限（Anthropic 必填；兼容服务常见上限是 8192）。 */
export const ANTHROPIC_DEFAULT_MAX_TOKENS = 8192;

/** 用户常会填到 /v1 或 /v1/messages，SDK 自己会拼 /v1/messages。 */
export function normalizeAnthropicBaseURL(input: string): string {
  return input
    .trim()
    .replace(/\/+$/, '')
    .replace(/\/messages$/, '')
    .replace(/\/v1$/, '')
    .replace(/\/+$/, '');
}

/** 官方服务：新版接口不收 temperature / top_p，不发。其他兼容服务照发，不认再自动去掉。 */
export function isOfficialAnthropic(baseURL: string): boolean {
  try {
    return new URL(baseURL).hostname === 'api.anthropic.com';
  } catch {
    return false;
  }
}

/** 找 schema 里 Anthropic 结构化输出表达不了的地方：没有类型的节点、键名任意的对象（record）。 */
function representable(node: unknown): boolean {
  if (typeof node !== 'object' || node === null) return true;
  const s = node as Record<string, unknown>;
  const combos = ['anyOf', 'oneOf', 'allOf'].some((k) => Array.isArray(s[k]));
  const literal = Array.isArray(s.enum) || s.const !== undefined;
  if (!combos && !literal && s.$ref === undefined && s.type === undefined) return false;
  if (s.type === 'object' && typeof s.additionalProperties === 'object' && s.additionalProperties !== null) return false;
  for (const [k, v] of Object.entries(s)) {
    if (k === 'properties' || k === '$defs') {
      for (const child of Object.values((v as Record<string, unknown>) ?? {})) if (!representable(child)) return false;
    } else if (k === 'items' || k === 'additionalProperties') {
      if (!representable(v)) return false;
    } else if (k === 'anyOf' || k === 'oneOf' || k === 'allOf') {
      for (const child of v as unknown[]) if (!representable(child)) return false;
    }
  }
  return true;
}

/** 转成 Anthropic 结构化输出认的 schema；表达不了就返回 null，退回只写在提示词里。 */
export function anthropicSchema(schema: Record<string, unknown>): Record<string, unknown> | null {
  if (!representable(schema)) return null;
  try {
    return transformJSONSchema(schema);
  } catch {
    return null;
  }
}

function toWireTurn(t: Turn): Record<string, unknown> {
  const content = t.parts.map((p) => {
    if (p.kind === 'tool_call') return { type: 'tool_use', id: p.id, name: p.name, input: parseArgs(p.arguments) };
    if (p.kind === 'tool_result') return { type: 'tool_result', tool_use_id: p.id, content: p.text };
    return { type: 'text', text: p.text };
  });
  return { role: t.role, content };
}

/** 构造实际发送的请求体（25.2）。导出是为了测试和日志。 */
export function buildAnthropicBody(
  req: ChatRequest,
  opts: RequestOptions,
  cfg: { official: boolean; promptCache: boolean },
): Record<string, unknown> {
  const { system, turns } = toTurns(req.messages);
  const rf = req.responseFormat;
  let format: Record<string, unknown> | null = null;
  if (rf?.type === 'json_schema' && !opts.noJsonSchema) {
    const schema = anthropicSchema(rf.schema);
    if (schema) format = { type: 'json_schema', schema };
  }
  if (rf && rf.type !== 'text' && !format) system.push(JSON_ONLY_INSTRUCTION);

  const cache = cfg.promptCache && !opts.noCache;
  const body: Record<string, unknown> = {
    model: req.model,
    max_tokens: req.maxTokens ?? ANTHROPIC_DEFAULT_MAX_TOKENS,
    messages: turns.map(toWireTurn),
  };
  if (system.length) {
    // 系统提示是最稳定的部分，单独打一个断点；后面的对话由顶层的自动缓存接着往后缓存
    const blocks: Record<string, unknown>[] = system.map((text) => ({ type: 'text', text }));
    if (cache) blocks[blocks.length - 1]!.cache_control = { type: 'ephemeral' };
    body.system = blocks;
  }
  if (cache) body.cache_control = { type: 'ephemeral' };
  const outputConfig: Record<string, unknown> = {};
  if (req.effort && !opts.noEffort) outputConfig.effort = req.effort;
  if (format) outputConfig.format = format;
  if (Object.keys(outputConfig).length) body.output_config = outputConfig;
  if (!cfg.official) {
    if (req.temperature !== undefined && !opts.noTemperature) body.temperature = req.temperature;
    if (req.topP !== undefined && !opts.noTemperature) body.top_p = req.topP;
  }
  if (req.stop?.length) body.stop_sequences = req.stop;
  if (req.tools?.length) {
    body.tools = req.tools.map((t) => ({
      name: t.name,
      description: t.description ?? '',
      input_schema: t.parameters,
    }));
    const tc = req.toolChoice;
    if (tc === 'none') body.tool_choice = { type: 'none' };
    else if (tc === 'required') body.tool_choice = { type: 'any' };
    else if (typeof tc === 'object') body.tool_choice = { type: 'tool', name: tc.name };
    else if (tc === 'auto') body.tool_choice = { type: 'auto' };
  }
  Object.assign(body, req.extra ?? {});
  return body;
}

/** 从 400 错误里判断该去掉哪个参数（缓存断点、思考强度、结构化输出、temperature）。 */
export function detectAnthropicFix(
  status: number | null,
  bodyText: string,
  opts: RequestOptions,
  body: Record<string, unknown>,
): ParamFix | null {
  if (status !== 400 && status !== 422) return null;
  const t = bodyText.toLowerCase();
  const oc = body.output_config as { effort?: unknown; format?: unknown } | undefined;
  if (!opts.noCache && t.includes('cache_control') && body.cache_control) return 'noCache';
  if (!opts.noTemperature && /temperature|top_p/.test(t) && ('temperature' in body || 'top_p' in body)) {
    return 'noTemperature';
  }
  if (!opts.noEffort && oc?.effort && (t.includes('effort') || (t.includes('output_config') && !/format|schema/.test(t)))) {
    return 'noEffort';
  }
  if (!opts.noJsonSchema && oc?.format && /output_config|format|schema/.test(t)) return 'noJsonSchema';
  return null;
}

const FINISH: Record<string, string> = {
  end_turn: 'stop',
  stop_sequence: 'stop',
  pause_turn: 'stop',
  max_tokens: 'length',
  model_context_window_exceeded: 'length',
  tool_use: 'tool_calls',
};

interface RawUsage {
  input_tokens?: number | null;
  output_tokens?: number | null;
  cache_creation_input_tokens?: number | null;
  cache_read_input_tokens?: number | null;
  output_tokens_details?: { thinking_tokens?: number } | null;
}

/** 流式累积的状态。 */
class Accumulator {
  text = '';
  reasoning = '';
  model: string | null = null;
  stopReason: string | null = null;
  usage: RawUsage = {};
  gotUsage = false;
  ttftMs: number | null = null;
  readonly tools = new Map<number, ToolCall>();

  readonly startedAt: number;

  constructor(startedAt: number) {
    this.startedAt = startedAt;
  }

  mergeUsage(u: RawUsage | null | undefined): void {
    if (!u) return;
    this.gotUsage = true;
    for (const [k, v] of Object.entries(u)) {
      if (v !== null && v !== undefined) (this.usage as Record<string, unknown>)[k] = v;
    }
  }

  /** 处理一个流式事件，返回要转给调用方的增量。 */
  apply(ev: Record<string, unknown>): StreamEvent[] {
    const out: StreamEvent[] = [];
    const mark = () => {
      this.ttftMs ??= Date.now() - this.startedAt;
    };
    switch (ev.type) {
      case 'message_start': {
        const msg = (ev.message ?? {}) as { model?: string; usage?: RawUsage };
        if (msg.model) this.model = msg.model;
        this.mergeUsage(msg.usage);
        break;
      }
      case 'content_block_start': {
        const index = Number(ev.index ?? 0);
        const block = (ev.content_block ?? {}) as { type?: string; id?: string; name?: string; text?: string };
        if (block.type === 'tool_use') {
          this.tools.set(index, { id: block.id ?? `call_${index}`, name: block.name ?? '', arguments: '' });
          mark();
          out.push({ type: 'tool_call', index, id: block.id, name: block.name });
        } else if (block.type === 'text' && block.text) {
          mark();
          this.text += block.text;
          out.push({ type: 'text', delta: block.text });
        }
        break;
      }
      case 'content_block_delta': {
        const index = Number(ev.index ?? 0);
        const d = (ev.delta ?? {}) as { type?: string; text?: string; thinking?: string; partial_json?: string };
        if (d.type === 'text_delta' && d.text) {
          mark();
          this.text += d.text;
          out.push({ type: 'text', delta: d.text });
        } else if (d.type === 'thinking_delta' && d.thinking) {
          mark();
          this.reasoning += d.thinking;
          out.push({ type: 'reasoning', delta: d.thinking });
        } else if (d.type === 'input_json_delta' && d.partial_json) {
          const tc = this.tools.get(index);
          if (tc) tc.arguments += d.partial_json;
          out.push({ type: 'tool_call', index, argumentsDelta: d.partial_json });
        }
        break;
      }
      case 'message_delta': {
        const d = (ev.delta ?? {}) as { stop_reason?: string | null };
        if (d.stop_reason) this.stopReason = d.stop_reason;
        this.mergeUsage(ev.usage as RawUsage | undefined);
        break;
      }
    }
    return out;
  }

  result(req: ChatRequest, fixes: ParamFix[]): ChatResult {
    const u = this.usage;
    let usage: Usage;
    if (this.gotUsage && typeof u.input_tokens === 'number') {
      const write = u.cache_creation_input_tokens ?? 0;
      const read = u.cache_read_input_tokens ?? 0;
      usage = {
        inputTokens: u.input_tokens + write + read,
        outputTokens: u.output_tokens ?? 0,
        cachedInputTokens: read,
        cacheWriteTokens: write,
        reasoningTokens: u.output_tokens_details?.thinking_tokens ?? 0,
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
    const toolCalls = [...this.tools.entries()].sort((a, b) => a[0] - b[0]).map(([, t]) => ({ ...t }));
    for (const t of toolCalls) if (!t.arguments) t.arguments = '{}';
    return {
      text: this.text,
      reasoning: this.reasoning,
      toolCalls,
      finishReason: this.stopReason ? (FINISH[this.stopReason] ?? this.stopReason) : null,
      usage,
      model: this.model,
      latencyMs: Date.now() - this.startedAt,
      ttftMs: this.ttftMs,
      fixes: [...fixes],
    };
  }
}

/**
 * Anthropic 格式的客户端（25.2）：Anthropic 官方，以及兼容 Anthropic 格式的服务（MiniMax、DeepSeek、Kimi……）。
 * 用官方 SDK 发请求；重试、参数自动修正、调用日志和另外两种格式保持一致，所以 SDK 自己的重试关掉。
 * 内部总是流式，chat() 也是把流读完再返回，长输出不会撞上超时。
 */
export class AnthropicClient implements TextClient {
  readonly kind = 'anthropic' as const;
  readonly baseURL: string;
  private readonly sdk: Anthropic;
  private readonly official: boolean;
  private readonly promptCache: boolean;
  private readonly timeoutMs: number;
  private readonly maxRetries: number;
  private readonly retryBaseDelayMs: number;
  private readonly onExchange: ((record: ExchangeRecord) => void) | undefined;

  constructor(cfg: TextClientConfig) {
    this.baseURL = normalizeAnthropicBaseURL(cfg.baseURL);
    this.official = isOfficialAnthropic(this.baseURL);
    this.promptCache = cfg.promptCache ?? true;
    this.timeoutMs = cfg.timeoutMs ?? 120_000;
    this.maxRetries = cfg.maxRetries ?? 2;
    this.retryBaseDelayMs = cfg.retryBaseDelayMs ?? 1000;
    this.onExchange = cfg.onExchange;
    const key = cfg.apiKey || null;
    const fetchImpl: FetchLike = cfg.fetch ?? ((url, init) => fetch(url, init));
    const headers: Record<string, string | null> = { ...cfg.headers };
    // 兼容服务多半认 x-api-key；官方两种都认，只发 SDK 默认的那种
    if (key && !this.official) headers['x-api-key'] = key;
    // 没填密钥（本地代理之类）：明确不带鉴权头，SDK 就不会去找别的凭据
    if (!key) headers.Authorization = null;
    this.sdk = new IsolatedAnthropic({
      apiKey: key,
      authToken: null,
      webhookKey: null,
      baseURL: this.baseURL,
      maxRetries: 0,
      timeout: this.timeoutMs,
      logLevel: 'off',
      openTelemetry: false,
      defaultHeaders: headers,
      fetch: (input, init) =>
        fetchImpl(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url, init ?? {}),
    });
  }

  private get url(): string {
    return `${this.baseURL}/v1/messages`;
  }

  private emit(record: ExchangeRecord): void {
    try {
      this.onExchange?.(record);
    } catch {
      // 日志回调出错不能影响调用本身
    }
  }

  /** SDK 的各种错误统一换成 ProviderError。 */
  private toProviderError(err: unknown, signal: AbortSignal | undefined): ProviderError {
    if (err instanceof ProviderError) return err;
    if (signal?.aborted || err instanceof Anthropic.APIUserAbortError) return abortedError();
    if (err instanceof Anthropic.APIConnectionTimeoutError) {
      return new ProviderError(`等待响应超过 ${Math.round(this.timeoutMs / 1000)} 秒`, { retryable: true, cause: err });
    }
    if (err instanceof Anthropic.APIConnectionError) {
      const code = (err.cause as { code?: string } | undefined)?.code;
      const hint = code === 'ECONNREFUSED' ? '，服务是否已经启动？' : '';
      return new ProviderError(`无法连接到 ${this.baseURL}${code ? `（${code}）` : ''}${hint}`, {
        retryable: true,
        cause: err,
      });
    }
    if (err instanceof Anthropic.APIError) {
      const body = err.error ? JSON.stringify(err.error) : (err.apiMessage ?? err.message);
      const status = typeof err.status === 'number' ? err.status : null;
      if (status === null) {
        // 流到一半服务发来的 error 事件（比如 overloaded_error）
        const overloaded = /overloaded|rate_limit|api_error/.test(body);
        return new ProviderError(`服务中途报错：${err.apiMessage ?? err.message}`, { body, retryable: overloaded, cause: err });
      }
      const after = Number(err.headers?.get('retry-after'));
      return new ProviderError(describeHttpError(status, body), {
        status,
        body,
        retryable: isRetryableStatus(status) || status === 529,
        retryAfterMs: Number.isFinite(after) && after > 0 ? Math.min(after * 1000, 20_000) : null,
        cause: err,
      });
    }
    return new ProviderError(`读取响应失败：${err instanceof Error ? err.message : String(err)}`, { cause: err });
  }

  private retryDelay(retry: number, err: ProviderError): number {
    if (err.retryAfterMs !== null) return err.retryAfterMs;
    return this.retryBaseDelayMs * 2 ** (retry - 1) * (0.8 + Math.random() * 0.4);
  }

  /** 发出请求并等到响应头，返回事件迭代器。ctrl 用来在空闲超时时中止。 */
  private async open(
    body: Record<string, unknown>,
    ctrl: AbortController,
  ): Promise<{ events: AsyncIterator<Record<string, unknown>>; status: number }> {
    const { data, response } = await this.sdk.messages
      .create({ ...body, stream: true } as unknown as Anthropic.MessageCreateParamsStreaming, {
        signal: ctrl.signal,
        timeout: this.timeoutMs,
        maxRetries: 0,
      })
      .withResponse();
    const events = (data as unknown as AsyncIterable<Record<string, unknown>>)[Symbol.asyncIterator]();
    return { events, status: response.status };
  }

  /** 读下一个事件；超过 timeoutMs 没有新数据就中止连接。 */
  private next(
    events: AsyncIterator<Record<string, unknown>>,
    ctrl: AbortController,
  ): Promise<IteratorResult<Record<string, unknown>>> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        ctrl.abort();
        reject(new ProviderError(`流式响应超过 ${Math.round(this.timeoutMs / 1000)} 秒没有新数据`, { retryable: true }));
      }, this.timeoutMs);
      events.next().then(
        (r) => {
          clearTimeout(timer);
          resolve(r);
        },
        (err: unknown) => {
          clearTimeout(timer);
          reject(err);
        },
      );
    });
  }

  private refusal(acc: Accumulator): ProviderError | null {
    if (acc.stopReason !== 'refusal') return null;
    return new ProviderError('模型拒绝了这次请求（refusal）', { reason: 'refusal' });
  }

  private linked(signal: AbortSignal | undefined): { ctrl: AbortController; unlink: () => void } {
    const ctrl = new AbortController();
    const onAbort = () => ctrl.abort();
    if (signal?.aborted) ctrl.abort();
    signal?.addEventListener('abort', onAbort, { once: true });
    return { ctrl, unlink: () => signal?.removeEventListener('abort', onAbort) };
  }

  async listModels(signal?: AbortSignal): Promise<string[]> {
    try {
      const ids: string[] = [];
      for await (const m of this.sdk.models.list({ limit: 1000 }, { signal, timeout: this.timeoutMs, maxRetries: 1 })) {
        ids.push(m.id);
        if (ids.length >= 2000) break;
      }
      return [...new Set(ids)].sort();
    } catch (err) {
      throw this.toProviderError(err, signal);
    }
  }

  /** 非流式对话（内部还是流式，读完整个流再返回；中途断了也可以整次重试）。 */
  async chat(req: ChatRequest, options: RequestOptions = {}): Promise<ChatResult> {
    let opts = { ...options };
    const fixes: ParamFix[] = [];
    let retries = 0;
    for (let attempt = 1; ; attempt++) {
      if (opts.signal?.aborted) throw abortedError();
      const body = buildAnthropicBody(req, opts, { official: this.official, promptCache: this.promptCache });
      const startedAt = Date.now();
      const acc = new Accumulator(startedAt);
      const { ctrl, unlink } = this.linked(opts.signal);
      let httpStatus: number | null = null;
      try {
        const { events, status } = await this.open(body, ctrl);
        httpStatus = status;
        for (;;) {
          const r = await this.next(events, ctrl);
          if (r.done) break;
          acc.apply(r.value);
        }
        // SDK 的流在中止时直接结束、不抛错，这里补上
        if (opts.signal?.aborted) throw abortedError();
        const refused = this.refusal(acc);
        if (refused) throw refused;
        const result = acc.result(req, fixes);
        this.emit({
          kind: 'chat', url: this.url, request: body, status: 'ok', httpStatus, result, partialText: '',
          error: null, startedAt, latencyMs: result.latencyMs, ttftMs: null, attempt,
        });
        return { ...result, ttftMs: null };
      } catch (err) {
        const pe = this.toProviderError(err, opts.signal);
        this.emit({
          kind: 'chat', url: this.url, request: body, status: pe.aborted ? 'aborted' : 'error',
          httpStatus: pe.status ?? httpStatus, result: acc.text ? acc.result(req, fixes) : null, partialText: acc.text,
          error: pe.message, startedAt, latencyMs: Date.now() - startedAt, ttftMs: null, attempt,
        });
        if (pe.aborted) throw pe;
        const fix = opts.autoFixParams !== false ? detectAnthropicFix(pe.status, pe.body, opts, body) : null;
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
      } finally {
        unlink();
      }
    }
  }

  /** 流式对话。收到响应头之前出错按规则重试或修正参数；开始输出之后不再重试。 */
  async *chatStream(req: ChatRequest, options: RequestOptions = {}): AsyncGenerator<StreamEvent, ChatResult> {
    let opts = { ...options };
    const fixes: ParamFix[] = [];
    let retries = 0;
    let opened: { events: AsyncIterator<Record<string, unknown>>; status: number } | undefined;
    let body: Record<string, unknown> = {};
    let startedAt = Date.now();
    let attempt = 0;
    let link = this.linked(opts.signal);
    while (!opened) {
      attempt++;
      body = buildAnthropicBody(req, opts, { official: this.official, promptCache: this.promptCache });
      startedAt = Date.now();
      try {
        opened = await this.open(body, link.ctrl);
      } catch (err) {
        link.unlink();
        const pe = this.toProviderError(err, opts.signal);
        this.emit({
          kind: 'chat_stream', url: this.url, request: body, status: pe.aborted ? 'aborted' : 'error',
          httpStatus: pe.status, result: null, partialText: '', error: pe.message, startedAt,
          latencyMs: Date.now() - startedAt, ttftMs: null, attempt,
        });
        if (pe.aborted) throw pe;
        const fix = opts.autoFixParams !== false ? detectAnthropicFix(pe.status, pe.body, opts, body) : null;
        if (fix && !fixes.includes(fix)) {
          fixes.push(fix);
          opts = applyFix(opts, fix);
          link = this.linked(opts.signal);
          continue;
        }
        if (pe.retryable && retries < this.maxRetries) {
          retries++;
          await sleep(this.retryDelay(retries, pe), opts.signal);
          link = this.linked(opts.signal);
          continue;
        }
        throw pe;
      }
    }

    const { events, status: httpStatus } = opened;
    const { ctrl, unlink } = link;
    const acc = new Accumulator(startedAt);
    let settled = false;
    const fail = (err: unknown): ProviderError => {
      const pe = this.toProviderError(err, opts.signal);
      settled = true;
      this.emit({
        kind: 'chat_stream', url: this.url, request: body, status: pe.aborted ? 'aborted' : 'error', httpStatus,
        result: acc.result(req, fixes), partialText: acc.text, error: pe.message, startedAt,
        latencyMs: Date.now() - startedAt, ttftMs: acc.ttftMs, attempt,
      });
      return pe;
    };

    let completed = false;
    try {
      for (;;) {
        const r = await this.next(events, ctrl);
        if (r.done) break;
        for (const ev of acc.apply(r.value)) yield ev;
      }
      if (opts.signal?.aborted) throw abortedError();
      completed = true;
    } catch (err) {
      throw fail(err);
    } finally {
      // 调用方提前停止迭代（break / return）时会直接走到这里，按中止记录，并断开连接
      if (!completed && !settled) {
        ctrl.abort();
        fail(abortedError());
      }
      unlink();
    }

    const refused = this.refusal(acc);
    if (refused) throw fail(refused);
    const result = acc.result(req, fixes);
    settled = true;
    this.emit({
      kind: 'chat_stream', url: this.url, request: body, status: 'ok', httpStatus, result, partialText: '',
      error: null, startedAt, latencyMs: result.latencyMs, ttftMs: acc.ttftMs, attempt,
    });
    return result;
  }
}
