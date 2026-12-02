import { z } from 'zod';

/**
 * 分块抽取（23.3）的结果：<数据目录>/sources/<原作 id>/ 下的
 * notes/<块 id>.json（每一块的抽取结果）、index.json（合并以后的原作索引）、
 * edits.json（人物的手动合并、拆开、改名）、review.json（AI 复核的建议）、summaries.json（卷的摘要）、read.json（上次读的情况）。
 */

/** 抽取提示词和输出结构的版本：改了就加一，旧版本读的块算"没读"，接着读时重读。 */
export const SOURCE_PROMPT_VERSION = 1;

/** 怎么读的：story 正文；reference 设定资料（不要事件和台词）；memory 只有作品名，凭模型的记忆。 */
export const SourceReadMode = z.enum(['story', 'reference', 'memory']);
export type SourceReadMode = z.infer<typeof SourceReadMode>;

/** 凭记忆读的三"块"的 id（只有作品名的原作没有正文，也就没有真的块）。 */
export const MEMORY_CHUNKS = ['m-people', 'm-world', 'm-events'] as const;
export const MEMORY_CHUNK_LABELS: Record<(typeof MEMORY_CHUNKS)[number], string> = {
  'm-people': '人物',
  'm-world': '地点和术语',
  'm-events': '主要事件',
};

const Currency = z.enum(['CNY', 'USD']);

/** 一块里的一个人物。名字、称呼都是这一块原文里用的。 */
export const NotePerson = z.object({
  name: z.string(),
  aliases: z.array(z.string()).default([]),
  facts: z.array(z.string()).default([]),
  relations: z.array(z.object({ to: z.string(), relation: z.string() })).default([]),
  changes: z.array(z.string()).default([]),
  /** changes 里每一条发生在这一块的第几章（从 0 数，对应 parts）；没有的（设定资料、凭记忆、旧的抽取结果）按这一块的开头算。 */
  changeParts: z.array(z.number().int()).default([]),
});
export type NotePerson = z.infer<typeof NotePerson>;

/** 地点或术语。 */
export const NoteThing = z.object({
  name: z.string(),
  /** 术语的类别（组织、功法、物品……）；地点不写。 */
  kind: z.string().default(''),
  description: z.string().default(''),
});
export type NoteThing = z.infer<typeof NoteThing>;

export const NoteEvent = z.object({
  text: z.string(),
  /** 参与的人（这一块 people 里的 name）。 */
  who: z.array(z.string()).default([]),
  where: z.string().default(''),
  /** 1 普通、2 重要、3 关键。 */
  weight: z.number().int().min(1).max(3).default(1),
  /** 岔路口：有人做了一个会改变后面走向的决定。 */
  fork: z.boolean().default(false),
  /** 发生在这一块的第几段（parts 的下标）；凭记忆的是 -1。 */
  part: z.number().int().min(-1).default(-1),
});
export type NoteEvent = z.infer<typeof NoteEvent>;

/** 核对过的台词：at 是在这一块正文（几段原文用换行接起来）里的位置。 */
export const NoteQuote = z.object({
  speaker: z.string(),
  text: z.string(),
  at: z.number().int().min(0),
});
export type NoteQuote = z.infer<typeof NoteQuote>;

/** 块里的一段：一章（或者一章被切开的一部分）。at 是这一段在块正文里的起点。 */
export const NotePart = z.object({
  at: z.number().int().min(0),
  /** 读的时候这一段属于哪一章（只作参考；合并时按位置重新算）。 */
  chapter: z.string().default(''),
  summary: z.string().default(''),
});
export type NotePart = z.infer<typeof NotePart>;

/** notes/<块 id>.json */
export const SourceNote = z.object({
  formatVersion: z.literal(1).default(1),
  chunk: z.string(),
  /** 块内容的哈希（凭记忆读的是书名、作者、说明的哈希）。 */
  hash: z.string(),
  /** 用的提示词版本（SOURCE_PROMPT_VERSION）。 */
  prompt: z.number().int(),
  mode: SourceReadMode,
  /** 接入点 id / 模型名：换了模型能认出来。 */
  model: z.string(),
  /** 接入点名 / 模型名（显示用）。 */
  modelLabel: z.string().default(''),
  createdAt: z.string(),
  parts: z.array(NotePart).default([]),
  people: z.array(NotePerson).default([]),
  places: z.array(NoteThing).default([]),
  terms: z.array(NoteThing).default([]),
  events: z.array(NoteEvent).default([]),
  quotes: z.array(NoteQuote).default([]),
  /** 引擎核对时丢掉的：原文里找不到的台词、不在这一块里的人、格式不对的条目。 */
  dropped: z
    .object({ quotes: z.number().int().default(0), names: z.number().int().default(0), items: z.number().int().default(0) })
    .prefault({}),
  /** 读这一块用了多少（算上格式不对重来的）。 */
  usage: z
    .object({
      input: z.number().default(0),
      output: z.number().default(0),
      cost: z.number().nullable().default(null),
      currency: Currency.default('CNY'),
    })
    .prefault({}),
});
export type SourceNote = z.infer<typeof SourceNote>;

// ───────────── 人物的手动修改和 AI 复核 ─────────────

/**
 * 对人物名单的一个修改。都用名字（任何一个称呼都行）指人，不用 id：
 * 接着读、重读以后人物重新合并，名字还在，修改就还能用上；名字没了的修改跳过。
 */
export const SourcePeopleOp = z.discriminatedUnion('type', [
  /** 这几个名字所在的人物是同一个人。 */
  z.object({ type: z.literal('merge'), names: z.array(z.string().min(1)).min(2).max(20) }),
  /** 这几个称呼从所在的人物里拆出来，成为另一个人。 */
  z.object({ type: z.literal('split'), names: z.array(z.string().min(1)).min(1).max(50) }),
  /** 这个名字所在的人物改叫 to。 */
  z.object({ type: z.literal('rename'), name: z.string().min(1), to: z.string().min(1).max(60) }),
  /** 这个名字所在的条目不是人物（模型把地名、物品当成了人），不进人物表。 */
  z.object({ type: z.literal('drop'), name: z.string().min(1) }),
]);
export type SourcePeopleOp = z.infer<typeof SourcePeopleOp>;

/** edits.json：你在人物页上做的修改，按顺序。 */
export const SourceEdits = z.object({ ops: z.array(SourcePeopleOp).default([]) });
export type SourceEdits = z.infer<typeof SourceEdits>;

/** review.json：AI 复核的建议（引擎核对过、照着做了的）。 */
export const SourceReview = z.object({
  /** 复核时的人物名单的哈希：名单变了（接着读、重读）就该再复核。 */
  basis: z.string(),
  model: z.string().default(''),
  createdAt: z.string(),
  items: z.array(z.object({ op: SourcePeopleOp, reason: z.string().default('') })).default([]),
});
export type SourceReview = z.infer<typeof SourceReview>;

/** summaries.json：卷的摘要（从这一卷各章的摘要写），按输入的哈希缓存。 */
export const SourceSummaries = z.object({
  volumes: z.record(z.string(), z.object({ hash: z.string(), text: z.string(), model: z.string().default('') })).default({}),
});
export type SourceSummaries = z.infer<typeof SourceSummaries>;

/** 一次读的结束方式：读完、你暂停的、到了预算、有块失败、出错停下。 */
export const SourceReadEnd = z.enum(['done', 'paused', 'budget', 'failed', 'error']);
export type SourceReadEnd = z.infer<typeof SourceReadEnd>;

/** read.json：上一次读的情况，和读失败的块（重开应用以后还能看到、能单独重读）。 */
export const SourceReadState = z.object({
  last: z
    .object({
      startedAt: z.string(),
      finishedAt: z.string(),
      end: SourceReadEnd,
      message: z.string().default(''),
      /** 这一次读了几块。 */
      chunks: z.number().int().default(0),
      input: z.number().default(0),
      output: z.number().default(0),
      costs: z.array(z.object({ currency: Currency, amount: z.number() })).default([]),
    })
    .nullable()
    .default(null),
  /** 块 id → 失败的原因。 */
  failed: z.record(z.string(), z.string()).default({}),
  /** 上次读到哪一章为止（null 是整本）。 */
  until: z.string().nullable().default(null),
});
export type SourceReadState = z.infer<typeof SourceReadState>;

// ───────────── 合并以后的原作索引 ─────────────

/** 索引里的一条事实、状态变化、地点或术语的一句说明：at 是在全文里的位置，chapter 是那时候的章节 id（凭记忆的是空的）。 */
export const IndexLine = z.object({ text: z.string(), at: z.number().int(), chapter: z.string() });
export type IndexLine = z.infer<typeof IndexLine>;

export const IndexPerson = z.object({
  id: z.string(),
  name: z.string(),
  /** 别的称呼（不含 name）。 */
  aliases: z.array(z.string()),
  /** 在几块里出现：人物的重要程度按它排。 */
  mentions: z.number().int(),
  first: IndexLine.omit({ text: true }),
  last: IndexLine.omit({ text: true }),
  facts: z.array(IndexLine),
  changes: z.array(IndexLine),
  relations: z.array(z.object({ to: z.string(), name: z.string(), relation: z.string(), at: z.number().int(), chapter: z.string() })),
  quotes: z.array(IndexLine),
  /** 改过名、并过、拆过（手动或 AI 复核）。 */
  edited: z.boolean().default(false),
});
export type IndexPerson = z.infer<typeof IndexPerson>;

export const IndexThing = z.object({
  id: z.string(),
  name: z.string(),
  kind: z.string(),
  descriptions: z.array(IndexLine),
  mentions: z.number().int(),
  first: IndexLine.omit({ text: true }),
});
export type IndexThing = z.infer<typeof IndexThing>;

export const IndexEvent = z.object({
  id: z.string(),
  text: z.string(),
  /** 参与的人（人物 id；没对上人物的不在这里）。 */
  who: z.array(z.string()),
  where: z.string(),
  weight: z.number().int().min(1).max(3),
  fork: z.boolean(),
  at: z.number().int(),
  chapter: z.string(),
});
export type IndexEvent = z.infer<typeof IndexEvent>;

/** index.json：从各块的抽取结果合并出来的（引擎做，不调模型）。抽取结果、人物的修改、章节变了就重建。 */
export const SourceIndex = z.object({
  formatVersion: z.literal(1).default(1),
  /** 建索引用的输入的哈希。 */
  basis: z.string(),
  builtAt: z.string(),
  people: z.array(IndexPerson).default([]),
  places: z.array(IndexThing).default([]),
  terms: z.array(IndexThing).default([]),
  events: z.array(IndexEvent).default([]),
  /** 章节 id → 这一章的摘要。 */
  chapters: z.record(z.string(), z.string()).default({}),
  /** 卷名 → 这一卷的摘要。 */
  volumes: z.record(z.string(), z.string()).default({}),
  /** 用了几块的抽取结果（凭记忆的也算）。 */
  notes: z.number().int().default(0),
  /** 没有名字的路人（只有泛称）不进人物表。 */
  nameless: z.number().int().default(0),
});
export type SourceIndex = z.infer<typeof SourceIndex>;
