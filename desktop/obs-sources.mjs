import { app, dialog, ipcMain, sharedTexture } from 'electron';
import { launchQt } from './qt-docks.mjs';
import { inspectBinary,activateRevision,movePackage,removedPackage,packageId } from './extension-packages.mjs';
import { existsSync } from 'node:fs';
import { execFile, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, mkdtemp, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import { basename, dirname, extname, join } from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);
const fileExists = async path => !!(await stat(path).catch(() => null))?.isFile();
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

function hostFrames(executable, runtime, plugin, config, kind, source, settings, width, height, onFrame, onEvent, window, textureId) {
  const native = window?.getNativeWindowHandle();
  const child = spawn(executable, [runtime.bin, runtime.data, plugin.dll, plugin.data, config, kind,
    source, settings, String(width), String(height), native?.readBigUInt64LE().toString() ?? '0',
    String(textureId && sharedTexture?.importSharedTexture ? process.pid : 0)], {
    cwd: runtime.bin, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'],
    env: { ...process.env, PATH: `${runtime.bin};${dirname(plugin.dll)};${process.env.PATH ?? ''}` },
  });
  let bytes = Buffer.alloc(0), partial, filled = 0;
  let diagnostics = '';
  let exited = false;
  let failure;
  let terminate;
  let serial = 0;
  const pending = new Map();
  const blocks = [];
  let fallback=false;
  const notify=line=>{ if (!exited && !terminate) child.stdin.write(line+'\n'); };
  // Keep the frame currently being imported and at most one newer frame.
  // Superseded handles have not been imported, so we can release them now.
  let sending=false, latest;
  async function enqueue(message) {
    if (sending) {
      if (latest) notify('released:'+latest.token);
      latest=message;
      return;
    }
    sending=true;
    try {
      while (message && !exited && !terminate && !fallback) {
        await deliver(message);
        message=latest;
        latest=undefined;
      }
    } finally {sending=false;}
  }
  async function deliver(message) {
    if (fallback || exited || terminate) return;
    let imported;
    try {
      const {nt,width:w,height:h,token}=message;
      if (![nt,w,h,token].every(Number.isSafeInteger) || nt<=0 || token<=0 ||
          w<2 || h<2 || w>width || h>height) throw Error('Invalid shared surface');
      const ntHandle=Buffer.alloc(8);
      ntHandle.writeBigUInt64LE(BigInt(nt));
      imported=sharedTexture.importSharedTexture({
        textureInfo:{pixelFormat:'bgra',codedSize:{width:w,height:h},handle:{ntHandle}},
        allReferencesReleased:()=>notify('released:'+token),
      });
      await sharedTexture.sendSharedTexture({frame:window.webContents.mainFrame,importedSharedTexture:imported},textureId);
    } catch (error) {
      fallback=true;
      notify('fallback');
      console.warn('D3D11 game capture fallback:',error.message);
    } finally {imported?.release();}
  }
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
      if (partial) {
        const n = Math.min(chunk.length,partial.length-filled);
        chunk.copy(partial,filled,0,n);
        filled += n;
        if (filled < partial.length) return;
        bytes = partial;
        partial = null;
        chunk = chunk.subarray(n);
      }
      if (chunk.length) bytes = bytes.length ? Buffer.concat([bytes, chunk]) : chunk;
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
        if (bytes.length < 8 + length) {
          partial = Buffer.allocUnsafe(8+length);
          filled = bytes.copy(partial);
          bytes = Buffer.alloc(0);
          return;
        }
        const frame = bytes.subarray(8, 8 + length);
        bytes = bytes.subarray(8 + length);
        if (kind === 'capture' && frame[0] === 123) {
          try {
            const message = JSON.parse(frame.toString('utf8'));
            if (textureId && message.kind==='texture') {
              void enqueue(message);
              clearTimeout(timer);
              resolve();
              continue;
            }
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
        if (kind === 'filter' && blocks.length) {
          const block = blocks.shift();
          clearTimeout(block.timer);
          block.resolve(frame);
        } else onFrame?.(frame);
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
      for (const block of blocks.splice(0)) { clearTimeout(block.timer); block.reject(failure); }
      reject(failure);
    });
  });
  const send = message => {
    if (!exited && !terminate) child.stdin.write(JSON.stringify(message) + '\n', 'utf8');
  };
  return { first, close, done, send, error: () => failure, block(data) {
    if (failure || terminate || blocks.length >= 8) throw failure ?? Error('Фильтр не успевает обработать данные.');
    return new Promise((resolve,reject) => {
      const timer = setTimeout(() => { reject(Error('Нет ответа от фильтра OBS.')); close(); },5000);
      blocks.push({resolve,reject,timer});
      child.stdin.write(data);
    });
  }, request(message) {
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
  const safeFile=join(storage,'safe-start');
  const safe=process.argv.includes('--safe-mode') || existsSync(safeFile);
  const inUse=id=>[...open.values()].some(item=>item.modules?.includes(id)) || panels.has(id);
  function failedModule(ids) {
    const unique=[...new Set(ids.filter(packageId))];
    for (const id of unique) {
      const owner=window();
      void writeFile(join(storage,id,'failure.json'),JSON.stringify({time:Date.now(),chain:unique.length>1}))
        .catch(()=>{}).then(()=>{
          if(owner && !owner.isDestroyed()) owner.webContents.send('kadr:qt-event',id,'crash');
        });
    }
  }
  function monitor(item) {
    item.process.done.then(code=>{
      if(code!==0 && !item.closed) failedModule(item.modules);
    });
  }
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
  let builtins;
  const builtinId = 'obs-filters';
  const probePlugin = async (plugin,config) => {
    await mkdir(config,{recursive:true});
    const probe = hostFrames(executable,await runtime(),plugin,config,'probe','','',640,360);
    try { return JSON.parse((await probe.first).toString('utf8')); }
    finally { probe.close(); await probe.done; }
  };
  async function builtinFilters() {
    const base = join(resources,'ObsRuntime','core',builtinId);
    const plugin = {id:builtinId,title:'Фильтры OBS Studio',dll:join(base,'obs-filters.dll'),data:join(base,'data')};
    return {...plugin,...await probePlugin(plugin,join(storage,builtinId,'config'))};
  }
  const registering = new Map();
  const entries = async () => {
    await mkdir(storage, { recursive: true });
    return (await readdir(storage, { withFileTypes: true })).filter(entry => entry.isDirectory() && keyPattern.test(entry.name));
  };
  async function installed(id) {
    if (id === builtinId) return builtins ??= builtinFilters().catch(e=>{builtins=null;throw e;});
    if (typeof id !== 'string' || !keyPattern.test(id)) throw Error('Сначала выберите пакет плагина.');
    const file = join(storage, id, 'plugin.json');
    try {
      const entry = JSON.parse(await readFile(file,'utf8'));
      const failure=await readFile(join(storage,id,'failure.json'),'utf8').then(JSON.parse).catch(()=>null);
      return {...entry,disabled:safe || !!failure || await fileExists(join(storage,id,'disabled')),failure};
    }
    catch { throw Error('Пакет OBS отсутствует в этом профиле. Добавьте его в свойствах источника.'); }
  }
  async function register(chosen,previous) {
    if(safe) throw Error('Перезапустите КАДР в обычном режиме для подключения модулей.');
    const archive = extname(chosen).toLowerCase() === '.zip';
    if(previous && !archive) throw Error('Для обновления выберите ZIP новой версии.');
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
      if (existing?.schema === 2 && !previous && (archive || existing.revision)) {
        if(existing.revision && existing.revision!==id) throw Error('Пакет уже обновлён. Для замены используйте «Обновить из ZIP…».');
        return existing;
      }
      if(!previous && await removedPackage(storage,id)) throw Error('Пакет уже есть в разделе удалённых. Восстановите его.');
      if(previous && (previous.revision || previous.id)===id) throw Error('Эта версия уже установлена.');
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
          const standard = dlls.filter(path => /[\\/](?:obs-plugins|bin)[\\/]64bit[\\/]/i.test(path));
          const candidates = await Promise.all((standard.length ? standard : dlls).map(async path => ({
            path, data: await dataDirectory(path, config),
          })));
          const named = candidates.filter(({ path, data }) => {
            const name = basename(path, '.dll').toLowerCase();
            return [basename(data),basename(dirname(path)),basename(dirname(dirname(dirname(path))))].some(x=>x.toLowerCase()===name);
          });
          const modules = named.length === 1 ? named : candidates;
          if (modules.length !== 1) throw Error(modules.length
            ? 'В архиве несколько DLL. Распакуйте его и выберите DLL нужного плагина.'
            : 'В ZIP нет 64-битной DLL плагина OBS.');
          dll = modules[0].path;
        }
        const binary = { dll, data: await dataDirectory(dll, config) };
        let result;
        const info=await inspectBinary(dll);
        if(previous && basename(previous.dll).toLowerCase()!==info.name.toLowerCase())
          throw Error('Выберите обновление того же модуля.');
        const consent=await dialog.showMessageBox(window(),{type:'warning',title:'Проверка расширения',
          message:basename(chosen),detail:info.name+' · '+info.platform+'\n\nФормат проверен. Для проверки совместимости КАДР запустит код модуля с правами вашего пользователя. Продолжайте только для доверенного файла.',
          buttons:['Отмена','Проверить и подключить'],defaultId:0,cancelId:0});
        if(consent.response!==1) return null;
        if (info.dock) {
          const probe=launchQt({executable,runtime:environment,plugin:binary,config,probe:true});
          let docks;
          try { docks=await probe.ready; } finally { await probe.done; }
          result={schema:2,docks,sources:[],filters:[]};
        } else {
          const probe = hostFrames(executable, environment, binary, config, 'probe', '', '', 640, 360);
          try { result = JSON.parse((await probe.first).toString('utf8')); }
          finally {
            probe.close();
            await probe.done;
          }
        }
        const relocated = path => path === scratch || path.startsWith(scratch + '\\') ? folder + path.slice(scratch.length) : path;
        const plugin = { id, title: basename(chosen), dll: relocated(dll), data: relocated(binary.data), ...result };
        if(previous) {
          if(inUse(previous.id)) throw Error('Сначала отключите источники, фильтры и окна этого модуля.');
          return await activateRevision(storage,previous,{...plugin,dll,data:binary.data},scratch);
        }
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
  const panels=new Map();
  const watched=new WeakSet();
  let recordState=0, generation=0;
  const publicInfo = ({id,title,version,sources=[],filters=[],transitions=[],encoders=[],outputs=[],services=[],disabled=false,docks=[],failure}) =>
    ({id,title,version,sources,filters,transitions,encoders,outputs,services,disabled,docks,
      safe,failure,active:inUse(id),
      panelOpen:panels.has(id),panelControl:!!panels.get(id)?.control});
  function closePanels() {
    generation++;
    for (const panel of panels.values()) panel.close();
    panels.clear();
  }
  ipcMain.on('kadr:qt-state',(event,value)=>{
    if(!allowed(event) || ![0,1,2].includes(value) || value===recordState) return;
    recordState=value;
    for(const panel of panels.values()) panel.send(value);
  });
  ipcMain.on('kadr:qt-position',(event,id,rect)=>{
    if(!allowed(event) || !panels.has(id) || !Array.isArray(rect) || rect.length!==4 ||
       !rect.every(v=>Number.isSafeInteger(v) && v>=0 && v<=65535)) return;
    panels.get(id).send('rect '+rect.join(' '));
  });
  ipcMain.handle('kadr:qt-panel',async(event,id,action,control,language)=>{
    if(!allowed(event) || !keyPattern.test(id) || !['open','close','embed'].includes(action)) throw Error('Invalid Qt panel');
    const current=generation;
    if(action==='close') { await panels.get(id)?.close(); return; }
    const plugin=await installed(id);
    if(plugin.disabled || !plugin.docks?.length) throw Error('Qt panel unavailable');
    const environment=await runtime();
    if(!allowed(event) || generation!==current) return;
    if(panels.has(id)) {
      if(action==='open') { panels.get(id).send('rect 0 0 -1 0');panels.get(id).send('show'); }
      return;
    }
    const owner=event.sender;
    if(!watched.has(owner)) {
      watched.add(owner);
      owner.on('did-start-loading',closePanels);
      owner.on('render-process-gone',closePanels);
    }
    const panel=launchQt({executable,runtime:environment,plugin,config:join(storage,id,'config'),
      parent:window().getNativeWindowHandle().readBigUInt64LE().toString(),embed:action==='embed',
      control:control===true,language,state:recordState,
      onCommand:command=>{
        if(!owner.isDestroyed() && panels.get(id)===panel) owner.send('kadr:qt-event',id,command);
      }});
    panels.set(id,panel);
    panel.done.then(({failed})=>{
      if(panels.get(id)!==panel) return;
      panels.delete(id);
      if(failed) failedModule([id]);
      if(!owner.isDestroyed() && !failed) owner.send('kadr:qt-event',id,'closed');
    });
    await panel.ready;
  });
  const videoInfo = plugin => ({...publicInfo(plugin),sources:plugin.sources.filter(entry=>entry.flags===undefined || (entry.flags&1))});
  const packages = async () => (await Promise.all((await entries()).map(entry => installed(entry.name).catch(()=>null)))).filter(Boolean);
  const stop = handle => {
    const item = open.get(handle);
    if (!item) return;
    open.delete(handle);
    item.closed=true;
    item.process?.close();
  };
  ipcMain.handle('kadr:obs-list', async event => {
    if (allowed(event)) return (await packages()).filter(p=>!p.disabled).map(videoInfo).filter(p=>p.sources.length);
  });
  ipcMain.handle('kadr:obs-modules',async event=>{
    if (!allowed(event)) return [];
    return [await installed(builtinId),...await packages()].map(publicInfo);
  });
  ipcMain.handle('kadr:obs-maintain',async(event,action,id)=>{
    if(!allowed(event)) throw Error('Недоступно.');
    await mkdir(storage,{recursive:true});
    if(action==='status') {
      const trash=await readdir(join(storage,'removed')).catch(()=>[]);
      const removed=(await Promise.all(trash.map(id=>removedPackage(storage,id)))).filter(Boolean);
      return {safe,next:await fileExists(safeFile),removed};
    }
    if(action==='safe' && typeof id==='boolean') {
      if(id) await writeFile(safeFile,''); else await rm(safeFile,{force:true});
      return;
    }
    if(!packageId(id) || !['remove','restore'].includes(action)) throw Error('Недоступно.');
    if(inUse(id)) throw Error('Сначала отключите источники, фильтры и окна этого модуля.');
    if(action==='remove') {
      const plugin=await installed(id);
      const answer=await dialog.showMessageBox(window(),{type:'question',title:'Удалить расширение?',message:plugin.title,
        detail:'Пакет и настройки можно восстановить из раздела удалённых.',buttons:['Отмена','Удалить'],defaultId:0,cancelId:0});
      if(answer.response!==1) return;
    }
    if(inUse(id)) throw Error('Модуль используется.');
    await movePackage(storage,id,action==='restore');
  });
  ipcMain.handle('kadr:obs-enable',async (event,id,enable)=>{
    if (!allowed(event) || !keyPattern.test(id) || typeof enable !== 'boolean') throw Error('Недоступный пакет.');
    await installed(id);
    const file=join(storage,id,'disabled');
    if (enable) {
      await rm(file,{force:true});
      await rm(join(storage,id,'failure.json'),{force:true});
    }
    else { await writeFile(file,''); await panels.get(id)?.close(); }
    return publicInfo(await installed(id));
  });
  ipcMain.handle('kadr:obs-import', async (event,update) => {
    if (!allowed(event)) return null;
    const previous=packageId(update) ? await installed(update) : null;
    if(previous && inUse(update)) throw Error('Сначала отключите источники, фильтры и окна этого модуля.');
    const chosen = await dialog.showOpenDialog(window(), {
      title: 'Выбрать доверенный плагин OBS',
      filters: [{ name: previous?'ZIP':'Модули OBS (ZIP, DLL)', extensions: previous?['zip']:['zip','dll'] }],
      properties: ['openFile', 'dontAddToRecent'],
    });
    if (chosen.canceled) return null;
    if (!['.zip', '.dll'].includes(extname(chosen.filePaths[0]).toLowerCase())) throw Error('Выберите пакет ZIP или модуль DLL.');
    const result=await register(chosen.filePaths[0],previous);
    return result ? publicInfo(await installed(result.id)) : null;
  });
  async function selectedPlugin(id, source) {
    const plugin = await installed(id);
    if (plugin.disabled) throw Error('Включите пакет в меню «Плагины».');
    if (typeof source !== 'string' || !sourcePattern.test(source) || !videoInfo(plugin).sources.some(entry => entry.id === source))
      throw Error('Выберите видеоисточник из этого плагина.');
    return plugin;
  }
  ipcMain.handle('kadr:obs-path',async (event,style)=>{
    if (!allowed(event)) return;
    if (style === 1) {
      const selected=await dialog.showSaveDialog(window(),{title:'Путь для сохранения файла плагина'});
      return selected.canceled ? null : selected.filePath;
    }
    const selected=await dialog.showOpenDialog(window(),{title:'Выбор пути для плагина',
      properties:[style === 2 ? 'openDirectory' : 'openFile','dontAddToRecent']});
    return selected.canceled ? null : selected.filePaths[0];
  });
  ipcMain.handle('kadr:obs-inspect', async (event, id, source, settings) => {
    if (!allowed(event)) return null;
    const plugin = await installed(id);
    if (plugin.disabled || ![...plugin.sources,...(plugin.filters ?? [])].some(item=>item.id===source))
      throw Error('Компонент не найден или отключён.');
    const config = await mkdtemp(join(storage, 'inspect-'));
    try {
      let file='';
      if (settings && settings !== '{}') {
        if (typeof settings !== 'string' || settings.length>128000 || !plugin.filters?.some(f=>f.id===source))
          throw Error('Проверьте параметры фильтра.');
        file=join(config,'settings.json');
        await writeFile(file,settings);
      }
      const probe = hostFrames(executable, await runtime(), plugin, config, 'inspect', source, file, 640, 360);
      try { return JSON.parse((await probe.first).toString('utf8')); }
      finally { probe.close(); await probe.done; }
    } finally { await rm(config, { recursive: true, force: true }); }
  });
  ipcMain.handle('kadr:obs-filter-open',async (event,handle,kind,chain,w,h)=>{
    const audio=kind==='audio';
    if (!allowed(event) || !handlePattern.test(handle) || open.has(handle) || !['audio','video'].includes(kind) ||
        !Array.isArray(chain) || !chain.length || chain.length>8 || ![w,h].every(n=>Number.isInteger(n)&&n>=1&&n<=1920) || w*h>1920*1080)
      throw Error('Проверьте параметры фильтров.');
    const item={bytes:audio ? 8192 : w*h*4,modules:chain.map(x=>x?.plugin)};
    open.set(handle,item);
    const config=join(storage,'processors',handle);
    try {
      const specs=[];
      for(const entry of chain) {
        const plugin=await installed(entry.plugin);
        const desc=plugin.filters?.find(f=>f.id===entry.id);
        if (plugin.disabled || !desc || (desc.flags&1024) || !(desc.flags & (audio?2:1)) || (!audio && (desc.flags&4)) ||
            typeof entry.settings!=='string' || entry.settings.length>128000)
          throw Error('Фильтр отключён или несовместим с этим источником.');
        specs.push({dll:plugin.dll,data:plugin.data,id:entry.id,settings:entry.settings});
      }
      const env=await runtime();
      await mkdir(config,{recursive:true});
      const file=join(config,'chain.json');
      await writeFile(file,JSON.stringify(specs));
      if (open.get(handle)!==item) throw Error('Подключение отменено.');
      item.process=hostFrames(executable,env,specs[0],config,'filter',kind,file,w,h);
      monitor(item);
      await item.process.first;
      await rm(file,{force:true});
    } catch(e) { stop(handle); throw e; }
    finally {
      const cleanup=()=>rm(config,{force:true,recursive:true}).catch(()=>{});
      if (item.process) void item.process.done.then(cleanup); else await cleanup();
    }
  });
  ipcMain.handle('kadr:obs-filter-frame',async (event,handle,bytes)=>{
    const item=open.get(handle);
    if(!allowed(event)||!item?.bytes||!(bytes instanceof Uint8Array)||bytes.length!==item.bytes)
      throw Error('Недопустимый блок фильтра.');
    const result=await item.process.block(bytes);
    if(result.length!==item.bytes)throw Error('Размер ответа фильтра не совпал.');
    return result;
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
    const item = { revision: 0, events: new Map(),modules:[options?.plugin] };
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
      }, message => item.events.set(message.kind, message), window(),
        game && options.textures && process.env.KADR_GAME_COMPAT!=='1' ? handle : undefined);
      monitor(item);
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
    if (!item || item.bytes) return null;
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
    if (!process || open.get(handle)?.bytes) throw Error('Источник плагина отключён.');
    return process.request(command);
  });
  ipcMain.on('kadr:obs-input', (event, handle, command) => {
    if (allowed(event) && !open.get(handle)?.bytes && ['focus', 'move', 'click', 'wheel', 'key', 'hotkey'].includes(command?.kind) &&
      JSON.stringify(command).length < 4096) open.get(handle)?.process?.send(command);
  });
  ipcMain.on('kadr:obs-close', (event, handle) => { if (allowed(event)) stop(handle); });
  return () => {
    closePanels();
    ipcMain.removeHandler('kadr:qt-panel');
    ipcMain.removeHandler('kadr:obs-maintain');
    ipcMain.removeAllListeners('kadr:qt-state');
    ipcMain.removeAllListeners('kadr:qt-position');
    for (const handle of open.keys()) stop(handle);
    for (const action of ['list','modules','enable','filter-open','filter-frame','import', 'inspect','path', 'saved-settings', 'open', 'frame', 'request']) ipcMain.removeHandler(`kadr:obs-${action}`);
    ipcMain.removeAllListeners('kadr:obs-close');
    ipcMain.removeAllListeners('kadr:obs-input');
  };
}
