const { ipcRenderer } = require('electron');

ipcRenderer.on('program-frame', (_event, jpeg) => {
  const view = document.getElementById('program');
  if (!view) return;
  const next = URL.createObjectURL(new Blob([jpeg], { type: 'image/jpeg' }));
  if (view.src.startsWith('blob:')) URL.revokeObjectURL(view.src);
  view.src = next;
});
