import { useCallback, useEffect, useRef } from 'react';
import { useAppearance } from './appearance.tsx';

/**
 * 液态玻璃的真折射（22.3）。Electron 是 Chromium，可以把 SVG 滤镜当作 backdrop-filter：
 * 每块玻璃按自己的尺寸和圆角画一张位移图，边缘那一圈把后面的画面往里推，红绿蓝推的量不同（色散），
 * 中间用模糊、压暗过的画面，边缘和中间之间平滑过渡（边缘只比中间亮一点点）。
 * 折射强度为 0 时不挂滤镜，元素退回 CSS 里的普通磨砂。
 */

const SVG_NS = 'http://www.w3.org/2000/svg';
let defs: SVGDefsElement | null = null;
let seq = 0;

function defsRoot(): SVGDefsElement {
  if (defs?.isConnected) return defs;
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('width', '0');
  svg.setAttribute('height', '0');
  svg.style.position = 'absolute';
  svg.style.pointerEvents = 'none';
  defs = document.createElementNS(SVG_NS, 'defs');
  svg.appendChild(defs);
  document.body.appendChild(svg);
  return defs;
}

const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));

/** 位移图：圆角矩形的距离场，边缘 bezel 宽的一圈往里推，越靠外推得越多（t^1.6）。 */
export function lensMap(w: number, h: number, r: number, bezel: number): string {
  const s = Math.min(1, 420 / Math.max(w, h));
  const cw = Math.max(2, Math.round(w * s));
  const ch = Math.max(2, Math.round(h * s));
  const c = document.createElement('canvas');
  c.width = cw;
  c.height = ch;
  const ctx = c.getContext('2d');
  if (!ctx) return '';
  const img = ctx.createImageData(cw, ch);
  const d = img.data;
  const hw = w / 2;
  const hh = h / 2;
  r = Math.min(r, hw, hh);
  for (let py = 0; py < ch; py++) {
    for (let px = 0; px < cw; px++) {
      const x = (px + 0.5) / s - hw;
      const y = (py + 0.5) / s - hh;
      const qx = Math.abs(x) - (hw - r);
      const qy = Math.abs(y) - (hh - r);
      const sd = Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r;
      const dist = -sd;
      let nx = 0;
      let ny = 0;
      let m = 0;
      if (dist < bezel) {
        if (qx > 0 && qy > 0) {
          const l = Math.hypot(qx, qy) || 1;
          nx = (qx / l) * Math.sign(x);
          ny = (qy / l) * Math.sign(y);
        } else if (qx > qy) nx = Math.sign(x);
        else ny = Math.sign(y);
        m = clamp(1 - dist / bezel, 0, 1) ** 1.6;
      }
      const i = (py * cw + px) * 4;
      d[i] = 128 - nx * m * 127;
      d[i + 1] = 128 - ny * m * 127;
      d[i + 2] = 128;
      d[i + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  return c.toDataURL();
}

export interface LensParams {
  w: number;
  h: number;
  url: string;
  bezel: number;
  /** 中间压暗到多少（1 = 不压暗）。 */
  dim: number;
  refraction: number;
  chroma: number;
  blur: number;
}

/** 滤镜：三个通道分别按位移图挪（色散），边缘和压暗过的模糊中间按位移量平滑混合。 */
export function filterMarkup(p: LensParams): string {
  const S = (p.bezel * 2.3 * p.refraction) / 90;
  const c = p.chroma / 100;
  // 边缘那一圈折射过来的画面也糊一点：细节多的背景（书架、栏杆）被边缘拉长时不会变成一道道竖条纹，只留下弯过来的颜色和光
  const eb = Math.max(0.3, p.blur * 0.35);
  const rs = (p.dim + (1 - p.dim) * 0.7).toFixed(3);
  const dm = (sc: number, out: string) =>
    `<feDisplacementMap in="bs" in2="map" scale="${(S * sc).toFixed(2)}" xChannelSelector="R" yChannelSelector="G" result="${out}"/>`;
  return `
    <feGaussianBlur in="SourceGraphic" stdDeviation="${eb}" result="bs"/>
    <feGaussianBlur in="SourceGraphic" stdDeviation="${p.blur}" result="bl"/>
    <feImage href="${p.url}" x="0" y="0" width="${p.w}" height="${p.h}" preserveAspectRatio="none" result="map"/>
    ${dm(1, 'dr')}<feColorMatrix in="dr" type="matrix" values="1 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 1 0" result="r"/>
    ${dm(1 - c, 'dg')}<feColorMatrix in="dg" type="matrix" values="0 0 0 0 0 0 1 0 0 0 0 0 0 0 0 0 0 0 1 0" result="g"/>
    ${dm(1 - 2 * c, 'db')}<feColorMatrix in="db" type="matrix" values="0 0 0 0 0 0 0 0 0 0 0 0 1 0 0 0 0 0 1 0" result="b"/>
    <feBlend in="r" in2="g" mode="screen" result="rg"/>
    <feBlend in="rg" in2="b" mode="screen" result="edge"/>
    <feComponentTransfer in="map" result="mabs"><feFuncR type="table" tableValues="1 0 1"/><feFuncG type="table" tableValues="1 0 1"/><feFuncB type="discrete" tableValues="0"/><feFuncA type="discrete" tableValues="1"/></feComponentTransfer>
    <feColorMatrix in="mabs" type="matrix" values="0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 1.3 1.3 0 0 0" result="mask"/>
    <feComponentTransfer in="edge" result="edgeb"><feFuncR type="linear" slope="${rs}" intercept=".02"/><feFuncG type="linear" slope="${rs}" intercept=".02"/><feFuncB type="linear" slope="${rs}" intercept=".025"/></feComponentTransfer>
    <feComposite in="edgeb" in2="mask" operator="in" result="edgem"/>
    <feComponentTransfer in="bl" result="bld"><feFuncR type="linear" slope="${p.dim}"/><feFuncG type="linear" slope="${p.dim}"/><feFuncB type="linear" slope="${p.dim}" intercept=".01"/></feComponentTransfer>
    <feMerge result="m"><feMergeNode in="bld"/><feMergeNode in="edgem"/></feMerge>
    <feColorMatrix in="m" type="saturate" values="1.7"/>`;
}

interface LensState {
  id: string;
  filter: SVGFilterElement;
  w: number;
  h: number;
  url: string;
  bezel: number;
  timer: ReturnType<typeof setTimeout> | null;
  ro: ResizeObserver | null;
}

/**
 * 给一块玻璃挂上真折射。用法：`const ref = useLens({ bezel: 24, dim: .7 })`，`<div ref={ref} className="glass">`。
 * bezel：边缘折射带多宽（像素）；dim：中间压暗到多少。
 */
export function useLens<T extends HTMLElement>({ bezel, dim = 0.8 }: { bezel?: number; dim?: number } = {}) {
  const { appearance } = useAppearance();
  const { refraction, chroma, blur } = appearance;
  const elRef = useRef<T | null>(null);
  const state = useRef<LensState | null>(null);
  const params = useRef({ refraction, chroma, blur, dim, bezel });
  params.current = { refraction, chroma, blur, dim, bezel };

  const apply = useCallback(() => {
    const el = elRef.current;
    const st = state.current;
    if (!el || !st) return;
    const { refraction: rf, chroma: ch, blur: bl, dim: dm, bezel: bz } = params.current;
    const w = Math.round(el.offsetWidth);
    const h = Math.round(el.offsetHeight);
    if (rf <= 0 || w < 4 || h < 4) {
      el.style.removeProperty('backdrop-filter');
      el.style.removeProperty('-webkit-backdrop-filter');
      el.dataset.lens = 'off';
      return;
    }
    const want = Math.min(bz ?? Math.min(24, Math.min(w, h) / 2.4), Math.min(w, h) / 2);
    if (st.w !== w || st.h !== h || st.bezel !== want || !st.url) {
      const r = Number.parseFloat(getComputedStyle(el).borderTopLeftRadius) || 0;
      st.w = w;
      st.h = h;
      st.bezel = want;
      st.url = lensMap(w, h, r, want);
    }
    st.filter.setAttribute('width', String(w));
    st.filter.setAttribute('height', String(h));
    st.filter.innerHTML = filterMarkup({ w, h, url: st.url, bezel: want, dim: dm, refraction: rf, chroma: ch, blur: bl });
    const v = `url(#${st.id})`;
    el.style.setProperty('backdrop-filter', v);
    el.style.setProperty('-webkit-backdrop-filter', v);
    el.dataset.lens = 'on';
  }, []);

  // 材质参数变了：重写滤镜（位移图不用重画）
  useEffect(() => {
    apply();
  }, [apply, refraction, chroma, blur, dim, bezel]);

  return useCallback(
    (el: T | null) => {
      const prev = elRef.current;
      if (prev === el) return;
      if (prev && state.current) {
        state.current.filter.remove();
        state.current.ro?.disconnect();
        if (state.current.timer) clearTimeout(state.current.timer);
        state.current = null;
      }
      elRef.current = el;
      if (!el) return;
      const filter = document.createElementNS(SVG_NS, 'filter') as SVGFilterElement;
      const id = `lens${++seq}`;
      filter.setAttribute('id', id);
      filter.setAttribute('x', '0');
      filter.setAttribute('y', '0');
      filter.setAttribute('filterUnits', 'userSpaceOnUse');
      filter.setAttribute('primitiveUnits', 'userSpaceOnUse');
      filter.setAttribute('color-interpolation-filters', 'sRGB');
      defsRoot().appendChild(filter);
      const st: LensState = { id, filter, w: 0, h: 0, url: '', bezel: 0, timer: null, ro: null };
      state.current = st;
      apply();
      st.ro = new ResizeObserver(() => {
        if (st.timer) clearTimeout(st.timer);
        // 拖窗口大小时不每一帧重画位移图
        st.timer = setTimeout(apply, st.url ? 90 : 0);
      });
      st.ro.observe(el);
    },
    [apply],
  );
}
