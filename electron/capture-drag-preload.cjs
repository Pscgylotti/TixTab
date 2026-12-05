const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('captureDrag', {
  drop: (token, action) => ipcRenderer.send('capture:drag-drop', token, action),
});
