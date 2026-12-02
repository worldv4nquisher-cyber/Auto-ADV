import type { PingResult, UsageSummary, WorldSummary } from '@auto-adv/engine/api';
import { genesisSteps } from '@auto-adv/schema';
import { BookOpenText, ChevronRight, Copy, FlaskConical, LibraryBig, type LucideIcon, Minus, ScrollText, Search, Settings2, Square, WandSparkles, X } from 'lucide-react';
import { type ReactNode, useEffect, useMemo, useRef, useState } from 'react';
import { CommandPalette, MOD_KEY } from './components/palette.tsx';
import { cx } from './components/ui.tsx';
import { WorldThumb } from './components/world-art.tsx';
import { AmbientBackdrop } from './lib/ambient.tsx';
import { engine, onConnectionChange } from './lib/engine.ts';
import { formatCost } from './lib/format.ts';
import { useGenesis } from './lib/genesis.tsx';
import { type Route, useRouter } from './lib/router.tsx';
import { CrumbProvider, useCrumbText, useImmersiveState } from './lib/shell.tsx';
import { useLiquid } from './lib/spring.ts';
import { CreateWorldPage } from './pages/CreateWorld.tsx';
import { HomePage } from './pages/Home.tsx';
import { LogsPage } from './pages/Logs.tsx';
import { PlayPage } from './pages/Play.tsx';
import { PlaygroundPage } from './pages/Playground.tsx';
import { SettingsPage } from './pages/Settings.tsx';
import { SourcePage, SourcesPage } from './pages/Sources.tsx';
import { WorldPage } from './pages/World.tsx';

/** 侧栏上的一级页面。 */
export type PageId = 'home' | 'sources' | 'playground' | 'logs' | 'settings';

const NAV: { id: PageId; label: string; icon: LucideIcon }[] = [
  { id: 'home', label: '世界', icon: LibraryBig },
  { id: 'sources', label: '原作', icon: BookOpenText },
  { id: 'playground', label: '调试台', icon: FlaskConical },
  { id: 'logs', label: '调用日志', icon: ScrollText },
  { id: 'settings', label: '设置', icon: Settings2 },
];

const SECTION: Record<Route['page'], string> = {
  home: '世界',
  create: '新建世界',
  world: '世界',
  play: '正在玩',
  sources: '原作',
  source: '原作',
  playground: '调试台',
  logs: '调用日志',
  settings: '设置',
};

/**
 * 窗口外壳（22.4）：没有系统边框，自己画标题栏（可拖动、右上角三个窗口按钮）、
 * 左边一条玻璃侧栏、底下一条状态栏；最底下是跟着世界变色的背景光。
 */
export function App() {
  const { route, navigate } = useRouter();
  // 世界相关的页面都算在「世界」下面
  const page: PageId = ['create', 'world', 'play'].includes(route.page) ? 'home' : route.page === 'source' ? 'sources' : (route.page as PageId);
  const setPage = (p: PageId) => navigate({ page: p });
  const [ping, setPing] = useState<PingResult | null>(null);
  const [connected, setConnected] = useState<boolean | null>(null);
  const [usage, setUsage] = useState<UsageSummary | null>(null);
  const [worlds, setWorlds] = useState<WorldSummary[]>([]);
  const { jobs, finished } = useGenesis();
  const [palette, setPalette] = useState(false);

  // Ctrl+K（Mac 上 ⌘K）随时打开命令面板，再按一次关上
  useEffect(() => {
    const down = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setPalette((p) => !p);
      }
    };
    addEventListener('keydown', down);
    return () => removeEventListener('keydown', down);
  }, []);

  useEffect(() => {
    const check = () =>
      engine
        .call('ping')
        .then((p) => {
          setPing(p);
          setConnected(true);
        })
        .catch(() => setConnected(false));
    void check();
    return onConnectionChange((c) => {
      setConnected(c);
      if (c) void check();
    });
  }, []);

  useEffect(() => {
    const load = () => engine.call('usageSummary').then(setUsage).catch(() => {});
    void load();
    const timer = setInterval(load, 5000);
    return () => clearInterval(timer);
  }, []);

  // 最近的世界：换页面、有世界生成完、引擎重连时刷新
  const worldKey = route.page === 'world' || route.page === 'play' ? route.worldId : route.page;
  const jobCount = Object.keys(jobs).length;
  // biome-ignore lint/correctness/useExhaustiveDependencies: 这几个值变了就该重新取
  useEffect(() => {
    if (!connected) return;
    engine
      .call('listWorlds')
      .then(setWorlds)
      .catch(() => {});
  }, [connected, worldKey, finished, jobCount]);

  return (
    <CrumbProvider>
      <Window>
        <AmbientBackdrop />
        <TitleBar section={SECTION[route.page]} onSearch={() => setPalette(true)} />
        <div className="app-body">
          <ImmersiveEdge />
          <Sidebar page={page} onPage={setPage} worlds={worlds} />
          <main className="relative min-w-0 overflow-hidden">
            {route.page === 'home' && <HomePage />}
            {route.page === 'create' && <CreateWorldPage key={route.source ?? ''} initialSeed={route.seed} initialGenre={route.genre} initialSource={route.source} />}
            {route.page === 'world' && (
              <WorldPage
                key={`${route.worldId}:${route.tab ?? ''}:${route.scene ?? ''}:${route.focus ?? ''}:${route.reload ?? ''}`}
                worldId={route.worldId}
                initialTab={route.tab}
                initialScene={route.scene}
                initialFocus={route.focus}
              />
            )}
            {route.page === 'play' && <PlayPage key={route.playthroughId} worldId={route.worldId} playthroughId={route.playthroughId} />}
            {route.page === 'sources' && <SourcesPage />}
            {route.page === 'source' && <SourcePage key={`${route.sourceId}:${route.chapter ?? ''}`} sourceId={route.sourceId} initialChapter={route.chapter} />}
            {route.page === 'playground' && <PlaygroundPage onNavigate={setPage} />}
            {route.page === 'logs' && <LogsPage />}
            {route.page === 'settings' && <SettingsPage key={route.tab ?? ''} initialTab={route.tab} />}
          </main>
        </div>
        <StatusBar connected={connected} ping={ping} usage={usage} worlds={worlds} />
        <CommandPalette open={palette} onClose={() => setPalette(false)} worlds={worlds} />
      </Window>
    </CrumbProvider>
  );
}

/** 窗口本体；剧场打开时（沉浸）侧栏和状态栏收起来。 */
function Window({ children }: { children: ReactNode }) {
  const immersive = useImmersiveState();
  const ref = useRef<HTMLDivElement>(null);
  // 进出沉浸时收回探出来的侧栏
  useEffect(() => {
    ref.current?.removeAttribute('data-peek');
  }, [immersive]);
  return (
    <div ref={ref} className={cx('app-window', immersive && 'immersive')}>
      {children}
    </div>
  );
}

/** 沉浸时窗口左边缘的一条感应区：鼠标停一下，侧栏从左边探出来，移开就收回去。 */
function ImmersiveEdge() {
  const immersive = useImmersiveState();
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  if (!immersive) return null;
  const win = (el: HTMLElement) => el.closest<HTMLElement>('.app-window');
  return (
    <div
      aria-hidden
      className="immersive-edge"
      onMouseEnter={(e) => {
        const w = win(e.currentTarget);
        timer.current = setTimeout(() => w?.setAttribute('data-peek', ''), 160);
      }}
      onMouseLeave={() => {
        if (timer.current) clearTimeout(timer.current);
      }}
    />
  );
}

function TitleBar({ section, onSearch }: { section: string; onSearch: () => void }) {
  const crumb = useCrumbText();
  const [maximized, setMaximized] = useState(false);
  const win = window.autoAdv?.win;

  useEffect(() => {
    void win?.isMaximized().then(setMaximized);
    const on = (e: MessageEvent) => {
      if (e.data?.type === 'auto-adv:maximized') setMaximized(Boolean(e.data.maximized));
    };
    addEventListener('message', on);
    return () => removeEventListener('message', on);
  }, [win]);

  return (
    <header className="titlebar glass glass-chrome">
      <div className="flex min-w-0 items-center gap-2.5">
        <span className="app-mark" aria-hidden />
        <span className="text-[13px] font-semibold tracking-wide">Auto-ADV</span>
        <span className="flex min-w-0 items-center gap-1 text-[12.5px] whitespace-nowrap text-faint" data-testid="crumb">
          <ChevronRight className="size-3.5 shrink-0" strokeWidth={1.6} />
          <span className={crumb ? '' : 'font-medium text-muted'}>{section}</span>
          {crumb && (
            <>
              <ChevronRight className="size-3.5 shrink-0" strokeWidth={1.6} />
              <span className="truncate font-medium text-muted">{crumb}</span>
            </>
          )}
        </span>
      </div>
      <button type="button" className="search-box flex w-full min-w-0 items-center gap-2 px-2.5 text-[12.5px]" onClick={onSearch} data-testid="titlebar-search">
        <Search className="size-3.5 shrink-0" strokeWidth={1.8} />
        <span className="min-w-0 flex-1 truncate text-left">搜索世界、角色、页面</span>
        <kbd>{MOD_KEY} K</kbd>
      </button>
      {win ? (
        <div className="flex h-full items-center justify-end">
          <button type="button" className="win-btn" aria-label="最小化" onClick={() => void win.minimize()}>
            <Minus className="size-[15px]" strokeWidth={1.3} />
          </button>
          <button type="button" className="win-btn" aria-label={maximized ? '还原' : '最大化'} onClick={() => void win.toggleMaximize()}>
            {maximized ? <Copy className="size-[13px] -scale-x-100" strokeWidth={1.3} /> : <Square className="size-[13px]" strokeWidth={1.3} />}
          </button>
          <button type="button" className="win-btn" data-close aria-label="关闭" onClick={() => void win.close()}>
            <X className="size-[16px]" strokeWidth={1.3} />
          </button>
        </div>
      ) : (
        <div />
      )}
    </header>
  );
}

function Sidebar({ page, onPage, worlds }: { page: PageId; onPage: (p: PageId) => void; worlds: WorldSummary[] }) {
  const { route, navigate } = useRouter();
  const { jobs } = useGenesis();
  const list = useRef<HTMLDivElement>(null);
  const pill = useRef<HTMLDivElement>(null);
  useLiquid(list, pill, 'y', page);
  const creating = Object.keys(jobs).length;
  const openWorld = route.page === 'world' || route.page === 'play' ? route.worldId : null;
  // 最近玩过的在前，没玩过的按改动时间
  const recent = useMemo(() => {
    const at = (w: WorldSummary) => w.lastPlay?.updatedAt ?? Date.parse(w.updatedAt);
    return [...worlds].sort((a, b) => at(b) - at(a)).slice(0, 5);
  }, [worlds]);

  return (
    <nav
      className="sidebar glass glass-chrome flex min-h-0 flex-col gap-0.5 overflow-y-auto px-2.5 py-3"
      aria-label="导航"
      onMouseLeave={(e) => e.currentTarget.closest('.app-window')?.removeAttribute('data-peek')}
    >
      <div ref={list} className="relative flex flex-col gap-0.5">
        <div ref={pill} className="liquid rounded-[10px]" aria-hidden />
        {NAV.map((item) => {
          const Icon = item.icon;
          const on = page === item.id;
          return (
            <button
              key={item.id}
              type="button"
              data-nav={item.id}
              data-liquid-active={on ? '' : undefined}
              aria-current={on ? 'page' : undefined}
              onClick={() => onPage(item.id)}
              className={cx(
                'nav-item press relative z-[1] flex h-[34px] items-center gap-2.5 rounded-[10px] px-2.5 text-[13px]',
                on ? 'text-fg' : 'text-muted hover:bg-white/[.045] hover:text-fg',
              )}
            >
              <Icon className={cx('size-4 shrink-0', on && 'text-accent-strong')} strokeWidth={1.7} />
              <span>{item.label}</span>
              {item.id === 'home' && creating > 0 && <i className="live-dot ml-auto" title={`${creating} 个世界正在生成`} />}
            </button>
          );
        })}
      </div>

      {recent.length > 0 && (
        <>
          <div className="px-2.5 pt-4 pb-1.5 text-[11px] tracking-[.08em] text-faint">最近</div>
          <div className="flex flex-col gap-0.5">
            {recent.map((w) => (
              <button
                key={w.id}
                type="button"
                data-testid="recent-world"
                onClick={() => navigate({ page: 'world', worldId: w.id })}
                className={cx(
                  'press flex h-[34px] items-center gap-2.5 rounded-[10px] px-2.5 text-left text-[13px]',
                  openWorld === w.id ? 'bg-white/[.06] text-fg' : 'text-muted hover:bg-white/[.045] hover:text-fg',
                )}
              >
                <WorldThumb world={w} className="size-[22px] rounded-[6px] text-[11px]" />
                <span className="min-w-0 truncate">{w.title}</span>
                {jobs[w.id] && <i className="live-dot ml-auto shrink-0" />}
              </button>
            ))}
          </div>
        </>
      )}
    </nav>
  );
}

function StatusBar({
  connected,
  ping,
  usage,
  worlds,
}: {
  connected: boolean | null;
  ping: PingResult | null;
  usage: UsageSummary | null;
  worlds: WorldSummary[];
}) {
  const { jobs } = useGenesis();
  const running = Object.values(jobs);
  return (
    <footer className="statusbar" aria-label="状态栏">
      <span className="flex items-center gap-1.5">
        <i
          className={cx('inline-block size-1.5 rounded-full', connected === null ? 'bg-faint' : connected ? 'bg-ok shadow-[0_0_8px_var(--color-ok)]' : 'bg-err shadow-[0_0_8px_var(--color-err)]')}
        />
        {connected === false ? '引擎未连接' : ping ? `引擎 v${ping.engineVersion}` : '连接中…'}
      </span>
      {running.slice(0, 2).map((j) => {
        const w = worlds.find((x) => x.id === j.worldId);
        const all = genesisSteps(j.fanfic || !!w?.fanfic);
        const done = all.filter((s) => j.steps[s.id]?.status === 'done').length;
        const cur = all.find((s) => j.steps[s.id]?.status === 'running');
        const title = w?.title ?? '新世界';
        return (
          <span key={j.worldId} className="flex min-w-0 items-center gap-2 text-muted">
            <WandSparkles className="size-3.5 shrink-0" strokeWidth={1.7} />
            <span className="truncate">
              正在生成「{title}」{cur ? ` · ${cur.name}` : ''} {done}/{all.length}
            </span>
            <span className="relative h-[3px] w-20 shrink-0 overflow-hidden rounded-full bg-white/10">
              <i
                className="absolute inset-y-0 left-0 rounded-full bg-gradient-to-r from-iri-1 to-iri-3 shadow-[0_0_8px_var(--color-iri-2)] transition-[width] duration-700"
                style={{ width: `${Math.max(4, (done / all.length) * 100)}%` }}
              />
            </span>
          </span>
        );
      })}
      {running.length > 2 && <span>还有 {running.length - 2} 个</span>}
      <span className="flex-1" />
      {usage && usage.calls > 0 && (
        <span className="tabular-nums" title={`输入 ${usage.inputTokens} · 输出 ${usage.outputTokens} tokens`}>
          累计调用 {usage.calls} 次{usage.costs.map((c) => ` · ${formatCost(c.total, c.currency)}`).join('')}
        </span>
      )}
    </footer>
  );
}
