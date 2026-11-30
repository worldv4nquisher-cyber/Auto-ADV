import type { PlayBrief, WorldSummary } from '@auto-adv/engine/api';
import { GENESIS_STEPS } from '@auto-adv/schema';
import { Check, FolderInput, Import, Play, Plus, Sparkles } from 'lucide-react';
import { type CSSProperties, type PointerEvent as ReactPointerEvent, type ReactNode, type RefObject, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { usePackageImport } from '../components/share.tsx';
import { Button, Card, cx, Segmented, useToast } from '../components/ui.tsx';
import { artStyle, CastAvatar, coverUrl } from '../components/world-art.tsx';
import { useAmbient, useAmbientBase } from '../lib/ambient.tsx';
import { useAppearance } from '../lib/appearance.tsx';
import { engine, errorMessage, onConnectionChange } from '../lib/engine.ts';
import { useGenesis } from '../lib/genesis.tsx';
import { useLens } from '../lib/lens.ts';
import { useRouter } from '../lib/router.tsx';
import { useSettings } from '../lib/settings.tsx';
import { springLoop, stepSpring } from '../lib/spring.ts';

/**
 * 主页（22.5）：上面是"继续上次的故事"，下面是一句话创世栏，再下面是世界卡片。
 * 背景的光跟着上面那个世界走；鼠标停在哪张卡片上，就换成它的光。
 */

const MODE_NAMES = { chat: '自由对话', observer: '观察模式', adv: '剧情 ADV' } as const;

/** 多久以前（主页、侧栏用）。 */
export function ago(ts: number): string {
  const s = Math.max(0, (Date.now() - ts) / 1000);
  if (s < 60) return '刚刚';
  if (s < 3600) return `${Math.floor(s / 60)} 分钟前`;
  if (s < 86400) return `${Math.floor(s / 3600)} 小时前`;
  if (s < 86400 * 7) return `${Math.floor(s / 86400)} 天前`;
  const d = new Date(ts);
  return `${d.getMonth() + 1} 月 ${d.getDate()} 日`;
}

export function HomePage() {
  const { navigate } = useRouter();
  const { settings, error: settingsError } = useSettings();
  const genesis = useGenesis();
  const [worlds, setWorlds] = useState<WorldSummary[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [importing, setImporting] = useState(false);
  const toast = useToast();
  const importPackage = usePackageImport();

  /** 从文件夹导入世界（比如自带的示例世界、手写的世界）。 */
  const importFolder = async () => {
    const dir = await window.autoAdv?.pickFolder('选择要导入的世界文件夹（里面有 world.json）');
    if (!dir) return;
    setImporting(true);
    try {
      const w = await engine.call('importWorld', { path: dir });
      toast('ok', `已导入「${w.title}」`);
      navigate({ page: 'world', worldId: w.id });
    } catch (err) {
      toast('err', errorMessage(err));
    } finally {
      setImporting(false);
    }
  };

  const load = useCallback(() => {
    engine
      .call('listWorlds')
      .then((w) => {
        setWorlds(w);
        setError(null);
      })
      .catch((err) => setError(errorMessage(err)));
  }, []);

  useEffect(() => {
    load();
    return onConnectionChange((c) => c && load());
  }, [load]);
  // 有世界生成结束时刷新
  useEffect(load, [genesis.finished]);

  const hasEndpoint = (settings?.endpoints.length ?? 0) > 0;
  const hasProbed = settings?.endpoints.some((e) => Object.keys(e.capabilities).length > 0) ?? false;
  const hasDefaultRole = !!settings?.roles.default;
  const ready = hasEndpoint && hasDefaultRole;

  // 上面那块：最近玩过的周目；没玩过就是最近改过的世界
  const featured = useMemo(() => {
    if (!worlds?.length) return null;
    const played = worlds.filter((w) => w.lastPlay).sort((a, b) => (b.lastPlay?.updatedAt ?? 0) - (a.lastPlay?.updatedAt ?? 0));
    return played[0] ?? [...worlds].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0] ?? null;
  }, [worlds]);
  useAmbientBase(featured ? coverUrl(featured) : null);

  const steps = [
    {
      done: hasEndpoint,
      title: '添加一个模型接入点',
      desc: 'DeepSeek、通义千问、Kimi、OpenAI、本地 Ollama……任何 OpenAI 兼容接口都可以。',
    },
    {
      done: hasProbed,
      title: '做一次能力探测（推荐）',
      desc: '检查模型支持哪些功能。支持结构化输出的模型，创世会更稳定。',
    },
    {
      done: hasDefaultRole,
      title: '给「默认」职责指定模型',
      desc: '创世、扮演角色、整理记忆等职责没有单独指定时都会用它。',
    },
  ];

  return (
    <div className="h-full overflow-x-hidden overflow-y-auto" data-testid="home">
      <div className="mx-auto flex max-w-[1180px] flex-col gap-6 px-7 pt-6 pb-12">
        {worlds === null && !error ? <div className="hero" aria-hidden /> : featured ? <Hero world={featured} /> : <Welcome />}

        <SeedBar ready={ready} />

        {(!ready || !hasProbed) && (
          <section>
            <h2 className="mb-3 text-[13px] font-medium text-muted">开始之前，先把模型接好</h2>
            {settingsError && <p className="mb-3 text-sm text-err">{settingsError}</p>}
            <div className="grid gap-2">
              {steps.map((s, i) => (
                <Card key={s.title} className="flex items-center gap-4 px-5 py-3.5">
                  <div
                    className={cx(
                      'flex size-7 shrink-0 items-center justify-center rounded-full text-xs font-semibold',
                      s.done ? 'bg-ok/15 text-ok shadow-[0_0_14px_-4px_var(--color-ok)]' : 'bg-white/[.07] text-muted',
                    )}
                  >
                    {s.done ? <Check className="size-3.5" strokeWidth={2.4} /> : i + 1}
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className={cx('text-sm font-medium', s.done && 'text-muted line-through decoration-faint')}>{s.title}</div>
                    <div className="mt-0.5 text-xs text-muted">{s.desc}</div>
                  </div>
                  {!s.done && (
                    <Button size="sm" onClick={() => navigate({ page: 'settings' })}>
                      去设置
                    </Button>
                  )}
                </Card>
              ))}
            </div>
          </section>
        )}

        <Shelf worlds={worlds} error={error} ready={ready} importing={importing} onImportPackage={() => importPackage()} onImportFolder={() => void importFolder()} />
      </div>
    </div>
  );
}

// ───────────── 继续上次的故事 ─────────────

function Hero({ world }: { world: WorldSummary }) {
  const { navigate } = useRouter();
  const last = world.lastPlay;
  const [brief, setBrief] = useState<PlayBrief | null>(null);
  const ref = useRef<HTMLElement>(null);
  const side = useLens<HTMLElement>({ bezel: 24, dim: 0.74 });
  const { reducedMotion } = useAppearance();

  useEffect(() => {
    if (!last) {
      setBrief(null);
      return;
    }
    let live = true;
    engine
      .call('playBrief', { worldId: world.id, playthroughId: last.id })
      .then((b) => live && setBrief(b))
      .catch(() => live && setBrief(null));
    return () => {
      live = false;
    };
  }, [world.id, last]);

  // 鼠标在上面移动时，画面往反方向挪一点点（视差）
  const move = (e: ReactPointerEvent) => {
    const el = ref.current;
    if (!el || reducedMotion) return;
    const r = el.getBoundingClientRect();
    el.style.setProperty('--hx', `${(((e.clientX - r.left) / r.width - 0.5) * -14).toFixed(1)}px`);
    el.style.setProperty('--hy', `${(((e.clientY - r.top) / r.height - 0.5) * -10).toFixed(1)}px`);
  };
  const leave = () => {
    ref.current?.style.setProperty('--hx', '0px');
    ref.current?.style.setProperty('--hy', '0px');
  };

  // 在场的角色排前面
  const present = new Set(brief?.present ?? []);
  const cast = [...world.cast].sort((a, b) => Number(present.has(b.id)) - Number(present.has(a.id))).slice(0, 5);
  const pct = brief && brief.total > 0 ? Math.min(100, Math.round((Math.min(brief.visited, brief.total) / brief.total) * 100)) : null;
  const open = () => navigate({ page: 'world', worldId: world.id });

  return (
    <section ref={ref} className="hero" data-testid="home-hero" onPointerMove={move} onPointerLeave={leave}>
      <div className="hero-glow" style={artStyle(world)} aria-hidden />
      <div className="hero-art" aria-hidden>
        <div className="hero-art-img" style={artStyle(world)} />
      </div>
      <div className="hero-body">
        <div className="eyebrow">
          <i />
          {last ? `继续上次的故事 · ${ago(last.updatedAt)}` : '最近的世界'}
        </div>
        <h1 className="hero-title">{world.title}</h1>
        {world.logline && <p className="hero-log">{world.logline}</p>}
        {last?.preview && <p className="hero-quote">上次停在：{last.preview}</p>}
        {cast.length > 0 && (
          <div className="flex items-center">
            {cast.map((c, i) => (
              <CastAvatar key={c.id} worldId={world.id} member={c} className={cx('hero-avatar size-[30px]', i > 0 && '-ml-2')} />
            ))}
            <span className="ml-2.5 text-xs text-muted">{world.characterCount} 位登场人物</span>
          </div>
        )}
        <div className="mt-1.5 flex flex-wrap items-center gap-2.5">
          {last ? (
            <Button variant="primary" className="h-10 px-5" data-testid="hero-continue" onClick={() => navigate({ page: 'play', worldId: world.id, playthroughId: last.id })}>
              <Play className="size-3.5 fill-current" strokeWidth={0} />
              继续游玩
            </Button>
          ) : (
            <Button variant="primary" className="h-10 px-5" data-testid="hero-open" onClick={open}>
              <Play className="size-3.5 fill-current" strokeWidth={0} />
              开始第一个周目
            </Button>
          )}
          {last && (
            <Button className="h-10 px-5" onClick={open}>
              世界详情
            </Button>
          )}
        </div>
      </div>
      {last && (
        <aside ref={side} className="hero-side glass" aria-label="这个周目">
          <Row label={brief?.scene ? [brief.scene.chapter, brief.scene.title].filter(Boolean).join(' · ') : MODE_NAMES[last.mode]} value={pct !== null ? `${pct}%` : last.title}>
            {pct !== null && <Meter value={pct} />}
          </Row>
          {brief?.ending && (
            <Row label="达成结局" value={brief.ending}>
              {null}
            </Row>
          )}
          {brief && (brief.location || brief.time) && (
            <Row label={brief.location ? '地点' : '故事时间'} value={brief.location ?? brief.time ?? ''}>
              {brief.location && brief.time ? <div className="text-xs text-muted">{brief.time}</div> : null}
            </Row>
          )}
          {brief?.vars.slice(0, 2).map((v) => (
            <Row key={v.id} label={v.label} value={String(v.value)}>
              {v.min !== null && v.max !== null && v.max > v.min && <Meter value={((v.value - v.min) / (v.max - v.min)) * 100} warm />}
            </Row>
          ))}
        </aside>
      )}
    </section>
  );
}

function Row({ label, value, children }: { label: string; value: string; children: ReactNode }) {
  return (
    <div className="hs-row">
      <div className="flex justify-between gap-3 text-[11.5px] text-muted">
        <span className="truncate">{label}</span>
        <b className="shrink-0 font-medium text-fg tabular-nums">{value}</b>
      </div>
      {children}
    </div>
  );
}

function Meter({ value, warm }: { value: number; warm?: boolean }) {
  return (
    <div className={cx('meter', warm && 'meter-warm')}>
      <i style={{ width: `${Math.max(2, Math.min(100, value))}%` }} />
    </div>
  );
}

/** 还没有世界：一块欢迎的光。 */
function Welcome() {
  return (
    <section className="hero hero-welcome" data-testid="home-welcome">
      <div className="hero-art" aria-hidden>
        <div
          className="hero-art-img"
          style={{
            backgroundImage:
              'radial-gradient(60% 80% at 78% 30%, color-mix(in oklab, var(--color-iri-2) 70%, transparent), transparent 70%), radial-gradient(50% 70% at 95% 95%, color-mix(in oklab, var(--color-iri-4) 60%, transparent), transparent 70%), radial-gradient(40% 60% at 55% 0%, color-mix(in oklab, var(--color-iri-1) 50%, transparent), transparent 70%), linear-gradient(160deg, #0d1020, #07080f)',
          }}
        />
      </div>
      <div className="hero-body">
        <div className="eyebrow">
          <i />
          全自动视觉小说
        </div>
        <h1 className="hero-title">一句话，生成一个世界</h1>
        <p className="hero-log">世界观、角色、地点、剧情图、开场，一口气写好；画面、立绘、音乐和配音跟着生成。然后走进去，和角色们一起把故事演下去。</p>
      </div>
    </section>
  );
}

// ───────────── 一句话创世 ─────────────

function SeedBar({ ready }: { ready: boolean }) {
  const { navigate } = useRouter();
  const { settings } = useSettings();
  const [text, setText] = useState('');
  const [genre, setGenre] = useState<string | null>(null);
  const lens = useLens<HTMLDivElement>({ bezel: 22, dim: 0.8 });
  const genres = (settings?.presets ?? []).filter((p) => p.kind === 'genre' && p.id !== 'random').slice(0, 5);
  const go = () => navigate({ page: 'create', seed: text.trim() || undefined, genre: genre ?? undefined });
  return (
    <div ref={lens} className={cx('seed glass', !ready && 'opacity-70')} data-testid="seed-bar">
      <span className="seed-orb" aria-hidden />
      <input
        className="seed-input"
        value={text}
        disabled={!ready}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.nativeEvent.isComposing && ready) go();
        }}
        placeholder={ready ? '一句话开一个新世界，比如：雨夜的便利店，每天凌晨三点都会来同一个客人' : '先把模型接好（见下方），就能一句话开一个新世界'}
        data-testid="home-seed"
      />
      <div className="flex flex-wrap gap-1.5">
        {genres.map((p) => (
          <button
            key={p.id}
            type="button"
            disabled={!ready}
            className="chip press"
            aria-pressed={genre === p.id}
            onClick={() => setGenre((g) => (g === p.id ? null : p.id))}
            data-testid="home-genre"
          >
            {p.name}
          </button>
        ))}
      </div>
      <Button variant="primary" className="h-9 px-4" data-testid="new-world" disabled={!ready} onClick={go}>
        <Sparkles className="size-3.5" strokeWidth={1.9} />
        创世
      </Button>
    </div>
  );
}

// ───────────── 世界卡片 ─────────────

type ShelfFilter = 'all' | 'played' | 'making';

function Shelf({
  worlds,
  error,
  ready,
  importing,
  onImportPackage,
  onImportFolder,
}: {
  worlds: WorldSummary[] | null;
  error: string | null;
  ready: boolean;
  importing: boolean;
  onImportPackage: () => void;
  onImportFolder: () => void;
}) {
  const { navigate } = useRouter();
  const { jobs } = useGenesis();
  const [filter, setFilter] = useState<ShelfFilter>('all');
  const making = (w: WorldSummary) => !!jobs[w.id] || w.running;
  const all = worlds ?? [];
  const counts = { all: all.length, played: all.filter((w) => w.lastPlay).length, making: all.filter(making).length };
  const shown = all.filter((w) => (filter === 'played' ? w.lastPlay : filter === 'making' ? making(w) : true));
  const items: { value: ShelfFilter; label: string }[] = [
    { value: 'all', label: `全部 ${counts.all}` },
    ...(counts.played ? [{ value: 'played' as const, label: `玩过的 ${counts.played}` }] : []),
    ...(counts.making ? [{ value: 'making' as const, label: `生成中 ${counts.making}` }] : []),
  ];
  // 筛选项没了（比如生成完了）就回到全部
  useEffect(() => {
    if (filter !== 'all' && !counts[filter]) setFilter('all');
  }, [filter, counts[filter]]);

  return (
    <section>
      <div className="mb-3.5 flex flex-wrap items-center gap-3.5">
        <h2 className="text-[15px] font-semibold tracking-wide">我的世界</h2>
        {all.length > 0 && <Segmented size="sm" value={filter} onChange={setFilter} items={items} testIdPrefix="shelf" />}
        <span className="flex-1" />
        <Button size="sm" data-testid="import-world" onClick={onImportPackage} title="导入别人分享的 .advworld（也可以直接拖进窗口、双击打开）">
          <Import className="size-3.5" strokeWidth={1.8} />
          导入世界
        </Button>
        <Button size="sm" variant="ghost" data-testid="import-world-folder" loading={importing} onClick={onImportFolder} title="导入一个世界文件夹（里面有 world.json），比如自带的示例世界">
          {!importing && <FolderInput className="size-3.5" strokeWidth={1.8} />}
          从文件夹导入
        </Button>
      </div>
      {error && <p className="mb-3 text-sm text-err">{error}</p>}
      <div className="world-grid" data-testid="world-list">
        {shown.map((w) => (
          <WorldCard key={w.id} world={w} onOpen={() => navigate({ page: 'world', worldId: w.id })} />
        ))}
        {filter === 'all' && worlds && (
          <button type="button" className="wcard wcard-new press" disabled={!ready} onClick={() => navigate({ page: 'create' })} data-testid="new-world-card">
            <span className="wcard-in">
              <span className="grid justify-items-center gap-2.5 text-center text-[13px] text-muted">
                <span className="new-plus">
                  <Plus className="size-5" strokeWidth={1.8} />
                </span>
                新建世界
                <small className="text-[11.5px] text-faint">{ready ? '一句话，或者一步步来' : '先接好模型'}</small>
              </span>
            </span>
          </button>
        )}
      </div>
    </section>
  );
}

function WorldCard({ world, onOpen }: { world: WorldSummary; onOpen: () => void }) {
  const { jobs } = useGenesis();
  const { hover } = useAmbient();
  const ref = useRef<HTMLButtonElement>(null);
  useTilt(ref);
  // 点开卡片时它就没了，收不到移出的事件：背景回到页面自己的光
  useEffect(() => () => hover(null), [hover]);
  const job = jobs[world.id];
  const steps = { ...world.steps, ...job?.steps };
  const done = GENESIS_STEPS.filter((s) => steps[s.id]?.status === 'done').length;
  const running = !!job || world.running;
  const url = coverUrl(world);
  const art = artStyle(world);
  const badge = running ? (
    <span className="tag">
      生成中 {done}/{GENESIS_STEPS.length}
    </span>
  ) : world.status === 'failed' ? (
    <span className="tag tag-err">生成失败</span>
  ) : GENESIS_STEPS.some((s) => steps[s.id]?.status === 'review') ? (
    <span className="tag tag-accent">等你看</span>
  ) : world.status === 'generating' ? (
    <span className="tag tag-warn">生成中断</span>
  ) : null;
  const sub = [world.genre, world.characterCount > 0 ? `${world.characterCount} 个角色` : null].filter(Boolean).join(' · ') || (world.mode === 'manual' ? '手动创建' : '');

  return (
    <button
      ref={ref}
      type="button"
      onClick={onOpen}
      onPointerEnter={() => hover(url)}
      onPointerLeave={() => hover(null)}
      data-testid="world-card"
      title={world.logline || undefined}
      className={cx('wcard', running && 'making')}
    >
      <span className="wcard-glow" style={art} aria-hidden />
      <span className="wcard-in">
        <span className="wcard-art" style={art} aria-hidden>
          {!url && <span className="wcard-mark">{[...world.title][0]}</span>}
        </span>
        <span className="wcard-top">
          {badge}
          {world.lastPlay && !badge && <span className="tag">{ago(world.lastPlay.updatedAt)}玩过</span>}
        </span>
        <span className="wcard-info">
          <span className="wcard-frost" style={{ '--art': art.backgroundImage } as CSSProperties} aria-hidden />
          <span className="wcard-title">{world.title}</span>
          <span className="wcard-sub">{sub || ' '}</span>
          {running && (
            <span className="wcard-steps" aria-hidden>
              {GENESIS_STEPS.map((s) => (
                <i key={s.id} className={steps[s.id]?.status === 'done' ? 'done' : steps[s.id]?.status === 'running' ? 'now' : ''} />
              ))}
            </span>
          )}
        </span>
      </span>
    </button>
  );
}

/** 卡片随鼠标轻微倾斜（两个方向各一个弹簧），按下缩一点。减少动效时不动。 */
function useTilt(ref: RefObject<HTMLElement | null>) {
  const { reducedMotion } = useAppearance();
  useEffect(() => {
    const el = ref.current;
    if (!el || reducedMotion) return;
    const rx = { x: 0, v: 0 };
    const ry = { x: 0, v: 0 };
    const sc = { x: 1, v: 0 };
    let tx = 0;
    let ty = 0;
    let ts = 1;
    const kick = springLoop((dt) => {
      const m = [stepSpring(rx, tx, 230, 17, dt), stepSpring(ry, ty, 230, 17, dt), stepSpring(sc, ts, 420, 24, dt)].some(Boolean);
      el.style.transform = `perspective(900px) rotateX(${rx.x.toFixed(2)}deg) rotateY(${ry.x.toFixed(2)}deg) scale(${sc.x.toFixed(4)})`;
      return m;
    });
    const move = (e: PointerEvent) => {
      const r = el.getBoundingClientRect();
      const px = (e.clientX - r.left) / r.width;
      const py = (e.clientY - r.top) / r.height;
      tx = -(py - 0.5) * 9;
      ty = (px - 0.5) * 11;
      el.style.setProperty('--cx', `${((0.5 - px) * 16).toFixed(1)}px`);
      el.style.setProperty('--cy', `${((0.5 - py) * 16).toFixed(1)}px`);
      kick();
    };
    const leave = () => {
      tx = 0;
      ty = 0;
      ts = 1;
      el.style.setProperty('--cx', '0px');
      el.style.setProperty('--cy', '0px');
      kick();
    };
    const down = (e: PointerEvent) => {
      if (e.button !== 0) return;
      ts = 0.965;
      kick();
    };
    const up = () => {
      if (ts === 1) return;
      ts = 1;
      kick();
    };
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerleave', leave);
    el.addEventListener('pointerdown', down);
    addEventListener('pointerup', up);
    return () => {
      el.removeEventListener('pointermove', move);
      el.removeEventListener('pointerleave', leave);
      el.removeEventListener('pointerdown', down);
      removeEventListener('pointerup', up);
      el.style.transform = '';
    };
  }, [ref, reducedMotion]);
}
