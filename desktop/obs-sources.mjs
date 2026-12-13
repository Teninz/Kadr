import { app, dialog, ipcMain } from 'electron';
import { execFile, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, mkdtemp, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import { basename, dirname, extname, join } from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);
const fileExists = async path => (await stat(path).catch(() => null))?.isFile();
const directoryExists = async path => (await stat(path).catch(() => null))?.isDirectory();
const keyPattern = /^[a-f0-9]{64}$/;
const sourcePattern = /^[a-z0-9_.-]{1,128}$/i;
const handlePattern = /^[a-f0-9-]{36}$/i;
const marker = Buffer.from('KADR');

async function obsRuntime(resources) {
  const root = join(resources, 'ObsRuntime');
  const bin = join(root, 'bin', '64bit');
  const data = join(root, 'data', 'libobs');
  if (await fileExists(join(bin, 'obs.dll')) && await fileExists(join(bin, 'libobs-d3d11.dll')) && await directoryExists(data)) return { bin, data };
  throw Error('В папке «Кадра» отсутствуют библиотеки для плагинов. Переустановите «Кадр».');
}

async function pluginFiles(folder) {
  const modules = [];
  const queue = [folder];
  for (const directory of queue) {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) queue.push(path);
      else if (entry.isFile() && extname(entry.name).toLowerCase() === '.dll' && !/(^|[\\/])(32bit|x86)[\\/]/i.test(path)) modules.push(path);
    }
  }
  return modules;
}

async function dataDirectory(dll, fallback) {
  const module = basename(dll, extname(dll));
  const folder = dirname(dll);
  const parent = dirname(folder);
  const root = dirname(parent);
  const typical = [join(folder, 'data'), join(root, 'data', 'obs-plugins', module),
    join(root, 'data'), join(parent, 'data', module), join(parent, 'data')];
  for (const candidate of typical) if (await directoryExists(candidate)) return candidate;
  return fallback;
}

function hostFrames(executable, runtime, plugin, config, kind, source, settings, width, height, onFrame, onEvent, window) {
  const native = window?.getNativeWindowHandle();
  const child = spawn(executable, [runtime.bin, runtime.data, plugin.dll, plugin.data, config, kind,
    source, settings, String(width), String(height), native?.readBigUInt64LE().toString() ?? '0'], {
    cwd: runtime.bin, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'],
    env: { ...process.env, PATH: `${runtime.bin};${dirname(plugin.dll)};${process.env.PATH ?? ''}` },
  });
  let bytes = Buffer.alloc(0);
  let diagnostics = '';
  let exited = false;
  let failure;
  let terminate;
  let serial = 0;
  const pending = new Map();
  const done = new Promise(resolve => child.once('close', resolve));
  const close = () => {
    if (exited || terminate) return;
    child.stdin.end();
    terminate = setTimeout(() => child.kill(), 1800);
    terminate.unref();
  };
  const first = new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      close();
      reject(Error(source === 'game_capture' ? 'Игра не передала кадры. Оставьте игру открытой или выберите режим захвата окна.' : 'Плагин OBS не ответил за 15 секунд.'));
    }, 15000);
    child.stdin.on('error', () => {});
    child.stderr.on('data', chunk => { diagnostics = (diagnostics + chunk).slice(-1500); });
    child.stdout.on('data', chunk => {
      bytes = bytes.length ? Buffer.concat([bytes, chunk]) : chunk;
      while (bytes.length >= 8) {
        const start = bytes.indexOf(marker);
        if (start < 0) { bytes = bytes.subarray(-3); return; }
        bytes = bytes.subarray(start);
        if (bytes.length < 8) return;
        const length = bytes.readUInt32LE(4);
        if (!length || length > 24 * 1024 * 1024) {
          bytes = bytes.subarray(4);
          continue;
        }
        if (bytes.length < 8 + length) return;
        const frame = bytes.subarray(8, 8 + length);
        bytes = bytes.subarray(8 + length);
        if (kind === 'capture' && frame[0] === 123) {
          try {
            const message = JSON.parse(frame.toString('utf8'));
            const operation = pending.get(message.serial);
            if (operation) {
              clearTimeout(operation.timer);
              pending.delete(message.serial);
              if (message.error) operation.reject(Error(message.error));
              else operation.resolve(message.result);
            } else if (message.kind) onEvent?.(message);
          } catch {}
          continue;
        }
        clearTimeout(timer);
        onFrame?.(frame);
        resolve(frame);
      }
    });
    child.on('error', error => { failure = error; reject(error); });
    child.on('close', code => {
      exited = true;
      clearTimeout(timer);
      clearTimeout(terminate);
      failure ??= Error(diagnostics.trim() || `Процесс источника OBS завершился с кодом ${code}.`);
      for (const operation of pending.values()) {
        clearTimeout(operation.timer);
        operation.reject(failure);
      }
      pending.clear();
      reject(failure);
    });
  });
  const send = message => {
    if (!exited && !terminate) child.stdin.write(JSON.stringify(message) + '\n', 'utf8');
  };
  return { first, close, done, send, error: () => failure, request(message) {
    if (failure || terminate) return Promise.reject(failure ?? Error('Источник плагина закрыт.'));
    const number = ++serial;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(number);
        reject(Error('Плагин не ответил на команду.'));
      }, 7000);
      pending.set(number, { resolve, reject, timer });
      send({ ...message, serial: number });
    });
  } };
}

export function installObsSources(allowed, window, resources, profile) {
  const executable = join(resources, 'ObsSourceHost.exe');
  const storage = join(profile, 'ObsPlugins');
  const runtime = () => obsRuntime(resources);
  const gamePath = join(resources,'ObsRuntime','core','win-capture');
  const gamePlugin = { id:'game', dll:join(gamePath,'win-capture.dll'), data:join(gamePath,'data') };
  let gameChoices = new Set();
  ipcMain.handle('kadr:direct-games', async event => {
    if (!allowed(event)) return [];
    const config = join(storage,'game','config');
    await mkdir(config,{recursive:true});
    const probe = hostFrames(executable,await runtime(),gamePlugin,config,'inspect','game_capture','',640,360);
    try {
      const {properties} = JSON.parse((await probe.first).toString('utf8'));
      const choices = properties.find(p => p.name === 'window')?.items ?? [];
      const result = choices.filter(item => item.value && !item.disabled && typeof item.value === 'string')
        .map(item => ({id:item.value,name:item.label,kind:'direct'}));
      gameChoices = new Set(result.map(item => item.id));
      return result;
    } finally { probe.close(); }
  });
  const open = new Map();
  const registering = new Map();
  const entries = async () => {
    await mkdir(storage, { recursive: true });
    return (await readdir(storage, { withFileTypes: true })).filter(entry => entry.isDirectory() && keyPattern.test(entry.name));
  };
  async function installed(id) {
    if (typeof id !== 'string' || !keyPattern.test(id)) throw Error('Сначала выберите пакет плагина.');
    const file = join(storage, id, 'plugin.json');
    try { return JSON.parse(await readFile(file, 'utf8')); }
    catch { throw Error('Пакет OBS отсутствует в этом профиле. Добавьте его в свойствах источника.'); }
  }
  async function register(chosen) {
    const archive = extname(chosen).toLowerCase() === '.zip';
    if ((await stat(chosen)).size > 256 * 1024 * 1024) throw Error('Пакет OBS превышает 256 МБ.');
    const sha = createHash('sha256');
    if (archive) for await (const bytes of createReadStream(chosen)) sha.update(bytes);
    else sha.update(chosen.toLowerCase());
    const id = sha.digest('hex');
    if (registering.has(id)) return registering.get(id);
    const task = (async () => {
      const environment = await runtime();
      const folder = join(storage, id);
      const existing = await installed(id).catch(() => null);
      if (existing && archive) return existing;
      await mkdir(storage, { recursive: true });
      const scratch = await mkdtemp(join(storage, 'import-'));
      try {
        const config = join(scratch, 'config');
        await mkdir(config);
        let dll = chosen;
        if (archive) {
          const unpacked = join(scratch, 'package');
          await mkdir(unpacked);
          try { await run(executable, ['unpack', chosen, unpacked], { windowsHide: true, timeout: 30000 }); }
          catch (error) { throw Error(error.stderr?.trim() || 'Не удалось распаковать архив плагина OBS.'); }
          const dlls = await pluginFiles(unpacked);
          const standard = dlls.filter(path => /[\\/]obs-plugins[\\/]64bit[\\/]/i.test(path));
          const candidates = await Promise.all((standard.length ? standard : dlls).map(async path => ({
            path, data: await dataDirectory(path, config),
          })));
          const named = candidates.filter(({ path, data }) => basename(path, '.dll').toLowerCase() === basename(data).toLowerCase());
          const modules = named.length === 1 ? named : candidates;
          if (modules.length !== 1) throw Error(modules.length
            ? 'В архиве несколько DLL. Распакуйте его и выберите DLL нужного плагина.'
            : 'В ZIP нет 64-битной DLL плагина OBS.');
          dll = modules[0].path;
        }
        const binary = { dll, data: await dataDirectory(dll, config) };
        const probe = hostFrames(executable, environment, binary, config, 'probe', '', '', 640, 360);
        let result;
        try { result = JSON.parse((await probe.first).toString('utf8')); }
        finally {
          probe.close();
          await probe.done;
        }
        if (!result.sources.length) throw Error('Плагин не зарегистрировал ни одного видеоисточника OBS.');
        const relocated = path => path === scratch || path.startsWith(scratch + '\\') ? folder + path.slice(scratch.length) : path;
        const plugin = { id, title: basename(chosen), dll: relocated(dll), data: relocated(binary.data),
          version: result.version, sources: result.sources };
        await writeFile(join(scratch, 'plugin.json'), JSON.stringify(plugin));
        if (existing) {
          await writeFile(join(folder, 'plugin.json'), JSON.stringify(plugin));
        } else await rename(scratch, folder);
        return plugin;
      } finally { await rm(scratch, { recursive: true, force: true }); }
    })().finally(() => registering.delete(id));
    registering.set(id, task);
    return task;
  }
  const publicInfo = ({ id, title, version, sources }) => ({ id, title, version, sources });
  const stop = handle => {
    const item = open.get(handle);
    if (!item) return;
    open.delete(handle);
    item.process?.close();
  };
  ipcMain.handle('kadr:obs-list', async event => {
    if (allowed(event)) return (await Promise.all((await entries()).map(entry => installed(entry.name).catch(() => null))))
      .filter(Boolean).map(publicInfo);
  });
  ipcMain.handle('kadr:obs-import', async event => {
    if (!allowed(event)) return null;
    const chosen = await dialog.showOpenDialog(window(), {
      title: 'Выбрать доверенный плагин OBS',
      filters: [{ name: 'Модули OBS (ZIP, DLL)', extensions: ['zip', 'dll'] }],
      properties: ['openFile', 'dontAddToRecent'],
    });
    if (chosen.canceled) return null;
    if (!['.zip', '.dll'].includes(extname(chosen.filePaths[0]).toLowerCase())) throw Error('Выберите пакет ZIP или модуль DLL.');
    return publicInfo(await register(chosen.filePaths[0]));
  });
  async function selectedPlugin(id, source) {
    const plugin = await installed(id);
    if (typeof source !== 'string' || !sourcePattern.test(source) || !plugin.sources.some(entry => entry.id === source))
      throw Error('Выберите видеоисточник из этого плагина.');
    return plugin;
  }
  ipcMain.handle('kadr:obs-inspect', async (event, id, source) => {
    if (!allowed(event)) return null;
    const plugin = await selectedPlugin(id, source);
    const config = await mkdtemp(join(storage, 'inspect-'));
    try {
      const probe = hostFrames(executable, await runtime(), plugin, config, 'inspect', source, '', 640, 360);
      try { return JSON.parse((await probe.first).toString('utf8')); }
      finally { probe.close(); await probe.done; }
    } finally { await rm(config, { recursive: true, force: true }); }
  });
  ipcMain.handle('kadr:obs-saved-settings', async (event, source) => {
    if (!allowed(event) || typeof source !== 'string' || !sourcePattern.test(source)) return [];
    const directory = join(app.getPath('appData'), 'obs-studio', 'basic', 'scenes');
    const files = (await readdir(directory, { withFileTypes: true }).catch(() => []))
      .filter(entry => entry.isFile() && extname(entry.name).toLowerCase() === '.json');
    const result = [];
    for (const file of files) {
      const path = join(directory, file.name);
      if ((await stat(path).catch(() => null))?.size > 16 * 1024 * 1024) continue;
      let collection;
      try { collection = JSON.parse(await readFile(path, 'utf8')); }
      catch { continue; }
      for (const item of collection.sources ?? []) {
        if (item.id !== source && item.versioned_id !== source) continue;
        if (!item.settings || typeof item.settings !== 'object' || Array.isArray(item.settings)) continue;
        if (JSON.stringify(item.settings).length <= 128000) result.push({
          label: `${collection.name || basename(file.name, '.json')} · ${item.name}`, settings: item.settings,
        });
      }
    }
    return result;
  });
  ipcMain.handle('kadr:obs-open', async (event, handle, options) => {
    if (!allowed(event) || typeof handle !== 'string' || !handlePattern.test(handle) || open.has(handle)) return;
    const item = { revision: 0, events: new Map() };
    open.set(handle, item);
    let settings;
    try {
      const source = options?.source;
      const game = source === 'game_capture' && options.plugin === 'builtin-game';
      const plugin = game ? gamePlugin : await selectedPlugin(options?.plugin, source);
      const width = options?.width, height = options?.height;
      if (![width, height].every(value => Number.isInteger(value) && value >= 160 && value <= 1920))
        throw Error('Размер кадра источника должен быть от 160 до 1920 пикселей по каждой стороне.');
      if (typeof options.settings !== 'string' || options.settings.length > 128000) throw Error('Слишком большой JSON настроек плагина.');
      let values;
      try { values = JSON.parse(options.settings || '{}'); }
      catch { throw Error('Проверьте JSON настроек источника.'); }
      if (!values || typeof values !== 'object' || Array.isArray(values)) throw Error('Настройки источника должны быть объектом JSON.');
      if (game) {
        if (!gameChoices.has(values.window)) throw Error('Откройте игру и выберите её в списке.');
        values = {capture_mode:'window',window:values.window,priority:1,capture_cursor:values.capture_cursor !== false};
      }
      const environment = await runtime();
      const config = join(storage, plugin.id, 'config');
      await mkdir(config, { recursive: true });
      settings = join(config, `${handle}.json`);
      const hex = createHash('sha256').update(String(options.sourceId ?? handle)).digest('hex');
      const uuid = `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
      await writeFile(settings, JSON.stringify({ id: source, uuid, name: String(options.name ?? source).slice(0, 96), settings: values }));
      if (open.get(handle) !== item) return;
      item.process = hostFrames(executable, environment, plugin, config, 'capture', source, settings, width, height, png => {
        item.png = png;
        item.revision++;
      }, message => item.events.set(message.kind, message), window());
      await item.process.first;
    } catch (error) {
      stop(handle);
      throw error;
    } finally {
      if (settings) await rm(settings, { force: true }).catch(() => {});
    }
  });
  ipcMain.handle('kadr:obs-frame', (event, handle, revision) => {
    if (!allowed(event)) return null;
    const item = open.get(handle);
    if (!item) return null;
    const error = item.process?.error();
    if (error) return { error: error.message };
    const events = [...item.events.values()];
    item.events.clear();
    if (item.png && item.revision !== revision) return { png: item.png, revision: item.revision, events };
    return events.length ? { events } : null;
  });
  ipcMain.handle('kadr:obs-request', (event, handle, command) => {
    if (!allowed(event) || !['describe', 'button', 'draft', 'update'].includes(command?.kind) || JSON.stringify(command).length > 150000)
      throw Error('Неизвестная команда плагина.');
    const process = open.get(handle)?.process;
    if (!process) throw Error('Источник плагина отключён.');
    return process.request(command);
  });
  ipcMain.on('kadr:obs-input', (event, handle, command) => {
    if (allowed(event) && ['focus', 'move', 'click', 'wheel', 'key', 'hotkey'].includes(command?.kind) &&
      JSON.stringify(command).length < 4096) open.get(handle)?.process?.send(command);
  });
  ipcMain.on('kadr:obs-close', (event, handle) => { if (allowed(event)) stop(handle); });
  return () => {
    for (const handle of open.keys()) stop(handle);
    for (const action of ['list', 'import', 'inspect', 'saved-settings', 'open', 'frame', 'request']) ipcMain.removeHandler(`kadr:obs-${action}`);
    ipcMain.removeAllListeners('kadr:obs-close');
    ipcMain.removeAllListeners('kadr:obs-input');
  };
}
