/**
 * 剧情 ADV 的 VN 舞台（M3 第 2、3 步）：背景、立绘站位、文本框、回想、自动播放、快进、存读档。
 * 素材还没有生成（M4），背景、立绘、CG 都用占位图。
 *
 * 舞台本身不保存状态：引擎给出事件路径，plot/stage.ts 把它展开成一步一步的画面，这里只记"播到第几步"。
 * 播到最后一步时再找引擎要下一拍：手写剧本不调模型，立刻返回；没有剧本的幕由 AI 演出（流式返回进度），
 * 这时除了选项还可以直接输入想做的事。
 */
import type { DriftChoice, PlayChunk, PlayView, SaveInfo, WorldDetail } from '@auto-adv/engine/api';
import { foldPlot } from '@auto-adv/engine/progress';
import { buildTimeline, findStep, type StageStep, type StageView, type Timeline } from '@auto-adv/engine/stage';
import { Dices, EyeOff, FastForward, FolderOpen, Globe, History, Play, RefreshCw, Save, Settings2, Volume2, VolumeX } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { BgmTag, useStageBgm } from '../components/bgm.tsx';
import { BgImage, CgImage, useBgmRules, useBgUrl, useTimeOfDayRules } from '../lib/assets.tsx';
import {
  AssetProgress,
  Backlog,
  CueTags,
  Overlay,
  StageBack,
  StageCard,
  StageCheck,
  StageChoice,
  StageDock,
  StageLayers,
  StageTextBox,
  textLength,
  ToolButton,
  useShake,
  useTyping,
} from '../components/stage.tsx';
import { AdvWorldDynamics } from '../components/offscreen.tsx';
import { coverUrl } from '../components/world-art.tsx';
import { useAmbientBase } from '../lib/ambient.tsx';
import { useImmersive } from '../lib/shell.tsx';
import { useColorOf } from '../components/story.tsx';
import { useStageVoice, VoiceTag, voiceCps } from '../components/voice.tsx';
import { Button, ConfirmButton, cx, Input, Select, Spinner, useToast } from '../components/ui.tsx';
import { PlaythroughUsageLine } from '../components/usage.tsx';
import { engine, errorMessage, isAborted } from '../lib/engine.ts';
import { formatTime } from '../lib/format.ts';
import { useRouter } from '../lib/router.tsx';

const ENDING_KIND = { good: '好结局', normal: '普通结局', bad: '坏结局' } as const;
const PHASE_TEXT: Record<string, string> = {
  thinking: '导演正在安排这一拍…',
  writing: '演员们正在演出…',
  memory: '书记正在整理前情提要…',
  detour: '导演正在把这一段写成新的一幕…',
};

/** 跑偏时的四个选择（16.6）。 */
const DRIFT_OPTIONS: { choice: DriftChoice; label: string; hint: string }[] = [
  { choice: 'pull', label: '拉回来', hint: '下一拍用故事里发生的事，把场面带回这一幕' },
  { choice: 'detour', label: '就这样走', hint: '把这一段写成新的一幕，演完再接回主线' },
  { choice: 'pause', label: '暂停剧情图', hint: '之后跟着你的行动自由推进，随时可以恢复' },
  { choice: 'ignore', label: '不用管', hint: '这一幕里不再提醒' },
];

const SPEED_KEY = 'auto-adv:adv-text-speed';
const AUTO_KEY = 'auto-adv:adv-auto-delay';
const posKey = (pt: string) => `auto-adv:adv-pos:${pt}`;
const TEXT_SPEEDS = [
  { value: 20, label: '慢' },
  { value: 45, label: '中' },
  { value: 90, label: '快' },
  { value: 0, label: '瞬间' },
];
const AUTO_DELAYS = [
  { value: 0.6, label: '短' },
  { value: 1.2, label: '中' },
  { value: 2.4, label: '长' },
];

/** localStorage 可能不可用（隐私模式等），读写都包一层。 */
function readStore<T>(key: string, ok: (v: unknown) => v is T, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    if (raw === null) return fallback;
    const v: unknown = JSON.parse(raw);
    return ok(v) ? v : fallback;
  } catch {
    return fallback;
  }
}
function writeStore(key: string, v: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(v));
  } catch {
    // 忽略：只是记住偏好
  }
}
const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const isPos = (v: unknown): v is { eventId: string; index: number } =>
  typeof v === 'object' && v !== null && typeof (v as { eventId?: unknown }).eventId === 'string' && isNum((v as { index?: unknown }).index);

/** 打开周目时从哪一步开始：上次看到的地方；没有记录就从最后一个事件的第一步开始。 */
function initialCursor(t: Timeline, pt: string): number {
  const saved = readStore(posKey(pt), isPos, null);
  if (saved && t.steps.some((s) => s.eventId === saved.eventId)) return findStep(t, saved);
  const last = t.steps.at(-1)?.eventId;
  return t.steps.findIndex((s) => s.eventId === last);
}

type Mode = 'normal' | 'auto' | 'skip';
type Panel = 'backlog' | 'world' | 'save' | 'load' | 'settings' | 'ending' | null;

export function AdvPage({ world, initial, onBack }: { world: WorldDetail; initial: PlayView; onBack: () => void }) {
  const toast = useToast();
  const { navigate } = useRouter();
  const colorOf = useColorOf(world);
  const tint = (id: string | null, name: string) => colorOf(id, name) ?? '#a194ff';
  const ref = { worldId: initial.playthrough.worldId, playthroughId: initial.playthrough.id };
  // 导演每一拍报告的情绪：舞台按它换 BGM（18.7）
  const bgmRules = useBgmRules();
  const timeOfDay = useTimeOfDayRules();
  /** 时间线用这个周目的剧情图（含跑偏时插进来的幕）出标题卡。 */
  const timelineOf = (path: PlayView['path']) =>
    buildTimeline(path, {
      characters: world.characters,
      graph: world.graph ? foldPlot(world.graph, world.variables, path).graph : null,
      ...(bgmRules ? { bgm: bgmRules } : {}),
      ...(timeOfDay ? { timeOfDay } : {}),
    });

  const [view, setView] = useState(initial);
  /** 剧情图编辑器里开的试玩（20.6）：退出就删，回到编辑器。 */
  const trial = initial.playthrough.trial;
  const timeline = useMemo(() => timelineOf(view.path), [view.path, world, bgmRules, timeOfDay]);
  const graph = useMemo(() => (world.graph ? foldPlot(world.graph, world.variables, view.path).graph : null), [view.path, world]);
  const [cursor, setCursor] = useState(() => initialCursor(timelineOf(initial.path), initial.playthrough.id));
  const [mode, setMode] = useState<Mode>('normal');
  const [ctrl, setCtrl] = useState(false);
  // 按住 Ctrl 一小会儿才开始快进：Ctrl+K（命令面板）这类组合键不该顺手快进几句
  const ctrlTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [panel, setPanel] = useState<Panel>(null);
  const [hidden, setHidden] = useState(false);
  const [busy, setBusy] = useState(false);
  /** AI 演出时的进度（导演 / 演出 / 整理前情提要）。 */
  const [phase, setPhase] = useState<string | null>(null);
  const [action, setAction] = useState('');
  const controller = useRef<AbortController | null>(null);
  const [speed, setSpeed] = useState(() => readStore(SPEED_KEY, isNum, 45));
  const [autoDelay, setAutoDelay] = useState(() => readStore(AUTO_KEY, isNum, 1.2));
  const stageRef = useRef<HTMLDivElement>(null);
  const reported = useRef(new Set<string>());

  const steps = timeline.steps;
  const step: StageStep | undefined = steps[cursor];
  const stepKey = step ? `${cursor}:${step.eventId}:${step.index}` : `${cursor}`;
  const textLen = textLength(step);
  const adv = view.adv;
  const atEnd = cursor >= steps.length - 1;
  const skipping = mode === 'skip' || ctrl;
  // 配音（18.8）：快进时不念；语音生成好之前文本框先等一会儿，开始放了按语音的长短打字
  const voice = useStageVoice({ steps, cursor, stepKey, active: !skipping });
  // 打字机效果
  const typing = useTyping(stepKey, textLen, voiceCps(speed, textLen, voice), skipping, voice.hold);
  const { shown, typed } = typing;
  /** 跑偏了（16.6）：先问玩家怎么处理，回答之前不弹选项。 */
  const driftOpen = !!adv?.drift.ask && atEnd && typed && !busy;
  const menuOpen = !!adv?.menu && !adv.drift.ask && atEnd && typed && !busy;
  const stage: StageView = step?.view ?? timeline.end;
  const bgm = useStageBgm(stage.bgm);
  // 沉浸：侧栏、状态栏收起来，舞台占满；窗口的背景光跟着当前背景换
  useImmersive();
  const bgUrl = useBgUrl(stage.bg?.id);
  useAmbientBase(bgUrl ?? coverUrl(world.summary));

  // 记住看到哪里了（下次打开周目从这里继续）
  useEffect(() => {
    if (step) writeStore(posKey(ref.playthroughId), { eventId: step.eventId, index: step.index });
  }, [stepKey]);

  // CG 第一次显示时记跨周目解锁
  useEffect(() => {
    const cg = step?.cgShown;
    if (!step || !cg) return;
    const k = `${step.eventId}|${cg}`;
    if (reported.current.has(k)) return;
    reported.current.add(k);
    engine
      .call('advShown', { ...ref, eventId: step.eventId, cg })
      .then(async (r) => {
        if (!r.unlocked) return;
        toast('ok', `解锁了一张 CG：${cg}`);
        setView(await engine.call('getPlaythrough', ref));
      })
      .catch(() => {});
  }, [stepKey]);

  // 特效：震动
  useShake(stageRef, step, stepKey);

  /** 换一个新的 PlayView，place 算出舞台停在哪一步。 */
  const call = async (fn: (signal: AbortSignal) => Promise<PlayView>, place: (t: Timeline) => number): Promise<boolean> => {
    if (busy) return false;
    setBusy(true);
    const ac = new AbortController();
    controller.current = ac;
    try {
      const v = await fn(ac.signal);
      const t = timelineOf(v.path);
      setView(v);
      setCursor(place(t));
      return true;
    } catch (err) {
      if (!isAborted(err)) toast('err', errorMessage(err));
      setMode('normal');
      return false;
    } finally {
      if (controller.current === ac) controller.current = null;
      setBusy(false);
      setPhase(null);
    }
  };
  const onChunk = (c: PlayChunk) => {
    if (c.type === 'phase') setPhase(c.phase);
  };
  /** 往下演、选选项、自由输入、跑偏时的选择：AI 演出的幕会流式返回进度。新内容从第一条新步骤开始播。 */
  const act = (
    method: 'advNext' | 'advChoose' | 'advInput' | 'advDrift',
    extra: { index?: number; text?: string; choice?: DriftChoice } = {},
  ) => {
    const len = steps.length;
    const place = (t: Timeline) => Math.min(len, t.steps.length - 1);
    if (method === 'advDrift') {
      return call((sig) => engine.stream('advDrift', { ...ref, choice: extra.choice ?? 'pull' }, onChunk, sig), place);
    }
    if (method === 'advChoose') return call((sig) => engine.stream('advChoose', { ...ref, index: extra.index ?? 0 }, onChunk, sig), place);
    if (method === 'advInput') return call((sig) => engine.stream('advInput', { ...ref, text: extra.text ?? '' }, onChunk, sig), place);
    return call((sig) => engine.stream('advNext', ref, onChunk, sig), place);
  };

  const complete = typing.complete;

  const advance = () => {
    if (busy || panel) return;
    if (!typed) return complete();
    if (cursor < steps.length - 1) return setCursor(cursor + 1);
    if (!adv || adv.menu || adv.drift.ask) return;
    if (adv.finished) {
      setMode('normal');
      setPanel('ending');
      return;
    }
    if (adv.error || adv.stuck || adv.lost) {
      setMode('normal');
      return;
    }
    void act('advNext');
  };

  // 开场是空的（世界没有开场、第一幕由 AI 演出）：直接要第一拍
  const kicked = useRef(false);
  useEffect(() => {
    if (kicked.current || steps.length || !adv || adv.menu || adv.finished || adv.error || adv.lost) return;
    kicked.current = true;
    advance();
  }, [steps.length]);

  // 选项刚弹出来的一小会儿不接受点击：连点推进剧情时不会误选
  const menuAt = useRef(0);
  useEffect(() => {
    if (menuOpen) menuAt.current = Date.now();
  }, [menuOpen]);

  const choose = (index: number) => {
    if (!menuOpen || Date.now() - menuAt.current < 400) return;
    void act('advChoose', { index });
  };

  /** 跑偏时的选择。"就这样走"会插进新的一幕，下一拍在新的一幕里演。 */
  const answerDrift = async (choice: DriftChoice) => {
    if (busy) return;
    const ok = await act('advDrift', { choice });
    if (!ok || choice !== 'detour') return;
    const v = await engine.call('getPlaythrough', ref);
    if (v.adv?.scene) toast('ok', `插进了新的一幕「${v.adv.scene.title}」，演完再接回主线`);
  };

  /** 当前这一幕删掉了：跳到选的一幕；那一幕由 AI 演出的话接着要第一拍。 */
  const jumpTo = async (scene: string) => {
    let next: PlayView | null = null;
    const ok = await call(
      async () => (next = await engine.call('advJump', { ...ref, scene })),
      (t) => Math.min(steps.length, t.steps.length - 1),
    );
    const v = next as PlayView | null;
    if (ok && v?.adv?.aiScene && !v.adv.needsModel && !v.adv.menu) void act('advNext');
  };

  /** AI 演出的幕里可以不选选项，直接输入想做的事。 */
  const inputOpen =
    !!adv?.aiScene && !adv.needsModel && !adv.finished && !adv.error && !adv.drift.ask && atEnd && typed && !busy;
  const submitAction = () => {
    const text = action.trim();
    if (!text || !inputOpen) return;
    void act('advInput', { text }).then((ok) => ok && setAction(''));
  };

  /**
   * 重抽 AI 演的最后一拍：舞台停在这一拍上时可以重抽，原来的一拍留作分支。
   * 玩家的选择和检定不变，从新的一拍的第一步开始播。
   */
  const last = view.path.at(-1);
  const canRegenerate = last?.kind === 'ai' && !!last.plot && !adv?.needsModel && !busy && (step?.eventId === last.id || atEnd);
  const regenerate = async () => {
    if (!canRegenerate) return;
    setMode('normal');
    const place = (t: Timeline) => {
      const id = t.steps.at(-1)?.eventId;
      const i = t.steps.findIndex((s) => s.eventId === id);
      return i >= 0 ? i : t.steps.length - 1;
    };
    await call((sig) => engine.stream('advRegenerate', ref, onChunk, sig), place);
  };

  /** 回到某个选项之前重新选（之后的内容保留为分支）。 */
  const rewindTo = async (eventId: string) => {
    if (await call(() => engine.call('rewind', { ...ref, eventId }), (t) => t.steps.length - 1)) {
      setMode('normal');
      setPanel(null);
    }
  };

  // 自动播放、快进、停顿、标题卡
  useEffect(() => {
    if (panel || busy || hidden) return;
    if (atEnd && typed && (adv?.menu || adv?.error || adv?.stuck || adv?.lost || adv?.drift.ask)) {
      if (mode === 'skip') setMode('normal'); // 快进到选项就停下
      return;
    }
    let delay: number | null = null;
    if (step?.kind === 'card') delay = skipping ? 60 : 1800;
    else if (step?.kind === 'wait') delay = skipping ? 0 : (step.seconds ?? 1) * 1000;
    else if (skipping) delay = 40;
    else if (mode === 'auto' && typed) {
      // 有配音：等这句念完再停一下
      if (voice.status === 'playing') return;
      delay = voice.status === 'ended' ? autoDelay * 1000 : step?.kind === 'text' ? autoDelay * 1000 + textLen * 45 : 1500;
    }
    if (delay === null) return;
    const t = setTimeout(advance, delay);
    return () => clearTimeout(t);
  });

  // 键盘：空格 / 回车继续，按住 Ctrl 快进，A 自动，H 隐藏文本框，PageUp 回想，数字键选选项
  useEffect(() => {
    const down = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (e.key === 'Control') {
        if (!ctrlTimer.current) ctrlTimer.current = setTimeout(() => setCtrl(true), 180);
        return;
      }
      if (e.ctrlKey || e.metaKey) return stopCtrl();
      if (e.key === 'Escape') {
        if (panel) setPanel(null);
        else setHidden(false);
        return;
      }
      if (panel) return;
      if (e.key === ' ' || e.key === 'Enter') {
        e.preventDefault();
        if (hidden) setHidden(false);
        else if (!menuOpen && !driftOpen) advance();
      } else if (e.key === 'PageUp') setPanel('backlog');
      else if (e.key === 'a' || e.key === 'A') setMode((m) => (m === 'auto' ? 'normal' : 'auto'));
      else if (e.key === 'h' || e.key === 'H') setHidden((h) => !h);
      else if (menuOpen && /^[1-9]$/.test(e.key)) {
        const i = Number(e.key) - 1;
        if (adv?.menu?.options[i]?.enabled) choose(i);
      }
    };
    const stopCtrl = () => {
      if (ctrlTimer.current) clearTimeout(ctrlTimer.current);
      ctrlTimer.current = null;
      setCtrl(false);
    };
    const up = (e: KeyboardEvent) => {
      if (e.key === 'Control') stopCtrl();
    };
    const blur = stopCtrl;
    window.addEventListener('keydown', down);
    window.addEventListener('keyup', up);
    window.addEventListener('blur', blur);
    return () => {
      window.removeEventListener('keydown', down);
      window.removeEventListener('keyup', up);
      window.removeEventListener('blur', blur);
    };
  });

  // 顶部显示的是舞台播到的这一步的幕和数值，不是引擎已经算到的地方（选完之后的一拍是一起算出来的，不能提前剧透）
  const sceneNow = useMemo(() => {
    const sc = step?.scene ? graph?.scenes.find((x) => x.id === step.scene) : undefined;
    if (!sc) return adv?.scene ?? null;
    const ch = sc.chapter ? graph?.chapters.find((c) => c.id === sc.chapter) : undefined;
    return { id: sc.id, title: sc.title || sc.id, chapter: ch ? ch.title || ch.id : null };
  }, [step?.scene, adv?.scene, graph]);
  const varsNow = useMemo(() => {
    const v: Record<string, unknown> = { ...adv?.vars };
    for (let i = steps.length - 1; i > cursor; i--) {
      for (const c of [...(steps[i]?.vars ?? [])].reverse()) v[c.var] = c.from;
    }
    return v;
  }, [adv?.vars, steps, cursor]);
  const visibleVars = world.variables.filter((v) => v.visible && v.id in varsNow);
  const varLabel = (id: string) => world.variables.find((v) => v.id === id)?.label || id;
  const varShown = (id: string) => world.variables.find((v) => v.id === id)?.visible ?? false;
  const lastChoice = timeline.backlog.findLast((b) => b.kind === 'choice' && b.step <= cursor + 1);
  const textVisible = !hidden && step?.kind === 'text';

  const actionForm = (
    <form
      className="st-action"
      data-testid="adv-input"
      onClick={(e) => e.stopPropagation()}
      onSubmit={(e) => {
        e.preventDefault();
        submitAction();
      }}
    >
      <input
        value={action}
        onChange={(e) => setAction(e.target.value)}
        maxLength={200}
        placeholder={menuOpen ? '或者，直接写下你想做的事…' : '写下你想做的事，或者点击画面继续…'}
        className="st-action-input"
      />
      <button type="submit" disabled={!action.trim()} className="btn-primary press st-action-go">
        行动
      </button>
    </form>
  );

  const toolbar = (
    <StageDock>
      <ToolButton icon={History} label="回想" kbd="PageUp" testId="adv-backlog" onClick={() => setPanel('backlog')} />
      <ToolButton icon={Play} label="自动播放" kbd="A" testId="adv-auto" active={mode === 'auto'} onClick={() => setMode(mode === 'auto' ? 'normal' : 'auto')} />
      <ToolButton icon={FastForward} label="快进" kbd="Ctrl" testId="adv-skip" active={skipping} onClick={() => setMode(mode === 'skip' ? 'normal' : 'skip')} />
      {voice.available && (
        <ToolButton icon={voice.muted ? VolumeX : Volume2} label={voice.muted ? '配音已关' : '配音'} testId="adv-voice-toggle" active={!voice.muted} onClick={voice.toggleMute} />
      )}
      {canRegenerate && <ToolButton icon={RefreshCw} label="重抽这一拍" testId="adv-regenerate" onClick={() => void regenerate()} />}
      {view.offscreen && <ToolButton icon={Globe} label="世界动态" testId="adv-world" onClick={() => setPanel('world')} />}
      <ToolButton icon={Save} label="存档" testId="adv-save" onClick={() => setPanel('save')} />
      <ToolButton icon={FolderOpen} label="读档" testId="adv-load" onClick={() => setPanel('load')} />
      <ToolButton icon={Settings2} label="设置" testId="adv-settings" onClick={() => setPanel('settings')} />
      <ToolButton icon={EyeOff} label="收起界面" kbd="H" testId="adv-hide" onClick={() => setHidden(true)} />
    </StageDock>
  );

  return (
    <div className="st-wrap flex h-full items-center justify-center" style={{ containerType: 'size' }}>
      <div
        ref={stageRef}
        data-testid="adv-stage"
        data-step={cursor}
        data-kind={step?.kind ?? 'none'}
        data-busy={busy ? '1' : '0'}
        className="st-stage relative cursor-default overflow-hidden bg-black text-white select-none"
        style={{ width: 'min(100cqw, calc(100cqh * 16 / 9))', aspectRatio: '16 / 9', containerType: 'inline-size' }}
        onClick={() => (hidden ? setHidden(false) : menuOpen || driftOpen || (inputOpen && action.trim()) ? undefined : advance())}
        onContextMenu={(e) => {
          e.preventDefault();
          setHidden((h) => !h);
        }}
        onWheel={(e) => {
          if (e.deltaY < 0 && !panel) setPanel('backlog');
        }}
      >
        <StageLayers p="adv" stage={stage} step={step} stepKey={stepKey} tint={tint} dimAll={menuOpen || driftOpen} />

        {/* 顶部：返回、所在的幕、工具条、音乐、数值 */}
        {!hidden && (
          <div className="st-top pointer-events-none">
            <StageBack testId="adv-exit" onClick={onBack} label={trial ? '结束试玩' : undefined} />
            <div className="flex min-w-0 flex-col items-start gap-[0.5em]">
              {sceneNow && (
                <div className="st-chapter" data-testid="adv-scene">
                  {sceneNow.chapter && <small>{sceneNow.chapter}</small>}
                  <b>{sceneNow.title}</b>
                </div>
              )}
              {trial && (
                <span className="st-chip st-chip-accent" data-testid="adv-trial">
                  试玩
                </span>
              )}
              <AssetProgress p="adv" />
              {adv?.drift.paused && (
                <span className="st-chip pointer-events-auto flex items-center gap-[0.6em] text-warn" data-testid="adv-paused">
                  剧情图已暂停，按你的行动自由推进
                  <button
                    type="button"
                    data-testid="adv-resume"
                    disabled={busy}
                    className="rounded-full px-[0.6em] shadow-[inset_0_0_0_1px_rgb(255_201_107/.4)] hover:bg-warn/20 disabled:opacity-40"
                    onClick={(e) => {
                      e.stopPropagation();
                      void answerDrift('resume');
                    }}
                  >
                    恢复剧情图
                  </button>
                </span>
              )}
              <CueTags step={step} stepKey={stepKey} />
            </div>
            <span className="flex-1" />
            <div className="flex flex-col items-end gap-[0.6em]">
              {toolbar}
              <div className="flex max-w-[46cqw] flex-wrap justify-end gap-[0.4em]">
                <BgmTag bgm={bgm} className="st-chip pointer-events-auto hover:text-white" />
                {visibleVars.map((v) => (
                  <span key={v.id} className="st-chip" data-testid="adv-var">
                    {v.label || v.id} <b className="font-semibold text-white tabular-nums">{formatValue(varsNow[v.id])}</b>
                  </span>
                ))}
              </div>
              {step?.vars
                ?.filter((c) => varShown(c.var))
                .map((c) => (
                  <span key={`${stepKey}${c.var}`} className="st-toast stage-float">
                    {varLabel(c.var)} <b>{delta(c.from, c.to)}</b>
                  </span>
                ))}
            </div>
          </div>
        )}

        {/* 进入新的一幕：标题卡；检定 */}
        <StageCard p="adv" step={step} stepKey={stepKey} />
        <StageCheck p="adv" step={step} stepKey={stepKey} varLabel={varLabel} />

        {/* 选项 */}
        {menuOpen && adv?.menu && !hidden && (
          // 容器不接点击：顶部的"恢复剧情图"按钮不会被盖住
          <div className="st-choices pointer-events-none [&>*]:pointer-events-auto" data-testid="adv-menu">
            {adv.menu.source === 'exits' && <div className="st-choices-q">接下来去哪里？</div>}
            {adv.menu.options.map((o, i) => (
              <StageChoice key={`${o.label}${i}`} index={i} testId={`adv-option-${i}`} disabled={!o.enabled || busy} locked={!o.enabled} onClick={() => choose(i)}>
                <span>{o.label}</span>
                {o.check && (
                  <span className="st-check-tag">
                    <Dices className="size-[1.1em]" strokeWidth={1.8} />
                    {o.check.var ? `${varLabel(o.check.var)} · ` : ''}难度 {o.check.dc}
                  </span>
                )}
                {!o.enabled && o.lockedBy && <span className="st-locked">需要：{o.lockedBy}</span>}
              </StageChoice>
            ))}
            {inputOpen && actionForm}
          </div>
        )}
        {/* 跑偏：问玩家怎么处理 */}
        {driftOpen && !hidden && (
          <div className="st-choices pointer-events-none [&>*]:pointer-events-auto" data-testid="adv-drift">
            <div className="text-center">
              <div className="font-serif text-[max(14px,1.5cqw)] tracking-wide text-white/90">
                这几拍离开了「{sceneNow?.title ?? adv?.scene?.title ?? '这一幕'}」要讲的事
              </div>
              <div className="mt-[0.3em] text-[max(11px,1.05cqw)] text-white/55">要怎么办？</div>
            </div>
            <div className="grid w-[64cqw] max-w-full grid-cols-2 gap-[0.8cqw]">
              {DRIFT_OPTIONS.map((o) => {
                const disabled = busy || (o.choice === 'detour' && !adv?.drift.detour);
                return (
                  <button
                    key={o.choice}
                    type="button"
                    data-testid={`adv-drift-${o.choice}`}
                    disabled={disabled}
                    onClick={() => void answerDrift(o.choice)}
                    className="st-option press"
                  >
                    <div className="text-[max(13px,1.35cqw)]">{o.label}</div>
                    <div className="mt-[0.2em] text-[max(10px,0.95cqw)] text-white/50">{o.hint}</div>
                  </button>
                );
              })}
            </div>
          </div>
        )}
        {inputOpen && !menuOpen && !hidden && (
          <div className="absolute inset-x-0 bottom-[32%] flex justify-center" data-testid="adv-actions">
            {actionForm}
          </div>
        )}

        {/* 当前这一幕在剧情图里删掉了：选跳到哪一幕接着玩（20.12 第 5 条） */}
        {adv?.lost && !busy && atEnd && (
          <div
            className="absolute inset-x-0 top-0 bottom-[30%] flex flex-col items-center justify-center gap-[0.8cqw]"
            data-testid="adv-lost"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="text-center">
              <div className="font-serif text-[max(14px,1.5cqw)] tracking-wide text-white/90">这一幕（{adv.lost.scene}）在剧情图里已经删掉了</div>
              <div className="mt-[0.3em] text-[max(11px,1.05cqw)] text-white/55">要跳到哪一幕接着玩？</div>
            </div>
            <div className="grid max-h-[60%] w-[60%] grid-cols-2 gap-[0.6cqw] overflow-y-auto">
              {adv.lost.options.map((o) => (
                <button
                  key={o.id}
                  type="button"
                  data-testid={`adv-lost-${o.id}`}
                  onClick={() => void jumpTo(o.id)}
                  className="st-option press text-[max(12px,1.2cqw)]"
                >
                  {o.title}
                </button>
              ))}
            </div>
          </div>
        )}

        {/* 文本框 */}
        {!hidden && step?.kind !== 'card' && (
          <StageTextBox
            p="adv"
            text={textVisible ? (step?.text ?? null) : null}
            textKey={stepKey}
            next={typed && !menuOpen && !driftOpen && !busy && !!step}
            shown={shown}
            typed={typed}
            tint={tint}
            extra={
              <>
                {!step && !adv?.menu && <span className="text-white/50">（还没有内容）</span>}
                {!step && busy && <span className="text-white/50">{PHASE_TEXT[phase ?? ''] ?? '准备中…'}</span>}
                {atEnd && typed && adv?.stuck && <span className="text-err">✕ {adv.stuck}</span>}
                {atEnd && typed && adv?.error && <span className="text-err">✕ {adv.error}</span>}
              </>
            }
            status={
              <>
                {busy && <Spinner className="size-3" />}
                {busy && phase && <span data-testid="adv-phase">{PHASE_TEXT[phase] ?? phase}</span>}
                {adv?.needsModel && atEnd && !busy && (
                  <button
                    type="button"
                    className="text-warn underline-offset-2 hover:underline"
                    data-testid="adv-needs-model"
                    onClick={(e) => {
                      e.stopPropagation();
                      navigate({ page: 'settings' });
                    }}
                  >
                    没配模型，这一幕先用占位旁白 · 去设置
                  </button>
                )}
                <VoiceTag p="adv" voice={voice} />
                {mode === 'auto' && <span className="text-accent-strong">自动播放</span>}
                {skipping && <span className="text-warn">快进中</span>}
              </>
            }
          />
        )}

        {/* 面板 */}
        {panel === 'backlog' && (
          <Overlay p="adv" title="回想" side onClose={() => setPanel(null)} testId="adv-backlog-panel">
            <Backlog
              p="adv"
              timeline={timeline}
              cursor={cursor}
              colorOf={colorOf}
              busy={busy}
              onRewind={(id) => void rewindTo(id)}
              voice={voice}
            />
          </Overlay>
        )}
        {panel === 'world' && view.offscreen && (
          <Overlay p="adv" title="世界动态" side onClose={() => setPanel(null)} testId="adv-world-panel">
            <AdvWorldDynamics playRef={ref} initial={view.offscreen} world={world} />
          </Overlay>
        )}
        {(panel === 'save' || panel === 'load') && (
          <Overlay p="adv" title={panel === 'save' ? '存档' : '读档'} onClose={() => setPanel(null)} testId="adv-saves-panel">
            <Saves
              mode={panel}
              saves={view.saves}
              busy={busy}
              onSave={(name) =>
                void call(
                  () => engine.call('saveSlot', { ...ref, name, ...(step ? { at: { eventId: step.eventId, index: step.index } } : {}) }),
                  () => cursor,
                ).then((ok) => ok && toast('ok', '已存档'))
              }
              onLoad={(s) =>
                void call(() => engine.call('loadSave', { ...ref, saveId: s.id }), (t) => findStep(t, s.at)).then((ok) => {
                  if (!ok) return;
                  typing.forget();
                  setMode('normal');
                  setPanel(null);
                })
              }
              onDelete={(s) => void call(() => engine.call('deleteSave', { ...ref, saveId: s.id }), () => cursor)}
            />
          </Overlay>
        )}
        {panel === 'settings' && (
          <Overlay p="adv" title="设置" onClose={() => setPanel(null)} testId="adv-settings-panel">
            <div className="grid max-w-md grid-cols-2 gap-4 text-sm">
              <label className="flex flex-col gap-1.5">
                <span className="text-xs text-muted">文字速度</span>
                <Select
                  value={speed}
                  onChange={(e) => {
                    setSpeed(Number(e.target.value));
                    writeStore(SPEED_KEY, Number(e.target.value));
                  }}
                >
                  {TEXT_SPEEDS.map((s) => (
                    <option key={s.value} value={s.value}>
                      {s.label}
                    </option>
                  ))}
                </Select>
              </label>
              <label className="flex flex-col gap-1.5">
                <span className="text-xs text-muted">自动播放的停顿</span>
                <Select
                  value={autoDelay}
                  onChange={(e) => {
                    setAutoDelay(Number(e.target.value));
                    writeStore(AUTO_KEY, Number(e.target.value));
                  }}
                >
                  {AUTO_DELAYS.map((s) => (
                    <option key={s.value} value={s.value}>
                      {s.label}
                    </option>
                  ))}
                </Select>
              </label>
              <p className="col-span-2 text-xs leading-relaxed text-faint">
                空格 / 回车 / 点击：继续 · 按住 Ctrl：快进（到选项停下） · A：自动 · H 或右键：隐藏文本框 · PageUp 或滚轮向上：回想 ·
                数字键：选选项 · Esc：关闭面板。配音的音量、谁配音在世界的素材设置里改，工具栏的「配音」只管这台电脑上放不放。
              </p>
              {!trial && (
                <div className="col-span-2">
                  <PlaythroughUsageLine worldId={ref.worldId} playthroughId={ref.playthroughId} />
                </div>
              )}
            </div>
          </Overlay>
        )}
        {panel === 'ending' && adv && (
          <Overlay p="adv" title="周目结束" onClose={() => setPanel(null)} testId="adv-ending">
            <div className="space-y-5 text-sm">
              {adv.ending && (
                <div className="st-ending" data-kind={adv.ending.kind}>
                  <div className="st-ending-kind">
                    {ENDING_KIND[adv.ending.kind]}
                    {adv.ending.hidden ? ' · 隐藏结局' : ''}
                  </div>
                  <div className="st-ending-title" data-testid="adv-ending-title">
                    {adv.ending.title}
                  </div>
                  <i className="st-card-line" aria-hidden />
                </div>
              )}
              <div className="grid grid-cols-3 gap-3 text-center">
                <Stat label="结局" value={`${adv.progress.reached} / ${adv.progress.total}`} testId="adv-progress-endings" />
                <Stat label="CG" value={`${adv.progress.cgs.unlocked.length} / ${adv.progress.cgs.total}`} />
                <Stat label="走过的幕" value={`${adv.progress.scenes.visited} / ${adv.progress.scenes.total}`} />
              </div>
              <div className="flex flex-wrap justify-center gap-2">
                {adv.progress.endings
                  .filter((e) => !e.hidden || e.reached)
                  .map((e) => (
                    <span key={e.id} className={cx('tag', e.reached ? 'tag-accent' : 'tag-dim')}>
                      {e.reached ? e.title : '？？？'}
                    </span>
                  ))}
              </div>
              <div className="flex justify-center gap-2 pt-2">
                {lastChoice?.kind === 'choice' && lastChoice.rewindTo && (
                  <Button data-testid="adv-ending-rewind" onClick={() => void rewindTo(lastChoice.rewindTo as string)}>
                    回到上一个选择
                  </Button>
                )}
                <Button
                  onClick={() =>
                    void engine
                      .call('startPlaythrough', { worldId: ref.worldId, mode: 'adv' })
                      .then((v) => navigate({ page: 'play', worldId: ref.worldId, playthroughId: v.playthrough.id }))
                      .catch((err) => toast('err', errorMessage(err)))
                  }
                >
                  再玩一次
                </Button>
                <Button data-testid="adv-ending-collection" onClick={() => navigate({ page: 'world', worldId: ref.worldId, tab: 'collection' })}>
                  结局和 CG
                </Button>
                <Button variant="primary" onClick={onBack}>
                  返回世界
                </Button>
              </div>
            </div>
          </Overlay>
        )}
      </div>
    </div>
  );
}

function formatValue(v: unknown): string {
  if (typeof v === 'boolean') return v ? '是' : '否';
  return v === undefined ? '—' : String(v);
}

function delta(from: unknown, to: unknown): string {
  if (typeof from === 'number' && typeof to === 'number') return `${to >= from ? '+' : '-'}${Math.abs(to - from)}`;
  return `→ ${formatValue(to)}`;
}

function Stat({ label, value, testId }: { label: string; value: string; testId?: string }) {
  return (
    <div className="st-stat">
      <div className="text-xs text-muted">{label}</div>
      <div className="mt-1 text-xl font-semibold tabular-nums" data-testid={testId}>
        {value}
      </div>
    </div>
  );
}

function Saves({
  mode,
  saves,
  busy,
  onSave,
  onLoad,
  onDelete,
}: {
  mode: 'save' | 'load';
  saves: SaveInfo[];
  busy: boolean;
  onSave: (name: string) => void;
  onLoad: (s: SaveInfo) => void;
  onDelete: (s: SaveInfo) => void;
}) {
  const [name, setName] = useState('');
  return (
    <div className="mx-auto max-w-4xl space-y-4">
      {mode === 'save' && (
        <div className="flex gap-2">
          <Input placeholder="存档名（可以不填）" value={name} onChange={(e) => setName(e.target.value)} data-testid="adv-save-name" />
          <Button
            variant="primary"
            className="shrink-0"
            disabled={busy}
            data-testid="adv-save-confirm"
            onClick={() => {
              onSave(name);
              setName('');
            }}
          >
            存到新存档位
          </Button>
        </div>
      )}
      {saves.length === 0 && <p className="text-sm text-faint">还没有存档。</p>}
      <div className="grid grid-cols-2 gap-3">
        {saves.map((s) => (
          <div key={s.id} className="st-slot" data-testid="adv-save-slot">
            <div className="relative aspect-video w-36 shrink-0 overflow-hidden rounded-[10px] bg-black shadow-[0_0_0_0.5px_rgb(0_0_0/.5)]" style={{ containerType: 'inline-size' }}>
              {s.thumb?.bg && <BgImage id={s.thumb.bg} />}
              {s.thumb?.cg && <CgImage id={s.thumb.cg} />}
              {s.thumb && !s.thumb.cg && s.thumb.chars.length > 0 && (
                <div className="absolute inset-x-0 bottom-1 flex justify-center gap-1">
                  {s.thumb.chars.map((c) => (
                    <span key={c} className="size-3 rounded-full bg-white/60" />
                  ))}
                </div>
              )}
            </div>
            <div className="flex min-w-0 flex-1 flex-col">
              <div className="flex items-center justify-between gap-2">
                <span className="truncate text-sm font-medium">{s.name}</span>
                <span className="shrink-0 text-[11px] text-faint">{formatTime(s.createdAt)}</span>
              </div>
              {s.thumb?.scene && <div className="text-xs text-muted">{s.thumb.scene}</div>}
              <p className="mt-1 line-clamp-2 text-xs text-faint">{s.preview}</p>
              {mode === 'load' && (
                <div className="mt-auto flex gap-1.5 pt-2">
                  <Button size="sm" variant="primary" disabled={busy} data-testid="adv-load-slot" onClick={() => onLoad(s)}>
                    读取
                  </Button>
                  <ConfirmButton onConfirm={() => onDelete(s)}>删除</ConfirmButton>
                </div>
              )}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
