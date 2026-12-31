'use strict';
const { contextBridge, ipcRenderer, webUtils } = require('electron');

contextBridge.exposeInMainWorld('arjoConvert', {
  getState: () => ipcRenderer.invoke('state:get'),
  saveSettings: settings => ipcRenderer.invoke('settings:save', settings),
  savePresets: presets => ipcRenderer.invoke('presets:save', presets),
  clearHistory: () => ipcRenderer.invoke('history:clear'),
  pickFiles: () => ipcRenderer.invoke('files:pick'),
  statFiles: paths => ipcRenderer.invoke('files:stat', paths),
  pickDir: () => ipcRenderer.invoke('dir:pick'),
  run: payload => ipcRenderer.invoke('convert:run', payload),
  zipAll: payload => ipcRenderer.invoke('convert:zipAll', payload),
  cancel: () => ipcRenderer.invoke('convert:cancel'),
  openExternal: url => ipcRenderer.invoke('shell:openExternal', url),
  pathForFile: file => { try { return webUtils.getPathForFile(file); } catch { return ''; } },
  onProgress: callback => {
    const listener = (_e, data) => callback(data);
    ipcRenderer.on('convert:progress', listener);
    return () => ipcRenderer.removeListener('convert:progress', listener);
  },
});
