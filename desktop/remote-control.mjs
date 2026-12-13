import { ipcMain } from 'electron';
import { createServer } from 'node:http';
import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';

const host = '127.0.0.1';
const commands = new Set(['scene', 'transition', 'record-start', 'record-stop', 'record-pause',
  'stream-start', 'stream-stop', 'replay-save']);

export function installRemoteControl(allowed, window) {
  let remote;
  const pending = new Map();

  function close() {
    const current = remote;
    remote = undefined;
    current?.server.close();
    current?.server.closeAllConnections();
    for (const { finish } of pending.values()) finish({ ok: false, error: 'Управление отключено.' });
  }

  ipcMain.on('kadr:remote-result', (event, id, data) => {
    if (allowed(event) && pending.has(id)) pending.get(id).finish(data);
  });

  function sendCommand(command, value) {
    return new Promise(resolve => {
      const id = randomUUID();
      const deadline = setTimeout(() => finish({ ok: false, error: 'Приложение не ответило.' }), 15000);
      function finish(data) { clearTimeout(deadline); pending.delete(id); resolve(data); }
      pending.set(id, { finish });
      if (!window() || window().isDestroyed()) finish({ ok: false, error: 'Откройте окно «Кадра».' });
      else window().webContents.send('kadr:remote-command', id, { command, value });
    });
  }

  ipcMain.handle('kadr:remote', async (event, toggle) => {
    if (!allowed(event)) return null;
    if (!toggle) return remote?.config ?? null;
    if (remote) { close(); return null; }
    const token = randomBytes(24).toString('hex');
    const config = { token, url: '' };
    const server = createServer(async (request, response) => {
      function json(code, data) {
        response.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
        response.end(JSON.stringify(data));
      }
      if (request.headers.host !== `${host}:${server.address()?.port}`) return json(404, { ok: false });
      const provided = Buffer.from(request.headers.authorization ?? '');
      const expected = Buffer.from(`Bearer ${token}`);
      if (provided.length !== expected.length || !timingSafeEqual(provided, expected)) return json(401, { ok: false });
      if (request.method === 'GET' && request.url === '/status') return json(200, await sendCommand('status'));
      if (request.method !== 'POST' || request.url !== '/command') return json(404, { ok: false });
      if (!request.headers['content-type']?.startsWith('application/json')) return json(415, { ok: false });
      try {
        const chunks = [];
        let bytes = 0;
        for await (const chunk of request) {
          bytes += chunk.length;
          if (bytes > 4096) return json(413, { ok: false });
          chunks.push(chunk);
        }
        const { command, value } = JSON.parse(Buffer.concat(chunks));
        if (!commands.has(command) || (command === 'scene' && (typeof value !== 'string' || value.length > 100))) {
          return json(400, { ok: false, error: 'Неизвестная команда или сцена.' });
        }
        const result = await sendCommand(command, value);
        return json(result.ok ? 200 : 409, result);
      } catch { return json(400, { ok: false }); }
    });
    server.requestTimeout = 5000;
    await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, host, resolve); });
    config.url = `http://${host}:${server.address().port}`;
    remote = { config, server };
    return config;
  });
  return close;
}
