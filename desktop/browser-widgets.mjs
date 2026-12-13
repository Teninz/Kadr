import { BrowserWindow, ipcMain, session } from 'electron';
import { randomUUID } from 'node:crypto';

export function installWidgetBridge(allowed, privateOrigin) {
  const widgets = new Map();
  function close(id) {
    const widget = widgets.get(id);
    if (!widget) return;
    widgets.delete(id);
    widget.window.destroy();
    void widget.partition.clearStorageData().catch(() => {});
  }

  function target(input) {
    try {
      const url = new URL(input);
      if (['http:', 'https:'].includes(url.protocol) && !url.username && !url.password && url.origin !== privateOrigin) return url;
    } catch {}
    return null;
  }

  ipcMain.handle('kadr:widget-open', async (event, id, options) => {
    if (!allowed(event) || typeof id !== 'string' || !/^[\w-]{1,80}$/.test(id)) throw Error('Недоступный источник.');
    const url = target(options?.url);
    if (!url || options.url.length > 3000) throw Error('Введите HTTP(S)-адрес страницы или виджета.');
    if (!widgets.has(id) && widgets.size >= 8) throw Error('Одновременно доступно до восьми браузерных источников.');
    close(id);
    const dim = (value, fallback) => Number.isFinite(value) ? Math.min(1920, Math.max(160, Math.round(value))) : fallback;
    const partition = session.fromPartition(`kadr-widget-${randomUUID()}`);
    partition.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
    partition.setPermissionCheckHandler(() => false);
    partition.on('will-download', event => event.preventDefault());
    const window = new BrowserWindow({
      width: dim(options.width, 800), height: dim(options.height, 600), show: false, transparent: options.transparent !== false,
      frame: false, paintWhenInitiallyHidden: true,
      webPreferences: { session: partition, offscreen: true, sandbox: true, nodeIntegration: false, contextIsolation: true,
        backgroundThrottling: false },
    });
    const widget = { window, partition, revision: 0 };
    widgets.set(id, widget);
    const page = window.webContents;
    page.setWindowOpenHandler(() => ({ action: 'deny' }));
    page.on('will-navigate', (event, to) => { if (!target(to)) event.preventDefault(); });
    page.on('will-redirect', (event, to) => { if (!target(to)) event.preventDefault(); });
    page.on('will-attach-webview', event => event.preventDefault());
    page.setFrameRate(16);
    page.setAudioMuted(options.audio !== true);
    page.on('paint', (_event, _dirty, image) => { widget.image = image; widget.revision++; });
    try { await window.loadURL(url.href); }
    catch { if (widgets.get(id) === widget) close(id); throw Error('Не удалось открыть страницу виджета. Проверьте адрес.'); }
  });
  ipcMain.handle('kadr:widget-frame', (event, id, previous) => {
    if (!allowed(event)) return null;
    const widget = widgets.get(id);
    if (!widget?.image || widget.revision === previous) return null;
    return { revision: widget.revision, png: widget.image.toPNG() };
  });
  ipcMain.on('kadr:widget-close', (event, id) => { if (allowed(event)) close(id); });
  ipcMain.on('kadr:widget-audio', (event, id, enabled) => {
    if (allowed(event)) widgets.get(id)?.window.webContents.setAudioMuted(enabled !== true);
  });
  return () => { for (const id of widgets.keys()) close(id); };
}
