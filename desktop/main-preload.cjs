const { contextBridge, ipcRenderer, sharedTexture } = require('electron');

if (sharedTexture?.setSharedTextureReceiver) {
  sharedTexture.setSharedTextureReceiver(async ({importedSharedTexture: texture}, handle) => {
    let frame;
    try {
      frame=texture.getVideoFrame();
      window.postMessage({type:'kadr:game-frame',handle,frame},location.origin,[frame]);
    } finally {
      frame?.close();
      texture.release();
    }
  });
}

window.addEventListener('message', event => {
  if (event.source === window && event.origin === location.origin && event.data?.type === 'kadr:video-port' &&
      event.ports.length === 1 && typeof event.data.route === 'string') {
    ipcRenderer.postMessage('kadr:video-port', event.data.route, event.ports);
  }
});

contextBridge.exposeInMainWorld('kadrDesktop', {
  gameTextures: Boolean(sharedTexture?.setSharedTextureReceiver),
  pluginPanel: (id,view,show,bounds) => ipcRenderer.send('kadr:pad',id,view,show,bounds),
  onPluginPanel: callback => { ipcRenderer.on('kadr:pad-event',(_, ...args)=>callback(...args)); },
  onVisibility(callback) {
    ipcRenderer.on('kadr:visible',(_,visible)=>callback(visible));
    ipcRenderer.send('kadr:visibility');
  },
  setLanguage: value => ipcRenderer.send('kadr:language',value),
  reloadStudio: () => ipcRenderer.send('kadr:reload-studio'),
  updates: action => ipcRenderer.invoke('kadr:updates', action),
  onUpdateProgress: callback => ipcRenderer.on('kadr:update-progress', (_, progress) => callback(progress)),
  audioApps: () => ipcRenderer.invoke('kadr:audio-apps'),
  applicationAudio: (key, receive) => {
    const id = crypto.randomUUID();
    const listener = (_, token, packet) => { if (token === id) receive(packet); };
    ipcRenderer.on('kadr:app-data', listener);
    ipcRenderer.invoke('kadr:app-start', id, key).catch(error => receive({ error: error.message }));
    return () => {
      ipcRenderer.off('kadr:app-data', listener);
      ipcRenderer.send('kadr:app-stop', id);
    };
  },
  selectDirectory: initial => ipcRenderer.invoke('kadr:directory', initial),
  openRecordFolder: path => ipcRenderer.invoke('kadr:open-record-folder', path),
  setTheme: theme => ipcRenderer.send('kadr:theme', theme),
  openTwitchPage: (page, code) => ipcRenderer.invoke('kadr:twitch-page', page, code),
  chatDock: request => ipcRenderer.invoke('kadr:chat-dock', request),
  chatPosition: (rect, scale) => ipcRenderer.send('kadr:chat-position', rect, scale),
  chatExternal: () => ipcRenderer.invoke('kadr:chat-external'),
  prepareGameCapture: (title, mode) => ipcRenderer.invoke('kadr:prepare-game', title, mode),
  gameWindow: () => ipcRenderer.invoke('kadr:game-window'),
  directGames: () => ipcRenderer.invoke('kadr:direct-games'),
  catalogCaptureSources: kind => ipcRenderer.invoke('kadr:catalog-capture-sources', kind),
  prepareCatalogCapture: (kind, id) => ipcRenderer.invoke('kadr:catalog-capture-prepare', kind, id),
  openWidget: (id, options) => ipcRenderer.invoke('kadr:widget-open', id, options),
  widgetFrame: (id, revision) => ipcRenderer.invoke('kadr:widget-frame', id, revision),
  closeWidget: id => ipcRenderer.send('kadr:widget-close', id),
  widgetAudio: (id, enabled) => ipcRenderer.send('kadr:widget-audio', id, enabled),
  importProfiles: manual => ipcRenderer.invoke('kadr:import-profiles',manual),
  obsSources: () => ipcRenderer.invoke('kadr:obs-list'),
  obsModules: () => ipcRenderer.invoke('kadr:obs-modules'),
  qtPanel: (id,action,control,language) => ipcRenderer.invoke('kadr:qt-panel',id,action,control,language),
  qtRecordingState: value => ipcRenderer.send('kadr:qt-state',value),
  qtPosition: (id,rect)=>ipcRenderer.send('kadr:qt-position',id,rect),
  onQtPanel: callback => ipcRenderer.on('kadr:qt-event',(_,id,action)=>callback(id,action)),
  enableObsModule: (id,enable) => ipcRenderer.invoke('kadr:obs-enable',id,enable),
  openObsFilters: (id,kind,chain,w,h) => ipcRenderer.invoke('kadr:obs-filter-open',id,kind,chain,w,h),
  processObsFilters: (id,bytes) => ipcRenderer.invoke('kadr:obs-filter-frame',id,bytes),
  importObsSource: update => ipcRenderer.invoke('kadr:obs-import',update),
  maintainPlugin: (action,id)=>ipcRenderer.invoke('kadr:obs-maintain',action,id),
  inspectObsSource: (id, type, settings) => ipcRenderer.invoke('kadr:obs-inspect', id, type,settings),
  obsPath: style => ipcRenderer.invoke('kadr:obs-path',style),
  obsSavedSettings: type => ipcRenderer.invoke('kadr:obs-saved-settings', type),
  openObsSource: (id, options) => ipcRenderer.invoke('kadr:obs-open', id, options),
  obsSourceFrame: (id, revision) => ipcRenderer.invoke('kadr:obs-frame', id, revision),
  closeObsSource: id => ipcRenderer.send('kadr:obs-close', id),
  obsRequest: (id, command) => ipcRenderer.invoke('kadr:obs-request', id, command),
  obsInput: (id, command) => ipcRenderer.send('kadr:obs-input', id, command),
  outputsInfo: () => ipcRenderer.invoke('kadr:outputs-info'),
  projector: id => ipcRenderer.invoke('kadr:projector', id),
  camera: () => ipcRenderer.invoke('kadr:camera'),
  programFrame: jpeg => ipcRenderer.send('kadr:program-frame', jpeg),
  remote: toggle => ipcRenderer.invoke('kadr:remote', toggle),
  onRemote: callback => ipcRenderer.on('kadr:remote-command', async (_event, id, data) => {
    try { ipcRenderer.send('kadr:remote-result', id, await callback(data)); }
    catch (error) { ipcRenderer.send('kadr:remote-result', id, { ok: false, error: error.message }); }
  }),
  replayKey: enabled => ipcRenderer.invoke('kadr:replay-key', enabled),
  hotkeys: entries => ipcRenderer.invoke('kadr:hotkeys', entries),
  onShortcut: callback => ipcRenderer.on('kadr:shortcut', (_event, id, key) => callback(id, key)),
  onReplay: callback => ipcRenderer.on('kadr:replay-save', () => callback()),
});
