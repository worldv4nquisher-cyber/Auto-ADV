import type { ChatMessage } from '@auto-adv/providers';
import type { Character, StorySettings } from '@auto-adv/schema';
import { z } from 'zod';
import type {
  MeanwhileInfo,
  OffscreenEntry,
  OffscreenHook,
  OffscreenRecord,
  OffscreenState,
  OffscreenView,
  PlayEvent,
  SceneState,
  Segment,
} from '../api.ts';
import { bool, list, required, text } from '../genesis/specs.ts';
import type { JsonSpec } from '../llm/structured.ts';
import { clip, matchByName, renderBrief, renderCharacter, renderLocation, renderProse } from '../world/render.ts';
import type { WorldData } from '../world/store.ts';
import { transcriptOf } from './context.ts';
import type { StoryState } from './state.ts';

/**
 * 离屏世界模拟（25.3）：不在场的主要角色每隔几拍在后台"过一段日子"。
 * 推演结果记成挂在路径事件上的记录（和前情提要一样，OffscreenRecord），故事状态从路径上的记录折叠出来，
 * 所以回退、换分支、重抽以后自动跟着路径走。这里都是纯函数：挑谁推演、提示词、引擎裁决、折叠、给导演和演员的几段话。
 */

/** 找上门的事到期以后再等几拍，还没发生就当作过去了。 */
export const HOOK_GRACE = 12;
/** 找上门的事最多几拍以后。 */
const HOOK_MAX_BEATS = 20;
/** 每个人最多记几条新知道的事、几条关系变化。 */
const MAX_LEARNED = 3;
const MAX_RELATIONS = 2;
/** 给角色自己看的离屏经历最多几条。 */
const MAX_EXPERIENCES = 4;

const isMain = (c: Pick<Character, 'role'>) => c.role !== 'npc';

/** 路径上演了几拍：AI 演的拍（观察模式的一拍、剧情 ADV 里 AI 演出的一拍、自由对话的一次回复）。 */
export const beatsOf = (path: readonly PlayEvent[]) => path.reduce((n, e) => n + (e.kind === 'ai' ? 1 : 0), 0);

// ───────────── 折叠 ─────────────

export interface OffscreenFold {
  /** 路径上演到第几拍。 */
  beat: number;
  /** 路径上的推演记录，按路径顺序。 */
  records: OffscreenRecord[];
  /** 每个推演过的角色最新的离屏状态（不管现在在不在场）。 */
  states: Map<string, OffscreenState>;
  /** 每个角色每次推演的经历。 */
  log: Map<string, { beat: number; did: string; learned: string[] }[]>;
  /** 每个角色在哪几拍在场（0 是开场）。 */
  seen: Map<string, Set<number>>;
  world: { beat: number; time: string | null; text: string }[];
  /** 离屏时死去或者永久离开的（设置里打开了重大变化才会有）。 */
  gone: Set<string>;
}

/** 每个角色在哪几拍在场：开场、换场景算第 0 拍或者下一拍之前；AI 演的拍上记着场景时用它。 */
function presence(path: readonly PlayEvent[]): { beat: number; seen: Map<string, Set<number>> } {
  const seen = new Map<string, Set<number>>();
  const mark = (id: string, b: number) => {
    let s = seen.get(id);
    if (!s) seen.set(id, (s = new Set()));
    s.add(b);
  };
  let beat = 0;
  let scene: SceneState = { locationId: null, presentCharacterIds: [] };
  for (const e of path) {
    if (e.kind === 'meanwhile') continue;
    if (e.scene) scene = e.scene;
    if (e.kind === 'ai') beat += 1;
    for (const id of scene.presentCharacterIds) mark(id, beat);
    if (e.kind === 'player' && e.characterId) mark(e.characterId, beat);
  }
  return { beat, seen };
}

/** 路径上的推演记录（按路径顺序；同一个事件上的按时间）。 */
export function recordsOnPath(path: readonly PlayEvent[], records: readonly OffscreenRecord[]): OffscreenRecord[] {
  const at = new Map(path.map((e, i) => [e.id, i]));
  return records
    .filter((r) => at.has(r.eventId))
    .sort((a, b) => (at.get(a.eventId) ?? 0) - (at.get(b.eventId) ?? 0) || a.createdAt - b.createdAt);
}

export function foldOffscreen(path: readonly PlayEvent[], records: readonly OffscreenRecord[]): OffscreenFold {
  const { beat, seen } = presence(path);
  const recs = recordsOnPath(path, records);
  const states = new Map<string, OffscreenState>();
  const log = new Map<string, { beat: number; did: string; learned: string[] }[]>();
  const hooks = new Map<string, { hook: OffscreenHook; at: number }>();
  const world: OffscreenFold['world'] = [];
  const gone = new Set<string>();
  for (const r of recs) {
    if (r.world.trim()) world.push({ beat: r.beat, time: r.time, text: r.world.trim() });
    for (const e of r.entries) {
      const prev = states.get(e.characterId);
      states.set(e.characterId, {
        characterId: e.characterId,
        locationId: e.locationId,
        where: e.where,
        did: e.did || prev?.did || '',
        mood: e.mood || prev?.mood || '',
        condition: e.condition,
        goal: e.goal || prev?.goal || '',
        beat: r.beat,
        hook: null,
        ...(e.major ? { major: true } : {}),
      });
      if (e.major) gone.add(e.characterId);
      const l = log.get(e.characterId) ?? [];
      if (e.did || e.learned.length) l.push({ beat: r.beat, did: e.did, learned: e.learned });
      log.set(e.characterId, l);
      if (e.hook) hooks.set(e.characterId, { hook: e.hook, at: r.beat });
    }
  }
  for (const [id, { hook, at }] of hooks) {
    const st = states.get(id);
    if (!st) continue;
    // 他回到场上了（找上门的事多半就是他自己来了），或者到期很久了：当作过去了
    const back = [...(seen.get(id) ?? [])].some((b) => b > at);
    if (back || beat > hook.dueBeat + HOOK_GRACE) continue;
    st.hook = { ...hook, due: beat >= hook.dueBeat };
  }
  return { beat, records: recs, states, log, seen, world, gone };
}

/**
 * 这个角色这次离开舞台期间的离屏经历：现在在场的，是上一次离开到这次回来之间的；不在场的，是离开以后的。
 * 给演员和合演的写手用（他回到场上时记得自己干了什么）。
 */
export function experiencesOf(fold: OffscreenFold, characterId: string, presentNow: boolean): string[] {
  const seen = fold.seen.get(characterId) ?? new Set<number>();
  let from = -1;
  let to = Number.POSITIVE_INFINITY;
  if (presentNow) {
    // 这一段连续在场是从第几拍开始的
    let s = fold.beat;
    while (s > 0 && seen.has(s - 1)) s -= 1;
    to = s;
    for (let b = s - 1; b >= 0; b--) {
      if (seen.has(b)) {
        from = b;
        break;
      }
    }
    if (from < 0 && to === 0) return [];
  } else {
    from = Math.max(-1, ...[...seen]);
  }
  return (fold.log.get(characterId) ?? [])
    .filter((x) => x.beat >= from && x.beat < to)
    .slice(-MAX_EXPERIENCES)
    .flatMap((x) => [x.did, ...x.learned.map((l) => `知道了：${l}`)])
    .filter(Boolean);
}

/** 在 (from, to] 这几拍之间的推演里，每个角色自己的离屏经历（整理角色记忆时用）。 */
export function experiencesBetween(fold: OffscreenFold, from: number, to: number): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const [id, l] of fold.log) {
    const items = l.filter((x) => x.beat > from && x.beat <= to).flatMap((x) => [x.did, ...x.learned.map((s) => `知道了：${s}`)]);
    if (items.filter(Boolean).length) out[id] = items.filter(Boolean);
  }
  return out;
}

// ───────────── 什么时候推演 ─────────────

const CN_DIGITS: Record<string, number> = { 零: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 十: 10 };

function cnNumber(s: string): number | null {
  if (/^\d+$/.test(s)) return Number(s);
  if (!s || [...s].some((ch) => !(ch in CN_DIGITS))) return null;
  // 十、十二、二十、二十三
  const i = s.indexOf('十');
  if (i < 0) return CN_DIGITS[s] ?? null;
  const tens = i === 0 ? 1 : (CN_DIGITS[s.slice(0, i)] ?? 0);
  const ones = i === s.length - 1 ? 0 : (CN_DIGITS[s.slice(i + 1)] ?? 0);
  return tens * 10 + ones;
}

const dayOf = (t: string): number | null => {
  const m = /第\s*([\d零一二两三四五六七八九十]+)\s*[天日]/.exec(t);
  return m ? cnNumber(m[1] as string) : null;
};

const JUMP =
  /(第二天|次日|翌日|隔天|隔日|翌晨|[\d一二两三四五六七八九十几数半]+\s*(?:个)?(?:天|日|周|星期|礼拜|月|年)(?:之?后|以后|过去了)|过了[\d一二两三四五六七八九十几数半]+\s*(?:个)?(?:天|日|周|星期|礼拜|月|年))/;

/** 故事时间是不是往前跳了（第二天、三天后、"第 1 天" → "第 2 天"）。 */
export function isTimeSkip(prev: string | null | undefined, next: string | null | undefined): boolean {
  const n = next?.trim() ?? '';
  const p = prev?.trim() ?? '';
  if (!n || n === p) return false;
  const dn = dayOf(n);
  const dp = dayOf(p);
  if (dn !== null && dp !== null) return dn > dp;
  return JUMP.test(n);
}

export type OffscreenMode = 'observer' | 'adv' | 'chat';

export function offscreenEnabled(story: StorySettings | undefined, mode: OffscreenMode): boolean {
  if (!story) return mode !== 'chat';
  return mode === 'observer' ? story.offscreenObserver : mode === 'adv' ? story.offscreenAdv : story.offscreenChat;
}

/** 这一拍之后该不该推演：离上一次够了拍数，或者故事时间刚往前跳了。同一拍只推演一次。 */
export function offscreenDue(path: readonly PlayEvent[], fold: OffscreenFold, story: Pick<StorySettings, 'offscreenEvery' | 'offscreenOnTimeSkip'>): boolean {
  if (fold.beat <= 0) return false;
  const last = fold.records.at(-1)?.beat ?? 0;
  if (fold.records.length && last >= fold.beat) return false;
  if (fold.beat - last >= story.offscreenEvery) return true;
  if (!story.offscreenOnTimeSkip) return false;
  const beats = path.filter((e) => e.kind === 'ai');
  const now = beats.at(-1)?.beat?.time;
  if (!now) return false;
  let before: string | null = null;
  for (let i = beats.length - 2; i >= 0; i--) {
    const t = beats[i]?.beat?.time;
    if (t) {
      before = t;
      break;
    }
  }
  return isTimeSkip(before, now);
}

// ───────────── 挑谁推演 ─────────────

export interface PickInput {
  world: WorldData;
  path: readonly PlayEvent[];
  fold: OffscreenFold;
  scene: SceneState;
  protagonistId: string | null;
  /** 当前所在的幕的出场名单。 */
  sceneCast?: readonly string[];
  max: number;
}

/**
 * 挑这一次推演谁：不在场的主要角色，按和当前剧情的关系排（这一幕的出场名单里有他、最近被提到、和在场的人有关系、出场次数多）。
 * 主要角色不够时，出场过两拍以上的配角也可以排在后面。主角永远在场，不推演；离屏时死去或者永久离开的不再推演。
 */
export function pickOffscreen(p: PickInput): Character[] {
  const present = new Set(p.scene.presentCharacterIds);
  const recent = p.path
    .slice(-12)
    .map((e) => [e.text ?? '', ...(e.segments ?? []).map((s) => s.text)].join('\n'))
    .join('\n');
  const score = (c: Character) => {
    let s = isMain(c) ? 100 : 0;
    if (p.sceneCast?.includes(c.id)) s += 30;
    if ([c.name, ...c.aliases].some((n) => n && recent.includes(n))) s += 20;
    const related = p.world.characters.filter(
      (o) => present.has(o.id) && (c.relationships.some((r) => r.to === o.id) || o.relationships.some((r) => r.to === c.id)),
    ).length;
    s += Math.min(related, 2) * 8;
    s += Math.min(p.fold.seen.get(c.id)?.size ?? 0, 10);
    return s;
  };
  return p.world.characters
    .filter((c) => c.id !== p.protagonistId && !present.has(c.id) && !p.fold.gone.has(c.id))
    .filter((c) => isMain(c) || (p.fold.seen.get(c.id)?.size ?? 0) >= 2)
    .map((c, i) => ({ c, i, s: score(c) }))
    .sort((a, b) => b.s - a.s || a.i - b.i)
    .slice(0, Math.max(0, p.max))
    .map((x) => x.c);
}

// ───────────── 推演的提示词 ─────────────

const Relation = z.object({ with: text, change: text, note: text });
const Hook = z.object({
  what: text,
  inBeats: z.coerce.number().catch(3).default(3),
  target: text.default(''),
  place: text.default(''),
});

export const OffscreenOut = z.object({
  characters: z
    .array(
      z.object({
        name: required,
        where: text.default(''),
        did: text.default(''),
        mood: text.default(''),
        condition: text.default(''),
        goal: text.default(''),
        relations: z.array(Relation).catch([]).default([]),
        learned: list,
        hook: Hook.nullable().catch(null).default(null),
        major: bool.default(false),
        show: bool.default(false),
      }),
    )
    .catch([])
    .default([]),
  world: text.default(''),
});
export type OffscreenOut = z.infer<typeof OffscreenOut>;

export const offscreenSpec: JsonSpec<OffscreenOut> = {
  name: 'offscreen_sim',
  schema: OffscreenOut,
  example: {
    characters: [
      {
        name: '角色名（只能是「要推演的角色」里的）',
        where: '地点表里的一个地点名；或者"在路上"、"不明"',
        did: '这段时间做了什么，一到三句',
        mood: '现在的心情，几个字',
        condition: '受伤、生病、疲惫之类；没有就空着',
        goal: '目标有没有进展，一句；没有变化就空着',
        relations: [{ with: '另一个角色的名字', change: '近了 或 远了', note: '为什么，一句' }],
        learned: ['新知道的事（只能是他在场或者合理得知的），没有就空数组'],
        hook: { what: '会找上门的事：一封信、一个传闻、他要去找谁……没有就整个写 null', inBeats: 3, target: '找谁（名字）', place: '或者在哪里等着（地点名）' },
        major: false,
        show: true,
      },
    ],
    world: '世界动态：天气、某个势力的动作、城里的传闻（一两句，可以空着）',
  },
};

export const OFFSCREEN_SYSTEM = `你负责推演一部持续上演的互动故事里"镜头外"的世界：主线在演的时候，不在场的人也在过自己的日子。
你要为每个指定的角色写出这段时间他在哪、做了什么、状态有什么变化，有没有什么事会找上门。
原则：
- 按每个人自己的目标、性格、处境行动，让他们的生活往前走一点；可以和主线有关，但不要抢主线的戏。
- 只能用「地点」里列出的地点名；"在路上"、"不明"也可以。不要写在主线所在的地点（在那里就该出场了）。
- 不能写主角在场的事，不能替主角做决定；不能完成剧情图上的要点，不能揭开主线的谜底。
- 角色只能知道他在场或者合理得知的事；别人的秘密不能直接"知道了"，要揭开只能写成会找上门的事（比如有人要来告诉他）。
- 关系只能变一点（近了一点或远了一点），一个人最多两条。
- 会找上门的事要具体：什么事、大约几拍以后（1～20）、找谁或者在哪里等。没有就写 null。
- show：这一段有画面、值得在主线中间插一小段给观众看时写 true，平淡的写 false。`;

export interface OffscreenPromptInput {
  world: WorldData;
  picked: Character[];
  protagonist: Character | null;
  state: StoryState;
  fold: OffscreenFold;
  /** 各角色视角的记忆（整理前情提要时写的）。 */
  knowledge: Record<string, string>;
  memory: string | null;
  recent: readonly PlayEvent[];
  /** 离屏可以有重大变化（死去、永久离开）。 */
  major: boolean;
}

export function offscreenPrompt(p: OffscreenPromptInput): { system: string; user: string } {
  const { world, state, fold } = p;
  const pName = p.protagonist?.name ?? '主角';
  const loc = world.locations.find((l) => l.id === state.scene.locationId);
  const present = world.characters.filter((c) => state.scene.presentCharacterIds.includes(c.id)).map((c) => c.name);
  const pickedIds = new Set(p.picked.map((c) => c.id));
  const others = world.characters.filter((c) => !pickedIds.has(c.id));
  const last = fold.records.at(-1);
  const plot = plotHints(world, state, p.picked);
  const blocks = p.picked.map((c) => {
    const st = fold.states.get(c.id);
    const prev = st
      ? [
          `上一次推演（第 ${st.beat} 拍）：在${st.locationId ? `「${world.locations.find((l) => l.id === st.locationId)?.name ?? st.where}」` : st.where || '不明'}；${st.did}`,
          st.mood && `心情：${st.mood}`,
          st.condition && `状态：${st.condition}`,
          st.hook && `还没发生的找上门的事：${st.hook.what}`,
        ]
          .filter(Boolean)
          .join('\n')
      : '（第一次推演）';
    const knows = p.knowledge[c.id] ? `他知道的事：${p.knowledge[c.id]}` : '';
    return [renderCharacter(c, 'full', 0), prev, knows].filter(Boolean).join('\n');
  });
  const user = [
    `# 世界\n${world.brief ? renderBrief(world.manifest, world.brief, null) : world.manifest.title}`,
    world.worldview.trim() ? `# 世界观（节选）\n${clip(world.worldview.trim(), 800)}` : '',
    `# 现在\n第 ${fold.beat} 拍${state.time ? `；故事时间：${state.time}` : ''}；主线在${loc ? `「${loc.name}」` : '某处'}，在场：${present.join('、') || '无'}；主角是${pName}（永远在主线里）`,
    `# 地点\n${world.locations.map((l) => renderLocation(l)).join('\n') || '（没有地点表）'}`,
    `# 要推演的角色\n${blocks.join('\n\n')}`,
    `# 其他角色（只用来写关系和找谁）\n${others.map((c) => renderCharacter(c, 'short')).join('\n') || '（无）'}`,
    plot ? `# 剧情图上和他们有关的（只做参考，不能替主线演掉）\n${plot}` : '',
    last?.world ? `# 上一次的世界动态\n${last.world}` : '',
    p.memory ? `# 主线的前情提要\n${clip(p.memory, 1200)}` : '',
    `# 主线最近发生的事\n${clip(transcriptOf(world, [...p.recent], pName), 2000) || '（刚刚开场）'}`,
    last?.rejected.length ? `# 上一次被驳回的部分（请避免）\n${last.rejected.map((r) => `- ${r}`).join('\n')}` : '',
    p.major ? '这个世界允许离屏的重大变化（死去、永久离开），真的发生了把 major 写成 true。' : '不能让角色死去或者永久离开（major 永远写 false）。',
    `请推演这 ${p.picked.length} 个角色从上一次到现在的离屏经历，每人一条，再写一两句世界动态。`,
  ];
  return { system: OFFSCREEN_SYSTEM, user: user.filter(Boolean).join('\n\n') };
}

/** 剧情图上和这几个人有关的：当前这一幕、后面还没演到的有他们出场的幕、还没回收的伏笔里提到他们的。 */
function plotHints(world: WorldData, state: StoryState, picked: Character[]): string {
  const plot = state.plot;
  if (!plot) return '';
  const ids = new Set(picked.map((c) => c.id));
  const nameOf = (id: string) => world.characters.find((c) => c.id === id)?.name ?? id;
  const lines: string[] = [];
  if (plot.scene) lines.push(`- 主线现在这一幕「${plot.scene.title || plot.scene.id}」：${plot.scene.what}`);
  const later = plot.graph.scenes
    .filter((s) => !plot.visited.includes(s.id) && s.cast.some((c) => ids.has(c)))
    .slice(0, 4)
    .map((s) => `- 后面的幕「${s.title || s.id}」（${s.cast.filter((c) => ids.has(c)).map(nameOf).join('、')}出场）：${s.what}`);
  lines.push(...later);
  const names = picked.flatMap((c) => [c.name, ...c.aliases]).filter(Boolean);
  const threads = plot.graph.threads
    .filter((t) => !(t.payoff && plot.visited.includes(t.payoff)) && names.some((n) => t.text.includes(n)))
    .slice(0, 4)
    .map((t) => `- 伏笔：${t.text}`);
  lines.push(...threads);
  return lines.join('\n');
}

// ───────────── 引擎裁决 ─────────────

export interface JudgeContext {
  world: WorldData;
  picked: Character[];
  protagonist: Character | null;
  scene: SceneState;
  beat: number;
  /** 离屏可以有重大变化（死去、永久离开）。 */
  major: boolean;
  /** 秘密的主人 → 已经知道这个秘密的角色（主线里揭开的）。 */
  reveals: Map<string, Set<string>>;
}

export interface Judged {
  entries: OffscreenEntry[];
  world: string;
  rejected: string[];
}

const VAGUE_PLACE = /路上|途中|不明|不知|外出|远处|远方|城外|附近|某处|别处|离开/;
const MAJOR =
  /去世|身亡|丧命|遇害|牺牲|被杀|自尽|死去|(?<![累饿烦吓笑热冷困气闷忙渴疼痛乐美])死了|永远离开|再也不会回来|一去不回|远走他乡|再也没有回来/;
const CLOSER = /近|好|亲|信任|缓和|升温|改善|和好|closer|\+/i;
const COLDER = /远|冷|疏|恶化|怀疑|紧张|降温|闹翻|翻脸|colder|-/i;

const bigrams = (s: string) => {
  const t = [...s.replace(/[\s\p{P}\p{S}]/gu, '')];
  const out = new Set<string>();
  for (let i = 0; i < t.length - 1; i++) out.add(`${t[i]}${t[i + 1]}`);
  return out;
};

/** 一段文字是不是说出了这个秘密：秘密里的两字组合有六成以上出现在这段文字里。 */
export function leaksSecret(textIn: string, secret: string): boolean {
  const s = bigrams(secret);
  if (s.size < 4) return false;
  const t = bigrams(textIn);
  let hit = 0;
  for (const b of s) if (t.has(b)) hit += 1;
  return hit / s.size >= 0.6;
}

function knowsSecret(me: Character, owner: Character, knownBy: 'public' | string[], reveals: Map<string, Set<string>>): boolean {
  if (me.id === owner.id || knownBy === 'public') return true;
  if (knownBy.includes(me.id)) return true;
  return reveals.get(owner.id)?.has(me.id) ?? false;
}

/** 校验推演结果（第 2 节第 4 条，25.3"引擎裁决"）：不合法的部分丢掉，理由记下来，下一次推演时反馈给模型。 */
export function judgeOffscreen(out: OffscreenOut, ctx: JudgeContext): Judged {
  const { world } = ctx;
  const rejected: string[] = [];
  const entries: OffscreenEntry[] = [];
  const done = new Set<string>();
  const pNames = ctx.protagonist ? [ctx.protagonist.name, ...ctx.protagonist.aliases].filter(Boolean) : [];
  for (const raw of out.characters) {
    const me = matchByName(raw.name, ctx.picked);
    if (!me) {
      rejected.push(`「${raw.name}」不是这一次要推演的角色`);
      continue;
    }
    if (done.has(me.id)) continue;
    done.add(me.id);
    const did = clip(raw.did.trim(), 200);
    const all = [did, raw.condition, raw.where, raw.goal].join('\n');
    // 主角永远在主线里：离屏的事不能有他
    if (pNames.some((n) => did.includes(n)) || /主角/.test(did)) {
      rejected.push(`${me.name}：离屏的事里不能有主角在场（${clip(did, 40)}）`);
      continue;
    }
    const major = raw.major || MAJOR.test(all);
    if (major && !ctx.major) {
      rejected.push(`${me.name}：离屏不能让角色死去或者永久离开（设置里没打开"离屏可以有重大变化"）`);
      continue;
    }
    // 别人的秘密：只能通过找上门的事揭开
    const leaked = (s: string) =>
      world.characters.some(
        (o) => o.id !== me.id && o.secrets.some((sec) => !knowsSecret(me, o, sec.knownBy, ctx.reveals) && leaksSecret(s, sec.text)),
      );
    if (did && leaked(did)) {
      rejected.push(`${me.name}：不能就这样知道别人的秘密（秘密只能通过找上门的事揭开）`);
      continue;
    }
    // 地点：地点表里的，或者"在路上""不明"；不能在主线所在的地方
    let locationId: string | null = null;
    let where = raw.where.trim();
    const loc = where ? matchByName(where, world.locations) : undefined;
    if (loc && loc.id === ctx.scene.locationId) {
      rejected.push(`${me.name}：不能在主线所在的「${loc.name}」（在那里就该出场了），记成不明`);
      where = '不明';
    } else if (loc) {
      locationId = loc.id;
      where = loc.name;
    } else if (where && !VAGUE_PLACE.test(where)) {
      rejected.push(`${me.name}：「${clip(where, 20)}」不是地点表里的地点，记成不明`);
      where = '不明';
    } else if (!where) {
      where = '不明';
    }
    const learned: string[] = [];
    for (const l of raw.learned.map((x) => clip(x.trim(), 100)).filter(Boolean)) {
      if (learned.length >= MAX_LEARNED) break;
      if (leaked(l)) {
        rejected.push(`${me.name}：不能就这样知道别人的秘密（${clip(l, 30)}）`);
        continue;
      }
      learned.push(l);
    }
    const relations: OffscreenEntry['relations'] = [];
    for (const r of raw.relations) {
      if (relations.length >= MAX_RELATIONS) break;
      const o = r.with.trim() ? matchByName(r.with, world.characters) : undefined;
      if (!o || o.id === me.id || relations.some((x) => x.characterId === o.id)) continue;
      const change = CLOSER.test(r.change) ? 'closer' : COLDER.test(r.change) ? 'colder' : null;
      if (!change) continue;
      relations.push({ characterId: o.id, change, note: clip(r.note.trim(), 60) });
    }
    let hook: OffscreenHook | null = null;
    if (raw.hook?.what.trim()) {
      const inBeats = Math.max(1, Math.min(HOOK_MAX_BEATS, Math.round(Number.isFinite(raw.hook.inBeats) ? raw.hook.inBeats : 3)));
      const target = raw.hook.target.trim() ? matchByName(raw.hook.target, world.characters) : undefined;
      const place = raw.hook.place.trim() ? matchByName(raw.hook.place, world.locations) : undefined;
      hook = {
        what: clip(raw.hook.what.trim(), 120),
        dueBeat: ctx.beat + inBeats,
        targetId: target && target.id !== me.id ? target.id : null,
        locationId: place?.id ?? null,
      };
    }
    if (!did && !learned.length && !hook) {
      rejected.push(`${me.name}：没写这段时间做了什么`);
      continue;
    }
    entries.push({
      characterId: me.id,
      locationId,
      where,
      did,
      mood: clip(raw.mood.trim(), 20),
      condition: clip(raw.condition.trim(), 40),
      goal: clip(raw.goal.trim(), 80),
      relations,
      learned,
      hook,
      show: raw.show && !!did,
      ...(major ? { major: true } : {}),
    });
  }
  return { entries, world: clip(out.world.trim(), 200), rejected };
}

// ───────────── 用上：导演、演员、记忆 ─────────────

const placeOf = (world: WorldData, st: { locationId: string | null; where: string }) =>
  st.locationId ? `「${world.locations.find((l) => l.id === st.locationId)?.name ?? st.where}」` : st.where || '不明';

/** 导演提示词里的「与此同时」：不在场的人在哪、在做什么，有哪些事快要找上门了。 */
export function meanwhileSection(world: WorldData, fold: OffscreenFold, scene: SceneState): string {
  const present = new Set(scene.presentCharacterIds);
  const lines: string[] = [];
  for (const st of fold.states.values()) {
    if (present.has(st.characterId)) continue;
    const c = world.characters.find((x) => x.id === st.characterId);
    if (!c) continue;
    const head = st.major
      ? `- ${c.name}：${st.did}（已经离开故事，不能再登场）`
      : `- ${c.name}：在${placeOf(world, st)}；${st.did}${st.mood ? `；心情：${st.mood}` : ''}${st.condition ? `；${st.condition}` : ''}`;
    lines.push(head);
    if (st.hook && !st.major) {
      const who = st.hook.targetId ? world.characters.find((x) => x.id === st.hook?.targetId)?.name : null;
      const where = st.hook.locationId ? world.locations.find((l) => l.id === st.hook?.locationId)?.name : null;
      const tail = st.hook.due ? '到期了，这一拍可以让它发生' : `还有 ${st.hook.dueBeat - fold.beat} 拍`;
      lines.push(`  会找上门的事：${st.hook.what}${who ? `（找${who}）` : ''}${where ? `（在「${where}」）` : ''}——${tail}`);
    }
  }
  const w = fold.world.at(-1);
  if (!lines.length && !w) return '';
  return [
    '# 与此同时（不在场的人，只有导演知道）',
    ...lines,
    w ? `世界动态：${w.text}` : '',
    '安排谁登场要和他在哪对得上：在别处的人要登场，先交代他是怎么来的。到期的事可以安排它发生，不强制。',
  ]
    .filter(Boolean)
    .join('\n');
}

/** 这一拍新登场的人上一次离屏在很远的地方（不是这里、也不和这里相连）：记一句提醒，下一拍反馈给导演。 */
export function arrivalNotes(world: WorldData, fold: OffscreenFold, before: SceneState, after: SceneState): string[] {
  const here = after.locationId;
  if (!here) return [];
  const loc = world.locations.find((l) => l.id === here);
  const notes: string[] = [];
  for (const id of after.presentCharacterIds) {
    if (before.presentCharacterIds.includes(id)) continue;
    const st = fold.states.get(id);
    if (!st?.locationId || st.locationId === here) continue;
    // 推演之后已经回过场上：位置以主线为准
    if ([...(fold.seen.get(id) ?? [])].some((b) => b > st.beat)) continue;
    const there = world.locations.find((l) => l.id === st.locationId);
    if (!there) continue;
    if (there.connections.includes(here) || loc?.connections.includes(there.id)) continue;
    const name = world.characters.find((c) => c.id === id)?.name ?? id;
    notes.push(`${name}离屏时在「${there.name}」，这一拍突然出现在「${loc?.name ?? here}」：下一拍交代一下他是怎么过来的`);
  }
  return notes;
}

/** 给演员和合演的写手：在场的人这次离开舞台期间自己做了什么（只有他自己知道）。 */
export function returningSection(world: WorldData, fold: OffscreenFold, presentIds: readonly string[]): string {
  const lines: string[] = [];
  for (const id of presentIds) {
    const items = experiencesOf(fold, id, true);
    if (!items.length) continue;
    const name = world.characters.find((c) => c.id === id)?.name ?? id;
    lines.push(`- ${name}：${items.join('；')}`);
  }
  return lines.length ? `# 刚回到场上的人不在场时做了什么（只有他自己知道，可以由他自己说出来）\n${lines.join('\n')}` : '';
}

// ───────────── 「与此同时」插叙 ─────────────

/**
 * 观察模式该不该插一段「与此同时」：离上一段（或开场）够了拍数，最近一次推演里有标了值得一看、还没演过、现在不在场的人。
 * 只看最近一次推演，免得插叙的是很久以前的事。
 */
export function pickMeanwhile(
  path: readonly PlayEvent[],
  fold: OffscreenFold,
  opts: { every: number; present: readonly string[] },
): { record: OffscreenRecord; entry: OffscreenEntry } | null {
  let beat = 0;
  let lastAt = 0;
  const shown = new Set<string>();
  for (const e of path) {
    if (e.kind === 'ai') beat += 1;
    if (e.kind === 'meanwhile' && e.meanwhile) {
      lastAt = beat;
      shown.add(`${e.meanwhile.recordId}:${e.meanwhile.characterId}`);
    }
  }
  if (beat - lastAt < opts.every) return null;
  const record = fold.records.at(-1);
  if (!record) return null;
  const entry = record.entries.find(
    (x) => x.show && x.did && !x.major && !opts.present.includes(x.characterId) && !shown.has(`${record.id}:${x.characterId}`),
  );
  return entry ? { record, entry } : null;
}

export function meanwhileMessages(world: WorldData, record: OffscreenRecord, entry: OffscreenEntry): ChatMessage[] {
  const me = world.characters.find((c) => c.id === entry.characterId);
  const loc = world.locations.find((l) => l.id === entry.locationId);
  const prose = renderProse(world);
  const system = `你是互动故事的旁白。主线演到一半，镜头切到不在场的${me?.name ?? '某人'}，写一小段「与此同时」。
- 2～4 句，第三人称，有画面：地方、动作、神态。可以有他一句自言自语，写成「${me?.name ?? '名字'}：台词」单独一行。
- 只写他自己，不写主线里的人；不揭开任何秘密，不替主线做决定。
- ${prose ? '照下面「文风」一节写' : '文风：简洁、有画面感'}
- 只输出正文，不要标题和说明。${prose ? `\n\n${prose}` : ''}`;
  const user = [
    me ? `［人物］\n${renderCharacter(me, 'short')}` : '',
    `［地点］${loc ? `${loc.name}：${loc.description}` : entry.where || '不明'}${record.time ? `\n［时间］${record.time}` : ''}`,
    `［他这段时间做了什么］${entry.did}`,
    entry.mood ? `［心情］${entry.mood}` : '',
    entry.condition ? `［状态］${entry.condition}` : '',
    record.world ? `［世界动态］${record.world}` : '',
    '请写这一段「与此同时」。',
  ];
  return [
    { role: 'system', content: system },
    { role: 'user', content: user.filter(Boolean).join('\n\n') },
  ];
}

/** 插叙的正文切成段落：旁白；"名字：台词"且名字是他的，算他的台词。 */
export function meanwhileSegments(raw: string, me: Character | undefined): Segment[] {
  return raw
    .split(/\n+/)
    .map((t) => t.trim())
    .filter(Boolean)
    .slice(0, 6)
    .map((line): Segment => {
      const m = /^([^：:「」\s]{1,12})[：:]\s*(.+)$/.exec(line);
      if (me && m && matchByName(m[1] as string, [me])) {
        return { kind: 'line', characterId: me.id, name: me.name, text: (m[2] as string).replace(/^「(.*)」$/, '$1') };
      }
      return { kind: 'narration', text: line };
    });
}

export function meanwhileInfo(record: OffscreenRecord, entry: OffscreenEntry): MeanwhileInfo {
  return { recordId: record.id, characterId: entry.characterId, locationId: entry.locationId };
}

// ───────────── 给界面的「世界动态」 ─────────────

export function offscreenView(world: WorldData, fold: OffscreenFold, present: readonly string[], upTo: string | null): OffscreenView {
  const characters = [...fold.states.values()]
    .filter((s) => !present.includes(s.characterId) && world.characters.some((c) => c.id === s.characterId))
    .sort((a, b) => b.beat - a.beat);
  return { characters, world: fold.world.slice(-8), runs: fold.records.length, upTo };
}
