import { lstat, readFile, readdir } from 'node:fs/promises';
import { join, basename, dirname } from 'node:path';

// Never expose raw profiles to the renderer. In particular basic.ini can
// contain OAuth data alongside the video and sound configuration.
const fields = {
  video: ['basecx','basecy','outputcx','outputcy','fpstype','fpscommon','fpsint','fpsnum','fpsden'],
  audio: ['samplerate','channelsetup'],
  output: ['mode'],
  simpleoutput: ['recformat','recformat2','recencoder','streamencoder','vbitrate','abitrate','recquality','recrbtime'],
  advout: ['recformat','recformat2','recencoder','encoder','track1bitrate','recrbtime','trackindex'],
};
export function parseBasic(text) {
  const values = {};
  let section = '';
  for (const raw of text.split(/\r?\n/)) {
    const line=raw.trim();
    if (line.startsWith('[')) {
      section = line.slice(1,-1).trim().toLowerCase();
      continue;
    }
    const eq=line.indexOf('=');
    if (eq<1 || !Object.hasOwn(fields,section)) continue;
    const key=line.slice(0,eq).trim().toLowerCase();
    if (!fields[section].includes(key)) continue;
    const value=line.slice(eq+1).trim().replace(/^"(.*)"$/,'$1').toLowerCase();
    if (/^[\w.-]{1,60}$/.test(value)) (values[section] ??= {})[key]=value;
  }
  const advanced=values.output?.mode==='advanced';
  return {video:values.video,audio:values.audio,advanced,output:advanced ? values.advout : values.simpleoutput};
}

async function smallText(file) {
  const stat=await lstat(file);
  if (!stat.isFile() || stat.size>2*1024*1024) throw Error('Нужен обычный файл профиля до 2 МБ.');
  return readFile(file,'utf8');
}
async function encoder(file) {
  try {
    const data=JSON.parse(await smallText(file));
    return Object.fromEntries(['bitrate','keyint_sec','cqp','crf','rate_control'].filter(key=>
      typeof data?.[key]==='number' || /^(cbr|vbr|cqp|crf)$/i.test(String(data?.[key]))).map(key=>[key,data[key]]));
  } catch { return {}; }
}
export async function readProfile(file, label) {
  const result=parseBasic(await smallText(file));
  if (!result.video && !result.audio && !result.output) throw Error('В INI нет поддерживаемых настроек видео, звука или вывода.');
  if (result.advanced && basename(file).toLowerCase()==='basic.ini') {
    result.stream=await encoder(join(dirname(file),'streamEncoder.json'));
    result.record=await encoder(join(dirname(file),'recordEncoder.json'));
  }
  return {...result,label:label || 'Файл · '+basename(dirname(file)).slice(0,80)};
}
export async function findProfiles(appData) {
  const profiles=[];
  for(const [name,path] of [['OBS Studio','obs-studio'],['Streamlabs Desktop','slobs-client'],['Streamlabs Desktop','Streamlabs Desktop']]) {
    const root=join(appData,path);
    if(path!=='obs-studio') {
      for (const dir of [root,join(root,'node-obs'),join(root,'basic')]) {
        const profile=await readProfile(join(dir,'basic.ini'),name+' · '+basename(dir)).catch(()=>null);
        if (profile) profiles.push(profile);
      }
    }
    const folders=join(root,'basic','profiles');
    const entries=await readdir(folders,{withFileTypes:true}).catch(()=>[]);
    for (const dir of entries.filter(d=>d.isDirectory()).slice(0,80)) {
      const profile=await readProfile(join(folders,dir.name,'basic.ini'),name+' · '+dir.name.slice(0,80)).catch(()=>null);
      if (profile) profiles.push(profile);
    }
  }
  return profiles;
}
