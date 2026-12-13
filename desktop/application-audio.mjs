import { ipcMain } from 'electron';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { release } from 'node:os';

const run = promisify(execFile);
const application = /^[A-F0-9]{64}\.\d{1,10}\.\d{16,20}$/;
const supported = Number(release().split('.')[2]) >= 20348;
export function installApplicationAudio(trusted, binary) {
  const active = new Map();
  ipcMain.handle('kadr:audio-apps', async event => {
    if (!trusted(event)) return [];
    if (!supported) throw Error('Требуется сборка Windows 20348 или новее.');
    const { stdout } = await run(binary, ['apps'], { windowsHide: true, timeout: 8000 });
    return stdout.trim().split(/\r?\n/).flatMap(line => {
      const [id, label] = line.split('\t');
      if (!application.test(id) || !label) return [];
      return [{ id, name: Buffer.from(label, 'base64').toString('utf8') }];
    }).sort((a, b) => a.name.localeCompare(b.name));
  });

  ipcMain.handle('kadr:app-start', (event, id, key) => {
    if (!trusted(event) || !supported || typeof id !== 'string' || !/^[a-f0-9-]{36}$/.test(id) ||
        typeof key !== 'string' || !application.test(key) || active.has(id)) throw Error('Выберите доступное приложение.');
    if (active.size >= 12) throw Error('Уже открыто 12 приложений.');
    const sender = event.sender;
    const child = spawn(binary, ['application', key], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    let head = Buffer.alloc(0), reason = '';
    function finish(error) {
      if (active.get(id) !== finish) return;
      active.delete(id);
      sender.off('destroyed', cleanup);
      sender.off('did-start-loading', cleanup);
      sender.off('render-process-gone', cleanup);
      if (!child.killed) child.kill();
      if (error && !sender.isDestroyed()) sender.send('kadr:app-data', id, { error });
    }
    const cleanup = () => finish();
    active.set(id, finish);
    sender.once('destroyed', cleanup);
    sender.once('did-start-loading', cleanup);
    sender.once('render-process-gone', cleanup);
    child.once('error', () => finish('Не удалось запустить захват звука.'));
    child.stderr.on('data', data => { reason = (reason + data).slice(-600); });
    child.once('close', () => finish(/APP_UNAVAILABLE/.test(reason) || !reason ? 'Откройте приложение или выберите его заново.' :
      'Не удалось захватить звук приложения ' + (reason.match(/0x[\dA-F]{8}/i)?.[0] ?? '')));
    child.stdout.on('data', bytes => {
      if (!active.has(id) || sender.isDestroyed()) return;
      if (head) {
        head = Buffer.concat([head, bytes]);
        if (head.length < 4) return;
        const length = head.readUInt32LE(0);
        if (!length || length > 4096) return finish('Ошибка заголовка звука.');
        if (head.length < 4 + length) return;
        sender.send('kadr:app-data', id, { name: head.toString('utf8', 4, 4 + length) });
        bytes = head.subarray(4 + length);
        head = null;
      }
      if (bytes.length) sender.send('kadr:app-data', id, { pcm: bytes });
    });
  });
  ipcMain.on('kadr:app-stop', (event, id) => { if (trusted(event)) active.get(id)?.(); });
  return () => { for (const stop of active.values()) stop(); };
}
