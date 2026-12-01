/**
 * 剧情图编辑器（M5 第 3 步，docs/ARCHITECTURE.md 20.6）：左边幕列表，中间能拖动和连线的图，右边表单。
 * 改的是草稿，「保存」才写进世界；结构检查一直开着，有错误的幕在图上标红。
 * 图用 SVG 自己画：拖幕、滚轮缩放、拖空白处平移、从幕右边的圆点拉线加出口、拖线的终点改目标、
 * 删除键删掉选中的幕或出口、双击空白处加一幕、右键菜单。幕的位置单独存（plot/layout.json）。
 */
import type { PlotAssistOp, PlotAssistResult, WorldDetail } from '@auto-adv/engine/api';
import { parseAdv } from '@auto-adv/engine/adv';
import { checkPlot, type PlotIssue } from '@auto-adv/engine/plotcheck';
import { autoLayout, NODE, nextSceneId, type PlotRef, type Positions, removeScene, sceneRefs } from '@auto-adv/engine/plotedit';
import { PLOT_LIMITS, PlotGraph, PlotScene } from '@auto-adv/schema';
import { Minus, Plus, Scan } from 'lucide-react';
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Badge, Button, cx, Input, Segmented, Select, Spinner, Textarea, useToast } from '../components/ui.tsx';
import { engine, errorMessage, isAborted } from '../lib/engine.ts';
import { useRouter } from '../lib/router.tsx';
import { ENDING_KIND, ExitForm, GraphForm, sceneName, SceneForm, ScenePreview, ScriptEditor } from './PlotForms.tsx';
import { HistoryDialog, type LockApi, LockIcon, Modal, same, useEdit } from './WorldEditor.tsx';

type Draft = { graph: PlotGraph; scripts: Record<string, string> };
type Sel = { kind: 'scene'; id: string } | { kind: 'exit'; from: string; index: number } | { kind: 'graph' };
type Issue = PlotIssue & { error: boolean };

const GRID = 16;
const isLocked = (locked: readonly string[], path: string) => locked.includes('*') || locked.some((x) => x === path || path.startsWith(`${x}.`));
const getField = (s: PlotScene, path: string) => (s as unknown as Record<string, unknown>)[path];
/** 结局是对象：引擎按 ending.kind、ending.text 这样的路径记锁，"不锁"也要按这几个路径给。 */
const expandKeys = (keys: Iterable<string>) => [...keys].flatMap((k) => (k.endsWith(':ending') ? [k, `${k}.kind`, `${k}.text`, `${k}.hidden`] : [k]));

export function PlotEditor({ initialScene }: { initialScene?: string }) {
  const { world, onSaved, setDirty } = useEdit();
  const { navigate } = useRouter();
  const toast = useToast();
  // 这个世界实际用的编辑器设置（全局的，再盖上世界里另设的）
  const ed = world.editor;
  const autoLock = ed.autoLock;
  const readOnly = !world.editable;
  const worldId = world.manifest.id;

  const saved: Draft = useMemo(() => ({ graph: world.graph as PlotGraph, scripts: world.scripts }), [world.graph, world.scripts]);
  const [draft, setDraft] = useState<Draft>(saved);
  const [layout, setLayout] = useState<Positions>(() => autoLayout(saved.graph, world.layout, false));
  const [sel, setSel] = useState<Sel>(() =>
    initialScene && saved.graph.scenes.some((s) => s.id === initialScene) ? { kind: 'scene', id: initialScene } : saved.graph.scenes.length ? { kind: 'scene', id: saved.graph.start } : { kind: 'graph' },
  );
  const [page, setPage] = useState<'form' | 'script'>('form');
  const [focusLine, setFocusLine] = useState<number | null>(null);
  const [unlocked, setUnlocked] = useState<Set<string>>(new Set());
  const [written, setWritten] = useState<Set<string>>(new Set());
  const [aiChanged, setAiChanged] = useState<Set<string>>(new Set());
  const [json, setJson] = useState<string | null>(null);
  const [jsonError, setJsonError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [history, setHistory] = useState<'plot' | `script:${string}` | null>(null);
  const [deleting, setDeleting] = useState<{ id: string; refs: PlotRef[] } | null>(null);
  const [trial, setTrial] = useState<string | null>(null);
  const [assist, setAssist] = useState<PlotAssistOp | null>(null);
  const [menu, setMenu] = useState<{ id: string; x: number; y: number } | null>(null);

  const dirty = !same(draft, saved) || json !== null;
  const dirtyRef = useRef(dirty);
  dirtyRef.current = dirty;
  useEffect(() => {
    setDirty('plot', dirty);
    return () => setDirty('plot', false);
  }, [dirty, setDirty]);
  // 别处改了世界（重抽了剧情图等）：草稿没改过就跟着换
  useEffect(() => {
    if (!dirtyRef.current) setDraft(saved);
  }, [saved]);

  const graph = draft.graph;
  const byId = useMemo(() => new Map(graph.scenes.map((s) => [s.id, s])), [graph.scenes]);
  // 新的幕（AI 加的、JSON 里写的）还没有位置：接着已有的排
  useEffect(() => {
    if (graph.scenes.some((s) => !layout[s.id])) setLayout((l) => autoLayout(graph, l, false));
  }, [graph, layout]);

  // ───── 结构检查：每改一处就跑一次 ─────
  const parsed = useMemo(
    () => new Map(Object.entries(draft.scripts).filter(([id, t]) => t.trim() && byId.has(id)).map(([id, t]) => [id, parseAdv(t)])),
    [draft.scripts, byId],
  );
  const check = useMemo(
    () => checkPlot({ graph, variables: world.variables, scripts: parsed, characters: world.characters, locations: world.locations }),
    [graph, parsed, world.variables, world.characters, world.locations],
  );
  const issues: Issue[] = useMemo(() => [...check.errors.map((e) => ({ ...e, error: true })), ...check.warnings.map((w) => ({ ...w, error: false }))], [check]);
  const errorScenes = useMemo(() => new Set(check.errors.flatMap((e) => (e.scene ? [e.scene] : []))), [check]);

  // ───── 草稿的修改 ─────
  const setGraph = (fn: (g: PlotGraph) => PlotGraph) => setDraft((d) => ({ ...d, graph: fn(d.graph) }));
  const putScene = (scene: PlotScene) => setGraph((g) => ({ ...g, scenes: g.scenes.map((s) => (s.id === scene.id ? scene : s)) }));
  const savedScene = (id: string) => saved.graph.scenes.find((s) => s.id === id) ?? PlotScene.parse({ id });

  const lockOf = (id: string): LockApi => {
    const scene = byId.get(id);
    const locked = scene?._meta?.locked ?? [];
    const changed = (path: string) =>
      path === 'script' ? (saved.scripts[id] ?? '') !== (draft.scripts[id] ?? '') : !!scene && !same(getField(scene, path), getField(savedScene(id), path));
    const key = (path: string) => `${id}:${path}`;
    const api: LockApi = {
      state: (path) => {
        if (isLocked(locked, path)) return 'locked';
        return autoLock && changed(path) && !unlocked.has(key(path)) && !written.has(key(path)) ? 'pending' : 'open';
      },
      toggle: (path) => {
        if (!scene || readOnly) return;
        const st = api.state(path);
        const meta = scene._meta ?? { locked: [] };
        if (st === 'locked') {
          putScene({ ...scene, _meta: { ...meta, locked: locked.includes('*') ? [] : locked.filter((x) => !(x === path || path.startsWith(`${x}.`))) } });
          setUnlocked((u) => new Set([...u, key(path)]));
        } else if (st === 'pending') {
          setUnlocked((u) => new Set([...u, key(path)]));
        } else {
          putScene({ ...scene, _meta: { ...meta, locked: [...locked, path] } });
          setUnlocked((u) => {
            const n = new Set(u);
            n.delete(key(path));
            return n;
          });
        }
      },
    };
    return api;
  };

  const addScene = (at?: { x: number; y: number }, chapter?: string) => {
    if (readOnly) return;
    const id = nextSceneId(graph);
    const ch = chapter ?? (sel.kind === 'scene' ? byId.get(sel.id)?.chapter : undefined) ?? graph.chapters[0]?.id;
    const scene = PlotScene.parse({
      id,
      title: '新的一幕',
      ...(ch ? { chapter: ch } : {}),
      minBeats: ed.sceneMinBeats,
      maxBeats: Math.max(ed.sceneMinBeats, ed.sceneMaxBeats),
    });
    const next = { ...graph, scenes: [...graph.scenes, scene], ...(graph.scenes.length ? {} : { start: id }) };
    setGraph(() => next);
    const pos = at ?? autoLayout(next, layout, false)[id];
    if (pos) persistLayout({ ...layout, [id]: pos });
    setSel({ kind: 'scene', id });
    setPage('form');
  };

  const connect = (from: string, to: string) => {
    const s = byId.get(from);
    if (!s || readOnly || from === to) return;
    if (s.ending) return toast('info', '结局幕没有出口');
    if (s.exits.some((e) => e.to === to)) return toast('info', '已经有通往这一幕的出口了');
    if (s.exits.length >= PLOT_LIMITS.exits) return toast('info', `一幕最多 ${PLOT_LIMITS.exits} 个出口`);
    putScene({ ...s, exits: [...s.exits, { to, label: '', when: '', auto: false, set: [] }] });
    setSel({ kind: 'exit', from, index: s.exits.length });
  };

  const retarget = (from: string, index: number, to: string) => {
    const s = byId.get(from);
    const e = s?.exits[index];
    if (!s || !e || readOnly || e.to === to) return;
    if (to === from) return toast('info', '出口不能指向自己');
    if (s.exits.some((x, i) => i !== index && x.to === to)) return toast('info', '已经有通往这一幕的出口了');
    const { default: def, ...rest } = s;
    putScene({ ...rest, exits: s.exits.map((x, i) => (i === index ? { ...x, to } : x)), ...(def ? { default: def === e.to ? to : def } : {}) });
  };

  const removeExit = (from: string, index: number) => {
    const s = byId.get(from);
    const e = s?.exits[index];
    if (!s || !e || readOnly) return;
    const { default: def, ...rest } = s;
    putScene({ ...rest, exits: s.exits.filter((_, i) => i !== index), ...(def && def !== e.to ? { default: def } : {}) });
    setSel({ kind: 'scene', id: from });
  };

  const askDelete = (id: string) => {
    if (readOnly || !byId.has(id)) return;
    setDeleting({ id, refs: sceneRefs(graph, draft.scripts, id) });
  };
  const doDelete = (id: string) => {
    const r = removeScene(graph, draft.scripts, id);
    setDraft(r);
    setDeleting(null);
    setSel(r.graph.scenes[0] ? { kind: 'scene', id: r.graph.start } : { kind: 'graph' });
  };

  const setStart = (id: string) => setGraph((g) => ({ ...g, start: id }));
  const toggleEnding = (id: string) => {
    const s = byId.get(id);
    if (!s) return;
    if (s.ending) {
      const { ending: _e, ...rest } = s;
      putScene(rest);
    } else {
      const { default: _d, ...rest } = s;
      putScene({ ...rest, exits: [], ending: { kind: 'normal', hidden: false, text: '' } });
    }
  };
  const move = (id: string, dir: -1 | 1) =>
    setGraph((g) => {
      const i = g.scenes.findIndex((s) => s.id === id);
      const j = i + dir;
      if (i < 0 || j < 0 || j >= g.scenes.length) return g;
      const scenes = [...g.scenes];
      [scenes[i], scenes[j]] = [scenes[j] as PlotScene, scenes[i] as PlotScene];
      return { ...g, scenes };
    });

  // ───── 位置 ─────
  const persistLayout = useCallback(
    (next: Positions) => {
      setLayout(next);
      if (readOnly) return;
      engine.call('savePlotLayout', { worldId, scenes: next }).catch((err) => toast('err', errorMessage(err)));
    },
    [readOnly, worldId, toast],
  );

  // ───── 保存、放弃、JSON ─────
  const parseJson = (): PlotGraph | null => {
    if (json === null) return graph;
    try {
      const r = PlotGraph.safeParse(JSON.parse(json));
      if (!r.success) {
        setJsonError(`格式不对：${r.error.issues[0]?.path.join('.') ?? ''} ${r.error.issues[0]?.message ?? ''}`);
        return null;
      }
      setJsonError(null);
      return r.data;
    } catch (err) {
      setJsonError(`JSON 写得不对：${(err as Error).message}`);
      return null;
    }
  };
  const save = async (): Promise<boolean> => {
    const g = parseJson();
    if (!g) return false;
    setSaving(true);
    try {
      const r = await engine.call('saveWorldPart', {
        worldId,
        part: 'plot',
        base: world.revs.plot,
        data: { graph: g, scripts: draft.scripts },
        unlocked: expandKeys([...unlocked, ...written]),
      });
      setDraft({ graph: r.world.graph as PlotGraph, scripts: r.world.scripts });
      setUnlocked(new Set());
      setWritten(new Set());
      setAiChanged(new Set());
      setJson(null);
      onSaved(r.world);
      toast('ok', '剧情图已保存');
      return true;
    } catch (err) {
      toast('err', errorMessage(err));
      return false;
    } finally {
      setSaving(false);
    }
  };
  const discard = () => {
    setDraft(saved);
    setUnlocked(new Set());
    setWritten(new Set());
    setAiChanged(new Set());
    setJson(null);
    setJsonError(null);
    if (sel.kind === 'scene' && !saved.graph.scenes.some((s) => s.id === sel.id)) setSel({ kind: 'graph' });
    if (sel.kind === 'exit' && !saved.graph.scenes.find((s) => s.id === sel.from)?.exits[sel.index]) setSel({ kind: 'graph' });
  };
  const toggleJson = () => {
    if (json === null) {
      setJson(JSON.stringify(graph, null, 2));
      setJsonError(null);
      return;
    }
    const g = parseJson();
    if (!g) return;
    setGraph(() => g);
    setJson(null);
  };

  // ───── AI 帮忙 ─────
  const runAssist = async (op: PlotAssistOp, note: string, onChars: (n: number) => void, signal: AbortSignal) => {
    const r: PlotAssistResult = await engine.stream(
      'plotAssist',
      { worldId, graph, scripts: draft.scripts, op, ...(note ? { note } : {}) },
      (c) => onChars(c.chars),
      signal,
    );
    setGraph(() => r.graph);
    setWritten((w) => new Set([...w, ...r.written]));
    setAiChanged((c) => new Set([...c, ...r.changed]));
    const fresh = r.changed.find((id) => !byId.has(id));
    setSel({ kind: 'scene', id: fresh ?? r.changed[0] ?? graph.start });
    setPage('form');
    toast('ok', `AI 改好了 ${r.changed.length} 幕，看过再保存`);
  };

  // ───── 试玩 ─────
  const startTrial = async (scene: string, vars: Record<string, string | number | boolean>) => {
    const v = await engine.call('startPlaythrough', { worldId, trial: { scene, vars } });
    navigate({ page: 'play', worldId, playthroughId: v.playthrough.id });
  };
  const openTrial = async (scene: string) => {
    if (!check.ok) return toast('err', `剧情图有 ${check.errors.length} 个错误，修好之前不能试玩（列在图下面）`);
    if (dirty && !(await save())) return;
    if (!ed.trialAsk) return void startTrial(scene, {}).catch((err) => toast('err', errorMessage(err)));
    setTrial(scene);
  };

  const selScene = sel.kind === 'scene' ? byId.get(sel.id) : sel.kind === 'exit' ? byId.get(sel.from) : undefined;
  const sceneIssues = selScene ? issues.filter((i) => i.scene === selScene.id) : [];
  const jump = (i: Issue) => {
    if (!i.scene || !byId.has(i.scene)) return setSel({ kind: 'graph' });
    setSel({ kind: 'scene', id: i.scene });
    if (i.line) {
      setPage('script');
      setFocusLine(null);
      setTimeout(() => setFocusLine(i.line ?? null), 0);
    }
  };

  return (
    <div className="space-y-3" data-testid="plot-editor" data-dirty={dirty ? 'true' : 'false'}>
      {/* 工具栏 */}
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" onClick={() => addScene()} disabled={readOnly || json !== null} data-testid="plot-add-scene">
          加一幕
        </Button>
        <Button
          size="sm"
          variant="ghost"
          disabled={readOnly || json !== null}
          onClick={() => persistLayout(autoLayout(graph))}
          data-testid="plot-auto-layout"
          title="按从起点出发的步数分层重新排"
        >
          自动排版
        </Button>
        <Button size="sm" variant="ghost" onClick={toggleJson} data-testid="plot-json">
          {json === null ? 'JSON' : '回到图'}
        </Button>
        <Button size="sm" variant="ghost" onClick={() => setHistory('plot')} data-testid="plot-history">
          历史
        </Button>
        <span className={cx('text-xs', check.ok ? (check.warnings.length ? 'text-warn' : 'text-ok') : 'text-err')} data-testid="plot-check-status">
          {check.ok ? `检查通过${check.warnings.length ? `（${check.warnings.length} 个提醒）` : ''}` : `${check.errors.length} 个错误：修好之前不能玩剧情 ADV`}
        </span>
        <span className="ml-auto" />
        {dirty && <span className="text-xs text-warn">有没保存的修改</span>}
        {dirty && (
          <Button size="sm" variant="ghost" onClick={discard} data-testid="plot-discard">
            放弃修改
          </Button>
        )}
        <Button size="sm" variant="primary" disabled={!dirty || readOnly} loading={saving} onClick={() => void save()} data-testid="plot-save">
          保存
        </Button>
      </div>

      {json !== null ? (
        <div className="space-y-2">
          <Textarea rows={28} className="font-mono text-xs" value={json} spellCheck={false} onChange={(e) => setJson(e.target.value)} data-testid="plot-json-editor" />
          {jsonError && <p className="text-xs text-err">{jsonError}</p>}
          <p className="text-xs text-faint">直接改 plot/outline.json。手写剧本不在这里，在每一幕的「剧本」页。回到图或者保存时按格式校验。</p>
        </div>
      ) : (
        <div className="grid grid-cols-[168px_minmax(0,1fr)_340px] gap-3 2xl:grid-cols-[200px_minmax(0,1fr)_380px]">
          {/* 左边：幕列表 */}
          <SceneList graph={graph} sel={sel} errors={errorScenes} changed={aiChanged} scripts={draft.scripts} readOnly={readOnly} onSelect={setSel} onMove={move} onAdd={(ch) => addScene(undefined, ch)} />

          {/* 中间：图和检查结果 */}
          <div className="min-w-0 space-y-3">
            <PlotCanvas
              graph={graph}
              layout={layout}
              sel={sel}
              errors={errorScenes}
              changed={aiChanged}
              scripts={draft.scripts}
              readOnly={readOnly}
              snap={ed.plotSnap}
              onSelect={(s) => {
                setSel(s);
                setMenu(null);
              }}
              onMove={(id, p) => setLayout((l) => ({ ...l, [id]: p }))}
              onMoved={() => persistLayout(layout)}
              onConnect={connect}
              onRetarget={retarget}
              onAdd={(p) => addScene(p)}
              onDelete={() => {
                if (sel.kind === 'scene') askDelete(sel.id);
                else if (sel.kind === 'exit') removeExit(sel.from, sel.index);
              }}
              onMenu={(id, x, y) => {
                setSel({ kind: 'scene', id });
                setMenu({ id, x, y });
              }}
            />
            <CheckList issues={issues} graph={graph} onJump={jump} />
          </div>

          {/* 右边：表单 */}
          <div className="glass glass-static min-w-0 rounded-2xl p-4" data-testid="plot-side">
            {sel.kind === 'graph' || !selScene ? (
              <>
                <div className="mb-4 text-sm font-medium">剧情图</div>
                <GraphForm graph={graph} readOnly={readOnly} onChange={(g) => setGraph(() => g)} />
              </>
            ) : sel.kind === 'exit' && selScene.exits[sel.index] ? (
              <ExitForm
                graph={graph}
                from={selScene}
                index={sel.index}
                variables={world.variables}
                lock={lockOf(selScene.id)}
                readOnly={readOnly}
                onChange={putScene}
                onBack={() => setSel({ kind: 'scene', id: selScene.id })}
                onRemove={() => removeExit(selScene.id, sel.index)}
                onInsert={() => setAssist({ kind: 'insert', from: selScene.id, to: (selScene.exits[sel.index] as { to: string }).to })}
              />
            ) : (
              <SceneSide
                world={world}
                graph={graph}
                scene={selScene}
                lock={lockOf(selScene.id)}
                readOnly={readOnly}
                page={page}
                setPage={setPage}
                script={draft.scripts[selScene.id] ?? ''}
                issues={sceneIssues}
                focusLine={focusLine}
                aiChanged={aiChanged.has(selScene.id)}
                onChange={putScene}
                onScript={(text) =>
                  setDraft((d) => {
                    const scripts = { ...d.scripts };
                    if (text) scripts[selScene.id] = text;
                    else delete scripts[selScene.id];
                    return { ...d, scripts };
                  })
                }
                onSelectExit={(index) => setSel({ kind: 'exit', from: selScene.id, index })}
                onAddExit={(to) => connect(selScene.id, to)}
                onBranch={() => setAssist({ kind: 'branch', from: selScene.id })}
                onRewrite={() => setAssist({ kind: 'rewrite', scene: selScene.id })}
                onDelete={() => askDelete(selScene.id)}
                onTrial={() => void openTrial(selScene.id)}
                onStart={() => setStart(selScene.id)}
                onHistory={() => setHistory(`script:${(selScene.script ?? `${selScene.id}.adv`).replace(/\.adv$/, '')}`)}
              />
            )}
          </div>
        </div>
      )}

      {menu && byId.get(menu.id) && (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          onClose={() => setMenu(null)}
          items={[
            { label: graph.start === menu.id ? '已经是起点' : '设成起点', disabled: readOnly || graph.start === menu.id, run: () => setStart(menu.id), testId: 'menu-start' },
            { label: byId.get(menu.id)?.ending ? '不当结局了' : '设成结局', disabled: readOnly, run: () => toggleEnding(menu.id), testId: 'menu-ending' },
            { label: '从这里开始试玩', disabled: readOnly, run: () => void openTrial(menu.id), testId: 'menu-trial' },
            { label: '让 AI 重写这一幕', disabled: readOnly, run: () => setAssist({ kind: 'rewrite', scene: menu.id }), testId: 'menu-rewrite' },
            { label: '删掉这一幕', danger: true, disabled: readOnly, run: () => askDelete(menu.id), testId: 'menu-delete' },
          ]}
        />
      )}
      {deleting && (
        <DeleteSceneDialog
          name={sceneName(graph, deleting.id)}
          refs={deleting.refs}
          hasScript={!!draft.scripts[deleting.id]?.trim()}
          onClose={() => setDeleting(null)}
          onConfirm={() => doDelete(deleting.id)}
        />
      )}
      {history && (
        <HistoryDialog
          historyKey={history}
          onClose={() => setHistory(null)}
          onPick={(data) => {
            setHistory(null);
            if (history === 'plot') {
              const r = PlotGraph.safeParse(data);
              if (r.success) setGraph(() => r.data);
            } else if (typeof data === 'string' && selScene) {
              setDraft((d) => ({ ...d, scripts: { ...d.scripts, [selScene.id]: data } }));
              setPage('script');
            }
            toast('info', '换成了历史版本，看过再保存');
          }}
        />
      )}
      {trial && byId.get(trial) && (
        <TrialDialog world={world} scene={byId.get(trial) as PlotScene} onClose={() => setTrial(null)} onStart={(vars) => startTrial(trial, vars)} />
      )}
      {assist && <AssistDialog op={assist} graph={graph} onClose={() => setAssist(null)} run={runAssist} />}
    </div>
  );
}

// ───────────── 左边：幕列表 ─────────────

function SceneList({
  graph,
  sel,
  errors,
  changed,
  scripts,
  readOnly,
  onSelect,
  onMove,
  onAdd,
}: {
  graph: PlotGraph;
  sel: Sel;
  errors: ReadonlySet<string>;
  changed: ReadonlySet<string>;
  scripts: Readonly<Record<string, string>>;
  readOnly: boolean;
  onSelect: (s: Sel) => void;
  onMove: (id: string, dir: -1 | 1) => void;
  onAdd: (chapter?: string) => void;
}) {
  const groups = [
    ...graph.chapters.map((c) => ({ id: c.id, title: c.title || c.id, scenes: graph.scenes.filter((s) => s.chapter === c.id) })),
    { id: '', title: '不分章', scenes: graph.scenes.filter((s) => !s.chapter || !graph.chapters.some((c) => c.id === s.chapter)) },
  ].filter((g) => g.scenes.length || g.id);
  const current = sel.kind === 'scene' ? sel.id : sel.kind === 'exit' ? sel.from : null;
  return (
    <div className="glass glass-static max-h-[720px] space-y-3 overflow-y-auto rounded-2xl p-2" data-testid="scene-list">
      <button
        type="button"
        onClick={() => onSelect({ kind: 'graph' })}
        className={cx('w-full rounded-lg px-2 py-1.5 text-left text-sm', sel.kind === 'graph' ? 'bg-accent-soft text-fg' : 'text-muted hover:bg-panel-2')}
        data-testid="scene-list-graph"
      >
        剧情图设置
        <span className="block text-[11px] text-faint">核心、章、伏笔</span>
      </button>
      {groups.map((g) => (
        <div key={g.id || 'rest'}>
          <div className="group flex items-center px-2 pb-1 text-[11px] font-medium text-faint">
            <span className="min-w-0 flex-1 truncate">{g.title}</span>
            {!readOnly && g.id && (
              <button type="button" className="opacity-0 group-hover:opacity-100 hover:text-fg" title="在这一章加一幕" onClick={() => onAdd(g.id)}>
                ＋
              </button>
            )}
          </div>
          {g.scenes.map((s) => (
            <div key={s.id} className="group relative">
              <button
                type="button"
                data-testid={`scene-item-${s.id}`}
                onClick={() => onSelect({ kind: 'scene', id: s.id })}
                className={cx('flex w-full items-center gap-1.5 rounded-lg px-2 py-1 text-left text-sm', current === s.id ? 'bg-accent-soft text-fg' : 'text-muted hover:bg-panel-2')}
              >
                <span className={cx('size-1.5 shrink-0 rounded-full', errors.has(s.id) ? 'bg-err' : changed.has(s.id) ? 'bg-accent-strong' : 'bg-transparent')} />
                <span className="min-w-0 flex-1 truncate">{s.title || s.id}</span>
                {graph.start === s.id && <span className="text-[10px] text-ok">起点</span>}
                {s.ending && <span className="text-[10px] text-faint">结局</span>}
                {scripts[s.id]?.trim() && <span className="text-[10px] text-faint">剧本</span>}
              </button>
              {!readOnly && current === s.id && (
                <span className="absolute top-1 right-1 hidden gap-0.5 group-hover:flex">
                  <button type="button" className="px-0.5 text-[10px] text-faint hover:text-fg" title="往上挪（只影响显示顺序）" onClick={() => onMove(s.id, -1)}>
                    ↑
                  </button>
                  <button type="button" className="px-0.5 text-[10px] text-faint hover:text-fg" title="往下挪" onClick={() => onMove(s.id, 1)}>
                    ↓
                  </button>
                </span>
              )}
            </div>
          ))}
        </div>
      ))}
    </div>
  );
}

// ───────────── 中间：图 ─────────────

type Pt = { x: number; y: number };
type Drag =
  | { kind: 'node'; id: string; dx: number; dy: number; moved: boolean; start: Pt }
  | { kind: 'pan'; sx: number; sy: number; vx: number; vy: number }
  | { kind: 'link'; from: string; at: Pt }
  | { kind: 'retarget'; from: string; index: number; at: Pt };

/** 出口在幕右边的位置：几个出口沿右边均匀排开。 */
const portY = (i: number, n: number) => (NODE.h * (i + 1)) / (n + 1);

function bezier(a: Pt, b: Pt): { d: string; mid: Pt } {
  const dx = Math.max(40, Math.abs(b.x - a.x) / 2);
  const c1 = { x: a.x + dx, y: a.y };
  const c2 = { x: b.x - dx, y: b.y };
  const mid = { x: 0.125 * a.x + 0.375 * c1.x + 0.375 * c2.x + 0.125 * b.x, y: 0.125 * a.y + 0.375 * c1.y + 0.375 * c2.y + 0.125 * b.y };
  return { d: `M${a.x},${a.y} C${c1.x},${c1.y} ${c2.x},${c2.y} ${b.x},${b.y}`, mid };
}

const clipText = (t: string, n: number) => ([...t].length > n ? `${[...t].slice(0, n - 1).join('')}…` : t);

function PlotCanvas({
  graph,
  layout,
  sel,
  errors,
  changed,
  scripts,
  readOnly,
  snap,
  onSelect,
  onMove,
  onMoved,
  onConnect,
  onRetarget,
  onAdd,
  onDelete,
  onMenu,
}: {
  graph: PlotGraph;
  layout: Positions;
  sel: Sel;
  errors: ReadonlySet<string>;
  changed: ReadonlySet<string>;
  scripts: Readonly<Record<string, string>>;
  readOnly: boolean;
  snap: boolean;
  onSelect: (s: Sel) => void;
  onMove: (id: string, p: Pt) => void;
  onMoved: () => void;
  onConnect: (from: string, to: string) => void;
  onRetarget: (from: string, index: number, to: string) => void;
  onAdd: (p: Pt) => void;
  onDelete: () => void;
  onMenu: (id: string, x: number, y: number) => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const svg = useRef<SVGSVGElement>(null);
  const [view, setView] = useState({ x: 24, y: 24, k: 1 });
  const [drag, setDrag] = useState<Drag | null>(null);
  const [hover, setHover] = useState<string | null>(null);
  const viewRef = useRef(view);
  viewRef.current = view;

  const toWorld = (clientX: number, clientY: number): Pt => {
    const r = svg.current?.getBoundingClientRect();
    const v = viewRef.current;
    return { x: (clientX - (r?.left ?? 0) - v.x) / v.k, y: (clientY - (r?.top ?? 0) - v.y) / v.k };
  };
  const nodeAt = (p: Pt) =>
    graph.scenes.find((s) => {
      const q = layout[s.id];
      return q && p.x >= q.x && p.x <= q.x + NODE.w && p.y >= q.y && p.y <= q.y + NODE.h;
    })?.id;

  const fit = useCallback(() => {
    const el = svg.current;
    const pts = graph.scenes.flatMap((s) => (layout[s.id] ? [layout[s.id] as Pt] : []));
    if (!el || !pts.length) return;
    const r = el.getBoundingClientRect();
    const minX = Math.min(...pts.map((p) => p.x));
    const minY = Math.min(...pts.map((p) => p.y));
    const maxX = Math.max(...pts.map((p) => p.x)) + NODE.w;
    const maxY = Math.max(...pts.map((p) => p.y)) + NODE.h;
    // 太小了字看不清：最小缩到 60%，放不下的拖着看；放得下就居中
    const k = Math.min(1.2, Math.max(0.6, Math.min((r.width - 48) / (maxX - minX), (r.height - 64) / (maxY - minY))));
    const x = (maxX - minX) * k <= r.width - 48 ? (r.width - (maxX - minX) * k) / 2 - minX * k : 24 - minX * k;
    const y = (maxY - minY) * k <= r.height - 64 ? (r.height - (maxY - minY) * k) / 2 - minY * k + 12 : 40 - minY * k;
    setView({ k, x, y });
  }, [graph.scenes, layout]);
  // 第一次打开时整张图放进画面
  const fitted = useRef(false);
  useEffect(() => {
    if (fitted.current || !graph.scenes.every((s) => layout[s.id])) return;
    fitted.current = true;
    fit();
  }, [fit, graph.scenes, layout]);

  // 滚轮缩放（React 的 onWheel 是被动的，不能阻止页面滚动，所以自己挂）
  useEffect(() => {
    const el = svg.current;
    if (!el) return;
    const wheel = (e: WheelEvent) => {
      e.preventDefault();
      const r = el.getBoundingClientRect();
      const mx = e.clientX - r.left;
      const my = e.clientY - r.top;
      setView((v) => {
        const k = Math.min(2.5, Math.max(0.25, v.k * (e.deltaY < 0 ? 1.12 : 1 / 1.12)));
        return { k, x: mx - ((mx - v.x) * k) / v.k, y: my - ((my - v.y) * k) / v.k };
      });
    };
    el.addEventListener('wheel', wheel, { passive: false });
    return () => el.removeEventListener('wheel', wheel);
  }, []);

  const down = (e: React.PointerEvent, d: Drag) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    svg.current?.setPointerCapture(e.pointerId);
    box.current?.focus({ preventScroll: true });
    setDrag(d);
  };
  const moveTo = (e: React.PointerEvent) => {
    if (!drag) {
      return;
    }
    const p = toWorld(e.clientX, e.clientY);
    if (drag.kind === 'node') {
      let x = p.x - drag.dx;
      let y = p.y - drag.dy;
      if (snap) {
        x = Math.round(x / GRID) * GRID;
        y = Math.round(y / GRID) * GRID;
      }
      const moved = drag.moved || Math.hypot(p.x - drag.start.x, p.y - drag.start.y) > 3;
      if (moved && !readOnly) onMove(drag.id, { x, y });
      if (moved !== drag.moved) setDrag({ ...drag, moved });
    } else if (drag.kind === 'pan') {
      setView((v) => ({ ...v, x: drag.vx + e.clientX - drag.sx, y: drag.vy + e.clientY - drag.sy }));
    } else {
      setDrag({ ...drag, at: p });
      setHover(nodeAt(p) ?? null);
    }
  };
  const up = (e: React.PointerEvent) => {
    if (!drag) return;
    svg.current?.releasePointerCapture(e.pointerId);
    const p = toWorld(e.clientX, e.clientY);
    if (drag.kind === 'node' && drag.moved && !readOnly) onMoved();
    if (drag.kind === 'link') {
      const to = nodeAt(p);
      if (to && to !== drag.from) onConnect(drag.from, to);
    }
    if (drag.kind === 'retarget') {
      const to = nodeAt(p);
      if (to) onRetarget(drag.from, drag.index, to);
    }
    setDrag(null);
    setHover(null);
  };

  const pos = (id: string): Pt => layout[id] ?? { x: 0, y: 0 };
  const selScene = sel.kind === 'scene' ? sel.id : sel.kind === 'exit' ? sel.from : null;
  const edges = graph.scenes.flatMap((s) =>
    s.exits.flatMap((e, i) => {
      if (!layout[s.id] || !layout[e.to]) return [];
      const a = { x: pos(s.id).x + NODE.w, y: pos(s.id).y + portY(i, s.exits.length) };
      const target = drag?.kind === 'retarget' && drag.from === s.id && drag.index === i ? drag.at : { x: pos(e.to).x, y: pos(e.to).y + NODE.h / 2 };
      return [{ s, e, i, a, b: target, ...bezier(a, target) }];
    }),
  );

  return (
    <div
      ref={box}
      tabIndex={0}
      className="plot-canvas relative h-[560px] overflow-hidden rounded-2xl outline-none"
      data-testid="plot-canvas"
      onKeyDown={(e) => {
        if ((e.key === 'Delete' || e.key === 'Backspace') && !readOnly) {
          e.preventDefault();
          onDelete();
        }
      }}
    >
      <svg
        ref={svg}
        className={cx('size-full touch-none select-none', drag?.kind === 'pan' && 'cursor-grabbing')}
        onPointerDown={(e) => {
          if (e.button !== 0) return;
          svg.current?.setPointerCapture(e.pointerId);
          box.current?.focus({ preventScroll: true });
          setDrag({ kind: 'pan', sx: e.clientX, sy: e.clientY, vx: view.x, vy: view.y });
        }}
        onPointerMove={moveTo}
        onPointerUp={up}
        onDoubleClick={(e) => {
          if (readOnly || (e.target as Element).closest('[data-node]')) return;
          const p = toWorld(e.clientX, e.clientY);
          onAdd({ x: Math.round((p.x - NODE.w / 2) / GRID) * GRID, y: Math.round((p.y - NODE.h / 2) / GRID) * GRID });
        }}
        onContextMenu={(e) => e.preventDefault()}
      >
        <defs>
          <pattern id="plot-grid" width={GRID * view.k} height={GRID * view.k} patternUnits="userSpaceOnUse" x={view.x} y={view.y}>
            <circle cx={1} cy={1} r={0.8} fill="rgb(255 255 255 / 0.07)" />
          </pattern>
          {(['line', 'sel', 'auto'] as const).map((k) => (
            <marker key={k} id={`plot-arrow-${k}`} viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
              <path d="M0,0 L10,5 L0,10 z" fill={k === 'sel' ? 'var(--color-accent-strong)' : k === 'auto' ? 'var(--color-warn)' : EDGE} />
            </marker>
          ))}
          {/* 幕：一块小玻璃。上亮下暗的底，顶边一层很淡的光；选中、出错时背后亮起一团光 */}
          <linearGradient id="plot-node" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" stopColor="rgb(34 38 54)" stopOpacity={0.92} />
            <stop offset="1" stopColor="rgb(15 17 26)" stopOpacity={0.92} />
          </linearGradient>
          <linearGradient id="plot-node-end" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" stopColor="rgb(40 40 62)" stopOpacity={0.94} />
            <stop offset="1" stopColor="rgb(18 18 30)" stopOpacity={0.94} />
          </linearGradient>
          <linearGradient id="plot-sheen" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" stopColor="#fff" stopOpacity={0.1} />
            <stop offset="0.45" stopColor="#fff" stopOpacity={0} />
          </linearGradient>
          <filter id="plot-glow" x="-40%" y="-60%" width="180%" height="220%">
            <feGaussianBlur stdDeviation="9" />
          </filter>
        </defs>
        <rect width="100%" height="100%" fill="url(#plot-grid)" />
        <g transform={`translate(${view.x},${view.y}) scale(${view.k})`}>
          {/* 连线 */}
          {edges.map(({ s, e, i, d, mid }) => {
            const on = sel.kind === 'exit' && sel.from === s.id && sel.index === i;
            const stroke = on ? 'var(--color-accent-strong)' : e.auto ? 'var(--color-warn)' : EDGE;
            const label = [e.label && clipText(e.label, 9), e.check && '🎲', s.default === e.to && s.exits.length > 1 && '默认'].filter(Boolean).join(' ');
            return (
              <g key={`${s.id}>${i}`} data-edge={`${s.id}>${e.to}`} data-selected={on ? 'true' : undefined}>
                <path
                  d={d}
                  fill="none"
                  stroke="transparent"
                  strokeWidth={12}
                  className="cursor-pointer"
                  onPointerDown={(ev) => {
                    ev.stopPropagation();
                    onSelect({ kind: 'exit', from: s.id, index: i });
                    box.current?.focus({ preventScroll: true });
                  }}
                />
                <path
                  d={d}
                  fill="none"
                  stroke={stroke}
                  strokeWidth={on ? 2.2 : 1.4}
                  strokeDasharray={e.if ? (e.auto ? '2 4' : '6 4') : undefined}
                  markerEnd={`url(#plot-arrow-${on ? 'sel' : e.auto ? 'auto' : 'line'})`}
                  pointerEvents="none"
                />
                {label && (
                  <text x={mid.x} y={mid.y - 5} textAnchor="middle" className="fill-muted text-[10px]" pointerEvents="none">
                    {label}
                  </text>
                )}
                {on && !readOnly && (
                  <circle
                    cx={drag?.kind === 'retarget' ? drag.at.x : pos(e.to).x}
                    cy={drag?.kind === 'retarget' ? drag.at.y : pos(e.to).y + NODE.h / 2}
                    r={6}
                    fill="var(--color-accent-strong)"
                    className="cursor-move"
                    data-testid="edge-handle"
                    onPointerDown={(ev) => down(ev, { kind: 'retarget', from: s.id, index: i, at: toWorld(ev.clientX, ev.clientY) })}
                  />
                )}
              </g>
            );
          })}
          {drag?.kind === 'link' && layout[drag.from] && (
            <path
              d={bezier({ x: pos(drag.from).x + NODE.w, y: pos(drag.from).y + NODE.h / 2 }, drag.at).d}
              fill="none"
              stroke="var(--color-accent-strong)"
              strokeWidth={1.6}
              strokeDasharray="4 3"
              pointerEvents="none"
            />
          )}
          {/* 幕 */}
          {graph.scenes.map((s) => {
            const p = layout[s.id];
            if (!p) return null;
            const on = selScene === s.id;
            const err = errors.has(s.id);
            const target = hover === s.id && (drag?.kind === 'link' || drag?.kind === 'retarget');
            const locked = (s._meta?.locked.length ?? 0) > 0;
            const tags = [
              graph.start === s.id && '起点',
              s.ending && ENDING_KIND[s.ending.kind],
              scripts[s.id]?.trim() && '剧本',
              locked && '🔒',
            ].filter(Boolean) as string[];
            return (
              <g
                key={s.id}
                transform={`translate(${p.x},${p.y})`}
                data-node={s.id}
                data-error={err ? 'true' : undefined}
                data-selected={on ? 'true' : undefined}
                className="cursor-pointer"
                onPointerDown={(e) => {
                  onSelect({ kind: 'scene', id: s.id });
                  const w = toWorld(e.clientX, e.clientY);
                  down(e, { kind: 'node', id: s.id, dx: w.x - p.x, dy: w.y - p.y, moved: false, start: w });
                }}
                onContextMenu={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  onMenu(s.id, e.clientX, e.clientY);
                }}
              >
                {(on || err || target) && (
                  <rect
                    x={4}
                    y={6}
                    width={NODE.w - 8}
                    height={NODE.h - 8}
                    rx={12}
                    fill={target ? 'var(--color-ok)' : err ? 'var(--color-err)' : 'var(--color-accent)'}
                    opacity={0.5}
                    filter="url(#plot-glow)"
                    pointerEvents="none"
                  />
                )}
                <rect
                  width={NODE.w}
                  height={NODE.h}
                  rx={11}
                  fill={s.ending ? 'url(#plot-node-end)' : 'url(#plot-node)'}
                  stroke={target ? 'var(--color-ok)' : err ? 'var(--color-err)' : on ? 'var(--color-accent-strong)' : changed.has(s.id) ? '#a194ff88' : 'rgb(255 255 255 / 0.09)'}
                  strokeWidth={on || err || target ? 1.6 : 1}
                />
                <rect x={0.5} y={0.5} width={NODE.w - 1} height={NODE.h / 2} rx={10.5} fill="url(#plot-sheen)" pointerEvents="none" />
                {s.ending && <rect x={0} y={0} width={4} height={NODE.h} rx={2} fill={s.ending.kind === 'good' ? 'var(--color-ok)' : s.ending.kind === 'bad' ? 'var(--color-err)' : '#8b91a1'} />}
                <text x={12} y={24} className="fill-fg text-[13px] font-medium" pointerEvents="none">
                  {clipText(s.title || s.id, 11)}
                </text>
                <text x={12} y={46} className="fill-faint text-[10px]" pointerEvents="none">
                  {s.id}
                  {tags.length ? ` · ${tags.join(' · ')}` : ''}
                </text>
                {!s.ending && !readOnly && s.exits.length < PLOT_LIMITS.exits && (
                  <circle
                    cx={NODE.w}
                    cy={NODE.h / 2}
                    r={6}
                    fill="rgb(22 25 38)"
                    stroke="var(--color-accent-strong)"
                    strokeWidth={1.5}
                    className="cursor-crosshair"
                    data-port={s.id}
                    onPointerDown={(e) => down(e, { kind: 'link', from: s.id, at: toWorld(e.clientX, e.clientY) })}
                  >
                    <title>从这里拉一条线到另一幕，加一条出口</title>
                  </circle>
                )}
              </g>
            );
          })}
        </g>
      </svg>
      <div className="glass glass-thin absolute right-2.5 bottom-2.5 flex items-center gap-0.5 rounded-full p-1 text-xs text-muted">
        <button type="button" className={ZOOM_BTN} onClick={() => setView((v) => ({ ...v, k: Math.max(0.25, v.k / 1.2) }))} title="缩小">
          <Minus className="size-3.5" />
        </button>
        <span className="w-10 text-center tabular-nums" data-testid="plot-zoom">
          {Math.round(view.k * 100)}%
        </span>
        <button type="button" className={ZOOM_BTN} onClick={() => setView((v) => ({ ...v, k: Math.min(2.5, v.k * 1.2) }))} title="放大">
          <Plus className="size-3.5" />
        </button>
        <button type="button" className={ZOOM_BTN} onClick={fit} data-testid="plot-fit" title="整张图放进画面">
          <Scan className="size-3.5" />
        </button>
      </div>
      <div className="pointer-events-none absolute top-2 left-3 text-[11px] text-faint">
        拖幕挪位置 · 拖空白处平移 · 滚轮缩放 · 从右边的圆点拉线加出口 · 双击空白处加一幕 · 右键更多
      </div>
    </div>
  );
}

/** 连线的颜色：淡一点，不和幕抢眼 */
const EDGE = 'rgb(170 180 210 / 0.38)';
const ZOOM_BTN = 'grid size-7 place-items-center rounded-full transition-colors hover:bg-white/10 hover:text-fg';

// ───────────── 检查结果 ─────────────

function CheckList({ issues, graph, onJump }: { issues: Issue[]; graph: PlotGraph; onJump: (i: Issue) => void }) {
  if (!issues.length) return null;
  return (
    <div className="glass glass-static max-h-52 space-y-0.5 overflow-y-auto rounded-2xl p-3 text-xs" data-testid="plot-issues">
      {issues.map((i, n) => (
        <button key={n} type="button" onClick={() => onJump(i)} className={cx('block w-full text-left hover:underline', i.error ? 'text-err' : 'text-warn')} data-testid={i.error ? 'plot-error' : 'plot-warning'}>
          {i.error ? '✕' : '!'} {i.scene ? `「${sceneName(graph, i.scene)}」${i.line ? `第 ${i.line} 行` : ''}：` : ''}
          {i.message}
        </button>
      ))}
    </div>
  );
}

// ───────────── 右边：一幕 ─────────────

function SceneSide({
  world,
  graph,
  scene,
  lock,
  readOnly,
  page,
  setPage,
  script,
  issues,
  focusLine,
  aiChanged,
  onChange,
  onScript,
  onSelectExit,
  onAddExit,
  onBranch,
  onRewrite,
  onDelete,
  onTrial,
  onStart,
  onHistory,
}: {
  world: WorldDetail;
  graph: PlotGraph;
  scene: PlotScene;
  lock: LockApi;
  readOnly: boolean;
  page: 'form' | 'script';
  setPage: (p: 'form' | 'script') => void;
  script: string;
  issues: Issue[];
  focusLine: number | null;
  aiChanged: boolean;
  onChange: (s: PlotScene) => void;
  onScript: (text: string) => void;
  onSelectExit: (i: number) => void;
  onAddExit: (to: string) => void;
  onBranch: () => void;
  onRewrite: () => void;
  onDelete: () => void;
  onTrial: () => void;
  onStart: () => void;
  onHistory: () => void;
}) {
  const whole = scene._meta?.locked.includes('*') ?? false;
  const scriptIssues = issues.filter((i) => i.line || i.message.startsWith('剧本'));
  const other = issues.filter((i) => !scriptIssues.includes(i));
  return (
    <div className="space-y-3" data-testid="scene-side" data-scene={scene.id}>
      <div className="flex items-start gap-2">
        <div className="min-w-0 flex-1">
          <div className="truncate text-sm font-medium">{scene.title || scene.id}</div>
          <div className="mt-0.5 flex flex-wrap items-center gap-1 text-[11px] text-faint">
            <span className="font-mono">{scene.id}</span>
            {graph.start === scene.id && <Badge tone="ok">起点</Badge>}
            {scene.ending && <Badge tone={scene.ending.kind === 'good' ? 'ok' : scene.ending.kind === 'bad' ? 'err' : 'neutral'}>{ENDING_KIND[scene.ending.kind]}</Badge>}
            {aiChanged && <Badge tone="accent">AI 刚改过</Badge>}
          </div>
        </div>
        <button
          type="button"
          disabled={readOnly}
          onClick={() => onChange({ ...scene, _meta: { ...(scene._meta ?? { locked: [] }), locked: whole ? [] : ['*'] } })}
          className={cx('mt-0.5 flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px]', whole ? 'text-accent-strong' : 'text-faint hover:text-muted')}
          title={whole ? '整幕锁着：重抽剧情图时原样留下。点一下解开' : '整幕锁住：重抽剧情图时原样留下'}
          data-testid="scene-lock-all"
          data-state={whole ? 'locked' : 'open'}
        >
          <LockIcon open={!whole} />
          {whole ? '整幕锁着' : '锁整幕'}
        </button>
        <button
          type="button"
          disabled={readOnly}
          onClick={onDelete}
          className="mt-0.5 rounded px-1.5 py-0.5 text-[11px] text-faint hover:bg-err/10 hover:text-err"
          data-testid="scene-delete"
          title="删掉这一幕（先列出用到它的地方）"
        >
          删除
        </button>
      </div>
      <div className="flex flex-wrap gap-1.5">
        <Button size="sm" variant="primary" onClick={onTrial} disabled={readOnly} data-testid="scene-trial" title="开一个临时的周目，从这一幕开始玩。临时周目不进周目列表">
          从这里开始试玩
        </Button>
        <Button size="sm" variant="ghost" onClick={onRewrite} disabled={readOnly || whole} data-testid="scene-ai-rewrite" title={whole ? '整幕锁住了，先解锁' : '让 AI 重写这一幕，锁住的字段留着'}>
          让 AI 重写
        </Button>
        {graph.start !== scene.id && (
          <Button size="sm" variant="ghost" onClick={onStart} disabled={readOnly} data-testid="scene-set-start">
            设成起点
          </Button>
        )}
      </div>
      {other.length > 0 && (
        <ul className="space-y-0.5 rounded-lg bg-panel-2 p-2 text-xs" data-testid="scene-issues">
          {other.map((i, n) => (
            <li key={n} className={i.error ? 'text-err' : 'text-warn'}>
              {i.error ? '✕' : '!'} {i.message}
            </li>
          ))}
        </ul>
      )}
      <Segmented
        value={page}
        onChange={setPage}
        testIdPrefix="scene-page"
        items={[
          { value: 'form', label: '内容' },
          {
            value: 'script',
            label: (
              <>
                剧本{script.trim() ? '' : '（没有）'}
                {scriptIssues.some((i) => i.error) && <span className="ml-1 text-err">•</span>}
              </>
            ),
          },
        ]}
      />
      {page === 'form' ? (
        <SceneForm world={world} graph={graph} scene={scene} lock={lock} readOnly={readOnly} onChange={onChange} onSelectExit={onSelectExit} onAddExit={onAddExit} onBranch={onBranch} />
      ) : (
        <div className="space-y-4">
          <ScriptEditor scene={scene} text={script} issues={scriptIssues} readOnly={readOnly} lock={lock} focusLine={focusLine} onChange={onScript} onHistory={onHistory} />
          <ScenePreview world={world} graph={graph} scene={scene} script={script} />
        </div>
      )}
    </div>
  );
}

// ───────────── 对话框和菜单 ─────────────

function ContextMenu({ x, y, items, onClose }: { x: number; y: number; items: { label: string; run: () => void; disabled?: boolean; danger?: boolean; testId: string }[]; onClose: () => void }) {
  useEffect(() => {
    const close = () => onClose();
    const key = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('pointerdown', close);
    window.addEventListener('keydown', key);
    return () => {
      window.removeEventListener('pointerdown', close);
      window.removeEventListener('keydown', key);
    };
  }, [onClose]);
  return createPortal(
    <div
      className="glass glass-sheet fixed z-[70] min-w-40 rounded-xl p-1"
      style={{ left: x, top: y }}
      data-testid="plot-menu"
      onPointerDown={(e) => e.stopPropagation()}
    >
      {items.map((it) => (
        <button
          key={it.testId}
          type="button"
          disabled={it.disabled}
          data-testid={it.testId}
          onClick={() => {
            onClose();
            it.run();
          }}
          className={cx('block w-full rounded-lg px-3 py-1.5 text-left text-sm disabled:opacity-40', it.danger ? 'text-err hover:bg-err/10' : 'text-fg hover:bg-white/[.07]')}
        >
          {it.label}
        </button>
      ))}
    </div>,
    document.body,
  );
}

function DeleteSceneDialog({ name, refs, hasScript, onClose, onConfirm }: { name: string; refs: PlotRef[]; hasScript: boolean; onClose: () => void; onConfirm: () => void }) {
  const manual = refs.filter((r) => !r.removable);
  return (
    <Modal onClose={onClose} testId="delete-scene-dialog">
      <div className="mb-2 text-base font-semibold">删掉「{name}」？</div>
      {refs.length === 0 ? (
        <p className="text-sm text-muted">别的地方没有用到这一幕。</p>
      ) : (
        <>
          <p className="text-sm text-muted">这些地方用到了这一幕：</p>
          <ul className="mt-2 max-h-60 space-y-1 overflow-y-auto text-sm" data-testid="delete-scene-refs">
            {refs.map((r, i) => (
              <li key={i} className={r.removable ? 'text-muted' : 'text-warn'}>
                · {r.label}
                {r.removable ? '（一起去掉）' : '（在剧本里，要自己改）'}
              </li>
            ))}
          </ul>
          {manual.length > 0 && <p className="mt-2 text-xs text-warn">剧本里的不会自动改，删掉以后结构检查会提示。</p>}
        </>
      )}
      {hasScript && <p className="mt-2 text-xs text-faint">这一幕的手写剧本也一起删掉（保存时先存进历史）。</p>}
      <p className="mt-2 text-xs text-faint">保存之前都能「放弃修改」找回来。正在玩的周目停在这一幕的话，会让你选跳到哪一幕。</p>
      <div className="mt-5 flex justify-end gap-2">
        <Button variant="ghost" onClick={onClose}>
          取消
        </Button>
        <Button variant="danger" onClick={onConfirm} data-testid="delete-scene-confirm">
          删掉
        </Button>
      </div>
    </Modal>
  );
}

function TrialDialog({
  world,
  scene,
  onClose,
  onStart,
}: {
  world: WorldDetail;
  scene: PlotScene;
  onClose: () => void;
  onStart: (vars: Record<string, string | number | boolean>) => Promise<void>;
}) {
  const [vars, setVars] = useState<Record<string, string | number | boolean>>(() => Object.fromEntries(world.variables.map((v) => [v.id, v.initial])));
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <Modal onClose={onClose} testId="trial-dialog">
      <div className="mb-1 text-base font-semibold">从「{scene.title || scene.id}」开始试玩</div>
      <p className="text-sm text-muted">开一个临时的周目，不进周目列表，退出时删掉。数值先按初始值，可以改：</p>
      <div className="mt-3 max-h-72 space-y-2 overflow-y-auto">
        {world.variables.length === 0 && <p className="text-sm text-faint">这个世界没有数值。</p>}
        {world.variables.map((v) => (
          <label key={v.id} className="grid grid-cols-[1fr_120px] items-center gap-2 text-sm">
            <span className="min-w-0 truncate text-muted">
              {v.label || v.id} <span className="font-mono text-[11px] text-faint">{v.id}</span>
            </span>
            {v.type === 'boolean' ? (
              <Select value={String(vars[v.id])} onChange={(e) => setVars({ ...vars, [v.id]: e.target.value === 'true' })}>
                <option value="true">开</option>
                <option value="false">关</option>
              </Select>
            ) : (
              <Input
                type={v.type === 'number' ? 'number' : 'text'}
                value={String(vars[v.id] ?? '')}
                min={v.min}
                max={v.max}
                data-testid={`trial-var-${v.id}`}
                onChange={(e) => setVars({ ...vars, [v.id]: v.type === 'number' ? Number(e.target.value) || 0 : e.target.value })}
              />
            )}
          </label>
        ))}
      </div>
      {error && <p className="mt-3 text-sm text-err">{error}</p>}
      <div className="mt-5 flex justify-end gap-2">
        <Button variant="ghost" onClick={onClose}>
          取消
        </Button>
        <Button
          variant="primary"
          loading={starting}
          data-testid="trial-start"
          onClick={() => {
            setStarting(true);
            setError(null);
            const changed = Object.fromEntries(Object.entries(vars).filter(([id, x]) => world.variables.find((v) => v.id === id)?.initial !== x));
            onStart(changed).catch((err) => {
              setError(errorMessage(err));
              setStarting(false);
            });
          }}
        >
          开始试玩
        </Button>
      </div>
    </Modal>
  );
}

const ASSIST_TEXT: Record<PlotAssistOp['kind'], { title: string; detail: string }> = {
  rewrite: { title: '让 AI 重写这一幕', detail: '重写标题、要发生什么、要点这些内容，锁住的字段留着；id 和要点的编号不变，手写剧本不动。' },
  insert: { title: '让 AI 在这里插一幕', detail: '前一幕演完先到新的一幕，再接着去原来的下一幕。原来这条路的选项文字、条件和数值变化留在前一幕的出口上。' },
  branch: { title: '让 AI 加一条支线', detail: '这一幕多一个出口，通往 1～3 个新的幕，最后回到你选的一幕，或者以一个新的结局收尾。' },
};

function AssistDialog({
  op: initial,
  graph,
  onClose,
  run,
}: {
  op: PlotAssistOp;
  graph: PlotGraph;
  onClose: () => void;
  run: (op: PlotAssistOp, note: string, onChars: (n: number) => void, signal: AbortSignal) => Promise<void>;
}) {
  const toast = useToast();
  const [op, setOp] = useState(initial);
  const [note, setNote] = useState('');
  const [chars, setChars] = useState<number | null>(null);
  const ctrl = useRef<AbortController | null>(null);
  const text = ASSIST_TEXT[op.kind];
  const go = async () => {
    ctrl.current = new AbortController();
    setChars(0);
    try {
      await run(op, note.trim(), setChars, ctrl.current.signal);
      onClose();
    } catch (err) {
      if (!isAborted(err)) toast('err', errorMessage(err));
    } finally {
      setChars(null);
    }
  };
  let extra: ReactNode = null;
  if (op.kind === 'rewrite') {
    extra = (
      <label className="mt-3 flex items-center gap-2 text-sm text-muted">
        <input type="checkbox" checked={!!op.withExits} onChange={(e) => setOp({ ...op, withExits: e.target.checked })} data-testid="assist-exits" />
        出口也重新安排（只能连到已有的幕；出口锁住的话不改）
      </label>
    );
  } else if (op.kind === 'insert') {
    extra = (
      <p className="mt-3 text-sm text-muted">
        「{sceneName(graph, op.from)}」→ 新的一幕 →「{sceneName(graph, op.to)}」
      </p>
    );
  } else {
    extra = (
      <label className="mt-3 block text-sm text-muted">
        支线最后回到
        <Select
          className="mt-1"
          value={op.to ?? ''}
          data-testid="assist-to"
          onChange={(e) => {
            const { to: _to, ...rest } = op;
            setOp(e.target.value ? { ...rest, to: e.target.value } : rest);
          }}
        >
          <option value="">（不回去：以一个新的结局收尾）</option>
          {graph.scenes
            .filter((s) => s.id !== op.from)
            .map((s) => (
              <option key={s.id} value={s.id}>
                {s.title || s.id}（{s.id}）
              </option>
            ))}
        </Select>
      </label>
    );
  }
  return (
    <Modal onClose={() => (chars === null ? onClose() : undefined)} testId="assist-dialog">
      <div className="mb-1 text-base font-semibold">{text.title}</div>
      <p className="text-sm text-muted">{text.detail}写好的放进草稿，过一遍结构检查，看过再保存。</p>
      {extra}
      <Input className="mt-3" value={note} onChange={(e) => setNote(e.target.value)} placeholder="要求（可以不写），比如：让她在这里第一次说谎" data-testid="assist-note" autoFocus />
      <div className="mt-5 flex items-center justify-end gap-2">
        {chars !== null && (
          <span className="mr-auto flex items-center gap-2 text-xs text-faint">
            <Spinner className="size-3" /> 正在写…… {chars} 字
          </span>
        )}
        <Button variant="ghost" onClick={() => (chars !== null ? ctrl.current?.abort() : onClose())}>
          {chars !== null ? '停止' : '取消'}
        </Button>
        <Button variant="primary" loading={chars !== null} onClick={() => void go()} data-testid="assist-go">
          开始
        </Button>
      </div>
    </Modal>
  );
}
