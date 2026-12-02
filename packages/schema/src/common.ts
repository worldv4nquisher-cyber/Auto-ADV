import { z } from 'zod';

/** 实体 id：小写字母开头，只含小写字母、数字、下划线，例如 char_lin、lore_aether_tide。 */
export const Id = z
  .string()
  .regex(/^[a-z][a-z0-9_]*$/, 'id 只能包含小写字母、数字和下划线，且以字母开头');

/**
 * 每个可生成实体都带的元信息。
 * locked：用户锁定的字段路径（如 "appearance.text"），重抽时不覆盖，并作为约束传给生成器。
 */
export const EntityMeta = z.object({
  locked: z.array(z.string()).default([]),
  generatedBy: z.string().optional(),
  updatedAt: z.string().optional(),
  /**
   * 从 SillyTavern 角色卡、世界书导入时（23.7）：原来的卡片或条目（我们没用上的字段都在里面），
   * 和导入时各组字段的哈希。导出时没改过的那组用原文，改过的按现在的内容重写。
   */
  st: z.record(z.string(), z.unknown()).optional(),
  /** 是不是原作来的（23.4）：canon 原作；adapted 从原作来、改过；不写就是原创（AI 或者你写的）。 */
  origin: z.enum(['canon', 'adapted']).optional(),
  /** 原作来的：哪部原作、出处（章节 id）、还和原作一致的字段路径。手改了的字段从 fields 里去掉。 */
  canon: z
    .object({
      source: z.string(),
      /** 原作索引里对应的人物、地点或术语的 id（重抽「原作」这一步时按它认出是同一个）。 */
      id: z.string().optional(),
      refs: z.array(z.string()).default([]),
      fields: z.array(z.string()).default([]),
    })
    .optional(),
});

/** 谁知道这条信息："public" 或角色 id 列表。信息不对称的基础。 */
export const KnownBy = z.union([z.literal('public'), z.array(Id)]);
