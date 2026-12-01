/**
 * 读原作（M6 第 3 步，docs/ARCHITECTURE.md 23.3）：原作页上的「读取」「人物」「地点和术语」「时间线」几个标签。
 */
import type {
  SourceChunkView,
  SourceDetail,
  SourceIndexView,
  SourcePeopleEdit,
  SourcePersonDetail,
  SourceReadEstimate,
  SourceReadView,
  SourceSpeechRow,
} from '@auto-adv/engine/api';
import type { IndexThing } from '@auto-adv/schema';
import { BookOpen, CircleAlert, GitFork, Merge, Pause, Pencil, Play, RotateCcw, RotateCw, Scissors, Search, Sparkles, Trash2, Undo2 } from 'lucide-react';
import { type ReactNode, useCallback, useEffect, useMemo, useState } from 'react';
import { engine, errorMessage, isAborted, onConnectionChange } from '../lib/engine.ts';
import { useRouter } from '../lib/router.tsx';
import { useSettings } from '../lib/settings.tsx';
import { formatChars } from './sources.tsx';
import { Badge, Button, Card, ConfirmButton, cx, Empty, Input, Segmented, Select, Spinner, Toggle, useToast } from './ui.tsx';

// ───────────── 订阅和格式 ─────────────

/** 订阅一部原作读到哪了：先拿到现在的，之后每次变化都会更新。引擎重启后自动重新订阅。 */
export function useSourceRead(sourceId: string): SourceReadView | null {
  const [view, setView] = useState<SourceReadView | null>(null);
  const [epoch, setEpoch] = useState(0);
  useEffect(() => onConnectionChange((ok) => ok && setEpoch((n) => n + 1)), []);
  useEffect(() => {
    const ctrl = new AbortController();
    void engine
      .stream('watchSourceRead', { sourceId }, (c) => setView(c.view), ctrl.signal)
      .catch((err) => {
        if (!isAborted(err) && !ctrl.signal.aborted) console.error('[source] 订阅失败：', err);
      });
    return () => ctrl.abort();
  }, [sourceId, epoch]);
  return view && view.sourceId === sourceId ? view : null;
}

/** token 数：不到一万写原数，以上写"12.3 万"。 */
export function formatTokens(n: number): string {
  return n < 10_000 ? n.toLocaleString('zh-CN') : `${(n / 10_000).toFixed(n < 1_000_000 ? 1 : 0)} 万`;
}

const SYMBOL = { CNY: '¥', USD: '$' } as const;
const money = (currency: 'CNY' | 'USD', n: number) => `${SYMBOL[currency]}${n < 1 ? n.toFixed(3) : n.toFixed(2)}`;
const range = (r: [number, number], f: (n: number) => string) => (r[0] === r[1] ? f(r[0]) : `${f(r[0])}～${f(r[1])}`);

const STATUS: Record<SourceChunkView['status'], { label: string; tone: 'neutral' | 'ok' | 'warn' | 'err' | 'accent' }> = {
  read: { label: '读完了', tone: 'ok' },
  other: { label: '别的模型读的', tone: 'neutral' },
  pending: { label: '没读', tone: 'neutral' },
  reading: { label: '在读', tone: 'accent' },
  failed: { label: '没读成', tone: 'err' },
  out: { label: '这次不读', tone: 'neutral' },
};
const PHASE: Record<NonNullable<SourceReadView['phase']>, string> = {
  chunks: '正在读',
  volumes: '正在写每一卷的摘要',
  review: '正在让 AI 复核人物',
  index: '正在整理',
};
const END: Record<NonNullable<SourceReadView['last']>['end'], string> = {
  done: '读完了',
  paused: '暂停了',
  budget: '到了预算，停下了',
  failed: '读完了，有几块没读成',
  error: '出错停下了',
};

/** 读到哪了的一句话（原作页的副标题、原作卡片上用）。 */
export function readLine(read: { done: number; total: number }, kind: string): string {
  if (!read.total) return '';
  if (read.done >= read.total) return kind === 'name' ? '问过 AI 了' : '读完了';
  if (!read.done) return '还没读';
  return `读了 ${read.done}/${read.total} 块`;
}

/** 章节 id → 标题。 */
export function useTitles(detail: SourceDetail): (id: string) => string {
  const map = useMemo(() => new Map(detail.chapters.map((c) => [c.id, c.title])), [detail.chapters]);
  return useCallback((id: string) => map.get(id) ?? '', [map]);
}

/** 一个"出自哪一章"的小链接：点了打开原文的那个位置。 */
export function ChapterLink({ chapter, at, title, onOpen }: { chapter: string; at?: number; title: string; onOpen: (chapter: string, at?: number) => void }) {
  if (!chapter || !title) return null;
  return (
    <button type="button" className="src-ref" title="打开原文" onClick={() => onOpen(chapter, at)} data-testid="source-ref">
      {title}
    </button>
  );
}

// ───────────── 读取 ─────────────

export function ReadTab({
  sourceId,
  detail,
  view,
  onOpenChapter,
}: {
  sourceId: string;
  detail: SourceDetail;
  view: SourceReadView | null;
  onOpenChapter: (chapter: string, at?: number) => void;
}) {
  const toast = useToast();
  const { navigate } = useRouter();
  const { settings } = useSettings();
  const name = detail.manifest.kind === 'name';
  const [until, setUntil] = useState<string | null | undefined>(undefined);
  const [reread, setReread] = useState(false);
  const [est, setEst] = useState<SourceReadEstimate | null>(null);
  const [estErr, setEstErr] = useState<string | null>(null);
  const [budget, setBudget] = useState<{ tokens: number; money: number } | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (settings && !budget) setBudget({ tokens: settings.sources.budgetTokens, money: settings.sources.budgetMoney });
  }, [settings, budget]);
  // 上次读到哪一章为止
  useEffect(() => {
    if (view && until === undefined) setUntil(view.until);
  }, [view, until]);

  const running = view?.state !== 'idle' && !!view;
  const done = view?.done ?? 0;
  const scopeKey = `${String(until)}|${reread}|${done}|${view?.state}|${detail.manifest.updatedAt}|${view?.model}`;
  // biome-ignore lint/correctness/useExhaustiveDependencies: 看 scopeKey
  useEffect(() => {
    if (!view || running || until === undefined) return;
    let live = true;
    engine
      .call('estimateSourceRead', { sourceId, until, rereadOtherModel: reread })
      .then((e) => {
        if (!live) return;
        setEst(e);
        setEstErr(null);
      })
      .catch((err) => live && setEstErr(errorMessage(err)));
    return () => {
      live = false;
    };
  }, [scopeKey]);

  const start = async (chunks?: string[]) => {
    setBusy(true);
    try {
      await engine.call('startSourceRead', {
        sourceId,
        until: until ?? null,
        rereadOtherModel: reread,
        ...(chunks ? { chunks } : {}),
        ...(budget ? { budgetTokens: budget.tokens, budgetMoney: budget.money } : {}),
      });
    } catch (err) {
      toast('err', errorMessage(err));
    } finally {
      setBusy(false);
    }
  };
  const stop = async () => {
    try {
      await engine.call('stopSourceRead', { sourceId });
    } catch (err) {
      toast('err', errorMessage(err));
    }
  };

  if (!view) return <Spinner />;
  const run = view.run;
  const pct = view.total ? Math.round((view.done / view.total) * 100) : 0;
  const storyChapters = detail.chapters.filter((c) => !c.skip && c.role === 'story');
  const nothing = !!est && est.chunks === 0;
  const last = view.last;

  return (
    <div className="flex min-h-0 flex-1 gap-4 px-8 pb-6" data-testid="source-read">
      <div className="w-[400px] shrink-0 space-y-3 overflow-y-auto pb-2">
        <Card className="space-y-4 p-5">
          <div className="flex items-end justify-between gap-3">
            <div>
              <div className="text-xs text-faint">{name ? '凭 AI 的记忆问三次' : '每一块调一次模型'}</div>
              <div className="mt-1 text-2xl font-semibold tabular-nums" data-testid="read-progress">
                {view.done} <span className="text-base font-normal text-muted">/ {view.total} 块</span>
              </div>
            </div>
            {running ? (
              <Button variant="ghost" onClick={() => void stop()} disabled={view.state === 'stopping'} data-testid="read-stop">
                <Pause className="size-4" strokeWidth={1.8} />
                {view.state === 'stopping' ? '正在停' : '暂停'}
              </Button>
            ) : (
              <Button variant="primary" disabled={busy || !view.model || nothing || !!estErr} onClick={() => void start()} data-testid="read-start">
                <Play className="size-4" strokeWidth={1.8} />
                {view.done && !nothing ? '接着读' : view.done ? '都读完了' : '开始读'}
              </Button>
            )}
          </div>
          <div className="read-bar" aria-hidden>
            <span style={{ width: `${pct}%` }} data-running={running || undefined} />
          </div>
          {running && run ? (
            <div className="space-y-1 text-xs text-muted" data-testid="read-running">
              <div className="flex items-center gap-2 text-fg">
                <Spinner className="text-accent" />
                {view.phase ? PHASE[view.phase] : '正在读'}
                {view.phase === 'chunks' && `：这一次读了 ${run.done}/${run.total} 块`}
              </div>
              <div>
                用了 {formatTokens(run.input + run.output)} token
                {run.costs.map((c) => ` · ${money(c.currency, c.amount)}`).join('')}
                {(run.budgetTokens > 0 || run.budgetMoney > 0) && (
                  <span className="text-faint">
                    {' '}
                    （这一次最多 {[run.budgetTokens > 0 ? `${formatTokens(run.budgetTokens)} token` : '', run.budgetMoney > 0 ? money(view.currency ?? 'CNY', run.budgetMoney) : ''].filter(Boolean).join('、')}）
                  </span>
                )}
              </div>
            </div>
          ) : (
            last && (
              <div className={cx('rounded-xl px-3.5 py-2.5 text-xs leading-relaxed', last.end === 'error' || last.end === 'failed' ? 'bg-err/10 text-err' : last.end === 'done' ? 'bg-ok/10 text-ok' : 'bg-warn/10 text-warn')} data-testid="read-last">
                上次{END[last.end]}：读了 {last.chunks} 块，用了 {formatTokens(last.input + last.output)} token
                {last.costs.map((c) => ` · ${money(c.currency, c.amount)}`).join('')}
                {last.message && <div className="mt-0.5 opacity-90">{last.message}</div>}
              </div>
            )
          )}
        </Card>

        {!running && (
          <Card className="space-y-4 p-5" data-testid="read-options">
            <div className="text-xs font-medium text-muted">这一次</div>
            {!name && (
              <div className="space-y-2">
                <Segmented
                  size="sm"
                  value={until ? 'until' : 'all'}
                  onChange={(v) => setUntil(v === 'all' ? null : (until ?? storyChapters.at(-1)?.id ?? null))}
                  items={[
                    { value: 'all', label: '整本' },
                    { value: 'until', label: '读到某一章' },
                  ]}
                  testIdPrefix="read-scope"
                />
                {until && (
                  <Select value={until} onChange={(e) => setUntil(e.target.value)} data-testid="read-until">
                    {storyChapters.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.volume ? `${c.volume} · ` : ''}
                        {c.title}
                      </option>
                    ))}
                  </Select>
                )}
                <p className="text-[11px] leading-relaxed text-faint">整本读一次，以后从哪里切入、建几个世界都不用再读。只读到某一章更省，后面的章节之后可以补读。</p>
              </div>
            )}
            {view.otherModel > 0 && (
              <div className="flex items-start justify-between gap-3">
                <div className="text-xs leading-relaxed text-muted">
                  有 {view.otherModel} 块是用别的模型读的，也用现在的模型重读
                </div>
                <Toggle checked={reread} onChange={setReread} label="用别的模型读过的块也重读" testId="read-reread" />
              </div>
            )}
            {budget && (
              <div className="space-y-1.5">
                <div className="flex items-center gap-1.5 text-xs text-muted">
                  最多用
                  <Input
                    type="number"
                    min={0}
                    className="h-7 w-20 text-xs"
                    value={Math.round(budget.tokens / 10_000)}
                    onChange={(e) => setBudget({ ...budget, tokens: Math.max(0, Math.round(Number(e.target.value) || 0)) * 10_000 })}
                    data-testid="read-budget-tokens"
                  />
                  万 token，或者 {view.currency === 'USD' ? '$' : '¥'}
                  <Input
                    type="number"
                    min={0}
                    className="h-7 w-20 text-xs"
                    value={budget.money}
                    onChange={(e) => setBudget({ ...budget, money: Math.max(0, Number(e.target.value) || 0) })}
                    data-testid="read-budget-money"
                  />
                </div>
                <p className="text-[11px] text-faint">0 是不限。到了就停，之后可以接着读。</p>
              </div>
            )}
            <div className="panel-sunken space-y-1 rounded-xl px-4 py-3 text-xs leading-relaxed" data-testid="read-estimate">
              {estErr ? (
                <span className="text-err">{estErr}</span>
              ) : !est ? (
                <Spinner />
              ) : est.chunks === 0 ? (
                <span className="text-muted">{view.done ? '这次范围里的都读完了。' : '没有要读的。'}</span>
              ) : (
                <>
                  <div className="text-fg">
                    要读 {est.chunks} 块{est.chars ? `（${formatChars(est.chars)}）` : ''}，调用约 {est.calls} 次
                  </div>
                  <div className="text-muted">
                    输入约 {range(est.input, formatTokens)} token，输出约 {range(est.output, formatTokens)} token
                  </div>
                  {est.cost && <div className="text-fg">大约 {range(est.cost.range, (n) => money(est.cost?.currency ?? 'CNY', n))}</div>}
                  {est.unpriced && <div className="text-faint">这个模型在接入点里没填单价，折算不了钱。</div>}
                  {est.reasoningUnknown && <div className="text-faint">这个模型还没有调用记录：要是它会先"想"一大段，输出会多出好几倍。</div>}
                </>
              )}
            </div>
          </Card>
        )}

        <Card className="space-y-2 p-5 text-xs leading-relaxed">
          <div className="font-medium text-muted">读原作的模型</div>
          {view.model ? (
            <div className="text-fg" data-testid="read-model">
              {view.model}
            </div>
          ) : (
            <div className="flex items-center gap-1.5 text-warn">
              <CircleAlert className="size-3.5" strokeWidth={1.8} />
              还没有配「读原作」或「默认」职责的模型
            </div>
          )}
          <p className="text-faint">在设置 → 职责路由里给「读原作」单独选一个（没选就用「默认」）。调用次数多，建议用便宜、上下文长的模型。</p>
          <Button size="sm" variant="ghost" onClick={() => navigate({ page: 'settings', tab: 'roles' })}>
            去设置
          </Button>
        </Card>
      </div>

      <Card className="flex min-w-0 flex-1 flex-col overflow-hidden" data-testid="read-chunks">
        <div className="flex items-center justify-between px-5 pt-4 pb-2">
          <div className="text-sm font-medium">{name ? '问了什么' : '按块看'}</div>
          <div className="text-xs text-faint">
            {view.chunks.filter((c) => c.status === 'failed').length > 0 && `${view.chunks.filter((c) => c.status === 'failed').length} 块没读成 · `}
            {view.chunks.some((c) => c.dropped) && `核对时丢掉了 ${view.chunks.reduce((n, c) => n + (c.dropped?.quotes ?? 0), 0)} 句找不到的台词`}
          </div>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-2">
          {view.chunks.map((c, i) => (
            <div key={c.id} className="chunk-row group" data-status={c.status} data-testid="read-chunk" data-title={c.title}>
              <span className="w-7 shrink-0 text-right text-[11px] text-faint tabular-nums">{i + 1}</span>
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2">
                  {c.chapter ? (
                    <button type="button" className="truncate text-left text-[13px] hover:text-accent-strong" onClick={() => onOpenChapter(c.chapter)}>
                      {c.title}
                    </button>
                  ) : (
                    <span className="truncate text-[13px]">{c.title}</span>
                  )}
                  {c.mode === 'reference' && <Badge>设定</Badge>}
                </div>
                {(c.error || c.model) && (
                  <div className={cx('mt-0.5 truncate text-[11px]', c.error ? 'text-err' : 'text-faint')} title={c.error ?? c.model}>
                    {c.error ?? `${c.model}${c.dropped && (c.dropped.quotes || c.dropped.names) ? ` · 丢掉 ${c.dropped.quotes} 句台词、${c.dropped.names} 个对不上的人名` : ''}`}
                  </div>
                )}
              </div>
              {c.chars > 0 && <span className="shrink-0 text-[11px] text-faint tabular-nums">{formatChars(c.chars)}</span>}
              <span className="shrink-0">
                {c.status === 'reading' ? (
                  <Badge tone="accent">
                    <Spinner className="size-2.5" />
                    在读
                  </Badge>
                ) : (
                  <Badge tone={STATUS[c.status].tone}>{STATUS[c.status].label}</Badge>
                )}
              </span>
              <button
                type="button"
                className="icon-btn shrink-0 opacity-0 group-hover:opacity-100 disabled:hidden"
                disabled={running || c.status === 'reading' || !view.model}
                title={c.status === 'pending' || c.status === 'out' ? '只读这一块' : '重读这一块'}
                aria-label="重读这一块"
                onClick={() => void start([c.id])}
                data-testid="read-chunk-again"
              >
                <RotateCw className="size-3.5" strokeWidth={1.8} />
              </button>
            </div>
          ))}
        </div>
      </Card>
    </div>
  );
}

// ───────────── 人物 ─────────────

/** 名单里含有这个名字（正名或称呼）的人物。 */
const holder = (idx: SourceIndexView, name: string) => idx.people.find((p) => p.name === name || p.aliases.includes(name));

export function PeopleTab({
  sourceId,
  detail,
  idx,
  onIdx,
  selected,
  onSelect,
  onOpenChapter,
}: {
  sourceId: string;
  detail: SourceDetail;
  idx: SourceIndexView;
  onIdx: (v: SourceIndexView) => void;
  selected: string | null;
  onSelect: (id: string | null) => void;
  onOpenChapter: (chapter: string, at?: number) => void;
}) {
  const toast = useToast();
  const [query, setQuery] = useState('');
  const [reviewing, setReviewing] = useState(false);
  const [showReview, setShowReview] = useState(false);
  // 学过的说话方式（文风标签里学的）：人物详情里显示
  const [speech, setSpeech] = useState<Map<string, SourceSpeechRow>>(new Map());
  useEffect(() => {
    let live = true;
    engine
      .call('getSourceStyle', { sourceId })
      .then((v) => live && setSpeech(new Map(v.people.filter((p) => p.learned).map((p) => [p.name, p]))))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [sourceId, idx]);
  const q = query.trim().toLowerCase();
  const rows = useMemo(() => idx.people.filter((p) => !q || [p.name, ...p.aliases].some((n) => n.toLowerCase().includes(q))), [idx.people, q]);
  const current = idx.people.find((p) => p.id === selected) ?? null;
  useEffect(() => {
    if (!current && idx.people[0]) onSelect(idx.people[0].id);
  }, [current, idx.people, onSelect]);

  const edit = async (e: SourcePeopleEdit, follow?: string, done?: string) => {
    try {
      const v = await engine.call('editSourcePeople', { sourceId, edit: e });
      onIdx(v);
      const next = follow ? holder(v, follow) : null;
      onSelect(next?.id ?? v.people[0]?.id ?? null);
      if (done) toast('ok', done);
      return true;
    } catch (err) {
      toast('err', errorMessage(err));
      return false;
    }
  };
  const review = async () => {
    setReviewing(true);
    try {
      const v = await engine.call('reviewSourcePeople', { sourceId });
      onIdx(v);
      toast('ok', `AI 复核完了：并了 ${v.review?.merges ?? 0} 处、拆了 ${v.review?.splits ?? 0} 处`);
    } catch (err) {
      toast('err', errorMessage(err));
    } finally {
      setReviewing(false);
    }
  };

  if (!idx.people.length) {
    return (
      <div className="px-8">
        <Empty title="还没有人物">{idx.notes ? '读过的部分里没找到有名字的人物。' : '先在「读取」里读一遍原作。'}</Empty>
      </div>
    );
  }
  return (
    <div className="flex min-h-0 flex-1 gap-4 px-8 pb-6" data-testid="source-people">
      <Card className="flex w-[320px] shrink-0 flex-col overflow-hidden">
        <div className="space-y-2 px-3 pt-3 pb-2">
          <div className="relative">
            <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-faint" strokeWidth={1.8} />
            <Input className="h-8 pl-8 text-xs" value={query} placeholder={`在 ${idx.people.length} 个人物里找`} onChange={(e) => setQuery(e.target.value)} data-testid="people-search" />
          </div>
          <div className="flex flex-wrap items-center gap-1">
            <Button size="sm" variant="ghost" disabled={reviewing} onClick={() => void review()} data-testid="people-review">
              {reviewing ? <Spinner /> : <Sparkles className="size-3.5" strokeWidth={1.8} />}
              {idx.review ? '再复核一次' : '让 AI 复核'}
            </Button>
            {idx.edits.length > 0 && (
              <>
                <Button size="sm" variant="ghost" onClick={() => void edit({ type: 'undo' }, current?.name, '已撤销上一步')} data-testid="people-undo">
                  <Undo2 className="size-3.5" strokeWidth={1.8} />
                  撤销
                </Button>
                <ConfirmButton variant="ghost" onConfirm={() => void edit({ type: 'reset' }, current?.name, '已清空手动修改')} confirmText="确认清空？" testId="people-reset">
                  <RotateCcw className="size-3.5" strokeWidth={1.8} />
                  清空修改
                </ConfirmButton>
              </>
            )}
          </div>
          {idx.review && (
            <div className="text-[11px] leading-relaxed text-faint" data-testid="people-review-line">
              <button type="button" className="hover:text-fg" onClick={() => setShowReview((v) => !v)}>
                AI 复核过：并了 {idx.review.merges} 处、拆了 {idx.review.splits} 处{idx.review.items.length > 0 && (showReview ? ' ▴' : ' ▾')}
              </button>
              {idx.review.stale && <div className="text-warn">读了更多内容，人物名单变了，可以再复核一次。</div>}
              {showReview && (
                <ul className="mt-1 space-y-1">
                  {idx.review.items.map((it, i) => (
                    // biome-ignore lint/suspicious/noArrayIndexKey: 复核建议没有 id
                    <li key={i} className="panel-sunken rounded-lg px-2.5 py-1.5">
                      <span className="text-muted">{it.op.type === 'merge' ? `并：${it.op.names.join(' + ')}` : it.op.type === 'split' ? `拆出：${it.op.names.join('、')}` : ''}</span>
                      {it.reason && <span>　{it.reason}</span>}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto px-1.5 pb-2">
          {rows.map((p) => (
            <button
              key={p.id}
              type="button"
              className="ch-row"
              data-on={p.id === selected}
              onClick={() => onSelect(p.id)}
              data-testid="person-row"
              data-name={p.name}
            >
              <span className="min-w-0 flex-1">
                <span className="flex items-center gap-1.5 text-[13px]">
                  <span className="truncate">{p.name}</span>
                  {p.edited && <span className="size-1.5 shrink-0 rounded-full bg-accent" title="改过（合并、拆开、改名）" />}
                </span>
                {p.aliases.length > 0 && <span className="block truncate text-[11px] text-faint">{p.aliases.join('、')}</span>}
              </span>
              <span className="shrink-0 text-[11px] text-faint tabular-nums" title={`在 ${p.mentions} 块里出现`}>
                {p.mentions}
              </span>
            </button>
          ))}
          {!rows.length && <p className="px-3 py-6 text-center text-xs text-faint">没有叫「{query}」的人物</p>}
        </div>
        {(idx.memory || idx.nameless > 0) && (
          <p className="border-t border-line px-4 py-2.5 text-[11px] leading-relaxed text-faint">
            {idx.memory ? '凭 AI 的记忆写的，可能记错，也可能混进别的作品。' : `另有 ${idx.nameless} 条没有名字的路人（只有"老板""少年"这类称呼）没列出来。`}
          </p>
        )}
      </Card>
      {current && (
        <PersonDetail
          key={current.id}
          sourceId={sourceId}
          detail={detail}
          idx={idx}
          personId={current.id}
          speech={speech.get(current.name) ?? null}
          onSelect={onSelect}
          onEdit={edit}
          onOpenChapter={onOpenChapter}
        />
      )}
    </div>
  );
}

function PersonDetail({
  sourceId,
  detail,
  idx,
  personId,
  speech,
  onSelect,
  onEdit,
  onOpenChapter,
}: {
  sourceId: string;
  detail: SourceDetail;
  idx: SourceIndexView;
  personId: string;
  speech: SourceSpeechRow | null;
  onSelect: (id: string) => void;
  onEdit: (e: SourcePeopleEdit, follow?: string, done?: string) => Promise<boolean>;
  onOpenChapter: (chapter: string, at?: number) => void;
}) {
  const title = useTitles(detail);
  const [p, setP] = useState<SourcePersonDetail | null>(null);
  const [mode, setMode] = useState<'rename' | 'merge' | 'split' | null>(null);
  const [rename, setRename] = useState('');
  const [mergeWith, setMergeWith] = useState('');
  const [split, setSplit] = useState<string[]>([]);
  useEffect(() => {
    let live = true;
    engine
      .call('getSourcePerson', { sourceId, personId })
      .then((d) => live && setP(d))
      .catch(() => live && setP(null));
    return () => {
      live = false;
    };
  }, [sourceId, personId, idx.builtAt]);
  if (!p) {
    return (
      <Card className="flex-1 p-6">
        <Spinner />
      </Card>
    );
  }
  const names = [p.name, ...p.aliases];
  const others = idx.people.filter((x) => x.id !== p.id);
  const span =
    p.first.chapter && p.last.chapter
      ? p.first.chapter === p.last.chapter
        ? `在「${title(p.first.chapter)}」`
        : `从「${title(p.first.chapter)}」到「${title(p.last.chapter)}」`
      : '';
  const section = (label: string, n: number, body: ReactNode) =>
    n > 0 && (
      <section>
        <h3 className="mb-2 text-xs font-medium text-muted">
          {label} <span className="text-faint">{n}</span>
        </h3>
        {body}
      </section>
    );

  return (
    <Card className="flex min-w-0 flex-1 flex-col overflow-hidden" data-testid="person-detail">
      <div className="border-b border-line px-6 pt-4 pb-3">
        <div className="flex items-start gap-3">
          <div className="min-w-0 flex-1">
            <h2 className="truncate font-serif text-xl font-semibold" data-testid="person-name">
              {p.name}
            </h2>
            {p.aliases.length > 0 && (
              <div className="mt-1.5 flex flex-wrap gap-1" data-testid="person-aliases">
                {p.aliases.map((a) => (
                  <Badge key={a}>{a}</Badge>
                ))}
              </div>
            )}
            <div className="mt-1.5 text-xs text-faint">
              在 {p.mentions} 块里出现{span ? ` · ${span}` : ''}
            </div>
          </div>
          <div className="flex shrink-0 flex-wrap justify-end gap-1">
            <Button size="sm" variant="ghost" onClick={() => (setMode('rename'), setRename(p.name))} data-testid="person-rename">
              <Pencil className="size-3.5" strokeWidth={1.8} />
              改名
            </Button>
            <Button size="sm" variant="ghost" disabled={!others.length} onClick={() => (setMode('merge'), setMergeWith(others[0]?.name ?? ''))} data-testid="person-merge">
              <Merge className="size-3.5" strokeWidth={1.8} />
              合并
            </Button>
            <Button size="sm" variant="ghost" disabled={names.length < 2} onClick={() => (setMode('split'), setSplit([]))} data-testid="person-split">
              <Scissors className="size-3.5" strokeWidth={1.8} />
              拆开
            </Button>
            <ConfirmButton variant="ghost" onConfirm={() => void onEdit({ type: 'drop', name: p.name }, undefined, `「${p.name}」不算人物了`)} confirmText="不是人物？" testId="person-drop">
              <Trash2 className="size-3.5" strokeWidth={1.8} />
              不是人物
            </ConfirmButton>
          </div>
        </div>
        {mode === 'rename' && (
          <form
            className="src-edit mt-3 flex items-center gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              const to = rename.trim();
              if (to && to !== p.name) void onEdit({ type: 'rename', name: p.name, to }, to, `已改名为「${to}」`).then((ok) => ok && setMode(null));
            }}
          >
            <span className="shrink-0 text-xs text-muted">改叫</span>
            <Input autoFocus className="h-8" value={rename} maxLength={60} onChange={(e) => setRename(e.target.value)} data-testid="person-rename-input" />
            <Button size="sm" variant="primary" type="submit" disabled={!rename.trim()} data-testid="person-rename-save">
              保存
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setMode(null)}>
              取消
            </Button>
          </form>
        )}
        {mode === 'merge' && (
          <form
            className="src-edit mt-3 flex items-center gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              if (mergeWith) void onEdit({ type: 'merge', names: [p.name, mergeWith] }, p.name, `已把「${mergeWith}」并进来`).then((ok) => ok && setMode(null));
            }}
          >
            <span className="shrink-0 text-xs text-muted">和这个人是同一个人：</span>
            <Select className="h-8" value={mergeWith} onChange={(e) => setMergeWith(e.target.value)} data-testid="person-merge-with">
              {others.map((o) => (
                <option key={o.id} value={o.name}>
                  {o.name}
                  {o.aliases.length ? `（${o.aliases.slice(0, 3).join('、')}）` : ''}
                </option>
              ))}
            </Select>
            <Button size="sm" variant="primary" type="submit" data-testid="person-merge-go">
              合并
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setMode(null)}>
              取消
            </Button>
          </form>
        )}
        {mode === 'split' && (
          <form
            className="src-edit mt-3 space-y-2"
            onSubmit={(e) => {
              e.preventDefault();
              const rest = names.find((n) => !split.includes(n));
              if (split.length && rest) void onEdit({ type: 'split', names: split }, rest, `已拆出「${split.join('、')}」`).then((ok) => ok && setMode(null));
            }}
          >
            <div className="text-xs text-muted">这几个叫法说的是另一个人（勾上的拆出去；只是一个称呼的话就从他身上去掉）：</div>
            <div className="flex flex-wrap gap-1.5">
              {names.map((n) => (
                <button
                  key={n}
                  type="button"
                  className="src-chip"
                  data-on={split.includes(n) || undefined}
                  onClick={() => setSplit((cur) => (cur.includes(n) ? cur.filter((x) => x !== n) : [...cur, n]))}
                  data-testid="person-split-name"
                >
                  {n}
                </button>
              ))}
            </div>
            <div className="flex gap-2">
              <Button size="sm" variant="primary" type="submit" disabled={!split.length || split.length >= names.length} data-testid="person-split-go">
                拆开
              </Button>
              <Button size="sm" variant="ghost" onClick={() => setMode(null)}>
                取消
              </Button>
            </div>
          </form>
        )}
      </div>
      <div className="min-h-0 flex-1 space-y-6 overflow-y-auto px-6 py-5">
        {section(
          '知道的事',
          p.facts.length,
          <ul className="space-y-1.5" data-testid="person-facts">
            {p.facts.map((f) => (
              <li key={`${f.at}:${f.text}`} className="src-line">
                <span className="min-w-0 flex-1">{f.text}</span>
                <ChapterLink chapter={f.chapter} at={f.at} title={title(f.chapter)} onOpen={onOpenChapter} />
              </li>
            ))}
          </ul>,
        )}
        {section(
          '状态变化',
          p.changes.length,
          <ul className="space-y-1.5" data-testid="person-changes">
            {p.changes.map((f) => (
              <li key={`${f.at}:${f.text}`} className="src-line">
                <span className="min-w-0 flex-1">{f.text}</span>
                <ChapterLink chapter={f.chapter} at={f.at} title={title(f.chapter)} onOpen={onOpenChapter} />
              </li>
            ))}
          </ul>,
        )}
        {section(
          '关系',
          p.relations.length,
          <div className="flex flex-wrap gap-1.5" data-testid="person-relations">
            {p.relations.map((r) => (
              <button
                key={`${r.to || r.name}:${r.relation}`}
                type="button"
                className="src-chip"
                disabled={!r.to}
                onClick={() => r.to && onSelect(r.to)}
                title={r.chapter ? `出自「${title(r.chapter)}」` : undefined}
              >
                <span className="text-fg">{r.name}</span>
                <span className="text-faint">· {r.relation}</span>
              </button>
            ))}
          </div>,
        )}
        {speech && (
          <section data-testid="person-speech">
            <h3 className="mb-2 text-xs font-medium text-muted">
              说话方式 {speech.stale && <span className="text-warn">· 台词变了，可以在「文风」里重学</span>}
            </h3>
            <p className="text-[13.5px] leading-relaxed">{speech.style}</p>
            {speech.examples.length > 0 && (
              <p className="mt-1.5 font-serif text-[14px] leading-relaxed text-muted">{speech.examples.map((x) => `「${x.text}」`).join(' ')}</p>
            )}
          </section>
        )}
        {section(
          '原文台词',
          p.quotes.length,
          <div className="space-y-2" data-testid="person-quotes">
            {p.quotes.map((x) => (
              <figure key={`${x.at}`} className="src-quote">
                <blockquote>「{x.text}」</blockquote>
                <figcaption>
                  <ChapterLink chapter={x.chapter} at={x.at} title={title(x.chapter)} onOpen={onOpenChapter} />
                </figcaption>
              </figure>
            ))}
            <p className="text-[11px] text-faint">台词都是原文里一字不差找得到的（找不到的读的时候就丢掉了），建世界时从这里挑角色的台词例句。</p>
          </div>,
        )}
        {!p.facts.length && !p.quotes.length && !p.relations.length && <p className="text-sm text-faint">这个人物只是被提到，没有更多记录。</p>}
      </div>
    </Card>
  );
}

// ───────────── 地点和术语 ─────────────

export function ThingsTab({ detail, idx, onOpenChapter }: { detail: SourceDetail; idx: SourceIndexView; onOpenChapter: (chapter: string, at?: number) => void }) {
  const title = useTitles(detail);
  const [kind, setKind] = useState<'places' | 'terms'>(idx.places.length || !idx.terms.length ? 'places' : 'terms');
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState<string | null>(null);
  const q = query.trim().toLowerCase();
  const list = (kind === 'places' ? idx.places : idx.terms).filter(
    (t) => !q || t.name.toLowerCase().includes(q) || t.kind.toLowerCase().includes(q) || t.descriptions.some((d) => d.text.toLowerCase().includes(q)),
  );
  if (!idx.places.length && !idx.terms.length) {
    return (
      <div className="px-8">
        <Empty title="还没有地点和术语">{idx.notes ? '读过的部分里没找到。' : '先在「读取」里读一遍原作。'}</Empty>
      </div>
    );
  }
  const card = (t: IndexThing) => {
    const expanded = open === t.id;
    const [first, ...more] = t.descriptions;
    return (
      <div key={t.id} className="src-thing" data-testid="thing-card" data-name={t.name}>
        <div className="flex items-center gap-2">
          <span className="truncate text-[15px] font-semibold">{t.name}</span>
          {t.kind && <Badge>{t.kind}</Badge>}
          <span className="ml-auto shrink-0 text-[11px] text-faint tabular-nums" title={`在 ${t.mentions} 块里出现`}>
            {t.mentions}
          </span>
        </div>
        {first && <p className="mt-1.5 text-[13px] leading-relaxed text-muted">{first.text}</p>}
        {expanded && more.map((d) => <p key={`${d.at}:${d.text}`} className="mt-1 text-[13px] leading-relaxed text-muted">{d.text}</p>)}
        <div className="mt-2 flex items-center gap-2 text-[11px] text-faint">
          {t.first.chapter && (
            <>
              第一次出现
              <ChapterLink chapter={t.first.chapter} at={t.first.at} title={title(t.first.chapter)} onOpen={onOpenChapter} />
            </>
          )}
          {more.length > 0 && (
            <button type="button" className="ml-auto hover:text-fg" onClick={() => setOpen(expanded ? null : t.id)}>
              {expanded ? '收起' : `还有 ${more.length} 句`}
            </button>
          )}
        </div>
      </div>
    );
  };
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3 px-8 pb-6" data-testid="source-things">
      <div className="flex items-center gap-3">
        <Segmented
          size="sm"
          value={kind}
          onChange={setKind}
          items={[
            { value: 'places', label: `地点 ${idx.places.length}` },
            { value: 'terms', label: `术语 ${idx.terms.length}` },
          ]}
          testIdPrefix="things"
        />
        <div className="relative w-64">
          <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-faint" strokeWidth={1.8} />
          <Input className="h-8 pl-8 text-xs" value={query} placeholder="找名字或者说明" onChange={(e) => setQuery(e.target.value)} data-testid="things-search" />
        </div>
        {idx.memory && <span className="text-xs text-faint">凭 AI 的记忆写的，可能不准</span>}
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="grid grid-cols-[repeat(auto-fill,minmax(280px,1fr))] gap-3 pb-2">{list.map(card)}</div>
        {!list.length && <p className="py-10 text-center text-xs text-faint">没有找到</p>}
      </div>
    </div>
  );
}

// ───────────── 时间线 ─────────────

export function TimelineTab({
  detail,
  idx,
  onOpenChapter,
  onOpenPerson,
}: {
  detail: SourceDetail;
  idx: SourceIndexView;
  onOpenChapter: (chapter: string, at?: number) => void;
  onOpenPerson: (id: string) => void;
}) {
  const [min, setMin] = useState<'3' | '2' | '1'>('2');
  const [forks, setForks] = useState(false);
  const names = useMemo(() => new Map(idx.people.map((p) => [p.id, p.name])), [idx.people]);
  const events = idx.events.filter((e) => e.weight >= Number(min) && (!forks || e.fork));
  // 按卷、章分组（原文顺序）
  const groups = useMemo(() => {
    const byChapter = new Map<string, typeof events>();
    for (const e of events) {
      const list = byChapter.get(e.chapter) ?? [];
      list.push(e);
      byChapter.set(e.chapter, list);
    }
    const out: { volume: string; summary: string; chapters: { id: string; title: string; summary: string; events: typeof events }[] }[] = [];
    if (byChapter.has('')) out.push({ volume: '', summary: '', chapters: [{ id: '', title: '', summary: '', events: byChapter.get('') ?? [] }] });
    for (const c of idx.chapters) {
      const evs = byChapter.get(c.id) ?? [];
      if (!evs.length && !c.summary) continue;
      let g = out.at(-1);
      if (!g || g.volume !== c.volume) {
        g = { volume: c.volume, summary: idx.volumes.find((v) => v.name === c.volume)?.summary ?? '', chapters: [] };
        out.push(g);
      }
      g.chapters.push({ id: c.id, title: c.title, summary: c.summary, events: evs });
    }
    return out;
  }, [events, idx.chapters, idx.volumes]);

  if (!idx.events.length && !idx.chapters.some((c) => c.summary)) {
    return (
      <div className="px-8">
        <Empty title="还没有时间线">{idx.notes ? '读过的部分里没有事件（设定资料不抽事件）。' : '先在「读取」里读一遍原作。'}</Empty>
      </div>
    );
  }
  const total = { 3: idx.events.filter((e) => e.weight >= 3).length, 2: idx.events.filter((e) => e.weight >= 2).length, 1: idx.events.length };
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3 px-8 pb-6" data-testid="source-timeline">
      <div className="flex items-center gap-4">
        <Segmented
          size="sm"
          value={min}
          onChange={setMin}
          items={[
            { value: '3', label: `关键 ${total[3]}` },
            { value: '2', label: `重要以上 ${total[2]}` },
            { value: '1', label: `全部 ${total[1]}` },
          ]}
          testIdPrefix="timeline-weight"
        />
        <div className="flex items-center gap-2 text-xs text-muted">
          <Toggle checked={forks} onChange={setForks} label="只看岔路口" testId="timeline-forks" />
          只看岔路口
        </div>
        {idx.memory && <span className="text-xs text-faint">凭 AI 的记忆写的主线，不分章</span>}
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto pr-1">
        <div className="max-w-4xl space-y-6 pb-4">
          {groups.map((g) => (
            <section key={g.volume || '_'} data-testid="timeline-volume">
              {g.volume && (
                <div className="mb-3">
                  <h2 className="font-serif text-lg font-semibold">{g.volume}</h2>
                  {g.summary && (
                    <p className="mt-1 text-[13px] leading-relaxed text-muted" data-testid="volume-summary">
                      {g.summary}
                    </p>
                  )}
                </div>
              )}
              <div className="space-y-4">
                {g.chapters.map((c) => (
                  <div key={c.id || '_'} className="tl-chapter" data-testid="timeline-chapter" data-title={c.title}>
                    {c.title && (
                      <button type="button" className="tl-title" onClick={() => onOpenChapter(c.id)} title="打开原文">
                        <BookOpen className="size-3.5 shrink-0" strokeWidth={1.8} />
                        {c.title}
                      </button>
                    )}
                    {c.summary && <p className="mt-1 text-xs leading-relaxed text-faint">{c.summary}</p>}
                    {c.events.length > 0 && (
                      <ol className="mt-2 space-y-1.5">
                        {c.events.map((e) => (
                          <li key={e.id} className="tl-event" data-weight={e.weight} data-testid="timeline-event">
                            <span className="tl-dot" aria-hidden />
                            <div className="min-w-0 flex-1">
                              <span className="text-[13px] leading-relaxed">{e.text}</span>
                              {e.fork && (
                                <span className="ml-2 inline-flex translate-y-[2px]">
                                  <Badge tone="accent" title="有人做了一个会改变后面走向的决定">
                                    <GitFork className="size-3" strokeWidth={2} />
                                    岔路口
                                  </Badge>
                                </span>
                              )}
                              {(e.who.length > 0 || e.where) && (
                                <div className="mt-0.5 flex flex-wrap items-center gap-x-2 text-[11px] text-faint">
                                  {e.who.map((id) => (
                                    <button key={id} type="button" className="hover:text-accent-strong" onClick={() => onOpenPerson(id)}>
                                      {names.get(id)}
                                    </button>
                                  ))}
                                  {e.where && <span>@ {e.where}</span>}
                                </div>
                              )}
                            </div>
                          </li>
                        ))}
                      </ol>
                    )}
                  </div>
                ))}
              </div>
            </section>
          ))}
          {!events.length && <p className="py-10 text-center text-xs text-faint">没有符合条件的事件</p>}
        </div>
      </div>
    </div>
  );
}
