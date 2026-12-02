import { z } from 'zod';
import { EntityMeta, Id, KnownBy } from './common.ts';
import { FanficInfo } from './fanfic.ts';
import { ProseProfile } from './style.ts';
import { FORMAT_VERSION } from './version.ts';

/** 创世管线中某一步的状态。 */
export const GenesisStepState = z.object({
  /** review：向导里生成完、等你看过点「继续」（20.3）；依赖它的步骤先不开始。 */
  status: z.enum(['pending', 'running', 'review', 'done', 'failed']),
  error: z.string().optional(),
  updatedAt: z.string().optional(),
  /**
   * 这一步生成时读到的上游内容的哈希（20.4"过期"），按来源分开：`brief`、`worldview`、`characters`……
   * 现在算出来的对不上，就说明上游改过，这一步是按改之前写的。
   */
  inputs: z.record(z.string(), z.string()).optional(),
  /** 算哈希时角色和地点的名字（id → 名字和别称）：改名并且替换了正文里的旧名字，不算上游改过。 */
  names: z.record(z.string(), z.array(z.string())).optional(),
});
export type GenesisStepState = z.infer<typeof GenesisStepState>;

/** world.json：世界清单。 */
export const WorldManifest = z.object({
  formatVersion: z.number().int().default(FORMAT_VERSION),
  id: z.string().min(1),
  title: z.string().min(1),
  /** 一句话简介，世界列表里显示。 */
  logline: z.string().default(''),
  /** generating：创世进行中或被中断；failed：某一步失败，可以续跑；ready：可以游玩。 */
  status: z.enum(['generating', 'ready', 'failed']).default('ready'),
  createdAt: z.string(),
  updatedAt: z.string(),
  /** 创世时用的种子文本与选项，便于复现、续跑和重抽。 */
  genesis: z
    .object({
      seed: z.string().default(''),
      preset: z.string().optional(),
      /** 题材预设交给模型的那句话（新建时从内置的或你自己的预设里取出来存下，预设之后删了也不影响）。 */
      presetPrompt: z.string().optional(),
      /** 按步骤分组的"更多世界选项"（读的时候用 migrateGenesisOptions，旧世界是一层的）。 */
      options: z.record(z.string(), z.unknown()).default({}),
      steps: z.record(z.string(), GenesisStepState).default({}),
      /** 怎么建的（20.3）：一键、向导、手动。旧世界没有，当作一键。 */
      mode: z.enum(['oneClick', 'wizard', 'manual']).optional(),
      /** 向导在哪几步停（WIZARD_STOPS 的 id）；「剩下的一口气生成完」以后清空。 */
      stops: z.array(z.string()).optional(),
    })
    .default({ seed: '', options: {}, steps: {} }),
  /** 生成过程中用到的模型，仅作记录。 */
  models: z.array(z.string()).default([]),
  /**
   * 不带 `_meta` 的几块内容的锁（20.4）：`title`、`logline`（世界名、一句话简介）、`worldview`（世界观正文）、
   * `variables`（数值表）。重抽时锁住的不覆盖。
   */
  locked: z.array(z.string()).default([]),
  /** 这个世界自己的编辑器设置（只写和全局不一样的项，20.11 的世界一层）。 */
  editor: z.record(z.string(), z.unknown()).optional(),
  /** 这个世界自己的演出设置（设定集扫描几条、递归触发……，只写和全局不一样的项，23.8）。 */
  story: z.record(z.string(), z.unknown()).optional(),
  /** 同人世界（23.5）：从哪部原作、哪一刻、按什么方式分出来的。普通世界没有。 */
  fanfic: FanficInfo.optional(),
});
export type WorldManifest = z.infer<typeof WorldManifest>;

export const PlayMode = z.enum(['chat', 'adv', 'observer']);
export type PlayMode = z.infer<typeof PlayMode>;

/** brief.json：世界简报。 */
export const WorldBrief = z.object({
  formatVersion: z.number().int().default(FORMAT_VERSION),
  genre: z.string(),
  tone: z.string(),
  logline: z.string().default(''),
  era: z.string().default(''),
  themes: z.array(z.string()).default([]),
  rating: z.enum(['all', 'teen', 'mature']).default('teen'),
  length: z.enum(['short', 'medium', 'long', 'endless']).default('medium'),
  defaultMode: PlayMode.default('chat'),
  language: z.string().default('zh-CN'),
  _meta: EntityMeta.default({ locked: [] }),
});
export type WorldBrief = z.infer<typeof WorldBrief>;

export const CharacterRole = z.enum(['protagonist', 'heroine', 'hero', 'rival', 'antagonist', 'mentor', 'npc']);

/** characters/<id>/character.json */
export const Character = z.object({
  formatVersion: z.number().int().default(FORMAT_VERSION),
  id: Id,
  name: z.string().min(1),
  aliases: z.array(z.string()).default([]),
  role: CharacterRole.default('npc'),
  gender: z.string().default(''),
  age: z.string().default(''),
  summary: z.string().default(''),
  appearance: z
    .object({
      text: z.string().default(''),
      imagePrompt: z.string().default(''),
      referenceImage: z.string().optional(),
    })
    .default({ text: '', imagePrompt: '' }),
  personality: z
    .object({
      traits: z.array(z.string()).default([]),
      values: z.array(z.string()).default([]),
      fears: z.array(z.string()).default([]),
    })
    .default({ traits: [], values: [], fears: [] }),
  speech: z
    .object({
      style: z.string().default(''),
      examples: z.array(z.string()).default([]),
    })
    .default({ style: '', examples: [] }),
  background: z.string().default(''),
  goals: z
    .array(z.object({ text: z.string(), priority: z.number().int().default(1), public: z.boolean().default(true) }))
    .default([]),
  secrets: z.array(z.object({ id: Id, text: z.string(), knownBy: KnownBy })).default([]),
  relationships: z
    .array(z.object({ to: Id, type: z.string(), affinity: z.number().min(-100).max(100).default(0) }))
    .default([]),
  expressions: z.array(z.string()).default(['neutral']),
  voice: z.object({ provider: z.string(), voiceId: z.string() }).optional(),
  /** 附加说明（23.7）：原样附在演这个角色的提示词后面，比如角色卡自带的提示词。 */
  notes: z.string().default(''),
  _meta: EntityMeta.default({ locked: [] }),
});
export type Character = z.infer<typeof Character>;

/** setting/lore/*.json：设定集条目。触发字段与 SillyTavern 世界书对齐。 */
export const LoreEntry = z.object({
  formatVersion: z.number().int().default(FORMAT_VERSION),
  id: Id,
  title: z.string().min(1),
  content: z.string(),
  category: z.string().default('general'),
  keys: z.array(z.string()).default([]),
  /**
   * 次关键词（23.7，和 SillyTavern 世界书的 keysecondary 对应）：主关键词命中以后再按 logic 看次关键词。
   * 关键词写成 `/…/flags` 是正则。
   */
  secondaryKeys: z.array(z.string()).default([]),
  /** andAny 次关键词任一出现、andAll 全部出现、notAny 一个都没出现、notAll 没有全部出现。没有次关键词时不看。 */
  logic: z.enum(['andAny', 'andAll', 'notAny', 'notAll']).default('andAny'),
  caseSensitive: z.boolean().default(false),
  /** 整词匹配：关键词前后不能紧挨着字母、数字（对英文有用，中文不受影响）。 */
  wholeWord: z.boolean().default(false),
  /** 停用的条目不会被带上。 */
  enabled: z.boolean().default(true),
  activation: z.enum(['always', 'keyword', 'semantic']).default('keyword'),
  /** global / character:<id> / location:<id> */
  scope: z.string().default('global'),
  priority: z.number().int().default(50),
  knownBy: KnownBy.default('public'),
  _meta: EntityMeta.default({ locked: [] }),
});
export type LoreEntry = z.infer<typeof LoreEntry>;

/** locations/<id>.json */
export const Location = z.object({
  formatVersion: z.number().int().default(FORMAT_VERSION),
  id: Id,
  name: z.string().min(1),
  description: z.string().default(''),
  connections: z.array(Id).default([]),
  /** 背景图变体，如 { "day": "assets/bg/library_day.png" } */
  backgrounds: z.record(z.string(), z.string()).default({}),
  _meta: EntityMeta.default({ locked: [] }),
});
export type Location = z.infer<typeof Location>;

/** style/style.json：文风、画风、音乐风格指南。 */
export const StyleGuide = z.object({
  formatVersion: z.number().int().default(FORMAT_VERSION),
  prose: z
    .object({
      pov: z.enum(['first', 'second', 'third']).default('third'),
      description: z.string().default(''),
      samples: z.array(z.string()).default([]),
      /** 从文字学文风（23.6）时引擎数出来的文风画像；只给人看，演出时不用。 */
      profile: ProseProfile.optional(),
    })
    .default({ pov: 'third', description: '', samples: [] }),
  art: z
    .object({ prompt: z.string().default(''), negative: z.string().default('') })
    .default({ prompt: '', negative: '' }),
  music: z.object({ description: z.string().default('') }).default({ description: '' }),
  _meta: EntityMeta.default({ locked: [] }),
});
export type StyleGuide = z.infer<typeof StyleGuide>;

/** story/opening.json：第一个周目的开场。 */
export const StoryOpening = z.object({
  formatVersion: z.number().int().default(FORMAT_VERSION),
  locationId: Id.optional(),
  presentCharacterIds: z.array(Id).default([]),
  narration: z.string(),
  lines: z.array(z.object({ characterId: Id, text: z.string() })).default([]),
  _meta: EntityMeta.default({ locked: [] }),
});
export type StoryOpening = z.infer<typeof StoryOpening>;
