import { z } from 'zod';
import { GENESIS_STEPS, type GenesisStepId } from './genesis.ts';
import { CharacterRole, PlayMode } from './world.ts';

/**
 * "更多世界选项"（20.2）：按创世步骤分组，都可以不填（留给 AI）。
 * 填了的就是定了的：简报、风格里填的字段，指定的角色、地点，在第一步之前写进世界并锁住；
 * 数量、篇幅这类要求交给模型；每一步还能另选模型、另写附加要求。
 */

const StepIdEnum = z.enum(GENESIS_STEPS.map((s) => s.id) as [GenesisStepId, ...GenesisStepId[]]);

/** 某一步用的模型（和职责路由的写法一样）。 */
export const StepRoute = z.object({
  endpointId: z.string(),
  model: z.string(),
  temperature: z.number().min(0).max(2).optional(),
  maxTokens: z.number().int().positive().optional(),
});
export type StepRoute = z.infer<typeof StepRoute>;

const text = z.string().optional();

/** 指定的角色：可以只写名字和一句话，也可以写全；没写的 AI 补。 */
export const DesignatedCharacter = z.object({
  name: z.string().default(''),
  role: CharacterRole.optional(),
  gender: text,
  age: text,
  summary: text,
  appearance: text,
  speech: text,
  background: text,
  goals: text,
});
export type DesignatedCharacter = z.infer<typeof DesignatedCharacter>;

export const DesignatedLocation = z.object({
  name: z.string().default(''),
  description: text,
});
export type DesignatedLocation = z.infer<typeof DesignatedLocation>;

export const GenesisOptions = z.object({
  /** 新建世界页上填的世界名（填了就锁住）。 */
  title: text,
  brief: z
    .object({
      genre: text,
      tone: text,
      era: text,
      /** 主题，用顿号或逗号隔开。 */
      themes: text,
      rating: z.enum(['all', 'teen', 'mature']).optional(),
      length: z.enum(['short', 'medium', 'long', 'endless']).optional(),
      defaultMode: PlayMode.optional(),
      pov: z.enum(['first', 'second', 'third']).optional(),
      prose: text,
      /** 文风例句，一行一句。 */
      samples: text,
      art: text,
      /** 画风的反向提示词（风格预设会填）。 */
      artNegative: text,
      music: text,
    })
    .partial()
    .default({}),
  worldview: z
    .object({
      length: z.enum(['short', 'medium', 'long']).optional(),
      /** 必须写进去的设定。 */
      must: text,
    })
    .default({}),
  cast: z
    .object({
      /** 除主角外的角色数量（指定的角色算在内）。 */
      count: z.number().int().min(0).max(12).optional(),
      /** fixed：有主角（玩家扮演）；none：没有固定主角（给观察模式用）。 */
      protagonist: z.enum(['fixed', 'none']).optional(),
      protagonistName: text,
      protagonistGender: text,
      protagonistDescription: text,
      characters: z.array(DesignatedCharacter).default([]),
    })
    .default({ characters: [] }),
  locations: z
    .object({
      count: z.number().int().min(1).max(12).optional(),
      locations: z.array(DesignatedLocation).default([]),
    })
    .default({ locations: [] }),
  plot: z
    .object({
      scenes: z.number().int().min(3).max(40).optional(),
      chapters: z.number().int().min(1).max(10).optional(),
      control: z.enum(['sandbox', 'guided', 'linear']).optional(),
      endings: z.number().int().min(1).max(8).optional(),
      hiddenEnding: z.boolean().optional(),
      badEnding: z.boolean().optional(),
      /** 岔路多少。 */
      branching: z.enum(['few', 'some', 'many']).optional(),
      /** 用不用数值；不用的话也没有检定。 */
      variables: z.boolean().optional(),
      /** 想要的数值，比如"好感度、理智"。 */
      variableHints: text,
      checks: z.boolean().optional(),
    })
    .default({}),
  lore: z
    .object({
      count: z.number().int().min(0).max(40).optional(),
      /** 必须有的条目。 */
      must: text,
    })
    .default({}),
  opening: z
    .object({
      /** 开场地点（地点名）。 */
      location: text,
      /** 在场角色（角色名）。 */
      present: z.array(z.string()).optional(),
      /** 开场要发生什么。 */
      what: text,
    })
    .default({}),
  /** 每一步用哪个模型；不给用「创世」职责（再退回设置里每一步的默认）。 */
  models: z.partialRecord(StepIdEnum, StepRoute).default({}),
  /** 每一步的附加要求，原样交给模型。 */
  notes: z.partialRecord(StepIdEnum, z.string()).default({}),
  /** 对整个世界的其他要求（每一步都带上）。 */
  extra: text,
});
export type GenesisOptions = z.infer<typeof GenesisOptions>;
/** 界面上填的样子（都可以不写）。 */
export type GenesisOptionsInput = z.input<typeof GenesisOptions>;

/**
 * 读 world.json 里的 `genesis.options`：M5 之前是一层（characterCount、protagonistName、protagonistDescription、rating、notes），
 * 现在按步骤分组。认不出的字段丢掉，格式不对的整组丢掉（不让一个坏字段把整个世界读不出来）。
 */
export function migrateGenesisOptions(raw: unknown): GenesisOptions {
  const o = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v : undefined);
  const grouped: Record<string, unknown> = { ...o };
  // 现在的 notes 是按步骤的表；旧的 notes 是一句话
  const legacy =
    'characterCount' in o || 'protagonistName' in o || 'protagonistDescription' in o || 'rating' in o || typeof o.notes === 'string';
  if (legacy && !('cast' in o) && !('brief' in o)) {
    grouped.cast = {
      ...(typeof o.characterCount === 'number' ? { count: o.characterCount } : {}),
      ...(str(o.protagonistName) ? { protagonistName: o.protagonistName } : {}),
      ...(str(o.protagonistDescription) ? { protagonistDescription: o.protagonistDescription } : {}),
      characters: [],
    };
    grouped.brief = typeof o.rating === 'string' ? { rating: o.rating } : {};
    if (str(o.notes)) grouped.extra = o.notes;
    for (const k of ['characterCount', 'protagonistName', 'protagonistDescription', 'rating']) delete grouped[k];
    if (typeof o.notes === 'string') delete grouped.notes;
  }
  // 一组一组地读，坏的那组用默认值
  const out: Record<string, unknown> = {};
  const shape = GenesisOptions.shape;
  for (const key of Object.keys(shape) as (keyof typeof shape)[]) {
    if (grouped[key] === undefined) continue;
    const r = shape[key].safeParse(grouped[key]);
    if (r.success) out[key] = r.data;
  }
  return GenesisOptions.parse(out);
}

/** 向导的停靠点（20.3）：在哪几步生成完停下来给你看。角色和地点一起看，设定集和开场一起看；「原作」只有同人世界有。 */
export const WIZARD_STOPS = [
  { id: 'canon', name: '原作', steps: ['canon'] },
  { id: 'brief', name: '简报', steps: ['brief'] },
  { id: 'worldview', name: '世界观', steps: ['worldview'] },
  { id: 'castLocations', name: '角色和地点', steps: ['cast', 'locations'] },
  { id: 'plot', name: '剧情图', steps: ['plot'] },
  { id: 'loreOpening', name: '设定集和开场', steps: ['lore', 'opening'] },
] as const satisfies readonly { id: string; name: string; steps: readonly GenesisStepId[] }[];
export type WizardStopId = (typeof WIZARD_STOPS)[number]['id'];
export const WizardStopId = z.enum(WIZARD_STOPS.map((s) => s.id) as [WizardStopId, ...WizardStopId[]]);

/** 这几个停靠点包含哪些步骤。 */
export function stopSteps(stops: readonly WizardStopId[]): Set<GenesisStepId> {
  return new Set(WIZARD_STOPS.filter((s) => stops.includes(s.id)).flatMap((s) => [...s.steps]));
}

export const GenesisMode = z.enum(['oneClick', 'wizard', 'manual']);
export type GenesisMode = z.infer<typeof GenesisMode>;

/** 创世的全局设置（20.11"创世"）。 */
export const GenesisSettings = z.object({
  /** 新建世界时默认的创建方式。 */
  mode: GenesisMode.default('oneClick'),
  /** 向导在哪几步停。 */
  stops: z.array(WizardStopId).default(WIZARD_STOPS.map((s) => s.id)),
  /** 向导里素材什么时候开始画：confirm 这一步点了「继续」以后；immediate 写完就画。 */
  wizardAssets: z.enum(['confirm', 'immediate']).default('confirm'),
  /** "更多世界选项"的默认值（新建世界页一打开就填好）。 */
  defaults: z.unknown().optional(),
  /** 每一步默认用哪个模型（世界里没选的时候）；都没有就用「创世」职责。 */
  models: z.partialRecord(StepIdEnum, StepRoute).default({}),
  /** 每一步默认的附加要求（世界里另写了就用世界的）。 */
  notes: z.partialRecord(StepIdEnum, z.string()).default({}),
});
export type GenesisSettings = z.infer<typeof GenesisSettings>;
