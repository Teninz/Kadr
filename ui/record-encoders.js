import { kText } from './i18n.js';
const devices = { nvenc:'NVIDIA NVENC', qsv:'Intel Quick Sync', amf:'AMD AMF' };
const codecs = { h264:'H.264', hevc:'HEVC (H.265)', av1:'AV1' };
export const hardware = Object.keys(devices).flatMap(device => Object.keys(codecs).map(codec => codec + '_' + device));
export const encoderNames = {
  auto:kText('Совместимый · Chromium / x264'),
  gpu_h264:kText('GPU · H.264 с холста'),
  ...Object.fromEntries(hardware.map(id => {
    const [codec, device] = id.split('_');
    return [id, devices[device] + ' · ' + codecs[codec]];
  })),
  libx264:kText('Процессор · x264 (H.264)'),
};
export const rateModes = {
  vbr:kText('VBR · переменный битрейт'), cbr:kText('CBR · постоянный битрейт'),
  cqp:kText('CQP · постоянный квантователь'), crf:kText('CRF · постоянное качество'),
};
export function modesFor(id) {
  if (id==='gpu_h264') return ['vbr','cbr'];
  return id === 'libx264' ? ['vbr','cbr','crf','cqp'] : ['vbr','cbr','cqp'];
}
export function qualityLimit(id) {
  return id === 'av1_amf' || id === 'av1_nvenc' ? 255 : 51;
}
export function readEncoding(raw, inherited = false) {
  const encoder = Object.hasOwn(encoderNames, raw?.encoder) && typeof raw.encoder === 'string'
    ? raw.encoder : inherited ? '' : 'auto';
  const rateControl = modesFor(encoder).includes(raw?.rateControl) ? raw.rateControl : 'vbr';
  const max = qualityLimit(encoder);
  const quality = Number.isInteger(raw?.quality) && raw.quality >= 1 && raw.quality <= max ? raw.quality : max === 255 ? 96 : 22;
  return { encoder, rateControl, quality };
}

export function encodingFor(output, defaults) {
  return readEncoding(output.encoder ? output : defaults);
}

export function encodingLabel(profile) {
  const {encoder,rateControl,quality} = profile;
  if (encoder === 'auto') return encoderNames.auto;
  return encoderNames[encoder] + ' · ' + rateControl.toUpperCase() +
    (['crf','cqp'].includes(rateControl) ? ' ' + quality : '');
}
export function formatError(encoder, format) {
  if (encoder.startsWith('av1_') && !['mkv','mp4','fragmented_mp4','hybrid_mp4'].includes(format))
    return kText('Для AV1 выберите MKV или MP4.');
  if (encoder.startsWith('hevc_') && format === 'flv') return kText('Для HEVC выберите MKV, MP4, MOV, MPEG-TS или HLS.');
  return '';
}
