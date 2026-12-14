import {spawn} from 'node:child_process';
import {dirname,join} from 'node:path';
import {createReadStream} from 'node:fs';

// Route dock imports before loading a Qt module in a host without QApplication.
export async function usesDockApi(file) {
  const names=['obs_frontend_add_dock_by_id','obs_frontend_add_custom_qdock'];
  let tail=Buffer.alloc(0);
  for await (const chunk of createReadStream(file)) {
    const bytes=Buffer.concat([tail,chunk]);
    if(names.some(name=>bytes.includes(name))) return true;
    tail=bytes.subarray(-32);
  }
  return false;
}

export function parseDocks(line) {
  if(!line.startsWith('KADR_DOCK ')) return;
  const items=JSON.parse(line.slice(10));
  if(!Array.isArray(items) || !items.length || items.length>64 ||
    items.some(item=>!item || typeof item.id!=='string' || !item.id || item.id.length>256 ||
      typeof item.label!=='string' || item.label.length>512)) throw Error('Invalid Qt panel list');
  return items.map(({id,label})=>({id,label}));
}

export function launchQt({executable,runtime,plugin,config,probe=false,language='ru',state=0,control=false,onCommand,parent='0',embed=false}) {
  const qt=join(dirname(executable),'ObsQt');
  const locale=new Map([['ru','ru-RU'],['en','en-US'],['ja','ja-JP'],['es','es-ES'],['zh-CN','zh-CN'],['zh','zh-CN']]).get(language) || 'en-US';
  const child=spawn(executable,[runtime.bin,runtime.data,plugin.dll,plugin.data,config,probe?'qt-probe':'qt-run',
    locale,String(state),control?'control':'observe',parent,embed?'embed':'float'],{
    cwd:runtime.bin,windowsHide:true,stdio:['pipe','pipe','pipe'],
    env:{...process.env,PATH:[runtime.bin,qt,dirname(plugin.dll),process.env.PATH].join(';')}
  });
  let buffer='',error='',closing=false,docks,resolve,reject,kill;
  const ready=new Promise((yes,no)=>{resolve=yes;reject=no;});
  const timer=setTimeout(()=>fail(Error('Qt panel startup timeout')),20000);
  function fail(reason) { closing=true;reject(reason);child.kill(); }
  child.stdin.on('error',()=>{});
  child.on('error',fail);
  child.stderr.setEncoding('utf8').on('data',data=>{error=(error+data).slice(-1800);});
  child.stdout.setEncoding('utf8').on('data',data=>{
    buffer+=data;
    if(buffer.length>131072) return fail(Error('Qt message too large'));
    const lines=buffer.split(/\r?\n/);
    buffer=lines.pop();
    for(const line of lines) {
      if(closing) break;
      if(!docks) {
        try { docks=parseDocks(line); } catch(e) { fail(e);return; }
        if(docks && !probe) { clearTimeout(timer);resolve(docks); }
      } else if(!probe && line==='KADR_DETACHED') onCommand?.('detached');
      else if(!probe && control && (line==='KADR_START' || line==='KADR_STOP')) {
        onCommand?.(line==='KADR_START'?'start':'stop');
      }
    }
  });
  const done=new Promise(finish=>child.once('close',code=>{
    clearTimeout(timer);clearTimeout(kill);
    if(!docks || code!==0) reject(Error(error.trim() || 'Qt module exited ('+code+')'));
    else resolve(docks);
    finish({failed:!closing && code!==0});
    closing=true;
  }));
  function send(value) {
    if(!closing && child.stdin.writable) child.stdin.write(value+'\n');
  }
  function close() {
    if(!closing) {
      closing=true;
      child.stdin.end('close\n');
      kill=setTimeout(()=>child.kill(),3000);
    }
    return done;
  }
  return {ready,done,close,send,control};
}
