import { ROLE_LABELS, type RoleId } from '@auto-adv/schema';

export function formatCost(cost: number | null | undefined, currency: string): string {
  if (cost === null || cost === undefined) return '—';
  const symbol = currency === 'CNY' ? '¥' : '$';
  if (cost === 0) return `${symbol}0`;
  if (cost < 0.0001) return `<${symbol}0.0001`;
  return `${symbol}${cost < 1 ? cost.toFixed(4) : cost.toFixed(2)}`;
}

export function formatTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
  if (n >= 10_000) return `${(n / 1000).toFixed(1)}k`;
  return String(n);
}

/** 文件大小：B、KB、MB、GB。 */
export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(n < 10 * 1024 ? 1 : 0)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / 1024 / 1024).toFixed(n < 10 * 1024 * 1024 ? 1 : 0)} MB`;
  return `${(n / 1024 / 1024 / 1024).toFixed(1)} GB`;
}

export function formatMs(ms: number | null | undefined): string {
  if (ms === null || ms === undefined) return '—';
  if (ms < 1000) return `${ms} ms`;
  return `${(ms / 1000).toFixed(1)} s`;
}

export function formatTime(ts: number): string {
  const d = new Date(ts);
  const today = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  const time = `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
  if (d.toDateString() === today.toDateString()) return time;
  return `${d.getMonth() + 1}/${d.getDate()} ${time}`;
}

const EXTRA_ROLE_NAMES: Record<string, string> = {
  playground: '调试台',
  probe: '能力探测',
  image: '图像',
  cutout: '抠图',
};

const TAG_NAMES: Record<string, string> = {
  'genesis.brief': '创世 · 简报',
  'genesis.worldview': '创世 · 世界观',
  'genesis.cast': '创世 · 角色',
  'genesis.locations': '创世 · 地点',
  'genesis.plot': '创世 · 剧情图',
  'genesis.lore': '创世 · 设定集',
  'genesis.opening': '创世 · 开场',
  'play.reply': '对话 · 回复',
  'play.memory': '对话 · 前情提要',
  'play.offscreen': '世界推演 · 不在场的角色',
  'play.extra': '书记 · 临时人物升级',
  'observer.director': '观察 · 导演',
  'observer.writer': '观察 · 演出',
  'observer.narrator': '观察 · 旁白',
  'observer.actor': '观察 · 演员',
  'observer.arc': '观察 · 续写篇章',
  'observer.meanwhile': '观察 · 与此同时',
  'adv.director': 'ADV · 导演',
  'adv.writer': 'ADV · 演出',
  'adv.detour': 'ADV · 新的一幕',
  'assets.background': '素材 · 背景',
  'assets.sprite': '素材 · 立绘',
  'assets.expression': '素材 · 表情差分',
  'assets.cutout': '素材 · 抠图',
  'assets.test': '素材 · 测试',
  'assets.bgm': '素材 · 音乐',
  'assets.cg': '素材 · CG',
  'assets.library': '素材 · 给曲库挑情绪',
  'voice.cast': '语音 · 分配音色',
  'voice.line': '语音 · 念台词',
  'rewrite.character': '编辑 · 重写角色',
  'rewrite.location': '编辑 · 重写地点',
  'rewrite.lore': '编辑 · 重写设定',
  'rewrite.plot': '编辑 · AI 改剧情图',
  'rewrite.field': '编辑 · 重写一项',
  'add.character': '编辑 · 加一个角色',
  'add.location': '编辑 · 加一个地点',
  'add.lore': '编辑 · 加一条设定',
};

/** 调用用途的显示名。 */
export function tagName(tag: string | null): string {
  if (!tag) return '';
  return TAG_NAMES[tag] ?? tag;
}

export function roleName(role: string): string {
  return ROLE_LABELS[role as RoleId]?.name ?? EXTRA_ROLE_NAMES[role] ?? role;
}
