/**
 * 原作标注（docs/ARCHITECTURE.md 23.4）：从原作来的内容带 `_meta.origin` 和 `_meta.canon`，
 * 改了原作字段就变成"改编"。和手改自动锁住是同一个地方（保存时，20.5）。
 */
import type { EntityMeta, WorldManifest } from '@auto-adv/schema';
import type { z } from 'zod';
import { isLockedPath } from './locks.ts';

type Meta = z.infer<typeof EntityMeta>;

/** 两个字段路径是不是指同一处（一个是另一个的上层也算）。 */
function overlaps(a: string, b: string): boolean {
  return a === b || a.startsWith(`${b}.`) || b.startsWith(`${a}.`);
}

/** 保存时：改过的字段从 `canon.fields` 里去掉；去掉了任何一个，就从"原作"变成"改编"。 */
export function editCanon<M extends Meta>(meta: M, changed: readonly string[]): M {
  const canon = meta.canon;
  if (!canon || !meta.origin || !changed.length) return meta;
  const fields = canon.fields.filter((f) => !changed.some((c) => overlaps(c, f)));
  if (fields.length === canon.fields.length) return meta;
  return { ...meta, origin: 'adapted', canon: { ...canon, fields } };
}

/**
 * 模型重写了一个原作来的实体（重抽一整步、AI 重写一个）：锁住的字段留着原作的，没锁的被重写了，不再算原作的。
 * 返回要并进新 `_meta` 的 origin 和 canon（不是原作来的返回空对象）。
 */
export function carryCanon(base: Pick<Meta, 'origin' | 'canon'> | undefined, locked: readonly string[]): Pick<Meta, 'origin' | 'canon'> {
  if (!base?.canon || !base.origin) return {};
  const fields = base.canon.fields.filter((f) => isLockedPath(locked, f));
  return { origin: fields.length === base.canon.fields.length ? base.origin : 'adapted', canon: { ...base.canon, fields } };
}

/** 不带 `_meta` 的一块（世界观、原作前情）改了：原作的变成改编。 */
export function editCanonPart(m: WorldManifest, part: 'worldview' | 'canon'): WorldManifest {
  const p = m.fanfic?.parts[part];
  if (!m.fanfic || p?.origin !== 'canon') return m;
  return { ...m, fanfic: { ...m.fanfic, parts: { ...m.fanfic.parts, [part]: { ...p, origin: 'adapted' } } } };
}

/** 原作来的实体在提示词里的标记：原作的、改编的，原创的没有。 */
export function originTag(meta: Pick<Meta, 'origin'> | undefined): string {
  return meta?.origin === 'canon' ? '原作' : meta?.origin === 'adapted' ? '原作改编' : '';
}
