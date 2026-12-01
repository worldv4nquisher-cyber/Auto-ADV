import { describe, expect, it } from 'vitest';
import { AppSettings, Character, FORMAT_VERSION, LoreEntry, migrate, parseAppearance } from '../src/index.ts';

describe('原生格式 v0', () => {
  it('角色只填必填项时补齐默认值', () => {
    const c = Character.parse({ id: 'char_lin', name: '林夕' });
    expect(c.formatVersion).toBe(FORMAT_VERSION);
    expect(c.role).toBe('npc');
    expect(c.expressions).toEqual(['neutral']);
    expect(c._meta.locked).toEqual([]);
  });

  it('拒绝不合规的 id', () => {
    expect(() => Character.parse({ id: 'Char-Lin', name: 'x' })).toThrow();
  });

  it('设定集条目默认关键词触发、公开', () => {
    const l = LoreEntry.parse({ id: 'lore_a', title: 'A', content: '...' });
    expect(l.activation).toBe('keyword');
    expect(l.knownBy).toBe('public');
  });

  it('应用设置可以从空对象解析', () => {
    const s = AppSettings.parse({});
    expect(s).toMatchObject({ formatVersion: 0, endpoints: [], roles: {}, media: {} });
    // 素材设置的默认值（18.11）
    expect(s.assets).toMatchObject({ imageCap: 60, capAction: 'ask', imageConcurrency: 2, retries: 3 });
    expect(s.assets.enabled).toEqual({ background: true, timeOfDay: true, sprite: true, expression: true, cg: true, bgm: true, voice: true });
    expect(s.assets.sizes).toEqual({ background: '1536x1024', sprite: '1024x1536', cg: '1536x1024' });
    expect(s.assets.cg).toEqual({ perScene: 1, perChapter: 2, reference: true });
    expect(s.assets.timeOfDay.mode).toBe('edit');
    expect(s.assets.timeOfDay.variants.map((v) => v.id)).toEqual(['dusk', 'night']);
    // 外观的默认值（22.6）
    expect(s.appearance).toEqual({ blur: 20, refraction: 90, chroma: 7, glow: 100, grain: 40, followWorld: true, pointerLight: true, motion: 'system' });
  });

  it('外观里坏掉的项用默认值，其余的留着', () => {
    const a = parseAppearance({ blur: 999, refraction: 0, motion: 'fast', grain: 10, extra: 1 });
    expect(a).toMatchObject({ blur: 20, refraction: 0, motion: 'system', grain: 10 });
    expect(a).not.toHaveProperty('extra');
    expect(AppSettings.parse({ appearance: 'oops' }).appearance.glow).toBe(100);
  });
});

describe('migrate', () => {
  it('当前版本原样返回，并保留未知字段', () => {
    expect(migrate({ formatVersion: FORMAT_VERSION, foo: 1 })).toEqual({ formatVersion: FORMAT_VERSION, foo: 1 });
  });

  it('v0 → v1：其他文件只改版本号，旧骨架变成剧情图', () => {
    expect(migrate({ formatVersion: 0, foo: 1 })).toEqual({ formatVersion: 1, foo: 1 });
    expect(migrate({ id: 'x' })).toEqual({ id: 'x', formatVersion: 1 });
    const g = migrate({
      formatVersion: 0,
      premise: '前提',
      acts: [{ id: 'act_01', title: '第一篇', chapters: [{ id: 'ch_01_01', goal: '目标', beats: [{ id: 'b_01', text: '节拍' }] }] }],
      endings: [{ id: 'end_01', title: '结局', condition: '' }],
    });
    expect(g.formatVersion).toBe(1);
    expect(g.start).toBe('sc_01');
    expect((g.scenes as { id: string }[]).map((s) => s.id)).toEqual(['sc_01', 'sc_02']);
    expect(g.acts).toBeUndefined();
  });

  it('来自更新版本的文件给出提示', () => {
    expect(() => migrate({ formatVersion: 999 })).toThrow(/升级应用/);
  });
});
