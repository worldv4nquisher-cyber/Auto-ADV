import { type AppearanceSettings, AppearanceSettings as AppearanceSchema } from '@auto-adv/schema';
import { createContext, type ReactNode, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { engine, errorMessage } from './engine.ts';
import { useSettings } from './settings.tsx';

/**
 * 外观（22.6）：材质和光晕的参数。设置文件里存一份；拖滑块时先在界面上生效（preview），
 * 停下来再存，避免每一帧都写文件。
 */

export const APPEARANCE_DEFAULTS: AppearanceSettings = AppearanceSchema.parse({});

interface AppearanceState {
  appearance: AppearanceSettings;
  /** 系统或设置要求减少动效。 */
  reducedMotion: boolean;
  /** 改一项或几项：立刻生效，稍后存进设置。 */
  update: (patch: Partial<AppearanceSettings>) => void;
}

const AppearanceContext = createContext<AppearanceState>({
  appearance: APPEARANCE_DEFAULTS,
  reducedMotion: false,
  update: () => {},
});

/** 玻璃表面的颗粒：一张 128×128 的噪点图，做成 CSS 变量。 */
function makeNoise(): string {
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const ctx = c.getContext('2d');
  if (!ctx) return 'none';
  const img = ctx.createImageData(128, 128);
  for (let i = 0; i < img.data.length; i += 4) {
    const v = 110 + Math.random() * 90;
    img.data[i] = img.data[i + 1] = img.data[i + 2] = v;
    img.data[i + 3] = 34;
  }
  ctx.putImageData(img, 0, 0);
  return `url(${c.toDataURL()})`;
}

function useSystemReducedMotion(): boolean {
  const [reduced, setReduced] = useState(() => matchMedia('(prefers-reduced-motion: reduce)').matches);
  useEffect(() => {
    const mq = matchMedia('(prefers-reduced-motion: reduce)');
    const on = () => setReduced(mq.matches);
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, []);
  return reduced;
}

export function AppearanceProvider({ children }: { children: ReactNode }) {
  const { settings } = useSettings();
  const saved = settings?.appearance;
  const [local, setLocal] = useState<Partial<AppearanceSettings>>({});
  const pending = useRef<Partial<AppearanceSettings>>({});
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const systemReduced = useSystemReducedMotion();

  const appearance = useMemo(() => ({ ...APPEARANCE_DEFAULTS, ...saved, ...local }), [saved, local]);
  const reducedMotion = appearance.motion === 'reduced' || (appearance.motion === 'system' && systemReduced);

  useEffect(() => {
    document.documentElement.style.setProperty('--noise', makeNoise());
  }, []);

  useEffect(() => {
    const root = document.documentElement;
    root.style.setProperty('--blur', `${appearance.blur}px`);
    root.style.setProperty('--glow', String(appearance.glow / 100));
    root.style.setProperty('--grain', String(appearance.grain / 100));
    root.dataset.motion = appearance.motion;
    root.dataset.pointerLight = appearance.pointerLight ? '1' : '0';
  }, [appearance]);

  const flush = useCallback(() => {
    timer.current = null;
    const patch = pending.current;
    pending.current = {};
    if (!Object.keys(patch).length) return;
    engine.call('saveAppearance', { settings: patch }).catch((err) => console.error('[appearance] 保存失败：', errorMessage(err)));
  }, []);

  const update = useCallback(
    (patch: Partial<AppearanceSettings>) => {
      setLocal((l) => ({ ...l, ...patch }));
      pending.current = { ...pending.current, ...patch };
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(flush, 400);
    },
    [flush],
  );

  // 关窗口前把没存的存掉
  useEffect(() => {
    const on = () => {
      if (timer.current) {
        clearTimeout(timer.current);
        flush();
      }
    };
    addEventListener('beforeunload', on);
    return () => removeEventListener('beforeunload', on);
  }, [flush]);

  const value = useMemo(() => ({ appearance, reducedMotion, update }), [appearance, reducedMotion, update]);
  return <AppearanceContext.Provider value={value}>{children}</AppearanceContext.Provider>;
}

export function useAppearance() {
  return useContext(AppearanceContext);
}
