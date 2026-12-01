import { createContext, type ReactNode, useCallback, useContext, useEffect, useState } from 'react';

/**
 * 窗口外壳（22.4）里和页面有关的小东西：
 * - 标题栏上的面包屑。页面用 useCrumb('世界名') 说"这一页在看哪个世界"，离开时自动去掉。
 * - 沉浸：剧场（剧情 ADV）打开时侧栏和状态栏收起来，舞台占满标题栏以下的整个窗口；离开时恢复。
 */

const CrumbContext = createContext<{ crumb: string | null; setCrumb: (t: string | null) => void }>({
  crumb: null,
  setCrumb: () => {},
});

const ImmersiveContext = createContext<{ immersive: boolean; enter: () => () => void }>({
  immersive: false,
  enter: () => () => {},
});

export function CrumbProvider({ children }: { children: ReactNode }) {
  const [crumb, setCrumb] = useState<string | null>(null);
  // 用计数：换页时新页面先进、旧页面后出，不会中间闪一下
  const [count, setCount] = useState(0);
  const enter = useCallback(() => {
    setCount((n) => n + 1);
    return () => setCount((n) => n - 1);
  }, []);
  return (
    <CrumbContext.Provider value={{ crumb, setCrumb }}>
      <ImmersiveContext.Provider value={{ immersive: count > 0, enter }}>{children}</ImmersiveContext.Provider>
    </CrumbContext.Provider>
  );
}

/** 外壳是不是收起来了。 */
export function useImmersiveState() {
  return useContext(ImmersiveContext).immersive;
}

/** 这个页面在的时候收起侧栏和状态栏。 */
export function useImmersive(on = true) {
  const { enter } = useContext(ImmersiveContext);
  useEffect(() => (on ? enter() : undefined), [enter, on]);
}

export function useCrumbText() {
  return useContext(CrumbContext).crumb;
}

export function useCrumb(text: string | null | undefined) {
  const { setCrumb } = useContext(CrumbContext);
  useEffect(() => {
    setCrumb(text ?? null);
  }, [setCrumb, text]);
  useEffect(() => () => setCrumb(null), [setCrumb]);
}
