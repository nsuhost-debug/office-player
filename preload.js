const { contextBridge, ipcRenderer } = require('electron');
const { pathToFileURL } = require('url');

contextBridge.exposeInMainWorld('api', {
  getState: () => ipcRenderer.invoke('get-state'),
  saveSettings: (s) => ipcRenderer.invoke('save-settings', s),
  pickFolder: () => ipcRenderer.invoke('pick-folder'),
  pickFile: () => ipcRenderer.invoke('pick-file'),
  scan: (dir) => ipcRenderer.invoke('scan', dir),
  toUrl: (p) => pathToFileURL(p).href,
  setNowPlaying: (t) => ipcRenderer.send('now-playing', t),
  onTrigger: (cb) => ipcRenderer.on('trigger', (_e, d) => cb(d)),
  onCommand: (cb) => ipcRenderer.on('command', (_e, c) => cb(c))
});
