import { contextBridge, ipcRenderer } from 'electron';

// MessagePort 不能通过 contextBridge 传递，按 Electron 推荐的方式用 window.postMessage 转交给页面
ipcRenderer.on('engine:port', (event) => {
  window.postMessage({ type: 'auto-adv:engine-port' }, '*', event.ports);
});
ipcRenderer.on('engine:restarted', () => {
  window.postMessage({ type: 'auto-adv:engine-restarted' }, '*');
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
  platform: process.platform,
  versions: {
    electron: process.versions.electron,
    chrome: process.versions.chrome,
    node: process.versions.node,
  },
};

export type AutoAdvBridge = typeof bridge;

contextBridge.exposeInMainWorld('autoAdv', bridge);
