/**
 * 分享世界（20.9）：`.advworld` 就是世界文件夹打成的 zip，根目录多一个 export.json。
 */
import { z } from 'zod';

export const WORLD_PACKAGE_FORMAT = 'auto-adv-world';
export const WORLD_PACKAGE_VERSION = 1;
/** 文件扩展名（不带点）。 */
export const WORLD_PACKAGE_EXT = 'advworld';

/** 导出时可以选带不带的部分。世界本身（简报、风格、世界观、角色、地点、设定集、数值、剧情图、剧本、开场）总是带。 */
export const EXPORT_PARTS = ['images', 'bgm', 'voice', 'playthroughs', 'progress', 'history', 'quotes'] as const;
export type ExportPart = (typeof EXPORT_PARTS)[number];

export const EXPORT_PART_NAMES: Record<ExportPart, { name: string; hint: string }> = {
  images: { name: '图片', hint: '背景、立绘、CG，包括你上传的' },
  bgm: { name: '世界自己的 BGM', hint: '音乐模型生成的、你上传的（内置曲库和本地曲库不带）' },
  voice: { name: '语音缓存', hint: '念过的台词；不带的话，对方用到时按他的语音设置重新念' },
  playthroughs: { name: '周目和存档', hint: '每个周目的记录、存档' },
  progress: { name: '跨周目进度', hint: '解锁的结局、CG、场景' },
  history: { name: '历史版本', hint: '每块内容改之前、重新生成之前的版本' },
  quotes: { name: '原作摘录', hint: '同人世界里原作角色的台词例句、从原作学来的文风例段（都是原文的短摘录；原作全文永远不带）' },
};

/** 只对同人世界有意义的部分（普通世界的导出对话框里不显示）。 */
export const FANFIC_EXPORT_PARTS: readonly ExportPart[] = ['quotes'];

export const ExportParts = z.object({
  images: z.boolean().default(true),
  bgm: z.boolean().default(true),
  voice: z.boolean().default(false),
  playthroughs: z.boolean().default(false),
  progress: z.boolean().default(false),
  history: z.boolean().default(false),
  quotes: z.boolean().default(true),
});
export type ExportParts = z.infer<typeof ExportParts>;

/** 设置里的"分享世界"：导出默认带什么、导入的上限。 */
export const ShareSettings = z.object({
  export: ExportParts.prefault({}),
  /** 导入的包解压以后最大多少 MB。 */
  maxImportMB: z.number().int().min(1).max(4000).default(2048),
  /** 导入的包里最多多少个文件。 */
  maxImportFiles: z.number().int().min(100).max(65_535).default(20_000),
  /** 这台电脑上已经有这个世界时：每次问、另存为新世界、覆盖原来的。 */
  conflict: z.enum(['ask', 'new', 'overwrite']).default('ask'),
});
export type ShareSettings = z.infer<typeof ShareSettings>;

/** 包根目录的 export.json。 */
export const ExportManifest = z.object({
  format: z.literal(WORLD_PACKAGE_FORMAT),
  version: z.number().int().min(1),
  /** 世界格式的版本（world.json 的 formatVersion）。 */
  worldFormatVersion: z.number().int().min(1),
  appVersion: z.string().default(''),
  exportedAt: z.string().default(''),
  world: z.object({ id: z.string(), title: z.string().default('') }),
  parts: ExportParts,
  /** 每个文件（相对路径，用 / 分隔）的 SHA-256。 */
  files: z.record(z.string(), z.string()).default({}),
});
export type ExportManifest = z.infer<typeof ExportManifest>;
