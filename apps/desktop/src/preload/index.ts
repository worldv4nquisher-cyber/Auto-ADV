import { contextBridge, ipcRenderer, webUtils } from 'electron';

// MessagePort 不能通过 contextBridge 传递，按 Electron 推荐的方式用 window.postMessage 转交给页面
ipcRenderer.on('engine:port', (event) => {
  window.postMessage({ type: 'auto-adv:engine-port' }, '*', event.ports);
});
ipcRenderer.on('engine:restarted', () => {
  window.postMessage({ type: 'auto-adv:engine-restarted' }, '*');
});
ipcRenderer.on('win:maximized', (_event, maximized: boolean) => {
  window.postMessage({ type: 'auto-adv:maximized', maximized }, '*');
});
// 双击了 .advworld：告诉页面去取（文件路径由页面调 takeOpenedFile 取）
ipcRenderer.on('app:open-file', () => {
  window.postMessage({ type: 'auto-adv:open-file' }, '*');
});

const bridge = {
  connectEngine: () => ipcRenderer.send('engine:connect'),
  /** 选一个文件夹；取消时为 null。 */
  pickFolder: (title?: string, purpose?: 'music'): Promise<string | null> => ipcRenderer.invoke('dialog:pickFolder', title, purpose),
  /** 选一张图片（PNG、JPEG、WebP）；取消时为 null。 */
  pickImage: (title?: string): Promise<string | null> => ipcRenderer.invoke('dialog:pickImage', title),
  /** 选一个音频文件（MP3、Ogg、WAV、FLAC、M4A）；取消时为 null。 */
  pickAudio: (title?: string): Promise<string | null> => ipcRenderer.invoke('dialog:pickAudio', title),
  /** 选一个 JSON 文件；取消时为 null。 */
  pickJson: (title?: string): Promise<string | null> => ipcRenderer.invoke('dialog:pickJson', title),
  /** 选一个保存 JSON 的位置；取消时为 null。 */
  saveJson: (title?: string, defaultName?: string): Promise<string | null> => ipcRenderer.invoke('dialog:saveJson', title, defaultName),
  /** 选一个世界包（.advworld 或 .zip）；取消时为 null。 */
  pickWorldPackage: (title?: string): Promise<string | null> => ipcRenderer.invoke('dialog:pickWorldPackage', title),
  /** 选导出世界包保存到哪；取消时为 null。 */
  saveWorldPackage: (title?: string, defaultName?: string): Promise<string | null> => ipcRenderer.invoke('dialog:saveWorldPackage', title, defaultName),
  /** 首页「导入」：世界包、角色卡、世界书，可以多选；取消时为空数组。 */
  pickImport: (title?: string): Promise<string[]> => ipcRenderer.invoke('dialog:pickImport', title),
  /** 选角色卡（可以多选），lorebook 为 true 时选一本世界书；取消时为空数组。 */
  pickCards: (title?: string, lorebook?: boolean): Promise<string[]> => ipcRenderer.invoke('dialog:pickCards', title, lorebook),
  /** 选原作的文件（txt、epub、Markdown、HTML，可以几个）；取消返回空数组。 */
  pickSources: (title?: string): Promise<string[]> => ipcRenderer.invoke('dialog:pickSources', title),
  /** 选导出的文件保存到哪：kind 是 png、json、zip；取消时为 null。 */
  saveFile: (title: string, defaultName: string, kind: 'png' | 'json' | 'zip'): Promise<string | null> => ipcRenderer.invoke('dialog:saveFile', title, defaultName, kind),
  /** 双击打开的 .advworld（启动时或者之后）；没有为 null。取一次就清掉。 */
  takeOpenedFile: (): Promise<string | null> => ipcRenderer.invoke('app:takeOpenedFile'),
  /** 拖进窗口的文件在磁盘上的路径（不是磁盘上的文件为空字符串）。 */
  pathOfFile: (file: File): string => webUtils.getPathForFile(file),
  /** 窗口按钮（22.4）：标题栏是界面自己画的。最大化状态变化会以 auto-adv:maximized 消息发给页面。 */
  win: {
    minimize: (): Promise<void> => ipcRenderer.invoke('win:minimize'),
    toggleMaximize: (): Promise<void> => ipcRenderer.invoke('win:toggleMaximize'),
    close: (): Promise<void> => ipcRenderer.invoke('win:close'),
    isMaximized: (): Promise<boolean> => ipcRenderer.invoke('win:isMaximized'),
  },
  platform: process.platform,
  versions: {
    electron: process.versions.electron,
    chrome: process.versions.chrome,
    node: process.versions.node,
  },
};

export type AutoAdvBridge = typeof bridge;

contextBridge.exposeInMainWorld('autoAdv', bridge);
