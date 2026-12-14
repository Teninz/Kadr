import { kText, kFmt } from './i18n.js';
import { audioProperties, transformProperties } from './source-config.js';
import { groupFields } from './layer-edits.js';
import { readDrawingLayers } from './drawing.js';
import { readEncoding } from './record-encoders.js';

export const MAX_OUTPUTS = 5;
export const MAX_TRACKS = 6;
export const MAX_FPS = 600;
export const MIN_VIDEO_RATE = 500;
export const MAX_VIDEO_RATE = 400000;
export const validFps = fps => Number.isFinite(fps) && fps >= 1 && fps <= MAX_FPS;
export const defaultBackground = '#000000';
export const validBackground = value => typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value);

export function captureFps(video, outputs, canvases=[], defaults={}) {
  const requested=defaults.priority==='game' ? Math.min(video.fps,30) : video.fps;
  const pixels = (video.outputWidth || video.width) * (video.outputHeight || video.height);
  // Bound the workload sent to MediaRecorder. Excess input can truncate video at stop instead of merely dropping frames.
  const limit = Math.max(1, Math.floor(500_000_000 / (pixels * Math.max(1, outputs))));
  const direct = outputs>0 && canvases.length===outputs &&
    canvases.every(item=>(item.encoding?.encoder || item.encoder || defaults.encoder)==='gpu_h264');
  if (direct && pixels<=1920*1080) return Math.min(requested,Math.max(60,limit));
  return Math.min(requested, limit);
}

export const formats = {
  mkv: { label: 'Matroska Video (.mkv)', extension: 'mkv', muxer: 'matroska' },
  hybrid_mp4: { label: 'Hybrid MP4 (.mp4)', extension: 'mp4', muxer: 'mp4', flags: '+frag_keyframe+hybrid_fragmented' },
  hybrid_mov: { label: 'Hybrid MOV (.mov)', extension: 'mov', muxer: 'mov', flags: '+frag_keyframe+hybrid_fragmented' },
  mp4: { label: 'MPEG-4 (.mp4)', extension: 'mp4', muxer: 'mp4', flags: '+faststart' },
  mov: { label: 'QuickTime (.mov)', extension: 'mov', muxer: 'mov', flags: '+faststart' },
  fragmented_mp4: { label: 'Fragmented MP4 (.mp4)', extension: 'mp4', muxer: 'mp4', flags: '+frag_keyframe+empty_moov+default_base_moof' },
  fragmented_mov: { label: 'Fragmented MOV (.mov)', extension: 'mov', muxer: 'mov', flags: '+frag_keyframe+empty_moov+default_base_moof' },
  mpegts: { label: 'MPEG-TS (.ts)', extension: 'ts', muxer: 'mpegts' },
  flv: { label: 'Flash Video (.flv)', extension: 'flv', muxer: 'flv', maxTracks: 1 },
  hls: { label: 'HLS (.m3u8 + .ts)', extension: 'm3u8', muxer: 'hls' },
};

export const audioRates = [96, 128, 160, 192, 256, 320];
export const sampleRates = [44100, 48000];
export const replayDurations = [10, 15, 20, 30, 45, 60, 90];
export const frameRates = [24, 25, 30, 50, 60, 90, 100, 120, 144, 165, 240];
export const resolutions = ['640x360', '854x480', '960x540', '1024x576', '1280x720', '1600x900', '1920x1080',
  '2048x1152', '2560x1440', '2880x1620', '3200x1800', '3840x2160'];

function readDefaultAudio(raw) {
  const saved = Array.isArray(raw) ? raw.slice(0, 2) : [];
  return [
    { id: 'default-desktop', name: kText('Звук рабочего стола'), type: 'system', kind: 'desktop' },
    { id: 'default-microphone', name: kText('Микрофон'), type: 'microphone', kind: 'microphone' },
  ].map(source => {
    const state = saved.find(item => item?.id === source.id);
    return {
      ...source, global: true, visible: state?.visible !== false, ...audioProperties(state),
    };
  });
}
export const defaultOutput = () => ({
  ...readEncoding(null, true),
  id: crypto.randomUUID(), name: kText('Сцена'), kind: 'program', sceneId: '', sourceIds: [], fill: false, enabled: true, layout: [], background: defaultBackground,
  recordDrawings: false,
  format: '', audioMode: 'mix', tracks: [{ name: kText('Общий звук'), sourceIds: [] }],
});

export function readOutput(raw, index = 0) {
  const text = (value, fallback) => typeof value === 'string' ? value.slice(0, 96) : fallback;
  const ids = values => Array.isArray(values)
    ? [...new Set(values.filter(value => typeof value === 'string' && /^[\w-]{1,80}$/.test(value)))].slice(0, 100)
    : [];
  const sourceIds = ids(raw?.sourceIds);
  const drawings = readDrawingLayers(raw?.drawings);
  const known = new Set(sourceIds);
  const layout = [];
  const seen = new Set();
  for (const layer of Array.isArray(raw?.layout) ? raw.layout.slice(0, 100) : []) {
    if (!known.has(layer?.id) || seen.has(layer.id)) continue;
    seen.add(layer.id);
    layout.push({ id: layer.id, ...transformProperties(layer), ...groupFields(layer), visible: layer.visible !== false, locked: layer.locked === true });
  }
  return {
    id: ids([raw?.id])[0] ?? crypto.randomUUID(),
    name: text(raw?.name, kFmt`Запись ${index + 1}`),
    kind: raw?.kind === 'layers' ? 'layers' : 'program',
    sceneId: ids([raw?.sceneId])[0] ?? '',
    sourceIds, layout, enabled: raw?.enabled !== false, removedAudio: raw?.removedAudio === true,
    drawings, recordDrawings: typeof raw?.recordDrawings === 'boolean' ? raw.recordDrawings : drawings.some(layer => layer.strokes.length > 0),
    background: validBackground(raw?.background) ? raw.background.toLowerCase() : defaultBackground,
    fill: raw?.fill === true,
    format: Object.hasOwn(formats, raw?.format) ? raw.format : '',
    ...readEncoding(raw, true),
    audioMode: ['mix', 'tracks', 'off'].includes(raw?.audioMode) ? raw.audioMode : 'mix',
    tracks: Array.isArray(raw?.tracks) ? raw.tracks.slice(0, MAX_TRACKS).map((track, trackIndex) => ({
      name: text(track?.name, kFmt`Дорожка ${trackIndex + 1}`), sourceIds: ids(track?.sourceIds),
    })) : [{ name: kText('Общий звук'), sourceIds: [] }],
  };
}

function readOutputs(raw) {
  const ids = new Set();
  return (Array.isArray(raw) ? raw : []).map((data, index) => {
    const output = readOutput(data, index);
    if (ids.has(output.id)) output.id = crypto.randomUUID();
    ids.add(output.id);
    return output;
  });
}

export function enabledOutputs(recording) {
  if (recording.mode === 'parallel') return recording.outputs.filter(output => output.enabled !== false);
  return recording.mainEnabled === false ? [] : [defaultOutput()];
}

export function readPresets(raw) {
  return Array.isArray(raw) ? raw.slice(0, 30).map(preset => ({
    name: typeof preset?.name === 'string' ? preset.name.trim().slice(0, 96) : '',
    outputs: readOutputs(preset?.outputs),
  })).filter(preset => preset.name && preset.outputs.length) : [];
}

export function readRecording(raw) {
  return {
    mode: raw?.mode === 'parallel' ? 'parallel' : 'standard',
    mainEnabled: raw?.mainEnabled !== false,
    directory: typeof raw?.directory === 'string' ? raw.directory.trim().slice(0, 1000) : '',
    format: Object.hasOwn(formats, raw?.format) ? raw.format : 'mkv',
    ...readEncoding(raw),
    audioRate: audioRates.includes(raw?.audioRate) ? raw.audioRate : 160,
    audioRateMode: raw?.audioRateMode === 'manual' || (raw?.audioRateMode === undefined && audioRates.includes(raw?.audioRate)) ? 'manual' : 'auto',
    sampleRate: sampleRates.includes(raw?.sampleRate) ? raw.sampleRate : 48000,
    channels: raw?.channels === 1 ? 1 : 2,
    defaultAudio: readDefaultAudio(raw?.defaultAudio),
    showLoad: raw?.showLoad !== false,
    d3d11: raw?.d3d11 === true,
    priority: ['game','record','stream'].includes(raw?.priority) ? raw.priority : 'stream',
    prewarm: raw?.prewarm !== false,
    replaySeconds: replayDurations.includes(raw?.replaySeconds) ? raw.replaySeconds : 30,
    theme: raw?.theme === 'light' ? 'light' : 'dark',
    outputs: Array.isArray(raw?.outputs) ? readOutputs(raw.outputs) : [defaultOutput()],
    presets: readPresets(raw?.presets),
    globalKeys: Array.isArray(raw?.globalKeys) ? [...new Set(raw.globalKeys.filter(id => typeof id === 'string' && raw?.hotkeys?.[id]))] : [],
    hotkeys: Object.fromEntries(Object.entries(raw?.hotkeys ?? {}).slice(0, 10000)
      .filter(([action, key]) => /^[\w:.-]{1,200}$/.test(action) && typeof key === 'string' && /^[\w+]{1,80}$/.test(key))),
  };
}
