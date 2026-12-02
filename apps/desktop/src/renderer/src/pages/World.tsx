import type { PlaythroughInfo, PlotCheckResult, StartPlaythroughParams, StepInput, WorldDetail } from '@auto-adv/engine/api';
import { GENESIS_DEPS, GENESIS_STEPS, type GenesisStepId, genesisSteps, type ObserverSettings, PlotScene } from '@auto-adv/schema';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Badge,
  Button,
  Card,
  ConfirmButton,
  cx,
  Empty,
  Field,
  Input,
  PageHeader,
  Select,
  Spinner,
  Tabs,
  useToast,
} from '../components/ui.tsx';
import { ExportWorldDialog } from '../components/share.tsx';
import { perBeatText, WorldUsageCard } from '../components/usage.tsx';
import { engine, errorMessage } from '../lib/engine.ts';
import { formatTime, formatTokens } from '../lib/format.ts';
import { useGenesis } from '../lib/genesis.tsx';
import { useRouter, type WorldTab } from '../lib/router.tsx';
import { useCrumb } from '../lib/shell.tsx';
import { useAmbientBase } from '../lib/ambient.tsx';
import { coverUrl } from '../components/world-art.tsx';
import { useSettings } from '../lib/settings.tsx';
import { AssetsProvider, useAssetsContext } from '../lib/assets.tsx';
import { AssetsTab } from './Assets.tsx';
import { CollectionView } from './Collection.tsx';
import { PlotEditor } from './PlotEditor.tsx';
import { WorldSettingsDialog } from './WorldSettings.tsx';
import {
  CharactersTab,
  EditProvider,
  IssuesCard,
  LocationsTab,
  LoreTab,
  Modal,
  OpeningTab,
  OverviewTab,
  RerollDialog,
  tabOfKey,
  VariablesTab,
  WorldviewTab,
} from './WorldEditor.tsx';

type Tab = WorldTab;

export function WorldPage({ worldId, initialTab, initialScene, initialFocus }: { worldId: string; initialTab?: Tab; initialScene?: string; initialFocus?: string }) {
  const { navigate } = useRouter();
  const genesis = useGenesis();
  const toast = useToast();
  const [world, setWorld] = useState<WorldDetail | null>(null);
  useCrumb(world?.summary.title);
  useAmbientBase(world ? coverUrl(world.summary) : null);
  const [plays, setPlays] = useState<PlaythroughInfo[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab>(initialTab ?? 'overview');
  const [starting, setStarting] = useState(false);
  const [dialog, setDialog] = useState(false);
  const job = genesis.jobs[worldId];
  // 这个世界的创世步骤：同人世界多一步「原作」
  const stepList = genesisSteps(!!world?.manifest.fanfic || !!job?.fanfic);
  // 编辑器里没保存的修改：切标签、离开前先问（20.5）
  const dirty = useRef(new Set<string>());
  const [leaving, setLeaving] = useState<(() => void) | null>(null);
  const setDirty = useCallback((id: string, d: boolean) => {
    if (d) dirty.current.add(id);
    else dirty.current.delete(id);
  }, []);
  const guard = (go: () => void) => {
    if (dirty.current.size) setLeaving(() => go);
    else go();
  };
  const { settings } = useSettings();
  // 这个世界实际用的编辑器设置（全局的，再盖上世界里另设的）
  const downstream = world?.editor.downstream ?? settings?.editor.downstream ?? 'prompt';
  /** 要重抽（或者手动世界里让 AI 写）的步骤；向导停下来时可能是两步一起。 */
  const [rerollSteps, setRerollSteps] = useState<{ steps: GenesisStepId[]; write?: boolean } | null>(null);
  const [cascade, setCascade] = useState(false);
  const [worldSettings, setWorldSettings] = useState(false);
  const [exporting, setExporting] = useState(false);
  // 保存以后：设置成"自动重写"时，马上重写过期的步骤（锁住的保留，20.4）
  const onSaved = useCallback(
    (w: WorldDetail) => {
      setWorld(w);
      if (downstream === 'auto' && w.stale.length && !genesis.jobs[worldId]) genesis.run(worldId, { steps: w.stale.map((x) => x.step) });
    },
    [downstream, genesis, worldId],
  );
  const editCtx = useMemo(() => (world ? { world, onSaved, setDirty } : null), [world, onSaved, setDirty]);

  const load = useCallback(async () => {
    try {
      const w = await engine.call('getWorld', { id: worldId });
      setWorld(w);
      setPlays(w.summary.status === 'ready' ? await engine.call('listPlaythroughs', { worldId }) : []);
      setError(null);
    } catch (err) {
      setError(errorMessage(err));
    }
  }, [worldId]);

  useEffect(() => {
    void load();
  }, [load, genesis.finished]);

  // 从命令面板跳过来：内容出来以后滚到那一块，闪一下
  const loaded = !!world;
  useEffect(() => {
    if (!loaded || !initialFocus) return;
    const t = setTimeout(() => {
      const el = document.querySelector<HTMLElement>(`[data-panel="${CSS.escape(initialFocus)}"]`);
      if (!el) return;
      el.scrollIntoView({ block: 'center', behavior: 'smooth' });
      el.setAttribute('data-flash', '');
      setTimeout(() => el.removeAttribute('data-flash'), 1800);
    }, 120);
    return () => clearTimeout(t);
  }, [loaded, initialFocus]);

  // 生成过程中，每完成一步（或者向导停下来等你看）就刷新一次内容
  const doneCount = stepList.filter((s) => job?.steps[s.id]?.status === 'done' || job?.steps[s.id]?.status === 'review').length;
  useEffect(() => {
    if (job) void load();
  }, [doneCount, load, job]);

  if (error) {
    return (
      <div className="p-8">
        <Empty title="打不开这个世界">{error}</Empty>
        <Button className="mt-4" onClick={() => navigate({ page: 'home' })}>
          返回
        </Button>
      </div>
    );
  }
  if (!world) {
    return (
      <div className="flex h-full items-center justify-center text-muted">
        <Spinner />
      </div>
    );
  }

  // 剧情图编辑器要三栏：占满宽度，右边的周目和创世步骤先收起来
  const wide = tab === 'plot' && !!world.graph && !!editCtx;
  const createPlot = async () => {
    try {
      const r = await engine.call('saveWorldPart', {
        worldId,
        part: 'plot',
        base: world.revs.plot ?? null,
        data: {
          graph: {
            formatVersion: 1,
            premise: '',
            control: 'guided',
            start: 'sc_01',
            chapters: [{ id: 'ch_01', title: '第 1 章' }],
            scenes: [PlotScene.parse({ id: 'sc_01', chapter: 'ch_01', title: '第一幕' })],
            threads: [],
            _meta: { locked: [] },
          },
          scripts: {},
        },
      });
      onSaved(r.world);
    } catch (err) {
      toast('err', errorMessage(err));
    }
  };
  const steps = { ...world.summary.steps, ...job?.steps };
  const running = !!job || world.summary.running;
  const ready = world.summary.status === 'ready' && !running;
  const protagonist = world.characters.find((c) => c.role === 'protagonist');

  // 手写的世界（比如导入的示例）没有创世步骤，不能"继续生成"
  const handmade = Object.keys(world.summary.steps).length === 0 && !running;
  const manual = world.summary.mode === 'manual';
  const incomplete = !handmade && !manual && stepList.some((s) => steps[s.id]?.status !== 'done');
  // 向导停在这几步等你看（20.3）
  const review = running ? [] : stepList.filter((s) => steps[s.id]?.status === 'review').map((s) => s.id as GenesisStepId);
  const lastStop = review.length > 0 && stepList.every((s) => steps[s.id]?.status === 'done' || steps[s.id]?.status === 'review');
  const stepNames = (ids: GenesisStepId[]) => ids.map((id) => `「${stepList.find((x) => x.id === id)?.name ?? id}」`).join('');

  const start = async (p: Omit<StartPlaythroughParams, 'worldId'>) => {
    setStarting(true);
    try {
      const v = await engine.call('startPlaythrough', { worldId, ...p });
      navigate({ page: 'play', worldId, playthroughId: v.playthrough.id });
    } catch (err) {
      toast('err', errorMessage(err));
      setStarting(false);
    }
  };

  const remove = async () => {
    try {
      genesis.cancel(worldId);
      await engine.call('deleteWorld', { id: worldId });
      toast('ok', `已删除「${world.manifest.title}」`);
      navigate({ page: 'home' });
    } catch (err) {
      toast('err', errorMessage(err));
    }
  };

  return (
    <AssetsProvider worldId={worldId}>
    <div className="flex h-full flex-col">
      <PageHeader
        title={world.manifest.title}
        subtitle={world.manifest.logline || (running ? '正在生成……' : '')}
        actions={
          <>
            <Button variant="ghost" onClick={() => guard(() => navigate({ page: 'home' }))}>
              返回
            </Button>
            <Button variant="ghost" onClick={() => setWorldSettings(true)} data-testid="open-world-settings">
              世界设置
            </Button>
            <Button
              variant="ghost"
              disabled={running}
              title={running ? '生成完再导出' : '打成一个 .advworld 文件分享给别人'}
              onClick={() => setExporting(true)}
              data-testid="export-world"
            >
              导出
            </Button>
            <ConfirmButton size="md" variant="ghost" onConfirm={remove} confirmText="确认删除？" testId="delete-world">
              删除世界
            </ConfirmButton>
            <Button variant="primary" data-testid="start-play" disabled={!ready} loading={starting} onClick={() => setDialog(true)}>
              开始新周目
            </Button>
          </>
        }
      />
      <div className="flex-1 overflow-y-auto">
        <div className={cx('mx-auto grid gap-6 py-6', wide ? 'max-w-[1600px] grid-cols-1 px-6' : 'max-w-6xl grid-cols-[1fr_280px] px-8')}>
          <div className="min-w-0 space-y-4">
            {review.length > 0 && (
              <Card className="glass-accent flex items-center gap-4 px-5 py-3.5" data-testid="wizard-review">
                <div className="min-w-0 flex-1">
                  <div className="text-sm font-medium">写好了{stepNames(review)}，看一下再往下</div>
                  <p className="mt-0.5 text-xs leading-relaxed text-muted">
                    哪里不满意直接改（改过的会锁住），或者重抽。满意了点「{lastStop ? '完成' : '继续'}」{lastStop ? '' : '，接着写下一块'}。
                  </p>
                </div>
                <div className="flex shrink-0 gap-1.5">
                  <Button size="sm" variant="ghost" onClick={() => setRerollSteps({ steps: review })} data-testid="wizard-reroll">
                    重抽
                  </Button>
                  {!lastStop && (
                    <Button size="sm" variant="ghost" onClick={() => genesis.run(worldId, { finish: true })} data-testid="wizard-finish">
                      剩下的一口气生成完
                    </Button>
                  )}
                  <Button size="sm" variant="primary" onClick={() => genesis.run(worldId, { confirm: true })} data-testid="wizard-continue">
                    {lastStop ? '完成' : '继续'}
                  </Button>
                </div>
              </Card>
            )}
            {world.stale.length > 0 && downstream === 'prompt' && !running && (
              <StaleBanner world={world} onUpdate={() => genesis.run(worldId, { steps: world.stale.map((x) => x.step) })} onDismiss={() =>
                engine.call('acceptStale', { worldId }).then(setWorld, (err) => toast('err', errorMessage(err)))
              } />
            )}
            <Tabs
              value={tab}
              onChange={(t) => guard(() => setTab(t))}
              items={[
                { value: 'overview', label: '概览' },
                { value: 'worldview', label: '世界观' },
                { value: 'characters', label: `角色 ${world.characters.length || ''}` },
                { value: 'locations', label: `地点 ${world.locations.length || ''}` },
                { value: 'plot', label: '剧情图' },
                { value: 'variables', label: '数值' },
                ...(world.graph ? [{ value: 'collection' as const, label: '收集' }] : []),
                { value: 'assets', label: <AssetsTabLabel /> },
                { value: 'lore', label: `设定集 ${world.lore.length || ''}` },
                { value: 'opening', label: '开场' },
              ]}
            />
            {editCtx && (
              <EditProvider value={editCtx}>
                {!world.editable && (
                  <p className="text-xs text-faint">正在生成，生成完才能编辑。</p>
                )}
                {tab === 'overview' && <OverviewTab />}
                {tab === 'worldview' && <WorldviewTab />}
                {tab === 'characters' && <CharactersTab />}
                {tab === 'locations' && <LocationsTab />}
                {tab === 'variables' && <VariablesTab />}
                {tab === 'lore' && <LoreTab />}
                {tab === 'opening' && <OpeningTab />}
                {tab === 'plot' && world.graph && <PlotEditor initialScene={initialScene} />}
              </EditProvider>
            )}
            {tab === 'plot' && !world.graph && (
              <Empty title="剧情图还没有生成">
                观察模式和剧情 ADV 都按剧情图一幕一幕推进故事。
                {world.editable && (
                  <Button className="mt-3" size="sm" data-testid="plot-create" onClick={() => void createPlot()}>
                    自己从头写一张
                  </Button>
                )}
              </Empty>
            )}
            {tab === 'collection' && <CollectionView worldId={worldId} />}
            {tab === 'assets' && <AssetsTab worldId={worldId} />}
          </div>

          <div className={cx('space-y-4', wide && 'hidden')}>
            {world.summary.status === 'ready' && (
              <Card className="p-4">
                <div className="mb-3 text-xs font-medium text-muted">周目</div>
                {plays.length === 0 && <p className="text-sm text-faint">还没有开始过。点右上角「开始新周目」。</p>}
                <div className="space-y-2">
                  {plays.map((p) => (
                    <div key={p.id} className="panel rounded-lg p-3" data-testid="playthrough">
                      <div className="flex items-center justify-between gap-2">
                        <span className="flex min-w-0 items-center gap-1.5">
                          <span className="truncate text-sm font-medium">{p.title}</span>
                          {p.mode === 'observer' && <Badge tone="accent">观察</Badge>}
                          {p.mode === 'adv' && <Badge tone="ok">剧情 ADV</Badge>}
                        </span>
                        <span className="shrink-0 text-xs text-faint">{formatTime(p.updatedAt)}</span>
                      </div>
                      <p className="mt-1 line-clamp-2 text-xs text-muted">{p.preview}</p>
                      {p.usage.calls > 0 && (
                        <p className="mt-1 text-[11px] text-faint" data-testid="playthrough-usage">
                          已用 {formatTokens(p.usage.inputTokens + p.usage.outputTokens)} tokens · {p.usage.calls} 次调用
                          {perBeatText(p.usage) && <span className="block">{perBeatText(p.usage)}</span>}
                        </p>
                      )}
                      <div className="mt-2 flex gap-1.5">
                        <Button
                          size="sm"
                          variant="primary"
                          onClick={() => navigate({ page: 'play', worldId, playthroughId: p.id })}
                        >
                          继续
                        </Button>
                        <ConfirmButton
                          onConfirm={() =>
                            engine
                              .call('deletePlaythrough', { worldId, playthroughId: p.id })
                              .then(load, (err) => toast('err', errorMessage(err)))
                          }
                        >
                          删除
                        </ConfirmButton>
                      </div>
                    </div>
                  ))}
                </div>
              </Card>
            )}

            <IssuesCard issues={world.issues} world={world} onJump={(key) => guard(() => setTab(tabOfKey(key)))} />
            {handmade && (
              <Card className="p-4 text-xs leading-relaxed text-muted">
                这是一个手写的世界（不是一键创世生成的）。
                {world.graph && <PlotCheckSummary check={world.plotCheck} className="mt-2" />}
              </Card>
            )}
            {!handmade && (
            <Card className="p-4" data-testid="genesis-steps">
              <div className="mb-3 flex items-center justify-between">
                <span className="text-xs font-medium text-muted">创世步骤</span>
                {running ? (
                  <Button size="sm" variant="ghost" onClick={() => genesis.cancel(worldId)}>
                    停止
                  </Button>
                ) : review.length ? null : (
                  incomplete && (
                    <Button size="sm" variant="primary" data-testid="resume-genesis" onClick={() => genesis.run(worldId)}>
                      {world.summary.status === 'failed' ? '重试失败的步骤' : '继续生成'}
                    </Button>
                  )
                )}
              </div>
              <ul className="space-y-1">
                {stepList.map((s) => {
                  const st = steps[s.id];
                  const chars = job?.progress[s.id];
                  const stale = !running && world.stale.some((x) => x.step === s.id);
                  return (
                    <li key={s.id} className="group" data-step={s.id} data-status={st?.status ?? 'pending'} data-stale={stale ? 'true' : undefined}>
                      <div className="flex h-8 items-center gap-2 text-sm">
                        <StepIcon status={st?.status} />
                        <span className={cx(st?.status === 'done' || st?.status === 'review' ? 'text-fg' : 'text-muted')}>{s.name}</span>
                        {st?.status === 'review' && <span className="text-[11px] text-accent-strong">等你看</span>}
                        {stale && (
                          <span title="上游改过，这一步还是按改之前写的" className="text-[11px] text-warn">
                            过期
                          </span>
                        )}
                        {st?.status === 'running' && chars ? (
                          <span className="text-xs text-faint">{chars} 字</span>
                        ) : null}
                        {(st?.status === 'done' || st?.status === 'review') && !running && world.editable && (
                          <Button
                            size="sm"
                            variant="ghost"
                            className="ml-auto opacity-0 transition-opacity group-hover:opacity-100 focus:opacity-100"
                            title="重新生成这一步，锁住的内容留下"
                            data-testid={`reroll-step-${s.id}`}
                            onClick={() => {
                              setCascade(downstream === 'auto' && st.status === 'done');
                              setRerollSteps({ steps: [s.id as GenesisStepId] });
                            }}
                          >
                            重抽
                          </Button>
                        )}
                        {manual && st?.status !== 'done' && st?.status !== 'running' && !running && world.editable && (
                          <Button
                            size="sm"
                            variant="ghost"
                            className="ml-auto"
                            title="按世界里已有的内容让 AI 写这一块，锁住的留下"
                            data-testid={`write-step-${s.id}`}
                            onClick={() => {
                              setCascade(false);
                              setRerollSteps({ steps: [s.id as GenesisStepId], write: true });
                            }}
                          >
                            让 AI 写
                          </Button>
                        )}
                      </div>
                      {st?.status === 'failed' && st.error && (
                        <p className="mb-1 ml-6 text-xs leading-relaxed break-all text-err">{st.error}</p>
                      )}
                    </li>
                  );
                })}
              </ul>
              {ready && incomplete && !review.length && (
                <p className="mt-3 border-t border-line pt-3 text-xs leading-relaxed text-faint">
                  这个世界是旧版本生成的，缺少剧情图。点「继续生成」补上，观察模式和剧情 ADV 会按它推进故事；已有的内容不会变。
                </p>
              )}
              {manual && (
                <p className="mt-3 border-t border-line pt-3 text-xs leading-relaxed text-faint">
                  手动建的世界：每一块都可以在左边自己写。点「让 AI 写」只写这一块，已经有的、锁住的留下；前面的块没写也行，AI 按已有的内容来。
                </p>
              )}
              {ready && protagonist && (
                <p className="mt-3 border-t border-line pt-3 text-xs leading-relaxed text-faint">
                  主角：<span className="text-muted">{protagonist.name}</span>（自由对话里由你扮演）
                </p>
              )}
            </Card>
            )}
            <WorldUsageCard worldId={worldId} version={world} />
          </div>
        </div>
      </div>
      {leaving && (
        <Modal onClose={() => setLeaving(null)} testId="unsaved-dialog">
          <div className="mb-2 text-base font-semibold">有没保存的修改</div>
          <p className="text-sm text-muted">离开以后，这次改的内容就没了。</p>
          <div className="mt-5 flex justify-end gap-2">
            <Button
              variant="danger"
              data-testid="discard-changes"
              onClick={() => {
                dirty.current.clear();
                const go = leaving;
                setLeaving(null);
                go();
              }}
            >
              不要了
            </Button>
            <Button variant="primary" onClick={() => setLeaving(null)}>
              接着改
            </Button>
          </div>
        </Modal>
      )}
      {rerollSteps && (() => {
        const ids = rerollSteps.steps;
        const one = ids.length === 1 ? ids[0] : undefined;
        // 下游已经写过的才问要不要一起重写（向导里下游还没写）
        const below = one ? downstreamOf(one).filter((id) => steps[id]?.status === 'done') : [];
        return (
          <RerollDialog
            testId="reroll-step-dialog"
            title={rerollSteps.write ? `让 AI 写${stepNames(ids)}` : `重抽${stepNames(ids)}${one ? '这一步' : ''}`}
            detail={<StepsRerollText world={world} steps={ids} write={rerollSteps.write} />}
            confirmLabel={rerollSteps.write ? '写' : '重抽'}
            extra={
              one &&
              below.length > 0 && (
                <label className="mt-3 flex items-start gap-2 text-sm text-muted">
                  <input type="checkbox" className="mt-1" checked={cascade} onChange={(e) => setCascade(e.target.checked)} data-testid="reroll-cascade" />
                  <span>
                    下游的{below.map((id) => GENESIS_STEPS.find((x) => x.id === id)?.name).join('、')}也一起重写
                    <span className="block text-xs text-faint">不勾的话，它们会标成"过期"，之后可以一起更新。</span>
                  </span>
                </label>
              )
            }
            onClose={() => setRerollSteps(null)}
            onConfirm={(note) => genesis.run(worldId, { ...(cascade && one ? { from: one } : { steps: ids }), ...(note ? { note } : {}) })}
          />
        );
      })()}
      {worldSettings && <WorldSettingsDialog world={world} onClose={() => setWorldSettings(false)} onSaved={setWorld} />}
      {exporting && <ExportWorldDialog worldId={worldId} title={world.manifest.title} fanfic={!!world.manifest.fanfic} unsaved={dirty.current.size > 0} onClose={() => setExporting(false)} />}
      {dialog && (
        <StartDialog
          hasPlot={!!world.graph}
          hasOpening={!!world.opening}
          plotCheck={world.graph ? world.plotCheck : null}
          starting={starting}
          onCancel={() => setDialog(false)}
          onStart={(p) => void start(p)}
        />
      )}
    </div>
    </AssetsProvider>
  );
}

/** 标签上的素材进度："素材 3 / 6"。 */
function AssetsTabLabel() {
  const v = useAssetsContext()?.view;
  if (!v || v.counts.total === 0) return <>素材</>;
  return (
    <>
      素材 {v.counts.done}/{v.counts.total}
    </>
  );
}

const DEFAULT_OBSERVER: Pick<ObserverSettings, 'strategy' | 'focus' | 'budgetTokens'> = {
  strategy: 'merged',
  focus: 'protagonist',
  budgetTokens: 2_000_000,
};

type StartMode = 'chat' | 'observer' | 'adv';

function StartDialog({
  hasPlot,
  hasOpening,
  plotCheck,
  starting,
  onCancel,
  onStart,
}: {
  hasPlot: boolean;
  hasOpening: boolean;
  /** 剧情图的结构检查；没有剧情图为 null。 */
  plotCheck: PlotCheckResult | null;
  starting: boolean;
  onCancel: () => void;
  onStart: (p: Omit<StartPlaythroughParams, 'worldId'>) => void;
}) {
  const advOk = !!plotCheck?.ok;
  const [mode, setMode] = useState<StartMode>(!hasOpening && advOk ? 'adv' : 'chat');
  const [obs, setObs] = useState(DEFAULT_OBSERVER);
  const blocked = (m: StartMode) => (m === 'adv' ? !advOk : !hasOpening);
  const option = (value: StartMode, title: string, desc: string) => (
    <button
      type="button"
      data-testid={`mode-${value}`}
      disabled={blocked(value)}
      onClick={() => setMode(value)}
      data-on={mode === value}
      className="choice-card flex-1 rounded-xl p-4 text-left disabled:cursor-not-allowed disabled:opacity-40"
    >
      <div className="text-sm font-medium">{title}</div>
      <p className="mt-1 text-xs leading-relaxed text-muted">{desc}</p>
    </button>
  );
  return (
    <Modal onClose={onCancel} testId="start-dialog">
      <div className="mb-4 text-base font-semibold">开始新周目</div>
      <div className="flex gap-3">
        {option('chat', '自由对话', '你扮演主角，和角色们你一言我一语地推进故事。')}
        {option('observer', '观察模式', 'AI 们自己演，故事自动展开。你可以随时下导演指令、对角色说悄悄话，或者接管一个角色。')}
        {option('adv', '剧情 ADV', '按剧情图推进，在岔路做选择、掷骰检定，走向不同的结局。')}
      </div>
      {mode === 'adv' && (
        <p className="mt-4 text-xs leading-relaxed text-muted">
          有手写剧本的幕照剧本播放；没有剧本的幕由 AI 演出，每一拍给你几个选项，你也可以直接输入想做的事（需要先在设置里配好模型）。背景、立绘和 CG 先用占位图。
        </p>
      )}
      {plotCheck && !plotCheck.ok && (
        <p className="mt-4 text-xs leading-relaxed text-warn">
          剧情图没有通过结构检查，暂时不能玩剧情 ADV：{plotCheck.errors[0]?.message}
          {plotCheck.errors.length > 1 ? `（共 ${plotCheck.errors.length} 个问题）` : ''}
        </p>
      )}
      {!hasOpening && <p className="mt-4 text-xs leading-relaxed text-faint">这个世界没有开场，只能玩剧情 ADV。</p>}
      {mode === 'observer' && (
        <div className="mt-5 grid grid-cols-2 gap-4">
          <Field label="演出方式">
            <Select value={obs.strategy} onChange={(e) => setObs({ ...obs, strategy: e.target.value as ObserverSettings['strategy'] })}>
              <option value="merged">合并（快、省）</option>
              <option value="split">分演（每个角色单独演）</option>
            </Select>
          </Field>
          <Field label="视角">
            <Select value={obs.focus} onChange={(e) => setObs({ ...obs, focus: e.target.value as ObserverSettings['focus'] })}>
              <option value="protagonist">围绕主角</option>
              <option value="ensemble">群像</option>
            </Select>
          </Field>
          <Field label="token 预算" hint={`用到 ${formatTokens(obs.budgetTokens)} 自动停下，0 表示不限`} className="col-span-2">
            <Input
              type="number"
              min={0}
              step={100000}
              value={obs.budgetTokens}
              onChange={(e) => setObs({ ...obs, budgetTokens: Number(e.target.value || 0) })}
            />
          </Field>
          {!hasPlot && (
            <p className="col-span-2 text-xs leading-relaxed text-warn">
              这个世界还没有剧情图，导演只能自由发挥。建议先在「创世步骤」里点「继续生成」补上。
            </p>
          )}
        </div>
      )}
      <div className="mt-6 flex justify-end gap-2">
        <Button variant="ghost" onClick={onCancel}>
          取消
        </Button>
        <Button
          variant="primary"
          data-testid="start-confirm"
          loading={starting}
          disabled={blocked(mode)}
          onClick={() => onStart(mode === 'observer' ? { mode, observer: obs } : { mode })}
        >
          {mode === 'observer' ? '开始观看' : '开始'}
        </Button>
      </div>
    </Modal>
  );
}

function StepIcon({ status }: { status: string | undefined }) {
  if (status === 'running') return <Spinner className="text-accent-strong" />;
  return (
    <span
      className={cx(
        'flex size-3.5 items-center justify-center text-xs',
        status === 'done' && 'text-ok',
        status === 'failed' && 'text-err',
        status === 'review' && 'text-accent-strong',
        (!status || status === 'pending') && 'text-faint',
      )}
    >
      {status === 'done' ? '✓' : status === 'failed' ? '✕' : status === 'review' ? '◆' : '○'}
    </span>
  );
}

function PlotCheckSummary({ check, className }: { check: PlotCheckResult | null; className?: string }) {
  if (!check) return null;
  const issues = [...check.errors.map((e) => ({ ...e, err: true })), ...check.warnings.map((w) => ({ ...w, err: false }))];
  return (
    <div className={cx('space-y-1', className)} data-testid="plot-check">
      <div className={cx('font-medium', check.ok ? (check.warnings.length ? 'text-warn' : 'text-ok') : 'text-err')}>
        {check.ok
          ? `剧情图检查通过${check.warnings.length ? `（${check.warnings.length} 个警告）` : ''}`
          : `剧情图有 ${check.errors.length} 个错误，修好之前不能玩剧情 ADV`}
      </div>
      {issues.slice(0, 8).map((i, n) => (
        <div key={n} className={cx('break-all', i.err ? 'text-err/90' : 'text-warn/90')}>
          {i.scene ? `${i.scene}${i.line ? `:${i.line}` : ''} ` : ''}
          {i.message}
        </div>
      ))}
      {issues.length > 8 && <div className="text-faint">……还有 {issues.length - 8} 条</div>}
    </div>
  );
}

const INPUT_NAMES: Record<StepInput, string> = {
  seed: '世界选项',
  fanfic: '原作',
  brief: '简报',
  worldview: '世界观',
  characters: '角色',
  locations: '地点',
  plot: '剧情图',
};

const stepName = (id: GenesisStepId) => GENESIS_STEPS.find((x) => x.id === id)?.name ?? id;

/** 依赖某一步的所有步骤（不含它自己）。 */
function downstreamOf(step: GenesisStepId): GenesisStepId[] {
  const out = new Set<GenesisStepId>([step]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const { id } of GENESIS_STEPS) {
      if (!out.has(id) && GENESIS_DEPS[id].some((d) => out.has(d))) {
        out.add(id);
        grew = true;
      }
    }
  }
  out.delete(step);
  return [...out];
}

/** 上游改过的提示（20.4"过期"）：「更新这几步」按新的上游重写（锁住的保留），「不用了」接受现状。 */
function StaleBanner({ world, onUpdate, onDismiss }: { world: WorldDetail; onUpdate: () => void; onDismiss: () => void }) {
  const changed = [...new Set(world.stale.flatMap((x) => x.changed))].map((k) => INPUT_NAMES[k]);
  return (
    <Card className="flex items-center gap-3 border-warn/30 p-3 text-sm" data-testid="stale-banner">
      <span className="flex-1 leading-relaxed text-muted">
        <span className="text-fg">{changed.join('、')}</span>改过了，{world.stale.map((x) => stepName(x.step)).join('、')}还是按改之前写的。世界照样能玩。
      </span>
      <Button size="sm" variant="ghost" onClick={onDismiss} data-testid="stale-dismiss">
        不用了
      </Button>
      <Button size="sm" variant="primary" onClick={onUpdate} title="按新的内容重写这几步，锁住的留下" data-testid="stale-update">
        更新这几步
      </Button>
    </Card>
  );
}

/** 重抽一整步时说明哪些会留下（20.4 的表）。 */
/** 重抽这一步时留下什么。 */
function stepKeepText(world: WorldDetail, step: GenesisStepId): string {
  const count = (list: { _meta: { locked: string[] } }[]) => {
    const kept = list.filter((x) => x._meta.locked.length);
    return { kept: kept.length, full: kept.filter((x) => x._meta.locked.includes('*')).length };
  };
  let keep = '';
  switch (step) {
    case 'brief': {
      const n = (world.brief?._meta.locked.length ?? 0) + (world.style?._meta.locked.length ?? 0) + world.manifest.locked.filter((x) => x === 'title' || x === 'logline').length;
      keep = n ? `简报和风格里锁住的 ${n} 项原样留下。` : '';
      break;
    }
    case 'worldview':
      keep = world.manifest.locked.includes('worldview') ? '世界观整篇锁着，不会重写。' : '';
      break;
    case 'cast':
    case 'locations':
    case 'lore': {
      const list = step === 'cast' ? world.characters : step === 'locations' ? world.locations : world.lore;
      const noun = step === 'cast' ? '角色' : step === 'locations' ? '地点' : '设定';
      const c = count(list);
      keep = c.kept
        ? `有锁的 ${c.kept} 个${noun}留下，id 不变${c.full ? `（整个锁住的 ${c.full} 个原样不动）` : ''}；其余的换成新的。`
        : `没有锁住的${noun}，全部换成新的。想留下哪个，先在${noun}那一页点它的锁。`;
      break;
    }
    case 'plot':
      keep = world.graph?._meta.locked.includes('*')
        ? '剧情图整张锁着，不会重写。'
        : world.manifest.locked.includes('variables')
          ? '数值表锁着，新的剧情图只用这些数值。'
          : '';
      break;
    case 'opening':
      keep = world.opening?._meta.locked.length ? `开场里锁住的 ${world.opening._meta.locked.length} 项原样留下。` : '';
      break;
  }
  return keep;
}

/** 重抽（或者让 AI 写）几步时的说明。 */
function StepsRerollText({ world, steps, write }: { world: WorldDetail; steps: GenesisStepId[]; write?: boolean }) {
  const keeps = steps.map((id) => {
    const keep = stepKeepText(world, id);
    return keep && steps.length > 1 ? `「${GENESIS_STEPS.find((x) => x.id === id)?.name}」：${keep}` : keep;
  });
  return (
    <>
      {write ? '按世界里已有的内容写这一块，可以附一句要求。' : `重新生成${steps.length > 1 ? '这几步' : '这一步'}，可以附一句要求。`}
      {keeps.join('')}
      {write ? '已经有的、锁住的留下。' : '换下来的内容进历史版本，不满意可以退回去。'}
    </>
  );
}
