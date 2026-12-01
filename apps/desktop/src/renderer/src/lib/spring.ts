import { type RefObject, useCallback, useEffect, useLayoutEffect, useRef } from 'react';
import { useAppearance } from './appearance.tsx';

/**
 * 弹簧动画（22.2）：半隐式欧拉积分，每帧按 1/240 秒细分，稳定又不抖。
 * 参数来自 ui-moments（MIT，观默）的阻尼弹簧，按这里的手感调过。
 */

export interface Spring {
  x: number;
  v: number;
}

/** 走一步；返回还在不在动。 */
export function stepSpring(s: Spring, target: number, k: number, c: number, dt: number): boolean {
  const a = -k * (s.x - target) - c * s.v;
  s.v += a * dt;
  s.x += s.v * dt;
  return Math.abs(s.v) > 0.01 || Math.abs(s.x - target) > 0.01;
}

/** 一个动画循环：update(dt) 返回 true 表示还在动；调返回的函数开始（已经在跑就不重复开）。 */
export function springLoop(update: (dt: number) => boolean): () => void {
  let raf = 0;
  let last = 0;
  const tick = (now: number) => {
    const dt = Math.min(0.034, (now - (last || now)) / 1000 || 1 / 60);
    last = now;
    const steps = Math.max(1, Math.ceil(dt / (1 / 240)));
    let moving = false;
    for (let i = 0; i < steps; i++) moving = update(dt / steps) || moving;
    raf = moving ? requestAnimationFrame(tick) : 0;
    if (!raf) last = 0;
  };
  return () => {
    if (!raf) raf = requestAnimationFrame(tick);
  };
}

const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));

/**
 * 液态指示条：选中项变了，指示条的前沿先跑过去（硬弹簧），后沿慢一点跟上（软弹簧），
 * 中间会被拉长一点、变细一点，像一滴液体。
 * container 里找 `[data-liquid-active]` 的元素作为目标；pill 是指示条本身（absolute 定位）。
 */
export function useLiquid(
  container: RefObject<HTMLElement | null>,
  pill: RefObject<HTMLElement | null>,
  axis: 'x' | 'y',
  activeKey: unknown,
) {
  const { reducedMotion } = useAppearance();
  const a = useRef<Spring>({ x: 0, v: 0 });
  const b = useRef<Spring>({ x: 0, v: 0 });
  const target = useRef({ a: 0, b: 0, cross: 0, crossSize: 0, lead: 'b' as 'a' | 'b', placed: false });

  const paint = useCallback(() => {
    const el = pill.current;
    if (!el) return;
    const t = target.current;
    const len = Math.max(8, b.current.x - a.current.x);
    const base = t.b - t.a || len;
    const squish = 1 - clamp((len / base - 1) * 0.05, 0, 0.08);
    if (axis === 'y') {
      el.style.top = '0px';
      el.style.left = `${t.cross}px`;
      el.style.width = `${t.crossSize}px`;
      el.style.height = `${len}px`;
      el.style.transform = `translateY(${a.current.x}px) scaleX(${squish})`;
    } else {
      el.style.left = '0px';
      el.style.top = `${t.cross}px`;
      el.style.height = `${t.crossSize}px`;
      el.style.width = `${len}px`;
      el.style.transform = `translateX(${a.current.x}px) scaleY(${squish})`;
    }
  }, [axis, pill]);

  const kick = useRef<() => void>(() => {});
  useEffect(() => {
    kick.current = springLoop((dt) => {
      const t = target.current;
      const fast: [number, number] = [560, 34];
      const slow: [number, number] = [230, 24];
      const [ka, ca] = t.lead === 'a' ? fast : slow;
      const [kb, cb] = t.lead === 'b' ? fast : slow;
      const m1 = stepSpring(a.current, t.a, ka, ca, dt);
      const m2 = stepSpring(b.current, t.b, kb, cb, dt);
      paint();
      return m1 || m2;
    });
  }, [paint]);

  const place = useCallback(
    (instant: boolean) => {
      const box = container.current;
      const el = pill.current;
      if (!box || !el) return;
      const item = box.querySelector<HTMLElement>('[data-liquid-active]');
      if (!item) {
        el.style.opacity = '0';
        target.current.placed = false;
        return;
      }
      el.style.opacity = '';
      const y = axis === 'y';
      const start = y ? item.offsetTop : item.offsetLeft;
      const end = start + (y ? item.offsetHeight : item.offsetWidth);
      const t = target.current;
      t.lead = start > a.current.x ? 'b' : 'a';
      t.a = start;
      t.b = end;
      t.cross = y ? item.offsetLeft : item.offsetTop;
      t.crossSize = y ? item.offsetWidth : item.offsetHeight;
      if (instant || reducedMotion || !t.placed) {
        a.current = { x: start, v: 0 };
        b.current = { x: end, v: 0 };
        t.placed = true;
        paint();
      } else kick.current();
    },
    [axis, container, pill, paint, reducedMotion],
  );

  // 选中项变了：滑过去
  useLayoutEffect(() => {
    place(false);
  }, [place, activeKey]);

  // 容器或者某一项的尺寸变了（窗口拉伸、字体加载完、标签上的数字出来了）：直接放到位。
  // 只看容器不够：容器宽度固定时，前面一项变宽会把选中项挤走，容器自己的尺寸却没变
  useEffect(() => {
    const box = container.current;
    if (!box) return;
    const ro = new ResizeObserver(() => place(true));
    const watch = () => {
      ro.disconnect();
      ro.observe(box);
      // 指示条自己在动画里一直变长变短，不算
      for (const el of box.children) if (el !== pill.current) ro.observe(el);
    };
    watch();
    const mo = new MutationObserver(watch);
    mo.observe(box, { childList: true });
    return () => {
      mo.disconnect();
      ro.disconnect();
    };
  }, [container, pill, place]);
}
