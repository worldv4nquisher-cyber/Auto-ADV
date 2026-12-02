import { createContext, type ReactNode, useCallback, useContext, useState } from 'react';

/** 世界页的标签。 */
export type WorldTab = 'overview' | 'worldview' | 'characters' | 'locations' | 'plot' | 'variables' | 'collection' | 'assets' | 'lore' | 'opening';
/** 设置页的标签。 */
export type SettingsTab = 'endpoints' | 'roles' | 'assets' | 'genesis' | 'presets' | 'editor' | 'story' | 'cards' | 'sources' | 'appearance' | 'share' | 'about';

/** 界面里的"页面地址"。没有用 URL 路由：桌面应用不需要，状态放内存里更简单。 */
export type Route =
  | { page: 'home' }
  /** seed / genre：主页一句话创世栏带过来的灵感和题材预设（22.5）。source：从原作页过来，建这部原作的同人（23.5）。 */
  | { page: 'create'; seed?: string; genre?: string; source?: string }
  /**
   * reload：换一个值就重新打开（比如覆盖导入了正开着的世界）。
   * focus：打开后滚到这一块并闪一下（命令面板里选了一个角色、地点），比如 character:c_01。
   */
  | { page: 'world'; worldId: string; tab?: WorldTab; scene?: string; focus?: string; reload?: number }
  | { page: 'play'; worldId: string; playthroughId: string }
  /** 原作库（23.2）。 */
  | { page: 'sources' }
  /** chapter：打开时选中这一章（世界编辑器里点原作的出处）。 */
  | { page: 'source'; sourceId: string; chapter?: string }
  | { page: 'playground' }
  | { page: 'logs' }
  | { page: 'settings'; tab?: SettingsTab };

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
