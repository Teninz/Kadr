import {open,readFile,writeFile,mkdir,rename,rm,stat} from 'node:fs/promises';
import {basename,join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {usesDockApi} from './qt-docks.mjs';

export const packageId = id => typeof id==='string' && /^[a-f0-9]{64}$/.test(id);

// Inspect the standard PE32+ import table, not text in plugin help strings.
export function frontendImports(bytes) {
  const pe=bytes.readUInt32LE(60);
  const start=pe+24;
  const sections=start+bytes.readUInt16LE(pe+20);
  const count=bytes.readUInt16LE(pe+6);
  if(!count || count>96 || sections+count*40>bytes.length) throw Error('Invalid PE sections');
  function offset(rva) {
    for(let i=0;i<count;i++) {
      const s=sections+i*40;
      const delta=rva-bytes.readUInt32LE(s+12);
      if(delta>=0 && delta<bytes.readUInt32LE(s+16)) return bytes.readUInt32LE(s+20)+delta;
    }
    throw Error('Invalid PE import address');
  }
  function string(at) {
    const data=bytes.subarray(at,at+512);
    const end=data.indexOf(0);
    if(end<0) throw Error('Invalid import name');
    return data.toString('ascii',0,end);
  }
  const table=bytes.readUInt32LE(start+120);
  if(!table)return [];
  const result=[];
  let descriptor=offset(table);
  for(let i=0;i<512;i++,descriptor+=20) {
    const name=bytes.readUInt32LE(descriptor+12);
    if(!name)break;
    if(string(offset(name)).toLowerCase()!=='obs-frontend-api.dll')continue;
    let at=offset(bytes.readUInt32LE(descriptor) || bytes.readUInt32LE(descriptor+16));
    for(let j=0;j<4096;j++,at+=8) {
      const rva=bytes.readUInt32LE(at);
      if(bytes.readUInt32LE(at+4)&0x80000000)continue;
      if(!rva)break;
      result.push(string(offset(rva)+2));
    }
    break;
  }
  return result;
}

const sourceAPI=new Set(['obs_frontend_get_main_window_handle','obs_frontend_open_source_properties']);
const panelAPI=new Set(['get_main_window','get_main_window_handle','recording_start','recording_stop',
  'recording_active','recording_paused','is_theme_dark','add_dock_by_id','add_custom_qdock','remove_dock',
  'add_event_callback','remove_event_callback'].map(name=>'obs_frontend_'+name));

// Static checks only. No LoadLibrary or module initialization in this phase.
export async function inspectBinary(dll) {
  const file=await open(dll,'r');
  try {
    const header=Buffer.alloc(64);
    if((await file.read(header,0,64,0)).bytesRead!==64 || header.readUInt16LE()!==0x5a4d)
      throw Error('Ожидается DLL Windows x64.');
    const offset=header.readUInt32LE(60);
    if((await file.read(header,0,26,offset)).bytesRead!==26 || header.readUInt32LE()!==0x4550 ||
       header.readUInt16LE(4)!==0x8664 || !(header.readUInt16LE(22)&0x2000) || header.readUInt16LE(24)!==0x20b)
      throw Error('Нужен 64-разрядный модуль для Windows x64.');
  } finally { await file.close(); }
  const bytes=await readFile(dll);
  if(!bytes.includes('obs_module_load\0') || !bytes.includes('obs_module_ver\0'))
    throw Error('В DLL не найдены точки входа модуля OBS.');
  if(bytes.includes('Qt5Widgets.dll')) throw Error('Панели Qt 5 не поддерживаются. Выберите сборку Qt 6.');
  const dock=await usesDockApi(dll);
  const missing=frontendImports(bytes).filter(name=>!(dock?panelAPI:sourceAPI).has(name));
  if(missing.length)throw Error('Для модуля нужны неподдерживаемые функции OBS. '+missing.slice(0,4).join(', '));
  return {dock,name:basename(dll),platform:dock?'Windows x64 · Qt 6':'Windows x64 · libobs'};
}

export function checkUpdate(before,after) {
  if(basename(before.dll).toLowerCase()!==basename(after.dll).toLowerCase())
    throw Error('Выберите обновление того же модуля.');
  for (const kind of ['sources','filters','docks']) {
    const ids=new Set((after[kind]??[]).map(entry=>entry.id));
    if((before[kind]??[]).some(entry=>!ids.has(entry.id)))
      throw Error('В новой версии отсутствует компонент прежней версии. Установите её отдельно.');
  }
}

// Keep a stable ID for sources, filters and hotkeys. A revision only becomes
// active once its probe has succeeded and the new manifest has been committed.
export async function activateRevision(storage,before,after,staging) {
  checkUpdate(before,after);
  if(!packageId(before.id) || !packageId(after.id)) throw Error('Invalid package');
  const folder=join(storage,before.id);
  const packageRoot=join(staging,'package');
  // Keep the DLL path short enough for modules still using MAX_PATH.
  const revision=join(folder,'v'+randomUUID().slice(0,8));
  const relocate=path=>path.startsWith(packageRoot+'\\') || path.startsWith(packageRoot+'/')
    ?revision+path.slice(packageRoot.length):join(folder,'config');
  const entry={...after,id:before.id,revision:after.id,dll:relocate(after.dll),data:relocate(after.data)};
  const temp=join(folder,'manifest-'+randomUUID()+'.tmp');
  await rename(packageRoot,revision);
  try {
    await writeFile(temp,JSON.stringify(entry),{flag:'wx'});
    await rename(temp,join(folder,'plugin.json'));
  } catch(error) {
    await rm(temp,{force:true}).catch(()=>{});
    await rm(revision,{recursive:true,force:true}).catch(()=>{});
    throw error;
  }
  return entry;
}

export async function movePackage(storage,id,restore=false) {
  if(!packageId(id)) throw Error('Invalid package');
  const trash=join(storage,'removed');
  await mkdir(trash,{recursive:true});
  const paths=[join(storage,id),join(trash,id)];
  if(restore) paths.reverse();
  if(await stat(paths[1]).catch(()=>null)) throw Error('Сначала восстановите пакет или выберите другое расширение.');
  await rename(...paths);
}

export async function removedPackage(storage,id) {
  if(!packageId(id)) return null;
  try {
    const item=JSON.parse(await readFile(join(storage,'removed',id,'plugin.json'),'utf8'));
    if(item.id===id) return {id,title:item.title,removed:true};
  } catch {}
  return null;
}
