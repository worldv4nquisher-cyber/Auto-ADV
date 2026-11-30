import { createContext, type ReactNode, useContext, useEffect, useState } from 'react';

/**
 * 窗口外壳（22.4）里和页面有关的小东西：标题栏上的面包屑。
 * 页面用 useCrumb('世界名') 说"这一页在看哪个世界"，离开时自动去掉。
 */

const CrumbContext = createContext<{ crumb: string | null; setCrumb: (t: string | null) => void }>({
  crumb: null,
  setCrumb: () => {},
});

export function CrumbProvider({ children }: { children: ReactNode }) {
  const [crumb, setCrumb] = useState<string | null>(null);
  return <CrumbContext.Provider value={{ crumb, setCrumb }}>{children}</CrumbContext.Provider>;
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
