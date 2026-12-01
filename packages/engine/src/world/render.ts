import type { Character, Location, StorySettings, StyleGuide, WorldBrief, WorldManifest } from '@auto-adv/schema';

/** 把世界内容渲染成给模型看的文本。创世和游玩共用。 */

const RATING_TEXT: Record<WorldBrief['rating'], string> = {
  all: '全年龄：不写血腥、暴力细节和性内容',
  teen: '青少年向：可以有冒险、轻度暴力和情感纠葛，不写露骨内容',
  mature: '成人向：可以写黑暗、暴力题材，但要服务于故事',
};

export function ratingText(rating: WorldBrief['rating']): string {
  return RATING_TEXT[rating];
}

/** 自由对话和开场的旁白用哪个人称指代主角（风格里的「叙述人称」）。 */
export function povText(style: StyleGuide | null | undefined, name: string): string {
  switch (style?.prose.pov) {
    case 'first':
      return `用第一人称「我」指代${name}（旁白是${name}的视角）`;
    case 'third':
      return `用第三人称，直接写${name}的名字`;
    default:
      return `用第二人称「你」指代${name}`;
  }
}

/** 文本截断到 max 个字，超出时在末尾标注。 */
export function clip(text: string, max: number): string {
  const chars = [...text];
  return chars.length <= max ? text : `${chars.slice(0, max).join('')}……（后略）`;
}

export function renderBrief(m: WorldManifest, b: WorldBrief, style?: StyleGuide | null): string {
  const lines = [
    `标题：${m.title}`,
    `一句话简介：${b.logline || m.logline}`,
    `题材：${b.genre}`,
    b.tone && `基调：${b.tone}`,
    b.era && `时代：${b.era}`,
    b.themes.length ? `主题：${b.themes.join('、')}` : '',
    `内容分级：${ratingText(b.rating)}`,
    style?.prose.description && `文风：${style.prose.description}`,
  ];
  return lines.filter(Boolean).join('\n');
}

/** 演出时每个角色带几句台词例句（23.6，设置里改；测试里手拼的世界没有 story，用默认值）。 */
export function speechExamplesOf(world: { story?: StorySettings | undefined }): number {
  return world.story?.speechExamples ?? 5;
}

/**
 * 演出用的「文风」一节（23.6）：文风说明加几段例段（设置里改段数，0 就是只给说明）。
 * 放在提示词的稳定部分，能命中前缀缓存；例段取前几段，每次一样。没有说明也没有例段时返回空字符串。
 */
export function renderProse(world: { style: StyleGuide | null; story?: StorySettings | undefined }): string {
  const desc = world.style?.prose.description.trim() ?? '';
  const n = world.story?.proseSamples ?? 2;
  const samples = n > 0 ? (world.style?.prose.samples ?? []).map((x) => x.trim()).filter(Boolean).slice(0, n) : [];
  if (!desc && !samples.length) return '';
  return [
    '# 文风',
    desc,
    samples.length
      ? `下面是例段。学它的写法（句式、节奏、描写的侧重、对话怎么写），不要照抄内容，也不要搬用里面的人名、地名和情节：\n${samples.map((x, i) => `〔例 ${i + 1}〕\n${clip(x, 800)}`).join('\n\n')}`
      : '',
  ]
    .filter(Boolean)
    .join('\n');
}

/** examples：带几句台词例句（不给就全带）。 */
export function renderCharacter(c: Character, detail: 'full' | 'short' = 'full', examples?: number): string {
  const head = [c.name, c.aliases.length ? `（又名${c.aliases.join('、')}）` : '', c.gender && ` ${c.gender}`, c.age && ` ${c.age}`]
    .filter(Boolean)
    .join('');
  if (detail === 'short') return `- ${head}：${c.summary}`;
  const p = c.personality;
  const lines = [
    `## ${head}`,
    c.summary,
    c.appearance.text && `外貌：${c.appearance.text}`,
    p.traits.length ? `性格：${p.traits.join('、')}` : '',
    p.values.length ? `看重：${p.values.join('、')}` : '',
    p.fears.length ? `害怕：${p.fears.join('、')}` : '',
    c.speech.style && `说话方式：${c.speech.style}`,
    speechLine(c.speech.examples, examples),
    c.background && `经历：${c.background}`,
    c.goals.length ? `目标：${c.goals.map((g) => g.text).join('；')}` : '',
    c.secrets.length ? `秘密（不会轻易说出口）：${c.secrets.map((s) => s.text).join('；')}` : '',
    c.notes?.trim() ? `演这个角色的附加说明：${c.notes.trim()}` : '',
  ];
  return lines.filter(Boolean).join('\n');
}

function speechLine(all: string[], n?: number): string {
  const list = (n === undefined ? all : all.slice(0, n)).filter((e) => e.trim());
  if (!list.length) return '';
  return `台词示例${n === undefined ? '' : '（学说话的口气，不照抄）'}：${list.map((e) => `「${e}」`).join(' ')}`;
}

export function renderRelationships(chars: Character[]): string {
  const byId = new Map(chars.map((c) => [c.id, c.name]));
  const out: string[] = [];
  for (const c of chars) {
    for (const r of c.relationships) {
      const to = byId.get(r.to);
      if (to) out.push(`- ${c.name} → ${to}：${r.type}${r.affinity ? `（好感 ${r.affinity}）` : ''}`);
    }
  }
  return out.join('\n');
}

export function renderLocation(l: Location, detail: 'full' | 'short' = 'full'): string {
  return detail === 'short' ? `- ${l.name}` : `- ${l.name}：${l.description}`;
}

/** 名字匹配：先比全名和别称，再比包含关系。用来把模型输出里的名字对应到实体 id。 */
export function matchByName<T extends { name: string; aliases?: string[] }>(name: string, items: T[]): T | undefined {
  const norm = (s: string) => s.replace(/[\s·・.。]/g, '').toLowerCase();
  const n = norm(name);
  if (!n) return undefined;
  const exact = items.find((i) => norm(i.name) === n || (i.aliases ?? []).some((a) => norm(a) === n));
  if (exact) return exact;
  return items.find((i) => {
    const m = norm(i.name);
    return m.length >= 2 && n.length >= 2 && (m.includes(n) || n.includes(m));
  });
}
