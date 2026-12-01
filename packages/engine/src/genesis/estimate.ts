/**
 * 创建前估算创世的文本用量（20.8）：按选项估每一步的输入、输出 token，乘以这一步所用模型在接入点里填的单价。
 * 基数是 M5 第 4 步真实短测记下的（一个小世界：3 个角色、3 个地点、6 幕、4 条设定），再按规模放大。
 * 输出只算正文；推理模型还会先"想"一大段，按这个模型以前的调用记录估思考部分是正文的几倍，没有记录就估不出来。纯函数。
 */
import { type FanficEntry, type GenesisOptionsInput, type GenesisStepId, genesisSteps, migrateGenesisOptions, type ModelPricing } from '@auto-adv/schema';
import type { Range } from '../assets/estimate.ts';
import { locationRange, loreRange, otherCount } from './prompts.ts';

/** 一步用的模型。null：没配模型。 */
export interface StepModel {
  /** 接入点名 / 模型名。 */
  label: string;
  currency: 'CNY' | 'USD';
  /** 接入点里填的单价（每百万 token）；没填为 undefined。 */
  pricing?: ModelPricing;
  /** 这个模型以前的调用里，思考部分是正文的几倍；没有调用记录为 null。 */
  reasoning: number | null;
}

export interface StepTextEstimate {
  step: GenesisStepId;
  model: string | null;
  input: Range;
  /** 输出（算上思考部分）。 */
  output: Range;
  /** 填了单价才有。 */
  cost: Range | null;
  currency: 'CNY' | 'USD' | null;
}

export interface TextEstimate {
  steps: StepTextEstimate[];
  input: Range;
  output: Range;
  /** 按币种合计（只算填了单价的步骤）。 */
  costs: { currency: 'CNY' | 'USD'; range: Range }[];
  /** 有的步骤的模型没填单价（钱只算了一部分）。 */
  unpriced: boolean;
  /** 有的步骤的模型没有调用记录，不知道会不会先想一大段（输出可能多出好几倍）。 */
  reasoningUnknown: boolean;
  /** 有的步骤没配模型。 */
  missingModel: boolean;
}

/** 正文的大小（token）。 */
const BRIEF = 350;
const WORLDVIEW = { short: 600, medium: 1100, long: 1800 } as const;
/** 一个角色写出来多少、在后面的提示词里占多少。 */
const CHARACTER_OUT = 550;
const CHARACTER_IN = 250;
const LOCATION = 80;
const SCENE_OUT = 520;
const SCENE_IN = 150;
const LORE = 120;
/** 剧情图按篇幅的幕数（和 genesis/prompts.ts 一致）。 */
const SCENES = { short: [5, 7], medium: [8, 12], long: [12, 16], endless: [8, 12] } as const;

const add = (a: Range, b: Range): Range => [a[0] + b[0], a[1] + b[1]];
/** 同人世界的「原作」这一步按几个原作角色、哪种切入方式估。 */
export interface FanficEstimate {
  people: number;
  entry: FanficEntry;
}
/** 写一个原作角色读进去的（事实、关系、台词）；写地点设定、写前情各读进去和写出来的。 */
const CANON_CHAR_IN = 2600;
const CANON_WORLD_IN = 3000;
const CANON_WORLD_OUT = 1400;

const lin = (base: number, per: number, n: Range): Range => [base + per * n[0], base + per * n[1]];
const fixed = (x: number): Range => [x, x];

/** 每一步的输入、正文输出 token（不算思考部分）。 */
export function stepTokens(input: GenesisOptionsInput, fanfic?: FanficEstimate): Record<GenesisStepId, { input: Range; output: Range }> {
  const o = migrateGenesisOptions(input);
  // 「原作」（23.5）：每个原作角色一次，地点和设定一次，前情一次（平行世界只写角色）；文风学过的不再花
  const canonChars = fixed(fanfic?.people ?? 0);
  const canonWorld = fanfic && fanfic.entry !== 'parallel' ? 2 : 0;
  const canon = fanfic
    ? { input: lin(CANON_WORLD_IN * canonWorld, CANON_CHAR_IN, canonChars), output: lin(CANON_WORLD_OUT * canonWorld, CHARACTER_OUT, canonChars) }
    : { input: fixed(0), output: fixed(0) };
  const others = Math.max(o.cast.characters.length, otherCount(o));
  const chars = fixed(others + (o.cast.protagonist === 'none' ? 0 : 1));
  const locs = locationRange(o) as Range;
  const designatedLocs = o.locations.locations.length;
  const l: Range = [Math.max(locs[0], designatedLocs), Math.max(locs[1], designatedLocs)];
  const scenes: Range = o.plot.scenes ? fixed(o.plot.scenes) : ([...SCENES[o.brief.length ?? 'medium']] as Range);
  const lore = loreRange(o) as Range;
  const wv = WORLDVIEW[o.worldview.length ?? 'medium'];
  const up = BRIEF + wv;
  return {
    canon,
    brief: { input: fixed(700), output: fixed(BRIEF) },
    worldview: { input: fixed(200 + BRIEF), output: fixed(wv) },
    cast: { input: fixed(750 + up), output: lin(300, CHARACTER_OUT, chars) },
    locations: { input: fixed(350 + up), output: lin(50, LOCATION, l) },
    plot: { input: add(lin(1600 + up, CHARACTER_IN, chars), lin(0, LOCATION, l)), output: lin(300, SCENE_OUT, scenes) },
    // 设定集 0 条就不调模型
    lore: lore[1] === 0 ? { input: fixed(0), output: fixed(0) } : { input: add(lin(250 + up, 60, chars), lin(0, 40, l)), output: lin(40, LORE, lore) },
    opening: { input: add(add(lin(600 + up, CHARACTER_IN, chars), lin(0, LOCATION, l)), lin(0, SCENE_IN, scenes)), output: fixed(350) },
  };
}

const round = (x: number) => Math.round(x * 10_000) / 10_000;

export function estimateGenesisText(
  options: GenesisOptionsInput,
  models: Record<GenesisStepId, StepModel | null>,
  fanfic?: FanficEstimate,
): TextEstimate {
  const tokens = stepTokens(options, fanfic);
  const steps: StepTextEstimate[] = [];
  const totals = new Map<'CNY' | 'USD', Range>();
  let unpriced = false;
  let reasoningUnknown = false;
  let missingModel = false;
  for (const { id } of genesisSteps(!!fanfic)) {
    const t = tokens[id];
    const m = models[id];
    if (t.input[1] === 0 && t.output[1] === 0) {
      steps.push({ step: id, model: m?.label ?? null, input: [0, 0], output: [0, 0], cost: null, currency: null });
      continue;
    }
    if (!m) missingModel = true;
    if (m && m.reasoning === null) reasoningUnknown = true;
    const k = 1 + (m?.reasoning ?? 0);
    const output: Range = [Math.round(t.output[0] * k), Math.round(t.output[1] * k)];
    const p = m?.pricing;
    const priced = !!p && (p.input > 0 || p.output > 0);
    if (m && !priced) unpriced = true;
    const cost: Range | null =
      m && p && priced ? [round((t.input[0] * p.input + output[0] * p.output) / 1e6), round((t.input[1] * p.input + output[1] * p.output) / 1e6)] : null;
    if (m && cost) totals.set(m.currency, add(totals.get(m.currency) ?? [0, 0], cost));
    steps.push({ step: id, model: m?.label ?? null, input: t.input, output, cost, currency: m && cost ? m.currency : null });
  }
  return {
    steps,
    input: steps.reduce<Range>((a, s) => add(a, s.input), [0, 0]),
    output: steps.reduce<Range>((a, s) => add(a, s.output), [0, 0]),
    costs: [...totals].map(([currency, range]) => ({ currency, range: [round(range[0]), round(range[1])] as Range })),
    unpriced,
    reasoningUnknown,
    missingModel,
  };
}
