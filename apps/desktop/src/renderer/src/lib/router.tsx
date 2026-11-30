import { createContext, type ReactNode, useCallback, useContext, useState } from 'react';

/** 界面里的"页面地址"。没有用 URL 路由：桌面应用不需要，状态放内存里更简单。 */
export type Route =
  | { page: 'home' }
  /** seed / genre：主页一句话创世栏带过来的灵感和题材预设（22.5）。 */
  | { page: 'create'; seed?: string; genre?: string }
  /** reload：换一个值就重新打开（比如覆盖导入了正开着的世界）。 */
  | { page: 'world'; worldId: string; tab?: 'collection' | 'assets' | 'plot'; scene?: string; reload?: number }
  | { page: 'play'; worldId: string; playthroughId: string }
  | { page: 'playground' }
  | { page: 'logs' }
  | { page: 'settings' };

export type PageId = Route['page'];

interface RouterState {
  route: Route;
  navigate: (r: Route) => void;
}

const RouterContext = createContext<RouterState>({ route: { page: 'home' }, navigate: () => {} });

export function RouterProvider({ children }: { children: ReactNode }) {
  const [route, setRoute] = useState<Route>({ page: 'home' });
  const navigate = useCallback((r: Route) => setRoute(r), []);
  return <RouterContext.Provider value={{ route, navigate }}>{children}</RouterContext.Provider>;
}

export function useRouter() {
  return useContext(RouterContext);
}
