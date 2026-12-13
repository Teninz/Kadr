import { kText, language } from '../ui/i18n.js';
import { BrowserWindow, desktopCapturer, ipcMain, nativeTheme } from 'electron';
import { fileURLToPath } from 'node:url';

const file = name => fileURLToPath(new URL(name, import.meta.url));

export function configureCapturePicker(session, origin, allowed, parent) {
  let active;
  let nextGame;
  let nextCatalog;
  const catalog = new Map();
  let gameTitle = '';
  const fromPicker = event => active && event.sender === active.window?.webContents &&
    event.senderFrame === event.sender.mainFrame;
  const fromMain = event => event.sender === parent()?.webContents && event.senderFrame === event.sender.mainFrame &&
    event.senderFrame.url === `${origin}/`;

  ipcMain.handle('kadr:prepare-game', (event, title, mode) => {
    if (!fromMain(event)) return;
    nextGame = { title: typeof title === 'string' ? title.slice(0, 200) : '', fullscreen: mode === 'fullscreen', until: Date.now() + 5000 };
    gameTitle = '';
  });
  ipcMain.handle('kadr:game-window', event => {
    if (fromMain(event)) return gameTitle;
  });
  ipcMain.handle('kadr:catalog-capture-sources', async (event, kind) => {
    if (!fromMain(event) || !['screen', 'window'].includes(kind)) return [];
    const sources = (await desktopCapturer.getSources({ types: [kind], thumbnailSize: { width: 320, height: 180 } }))
      .filter(source => kind !== 'window' || source.name !== parent()?.getTitle());
    catalog.set(kind, new Map(sources.map(source => [source.id, source])));
    return sources.map(source => ({
      id: source.id, kind, name: source.name, thumbnail: source.thumbnail.isEmpty() ? '' : source.thumbnail.toDataURL(),
    }));
  });
  ipcMain.handle('kadr:catalog-capture-prepare', (event, kind, id) => {
    if (!fromMain(event)) return false;
    const source = catalog.get(kind)?.get(id);
    nextCatalog = source && { source, until: Date.now() + 5000 };
    return Boolean(nextCatalog);
  });

  ipcMain.handle('kadr:capture-list', event => {
    if (!fromPicker(event)) return null;
    return {
      audio: active.audio,
      game: active.game,
      fullscreen: active.fullscreen,
      preferred: active.preferred,
      dark: nativeTheme.shouldUseDarkColors,
      sources: active.sources.map(source => ({
        id: source.id, name: source.name, thumbnail: source.thumbnail.isEmpty() ? '' : source.thumbnail.toDataURL(),
      })),
    };
  });
  ipcMain.on('kadr:capture-select', (event, id, withAudio) => {
    if (!fromPicker(event)) return;
    const source = active.sources.find(item => item.id === id);
    if (source) {
      active.selection = { video: source };
      if (active.game) gameTitle = source.name;
      if (active.audio && withAudio === true) active.selection.audio = 'loopback';
    }
    active.window.close();
  });

  session.setDisplayMediaRequestHandler((request, reply) => {
    const trusted = request.securityOrigin === origin || request.securityOrigin === `${origin}/`;
    if (active || !request.videoRequested || !trusted || !allowed(request)) return reply(null);
    const prepared = nextCatalog;
    nextCatalog = undefined;
    if (prepared && Date.now() <= prepared.until) {
      nextGame = undefined;
      return reply(request.audioRequested ? { video: prepared.source, audio: 'loopback' } : { video: prepared.source });
    }
    const game = Date.now() < nextGame?.until ? nextGame : null;
    nextGame = undefined;
    const selection = { audio: request.audioRequested, game: Boolean(game), fullscreen: game?.fullscreen, sources: [], window: null };
    active = selection;
    function finish() {
      if (active !== selection) return;
      active = null;
      reply(selection.selection ?? null);
    }
    void (async () => {
      selection.sources = await desktopCapturer.getSources({
        types: game ? [game.fullscreen ? 'screen' : 'window'] : ['screen', 'window'], thumbnailSize: { width: 256, height: 144 },
      });
      if (selection.game) {
        selection.preferred = selection.sources.find(source => source.name === game.title)?.id;
        selection.sources = selection.sources.filter(source => !/^Кадр [\d.]+$/.test(source.name));
      }
      const owner = parent();
      if (!owner || owner.isDestroyed() || !allowed(request)) return finish();
      const picker = selection.window = new BrowserWindow({
        parent: owner, modal: true, show: false,
        title: selection.game ? kText('Выбор окна игры') : kText('Выбор источника захвата'), width: 720, height: 530, minWidth: 560, minHeight: 390,
        backgroundColor: nativeTheme.shouldUseDarkColors ? '#202129' : '#fbfafd',
        autoHideMenuBar: true,
        webPreferences: {
          preload: file('./picker-preload.cjs'), contextIsolation: true, sandbox: true, nodeIntegration: false,
        },
      });
      picker.webContents.on('will-navigate', event => event.preventDefault());
      picker.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
      picker.once('closed', finish);
      picker.once('ready-to-show', () => picker.show());
      await picker.loadFile(file('./picker.html'),{query:{lang:language()}});
    })().catch(() => {
      if (selection.window && !selection.window.isDestroyed()) selection.window.destroy();
      finish();
    });
  });
}
