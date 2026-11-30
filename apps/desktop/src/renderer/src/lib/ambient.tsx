import { type CSSProperties, createContext, type ReactNode, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { useAppearance } from './appearance.tsx';

/**
 * 背景的光（22.4）：当前世界的画面糊成光，加三团极光，颜色从这个世界的画面里取。
 * 页面用 useAmbientBase(url) 说"这一页是哪个世界"；鼠标停在某个世界上时用 hover(url) 临时换过去
 * （设置里「背景跟随世界配色」关了就不换）。
 */

export type Palette = [string, string, string];
export const DEFAULT_PALETTE: Palette = ['#4f7dff', '#ffae57', '#49c6e5'];

const paletteCache = new Map<string, Promise<Palette>>();

function rgbToHsl(r: number, g: number, b: number): [number, number, number] {
  r /= 255;
  g /= 255;
  b /= 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  if (max === min) return [0, 0, l];
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  const h = max === r ? (g - b) / d + (g < b ? 6 : 0) : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [h * 60, s, l];
}

const hsl = (h: number, s: number, l: number) => `hsl(${h.toFixed(0)} ${(s * 100).toFixed(0)}% ${(l * 100).toFixed(0)}%)`;

/**
 * 从像素里挑三个有代表性的颜色：粗分 12 个色相桶，按"鲜艳程度 × 像素数"排序，取前三个不同色相的；
 * 再把饱和度和亮度拉到适合发光的范围。画面太灰时缺的用默认颜色补。
 */
export function pickPalette(pixels: Uint8ClampedArray): Palette {
  const buckets = Array.from({ length: 12 }, () => ({ w: 0, h: 0, s: 0, l: 0, n: 0 }));
  for (let i = 0; i < pixels.length; i += 4) {
    if ((pixels[i + 3] ?? 0) < 128) continue;
    const [h, s, l] = rgbToHsl(pixels[i] ?? 0, pixels[i + 1] ?? 0, pixels[i + 2] ?? 0);
    if (s < 0.12 || l < 0.08 || l > 0.94) continue;
    const b = buckets[Math.floor(h / 30) % 12];
    if (!b) continue;
    const w = s * (0.35 + l);
    b.w += w;
    b.h += h * w;
    b.s += s * w;
    b.l += l * w;
    b.n += 1;
  }
  const ranked = buckets
    .filter((b) => b.n > 2 && b.w > 0)
    .sort((a, b) => b.w - a.w)
    .map((b) => hsl(b.h / b.w, Math.min(0.9, Math.max(0.55, (b.s / b.w) * 1.25)), Math.min(0.68, Math.max(0.55, b.l / b.w + 0.12))));
  return [ranked[0] ?? DEFAULT_PALETTE[0], ranked[1] ?? DEFAULT_PALETTE[1], ranked[2] ?? DEFAULT_PALETTE[2]];
}

/** 一张图的配色和平均亮度（0–1）。 */
interface Analysis {
  palette: Palette;
  lum: number;
}
const analysisCache = new Map<string, Promise<Analysis>>();
const FALLBACK: Analysis = { palette: DEFAULT_PALETTE, lum: 0.3 };

/** 平均亮度（粗略的感知亮度，不做线性化）。 */
export function meanLuminance(pixels: Uint8ClampedArray): number {
  let sum = 0;
  let n = 0;
  for (let i = 0; i < pixels.length; i += 4) {
    if ((pixels[i + 3] ?? 0) < 128) continue;
    sum += (0.2126 * (pixels[i] ?? 0) + 0.7152 * (pixels[i + 1] ?? 0) + 0.0722 * (pixels[i + 2] ?? 0)) / 255;
    n += 1;
  }
  return n ? sum / n : FALLBACK.lum;
}

/** 读一张图（缩到 24×24 再算），同一张图只算一次。 */
function analyze(url: string): Promise<Analysis> {
  let p = analysisCache.get(url);
  if (!p) {
    p = new Promise<Analysis>((resolve) => {
      const img = new Image();
      img.crossOrigin = 'anonymous';
      img.decoding = 'async';
      img.onload = () => {
        try {
          const c = document.createElement('canvas');
          c.width = c.height = 24;
          const ctx = c.getContext('2d', { willReadFrequently: true });
          if (!ctx) return resolve(FALLBACK);
          ctx.drawImage(img, 0, 0, 24, 24);
          const data = ctx.getImageData(0, 0, 24, 24).data;
          resolve({ palette: pickPalette(data), lum: meanLuminance(data) });
        } catch {
          resolve(FALLBACK);
        }
      };
      img.onerror = () => resolve(FALLBACK);
      img.src = url;
    });
    analysisCache.set(url, p);
  }
  return p;
}

/** 读一张图的配色。 */
export function paletteOf(url: string): Promise<Palette> {
  return analyze(url).then((a) => a.palette);
}

/**
 * 背景光压暗多少：一般的画面压到 0.62；很亮的画面（白天、浅色、大片纯色）压得更多，
 * 不然整个窗口被染成一片亮色，玻璃上的字看不清。
 */
export function ambientBrightness(lum: number): number {
  return Math.min(0.62, Math.max(0.34, 0.24 / Math.max(lum, 0.01)));
}

interface AmbientState {
  /** 这一页的世界画面（null 表示没有）。 */
  setBase: (url: string | null) => void;
  /** 鼠标停在某个世界上：临时换成它的光；null 回到这一页的。 */
  hover: (url: string | null) => void;
}

const AmbientContext = createContext<AmbientState>({ setBase: () => {}, hover: () => {} });

interface Layers {
  a: string | null;
  b: string | null;
  front: 'a' | 'b';
}
const LayersContext = createContext<Layers>({ a: null, b: null, front: 'a' });

export function AmbientProvider({ children }: { children: ReactNode }) {
  const { appearance } = useAppearance();
  const [base, setBase] = useState<string | null>(null);
  const [hovered, setHovered] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const shown = (appearance.followWorld ? hovered : null) ?? base;
  // 两层图交替淡入淡出
  const [layers, setLayers] = useState<Layers>({ a: null, b: null, front: 'a' });

  useEffect(() => {
    setLayers((l) => {
      const cur = l.front === 'a' ? l.a : l.b;
      if (cur === shown) return l;
      return l.front === 'a' ? { ...l, b: shown, front: 'b' } : { ...l, a: shown, front: 'a' };
    });
    let stale = false;
    const root = document.documentElement;
    const apply = ([g1, g2, g3]: Palette) => {
      if (stale) return;
      root.style.setProperty('--g1', g1);
      root.style.setProperty('--g2', g2);
      root.style.setProperty('--g3', g3);
    };
    if (shown) void paletteOf(shown).then(apply);
    else apply(DEFAULT_PALETTE);
    return () => {
      stale = true;
    };
  }, [shown]);

  const hover = useCallback((url: string | null) => {
    if (timer.current) clearTimeout(timer.current);
    // 进来快、离开慢一点，划过几张卡片时不闪
    timer.current = setTimeout(() => setHovered(url), url ? 110 : 500);
  }, []);

  const value = useMemo(() => ({ setBase, hover }), [hover]);
  return (
    <AmbientContext.Provider value={value}>
      <LayersContext.Provider value={layers}>{children}</LayersContext.Provider>
    </AmbientContext.Provider>
  );
}

/** 背景层本身，放在窗口最底下（窗口外壳里）。 */
export function AmbientBackdrop() {
  const { a, b, front } = useContext(LayersContext);
  const { pointerLight } = useAppearance().appearance;
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!pointerLight) return;
    let raf = 0;
    let x = 0;
    let y = 0;
    const paint = () => {
      raf = 0;
      ref.current?.style.setProperty('--px', `${x}px`);
      ref.current?.style.setProperty('--py', `${y}px`);
    };
    const on = (e: PointerEvent) => {
      x = e.clientX;
      y = e.clientY;
      if (!raf) raf = requestAnimationFrame(paint);
    };
    addEventListener('pointermove', on, { passive: true });
    return () => {
      removeEventListener('pointermove', on);
      if (raf) cancelAnimationFrame(raf);
    };
  }, [pointerLight]);
  return (
    <div ref={ref} className="ambient" aria-hidden>
      <AmbientImage url={a} on={front === 'a'} />
      <AmbientImage url={b} on={front === 'b'} />
      <div className="aurora">
        <i />
        <i />
        <i />
      </div>
      {pointerLight && <div className="ambient-light" />}
      <div className="ambient-vignette" />
    </div>
  );
}

/** 背景光里的一层图：按这张图的亮度决定压暗多少。 */
function AmbientImage({ url, on }: { url: string | null; on: boolean }) {
  const [dim, setDim] = useState<number | null>(null);
  useEffect(() => {
    if (!url) return;
    let stale = false;
    void analyze(url).then((a) => {
      if (!stale) setDim(ambientBrightness(a.lum));
    });
    return () => {
      stale = true;
    };
  }, [url]);
  return (
    <div
      className="ambient-img"
      // 亮度还没算出来时先不显示，免得先闪一下亮的
      data-on={on && url && dim !== null ? '1' : '0'}
      style={url ? ({ backgroundImage: `url("${url}")`, '--amb-dim': dim ?? 0.62 } as CSSProperties) : undefined}
    />
  );
}

export function useAmbient() {
  return useContext(AmbientContext);
}

/** 这一页的世界画面：进来时设上，离开时去掉。 */
/** 这一页的背景光用哪张图。null = 没有图（默认的光）；undefined = 这一页不管，交给里面的组件（比如剧场按当前背景换）。 */
export function useAmbientBase(url: string | null | undefined) {
  const { setBase } = useAmbient();
  useEffect(() => {
    if (url !== undefined) setBase(url);
  }, [setBase, url]);
  useEffect(() => () => setBase(null), [setBase]);
}
