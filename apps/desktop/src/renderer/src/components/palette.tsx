/**
 * 命令面板（22.7）：Ctrl+K 或者点标题栏的搜索框打开。找世界、角色、地点，或者直接跳到某一页、某个设置。
 * 输入就筛，↑↓ 选，回车打开，Esc 关。
 */
import type { SourceSummary, WorldDetail, WorldSummary } from '@auto-adv/engine/api';
import {
  BookOpen,
  BookOpenText,
  CirclePlay,
  Cog,
  FlaskConical,
  Images,
  LibraryBig,
  type LucideIcon,
  MapPin,
  Plus,
  ScrollText,
  Search,
  Settings2,
  Trophy,
  UserRound,
  Waypoints,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { engine } from '../lib/engine.ts';
import { useLens } from '../lib/lens.ts';
import { type Route, type SettingsTab, useRouter, type WorldTab } from '../lib/router.tsx';
import { useLiquid } from '../lib/spring.ts';
import { cx, Overlay } from './ui.tsx';
import { WorldThumb } from './world-art.tsx';

/** 快捷键里的修饰键：Mac 上是 ⌘，别的系统是 Ctrl。 */
export const MOD_KEY = typeof navigator !== 'undefined' && /Mac/i.test(navigator.platform) ? '⌘' : 'Ctrl';

type Group = '命令' | '世界' | '原作' | '角色' | '地点';
const GROUPS: Group[] = ['命令', '世界', '原作', '角色', '地点'];

interface Item {
  id: string;
  group: Group;
  label: string;
  /** 右边灰色的一句。 */
  hint?: string;
  /** 也拿来匹配，但不显示。 */
  keywords?: string;
  icon?: LucideIcon;
  world?: WorldSummary;
  route: Route;
}

const SETTINGS: { tab: SettingsTab; label: string; keywords: string }[] = [
  { tab: 'endpoints', label: '模型接入点', keywords: 'api key 密钥 接口 模型 endpoint' },
  { tab: 'roles', label: '职责路由', keywords: '模型 分配 默认 图像 语音 音乐' },
  { tab: 'assets', label: '素材设置', keywords: '立绘 背景 cg bgm 尺寸 用量估算' },
  { tab: 'genesis', label: '创世设置', keywords: '向导 一键 手动 附加要求' },
  { tab: 'presets', label: '题材和风格预设', keywords: '预设 题材 风格 画风 文风' },
  { tab: 'editor', label: '编辑器设置', keywords: '自动锁 过期 剧情图 吸附' },
  { tab: 'story', label: '剧情设置', keywords: '设定集 关键词 递归 世界书 上下文' },
  { tab: 'cards', label: '角色卡设置', keywords: 'sillytavern 酒馆 角色卡 世界书 导入 导出 png charx' },
  { tab: 'sources', label: '原作设置', keywords: '同人 小说 txt epub 字数 分块' },
  { tab: 'appearance', label: '外观', keywords: '玻璃 模糊 光晕 颗粒 动效 指针 主题' },
  { tab: 'share', label: '分享设置', keywords: '导出 导入 advworld' },
  { tab: 'about', label: '关于', keywords: '版本 许可 开源' },
];

const WORLD_TABS: { tab: WorldTab; label: string; icon: LucideIcon }[] = [
  { tab: 'plot', label: '剧情图', icon: Waypoints },
  { tab: 'characters', label: '角色', icon: UserRound },
  { tab: 'locations', label: '地点', icon: MapPin },
  { tab: 'assets', label: '素材', icon: Images },
  { tab: 'collection', label: '收集', icon: Trophy },
  { tab: 'worldview', label: '世界观', icon: BookOpen },
  { tab: 'lore', label: '设定集', icon: BookOpen },
];

/**
 * 打分：完全相等 > 开头 > 包含 > 按顺序出现（隔着别的字也算）。不匹配为 0。
 * 中文没有大小写，英文不分大小写；空格分开的几段都要匹配上。
 */
export function matchScore(query: string, text: string): number {
  const q = query.trim().toLowerCase();
  if (!q) return 1;
  const t = text.toLowerCase();
  let total = 0;
  for (const part of q.split(/\s+/)) {
    let s = 0;
    if (t === part) s = 100;
    else if (t.startsWith(part)) s = 80;
    else if (t.includes(part)) s = 60;
    else {
      let i = 0;
      for (const ch of t) if (ch === part[i]) i++;
      if (i < part.length) return 0;
      s = 20;
    }
    total += s;
  }
  return total;
}

export function CommandPalette({ open, onClose, worlds }: { open: boolean; onClose: () => void; worlds: WorldSummary[] }) {
  if (!open) return null;
  return <PaletteBody onClose={onClose} worlds={worlds} />;
}

function PaletteBody({ onClose, worlds }: { onClose: () => void; worlds: WorldSummary[] }) {
  const { route, navigate } = useRouter();
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const lens = useLens<HTMLDivElement>({ bezel: 24, dim: 0.62 });
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const pill = useRef<HTMLDivElement>(null);
  const currentId = route.page === 'world' || route.page === 'play' ? route.worldId : null;
  const current = worlds.find((w) => w.id === currentId) ?? null;

  // 正开着的世界：取一次全部角色和地点（列表里的世界只带前几位角色）
  const [detail, setDetail] = useState<WorldDetail | null>(null);
  useEffect(() => {
    if (!currentId) return;
    let stale = false;
    engine
      .call('getWorld', { id: currentId })
      .then((w) => {
        if (!stale) setDetail(w);
      })
      .catch(() => {});
    return () => {
      stale = true;
    };
  }, [currentId]);

  // 原作库：打开面板时取一次
  const [sources, setSources] = useState<SourceSummary[]>([]);
  useEffect(() => {
    let stale = false;
    engine
      .call('listSources')
      .then((s) => !stale && setSources(s))
      .catch(() => {});
    return () => {
      stale = true;
    };
  }, []);

  useEffect(() => {
    input.current?.focus();
  }, []);

  const items = useMemo<Item[]>(() => {
    const out: Item[] = [];
    out.push({ id: 'cmd:create', group: '命令', label: '新建世界', keywords: '创世 生成 new', icon: Plus, route: { page: 'create' } });
    if (current) {
      if (current.lastPlay) {
        out.push({
          id: `cmd:continue:${current.id}`,
          group: '命令',
          label: `继续「${current.title}」`,
          hint: current.lastPlay.title,
          keywords: '周目 继续 玩',
          icon: CirclePlay,
          route: { page: 'play', worldId: current.id, playthroughId: current.lastPlay.id },
        });
      }
      for (const t of WORLD_TABS) {
        out.push({ id: `cmd:tab:${t.tab}`, group: '命令', label: `${current.title} · ${t.label}`, icon: t.icon, route: { page: 'world', worldId: current.id, tab: t.tab } });
      }
    }
    out.push({ id: 'cmd:home', group: '命令', label: '所有世界', keywords: '主页 首页 home', icon: LibraryBig, route: { page: 'home' } });
    out.push({ id: 'cmd:sources', group: '命令', label: '原作库', keywords: '同人 小说 txt epub 导入', icon: BookOpenText, route: { page: 'sources' } });
    for (const s of sources) {
      out.push({ id: `source:${s.id}`, group: '原作', label: s.title, hint: s.author, keywords: s.note, icon: BookOpenText, route: { page: 'source', sourceId: s.id } });
    }
    out.push({ id: 'cmd:playground', group: '命令', label: '调试台', keywords: '对话 测试 模型', icon: FlaskConical, route: { page: 'playground' } });
    out.push({ id: 'cmd:logs', group: '命令', label: '调用日志', keywords: '花费 用量 token', icon: ScrollText, route: { page: 'logs' } });
    for (const s of SETTINGS) {
      out.push({ id: `cmd:settings:${s.tab}`, group: '命令', label: `设置 · ${s.label}`, keywords: s.keywords, icon: s.tab === 'endpoints' ? Settings2 : Cog, route: { page: 'settings', tab: s.tab } });
    }

    // 最近玩过的在前
    const at = (w: WorldSummary) => w.lastPlay?.updatedAt ?? Date.parse(w.updatedAt);
    const sorted = [...worlds].sort((a, b) => at(b) - at(a));
    for (const w of sorted) {
      out.push({ id: `world:${w.id}`, group: '世界', label: w.title, hint: w.genre, keywords: w.logline, world: w, route: { page: 'world', worldId: w.id } });
      if (w.lastPlay && w.id !== current?.id) {
        out.push({
          id: `cmd:continue:${w.id}`,
          group: '命令',
          label: `继续「${w.title}」`,
          hint: w.lastPlay.title,
          keywords: '周目 继续 玩',
          icon: CirclePlay,
          route: { page: 'play', worldId: w.id, playthroughId: w.lastPlay.id },
        });
      }
    }

    // 角色：开着的世界全部，别的世界前几位
    const seen = new Set<string>();
    if (detail && detail.summary.id === current?.id) {
      for (const c of detail.characters) {
        seen.add(`${detail.summary.id}:${c.id}`);
        out.push({
          id: `char:${detail.summary.id}:${c.id}`,
          group: '角色',
          label: c.name || c.id,
          hint: detail.summary.title,
          keywords: [c.summary, ...(c.aliases ?? [])].filter(Boolean).join(' '),
          icon: UserRound,
          route: { page: 'world', worldId: detail.summary.id, tab: 'characters', focus: `character:${c.id}` },
        });
      }
      for (const l of detail.locations) {
        out.push({
          id: `loc:${detail.summary.id}:${l.id}`,
          group: '地点',
          label: l.name || l.id,
          hint: detail.summary.title,
          keywords: l.description,
          icon: MapPin,
          route: { page: 'world', worldId: detail.summary.id, tab: 'locations', focus: `location:${l.id}` },
        });
      }
    }
    for (const w of sorted) {
      for (const c of w.cast) {
        if (seen.has(`${w.id}:${c.id}`)) continue;
        out.push({
          id: `char:${w.id}:${c.id}`,
          group: '角色',
          label: c.name || c.id,
          hint: w.title,
          icon: UserRound,
          route: { page: 'world', worldId: w.id, tab: 'characters', focus: `character:${c.id}` },
        });
      }
    }
    return out;
  }, [worlds, current, detail, sources]);

  const shown = useMemo(() => {
    const q = query.trim();
    // 没输入时每组只放几条：最常用的命令、最近的世界、开着的世界里的角色
    const caps: Record<Group, number> = q ? { 命令: 8, 世界: 6, 原作: 5, 角色: 8, 地点: 6 } : { 命令: 6, 世界: 5, 原作: 0, 角色: 6, 地点: 0 };
    return GROUPS.flatMap((g) =>
      items
        .filter((it) => it.group === g)
        .map((it) => ({ it, s: q ? Math.max(matchScore(q, it.label) * 1.2, matchScore(q, `${it.label} ${it.hint ?? ''} ${it.keywords ?? ''}`)) : 1 }))
        .filter((x) => x.s > 0)
        .sort((a, b) => b.s - a.s)
        .slice(0, caps[g])
        .map((x) => x.it),
    );
  }, [items, query]);

  const index = Math.min(active, Math.max(0, shown.length - 1));
  const activeId = shown[index]?.id;
  useLiquid(list, pill, 'y', activeId);
  useEffect(() => {
    list.current?.querySelector('[data-liquid-active]')?.scrollIntoView({ block: 'nearest' });
  }, [activeId]);

  const run = (it: Item | undefined) => {
    if (!it) return;
    onClose();
    navigate(it.route);
  };

  return (
    <Overlay onClose={onClose} className="palette-overlay">
      <div
        ref={lens}
        className="glass glass-sheet sheet-in palette"
        onClick={(e) => e.stopPropagation()}
        data-testid="palette"
        role="dialog"
        aria-label="命令面板"
      >
        <label className="flex h-[54px] shrink-0 items-center gap-3 px-5">
          <Search className="size-[18px] shrink-0 text-faint" strokeWidth={1.8} />
          <input
            ref={input}
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setActive(0);
            }}
            onKeyDown={(e) => {
              if (e.key === 'ArrowDown') {
                e.preventDefault();
                setActive((i) => (shown.length ? (Math.min(i, shown.length - 1) + 1) % shown.length : 0));
              } else if (e.key === 'ArrowUp') {
                e.preventDefault();
                setActive((i) => (shown.length ? (Math.min(i, shown.length - 1) - 1 + shown.length) % shown.length : 0));
              } else if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                e.preventDefault();
                run(shown[index]);
              }
            }}
            placeholder="找世界、角色、地点，或者要去的页面……"
            className="h-full min-w-0 flex-1 bg-transparent text-[15px] text-fg outline-none placeholder:text-faint"
            data-testid="palette-input"
            spellCheck={false}
          />
          <kbd>Esc</kbd>
        </label>
        <div className="h-px shrink-0 bg-gradient-to-r from-transparent via-white/10 to-transparent" />
        <div className="min-h-0 flex-1 overflow-y-auto px-2 py-2">
          {shown.length === 0 ? (
            <p className="px-3 py-8 text-center text-sm text-faint">没有找到「{query.trim()}」</p>
          ) : (
            <div ref={list} className="relative">
              <div ref={pill} className="liquid rounded-[10px]" aria-hidden />
              {GROUPS.map((g) => {
                const rows = shown.filter((it) => it.group === g);
                if (!rows.length) return null;
                return (
                  <div key={g} data-group={g}>
                    <div className="px-3 pt-2 pb-1 text-[11px] tracking-[.08em] text-faint">{g}</div>
                    {rows.map((it) => {
                      const i = shown.indexOf(it);
                      const on = i === index;
                      const Icon = it.icon;
                      return (
                        <button
                          key={it.id}
                          type="button"
                          data-testid="palette-item"
                          data-id={it.id}
                          data-liquid-active={on ? '' : undefined}
                          onMouseMove={() => i !== index && setActive(i)}
                          onClick={() => run(it)}
                          className={cx('relative z-[1] flex h-10 w-full items-center gap-3 rounded-[10px] px-3 text-left text-[13.5px]', on ? 'text-fg' : 'text-muted')}
                        >
                          {it.world ? (
                            <WorldThumb world={it.world} className="size-[22px] shrink-0 rounded-[6px] text-[11px]" />
                          ) : Icon ? (
                            <Icon className={cx('size-4 shrink-0', on ? 'text-accent-strong' : 'text-faint')} strokeWidth={1.7} />
                          ) : null}
                          <span className="min-w-0 truncate">{it.label}</span>
                          {it.hint && <span className="ml-auto max-w-[45%] shrink-0 truncate pl-3 text-xs text-faint">{it.hint}</span>}
                        </button>
                      );
                    })}
                  </div>
                );
              })}
            </div>
          )}
        </div>
        <div className="flex h-9 shrink-0 items-center gap-4 px-5 text-[11px] text-faint">
          <span className="flex items-center gap-1.5">
            <kbd>↑</kbd>
            <kbd>↓</kbd>选择
          </span>
          <span className="flex items-center gap-1.5">
            <kbd>Enter</kbd>打开
          </span>
          <span className="ml-auto flex items-center gap-1.5">
            <kbd>{MOD_KEY}</kbd>
            <kbd>K</kbd>随时打开
          </span>
        </div>
      </div>
    </Overlay>
  );
}
