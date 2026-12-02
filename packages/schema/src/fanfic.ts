import { z } from 'zod';
import { SourceKind } from './source.ts';

/**
 * 同人世界（docs/ARCHITECTURE.md 23.4、23.5）：世界是从哪部原作、从哪一刻、按什么方式分出来的，
 * 和不带 `_meta` 的几块内容（世界观、原作前情）是不是原作来的。
 */

/** 切入方式：如果……、沿原作走、平行世界。 */
export const FanficEntry = z.enum(['whatif', 'follow', 'parallel']);
export type FanficEntry = z.infer<typeof FanficEntry>;

export const FANFIC_ENTRY_LABELS: Record<FanficEntry, { name: string; hint: string }> = {
  whatif: { name: '如果……', hint: '在原作的一个时刻改一件事，之后的走向 AI 新写' },
  follow: { name: '沿原作走', hint: '主线按原作排成幕，岔路口能走到原作没写的支线' },
  parallel: { name: '平行世界', hint: '人物照原作，换一个世界（现代都市、全员高中生……）' },
};

/** 原作后面的剧情给不给 AI 看（"如果……"和平行世界）：hidden 不给；director 给导演看，演员永远看不到。 */
export const FanficLater = z.enum(['hidden', 'director']);
export type FanficLater = z.infer<typeof FanficLater>;

/**
 * 分歧点：原作时间线上的一件事，在它之前还是之后。
 * 事件 id 在原作重读以后可能变，所以把选的时候这件事的文字、章节和位置也存下来，找不到 id 时按它们找回。
 * 世界里不写分歧点：如果……和平行世界是读到的最后，沿原作走是开头。
 */
export const FanficPoint = z.object({
  event: z.string().default(''),
  side: z.enum(['before', 'after']).default('after'),
  text: z.string().default(''),
  chapter: z.string().default(''),
  /** 章节名（显示用，原作不在这台电脑上也能显示）。 */
  chapterTitle: z.string().default(''),
  /** 这件事在全文里的位置；凭记忆读的原作是 -1。 */
  at: z.number().int().default(-1),
});
export type FanficPoint = z.infer<typeof FanficPoint>;

/** 主角：原作角色、原创角色、没有固定主角。 */
export const FanficProtagonist = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('canon'), person: z.string(), name: z.string().default('') }),
  z.object({ kind: z.literal('original'), name: z.string().default(''), description: z.string().default('') }),
  z.object({ kind: z.literal('none') }),
]);
export type FanficProtagonist = z.infer<typeof FanficProtagonist>;

/** 带进世界的原作人物（原作索引里的 id 和当时的名字）。 */
export const FanficPerson = z.object({ id: z.string(), name: z.string() });
export type FanficPerson = z.infer<typeof FanficPerson>;

/** 内容是不是原作来的：canon 原作；adapted 从原作来、改过。没有记录就是原创。 */
export const CanonOrigin = z.enum(['canon', 'adapted']);
export type CanonOrigin = z.infer<typeof CanonOrigin>;

/** 不带 `_meta` 的一块内容（`worldview`、`canon`）的原作标记。 */
export const CanonPart = z.object({
  origin: CanonOrigin,
  /** 出处：章节 id。 */
  refs: z.array(z.string()).default([]),
});
export type CanonPart = z.infer<typeof CanonPart>;

/** 新建同人世界时选的（新建世界页的"从原作"）。 */
export const FanficInput = z.object({
  sourceId: z.string(),
  entry: FanficEntry,
  point: FanficPoint.optional(),
  /** "如果……"：改变了什么。 */
  change: z.string().max(2000).default(''),
  /** 平行世界的新设定。 */
  setting: z.string().max(2000).default(''),
  protagonist: FanficProtagonist.default({ kind: 'none' }),
  /** 带进世界的原作人物（原作索引的 id）；不给按出现次数取前几个（设置里的"默认带几个"）。 */
  people: z.array(z.string()).optional(),
  later: FanficLater.optional(),
});
export type FanficInput = z.infer<typeof FanficInput>;

/** world.json 的 `fanfic`：这个世界是怎么从原作来的。 */
export const FanficInfo = z.object({
  source: z.object({
    id: z.string(),
    title: z.string(),
    author: z.string().default(''),
    kind: SourceKind.default('novel'),
    /** 原作正文的哈希：原作库里那部换了内容能看出来。 */
    hash: z.string().default(''),
  }),
  entry: FanficEntry,
  point: FanficPoint.optional(),
  change: z.string().default(''),
  setting: z.string().default(''),
  protagonist: FanficProtagonist.default({ kind: 'none' }),
  people: z.array(FanficPerson).default([]),
  later: FanficLater.default('hidden'),
  /** 不带 `_meta` 的几块内容：`worldview`（世界观正文）、`canon`（原作前情）。 */
  parts: z.record(z.string(), CanonPart).default({}),
});
export type FanficInfo = z.infer<typeof FanficInfo>;

/** 同人的全局设置（23.8"同人"）。原作后面的剧情给不给看，世界一层记在 `fanfic.later` 里。 */
export const FanficSettings = z.object({
  /** 新建同人世界时默认的切入方式。 */
  entry: FanficEntry.default('whatif'),
  /** 默认带几个原作角色（按到分歧点为止出现的次数取前几个）。 */
  people: z.number().int().min(1).max(30).default(8),
  /** 原作内容写进世界时自动锁住。 */
  lock: z.boolean().default(true),
  /** 原作后面的剧情默认给不给看。 */
  later: FanficLater.default('hidden'),
  /** 没带进世界的原作人物，最多写几个进设定集（"人物"条目）。 */
  lorePeople: z.number().int().min(0).max(100).default(20),
});
export type FanficSettings = z.infer<typeof FanficSettings>;
