import { deflateSync, crc32 } from 'node:zlib';
import { Character, LoreEntry } from '@auto-adv/schema';
import { describe, expect, it } from 'vitest';
import {
  buildCardV2,
  cardMetaOf,
  cardTextFromPng,
  cardToCharacter,
  characterToCard,
  fillNames,
  looksLikeLorebook,
  loreToSt,
  parseCard,
  parseExamples,
  parseGreeting,
  parseLorebook,
  readPngCard,
  readPngText,
  splitTraits,
  stampCard,
  stToLore,
  toCharacterBook,
  toPlaceholders,
  toWorldInfo,
  writePngCard,
  writePngText,
} from '../src/index.ts';

/** 一张 1×1 的 PNG，可以在 IEND 前塞额外的块。 */
function tinyPng(extra: Buffer[] = []): Buffer {
  const chunk = (type: string, body: Buffer) => {
    const out = Buffer.alloc(12 + body.length);
    out.writeUInt32BE(body.length, 0);
    out.write(type, 4, 'ascii');
    body.copy(out, 8);
    out.writeUInt32BE(crc32(out.subarray(4, 8 + body.length)) >>> 0, 8 + body.length);
    return out;
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(1, 0);
  ihdr.writeUInt32BE(1, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(Buffer.from([0, 255, 0, 0, 255]))),
    ...extra.map((b) => b),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

function rawChunk(type: string, body: Buffer): Buffer {
  const out = Buffer.alloc(12 + body.length);
  out.writeUInt32BE(body.length, 0);
  out.write(type, 4, 'ascii');
  body.copy(out, 8);
  out.writeUInt32BE(crc32(out.subarray(4, 8 + body.length)) >>> 0, 8 + body.length);
  return out;
}

const b64 = (v: unknown) => Buffer.from(JSON.stringify(v), 'utf8').toString('base64');

const V2 = {
  spec: 'chara_card_v2',
  spec_version: '2.0',
  data: {
    name: 'Seraphina',
    description: '{{char}} is a guardian of the forest. She protects {{user}} from harm.',
    personality: 'gentle, protective, wise',
    scenario: '{{user}} wakes up in a glade.',
    first_mes: '*Seraphina kneels beside you.* "Are you hurt, {{user}}?" she asks softly.',
    mes_example: '<START>\n{{user}}: Who are you?\n{{char}}: I am Seraphina.\nI guard this forest.\n<START>\n{{char}}: *smiles* Rest now.',
    creator_notes: 'A kind guardian.',
    system_prompt: 'You are {{char}}.',
    post_history_instructions: '',
    alternate_greetings: ['"Welcome back, {{user}}."'],
    tags: ['fantasy', 'guardian'],
    creator: 'someone',
    character_version: '1.2',
    extensions: { talkativeness: '0.5', fav: false },
    character_book: {
      name: 'Forest',
      entries: [
        {
          id: 0,
          keys: ['glade'],
          secondary_keys: ['night'],
          content: 'The glade glows at night.',
          comment: 'Glade',
          enabled: true,
          insertion_order: 120,
          selective: true,
          constant: false,
          extensions: { selectiveLogic: 3, probability: 100, depth: 4 },
        },
        { keys: ['seraphina'], content: '{{char}} is centuries old.', enabled: false, insertion_order: 50, extensions: {} },
      ],
    },
    unknown_field: 'kept',
  },
};

describe('PNG 文本块', () => {
  it('写进去再读出来；同名的旧块被替换', () => {
    const png = tinyPng([rawChunk('tEXt', Buffer.from('chara\0old'))]);
    const out = writePngText(png, [{ keyword: 'chara', text: 'new' }, { keyword: 'ccv3', text: 'v3' }]);
    const texts = readPngText(out);
    expect(texts.map((t) => [t.keyword, t.text])).toEqual([
      ['chara', 'new'],
      ['ccv3', 'v3'],
    ]);
  });

  it('认 zTXt 和 iTXt', () => {
    const z = Buffer.concat([Buffer.from('chara\0\0'), deflateSync(Buffer.from('zipped'))]);
    const i = Buffer.concat([Buffer.from('Comment\0\0\0\0\0'), Buffer.from('中文', 'utf8')]);
    const texts = readPngText(tinyPng([rawChunk('zTXt', z), rawChunk('iTXt', i)]));
    expect(texts).toEqual([
      { keyword: 'chara', text: 'zipped' },
      { keyword: 'Comment', text: '中文' },
    ]);
  });

  it('不是 PNG、不完整的 PNG 报错', () => {
    expect(() => readPngText(Buffer.from('hello'))).toThrow('不是 PNG');
    expect(() => readPngText(tinyPng().subarray(0, 30))).toThrow('不完整');
  });
});

describe('角色卡', () => {
  it('读 V2、V3、V1 和更老的写法', () => {
    expect(parseCard(V2).spec).toBe('chara_card_v2');
    expect(parseCard(V2).data.name).toBe('Seraphina');
    expect((parseCard(V2).data as Record<string, unknown>).unknown_field).toBe('kept');
    expect(parseCard({ spec: 'chara_card_v3', spec_version: '3.0', data: { ...V2.data, nickname: 'Sera' } }).data.nickname).toBe('Sera');
    const v1 = parseCard({ name: 'Bob', description: 'a man', first_mes: 'hi' });
    expect(v1.spec).toBe('chara_card_v1');
    expect(v1.data.first_mes).toBe('hi');
    expect(parseCard({ char_name: 'Old', char_persona: 'p', char_greeting: 'g' }).data).toMatchObject({ name: 'Old', description: 'p', first_mes: 'g' });
    expect(() => parseCard({ foo: 1 })).toThrow('不是角色卡');
    expect(() => parseCard({ name: '  ' })).toThrow('没有名字');
  });

  it('格式不对的字段不让整张卡读不出来', () => {
    const c = parseCard({ spec: 'chara_card_v2', data: { name: 'A', tags: 'one', alternate_greetings: [1, 'x'], extensions: 'bad', description: 42 } });
    expect(c.data.tags).toEqual(['one']);
    expect(c.data.alternate_greetings).toEqual(['x']);
    expect(c.data.extensions).toEqual({});
    expect(c.data.description).toBe('42');
  });

  it('PNG 卡片：有 ccv3 用 V3，否则用 chara', () => {
    const v3 = { spec: 'chara_card_v3', data: { ...V2.data, name: 'V3 Name' } };
    const both = tinyPng([rawChunk('tEXt', Buffer.from(`chara\0${b64(V2)}`)), rawChunk('tEXt', Buffer.from(`ccv3\0${b64(v3)}`))]);
    expect(readPngCard(both).data.name).toBe('V3 Name');
    const onlyV2 = tinyPng([rawChunk('tEXt', Buffer.from(`chara\0${b64(V2)}`))]);
    expect(readPngCard(onlyV2).data.name).toBe('Seraphina');
    expect(cardTextFromPng(tinyPng())).toBeNull();
    expect(() => readPngCard(tinyPng())).toThrow('没有角色卡');
  });

  it('写 PNG 卡片：两个块都写，读回来一样', () => {
    const card = parseCard(V2);
    const png = writePngCard(tinyPng([rawChunk('tEXt', Buffer.from(`chara\0${b64({ name: 'old' })}`))]), card.data, new Date(1_700_000_000_000));
    const texts = readPngText(png);
    expect(texts.map((t) => t.keyword)).toEqual(['chara', 'ccv3']);
    const back = readPngCard(png);
    expect(back.spec).toBe('chara_card_v3');
    expect(back.data.description).toBe(V2.data.description);
    expect((back.data as Record<string, unknown>).unknown_field).toBe('kept');
    expect((back.data as Record<string, unknown>).modification_date).toBe(1_700_000_000);
    const v2 = JSON.parse(Buffer.from(texts[0]?.text ?? '', 'base64').toString('utf8'));
    expect(v2.spec).toBe('chara_card_v2');
    expect(v2.name).toBe('Seraphina');
    expect(v2.data.character_book.entries).toHaveLength(2);
  });

  it('V2 只带 V2 的字段，外面一层放 V1 的字段', () => {
    const v2 = buildCardV2(parseCard(V2).data) as { first_mes: string; data: Record<string, unknown> };
    expect(v2.first_mes).toBe(V2.data.first_mes);
    expect(v2.data.unknown_field).toBeUndefined();
    expect(v2.data.extensions).toEqual(V2.data.extensions);
  });
});

describe('世界书', () => {
  it('卡片里的 character_book', () => {
    const book = parseLorebook(V2.data.character_book);
    expect(book.name).toBe('Forest');
    expect(book.entries[0]).toMatchObject({ keys: ['glade'], secondaryKeys: ['night'], selective: true, logic: 3, order: 120, comment: 'Glade', format: 'book' });
    expect(book.entries[1]).toMatchObject({ enabled: false, order: 50, selective: false });
  });

  it('SillyTavern 单独导出的世界书，按原来的顺序', () => {
    const wi = {
      name: 'W',
      entries: {
        '5': { uid: 5, displayIndex: 1, key: ['b'], content: 'B', disable: true, order: 10, selectiveLogic: 2, selective: true, keysecondary: ['x'] },
        '2': { uid: 2, displayIndex: 0, key: 'a, aa', content: 'A', constant: true, matchWholeWords: true, caseSensitive: false },
      },
    };
    expect(looksLikeLorebook(wi)).toBe(true);
    expect(looksLikeLorebook(V2)).toBe(false);
    const book = parseLorebook(wi);
    expect(book.entries.map((e) => e.content)).toEqual(['A', 'B']);
    expect(book.entries[0]).toMatchObject({ keys: ['a', 'aa'], constant: true, wholeWords: true, caseSensitive: false, format: 'worldinfo' });
    expect(book.entries[1]).toMatchObject({ enabled: false, logic: 2, secondaryKeys: ['x'] });
    // 写回去再读，内容一样
    const again = parseLorebook(toWorldInfo(book.entries));
    expect(again.entries.map(({ raw: _r, ...e }) => e)).toEqual(book.entries.map(({ raw: _r, ...e }) => e));
    const asBook = parseLorebook(toCharacterBook(book.entries, 'W'));
    expect(asBook.entries.map((e) => [e.keys, e.logic, e.enabled, e.wholeWords])).toEqual(book.entries.map((e) => [e.keys, e.logic, e.enabled, e.wholeWords]));
    expect(() => parseLorebook({ nope: 1 })).toThrow('不是世界书');
  });

  it('V3 规范的 lorebook', () => {
    const book = parseLorebook({ spec: 'lorebook_v3', data: { name: 'L', entries: [{ keys: ['k'], content: 'c', use_regex: true }] } });
    expect(book.entries[0]?.useRegex).toBe(true);
  });
});

describe('对应', () => {
  const names = { char: 'Seraphina', user: '林夕' };

  it('占位符', () => {
    expect(fillNames('{{char}} meets <USER> and {{User}}', names)).toBe('Seraphina meets 林夕 and 林夕');
    expect(toPlaceholders('Seraphina 和 林夕', names)).toBe('{{char}} 和 {{user}}');
    expect(toPlaceholders('你好', { char: '你', user: 'A' })).toBe('你好');
  });

  it('台词例句', () => {
    expect(parseExamples(V2.data.mes_example, names)).toEqual(['I am Seraphina.\nI guard this forest.', '*smiles* Rest now.']);
    expect(parseExamples('Seraphina: hi\nNote: x\n林夕: yo', names)).toEqual(['hi\nNote: x']);
  });

  it('开场白拆成旁白和台词', () => {
    expect(parseGreeting(V2.data.first_mes, names)).toEqual({ narration: 'Seraphina kneels beside you.\nshe asks softly.', lines: ['Are you hurt, 林夕?'] });
    expect(parseGreeting('*She smiles.* Welcome home. *bows*', names)).toEqual({ narration: 'She smiles.\nbows', lines: ['Welcome home.'] });
    expect(parseGreeting('林间起了雾。「你醒了？」她说。', names)).toEqual({ narration: '林间起了雾。\n她说。', lines: ['你醒了？'] });
    expect(parseGreeting('Plain narration only.', names)).toEqual({ narration: 'Plain narration only.', lines: [] });
  });

  it('性格拆成特点，拆不开返回空', () => {
    expect(splitTraits('gentle, protective, wise')).toEqual(['gentle', 'protective', 'wise']);
    expect(splitTraits('外冷内热、嘴硬')).toEqual(['外冷内热', '嘴硬']);
    expect(splitTraits('She is a very kind person who always helps others in need.')).toEqual([]);
  });

  it('卡片 → 角色 → 卡片：没改过的字段用原文', () => {
    const card = parseCard(V2);
    const c = stampCard(cardToCharacter(card, { id: 'char_sera', names, now: '2026-12-01T00:00:00Z' }), card);
    expect(c.background).toBe('Seraphina is a guardian of the forest. She protects 林夕 from harm.');
    expect(c.summary).toBe('Seraphina is a guardian of the forest.');
    expect(c.personality.traits).toEqual(['gentle', 'protective', 'wise']);
    expect(c.speech.examples).toHaveLength(2);
    expect(cardMetaOf(c)?.spec).toBe('chara_card_v2');
    const ctx = { protagonist: { id: 'char_mc', name: '林夕' }, others: [], scenario: 'S', greeting: 'G', tags: ['t'], creator: 'me', creatorNotes: 'n', book: null };
    const out = characterToCard(c, ctx);
    expect(out.description).toBe(V2.data.description);
    expect(out.personality).toBe(V2.data.personality);
    expect(out.mes_example).toBe(V2.data.mes_example);
    expect(out.scenario).toBe(V2.data.scenario);
    expect(out.first_mes).toBe(V2.data.first_mes);
    expect(out.tags).toEqual(V2.data.tags);
    expect(out.creator).toBe('someone');
    expect(out.extensions).toEqual(V2.data.extensions);
    expect((out as Record<string, unknown>).unknown_field).toBe('kept');
    expect(out.character_book).toBeUndefined();

    // 改了经历：description 按现在的内容重写，占位符换回去
    const edited = Character.parse({ ...c, background: '林夕的守护者。', notes: '说话慢一点' });
    const out2 = characterToCard(edited, ctx);
    expect(out2.description).toContain('经历：{{user}}的守护者。');
    expect(out2.description.startsWith('{{char}}')).toBe(true);
    expect(out2.mes_example).toBe(V2.data.mes_example);
    expect(out2.extensions.auto_adv).toEqual({ notes: '说话慢一点' });
  });

  it('自己的角色写成卡片', () => {
    const c = Character.parse({
      id: 'char_lin',
      name: '林夕',
      gender: '女',
      summary: '图书馆的常客',
      personality: { traits: ['外冷内热'] },
      speech: { style: '短句', examples: ['……你管得着吗？'] },
      relationships: [{ to: 'char_mc', type: '青梅竹马' }],
    });
    const out = characterToCard(c, {
      protagonist: { id: 'char_mc', name: '沈默' },
      others: [],
      scenario: '沈默回到小镇。',
      greeting: '你也来找那本书？',
      tags: ['悬疑'],
      creator: '',
      creatorNotes: '由 Auto-ADV 导出',
      book: { name: 'x', entries: [] },
    });
    expect(out.description).toContain('关系：{{user}}：青梅竹马');
    expect(out.personality).toBe('外冷内热');
    expect(out.mes_example).toBe('<START>\n{{char}}: ……你管得着吗？');
    expect(out.scenario).toBe('{{user}}回到小镇。');
    expect(out.first_mes).toBe('你也来找那本书？');
    expect(out.character_book).toEqual({ name: 'x', entries: [] });
  });

  it('世界书条目 ↔ 设定条目', () => {
    const book = parseLorebook(V2.data.character_book);
    const lore = stToLore(book.entries[0]!, { id: 'lore_a', names, now: 'x', index: 0, owner: 'char_sera' });
    expect(lore).toMatchObject({ title: 'Glade', keys: ['glade'], secondaryKeys: ['night'], logic: 'andAll', priority: 120, activation: 'keyword', enabled: true });
    const off = stToLore(book.entries[1]!, { id: 'lore_b', names, now: 'x', index: 1 });
    expect(off).toMatchObject({ title: 'seraphina', enabled: false, secondaryKeys: [], content: 'Seraphina is centuries old.' });
    // 没改过：用原来的条目
    expect(loreToSt(lore).raw).toBe(book.entries[0]!.raw);
    expect(loreToSt(off).content).toBe('{{char}} is centuries old.');
    // 改过：按现在的内容
    const edited = LoreEntry.parse({ ...off, content: 'Seraphina is old.' });
    expect(loreToSt(edited, { char: 'Seraphina' }).content).toBe('{{char}} is old.');
    // 正则关键词
    const re = stToLore({ ...book.entries[0]!, useRegex: true, keys: ['gl.de'], caseSensitive: null }, { id: 'lore_c', names, now: 'x', index: 2 });
    expect(re.keys).toEqual(['/gl.de/i']);
  });
});
