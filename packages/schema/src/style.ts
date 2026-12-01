import { z } from 'zod';

/**
 * 文风学习（23.6）：引擎算的"文风画像"、从原作学到的文风和说话方式。
 * 原作库里的存在 <数据目录>/sources/<原作 id>/style.json 和 speech.json；世界里的写进 style.json 的 prose 和角色的 speech。
 */

/** 学文风的提示词和输出结构的版本：改了就加一，原作库里学过的算"没学过"。 */
export const STYLE_PROMPT_VERSION = 1;

export const Pov = z.enum(['first', 'second', 'third']);
export type Pov = z.infer<typeof Pov>;

/** 文风画像：引擎数出来的（不调模型）。长度是字数，频率是每千字几次。 */
export const ProseProfile = z.object({
  /** 数了多少字（长文按均匀取的一部分数）。 */
  chars: z.number().int().default(0),
  /** 平均句长。 */
  sentence: z.number().default(0),
  /** 平均段长。 */
  paragraph: z.number().default(0),
  /** 对话（引号里的字）占多少，0～1。 */
  dialogue: z.number().default(0),
  /** 引号外的"我 / 你 / 他、她"每千字几次。 */
  persons: z.object({ first: z.number().default(0), second: z.number().default(0), third: z.number().default(0) }).prefault({}),
  /** 按上面猜的叙述人称。 */
  pov: Pov.default('third'),
  /** 对话用的引号：corner 「」；curly “”；straight ""；mixed 混着用；none 几乎没有对话。 */
  quotes: z.enum(['corner', 'curly', 'straight', 'mixed', 'none']).default('none'),
  /** 标点习惯：省略号、破折号、感叹号、问号，每千字几次。 */
  marks: z
    .object({ ellipsis: z.number().default(0), dash: z.number().default(0), exclaim: z.number().default(0), question: z.number().default(0) })
    .prefault({}),
  /** 常见的说话动词（多的在前）。 */
  verbs: z.array(z.string()).default([]),
});
export type ProseProfile = z.infer<typeof ProseProfile>;

const Currency = z.enum(['CNY', 'USD']);
const Usage = z.object({ input: z.number().default(0), output: z.number().default(0), cost: z.number().nullable().default(null), currency: Currency.default('CNY') });

/** 一段原文（带在原作全文里的位置，能跳过去）。 */
export const SourceSpan = z.object({ text: z.string(), at: z.number().int() });
export type SourceSpan = z.infer<typeof SourceSpan>;

/** style.json：从原作学到的文风。basis 是（正文的哈希、候选段数、提示词版本）：对不上就算没学过。 */
export const SourceStyle = z.object({
  basis: z.string(),
  model: z.string().default(''),
  createdAt: z.string().default(''),
  profile: ProseProfile,
  description: z.string().default(''),
  pov: Pov.default('third'),
  samples: z.array(SourceSpan).default([]),
  usage: Usage.prefault({}),
});
export type SourceStyle = z.infer<typeof SourceStyle>;

/** 一个人的说话方式。basis 是这个人的台词和设置的哈希：台词变了就算没学过。 */
export const SpeechEntry = z.object({
  basis: z.string(),
  model: z.string().default(''),
  createdAt: z.string().default(''),
  style: z.string().default(''),
  examples: z.array(SourceSpan).default([]),
});
export type SpeechEntry = z.infer<typeof SpeechEntry>;

/** speech.json：原作里各人的说话方式，按名字（索引里现在的名字）。 */
export const SourceSpeech = z.object({
  people: z.record(z.string(), SpeechEntry).default({}),
});
export type SourceSpeech = z.infer<typeof SourceSpeech>;
