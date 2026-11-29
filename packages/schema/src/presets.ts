import { z } from 'zod';
import { GENESIS_PRESETS, type GenesisPresetId } from './genesis.ts';
import { GenesisOptions, type GenesisOptionsInput, migrateGenesisOptions } from './genesis-options.ts';

/**
 * 预设（20.7）：题材预设和风格预设都是一份"更多世界选项"，新建世界时选了就填进表单，还能再改。
 * 题材预设管规模、剧情图、设定集这些（再加一句交给模型的题材方向），风格预设只管画风、文风、音乐。
 * 内置的不能改，可以复制一份再改；自己的存在 settings.json 的 presets 里，能导出成 JSON 文件、导入别人的。
 */

export const PresetKind = z.enum(['genre', 'style']);
export type PresetKind = z.infer<typeof PresetKind>;

/** 风格预设管的字段（都在 brief 里）。 */
export const STYLE_FIELDS = ['art', 'artNegative', 'prose', 'samples', 'pov', 'music'] as const;

/** 题材预设的默认选项：从一句题材方向扩成一整套"更多世界选项"。 */
export const GENRE_DEFAULTS: Record<GenesisPresetId, GenesisOptionsInput> = {
  random: {},
  romance: {
    worldview: { length: 'short' },
    cast: { count: 4 },
    plot: {
      endings: 4,
      hiddenEnding: true,
      badEnding: false,
      branching: 'many',
      variables: true,
      variableHints: '每个可攻略角色一个好感度（affinity），每人一个结局',
      checks: false,
    },
    lore: { count: 6 },
    notes: { cast: '其中 3 个是可攻略角色（定位写 heroine 或 hero），性格互相区分开，各有自己的心结' },
  },
  fantasy: {
    worldview: { length: 'long' },
    cast: { count: 4 },
    locations: { count: 6 },
    plot: { endings: 3, branching: 'some', variables: true, variableHints: '同伴的信任、声望，再加一两个检定用的属性', checks: true },
    lore: { count: 12 },
  },
  mystery: {
    cast: { count: 5 },
    plot: {
      endings: 3,
      badEnding: true,
      hiddenEnding: true,
      branching: 'some',
      variables: true,
      variableHints: '找到的线索（标记）、对嫌疑人的怀疑',
      checks: true,
    },
    lore: { count: 8 },
    notes: {
      cast: '每个人都有秘密，至少两个人有动机',
      plot: '线索要公平：揭开真相需要的线索，在前面的幕里都能找到',
    },
  },
  horror: {
    cast: { count: 3 },
    plot: { endings: 3, badEnding: true, variables: true, variableHints: '理智（越低越接近坏结局）', checks: true },
    lore: { count: 8 },
    notes: { worldview: '恐惧来自未知：不要把怪物写得太清楚，留下说不清的地方' },
  },
  cyberpunk: {
    cast: { count: 4 },
    plot: { endings: 3, branching: 'some', variables: true, variableHints: '街头信誉、义体负荷', checks: true },
    lore: { count: 10 },
  },
  wuxia: {
    worldview: { length: 'long' },
    cast: { count: 4 },
    locations: { count: 6 },
    plot: { endings: 3, variables: true, variableHints: '江湖声望、和同伴的情义、一两项武学修为', checks: true },
    lore: { count: 10 },
  },
  scifi: {
    cast: { count: 4 },
    plot: { endings: 3, variables: true, variableHints: '同伴的信任、飞船或基地的状态', checks: true },
    lore: { count: 10 },
  },
  slice: {
    worldview: { length: 'short' },
    cast: { count: 3 },
    locations: { count: 4 },
    plot: { endings: 2, badEnding: false, variables: true, variableHints: '和每个人的亲近程度', checks: false },
    lore: { count: 5 },
  },
};

/** 内置的风格预设：画风（提示词和反向提示词）、文风、音乐风格。 */
export const STYLE_PRESETS = [
  {
    id: 'anime',
    name: '日系赛璐璐',
    hint: '轻小说文风，明亮的流行配乐',
    options: {
      brief: {
        art: '日系动画赛璐璐风格，干净的线稿，明亮的平涂上色，柔和的光影',
        artNegative: '写实照片，3D 渲染，模糊，畸形的手',
        prose: '轻小说文风：口语化，节奏轻快，心理活动多，对话多',
        music: '明亮的钢琴和弦乐，轻快的流行编曲',
      },
    },
  },
  {
    id: 'painterly',
    name: '厚涂',
    hint: '沉稳的叙事，管弦乐',
    options: {
      brief: {
        art: '厚涂插画风格，浓郁的色彩和明显的笔触，戏剧化的光影，电影感构图',
        artNegative: '平涂，线稿，低细节，模糊',
        prose: '沉稳的叙事，注重氛围和细节，句子有分量',
        music: '管弦乐，厚重的低音和铜管，史诗感',
      },
    },
  },
  {
    id: 'watercolor',
    name: '水彩',
    hint: '散文式的文风，原声乐器',
    options: {
      brief: {
        art: '水彩插画，柔和的晕染和留白，温暖的色调，手绘质感',
        artNegative: '写实照片，3D 渲染，高对比度，锐利的线条',
        prose: '散文式的文风，细腻、安静，多写光线、气味和声音',
        music: '原声吉他、钢琴和木管，温暖安静',
      },
    },
  },
  {
    id: 'pixel',
    name: '像素',
    hint: '简短的游戏文本，芯片音乐',
    options: {
      brief: {
        art: '复古像素画，有限的调色板，清晰的像素边缘，16 位游戏的质感',
        artNegative: '模糊，抗锯齿，写实，渐变',
        prose: '简洁明快的游戏文本：句子短，带一点幽默',
        music: '芯片音乐（chiptune），8 位合成器音色，轻快的旋律',
      },
    },
  },
  {
    id: 'realistic',
    name: '写实',
    hint: '冷硬派文风，爵士和合成器',
    options: {
      brief: {
        art: '写实的电影剧照风格，自然光，真实的材质，浅景深',
        artNegative: '动漫，卡通，夸张的比例，平涂',
        prose: '冷硬派文风：短句、克制，只写动作和对白，不直接写情绪',
        music: '低沉的合成器氛围音乐，夹着一点爵士萨克斯',
      },
    },
  },
  {
    id: 'ink',
    name: '水墨古风',
    hint: '古典白话，民乐',
    options: {
      brief: {
        art: '中国水墨画风格，写意的笔墨，大片留白，淡彩点染',
        artNegative: '写实照片，3D 渲染，霓虹色，西式油画',
        prose: '古典白话文风，用词典雅，带一点章回小说的韵味',
        music: '古琴、竹笛、琵琶等民乐，悠远空灵',
      },
    },
  },
] as const satisfies readonly { id: string; name: string; hint: string; options: GenesisOptionsInput }[];
export type StylePresetId = (typeof STYLE_PRESETS)[number]['id'];

/** 你自己的预设（settings.json 的 presets）。 */
export const UserPreset = z.object({
  id: z.string(),
  kind: PresetKind,
  name: z.string().trim().min(1).max(40),
  /** 题材方向：交给模型的一句话（只有题材预设用）。 */
  prompt: z.string().default(''),
  /** 这个预设填的选项（只存填了的）。 */
  options: z.record(z.string(), z.unknown()).default({}),
  /** 从哪个内置预设复制来的（能"恢复成内置的"）。 */
  from: z.string().optional(),
  updatedAt: z.string(),
});
export type UserPreset = z.infer<typeof UserPreset>;

/** 导出的预设文件。 */
export const PRESET_FILE_FORMAT = 'auto-adv-presets';
export const PresetFile = z.object({
  format: z.literal(PRESET_FILE_FORMAT),
  version: z.literal(1),
  presets: z.array(UserPreset.omit({ id: true, updatedAt: true }).extend({ updatedAt: z.string().optional() })),
});
export type PresetFile = z.infer<typeof PresetFile>;

/** 一个预设（内置的或你的）在界面上和创建世界时用的样子。 */
export interface PresetView {
  id: string;
  kind: PresetKind;
  name: string;
  hint: string;
  prompt: string;
  options: GenesisOptions;
  builtin: boolean;
  from?: string;
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
/** 空字符串、空数组、空对象都当成"没填"。 */
const isEmpty = (v: unknown): boolean =>
  v === undefined || v === null || (typeof v === 'string' && !v.trim()) || (Array.isArray(v) && !v.length) || (isObj(v) && Object.values(v).every(isEmpty));

/** 去掉没填的项（空字符串、空数组、空对象），只留填了的。 */
export function compactOptions(v: unknown): Obj {
  const walk = (x: unknown): unknown => {
    if (!isObj(x)) return isEmpty(x) ? undefined : x;
    const out: Obj = {};
    for (const [k, y] of Object.entries(x)) {
      const w = walk(y);
      if (w !== undefined) out[k] = w;
    }
    return Object.keys(out).length ? out : undefined;
  };
  return (walk(v) as Obj | undefined) ?? {};
}

/**
 * 预设里存的选项：题材预设是整套"更多世界选项"去掉世界名和每一步的模型（模型和接入点是这台电脑上的）；
 * 风格预设只留画风、文风、音乐这几项。只留填了的。
 */
export function presetOptions(kind: PresetKind, raw: unknown): Obj {
  const o = migrateGenesisOptions(raw) as unknown as Obj;
  if (kind === 'style') {
    const brief = (o.brief ?? {}) as Obj;
    return compactOptions({ brief: Object.fromEntries(STYLE_FIELDS.map((k) => [k, brief[k]])) });
  }
  const { title: _t, models: _m, ...rest } = o;
  return compactOptions(rest);
}

/** 内置的和你的预设，按种类列出来（内置的在前）。 */
export function listPresets(user: readonly UserPreset[] = []): PresetView[] {
  const builtin: PresetView[] = [
    ...GENESIS_PRESETS.map((p) => ({
      id: p.id,
      kind: 'genre' as const,
      name: p.name,
      hint: '',
      prompt: p.prompt,
      options: migrateGenesisOptions(GENRE_DEFAULTS[p.id]),
      builtin: true,
    })),
    ...STYLE_PRESETS.map((p) => ({
      id: p.id,
      kind: 'style' as const,
      name: p.name,
      hint: p.hint,
      prompt: '',
      options: migrateGenesisOptions(p.options),
      builtin: true,
    })),
  ];
  const mine = user.map((p) => ({
    id: p.id,
    kind: p.kind,
    name: p.name,
    hint: '',
    prompt: p.kind === 'genre' ? p.prompt : '',
    options: migrateGenesisOptions(p.options),
    builtin: false,
    ...(p.from ? { from: p.from } : {}),
  }));
  return [...builtin, ...mine];
}

/** 一层层盖上去：后面的预设里填了的项盖住前面的（数组整个换）。 */
export function composeOptions(...layers: unknown[]): GenesisOptions {
  const merge = (a: unknown, b: unknown): unknown => {
    if (isEmpty(b)) return a;
    if (isObj(a) && isObj(b)) {
      const out: Obj = { ...a };
      for (const [k, v] of Object.entries(b)) out[k] = merge(a[k], v);
      return out;
    }
    return b;
  };
  return migrateGenesisOptions(layers.map((l) => compactOptions(l)).reduce<unknown>(merge, {}));
}

/**
 * 换预设（或者默认值变了）：表单里还是"换之前"那一套的项，换成"换之后"的；你手改过的项留着。
 * before / after 是 composeOptions(默认值, 题材预设, 风格预设) 算出来的两套。
 */
export function switchOptions(current: unknown, before: unknown, after: unknown): GenesisOptions {
  const same = (a: unknown, b: unknown) => (isEmpty(a) && isEmpty(b)) || JSON.stringify(a) === JSON.stringify(b);
  const walk = (cur: unknown, b: unknown, a: unknown): unknown => {
    if (isObj(cur) || isObj(b) || isObj(a)) {
      const c = isObj(cur) ? cur : {};
      const bb = isObj(b) ? b : {};
      const aa = isObj(a) ? a : {};
      const out: Obj = {};
      for (const k of new Set([...Object.keys(c), ...Object.keys(bb), ...Object.keys(aa)])) {
        const v = walk(c[k], bb[k], aa[k]);
        if (v !== undefined) out[k] = v;
      }
      return out;
    }
    return same(cur, b) ? a : cur;
  };
  return migrateGenesisOptions(walk(compactOptions(current), compactOptions(before), compactOptions(after)));
}

/** 新建世界时题材预设交给模型的那句话：内置的看 GENESIS_PRESETS，你的看预设里写的。 */
export function presetPrompt(id: string | undefined, user: readonly UserPreset[] = []): string {
  if (!id) return '';
  const builtin = GENESIS_PRESETS.find((p) => p.id === id);
  if (builtin) return builtin.prompt;
  const mine = user.find((p) => p.id === id && p.kind === 'genre');
  return mine?.prompt.trim() ?? '';
}

/** 把预设写成导出文件（去掉 id）。 */
export function toPresetFile(presets: readonly UserPreset[]): PresetFile {
  return {
    format: PRESET_FILE_FORMAT,
    version: 1,
    presets: presets.map(({ id: _id, ...p }) => ({ ...p, options: presetOptions(p.kind, p.options) })),
  };
}
