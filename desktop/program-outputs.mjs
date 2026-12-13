import { BrowserWindow, ipcMain, screen } from 'electron';
import { execFile, spawn } from 'node:child_process';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';

const run = promisify(execFile);
const file = name => fileURLToPath(new URL(name, import.meta.url));
const cameraClsid = '{A3FCE0F5-3493-419F-958A-ABA1250EC20B}';

export function installProgramOutputs(allowed, resources) {
  let projector;
  let camera;
  let starting = false;

  function closeCamera() {
    const active = camera;
    camera = undefined;
    if (!active) return;
    active.encoder?.kill();
    active.consumer.stdin.end();
    const deadline = setTimeout(() => active.consumer.kill(), 1000);
    deadline.unref();
    active.consumer.once('close', () => clearTimeout(deadline));
  }

  ipcMain.handle('kadr:outputs-info', event => allowed(event) ? {
    camera: Boolean(camera), projector: Boolean(projector),
    displays: screen.getAllDisplays().map(display => ({ id: display.id, label: display.label,
      width: display.size.width, height: display.size.height })),
  } : null);

  ipcMain.handle('kadr:projector', async (event, id) => {
    if (!allowed(event)) return;
    if (projector) { projector.close(); return; }
    const display = screen.getAllDisplays().find(display => display.id === id);
    if (!display) throw Error('Монитор недоступен.');
    const window = projector = new BrowserWindow({ ...display.bounds, fullscreen: true, frame: false, show: false,
      backgroundColor: '#000000', autoHideMenuBar: true,
      webPreferences: { preload: file('./projector-preload.cjs'), sandbox: true, contextIsolation: true, nodeIntegration: false } });
    window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    window.webContents.on('will-navigate', event => event.preventDefault());
    window.webContents.on('before-input-event', (_event, input) => { if (input.key === 'Escape') window.close(); });
    window.once('closed', () => { if (projector === window) projector = undefined; });
    await window.loadFile(file('./projector.html'));
    window.show();
  });

  ipcMain.handle('kadr:camera', async event => {
    if (!allowed(event)) return;
    if (camera) { closeCamera(); return; }
    if (starting) return;
    starting = true;
    try {
      try {
        await run('reg.exe', ['query', `HKCR\\CLSID\\${cameraClsid}\\InprocServer32`, '/ve', '/reg:64'],
          { windowsHide: true, timeout: 2500 });
      } catch { throw Error('В Windows не зарегистрирована OBS Virtual Camera. Установите компонент виртуальной камеры OBS.'); }
      const consumer = spawn(join(resources, 'WindowsCamera.exe'), [], { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
      consumer.stdin.on('error', () => {});
      try {
        await new Promise((resolve, reject) => {
          const deadline = setTimeout(() => reject(Error('Виртуальная камера не запустилась.')), 3000);
          const fail = () => { clearTimeout(deadline); reject(Error('Не удалось открыть виртуальную камеру. Проверьте, что она выключена в OBS.')); };
          consumer.once('error', fail);
          consumer.once('exit', fail);
          consumer.stdout.once('data', () => { clearTimeout(deadline); resolve(); });
        });
      } catch (error) { consumer.kill(); throw error; }
      const encoder = spawn(join(resources, 'ffmpeg', 'ffmpeg.exe'), ['-hide_banner', '-loglevel', 'error', '-nostdin',
        '-f', 'image2pipe', '-probesize', '65536', '-analyzeduration', '0', '-framerate', '30', '-c:v', 'mjpeg', '-i', 'pipe:0',
        '-vf', 'scale=854:480,format=nv12',
        '-an', '-c:v', 'rawvideo', '-threads:v', '1', '-f', 'rawvideo', 'pipe:1'],
      { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
      const active = camera = { consumer, encoder };
      encoder.stdin.on('error', () => {});
      encoder.stdout.pipe(consumer.stdin);
      for (const process of [encoder, consumer]) {
        process.once('close', () => { if (camera === active) closeCamera(); });
        process.once('error', () => { if (camera === active) closeCamera(); });
      }
    } finally { starting = false; }
  });

  ipcMain.on('kadr:program-frame', (event, jpeg) => {
    if ((!projector && !camera) || !allowed(event) || !(jpeg instanceof Uint8Array) || jpeg.byteLength > 500_000) return;
    if (projector && !projector.isDestroyed()) projector.webContents.send('program-frame', jpeg);
    if (camera?.encoder.stdin.writable && !camera.encoder.stdin.writableNeedDrain) camera.encoder.stdin.write(jpeg);
  });

  return () => { if (projector) projector.close(); closeCamera(); };
}
