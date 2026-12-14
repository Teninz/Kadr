import { kText, kFmt, selectLanguage } from '../ui/i18n.js';
import { app, BrowserWindow, dialog, globalShortcut, ipcMain, Menu, nativeTheme, session, shell } from 'electron';
import { randomBytes } from 'node:crypto';
import { stat } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createLocalServer } from '../local-server.mjs';
import { configureCapturePicker } from './capture-picker.mjs';
import { initializeProfile } from './profile.mjs';
import { createStreamKeyVault } from './stream-keys.mjs';
import { installWidgetBridge } from './browser-widgets.mjs';
import { installProgramOutputs } from './program-outputs.mjs';
import { installRemoteControl } from './remote-control.mjs';
import { installChatDock } from './chat-dock.mjs';
import { installApplicationAudio } from './application-audio.mjs';
import { initializeUpdates } from './updates.mjs';
import { installObsSources } from './obs-sources.mjs';
import { installPluginPanels } from './plugin-panels.mjs';
import { findProfiles, readProfile } from './import-profiles.mjs';

const appId = 'ru.kadr.studio';
const port = Number(process.env.OBS_WORKBENCH_PORT) || 47861;
const origin = `http://127.0.0.1:${port}`;
const root = app.commandLine.getSwitchValue('user-data-dir') || join(process.env.LOCALAPPDATA, 'Kadr');
const profile = join(root, 'Profile');
const legacy = app.commandLine.hasSwitch('user-data-dir')
  ? app.commandLine.getSwitchValue('kadr-legacy-profile')
  : join(process.env.LOCALAPPDATA, 'OBS Workbench', 'Browser', 'Default');
const file = name => fileURLToPath(new URL(name, import.meta.url));
const desktopKey = randomBytes(32).toString('hex');
const resources = app.isPackaged ? process.resourcesPath : file('../build-resources');
let mainWindow;
let service;
let updates;
let quitting = false;
let closeNotice = false;

app.setName('Кадр');
app.setAppUserModelId(appId);
app.setPath('userData', root);
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');

function isMainFrame(contents, frame) {
  if (!mainWindow || mainWindow.isDestroyed()) return false;
  return contents === mainWindow.webContents && frame === contents.mainFrame && frame.url === `${origin}/`;
}

async function openProject() {
  const partition = session.defaultSession;
  const trustedIPC = event => isMainFrame(event.sender, event.senderFrame);
  ipcMain.on('kadr:language',(event,value)=>{if(trustedIPC(event))selectLanguage(value);});
  ipcMain.on('kadr:reload-studio',event=>{
    if(trustedIPC(event)) event.sender.reload();
  });
  ipcMain.on('kadr:video-port', (event, route) => {
    if (!trustedIPC(event) || event.ports.length !== 1) return;
    service.attachVideo(route,event.ports[0]);
  });
  ipcMain.handle('kadr:open-record-folder', async (event, path) => {
    if (!trustedIPC(event) || typeof path !== 'string' || !/^[A-Z]:[\\/]/i.test(path) ||
        !(await stat(path).catch(() => null))?.isDirectory()) throw Error(kText('Папка недоступна.'));
    const error = await shell.openPath(path);
    if (error) throw Error(error);
  });
  const closeWidgets = installWidgetBridge(trustedIPC, origin);
  const closeObsSources = installObsSources(trustedIPC, () => mainWindow, resources, root);
  ipcMain.handle('kadr:import-profiles',async (event,manual)=>{
    if (!trustedIPC(event)) return [];
    if (!manual) return findProfiles(app.getPath('appData'));
    const choice=await dialog.showOpenDialog(mainWindow,{
      title:kText('Настройки OBS или Streamlabs · basic.ini'),
      properties:['openFile','dontAddToRecent'],filters:[{name:kText('Профиль INI'),extensions:['ini']}],
    });
    if (choice.canceled) return [];
    if (!/\.ini$/i.test(choice.filePaths[0])) throw Error(kText('Выберите профиль INI.'));
    return [await readProfile(choice.filePaths[0])];
  });
  const closeOutputs = installProgramOutputs(trustedIPC, resources);
  const closeRemote = installRemoteControl(trustedIPC, () => mainWindow);
  const closeChat = installChatDock(trustedIPC, () => mainWindow, origin);
  const closeAppAudio = installApplicationAudio(trustedIPC, join(resources, 'WindowsAudio.exe'));
  const replayKey = 'CommandOrControl+Shift+F10';
  const shortcuts = new Map();
  function releaseKeys() {
    for (const key of shortcuts.keys()) globalShortcut.unregister(key);
    shortcuts.clear();
  }
  ipcMain.handle('kadr:hotkeys', (event, entries) => {
    if (!trustedIPC(event) || !Array.isArray(entries)) return [];
    releaseKeys();
    const conflicts = [];
    for (const { id, key } of entries) {
      if (typeof id !== 'string' || typeof key !== 'string' || key === 'Ctrl+Shift+F10' ||
          !/^(?:Ctrl\+)?(?:Alt\+)?(?:Shift\+)?(?:Key[A-Z]|Digit\d|F[1-9]|F1[0-2]|Space|Arrow(?:Up|Down|Left|Right))$/.test(key) ||
          (!key.includes('+') && !key.startsWith('F'))) {
        conflicts.push(id);
        continue;
      }
      const accelerator = key.replace(/Key|Digit|Arrow/, '');
      let last = -Infinity;
      try {
        if (!shortcuts.has(accelerator) && globalShortcut.register(accelerator, () => {
          if (!mainWindow || Date.now() - last < 350) return;
          last = Date.now();
          if (['stream:start', 'record:start'].includes(id)) {
            if (mainWindow.isMinimized()) mainWindow.restore();
            mainWindow.show();
            mainWindow.focus();
          }
          mainWindow.webContents.send('kadr:shortcut', id, key);
        })) {
          shortcuts.set(accelerator, id);
          continue;
        }
      } catch { /* The platform may reject a reserved accelerator. */ }
      conflicts.push(id);
    }
    return conflicts;
  });
  ipcMain.handle('kadr:replay-key', (event, enabled) => {
    if (!trustedIPC(event)) return false;
    globalShortcut.unregister(replayKey);
    return enabled === true && globalShortcut.register(replayKey, () => mainWindow?.webContents.send('kadr:replay-save'));
  });
  partition.webRequest.onBeforeSendHeaders({ urls: [`${origin}/*`] }, (details, reply) => {
    reply({ requestHeaders: { ...details.requestHeaders, 'X-Kadr-Desktop': desktopKey } });
  });
  const visibleOrigin = url => url === origin || url === `${origin}/`;
  const permitted = (contents, permission, url, details) => {
    return mainWindow && !mainWindow.isDestroyed() && contents === mainWindow.webContents &&
      details.isMainFrame && visibleOrigin(url) && ['media', 'display-capture'].includes(permission);
  };
  partition.setPermissionCheckHandler((contents, permission, url, details) => permitted(contents, permission, url, details));
  partition.setPermissionRequestHandler((contents, permission, reply, details) => {
    reply(Boolean(permitted(contents, permission, details.requestingUrl, details)));
  });
  configureCapturePicker(partition, origin, request => Boolean(
    mainWindow && !mainWindow.isDestroyed() && isMainFrame(mainWindow.webContents, request.frame) && request.userGesture
  ), () => mainWindow);
  ipcMain.on('kadr:theme', (event, theme) => {
    if (isMainFrame(event.sender, event.senderFrame) && ['dark', 'light'].includes(theme)) nativeTheme.themeSource = theme;
  });
  ipcMain.handle('kadr:twitch-page', (event, page, code) => {
    const links = { activate: 'https://www.twitch.tv/activate', console: 'https://dev.twitch.tv/console/apps',
      inspector: 'https://inspector.twitch.tv/' };
    if (!isMainFrame(event.sender, event.senderFrame) || !Object.hasOwn(links, page)) return;
    if (page === 'activate' && typeof code === 'string' && /^[a-z0-9-]{4,24}$/i.test(code)) {
      return shell.openExternal(links.activate + '?public=true&device-code=' + encodeURIComponent(code));
    }
    return shell.openExternal(links[page]);
  });
  ipcMain.handle('kadr:directory', async (event, initial) => {
    if (!isMainFrame(event.sender, event.senderFrame)) return null;
    const existing = typeof initial === 'string' && initial.length <= 1000 && isAbsolute(initial) &&
      (await stat(initial).catch(() => null))?.isDirectory();
    const selection = await dialog.showOpenDialog(mainWindow, {
      title: kText('Папка сохранения'),
      buttonLabel: kText('Выбрать папку'),
      defaultPath: existing ? initial : app.getPath('videos'),
      properties: ['openDirectory', 'createDirectory', 'dontAddToRecent'],
    });
    return selection.canceled ? null : selection.filePaths[0];
  });
  mainWindow = new BrowserWindow({
    title: kFmt`Кадр ${updates.version}`,
    width: 1280, height: 900, minWidth: 620, minHeight: 640,
    icon: file('../Kadr.ico'),
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#17181e' : '#edecf1',
    show: false,
    webPreferences: {
      preload: file('./main-preload.cjs'),
      contextIsolation: true, sandbox: true, nodeIntegration: false, backgroundThrottling: false,
    },
  });
  const contents = mainWindow.webContents;
  installPluginPanels(mainWindow,trustedIPC);
  // Keep Chromium timers alive for recording, but explicitly suspend editor
  // work. With backgroundThrottling off, document.hidden can stay false.
  const reportVisibility = () => {
    if (!contents.isDestroyed() && mainWindow)
      contents.send('kadr:visible',mainWindow.isVisible() && !mainWindow.isMinimized());
  };
  for (const event of ['minimize','restore','hide','show']) mainWindow.on(event,reportVisibility);
  contents.on('did-finish-load',reportVisibility);
  ipcMain.on('kadr:visibility',event=>{ if(trustedIPC(event)) reportVisibility(); });
  contents.on('render-process-gone', releaseKeys);
  contents.setWindowOpenHandler(() => ({ action: 'deny' }));
  contents.on('will-navigate', event => event.preventDefault());
  contents.on('will-attach-webview', event => event.preventDefault());
  contents.on('will-prevent-unload', async () => {
    updates.blocked();
    if (closeNotice) return;
    closeNotice = true;
    try {
      await dialog.showMessageBox(mainWindow, {
        type: 'info', title: kText('Захват ещё открыт'),
        message: kText('Завершите трансляцию и запись, затем дождитесь сохранения файлов.'),
        buttons: [kText('Понятно')],
      });
    } finally { closeNotice = false; }
  });
  mainWindow.once('ready-to-show', () => mainWindow?.show());
  mainWindow.once('closed', () => {
    releaseKeys();
    closeChat();
    closeAppAudio();
    mainWindow = null;
    closeWidgets(); closeObsSources(); closeOutputs(); closeRemote();
    globalShortcut.unregister(replayKey);
  });
  await mainWindow.loadURL(`${origin}/`);
}

async function startService() {
  updates = await initializeUpdates(root, resources, event => isMainFrame(event.sender, event.senderFrame), () => mainWindow);
  service = await createLocalServer(origin, updates.version, {
    uiFiles: updates.files,
    desktopKey, ffmpegPath: join(resources, 'ffmpeg', 'ffmpeg.exe'), audioBinary: join(resources, 'WindowsAudio.exe'),
    streamVault: createStreamKeyVault(root), recoveryRoot: join(root, 'Unfinished'), historyPath: join(root, 'recordings.json'),
  });
  await new Promise((resolve, reject) => {
    service.server.once('error', reject);
    service.server.listen(port, '127.0.0.1', () => {
      service.server.off('error', reject);
      resolve();
    });
  });
  await initializeProfile(profile, legacy, port);
  app.setPath('sessionData', profile);
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow?.isMinimized()) mainWindow.restore();
    mainWindow?.focus();
  });
  app.on('window-all-closed', () => app.quit());
  app.on('will-quit', event => {
    if (quitting || !service) return;
    event.preventDefault();
    quitting = true;
    service.server.close();
    service.server.closeAllConnections();
    const deadline = setTimeout(() => app.exit(0), 15000);
    service.closeAudio().catch(console.error).then(() => updates?.finish()).finally(() => {
      clearTimeout(deadline);
      app.exit(0);
    });
  });
  function report(error) {
    const reason = error.code === 'EADDRINUSE'
      ? kText('Завершите запись и закройте предыдущую версию «Кадра», включая окно консоли, затем запустите приложение снова.')
      : error.message;
    dialog.showErrorBox(kText('Не удалось открыть «Кадр»'), reason);
    app.quit();
  }
  try {
    // Electron waits for the entry module before ready. Set the session path before Chromium opens any stores.
    await startService();
    app.whenReady().then(() => {
      Menu.setApplicationMenu(null);
      return openProject();
    }).catch(report);
  } catch (error) {
    app.whenReady().then(() => report(error));
  }
}
