import { createHash, verify, randomUUID } from 'node:crypto';
import { gunzipSync } from 'node:zlib';
import { mkdir, open, rename, readFile, stat, unlink } from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import { join } from 'node:path';

export const repo = 'https://github.com/Teninz/Kadr';
const api = 'https://api.github.com/repos/Teninz/Kadr';
const stable = /^(0|[1-9]\d{0,6})\.(0|[1-9]\d{0,6})\.(0|[1-9]\d{0,6})$/;
const digest = /^[a-f0-9]{64}$/;
export const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
export const installerName = version => 'Kadr-Setup-' + version + '-x64.exe';
export const newer = (version, installed) => {
  if (!stable.test(version) || !stable.test(installed)) return false;
  const previous = installed.split('.').map(Number);
  for (const [i, n] of version.split('.').map(Number).entries()) if (n !== previous[i]) return n > previous[i];
  return false;
};
export function validated(envelope, key) {
  const { manifest: m, signature } = envelope ?? {};
  if (!m || m.schema !== 1 || typeof signature !== 'string' ||
      !verify(null, Buffer.from(JSON.stringify(m)), key, Buffer.from(signature, 'base64')) ||
      typeof m.version !== 'string' || !stable.test(m.version) || !digest.test(m.runtime) ||
      ![m.ui, m.setup].every((item,i) => item && digest.test(item.sha256) && Number.isSafeInteger(item.size) &&
        item.size > 0 && item.size <= (i ? 1024 * 1024 * 1024 : 4 * 1024 * 1024))) {
    throw Error('Подпись обновления недействительна. Установка заблокирована.');
  }
  return m;
}

// Never extract publisher files onto disk. Serve a complete, verified UI from memory.
export function unpackUI(buffer, m) {
  if (buffer.length !== m.ui.size || sha256(buffer) !== m.ui.sha256) throw Error('Проверка пакета интерфейса не пройдена.');
  const rows = JSON.parse(gunzipSync(buffer, { maxOutputLength: 16 * 1024 * 1024 }).toString());
  const files = new Map();
  for (const [name, data] of rows) {
    if (!/^(?:index\.html|assets\/kadr\.png|[a-z0-9_-]+\.(?:js|css))$/.test(name) || files.has(name) ||
        typeof data !== 'string') throw Error('Неверный состав обновления.');
    files.set(name, Buffer.from(data, 'base64'));
  }
  if (!files.has('app.js') || !files.get('index.html')?.toString().includes('<title>Кадр ' + m.version + '</title>'))
    throw Error('Версия интерфейса не совпадает с выпуском.');
  return files;
}

async function request(fetcher, url, signal, limit, consume, accept = 'application/vnd.github+json') {
  const response = await fetcher(url, { signal, headers: { Accept: accept, 'User-Agent': 'Kadr-Windows' },
    credentials: 'omit', cache: 'no-store', redirect: 'follow' });
  if (!response.ok) {
    await response.body?.cancel();
    if (response.status === 404) throw Error('В выпуске нет пакета автообновления. Откройте страницу версии на GitHub.');
    if ([403,429].includes(response.status)) throw Error('GitHub ограничил частоту запросов. Повторите проверку позже.');
    throw Error('GitHub временно недоступен (HTTP ' + response.status + ').');
  }
  if (response.url) {
    const target = new URL(response.url);
    if (target.protocol !== 'https:' || !['api.github.com', 'github.com','release-assets.githubusercontent.com',
      'objects.githubusercontent.com'].includes(target.hostname)) {
      await response.body?.cancel();
      throw Error('Неожиданный адрес загрузки.');
    }
  }
  let total = 0;
  for await (const chunk of response.body) {
    total += chunk.byteLength;
    if (total > limit) throw Error('Размер обновления превышает ожидаемый.');
    await consume(chunk, total);
  }
  return total;
}

async function json(fetcher, url, signal) {
  const chunks = [];
  await request(fetcher, url, signal, 512 * 1024, chunk => chunks.push(chunk));
  return JSON.parse(Buffer.concat(chunks).toString());
}

const source = (version, name) => api + '/contents/updates/' + name + '?ref=v' + version;

export async function checkRelease(fetcher, installed, runtime, key, signal) {
  let release;
  try { release = await json(fetcher, api + '/releases/latest', signal); }
  catch (error) {
    // The public API rate limit is shared by all clients on some networks.
    signal.throwIfAborted();
    const response = await fetcher(repo + '/releases/latest', { signal, redirect:'manual', credentials:'omit' });
    const location = response.headers.get('location');
    await response.body?.cancel();
    const prefix = repo + '/releases/tag/v';
    if (response.status !== 302 || !location?.startsWith(prefix) || !stable.test(location.slice(prefix.length))) throw error;
    release = {tag_name:'v' + location.slice(prefix.length)};
  }
  const version = /^v(.+)$/.exec(release.tag_name)?.[1];
  if (release.draft || release.prerelease || !newer(version, installed)) return null;
  const envelope = await json((url, opts) => fetcher(url, { ...opts, headers: { ...opts.headers,
    Accept: 'application/vnd.github.raw+json' } }), source(version,'release.json'), signal);
  const m = validated(envelope, key);
  if (m.version !== version) throw Error('Метка GitHub и версия обновления не совпадают.');
  const asset = release.assets?.find(a => a.name === installerName(version) && a.state === 'uploaded');
  if (release.assets && (!asset || asset.size !== m.setup.size || (asset.digest && asset.digest !== 'sha256:' + m.setup.sha256)))
    throw Error('Установщик на GitHub не совпадает с подписанным выпуском.');
  const mode = m.runtime === runtime ? 'ui' : 'setup';
  return { envelope, version, mode, size: m[mode].size };
}

export async function verifyFile(path, info) {
  if ((await stat(path)).size !== info.size) throw Error('Файл загружен не полностью.');
  const hash = createHash('sha256');
  for await (const bytes of createReadStream(path)) hash.update(bytes);
  if (hash.digest('hex') !== info.sha256) throw Error('Контрольная сумма не совпала. Установка заблокирована.');
}

export async function downloadRelease(fetcher, plan, dir, signal, progress) {
  await mkdir(dir, {recursive:true});
  const { mode, version, size, envelope } = plan;
  const ui = mode === 'ui';
  const name = ui ? 'ui-' + version + '.gz' : installerName(version);
  const path = join(dir, name);
  const temp = join(dir, randomUUID() + '.part');
  const url = ui ? source(version,'interface.gz') : repo + '/releases/download/v' + version + '/' + name;
  let last = -1;
  try {
    const file = await open(temp, 'wx');
    try {
      await request(fetcher, url, signal, size, async (chunk, total) => {
        await file.writeFile(chunk);
        const percent = Math.floor(total * 100 / size);
        if (percent !== last) progress(last = percent);
      }, ui ? 'application/vnd.github.raw+json' : 'application/octet-stream');
      await file.sync();
    } finally { await file.close(); }
    signal.throwIfAborted();
    await verifyFile(temp, envelope.manifest[mode]);
    if (ui) unpackUI(await readFile(temp), envelope.manifest);
    signal.throwIfAborted();
    await rename(temp, path);
    return path;
  } finally { await unlink(temp).catch(() => {}); }
}

export async function loadUI(dir, installed, runtime, key, name = 'active.json') {
  try {
    const envelope = JSON.parse(await readFile(join(dir,name), 'utf8'));
    const m = validated(envelope, key);
    if (m.runtime !== runtime || !newer(m.version, installed)) return null;
    const path = join(dir, 'ui-' + m.version + '.gz');
    await verifyFile(path, m.ui);
    return { version: m.version, files: unpackUI(await readFile(path), m) };
  } catch { return null; }
}
