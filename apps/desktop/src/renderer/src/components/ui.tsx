import {
  type ButtonHTMLAttributes,
  type ComponentProps,
  type CSSProperties,
  createContext,
  type HTMLAttributes,
  type InputHTMLAttributes,
  type ReactNode,
  type SelectHTMLAttributes,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from 'react';
import { createPortal } from 'react-dom';
import { useLens } from '../lib/lens.ts';
import { useLiquid } from '../lib/spring.ts';

export function cx(...parts: (string | false | null | undefined)[]): string {
  return parts.filter(Boolean).join(' ');
}

type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger';

const buttonStyles: Record<ButtonVariant, string> = {
  primary: 'btn-primary font-semibold',
  secondary: 'btn-glass',
  ghost: 'text-muted hover:bg-white/7 hover:text-fg',
  danger: 'text-err hover:bg-err/12',
};

export function Button({
  variant = 'secondary',
  size = 'md',
  loading,
  className,
  children,
  disabled,
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: ButtonVariant; size?: 'sm' | 'md'; loading?: boolean }) {
  return (
    <button
      type="button"
      disabled={disabled || loading}
      className={cx(
        'press inline-flex shrink-0 items-center justify-center gap-1.5 rounded-full font-medium whitespace-nowrap',
        'disabled:cursor-not-allowed disabled:opacity-45',
        size === 'sm' ? 'h-7 px-3 text-xs' : 'h-9 px-4 text-[13.5px]',
        buttonStyles[variant],
        className,
      )}
      {...rest}
    >
      {loading && <Spinner />}
      {children}
    </button>
  );
}

const fieldBase = 'field rounded-[10px] px-3 text-sm text-fg placeholder:text-faint outline-none disabled:opacity-60';

/**
 * 输入框的默认宽度（占满）和高度。传进来的 className 自己写了宽（w-…）或高（h-…）时用它的，
 * 不然两个 width 类同时在，生效的是样式表里排在后面的那个，w-44 这类写了也不管用。
 */
function field(className: string | undefined, height: string | null, extra: string): string {
  const has = (prefix: string) => new RegExp(`(^|\\s)${prefix}-`).test(className ?? '');
  return cx(fieldBase, !has('w') && 'w-full', height && !has('h') && height, extra, className);
}

export function Input({ className, ...rest }: InputHTMLAttributes<HTMLInputElement>) {
  return <input className={field(className, 'h-9', '')} {...rest} />;
}

export function Textarea({ className, ...rest }: ComponentProps<'textarea'>) {
  return <textarea className={field(className, null, 'py-2 leading-relaxed')} {...rest} />;
}

export function Select({ className, children, ...rest }: SelectHTMLAttributes<HTMLSelectElement>) {
  return (
    <select className={field(className, 'h-9', 'select-chevron cursor-pointer appearance-none pr-8')} {...rest}>
      {children}
    </select>
  );
}

export function Field({
  label,
  hint,
  children,
  className,
}: {
  label: string;
  hint?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <label className={cx('flex flex-col gap-1.5', className)}>
      <span className="text-xs font-medium text-muted">{label}</span>
      {children}
      {hint && <span className="text-xs text-faint">{hint}</span>}
    </label>
  );
}

/** 一块玻璃面板。后面是已经糊成光的背景，所以不再做背景模糊（便宜，也不影响里面的弹层定位）。 */
export function Card({ children, className, ...rest }: HTMLAttributes<HTMLDivElement> & { 'data-testid'?: string }) {
  return (
    <div className={cx('glass glass-static rounded-2xl', className)} {...rest}>
      {children}
    </div>
  );
}

type BadgeTone = 'neutral' | 'ok' | 'warn' | 'err' | 'accent';
const badgeTones: Record<BadgeTone, string> = {
  neutral: 'bg-white/8 text-muted',
  ok: 'bg-ok/14 text-ok',
  warn: 'bg-warn/14 text-warn',
  err: 'bg-err/14 text-err',
  accent: 'bg-accent-soft text-accent-strong shadow-[0_0_14px_-6px_var(--color-accent)]',
};

export function Badge({ tone = 'neutral', children, title }: { tone?: BadgeTone; children: ReactNode; title?: string }) {
  return (
    <span
      title={title}
      className={cx('inline-flex h-5 items-center gap-1 rounded-full px-2 text-[11px] font-medium whitespace-nowrap', badgeTones[tone])}
    >
      {children}
    </span>
  );
}

export function Spinner({ className }: { className?: string }) {
  return (
    <span
      aria-hidden
      className={cx('inline-block size-3.5 animate-spin rounded-full border-2 border-current border-r-transparent', className)}
    />
  );
}

export function PageHeader({ title, subtitle, actions }: { title: string; subtitle?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="flex items-end justify-between gap-4 px-8 pt-7 pb-5">
      <div className="min-w-0">
        <h1 className="text-[22px] font-semibold tracking-tight">{title}</h1>
        {subtitle && <p className="mt-1 text-sm text-muted">{subtitle}</p>}
      </div>
      {actions && <div className="flex shrink-0 items-center gap-2">{actions}</div>}
    </div>
  );
}

export function Empty({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="panel-dashed flex flex-col items-center justify-center gap-2 rounded-2xl px-6 py-12 text-center">
      <div className="text-sm font-medium">{title}</div>
      {children && <div className="max-w-md text-sm text-muted">{children}</div>}
    </div>
  );
}

/** 分段控件：选中项下面是一块液态玻璃指示条，用弹簧滑过去（22.2）。 */
export function Segmented<T extends string>({
  value,
  onChange,
  items,
  testIdPrefix = 'tab',
  className,
  size = 'md',
}: {
  value: T;
  onChange: (v: T) => void;
  items: { value: T; label: ReactNode; title?: string }[];
  testIdPrefix?: string;
  className?: string;
  size?: 'sm' | 'md';
}) {
  const box = useRef<HTMLDivElement>(null);
  const pill = useRef<HTMLSpanElement>(null);
  useLiquid(box, pill, 'x', value);
  return (
    <div
      ref={box}
      className={cx('relative inline-flex flex-wrap gap-0.5 rounded-[12px] bg-black/18 p-[3px] shadow-[inset_0_1px_2px_rgb(0_0_0/0.35)]', className)}
    >
      <span ref={pill} aria-hidden className="liquid rounded-[9px]" />
      {items.map((it) => (
        <button
          key={it.value}
          type="button"
          title={it.title}
          data-testid={`${testIdPrefix}-${it.value}`}
          data-liquid-active={value === it.value ? '' : undefined}
          aria-pressed={value === it.value}
          onClick={() => onChange(it.value)}
          className={cx(
            'relative z-10 rounded-[9px] whitespace-nowrap transition-colors duration-200',
            size === 'sm' ? 'h-6 px-2.5 text-xs' : 'h-7 px-3 text-[13px]',
            value === it.value ? 'text-fg' : 'text-muted/80 hover:text-fg',
          )}
        >
          {it.label}
        </button>
      ))}
    </div>
  );
}

export function Tabs<T extends string>(props: { value: T; onChange: (v: T) => void; items: { value: T; label: ReactNode }[] }) {
  return <Segmented {...props} />;
}

/** 开关：按住时圆钮拉长，打开时轨道发光。 */
export function Toggle({
  checked,
  onChange,
  disabled,
  label,
  testId,
}: {
  checked: boolean;
  onChange: (v: boolean) => void;
  disabled?: boolean;
  label: string;
  testId?: string;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      data-testid={testId}
      className="toggle"
      onClick={() => onChange(!checked)}
    />
  );
}

/** 橡皮筋：拖过头时越拖越拉不动（ui-moments，MIT，观默）。 */
function rubberBand(over: number, limit = 28, k = 0.35): number {
  return (1 - 1 / ((Math.abs(over) * k) / limit + 1)) * limit * Math.sign(over);
}

/** 滑块：拖的时候变成一滴透明的玻璃，拖到头会被橡皮筋拉住，松手弹回。 */
export function Slider({
  value,
  min,
  max,
  step = 1,
  onChange,
  label,
  testId,
}: {
  value: number;
  min: number;
  max: number;
  step?: number;
  onChange: (v: number) => void;
  label: string;
  testId?: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [drag, setDrag] = useState(false);
  const [over, setOver] = useState(0);
  const pct = ((value - min) / (max - min || 1)) * 100;
  const fromX = (clientX: number) => {
    const r = ref.current?.getBoundingClientRect();
    if (!r) return { v: value, over: 0 };
    const x = clientX - r.left;
    const raw = min + (Math.min(Math.max(x, 0), r.width) / (r.width || 1)) * (max - min);
    const v = Math.round(raw / step) * step;
    return { v: Math.min(max, Math.max(min, Number(v.toFixed(4)))), over: x < 0 ? x : x > r.width ? x - r.width : 0 };
  };
  return (
    <div
      ref={ref}
      role="slider"
      tabIndex={0}
      aria-label={label}
      aria-valuemin={min}
      aria-valuemax={max}
      aria-valuenow={value}
      data-testid={testId}
      data-drag={drag ? '1' : '0'}
      className="slider cursor-pointer"
      style={{ '--p': `${pct}%`, translate: `${rubberBand(over)}px 0` } as CSSProperties}
      onPointerDown={(e) => {
        e.currentTarget.setPointerCapture(e.pointerId);
        setDrag(true);
        const r = fromX(e.clientX);
        if (r.v !== value) onChange(r.v);
      }}
      onPointerMove={(e) => {
        if (!drag) return;
        const r = fromX(e.clientX);
        setOver(r.over);
        if (r.v !== value) onChange(r.v);
      }}
      onPointerUp={() => {
        setDrag(false);
        setOver(0);
      }}
      onPointerCancel={() => {
        setDrag(false);
        setOver(0);
      }}
      onKeyDown={(e) => {
        const d = e.key === 'ArrowRight' || e.key === 'ArrowUp' ? step : e.key === 'ArrowLeft' || e.key === 'ArrowDown' ? -step : 0;
        if (!d) return;
        e.preventDefault();
        onChange(Math.min(max, Math.max(min, Number((value + d).toFixed(4)))));
      }}
    >
      <div className="track" />
      <div className="fill" />
      <div className="knob" />
    </div>
  );
}

/** 盖住标题栏以下部分的弹层（挂到 body 上，不受玻璃面板的定位影响）。 */
export function Overlay({
  children,
  onClose,
  dark,
  className,
  testId,
}: {
  children: ReactNode;
  onClose?: () => void;
  dark?: boolean;
  className?: string;
  testId?: string;
}) {
  useEffect(() => {
    if (!onClose) return;
    const on = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    addEventListener('keydown', on);
    return () => removeEventListener('keydown', on);
  }, [onClose]);
  return createPortal(
    <div
      className={cx('overlay', dark && 'overlay-dark', className)}
      // 浮层是传送到 body 下的，但 React 的事件还会冒泡回原来的父组件（比如舞台点一下就往下走），这里截住
      onClick={(e) => {
        e.stopPropagation();
        onClose?.();
      }}
      data-testid={testId}
    >
      {children}
    </div>,
    document.body,
  );
}

/** 对话框：一块液态玻璃。 */
export function Modal({ children, onClose, testId, wide }: { children: ReactNode; onClose: () => void; testId?: string; wide?: boolean }) {
  const lens = useLens<HTMLDivElement>({ bezel: 26, dim: 0.6 });
  return (
    <Overlay onClose={onClose}>
      {/* 玻璃在外层、滚动在里层：玻璃的光边和高光是绝对定位的，放在滚动的那层里会跟着内容滚走 */}
      <div
        ref={lens}
        className={cx('glass glass-sheet sheet-in flex max-h-full w-full flex-col overflow-hidden rounded-[22px]', wide ? 'max-w-3xl' : 'max-w-lg')}
        onClick={(e) => e.stopPropagation()}
        data-testid={testId}
      >
        <div className="min-h-0 overflow-y-auto p-6">{children}</div>
      </div>
    </Overlay>
  );
}

// ───────────── 提示条 ─────────────

interface Toast {
  id: number;
  tone: 'ok' | 'err' | 'info';
  text: string;
}

const ToastContext = createContext<(tone: Toast['tone'], text: string) => void>(() => {});

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const push = useCallback((tone: Toast['tone'], text: string) => {
    const id = Date.now() + Math.random();
    setToasts((t) => [...t, { id, tone, text }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), tone === 'err' ? 7000 : 3000);
  }, []);
  return (
    <ToastContext.Provider value={push}>
      {children}
      <div className="pointer-events-none fixed right-5 bottom-[calc(var(--statusbar-h)+16px)] z-[70] flex w-96 flex-col gap-2">
        {toasts.map((t) => (
          <div
            key={t.id}
            data-toast={t.tone}
            className={cx(
              'glass glass-chrome toast-in pointer-events-auto flex items-start gap-3 rounded-2xl px-4 py-3 text-sm',
              t.tone === 'err' && 'text-[#ffd4d4]',
              t.tone === 'ok' && 'text-[#d2f7e4]',
            )}
          >
            <span
              aria-hidden
              className={cx(
                'mt-1.5 size-2 shrink-0 rounded-full',
                t.tone === 'err' && 'bg-err shadow-[0_0_10px_var(--color-err)]',
                t.tone === 'ok' && 'bg-ok shadow-[0_0_10px_var(--color-ok)]',
                t.tone === 'info' && 'bg-accent shadow-[0_0_10px_var(--color-accent)]',
              )}
            />
            <span className="min-w-0 flex-1 leading-relaxed">{t.text}</span>
          </div>
        ))}
      </div>
    </ToastContext.Provider>
  );
}

export function useToast() {
  return useContext(ToastContext);
}

/** 需要点两次的危险操作（不用系统弹窗，避免打断）。 */
export function ConfirmButton({
  onConfirm,
  children,
  confirmText = '确认？',
  size = 'sm',
  variant = 'danger',
  disabled,
  title,
  testId,
}: {
  onConfirm: () => void;
  children: ReactNode;
  confirmText?: string;
  size?: 'sm' | 'md';
  variant?: ButtonVariant;
  disabled?: boolean;
  title?: string;
  testId?: string;
}) {
  const [armed, setArmed] = useState(false);
  useEffect(() => {
    if (!armed) return;
    const t = setTimeout(() => setArmed(false), 3000);
    return () => clearTimeout(t);
  }, [armed]);
  return (
    <Button
      size={size}
      variant={armed ? 'danger' : variant}
      disabled={disabled}
      title={title}
      data-testid={testId}
      className={armed ? 'bg-err/14 text-err shadow-[0_0_18px_-6px_var(--color-err)]' : undefined}
      onClick={() => {
        if (armed) {
          setArmed(false);
          onConfirm();
        } else setArmed(true);
      }}
    >
      {armed ? confirmText : children}
    </Button>
  );
}

/** 极简 Markdown：标题、列表、段落、粗体。世界观正文够用了。 */
export function Markdown({ text, className }: { text: string; className?: string }) {
  const blocks: ReactNode[] = [];
  let list: string[] = [];
  const inline = (s: string) =>
    s.split(/(\*\*[^*]+\*\*)/g).map((part, i) =>
      part.startsWith('**') && part.endsWith('**') ? (
        <strong key={i} className="font-semibold text-fg">
          {part.slice(2, -2)}
        </strong>
      ) : (
        part
      ),
    );
  const flush = () => {
    if (!list.length) return;
    const items = list;
    list = [];
    blocks.push(
      <ul key={`l${blocks.length}`} className="list-disc space-y-1 pl-5">
        {items.map((it, i) => (
          <li key={i}>{inline(it)}</li>
        ))}
      </ul>,
    );
  };
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    const li = /^[-*•]\s+(.*)$/.exec(line) ?? /^\d+[.、]\s*(.*)$/.exec(line);
    if (li) {
      list.push(li[1] ?? '');
      continue;
    }
    flush();
    if (!line) continue;
    const h = /^(#{1,4})\s+(.*)$/.exec(line);
    if (h) {
      blocks.push(
        <h3 key={blocks.length} className="mt-5 mb-1 text-sm font-semibold text-fg first:mt-0">
          {h[2]}
        </h3>,
      );
    } else {
      blocks.push(<p key={blocks.length}>{inline(line)}</p>);
    }
  }
  flush();
  return <div className={cx('space-y-2 text-sm leading-relaxed text-muted', className)}>{blocks}</div>;
}
