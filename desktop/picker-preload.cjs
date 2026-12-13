const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('capturePicker', {
  list: () => ipcRenderer.invoke('kadr:capture-list'),
  select: (id, audio) => ipcRenderer.send('kadr:capture-select', id, audio),
});
