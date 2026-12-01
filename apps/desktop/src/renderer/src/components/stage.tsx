/**
 * VN 舞台的共用部件：剧情 ADV（pages/Adv.tsx）和观察模式的舞台看法（pages/ObserveStage.tsx）都用它们。
 * 画面由 @auto-adv/engine/stage 的时间线给出（每一步带着完整画面），这里只负责画出来。
 * testId 前缀 p 区分两个页面（adv-text / observe-text ……）。
 */
import type { StageStep, StageText, StageView, Timeline } from '@auto-adv/engine/stage';
import { ChevronLeft, ChevronRight, type LucideIcon, X } from 'lucide-react';
import { type CSSProperties, type ReactNode, type RefObject, useEffect, useRef, useState } from 'react';
import { BgImage, CgImage, isAiCg, useAssetsContext, useAssetUrl, useBgUrl, useSpriteUrl } from '../lib/assets.tsx';
import { useLens } from '../lib/lens.ts';
import { useRouter } from '../lib/router.tsx';
import { PlaceholderSprite, Silhouette } from './placeholder.tsx';
import { Button, cx, Overlay as ScreenOverlay } from './ui.tsx';

export const OUTCOME = { crit: '大成功', success: '成功', narrow: '险胜', fail: '失败' } as const;

const LONG = Number.MAX_SAFE_INTEGER;

/** 这一步要逐字显示的字数（不是文字的步骤为 0）。 */
export const textLength = (step: StageStep | undefined) => (step?.kind === 'text' ? [...(step.text?.text ?? '')].length : 0);

/**
 * 打字机：stepKey 换了就从头逐字显示，cps 是每秒几个字。instant 或 cps ≤ 0 时直接显示完整；
 * 已经打完的一步回来时不再重打。complete() 跳过打字；forget() 忘掉打完的记录（读档后重新打）。
 * hold 为 true 时先不打（配音还在生成），放开后才开始；速度在开始打的那一刻定下（打到一半语音到了也不重打）。
 */
export function useTyping(stepKey: string, len: number, cps: number, instant: boolean, hold = false) {
  // 打到第几个字，连同是哪一步的：换了一步、effect 还没跑的那一次渲染也不会把上一步的"打完了"算到这一步上
  const [st, setSt] = useState({ key: '', n: LONG });
  const doneKey = useRef('');
  const timer = useRef<ReturnType<typeof setInterval> | null>(null);
  const rate = useRef(cps);
  rate.current = cps;
  const skip = instant || cps <= 0;
  useEffect(() => {
    if (!len) return;
    if (skip || doneKey.current === stepKey) {
      doneKey.current = stepKey;
      setSt({ key: stepKey, n: LONG });
      return;
    }
    setSt({ key: stepKey, n: 0 });
    if (hold) return;
    let i = 0;
    const t = setInterval(() => {
      i += 1;
      setSt({ key: stepKey, n: i });
      if (i >= len) {
        clearInterval(t);
        doneKey.current = stepKey;
      }
    }, 1000 / rate.current);
    timer.current = t;
    return () => clearInterval(t);
  }, [stepKey, skip, hold]);
  const shown = st.key === stepKey ? st.n : skip || doneKey.current === stepKey ? LONG : 0;
  return {
    shown,
    typed: !len || shown >= len,
    complete: () => {
      if (timer.current) clearInterval(timer.current);
      doneKey.current = stepKey;
      setSt({ key: stepKey, n: LONG });
    },
    forget: () => {
      doneKey.current = '';
    },
  };
}

/** 一次性特效：震动。 */
export function useShake(stageRef: RefObject<HTMLDivElement | null>, step: StageStep | undefined, stepKey: string) {
  useEffect(() => {
    if (step?.cues?.some((c) => c.op === 'effect' && c.id === 'shake')) stageRef.current?.classList.add('stage-shake');
    const el = stageRef.current;
    const t = setTimeout(() => el?.classList.remove('stage-shake'), 500);
    return () => clearTimeout(t);
  }, [stepKey]);
}

/** 背景、立绘、CG 和闪白。 */
export function StageLayers({
  p,
  stage,
  step,
  stepKey,
  tint,
  dimAll,
}: {
  p: string;
  stage: StageView;
  step: StageStep | undefined;
  stepKey: string;
  tint: (id: string | null, name: string) => string;
  /** 所有立绘都暗下去（弹出选项时）。 */
  dimAll?: boolean;
}) {
  const speaker = step?.text?.speaker ?? null;
  // 时段背景还没画好时用的是白天那张：画好了换过去（按实际用的文件淡入，同一张图不重复淡入）
  const bgUrl = useBgUrl(stage.bg?.id);
  return (
    <>
      {stage.bg ? (
        <div key={bgUrl ?? stage.bg.id} className={cx('absolute inset-0', stage.bg.transition !== 'none' && 'stage-fade')} data-testid={`${p}-bg`} data-bg={stage.bg.id}>
          <BgImage id={stage.bg.id} testId={`${p}-bg-image`} />
        </div>
      ) : (
        <div className="absolute inset-0 bg-[#07080c]" />
      )}
      {stage.sprites.map((s) => (
        <div
          key={s.key}
          data-testid={`${p}-sprite`}
          data-char={s.characterId ?? s.name}
          data-x={s.x}
          className="stage-rise absolute bottom-0 h-[86%] transition-[left] duration-500"
          style={{ left: `${s.x}%`, transform: 'translateX(-50%)' }}
        >
          <SpriteImage
            p={p}
            characterId={s.characterId}
            name={s.name}
            expr={s.expr}
            color={tint(s.characterId, s.name)}
            dim={dimAll || (!!speaker && step?.text?.kind === 'say' && speaker.characterId !== s.characterId)}
          />
        </div>
      ))}
      {stage.cg && <StageCg key={stage.cg} p={p} id={stage.cg} />}
      {step?.cues?.some((c) => c.op === 'effect' && c.id === 'flash') && (
        <div key={`flash${stepKey}`} className="stage-flash pointer-events-none absolute inset-0 bg-white" />
      )}
    </>
  );
}

/** 舞台上的 CG：导演标的 CG 画好之前不显示，画好了在当前位置淡入（18.6）。 */
function StageCg({ p, id }: { p: string; id: string }) {
  const url = useAssetUrl(`cg/${id}`);
  if (!url && isAiCg(id)) return null;
  return (
    <div className="stage-fade absolute inset-0" data-testid={`${p}-cg`} data-cg={id} data-ready={url ? 'true' : 'false'}>
      <CgImage id={id} testId={`${p}-cg-image`} />
    </div>
  );
}

/** 立绘：画好了用真的图（表情还没画好先用平静的），没有就用占位的剪影（18.6）。 */
function SpriteImage({
  p,
  characterId,
  name,
  expr,
  color,
  dim,
}: {
  p: string;
  characterId: string | null;
  name: string;
  expr: string;
  color: string;
  dim: boolean;
}) {
  const url = useSpriteUrl(characterId, expr);
  // 世界里没有的临时人物：剪影
  if (!characterId) return <Silhouette name={name} dim={dim} />;
  if (!url) return <PlaceholderSprite name={name} expr={expr} color={color} dim={dim} />;
  return (
    <img
      key={url}
      src={url}
      alt={name}
      draggable={false}
      data-testid={`${p}-sprite-image`}
      data-expr={expr}
      className={cx('st-sprite stage-fade h-full w-auto max-w-none object-contain object-bottom select-none', dim && 'st-sprite-dim')}
    />
  );
}

/** 舞台顶部的素材进度（18.3）："素材 12 / 30"，点开是世界页的素材标签。画完了就不显示。 */
export function AssetProgress({ p }: { p: string }) {
  const ctx = useAssetsContext();
  const { navigate } = useRouter();
  const v = ctx?.view;
  if (!ctx || !v || v.counts.total === 0) return null;
  const { done, total, failed } = v.counts;
  if (done >= total && !v.state.working) return null;
  const note = v.state.needsModel ? '没配图像模型' : v.state.cap.reached ? '到了图片上限' : v.state.paused ? '已暂停' : failed ? `${failed} 张失败` : '';
  return (
    <button
      type="button"
      data-testid={`${p}-assets`}
      className="st-chip pointer-events-auto hover:text-white"
      title="打开素材页"
      onClick={(e) => {
        e.stopPropagation();
        navigate({ page: 'world', worldId: ctx.worldId, tab: 'assets' });
      }}
    >
      素材 {done} / {total}
      {note && <span className="ml-[0.5em] text-white/50">{note}</span>}
    </button>
  );
}

/** 剧本里写的音效、语音文件、视频、特效的提示（这些素材还没有）。 */
export function CueTags({ step, stepKey }: { step: StageStep | undefined; stepKey: string }) {
  return (
    <>
      {step?.cues
        ?.filter((c) => !(c.op === 'effect' && (c.id === 'shake' || c.id === 'flash')))
        .map((c, i) => (
          <span key={`${stepKey}${i}`} className="st-chip stage-float">
            {{ sfx: '♪ 音效', voice: '🎙 语音', video: '▶ 视频', effect: '✦ 特效' }[c.op]}：{c.id}
          </span>
        ))}
    </>
  );
}

/** 进入新一幕的标题卡。 */
export function StageCard({ p, step, stepKey }: { p: string; step: StageStep | undefined; stepKey: string }) {
  if (step?.kind !== 'card' || !step.card) return null;
  return (
    <div key={stepKey} className="st-card stage-fade-fast absolute inset-0 flex flex-col items-center justify-center gap-[1.3cqw]">
      {step.card.chapter && <div className="st-card-chapter">{step.card.chapter}</div>}
      <div className="st-card-title" data-testid={`${p}-card`}>
        {step.card.title}
      </div>
      <i className="st-card-line" aria-hidden />
    </div>
  );
}

/** 检定结果。 */
export function StageCheck({
  p,
  step,
  stepKey,
  varLabel,
}: {
  p: string;
  step: StageStep | undefined;
  stepKey: string;
  varLabel: (id: string) => string;
}) {
  const lens = useLens<HTMLDivElement>({ bezel: 26, dim: 0.53 });
  if (step?.kind !== 'check' || !step.check) return null;
  const c = step.check;
  return (
    <div className="absolute inset-0 flex items-center justify-center bg-black/25">
      <div ref={lens} key={stepKey} className="st-dice glass sheet-in" data-testid={`${p}-check`} data-outcome={c.outcome}>
        <div className="st-dice-sub">检定 · {c.label}</div>
        <div className="st-dice-num">{c.total}</div>
        <div className="st-dice-sub">
          d20 = {c.roll}
          {c.var ? ` ${c.modifier >= 0 ? '+' : '-'} ${Math.abs(c.modifier)}（${varLabel(c.var)}）` : ''}
          ，难度 {c.dc}
        </div>
        <div className="st-dice-res">{OUTCOME[c.outcome]}</div>
      </div>
    </div>
  );
}

/**
 * 文本框（22.5）：一块液态玻璃，左上角一块玻璃名字牌；文字用宋体，一个一个"晕开"地出现；
 * 底下一行是状态（生成进度、配音、自动、快进），打完了右下角一个轻轻跳动的箭头。
 */
export function StageTextBox({
  p,
  text,
  textKey,
  shown,
  typed,
  tint,
  extra,
  status,
  next,
}: {
  p: string;
  /** 要显示的文字；为 null 时文本框里只有 extra。 */
  text: StageText | null;
  /** 这句话是哪一步的：换了一步，字重新晕开。 */
  textKey: string;
  shown: number;
  typed: boolean;
  tint: (id: string | null, name: string) => string;
  /** 文字后面附加的内容（占位、错误、生成进度）。 */
  extra?: ReactNode;
  status?: ReactNode;
  /** 显示"点一下继续"的箭头。 */
  next?: boolean;
}) {
  const box = useLens<HTMLDivElement>({ bezel: 30, dim: 0.6 });
  const plate = useLens<HTMLDivElement>({ bezel: 14, dim: 0.63 });
  const speaker = text?.speaker ?? null;
  return (
    <div className="st-dlg">
      {speaker && (
        <div
          ref={plate}
          className="st-name glass"
          style={{ '--c': tint(speaker.characterId, speaker.name) } as CSSProperties}
          data-testid={`${p}-name`}
        >
          <i aria-hidden />
          {speaker.name}
        </div>
      )}
      <div ref={box} className="st-box glass">
        <div className={cx('st-text', text?.kind === 'narrate' && 'st-text-narrate', text?.kind === 'think' && 'st-text-think')} data-testid={`${p}-text`}>
          {text && (
            <span key={textKey}>
              {text.kind === 'think' ? '（' : text.kind === 'say' ? '「' : ''}
              {[...text.text].slice(0, shown).map((ch, i) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: 每个字的位置就是它的身份
                <span key={i} className="ink">
                  {ch}
                </span>
              ))}
              {typed && (text.kind === 'think' ? '）' : text.kind === 'say' ? '」' : '')}
            </span>
          )}
          {extra}
        </div>
        <div className="st-foot">
          <span className="flex min-w-0 items-center gap-[0.8em]">{status}</span>
          <span className={cx('st-next', next && 'on')} aria-hidden>
            <ChevronRight className="size-[1.4em]" strokeWidth={2} />
          </span>
        </div>
      </div>
    </div>
  );
}

/** 舞台右上角的工具条：一排图标按钮，悬停一会儿显示名字和快捷键。 */
export function StageDock({ children }: { children: ReactNode }) {
  const lens = useLens<HTMLDivElement>({ bezel: 18, dim: 0.7 });
  return (
    <div ref={lens} className="st-dock glass pointer-events-auto" onClick={(e) => e.stopPropagation()}>
      {children}
    </div>
  );
}

export function ToolButton({
  icon: Icon,
  label,
  kbd,
  onClick,
  active,
  testId,
}: {
  icon: LucideIcon;
  label: string;
  kbd?: string;
  onClick: () => void;
  active?: boolean;
  testId: string;
}) {
  return (
    <button type="button" data-testid={testId} aria-label={label} aria-pressed={active} onClick={onClick} className="press">
      <Icon className="size-[1.35em]" strokeWidth={1.7} />
      <span className="tip">
        {label}
        {kbd && <kbd>{kbd}</kbd>}
      </span>
    </button>
  );
}

/** 舞台左上角的返回：一颗圆的液态玻璃；试玩时是一块写着"结束试玩"的玻璃。 */
export function StageBack({ testId, onClick, label }: { testId: string; onClick: () => void; label?: string }) {
  const lens = useLens<HTMLButtonElement>({ bezel: label ? 14 : 18, dim: 0.78 });
  return (
    <button
      ref={lens}
      type="button"
      data-testid={testId}
      aria-label={label ?? '退出'}
      title={label ?? '退出'}
      className={cx('st-round glass press pointer-events-auto', label && 'st-round-wide')}
      onClick={(e) => {
        e.stopPropagation();
        onClick();
      }}
    >
      <ChevronLeft className="size-[1.4em]" strokeWidth={1.8} />
      {label}
    </button>
  );
}

/** 舞台上的选项：液态玻璃，一个接一个浮上来。 */
export function StageChoice({
  index,
  testId,
  disabled,
  locked,
  onClick,
  children,
}: {
  index: number;
  testId: string;
  disabled: boolean;
  /** 条件没满足：灰着，不能点。 */
  locked: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  // 选项矮，折射圈窄一点、中间少压暗一点（靠涂层压暗），亮背景上不会变成"亮框套暗芯"
  const lens = useLens<HTMLButtonElement>({ bezel: 14, dim: 0.78 });
  return (
    <button
      ref={lens}
      type="button"
      data-testid={testId}
      disabled={disabled}
      style={{ '--i': index } as CSSProperties}
      onClick={(e) => {
        e.stopPropagation();
        onClick();
      }}
      className={cx('st-choice glass press', locked && 'st-choice-locked')}
    >
      {children}
    </button>
  );
}

/** 盖在舞台上的面板（存档、设置、结局……）。点面板外面不关（免得误触继续剧情），用右上角或 Esc 关。side 是从右边滑出来的抽屉（回想）。 */
export function Overlay({
  p,
  title,
  children,
  onClose,
  testId,
  side,
}: {
  p: string;
  title: string;
  children: ReactNode;
  onClose: () => void;
  testId: string;
  side?: boolean;
}) {
  const lens = useLens<HTMLDivElement>({ bezel: 28, dim: 0.5 });
  return (
    <div
      className={cx('st-panel-wrap', side && 'st-panel-wrap-side')}
      onClick={(e) => e.stopPropagation()}
      onWheel={(e) => e.stopPropagation()}
      onContextMenu={(e) => e.stopPropagation()}
    >
      {/* 抽屉贴着舞台的边，后面是亮的工具条和画面，真折射会把它们拉成彩色的条纹：抽屉用普通磨砂 */}
      <div ref={side ? undefined : lens} className={cx('st-panel glass text-fg', side && 'st-panel-side')} data-testid={testId}>
        <div className="flex items-center justify-between gap-3 px-6 pt-4 pb-2">
          <div className="text-[15px] font-semibold tracking-wide">{title}</div>
          <Button variant="ghost" size="sm" className="size-8 px-0" onClick={onClose} data-testid={`${p}-panel-close`} aria-label="关闭" title="关闭（Esc）">
            <X className="size-[18px]" strokeWidth={1.8} />
          </Button>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto px-6 pt-2 pb-5">{children}</div>
      </div>
    </div>
  );
}

/** 回想：播过的台词、选择、检定、换幕，以及观众留下的导演指令和悄悄话。 */
/** 回想里导演标的 CG：画好了点开看大图。 */
function BacklogCg({ p, id, title }: { p: string; id: string; title: string }) {
  const url = useAssetUrl(`cg/${id}`);
  const [open, setOpen] = useState(false);
  return (
    <div className="flex items-center gap-2 text-sm text-muted" data-testid={`${p}-backlog-cg`} data-cg={id}>
      <span>🖼 CG「{title}」</span>
      {url ? (
        <Button size="sm" variant="ghost" data-testid={`${p}-backlog-cg-open`} onClick={() => setOpen(true)}>
          看大图
        </Button>
      ) : (
        <span className="text-xs text-faint">还没画好</span>
      )}
      {open && url && <CgLightbox url={url} caption={title} onClose={() => setOpen(false)} testId={`${p}-cg-view`} />}
    </div>
  );
}

/** 全屏看一张 CG：点任意处或按 Esc 关闭。 */
export function CgLightbox({ url, caption, onClose, testId }: { url: string; caption: string; onClose: () => void; testId?: string }) {
  useEffect(() => {
    const down = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', down, true);
    return () => window.removeEventListener('keydown', down, true);
  }, [onClose]);
  return (
    <ScreenOverlay dark className="flex-col gap-3" testId={testId} onClose={onClose}>
      <img src={url} alt="" className="max-h-[80vh] max-w-[90vw] rounded-lg object-contain" />
      <div className="text-sm text-white/70">{caption}</div>
      <div className="text-xs text-white/40">点击任意处或按 Esc 关闭</div>
    </ScreenOverlay>
  );
}

export function Backlog({
  p,
  timeline,
  cursor,
  colorOf,
  busy,
  onRewind,
  voice,
}: {
  p: string;
  timeline: Timeline;
  cursor: number;
  colorOf: (id: string | null, name: string) => string | undefined;
  busy: boolean;
  /** 选择旁边的"回到这里重新选"；不给就不显示。 */
  onRewind?: (eventId: string) => void;
  /** 台词旁边的重播配音（这一步配音才显示）。 */
  voice?: { voiced: (step: StageStep | undefined) => boolean; replay: (step: StageStep | undefined) => void };
}) {
  const end = useRef<HTMLDivElement>(null);
  // 新版 Chromium 的 scrollIntoView 返回 Promise，不能直接当作 effect 的返回值（React 会把它当清理函数调用）
  useEffect(() => {
    end.current?.scrollIntoView({ block: 'end' });
  }, []);
  // 播到最后一步时，记在最后一步之后的东西（刚做的选择、跑偏时的选择）也显示出来
  const entries = timeline.backlog.filter((b) => b.step <= cursor || cursor >= timeline.steps.length - 1);
  if (!entries.length) return <p className="text-sm text-faint">还没有内容。</p>;
  return (
    <div className="mx-auto max-w-3xl space-y-3.5 font-serif text-[15px] leading-[1.85]">
      {entries.map((b, i) => {
        if (b.kind === 'scene') {
          return (
            <div key={i} className="pt-3 text-center font-sans text-xs tracking-[0.3em] text-faint">
              {b.chapter ? `${b.chapter} · ` : ''}
              {b.title}
            </div>
          );
        }
        if (b.kind === 'check') {
          return (
            <p key={i} className="font-sans text-sm text-muted">
              🎲 检定「{b.check.label}」：{b.check.total}（难度 {b.check.dc}）→ {OUTCOME[b.check.outcome]}
            </p>
          );
        }
        if (b.kind === 'note') {
          return (
            <div key={i} className="rounded-lg bg-white/[.04] px-3 py-1.5 font-sans text-sm text-muted shadow-[inset_0_0_0_1px_rgb(255_255_255/.08)]" data-testid={`${p}-backlog-note`}>
              <span className="mr-2 text-xs text-accent-strong">{b.label}</span>
              {b.text}
            </div>
          );
        }
        if (b.kind === 'choice') {
          return (
            <div key={i} className="flex items-center justify-between gap-3 rounded-lg bg-accent-soft px-3 py-1.5 font-sans text-sm shadow-[inset_0_0_0_1px_rgb(123_140_255/.25)]">
              <span>▶ 你选了：{b.label}</span>
              {b.rewindTo && onRewind && (
                <Button size="sm" variant="ghost" disabled={busy} data-testid={`${p}-rewind`} onClick={() => onRewind(b.rewindTo as string)}>
                  回到这里重新选
                </Button>
              )}
            </div>
          );
        }
        if (b.kind === 'cg') return <BacklogCg key={i} p={p} id={b.id} title={b.title} />;
        const t = b.text;
        const at = timeline.steps[b.step];
        return (
          <div key={i}>
            {t.speaker && (
              <div className="text-[13px] font-semibold tracking-[0.1em]" style={{ color: colorOf(t.speaker.characterId, t.speaker.name) }}>
                {t.speaker.name}
              </div>
            )}
            <p className={cx(t.kind === 'narrate' && 'text-muted', t.kind === 'think' && 'text-[#c7c2ff]/90')}>
              {voice?.voiced(at) && (
                <button
                  type="button"
                  title="重播语音"
                  data-testid={`${p}-backlog-voice`}
                  className="mr-1.5 rounded px-1 text-xs text-faint hover:bg-white/10 hover:text-fg"
                  onClick={() => voice.replay(at)}
                >
                  🔊
                </button>
              )}
              {t.kind === 'think' ? `（${t.text}）` : t.kind === 'say' ? `「${t.text}」` : t.text}
            </p>
          </div>
        );
      })}
      <div ref={end} />
    </div>
  );
}
