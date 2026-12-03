import { z } from 'zod';
import { parseAppearance } from './appearance.ts';
import { AssetSettings, MediaRoute } from './assets.ts';
import { FanficSettings } from './fanfic.ts';
import { GenesisSettings } from './genesis-options.ts';
import { UserPreset } from './presets.ts';
import { ShareSettings } from './share.ts';
import { SourceSettings } from './source.ts';

/** 某个接入点上某个模型的价格，单位：每百万 token。 */
export const ModelPricing = z.object({
  input: z.number().min(0).default(0),
  output: z.number().min(0).default(0),
  /** 命中缓存的输入价格；不填按 input 计。 */
  cachedInput: z.number().min(0).optional(),
  /** 写入缓存的输入价格（Anthropic 的缓存断点，25.2）；不填按 input 的 1.25 倍计。 */
  cacheWrite: z.number().min(0).optional(),
});
export type ModelPricing = z.infer<typeof ModelPricing>;

/**
 * 能力探测结果。同样是 OpenAI 兼容接口，各家支持的东西差别很大，
 * 引擎按这里的结果选择调用方式和降级路径。
 */
export const Capabilities = z.object({
  model: z.string(),
  testedAt: z.string(),
  chat: z.boolean(),
  streaming: z.boolean(),
  /** 流式返回时能否通过 stream_options.include_usage 拿到用量。 */
  streamUsage: z.boolean(),
  jsonSchema: z.boolean(),
  jsonObject: z.boolean(),
  tools: z.boolean(),
  /** 该模型要求用 max_completion_tokens 而不是 max_tokens（如 OpenAI 推理模型）。 */
  useMaxCompletionTokens: z.boolean().default(false),
  /** 该模型不接受自定义 temperature。 */
  noTemperature: z.boolean().default(false),
  /** 接口不认提示词缓存的断点（Anthropic 格式，25.2）。 */
  noCache: z.boolean().default(false),
  /** 接口不认思考强度（Anthropic 的 effort、Gemini 的 thinkingConfig、OpenAI 的 reasoning_effort）。 */
  noEffort: z.boolean().default(false),
  notes: z.array(z.string()).default([]),
});
export type Capabilities = z.infer<typeof Capabilities>;

/** 接入点的类型（25.2）：OpenAI 兼容、Anthropic、Gemini，以及兼容后两种格式的服务。 */
export const ENDPOINT_KINDS = ['openai-compatible', 'anthropic', 'gemini'] as const;
export const EndpointKind = z.enum(ENDPOINT_KINDS);
export type EndpointKind = z.infer<typeof EndpointKind>;

export const ENDPOINT_KIND_LABELS: Record<EndpointKind, { name: string; hint: string; baseURL: string }> = {
  'openai-compatible': {
    name: 'OpenAI 兼容',
    hint: '通常以 /v1 结尾，例如 https://api.deepseek.com/v1',
    baseURL: 'https://…/v1',
  },
  anthropic: {
    name: 'Anthropic',
    hint: 'Anthropic 官方是 https://api.anthropic.com；兼容 Anthropic 格式的服务填它给的地址（不带 /v1/messages）',
    baseURL: 'https://api.anthropic.com',
  },
  gemini: {
    name: 'Gemini',
    hint: 'Google 官方是 https://generativelanguage.googleapis.com（不带 /v1beta）',
    baseURL: 'https://generativelanguage.googleapis.com',
  },
};

/** Gemini 的四类安全过滤（25.2）。default 是不发，用服务的默认。 */
export const GEMINI_SAFETY_CATEGORIES = ['harassment', 'hate', 'sexual', 'dangerous'] as const;
export type GeminiSafetyCategory = (typeof GEMINI_SAFETY_CATEGORIES)[number];
export const GeminiSafetyThreshold = z.enum(['default', 'off', 'none', 'high', 'medium', 'low']);
export type GeminiSafetyThreshold = z.infer<typeof GeminiSafetyThreshold>;
export const GEMINI_SAFETY_LABELS: Record<GeminiSafetyCategory, string> = {
  harassment: '骚扰',
  hate: '仇恨言论',
  sexual: '色情',
  dangerous: '危险内容',
};
export const GEMINI_THRESHOLD_LABELS: Record<GeminiSafetyThreshold, string> = {
  default: '服务默认',
  off: '关闭过滤',
  none: '不拦（只标出）',
  high: '只拦高风险',
  medium: '拦中等以上',
  low: '拦低风险以上',
};
export const GeminiSafety = z
  .object({
    harassment: GeminiSafetyThreshold.catch('none').default('none'),
    hate: GeminiSafetyThreshold.catch('none').default('none'),
    sexual: GeminiSafetyThreshold.catch('none').default('none'),
    dangerous: GeminiSafetyThreshold.catch('none').default('none'),
  })
  .prefault({});
export type GeminiSafety = z.infer<typeof GeminiSafety>;

/** 一个模型接入点：OpenAI 兼容（OpenAI、DeepSeek、通义千问、Ollama……）、Anthropic 或 Gemini（25.2）。 */
export const Endpoint = z.object({
  id: z.string(),
  name: z.string().min(1),
  kind: EndpointKind.catch('openai-compatible').default('openai-compatible'),
  baseURL: z.url(),
  /** 模型列表：手填或从 /models 拉取。 */
  models: z.array(z.string()).default([]),
  defaultModel: z.string().optional(),
  /** 额外请求头，例如 OpenRouter 的 HTTP-Referer。 */
  headers: z.record(z.string(), z.string()).default({}),
  currency: z.enum(['USD', 'CNY']).default('USD'),
  pricing: z.record(z.string(), ModelPricing).default({}),
  capabilities: z.record(z.string(), Capabilities).default({}),
  /** Anthropic 格式：在提示词的稳定部分打缓存断点（25.2）。 */
  promptCache: z.boolean().default(true),
  /** Gemini 格式：四类安全过滤（25.2）。故事里有冲突、打斗、悲剧，默认都调到"不拦"。 */
  safety: GeminiSafety,
  createdAt: z.string(),
});
export type Endpoint = z.infer<typeof Endpoint>;

/** 引擎里的模型职责。见 docs/ARCHITECTURE.md 7.2。 */
export const ROLE_IDS = ['default', 'director', 'actor', 'narrator', 'archivist', 'simulator', 'worldgen', 'critic', 'reader'] as const;
export const RoleId = z.enum(ROLE_IDS);
export type RoleId = z.infer<typeof RoleId>;

export const ROLE_LABELS: Record<RoleId, { name: string; hint: string }> = {
  default: { name: '默认', hint: '没有单独指定模型的职责都用它' },
  director: { name: '导演', hint: '决定剧情走向与节奏，建议用最强的模型' },
  actor: { name: '演员', hint: '扮演各个角色说话行动，调用最频繁，可用便宜模型' },
  narrator: { name: '旁白', hint: '叙述与舞台指令，需要文笔' },
  archivist: { name: '书记', hint: '写摘要、更新记忆，便宜模型即可' },
  simulator: { name: '世界推演', hint: '推演不在场的角色在做什么，调用不多，便宜的模型就够；没配用「书记」' },
  worldgen: { name: '创世', hint: '一键生成世界，建议用强模型' },
  critic: { name: '审校', hint: '检查设定矛盾，可关闭' },
  reader: { name: '读原作', hint: '读原作库里的长篇，抽人物、事件和台词；调用次数多，建议用便宜、上下文长的模型' },
};

/** 没单独配模型时先用哪个职责的（再没有才用「默认」）。 */
export const ROLE_INHERIT: Partial<Record<RoleId, RoleId>> = { simulator: 'archivist' };

/** 职责实际用的路由：自己的 → 继承的职责的 → 「默认」的。 */
export function routeOf<T>(roles: Partial<Record<RoleId, T>>, role: RoleId): T | undefined {
  const parent = ROLE_INHERIT[role];
  return roles[role] ?? (parent ? roles[parent] : undefined) ?? roles.default;
}

/** 思考强度（25.2）：auto 不发，用模型自己的默认。 */
export const Effort = z.enum(['auto', 'low', 'medium', 'high']);
export type Effort = z.infer<typeof Effort>;
export const EFFORT_LABELS: Record<Effort, string> = { auto: '模型默认', low: '低', medium: '中', high: '高' };

/** 职责没设思考强度时用的（Anthropic、Gemini 格式；OpenAI 兼容格式只在设了时才发）。 */
export const ROLE_DEFAULT_EFFORT: Record<string, Exclude<Effort, 'auto'>> = {
  director: 'medium',
  worldgen: 'medium',
};
export const DEFAULT_EFFORT: Exclude<Effort, 'auto'> = 'low';

/** 备用模型（25.2）：主模型拒答、被内容审查拦下、或者重试用完还失败时，这一次换它再试。 */
export const FallbackRoute = z.object({ endpointId: z.string(), model: z.string() });
export type FallbackRoute = z.infer<typeof FallbackRoute>;

export const RoleRoute = z.object({
  endpointId: z.string(),
  model: z.string(),
  temperature: z.number().min(0).max(2).optional(),
  maxTokens: z.number().int().positive().optional(),
  /** 思考强度（25.2）；不写用 ROLE_DEFAULT_EFFORT。 */
  effort: Effort.optional().catch(undefined),
  fallback: FallbackRoute.optional().catch(undefined),
});
export type RoleRoute = z.infer<typeof RoleRoute>;

/** 世界编辑器的设置（20.11）。 */
export const EditorSettings = z.object({
  /** 手改过的字段自动锁住，之后重抽不会冲掉（20.4）。 */
  autoLock: z.boolean().default(true),
  /** 每个文件留几个历史版本（20.5），0 不留。 */
  historyLimit: z.number().int().min(0).max(200).default(20),
  /** 上游改了以后（20.4）：prompt 提示、点了才重算；auto 自动重算过期的步骤；ignore 不提示（创世步骤里仍标过期）。 */
  downstream: z.enum(['prompt', 'auto', 'ignore']).default('prompt'),
  /** 角色、地点改名时替换正文里的旧名字（20.4）：ask 列出来问、always 总是全部替换、never 从不替换。 */
  rename: z.enum(['ask', 'always', 'never']).default('ask'),
  /** 剧情图编辑器（20.6）：拖动幕的时候对齐网格。 */
  plotSnap: z.boolean().default(true),
  /** 新加的幕默认最少、最多演几拍。 */
  sceneMinBeats: z.number().int().min(0).max(50).default(2),
  sceneMaxBeats: z.number().int().min(1).max(50).default(8),
  /** 从某一幕试玩之前先问要不要改数值；关掉就直接用初始值开始。 */
  trialAsk: z.boolean().default(true),
});
export type EditorSettings = z.infer<typeof EditorSettings>;

/** 世界里的编辑器设置：只写和全局不一样的项。 */
export const EditorSettingsPatch = EditorSettings.partial();
export type EditorSettingsPatch = z.infer<typeof EditorSettingsPatch>;

/** 合并全局的编辑器设置和世界里的（世界里写坏的项不算）。 */
export function mergeEditorSettings(base: EditorSettings, patch: unknown): EditorSettings {
  if (!patch || typeof patch !== 'object') return base;
  const out: Record<string, unknown> = { ...base };
  const shape = EditorSettings.shape;
  for (const [k, v] of Object.entries(patch as Record<string, unknown>)) {
    const field = shape[k as keyof typeof shape];
    if (!field || v === undefined) continue;
    const r = field.safeParse(v);
    if (r.success) out[k] = r.data;
  }
  return EditorSettings.parse(out);
}

/** 演出（23.8）：游玩时拼提示词的几项。全局一份，每个世界可以另设（world.json 的 story）。 */
export const StorySettings = z.object({
  /** 设定集按最近几条记录扫描关键词（对话、ADV、观察模式都是）。 */
  loreScanDepth: z.number().int().min(1).max(50).default(4),
  /** 递归触发：带上的条目正文里出现别的条目的关键词，把那条也带上（最多三层）。 */
  loreRecursion: z.boolean().default(false),
  /** 演出时提示词里带几段文风例段（23.6），0 就是只给文风说明。 */
  proseSamples: z.number().int().min(0).max(6).default(2),
  /** 每个角色带几句台词例句。 */
  speechExamples: z.number().int().min(0).max(20).default(5),
  /** 离屏世界模拟（25.3）：哪几种玩法推演不在场的主要角色。 */
  offscreenObserver: z.boolean().default(true),
  offscreenAdv: z.boolean().default(true),
  offscreenChat: z.boolean().default(false),
  /** 每隔几拍推演一次。 */
  offscreenEvery: z.number().int().min(1).max(50).default(6),
  /** 故事时间往前跳（第二天、三天后）时马上推演一次。 */
  offscreenOnTimeSkip: z.boolean().default(true),
  /** 每次最多推演几个角色。 */
  offscreenMax: z.number().int().min(1).max(12).default(4),
  /** 离屏可以有重大变化：角色死去、永久离开。关着时引擎驳回。 */
  offscreenMajor: z.boolean().default(false),
  /** 观察模式在两拍之间插「与此同时」。 */
  meanwhile: z.boolean().default(true),
  /** 「与此同时」最多每几拍一次。 */
  meanwhileEvery: z.number().int().min(1).max(100).default(8),
  /** 剧情 ADV 里能打开「世界动态」（会剧透）。 */
  advWorldPanel: z.boolean().default(false),
});
export type StorySettings = z.infer<typeof StorySettings>;
export const StorySettingsPatch = StorySettings.partial();
export type StorySettingsPatch = z.infer<typeof StorySettingsPatch>;

/** 合并全局的演出设置和世界里的（世界里写坏的项不算）。 */
export function mergeStorySettings(base: StorySettings, patch: unknown): StorySettings {
  if (!patch || typeof patch !== 'object') return base;
  const out: Record<string, unknown> = { ...base };
  const shape = StorySettings.shape;
  for (const [k, v] of Object.entries(patch as Record<string, unknown>)) {
    const field = shape[k as keyof typeof shape];
    if (!field || v === undefined) continue;
    const r = field.safeParse(v);
    if (r.success) out[k] = r.data;
  }
  return StorySettings.parse(out);
}

/** SillyTavern 角色卡（23.7、23.8）。 */
export const CompatSettings = z.object({
  /** 导入角色卡时用 AI 把描述整理成字段：ai 有文本模型时整理；raw 不整理（描述原文放进经历）。 */
  structure: z.enum(['ai', 'raw']).default('ai'),
  /** 卡片的图：reference 当参考图（画基础立绘时拿它改）；sprite 直接当基础立绘；none 不用。 */
  image: z.enum(['reference', 'sprite', 'none']).default('reference'),
  /** 导出格式：png（V2 + V3 两个块都写）或 json（V3）。 */
  exportFormat: z.enum(['png', 'json']).default('png'),
  /** 导出时卡片里带哪些设定：all 这个角色的和全局的；character 只带这个角色的；none 不带。 */
  exportLore: z.enum(['all', 'character', 'none']).default('all'),
  /** 导出卡片的作者名。 */
  creator: z.string().max(100).default(''),
  /** 导出时让 AI 写一句开场白（角色在开场里没有台词时）。 */
  exportGreeting: z.boolean().default(false),
});
export type CompatSettings = z.infer<typeof CompatSettings>;

/** settings.json：应用设置（不含任何密钥，密钥单独加密保存）。 */
export const AppSettings = z.object({
  formatVersion: z.number().int().default(0),
  endpoints: z.array(Endpoint).default([]),
  roles: z.partialRecord(RoleId, RoleRoute).default({}),
  /** 图像、抠图、音乐、语音职责。和文本职责分开：没配就不生成，不会退回「默认」。 */
  media: z
    .object({ image: MediaRoute.optional(), cutout: MediaRoute.optional(), music: MediaRoute.optional(), voice: MediaRoute.optional() })
    .prefault({}),
  /** 素材管线的全局设置（18.11）。 */
  assets: AssetSettings.prefault({}),
  /** 世界编辑器（M5）。 */
  editor: EditorSettings.prefault({}),
  /** 创世：默认的创建方式、向导停在哪几步、每一步的模型和附加要求（M5）。 */
  genesis: GenesisSettings.prefault({}),
  /** 分享世界（20.9）：导出 .advworld 默认带什么、导入的上限。 */
  share: ShareSettings.prefault({}),
  /** 演出（23.8）：设定集扫描几条、递归触发、文风例段和台词例句带几条。 */
  story: StorySettings.prefault({}),
  /** SillyTavern 角色卡（23.7）。 */
  compat: CompatSettings.prefault({}),
  /** 原作库（23.8）：字数和文件的上限、分块大小。 */
  sources: SourceSettings.prefault({}),
  /** 同人（23.8）：默认的切入方式、带几个原作角色、原作内容锁不锁、原作后面的剧情给不给看。 */
  fanfic: FanficSettings.prefault({}),
  /** 外观（22.6）：界面的材质和光晕。读不懂的项用默认值。 */
  appearance: z.unknown().optional().transform(parseAppearance),
  /** 你自己的题材和风格预设（20.7）。读不懂的一个丢掉，不让它把整个设置读坏。 */
  presets: z
    .array(z.unknown())
    .default([])
    .transform((list) => list.flatMap((x) => {
      const r = UserPreset.safeParse(x);
      return r.success ? [r.data] : [];
    })),
});
export type AppSettings = z.infer<typeof AppSettings>;
