import type { EndpointKind, GeminiSafety } from '@auto-adv/schema';
import { AnthropicClient, normalizeAnthropicBaseURL } from './anthropic.ts';
import { GeminiClient, normalizeGeminiBaseURL } from './gemini.ts';
import { normalizeBaseURL, OpenAICompatibleClient, type OpenAICompatibleConfig } from './openai-compatible.ts';
import type { ChatMessage, ChatRequest, ChatResult, RequestOptions, StreamEvent } from './types.ts';

/**
 * 文本模型客户端的统一接口（25.2）。引擎只认这个接口，不关心背后是哪种格式。
 * 三种实现：OpenAI 兼容、Anthropic（官方 SDK）、Gemini（REST）。
 */
export interface TextClient {
  readonly kind: EndpointKind;
  readonly baseURL: string;
  /** 非流式对话。 */
  chat(req: ChatRequest, opts?: RequestOptions): Promise<ChatResult>;
  /** 流式对话：逐个产出增量事件，生成器的返回值是完整结果。 */
  chatStream(req: ChatRequest, opts?: RequestOptions): AsyncGenerator<StreamEvent, ChatResult>;
  /** 拉取服务端的模型列表。 */
  listModels(signal?: AbortSignal): Promise<string[]>;
}

export interface TextClientConfig extends OpenAICompatibleConfig {
  /** Anthropic 格式：打提示词缓存断点（默认 true）。 */
  promptCache?: boolean;
  /** Gemini 格式：四类安全过滤。 */
  safety?: GeminiSafety;
}

/** 按接入点类型建客户端。 */
export function createTextClient(kind: EndpointKind, cfg: TextClientConfig): TextClient {
  switch (kind) {
    case 'anthropic':
      return new AnthropicClient(cfg);
    case 'gemini':
      return new GeminiClient(cfg);
    default:
      return new OpenAICompatibleClient(cfg);
  }
}

/** 按接入点类型规整地址（用户常把完整的接口地址贴进来）。 */
export function normalizeEndpointURL(kind: EndpointKind, url: string): string {
  if (kind === 'anthropic') return normalizeAnthropicBaseURL(url);
  if (kind === 'gemini') return normalizeGeminiBaseURL(url);
  return normalizeBaseURL(url);
}

/** 一条整理后的消息：角色只剩 user / assistant，相邻同角色已合并。Anthropic、Gemini 共用。 */
export interface TurnPart {
  kind: 'text' | 'tool_call' | 'tool_result';
  text: string;
  /** tool_call：调用 id、工具名、参数 JSON；tool_result：对应的调用 id 和工具名。 */
  id?: string;
  name?: string;
  arguments?: string;
}

export interface Turn {
  role: 'user' | 'assistant';
  parts: TurnPart[];
}

/**
 * 把 OpenAI 风格的消息整理成"系统提示 + 交替的 user / assistant 轮次"（25.2）。
 * - 开头连续的 system 并进系统提示；中途出现的 system 当成一段用户消息（保持顺序和缓存前缀稳定）
 * - tool 消息变成 user 一侧的工具结果
 * - 相邻同角色合并；第一条必须是 user；最后一条不能是 assistant（新模型不支持预填）
 * - 空文本换成占位，两家都不收空文本块
 */
export function toTurns(messages: ChatMessage[]): { system: string[]; turns: Turn[] } {
  const system: string[] = [];
  const turns: Turn[] = [];
  const toolNames = new Map<string, string>();
  let leading = true;
  const push = (role: Turn['role'], parts: TurnPart[]) => {
    const last = turns[turns.length - 1];
    if (last && last.role === role) last.parts.push(...parts);
    else turns.push({ role, parts });
  };
  for (const m of messages) {
    if (m.role === 'system') {
      if (leading) {
        if (m.content.trim()) system.push(m.content);
      } else push('user', [{ kind: 'text', text: `（系统提示）${m.content}` }]);
      continue;
    }
    leading = false;
    if (m.role === 'tool') {
      const id = m.toolCallId ?? '';
      push('user', [{ kind: 'tool_result', id, name: m.name ?? toolNames.get(id) ?? '', text: m.content }]);
      continue;
    }
    if (m.role === 'assistant') {
      const parts: TurnPart[] = [];
      if (m.content.trim() || !m.toolCalls?.length) parts.push({ kind: 'text', text: m.content });
      for (const tc of m.toolCalls ?? []) {
        toolNames.set(tc.id, tc.name);
        parts.push({ kind: 'tool_call', id: tc.id, name: tc.name, arguments: tc.arguments, text: '' });
      }
      push('assistant', parts);
      continue;
    }
    push('user', [{ kind: 'text', text: m.content }]);
  }
  for (const t of turns) {
    for (const p of t.parts) if (p.kind === 'text' && !p.text.trim()) p.text = '（空）';
  }
  if (turns[0]?.role === 'assistant') turns.unshift({ role: 'user', parts: [{ kind: 'text', text: '（开始）' }] });
  if (!turns.length || turns[turns.length - 1]!.role === 'assistant') {
    turns.push({ role: 'user', parts: [{ kind: 'text', text: '继续' }] });
  }
  return { system, turns };
}

/** 工具参数是 JSON 字符串；解析失败时给空对象（两家都要求对象）。 */
export function parseArgs(args: string | undefined): Record<string, unknown> {
  if (!args) return {};
  try {
    const v = JSON.parse(args) as unknown;
    return typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/** 没有原生 JSON 模式的接口，用这句话代替（generateJson 的提示词里本来就写了格式，这里再强调一次）。 */
export const JSON_ONLY_INSTRUCTION = '只输出一个 JSON 对象，不要输出任何其他文字，不要用代码块包裹。';
