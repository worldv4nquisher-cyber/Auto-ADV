import type { WorldSummary } from '@auto-adv/engine/api';
import type { CSSProperties } from 'react';
import { assetUrl } from '../lib/assets.tsx';
import { cx } from './ui.tsx';

/**
 * 世界的画面（22.5）：有封面用封面；还没画图的世界，用名字算出一个色相，画一片和它相称的光，
 * 这样没接图像模型的时候主页也不是一排灰块。
 */

export function worldHue(title: string): number {
  let h = 0;
  for (const ch of title) h = (h * 31 + (ch.codePointAt(0) ?? 0)) % 360;
  return h;
}

export function coverUrl(w: Pick<WorldSummary, 'id' | 'cover'>): string | null {
  return w.cover ? assetUrl(w.id, w.cover) : null;
}

/** 没有封面时的画面：两团按色相取色的光叠在深底上。 */
export function generatedArt(title: string): string {
  const h = worldHue(title);
  return [
    `radial-gradient(80% 70% at 22% 18%, hsl(${h} 72% 58% / .85), transparent 70%)`,
    `radial-gradient(70% 80% at 85% 90%, hsl(${(h + 48) % 360} 70% 46% / .8), transparent 70%)`,
    `linear-gradient(160deg, hsl(${(h + 200) % 360} 40% 14%), hsl(${h} 35% 8%))`,
  ].join(', ');
}

/** 世界画面做背景的 style（封面图或者算出来的光）。 */
export function artStyle(w: Pick<WorldSummary, 'id' | 'cover' | 'title'>): CSSProperties {
  const url = coverUrl(w);
  return url ? { backgroundImage: `url("${url}")` } : { backgroundImage: generatedArt(w.title) };
}

/** 侧栏、列表里的小方块。 */
export function WorldThumb({ world, className }: { world: Pick<WorldSummary, 'id' | 'cover' | 'title'>; className?: string }) {
  const url = coverUrl(world);
  return (
    <span
      aria-hidden
      className={cx('grid shrink-0 place-items-center bg-cover bg-center font-serif font-semibold text-white/85', className)}
      style={{ ...artStyle(world), boxShadow: 'inset 0 0 0 0.5px rgb(255 255 255 / .22)' }}
    >
      {url ? null : ([...world.title][0] ?? '?')}
    </span>
  );
}

/** 角色头像：画好的立绘截上半身，没画用名字的第一个字。 */
export function CastAvatar({ worldId, member, className }: { worldId: string; member: WorldSummary['cast'][number]; className?: string }) {
  const h = worldHue(member.name);
  return (
    <span
      title={member.name}
      className={cx('grid shrink-0 place-items-center overflow-hidden rounded-full text-[12px] font-semibold text-white/90', className)}
      style={
        member.sprite
          ? { backgroundImage: `url("${assetUrl(worldId, member.sprite)}")`, backgroundSize: '220%', backgroundPosition: '50% 6%', backgroundColor: `hsl(${h} 30% 22%)` }
          : { background: `linear-gradient(135deg, hsl(${h} 62% 56%), hsl(${(h + 40) % 360} 60% 38%))` }
      }
    >
      {member.sprite ? null : ([...member.name][0] ?? '?')}
    </span>
  );
}
