import { z } from 'zod';

/**
 * 原作库（23.2）：<数据目录>/sources/<原作 id>/ 下的几个文件。
 * 原作和它的抽取结果放在应用里，不放进世界：同一部原作可以建好几个世界，只读一次。
 */

/** 导入的文件是什么格式。paste 是贴进来的一段文字。 */
export const SOURCE_FORMATS = ['txt', 'epub', 'md', 'html', 'paste'] as const;
export const SourceFormat = z.enum(SOURCE_FORMATS);
export type SourceFormat = z.infer<typeof SourceFormat>;

/** 文本文件的编码。txt、Markdown、HTML 能在导入前手动换。 */
export const TEXT_ENCODINGS = ['utf-8', 'gb18030', 'big5', 'utf-16le', 'utf-16be'] as const;
export const TextEncoding = z.enum(TEXT_ENCODINGS);
export type TextEncoding = z.infer<typeof TextEncoding>;

export const TEXT_ENCODING_LABELS: Record<TextEncoding, string> = {
  'utf-8': 'UTF-8',
  gb18030: 'GBK / GB18030（简体）',
  big5: 'Big5（繁体）',
  'utf-16le': 'UTF-16 LE',
  'utf-16be': 'UTF-16 BE',
};

/** 一个文件在原作里的作用：story 正文（有时间线、台词）；reference 设定资料（只抽人物、地点、术语）。 */
export const SourceRole = z.enum(['story', 'reference']);
export type SourceRole = z.infer<typeof SourceRole>;

/** 原作的类型：novel 长篇（至少有一份正文）；reference 只有设定资料；name 只有作品名，没有正文。 */
export const SourceKind = z.enum(['novel', 'reference', 'name']);
export type SourceKind = z.infer<typeof SourceKind>;

export const SOURCE_KIND_LABELS: Record<SourceKind, string> = { novel: '长篇', reference: '设定资料', name: '只有作品名' };

/** 导入进来的一个文件（或者贴进来的一段文字）。原文件不留，整理过的文字接在 text.txt 后面。 */
export const SourceFile = z.object({
  /** 文件名（贴进来的文字是你起的名字）。 */
  name: z.string().max(260),
  format: SourceFormat,
  role: SourceRole,
  /** 原文件的字节数。 */
  size: z.number().int().nonnegative(),
  /** 原文件内容的 SHA-256。 */
  hash: z.string(),
  /** 按什么编码读的（epub 和贴进来的文字没有）。 */
  encoding: TextEncoding.optional(),
  /** 整理以后在 text.txt 里的起止位置（字符位置，不是字节）。 */
  start: z.number().int().nonnegative(),
  end: z.number().int().nonnegative(),
});
export type SourceFile = z.infer<typeof SourceFile>;

/** source.json */
export const SourceManifest = z.object({
  formatVersion: z.literal(1).default(1),
  id: z.string(),
  title: z.string().min(1).max(200),
  author: z.string().max(200).default(''),
  /** 一句说明：哪一部、什么版本（只有作品名时帮 AI 认出是哪一部）。 */
  note: z.string().max(2000).default(''),
  kind: SourceKind,
  files: z.array(SourceFile).default([]),
  /** text.txt 的字数（字符数）。 */
  chars: z.number().int().nonnegative().default(0),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type SourceManifest = z.infer<typeof SourceManifest>;

/**
 * 一章。所有章节按顺序首尾相接铺满 text.txt（不重叠、不留空），id 就是起点（c<位置>），
 * 所以改名、跳过不会换 id；拆开时前一半留着原来的 id。
 */
export const SourceChapter = z.object({
  id: z.string(),
  title: z.string().max(200),
  /** 所在的卷（没有分卷是空的）。切块不跨卷。 */
  volume: z.string().max(200).default(''),
  start: z.number().int().nonnegative(),
  end: z.number().int().nonnegative(),
  role: SourceRole,
  /** 跳过的章节不抽取（作者的话、广告、重复的章节）。 */
  skip: z.boolean().default(false),
  /** 没认出章节，按字数自动分的"段"。 */
  auto: z.boolean().optional(),
});
export type SourceChapter = z.infer<typeof SourceChapter>;

/** chapters.json：现在的章节，加上导入时自动认出来的那一份（「重新认章节」回到它）。 */
export const SourceChapters = z.object({
  chapters: z.array(SourceChapter).default([]),
  detected: z.array(SourceChapter).default([]),
});
export type SourceChapters = z.infer<typeof SourceChapters>;

/** 切好的一块（23.3）。id 来自内容的哈希：内容没变，块的 id 和抽取结果的缓存就不变。 */
export const SourceChunk = z.object({
  id: z.string(),
  hash: z.string(),
  /** 包含哪几章（一章太长时会被切成几块，几块都指向它）。 */
  chapters: z.array(z.string()),
  /** 在 text.txt 里的几段（跳过的章节不在里面，所以可能不连续）。 */
  ranges: z.array(z.tuple([z.number().int().nonnegative(), z.number().int().nonnegative()])),
  chars: z.number().int().nonnegative(),
  role: SourceRole,
});
export type SourceChunk = z.infer<typeof SourceChunk>;

/** chunks.json：按哪种章节和块大小切的；两者有一个变了就重新切。 */
export const SourceChunks = z.object({
  chunkSize: z.number().int(),
  chaptersHash: z.string(),
  chunks: z.array(SourceChunk).default([]),
});
export type SourceChunks = z.infer<typeof SourceChunks>;

/**
 * 合并人物时不参与的泛称（23.3）：两个条目共用这些称呼不算同一个人。设置里能改这张表。
 * 只放称呼、亲属称谓、代词这类"谁都可以是"的词，不放具体的名字。
 */
export const DEFAULT_GENERIC_NAMES: readonly string[] = [
  '他', '她', '它', '我', '你', '您', '他们', '她们', '我们', '你们', '那人', '这人', '此人', '对方', '某人', '众人', '大家',
  '少年', '少女', '男人', '女人', '男子', '女子', '孩子', '小孩', '老人', '老者', '陌生人', '来人', '那家伙', '这家伙',
  '师父', '师傅', '师尊', '师兄', '师姐', '师弟', '师妹', '师叔', '师伯', '徒弟', '前辈', '晚辈', '老师', '先生', '学生', '同学', '学长', '学姐', '学弟', '学妹',
  '少爷', '小姐', '老爷', '夫人', '太太', '女士', '公子', '姑娘', '小子', '丫头', '老头', '老太太', '大人', '主人', '主上', '主子', '殿下', '陛下', '皇上', '皇帝', '娘娘',
  '老板', '老板娘', '掌柜', '伙计', '店家', '队长', '长官', '将军', '大夫', '医生', '掌门', '宗主', '教主', '帮主', '盟主', '城主', '族长', '村长', '首领', '头儿', '老大',
  '大哥', '大姐', '二哥', '二姐', '三哥', '三姐', '哥哥', '姐姐', '弟弟', '妹妹', '哥', '姐', '弟', '妹', '兄长',
  '爸爸', '妈妈', '爸', '妈', '父亲', '母亲', '爹', '娘', '爹爹', '娘亲', '爷爷', '奶奶', '外公', '外婆', '姥姥', '姥爷', '叔叔', '阿姨', '伯伯', '伯父', '伯母', '婶婶', '舅舅', '舅妈', '姑姑', '姨妈',
  '儿子', '女儿', '丈夫', '妻子', '老公', '老婆', '相公', '娘子', '夫君',
  'he', 'she', 'him', 'her', 'they', 'sir', 'madam', 'master', 'boss', 'captain', 'father', 'mother', 'dad', 'mom', 'brother', 'sister',
];

/** 原作的设置（23.8）。只有全局一层：原作库是整个应用共用的。 */
export const SourceSettings = z.object({
  /** 一部原作最多多少字。 */
  maxChars: z.number().int().min(10_000).max(50_000_000).default(10_000_000),
  /** 一个文件最大多少 MB。 */
  maxFileMB: z.number().int().min(1).max(2048).default(200),
  /** 分块大小（字）。 */
  chunkSize: z.number().int().min(2000).max(50_000).default(8000),
  /** 同时读几块（23.3）。 */
  concurrency: z.number().int().min(1).max(16).default(2),
  /** 一块读失败了自动重试几次，还是失败就标出来，能单独重读。 */
  retries: z.number().int().min(0).max(10).default(2),
  /** 读一次最多用多少 token（输入加输出），0 不限。到了就停，之后可以接着读。 */
  budgetTokens: z.number().int().min(0).max(10_000_000_000).default(0),
  /** 读一次最多花多少钱（按接入点里填的单价和币种），0 不限。模型没填单价时这一项不起作用。 */
  budgetMoney: z.number().min(0).max(1_000_000).default(0),
  /** 读完以后让 AI 复核人物名单：哪些其实是同一个人、哪些被错并了。 */
  review: z.boolean().default(true),
  /** 合并人物时不参与的泛称。 */
  genericNames: z.array(z.string().max(40)).max(2000).default([...DEFAULT_GENERIC_NAMES]),
  /** 学文风（23.6）时从全文里均匀挑多少段候选给模型挑例段。 */
  styleCandidates: z.number().int().min(6).max(80).default(30),
  /** 学说话方式时每个人挑几句台词例句。 */
  speechPicks: z.number().int().min(1).max(12).default(6),
});
export type SourceSettings = z.infer<typeof SourceSettings>;
