import { ipcMain, session, shell, WebContentsView } from 'electron';
import { chatTarget, youtubeLiveVideo } from '../ui/chat-routing.js';

const known = new Set(['twitch', 'kick', 'youtube', 'custom', 'rutube']);

export function installChatDock(allowed, getWindow, projectOrigin) {
  let active;
  let sequence = 0;
  let bounds;
  let zoom = 1;
  let openUrl = '';
  const owner = () => getWindow()?.contentView;

  function drop() {
    const current = active;
    active = undefined;
    if (!current) return;
    try { owner()?.removeChildView(current); } catch {}
    if (!current.webContents.isDestroyed()) current.webContents.close({ waitForBeforeUnload: false });
  }

  function layout() {
    if (!active) return;
    if (bounds) active.setBounds(bounds);
    active.setVisible(Boolean(bounds));
  }

  async function discover(target) {
    if (target.type !== 'youtube-channel') return target;
    const discovery = session.fromPartition('kadr-chat-discovery');
    const signal = AbortSignal.timeout(6500);
    let address = target.url;
    let response;
    for (let step = 0; step < 5; step++) {
      response = await discovery.fetch(address, { signal, credentials: 'omit', redirect: 'manual' });
      if (response.status < 300 || response.status >= 400) break;
      await response.body?.cancel().catch(() => {});
      const location = response.headers.get('location');
      if (!location) return null;
      const next = new URL(location, address);
      if (!['www.youtube.com', 'youtube.com', 'm.youtube.com'].includes(next.hostname) || next.protocol !== 'https:' ||
          next.username || next.password || next.port) return null;
      address = next.href;
    }
    if (!response.ok) return null;
    const byUrl = youtubeLiveVideo(response.url || address, '');
    if (byUrl) { await response.body?.cancel(); return byUrl; }
    const reader = response.body?.getReader();
    if (!reader) return null;
    const utf8 = new TextDecoder();
    let html = '';
    try {
      while (html.length < 1024 * 1024) {
        const { value, done } = await reader.read();
        if (done) break;
        html += utf8.decode(value, { stream: true });
        if (html.includes('</head>')) break;
      }
    } finally { await reader.cancel().catch(() => {}); }
    return youtubeLiveVideo(response.url || address, html);
  }

  ipcMain.handle('kadr:chat-dock', async (event, request) => {
    if (!allowed(event)) return null;
    const revision = ++sequence;
    drop();
    openUrl = '';
    if (!request) return null;
    const input = known.has(request.provider) && chatTarget(request.provider, request.target);
    if (!input || new URL(input.url).origin === projectOrigin) throw Error('Укажите адрес чата площадки.');
    let target;
    try { target = await discover(input); }
    catch { if (revision === sequence) openUrl = input.url; throw Error('Не удалось получить активный эфир YouTube. Можно указать ссылку на конкретную трансляцию.'); }
    if (revision !== sequence) return null;
    openUrl = target?.url ?? input.url;
    if (!target) return { waiting: true, url: openUrl };
    const parent = owner();
    if (!parent) return null;
    const origin = new URL(target.url).origin;
    const permits = to => {
      try {
        const dest = new URL(to);
        if (dest.origin === projectOrigin) return false;
        if (dest.origin === origin) return true;
        const roots = { twitch: ['twitch.tv'], kick: ['kick.com'], youtube: ['youtube.com', 'accounts.google.com'] }[request.provider] ?? [];
        return dest.protocol === 'https:' && roots.some(root => dest.hostname === root || dest.hostname.endsWith(`.${root}`));
      } catch { return false; }
    };
    const partition = session.fromPartition(`persist:kadr-chat-${request.provider}`);
    partition.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
    partition.setPermissionCheckHandler(() => false);
    partition.removeAllListeners('will-download');
    partition.on('will-download', event => event.preventDefault());
    const view = active = new WebContentsView({ webPreferences: {
      session: partition, contextIsolation: true, nodeIntegration: false, sandbox: true,
    } });
    view.setVisible(false);
    parent.addChildView(view);
    const page = view.webContents;
    page.setAudioMuted(true);
    page.setWindowOpenHandler(() => ({ action: 'deny' }));
    page.on('will-navigate', (event, url) => { if (!permits(url)) event.preventDefault(); });
    page.on('will-redirect', (event, url) => { if (!permits(url)) event.preventDefault(); });
    page.on('will-attach-webview', event => event.preventDefault());
    page.on('did-finish-load', () => { if (active === view) { page.setZoomFactor(zoom); layout(); } });
    try {
      const address = new URL(target.url);
      if (request.provider === 'twitch' && request.dark) address.searchParams.set('darkpopout', '');
      if (request.provider === 'youtube' && request.dark) address.searchParams.set('dark_theme', '1');
      await page.loadURL(address.href);
    } catch {
      if (active === view) { drop(); throw Error('Площадка не открыла чат внутри приложения. Можно открыть его в браузере.'); }
      return null;
    }
    return active === view ? { url: openUrl, channel: target.id } : null;
  });

  ipcMain.on('kadr:chat-position', (event, rect, scale) => {
    if (!allowed(event)) return;
    const viewport = getWindow()?.getContentBounds();
    if (viewport && rect && ['x', 'y', 'width', 'height'].every(key => Number.isFinite(rect[key]))) {
      const x = Math.max(0, Math.floor(rect.x));
      const y = Math.max(0, Math.floor(rect.y));
      const width = Math.min(Math.floor(rect.x + rect.width) - x, viewport.width - x);
      const height = Math.min(Math.floor(rect.y + rect.height) - y, viewport.height - y);
      bounds = width >= 20 && height >= 20 ? { x, y, width, height } : undefined;
    } else bounds = undefined;
    if (Number.isFinite(scale)) zoom = Math.min(1.5, Math.max(.65, scale));
    if (active && active.webContents.getZoomFactor() !== zoom) active.webContents.setZoomFactor(zoom);
    layout();
  });

  ipcMain.handle('kadr:chat-external', event => allowed(event) && openUrl ? shell.openExternal(openUrl) : null);
  return () => { sequence++; drop(); };
}
