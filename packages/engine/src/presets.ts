/**
 * 自己的预设（20.7）：存、删、导出成 JSON 文件、导入。内置的预设在 schema/presets.ts，不能改，只能复制一份。
 */
import { promises as fs } from 'node:fs';
import {
  GENESIS_PRESETS,
  listPresets,
  PresetFile,
  presetOptions,
  type PresetView,
  STYLE_PRESETS,
  toPresetFile,
  UserPreset,
} from '@auto-adv/schema';
import type { SavePresetParams } from './api.ts';
import type { SettingsStore } from './settings-store.ts';
import { shortId, writeFileAtomic } from './util.ts';

/** 导入的文件最大多少（预设只是一点 JSON，太大的肯定不对）。 */
const MAX_FILE = 2 * 1024 * 1024;

const isBuiltin = (id: string) => GENESIS_PRESETS.some((p) => p.id === id) || STYLE_PRESETS.some((p) => p.id === id);

const viewOf = (p: UserPreset): PresetView => {
  const v = listPresets([p]).find((x) => x.id === p.id);
  if (!v) throw new Error('预设不存在');
  return v;
};

export async function savePreset(settings: SettingsStore, p: SavePresetParams): Promise<PresetView> {
  if (p.id && isBuiltin(p.id)) throw new Error('内置的预设不能改，复制一份再改');
  const name = p.name.trim();
  if (!name) throw new Error('预设要有个名字');
  if (p.from && !isBuiltin(p.from)) throw new Error('只能从内置的预设复制');
  let saved: UserPreset | undefined;
  await settings.update((s) => {
    const old = p.id ? s.presets.find((x) => x.id === p.id) : undefined;
    if (p.id && !old) throw new Error('预设不存在，可能已经删掉了');
    const kind = old?.kind ?? p.kind;
    const from = p.from ?? old?.from;
    saved = UserPreset.parse({
      id: old?.id ?? shortId('preset'),
      kind,
      name,
      prompt: kind === 'genre' ? (p.prompt ?? old?.prompt ?? '').trim() : '',
      options: presetOptions(kind, p.options),
      ...(from ? { from } : {}),
      updatedAt: new Date().toISOString(),
    });
    const next = saved;
    return { ...s, presets: old ? s.presets.map((x) => (x.id === old.id ? next : x)) : [...s.presets, next] };
  });
  return viewOf(saved as UserPreset);
}

export async function deletePreset(settings: SettingsStore, id: string): Promise<void> {
  if (isBuiltin(id)) throw new Error('内置的预设不能删');
  await settings.update((s) => ({ ...s, presets: s.presets.filter((x) => x.id !== id) }));
}

export async function exportPresets(settings: SettingsStore, ids: string[], file: string): Promise<{ count: number }> {
  const s = await settings.get();
  const picked = s.presets.filter((p) => ids.includes(p.id));
  if (!picked.length) throw new Error('没有选要导出的预设（内置的预设不用导出）');
  await writeFileAtomic(file, `${JSON.stringify(toPresetFile(picked), null, 2)}\n`);
  return { count: picked.length };
}

export async function importPresets(settings: SettingsStore, file: string): Promise<{ imported: PresetView[] }> {
  const stat = await fs.stat(file).catch(() => null);
  if (!stat?.isFile()) throw new Error('找不到这个文件');
  if (stat.size > MAX_FILE) throw new Error('文件太大了，不像是预设文件');
  let raw: unknown;
  try {
    raw = JSON.parse(await fs.readFile(file, 'utf8'));
  } catch {
    throw new Error('这个文件不是 JSON');
  }
  const parsed = PresetFile.safeParse(raw);
  if (!parsed.success) throw new Error('这个文件不是 Auto-ADV 的预设文件，或者格式读不懂');
  const now = new Date().toISOString();
  const imported: UserPreset[] = [];
  await settings.update((s) => {
    const names = new Set(s.presets.map((p) => `${p.kind}:${p.name}`));
    for (const p of parsed.data.presets) {
      let name = p.name.trim().slice(0, 40);
      // 重名的加后缀（还重名就编号）
      for (let i = 1; names.has(`${p.kind}:${name}`); i++) name = `${p.name.trim().slice(0, 30)}（导入${i > 1 ? ` ${i}` : ''}）`;
      names.add(`${p.kind}:${name}`);
      imported.push(
        UserPreset.parse({
          id: shortId('preset'),
          kind: p.kind,
          name,
          prompt: p.kind === 'genre' ? p.prompt : '',
          options: presetOptions(p.kind, p.options),
          ...(p.from && isBuiltin(p.from) ? { from: p.from } : {}),
          updatedAt: now,
        }),
      );
    }
    return { ...s, presets: [...s.presets, ...imported] };
  });
  return { imported: imported.map(viewOf) };
}
