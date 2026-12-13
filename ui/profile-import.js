import { kText } from './i18n.js';
import { audioRates, formats, frameRates, resolutions, replayDurations, sampleRates, validFps } from './recording-config.js';
import { encoderNames, modesFor, qualityLimit } from './record-encoders.js';
import { streamEncoders, streamFrameRates, streamPlatforms, streamResolutions } from './stream-config.js';

function encoder(value='') {
  if (/^(obs_)?x264(_lowcpu)?$/.test(value)) return 'libx264';
  const family = /nvenc|jim_nvenc/.test(value) ? 'nvenc' : /qsv/.test(value) ? 'qsv' : /amd|amf|texture_amf/.test(value) ? 'amf' : '';
  const codec = /hevc|h265/.test(value) ? 'hevc' : /av1/.test(value) ? 'av1' : 'h264';
  return family && codec+'_'+family;
}

export function importPlan(profile,provider) {
  const {video:v={},audio:a={},output:o={},advanced,stream={},record={}}=profile;
  const platform=streamPlatforms[provider];
  const skipped=[];
  const groups=[];
  function group(title,key,selected=true) {
    const item={key,title,selected,video:{},recording:{},stream:{},summary:[]};
    groups.push(item);
    return item;
  }
  const canvas=group(kText('Холст и видео'),'canvas');
  const sound=group(kText('Звук'),'sound');
  const files=group(kText('Запись по умолчанию'),'files');
  const live=group(kText('Эфир · ')+platform.label,'live',false);
  for (const [prefix,label] of [['base',kText('Холст')],['output',kText('Запись')]]) {
    const w=Number(v[prefix+'cx']),h=Number(v[prefix+'cy']);
    if (!w && !h) continue;
    if (resolutions.includes(w+'x'+h)) {
      Object.assign(canvas.video,prefix==='base'?{width:w,height:h}:{outputWidth:w,outputHeight:h});
      canvas.summary.push(label+' '+w+' × '+h);
    } else skipped.push(label+kText(' · неподдерживаемое разрешение'));
    if (prefix==='output') {
      if (h<=platform.maxHeight && streamResolutions.some(([x,y])=>x===w&&y===h)) {
        Object.assign(live.stream,{width:w,height:h});
        live.summary.push(w+' × '+h);
      } else skipped.push(kText('Разрешение эфира'));
    }
  }
  const fps= v.fpstype==='2' ? Number(v.fpsnum)/Number(v.fpsden) :
    Number(v.fpstype==='1'?v.fpsint:v.fpscommon ?? v.fpsint);
  if (validFps(fps)) {
    Object.assign(canvas.video,{fps,fpsMode:frameRates.includes(fps)?'preset':'manual'});
    const label=Number(fps.toFixed(3))+' FPS';
    canvas.summary.push(label);
    if (streamFrameRates.includes(fps)) {live.stream.fps=fps;live.summary.push(label);}
    else skipped.push(kText('FPS эфира'));
  } else if (v.fpstype!==undefined) skipped.push(kText('Частота кадров'));
  const hz=Number(a.samplerate);
  if (sampleRates.includes(hz)) {
    sound.recording.sampleRate=live.stream.sampleRate=hz;
    sound.summary.push(hz+kText(' Гц'));live.summary.push(hz+kText(' Гц'));
  } else if (a.samplerate) skipped.push(kText('Частота звука'));
  if (['mono','stereo'].includes(a.channelsetup)) {
    sound.recording.channels=a.channelsetup==='mono'?1:2;
    sound.summary.push(sound.recording.channels===1?kText('Моно'):kText('Стерео'));
  } else if (a.channelsetup) skipped.push(kText('Многоканальный звук'));
  const rate=Number(advanced?o.track1bitrate:o.abitrate);
  if (audioRates.includes(rate)) {
    Object.assign(sound.recording,{audioRate:rate,audioRateMode:'manual'});
    sound.summary.push('AAC '+rate+kText(' кбит/с'));
    if (rate<=(platform.maxAudio ?? 320) && (!advanced || !o.trackindex || o.trackindex==='1')) {
      live.stream.audioRate=rate; live.summary.push('AAC '+rate+kText(' кбит/с'));
    } else skipped.push(kText('Битрейт аудио эфира'));
  } else if (rate) skipped.push(kText('Битрейт аудио'));
  const format=o.recformat2 || o.recformat;
  if (Object.hasOwn(formats,format)) {files.recording.format=format;files.summary.push(formats[format].label);}
  else if (format) skipped.push(kText('Контейнер записи'));
  const replay=Number(o.recrbtime);
  if (replayDurations.includes(replay)) {
    files.recording.replaySeconds=replay;files.summary.push(kText('Повтор ')+replay+kText(' с'));
  } else if (replay) skipped.push(kText('Длина повтора'));
  const shared=advanced ? o.recencoder==='none' : o.recquality==='stream';
  const streamId=encoder(advanced?o.encoder:o.streamencoder);
  const recId=shared ? streamId : encoder(o.recencoder);
  if (recId) {
    files.recording.encoder=recId;
    files.summary.push(encoderNames[recId]);
    const settings=shared ? stream : record;
    const mode=String(settings.rate_control || '').toLowerCase();
    const level=Number(settings[mode]);
    if (modesFor(recId).includes(mode) && (!['crf','cqp'].includes(mode) ||
      (Number.isInteger(level)&&level>=1&&level<=qualityLimit(recId)))) {
      files.recording.rateControl=mode;
      if (['crf','cqp'].includes(mode)) files.recording.quality=level;
      files.summary.push(mode.toUpperCase()+(files.recording.quality?' '+level:''));
    } else if (mode) skipped.push(kText('Режим качества записи'));
  } else if (o.recencoder) skipped.push(kText('Кодировщик записи'));
  const recRate=Number(shared ? (advanced?stream.bitrate:o.vbitrate) : record.bitrate);
  if ((shared&&!advanced || ['vbr','cbr'].includes(files.recording.rateControl)) && Number.isInteger(recRate) && recRate>=500 && recRate<=400000) {
    Object.assign(files.video,{bitrate:recRate,rateMode:'manual'});
    files.summary.push(recRate+kText(' кбит/с'));
    if (shared&&!advanced) files.recording.rateControl='cbr';
  }
  if (Object.hasOwn(streamEncoders,streamId)) {
    live.stream.encoder=streamId;live.summary.push(streamEncoders[streamId]);
  } else if (o.encoder || o.streamencoder) skipped.push(kText('Кодировщик эфира'));
  const kbps=Number(advanced?stream.bitrate:o.vbitrate);
  if (Number.isInteger(kbps)&&kbps>=500&&kbps<=platform.cap) {
    live.stream.bitrate=kbps;live.summary.push(kbps+kText(' кбит/с'));
  } else if (kbps) skipped.push(kText('Битрейт эфира вне диапазона ')+platform.label);
  return {groups:groups.filter(g=>g.summary.length),skipped};
}

export function applyImport(groups, video, recording, profile) {
  for (const item of groups) if (item.selected) {
    Object.assign(video,item.video);
    Object.assign(recording,item.recording);
    Object.assign(profile,item.stream);
  }
  if (!modesFor(recording.encoder).includes(recording.rateControl)) recording.rateControl='vbr';
  if(recording.quality>qualityLimit(recording.encoder)) recording.quality=22;
}

export function profileImporter(video, output, streaming, {node,button,note,choose,check}) {
  const box=node('section','profile-import');
  const preview=node('div','profile-preview');
  const status=note('');
  status.setAttribute('role','status');
  const scan=button(kText('Перенос настроек'),()=>load(false));
  const manual=button(kText('Выбрать INI…'),()=>load(true));
  const row=node('div','profile-import-row');
  row.append(scan,manual);
  box.append(node('h4','',kText('OBS Studio и Streamlabs Desktop')),row,status,preview);
  let profiles=[];
  async function load(pick) {
    scan.disabled=manual.disabled=true;
    status.textContent=kText('Проверяю профили…');
    try {
      const found=await window.kadrDesktop.importProfiles(pick);
      status.textContent='';
      if(pick && !found.length) return;
      profiles=pick ? [...found,...profiles] : found;
      preview.replaceChildren();
      if (!profiles.length) {
        status.textContent=kText('Профили не найдены. Можно указать basic.ini вручную.');
        return;
      }
      const list=choose(profiles.map((p,i)=>[i,p.label]),0,show);
      list.setAttribute('aria-label',kText('Профиль для переноса'));
      const fields=node('div','profile-fields');
      preview.append(list,fields);
      show(0);
      function show(index) {
        const {groups,skipped}=importPlan(profiles[index],streaming.provider);
        fields.replaceChildren();
        const apply=button(kText('Перенести выбранное'),()=>{
          applyImport(groups,video,output,streaming.profiles[streaming.provider]);
          status.textContent=kText('Перенесено в черновик. Нажмите «ОК» для сохранения или «Отмена» для выхода без изменений.');
          preview.replaceChildren();
        });
        apply.className='primary';
        const update=()=>{apply.disabled=!groups.some(g=>g.selected);};
        for (const item of groups) {
          const label=check(item.title,item.selected,on=>{item.selected=on;update();});
          label.lastChild.append(node('small','',item.summary.join(' · ')));
          fields.append(label);
        }
        if (skipped.length) fields.append(note(kText('Пропущено — ')+skipped.join(', ')+'.'));
        fields.append(note(kText('Сцены, устройства, папки, горячие клавиши и данные входа останутся прежними. Проверьте кодировщик во вкладке «Вывод».')));
        if (groups.length) fields.append(apply);
        else fields.append(note(kText('Нет совместимых параметров.')));
        update();
      }
    } catch (error) {status.textContent=error.message;}
    finally {scan.disabled=manual.disabled=false;}
  }
  return box;
}
