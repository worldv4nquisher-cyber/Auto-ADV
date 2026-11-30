/**
 * 外观（22.6）：界面的材质和光晕。只影响界面，不影响世界和生成。
 */
import { z } from 'zod';

export const MOTION_MODES = ['system', 'full', 'reduced'] as const;
export type MotionMode = (typeof MOTION_MODES)[number];

export const AppearanceSettings = z.object({
  /** 磨砂：玻璃后面的内容有多模糊（像素）。 */
  blur: z.number().min(0).max(40).default(20),
  /** 液态折射：玻璃边缘把后面的画面弯过来的程度。0 表示不折射，只用普通磨砂。 */
  refraction: z.number().min(0).max(180).default(90),
  /** 色散：折射时红绿蓝分开的程度。 */
  chroma: z.number().min(0).max(24).default(7),
  /** 光晕：背景的光、按钮和卡片发出的光（百分比）。 */
  glow: z.number().min(0).max(150).default(100),
  /** 颗粒：玻璃表面细微的颗粒质感（百分比）。 */
  grain: z.number().min(0).max(100).default(40),
  /** 背景跟随世界配色：鼠标停在哪个世界上，整个窗口就换成它的光。 */
  followWorld: z.boolean().default(true),
  /** 鼠标处的背景光：鼠标附近的背景微微亮起，只在背景里。 */
  pointerLight: z.boolean().default(true),
  /** 动效：跟随系统的"减少动态效果"、完整、减少。 */
  motion: z.enum(MOTION_MODES).default('system'),
});
export type AppearanceSettings = z.infer<typeof AppearanceSettings>;

/** 读设置文件时用：哪一项坏了就用那一项的默认值，不让整个外观读坏。 */
export function parseAppearance(raw: unknown): AppearanceSettings {
  const base = AppearanceSettings.parse({});
  if (!raw || typeof raw !== 'object') return base;
  const out: Record<string, unknown> = { ...base };
  const shape = AppearanceSettings.shape as Record<string, z.ZodType>;
  for (const [k, v] of Object.entries(raw)) {
    const field = shape[k];
    if (!field || v === undefined) continue;
    const r = field.safeParse(v);
    if (r.success) out[k] = r.data;
  }
  return AppearanceSettings.parse(out);
}
