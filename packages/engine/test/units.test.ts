import type { LoreEntry } from '@auto-adv/schema';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { castSpec, openingSpec } from '../src/genesis/specs.ts';
import { extractJson } from '../src/llm/structured.ts';
import { selectLore } from '../src/play/context.ts';
import { checkWorld } from '../src/world/edit.ts';
import type { WorldData } from '../src/world/store.ts';
import { parseScript, ScriptStream, segmentsToText } from '../src/play/script.ts';

const cast = [
  { id: 'char_02', name: '林夕', aliases: ['小夕'] },
  { id: 'char_03', name: '白鸦' },
];
const protagonist = { id: 'char_01', name: '沈默' };

describe('回复解析', () => {
  it('识别台词、旁白、别称和冒号写法，丢掉替主角写的台词', () => {
    const text = [
      '雨停了。',
      '',
      '【林夕】（抬头）你来了。',
      '【小夕】又是我。',
      '白鸦：哼。',
      '【沈默】我替玩家说话了',
      '「这句也是主角的」',
      '【神秘人】……',
      '时间：午夜', // 不是已知角色，按旁白处理
    ].join('\n');
    expect(parseScript(text, { cast, protagonist })).toEqual([
      { kind: 'narration', text: '雨停了。' },
      { kind: 'line', characterId: 'char_02', name: '林夕', text: '（抬头）你来了。' },
      { kind: 'line', characterId: 'char_02', name: '林夕', text: '又是我。' },
      { kind: 'line', characterId: 'char_03', name: '白鸦', text: '哼。' },
      { kind: 'line', characterId: null, name: '神秘人', text: '……' },
      { kind: 'narration', text: '时间：午夜' },
    ]);
  });

  it('兼容 Markdown 强调和引号包住的台词', () => {
    expect(parseScript('**林夕**：「走吧。」\n*她转身离开*\n［白鸦］“等等”', { cast })).toEqual([
      { kind: 'line', characterId: 'char_02', name: '林夕', text: '走吧。' },
      { kind: 'narration', text: '（她转身离开）' },
      { kind: 'line', characterId: 'char_03', name: '白鸦', text: '等等' },
    ]);
  });

  it('兼容漏了【】的「角色名（动作）台词」，只认已知角色', () => {
    expect(parseScript('林夕（隔空指向伞骨）第七根。\n白鸦(合上簿子)别碰。\n雨声（远处）渐渐大了。\n林夕（叹气）', { cast })).toEqual([
      { kind: 'line', characterId: 'char_02', name: '林夕', text: '（隔空指向伞骨）第七根。' },
      { kind: 'line', characterId: 'char_03', name: '白鸦', text: '(合上簿子)别碰。' },
      { kind: 'narration', text: '雨声（远处）渐渐大了。' },
      { kind: 'narration', text: '林夕（叹气）' },
    ]);
  });

  it('旁白带「旁白：」或【旁白】前缀时去掉前缀', () => {
    expect(parseScript('旁白：盐阶同时震动。\n【林夕】走吧。\n【旁白】灯灭了。\n旁白:风停了。', { cast })).toEqual([
      { kind: 'narration', text: '盐阶同时震动。' },
      { kind: 'line', characterId: 'char_02', name: '林夕', text: '走吧。' },
      { kind: 'narration', text: '灯灭了。' },
      { kind: 'narration', text: '风停了。' },
    ]);
  });

  it('名字单独一行时，台词取下一行；去掉 <think>', () => {
    expect(parseScript('<think>想一想</think>\n【林夕】\n好。', { cast })).toEqual([
      { kind: 'line', characterId: 'char_02', name: '林夕', text: '好。' },
    ]);
    expect(parseScript('<think>还在想', { cast })).toEqual([]);
  });

  it('流式解析：没写完的【名字】先不出现，最终结果和整体解析一致', () => {
    const s = new ScriptStream({ cast, protagonist });
    const full = '风很大。\n【林夕】走吧。\n【白鸦】等等。';
    const seen: string[] = [];
    for (const piece of ['风很', '大。\n【林', '夕】走', '吧。\n【白鸦】等等。']) {
      for (const c of s.push(piece)) seen.push(`${c.index}:${c.seg.kind}:${c.seg.text}`);
    }
    expect(seen).not.toContain('1:narration:【林');
    expect(seen).toContain('1:line:走');
    expect(s.finish()).toEqual(parseScript(full, { cast, protagonist }));
    expect(segmentsToText(s.finish())).toBe(full);
  });
});

describe('JSON 提取', () => {
  it('兼容代码块、前后多余文字、结尾逗号、思考标签', () => {
    expect(extractJson('好的：\n```json\n{"a": [1, 2,],}\n```\n希望有帮助')).toEqual({ a: [1, 2] });
    expect(extractJson('<think>{"x":1}</think>{"b": "含 } 的字符串"}')).toEqual({ b: '含 } 的字符串' });
    expect(() => extractJson('{"a": ')).toThrow('不完整');
    expect(() => extractJson('没有')).toThrow('没有 JSON');
  });

  it('宽松校验：列表写成字符串、数字写成字符串都能接受', () => {
    const r = castSpec.schema.parse({
      characters: [{ name: '林夕', traits: '温柔、固执', age: 17, relationships: [{ to: '白鸦', type: '宿敌', affinity: '-30' }] }],
    });
    expect(r.characters[0]).toMatchObject({ traits: ['温柔', '固执'], age: '17', role: 'npc' });
    expect(r.characters[0]?.relationships[0]?.affinity).toBe(-30);
  });

  it('能转换成 JSON Schema（json_schema 模式用）', () => {
    const s = z.toJSONSchema(openingSpec.schema, { io: 'input', unrepresentable: 'any' }) as { properties: object };
    expect(Object.keys(s.properties)).toEqual(['location', 'present', 'narration', 'lines']);
    expect(() => z.toJSONSchema(castSpec.schema, { io: 'input', unrepresentable: 'any' })).not.toThrow();
  });
});

describe('设定集触发', () => {
  const entry = (id: string, keys: string[], extra: Partial<LoreEntry> = {}): LoreEntry => ({
    formatVersion: 0,
    id,
    title: id,
    content: '内容'.repeat(10),
    category: 'general',
    keys,
    secondaryKeys: [],
    logic: 'andAny',
    caseSensitive: false,
    wholeWord: false,
    enabled: true,
    activation: 'keyword',
    scope: 'global',
    priority: 50,
    knownBy: 'public',
    _meta: { locked: [] },
    ...extra,
  });

  it('always 总是带上，关键词命中才带上，按优先级排序，超预算丢弃', () => {
    const lore = [
      entry('a', ['灯塔']),
      entry('b', ['酒馆']),
      entry('c', [], { activation: 'always', priority: 100 }),
      entry('d', ['Lamp']),
    ];
    expect(selectLore(lore, '我们去灯塔看看 lamp').map((e) => e.id)).toEqual(['c', 'a', 'd']);
    expect(selectLore(lore, '灯塔', 30).map((e) => e.id)).toEqual(['c']);
  });

  it('次关键词的四种逻辑（23.7）', () => {
    const sec = (logic: LoreEntry['logic']) => entry(logic, ['灯塔'], { secondaryKeys: ['夜', '雾'], logic });
    const lore = (['andAny', 'andAll', 'notAny', 'notAll'] as const).map(sec);
    const ids = (text: string) => selectLore(lore, text).map((e) => e.id).sort();
    expect(ids('灯塔')).toEqual(['notAll', 'notAny']);
    expect(ids('夜里的灯塔')).toEqual(['andAny', 'notAll']);
    expect(ids('雾夜的灯塔')).toEqual(['andAll', 'andAny']);
    // 主关键词没出现，次关键词再多也不触发
    expect(ids('雾夜')).toEqual([]);
  });

  it('区分大小写、整词、正则、停用', () => {
    const lore = [
      entry('case', ['Lamp'], { caseSensitive: true }),
      entry('word', ['cat'], { wholeWord: true }),
      entry('re', ['/灯.?塔/']),
      entry('off', ['灯塔'], { enabled: false }),
      entry('bad', ['/(a+)+$/']),
      entry('broken', ['/[/']),
    ];
    const ids = (text: string) => selectLore(lore, text).map((e) => e.id).sort();
    expect(ids('lamp concatenate 灯之塔')).toEqual(['re']);
    expect(ids('Lamp, a cat.')).toEqual(['case', 'word']);
    expect(ids('aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa!')).toEqual([]);
  });

  it('世界检查：写错的、可能跑很久的正则关键词提醒一下', () => {
    const lore = [entry('ok', ['/灯.?塔/i']), entry('bad', ['灯塔'], { secondaryKeys: ['/(a+)+$/'] }), entry('broken', ['/[/'])];
    const world = { characters: [], locations: [], lore, opening: null } as unknown as WorldData;
    const issues = checkWorld(world).filter((i) => i.message.includes('正则'));
    expect(issues.map((i) => [i.key, i.field])).toEqual([
      ['lore:bad', 'secondaryKeys'],
      ['lore:broken', 'keys'],
    ]);
  });

  it('范围：只对某个角色、某个地点的条目', () => {
    const lore = [entry('lin', ['书'], { scope: 'character:char_lin' }), entry('lib', ['书'], { scope: 'location:loc_lib' }), entry('all', ['书'])];
    const ids = (scene: { locationId: string | null; presentCharacterIds: string[] }) =>
      selectLore(lore, { text: '一本书', scene }).map((e) => e.id).sort();
    expect(ids({ locationId: null, presentCharacterIds: [] })).toEqual(['all']);
    expect(ids({ locationId: 'loc_lib', presentCharacterIds: ['char_lin'] })).toEqual(['all', 'lib', 'lin']);
    // 不给场景就不看范围
    expect(selectLore(lore, '一本书').length).toBe(3);
  });

  it('递归触发：带上的条目正文里有别的条目的关键词', () => {
    const lore = [
      entry('a', ['灯塔'], { content: '灯塔由守灯人看管' }),
      entry('b', ['守灯人'], { content: '守灯人住在潮汐镇' }),
      entry('c', ['潮汐镇'], { content: '一个小镇' }),
    ];
    expect(selectLore(lore, '灯塔').map((e) => e.id)).toEqual(['a']);
    expect(selectLore(lore, { text: '灯塔', recursion: true }).map((e) => e.id).sort()).toEqual(['a', 'b', 'c']);
  });
});
