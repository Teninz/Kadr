import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { encoderNames, encodingLabel, hardware, formatError, readEncoding } from './ui/record-encoders.js';
import { MAX_OUTPUTS, MAX_VIDEO_RATE, MIN_VIDEO_RATE, validFps, formats } from './ui/recording-config.js';

const run = promisify(execFile);

// The renderer only supplies a profile, never FFmpeg switches or executable names.
export function videoArgs(profile, fps, bitrate) {
  const {encoder:id, rateControl:mode, quality} = readEncoding(profile);
  if (id === 'auto' || id==='gpu_h264') throw Error('Требуется выбор кодировщика FFmpeg.');
  const args = ['-c:v', id, '-g', String(Math.max(1,Math.round(fps * 2)))];
  const device = id.split('_')[1];
  if (device === 'nvenc') args.push('-preset','p4','-rc',mode === 'cqp' ? 'constqp' : mode);
  if (device === 'amf') args.push('-quality','balanced','-rc',mode === 'vbr' ? 'vbr_peak' : mode);
  if (device === 'qsv') args.push('-preset','medium','-pix_fmt','nv12');
  if (id === 'libx264') args.push('-preset','veryfast','-threads:v','3','-pix_fmt','yuv420p');
  if (mode === 'crf') return [...args,'-crf',String(quality)];
  if (mode === 'cqp') {
    const qp = String(quality);
    if (device === 'amf') return [...args,'-qp_i',qp,'-qp_p',qp,...(id === 'hevc_amf' ? [] : ['-qp_b',qp])];
    return [...args,device === 'qsv' ? '-q:v' : '-qp',qp];
  }
  const rate = bitrate + 'k';
  const peak = mode === 'cbr' ? rate : Math.ceil(bitrate * 1.5) + 'k';
  args.push('-b:v',rate,'-maxrate',peak,'-bufsize',bitrate * 2 + 'k');
  if (mode === 'cbr') {
    args.push('-minrate',rate);
    if (id === 'libx264') args.push('-x264-params','nal-hrd=cbr');
  }
  return args;
}

export function checkedProfiles(data) {
  const {width,height,fps,bitrate,outputs} = data;
  if (!Array.isArray(outputs) || !outputs.length || outputs.length > MAX_OUTPUTS) throw Error('Включите от 1 до 5 холстов.');
  const profiles = outputs.map(out => {
    const profile = readEncoding(out);
    if (out.encoder != null && out.encoder !== profile.encoder) throw Error('Неизвестный кодировщик.');
    if (profile.encoder === 'auto') return null;
    if (out.rateControl !== profile.rateControl || (['cqp','crf'].includes(out.rateControl) && profile.quality !== out.quality))
      throw Error('Недопустимый режим или уровень качества.');
    if (!Object.hasOwn(formats,out.format)) throw Error('Проверьте формат файла.');
    const issue = formatError(profile.encoder,out.format);
    if (issue) throw Error(issue);
    return profile.encoder==='gpu_h264' ? null : profile;
  });
  if ((profiles.some(Boolean) || outputs.some(o=>o.encoder==='gpu_h264')) && (![width,height].every(x => Number.isInteger(x) && x >= 64 && x <= 3840 && x % 2 === 0)
    || width * height > 3840 * 2160 || !validFps(fps) || !Number.isInteger(bitrate) || bitrate < MIN_VIDEO_RATE || bitrate > MAX_VIDEO_RATE))
    throw Error('Проверьте размеры, FPS и битрейт записи.');
  return profiles;
}

const common = ['-hide_banner','-nostdin','-loglevel','error','-filter_threads','1'];
export async function testGroup(path, data, frames = 6) {
  const profiles = checkedProfiles(data).filter(Boolean);
  if (!profiles.length) return [];
  const {width,height,fps,bitrate} = data;
  // A single finite input keeps every encoder open simultaneously, including repeated device IDs.
  const source = 'testsrc2=size=' + width + 'x' + height + ':rate=' + fps + ',trim=end_frame=' + frames;
  const args = [...common,'-f','lavfi','-i',source];
  for (const profile of profiles) args.push('-map','0:v', ...videoArgs(profile,fps,bitrate),'-f','null','-');
  try {
    await run(path,args,{windowsHide:true,timeout:20000,maxBuffer:64000});
  } catch (error) {
    const cause = error.killed ? 'Превышено время проверки.' : error.stderr?.trim().split('\n')[0]?.slice(0,200);
    throw Error('Не удалось запустить ' + profiles.map(encodingLabel).join(', ') +
      '. Проверьте драйвер, разрешение и число одновременных записей. ' + (cause || ''));
  }
  return profiles.map(encodingLabel);
}

export async function detectHardware(path) {
  const found = [];
  for (const id of hardware) {
    const profile = { encoder:id, rateControl:'vbr', format:'mkv' };
    try {
      await testGroup(path,{width:1280,height:720,fps:30,bitrate:4500,outputs:[profile]},3);
      found.push(id);
    } catch { /* Missing driver, device, session or codec. */ }
  }
  return found;
}

const layouts = { I420:'yuv420p', NV12:'nv12', BGRA:'bgra', BGRX:'bgra', RGBA:'rgba', RGBX:'rgba', I420A:'yuva420p' };

// Write full raw frames, paced by the capture clock. No intermediate H.264 encode/decode.
export function rawWriter(path, target, profile, {width,height,fps,bitrate}) {
  let child, closed, pixelFormat, last, error, count = 0, repeated = 0, encoded = 0;
  let stderr = '';
  const label = encoderNames[profile.encoder];
  function start(format) {
    pixelFormat = format;
    child = spawn(path,[...common,'-n','-stats_period','0.25','-progress','pipe:1',
      '-f','rawvideo','-pixel_format',layouts[format],'-video_size',width+'x'+height,
      '-framerate',String(fps),'-i','pipe:0','-an',...videoArgs(profile,fps,bitrate),
      '-cluster_time_limit','1000','-flush_packets','1','-f','matroska',target],
      {windowsHide:true,stdio:['pipe','pipe','pipe']});
    child.stderr.on('data',data => { stderr = (stderr + data).slice(-2000); });
    child.stdout.on('data',data => {
      const match = /^frame=(\d+)/m.exec(String(data));
      if (match) encoded = Number(match[1]);
    });
    child.stdin.on('error',e => { error ??= e; });
    child.on('error',e => { error ??= e; });
    closed = new Promise(resolve => child.once('close',code => {
      if (code !== 0) error = Error(label + ' · ' + (stderr.trim().slice(0,300) || 'ошибка кодирования'));
      resolve();
    }));
  }
  async function push(frame) {
    if (error) throw error;
    if (child.stdin.destroyed) throw Error(label + ' · кодирование остановлено.');
    await new Promise((resolve,reject) => child.stdin.write(frame,e => e ? reject(e) : resolve()));
    count++;
  }
  async function pad(to) {
    if (to - count > Math.max(12, fps * 3)) throw Error(label + ' не успевает кодировать. Уменьшите FPS или разрешение.');
    while (last && count < to) { await push(last); repeated++; }
  }
  return {
    async frame(data, format, index) {
      if (!Object.hasOwn(layouts,format) || (pixelFormat && format !== pixelFormat) ||
        data.length !== width * height * (format === 'I420A' ? 2.5 : ['I420','NV12'].includes(format) ? 1.5 : 4) ||
        !Number.isSafeInteger(index) || index < count) throw Error('Неверный формат или номер кадра.');
      if (!child) start(format);
      if (!last) last = data;
      await pad(index);
      await push(data);
      last = data;
      return { encoded, repeated };
    },
    async finish(activeMs) {
      if (!child) throw Error('Не получены кадры для ' + label + '.');
      try {
        await pad(Math.max(1, Math.round(activeMs * fps / 1000)));
      } finally {
        last = null;
        child.stdin.end();
        const timer = setTimeout(() => child.kill(),30000);
        await closed;
        clearTimeout(timer);
      }
      if (error) throw error;
      const stats = {encoder:profile.encoder, frames:count, repeated};
      if (encoded === count) stats.durationMs = count * 1000 / fps;
      return stats;
    },
    async cancel() {
      last = null;
      if (child && child.exitCode === null) child.kill();
      await closed;
    },
  };
}
