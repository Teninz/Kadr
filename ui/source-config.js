export const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
const number = (value, fallback) => Number.isFinite(value) ? value : fallback;

export function readObsStack(chain) {
  const result = [];
  if (!Array.isArray(chain)) return result;
  for (const entry of chain.slice(0, 8)) {
    if (![entry?.plugin,entry?.id].every(id => typeof id === 'string' && /^[a-zA-Z0-9._-]{1,160}$/.test(id))) continue;
    const settings = entry.settings ?? '{}';
    if (typeof settings !== 'string' || settings.length > 128000) continue;
    try {
      const obj = JSON.parse(settings);
      if (!obj || typeof obj !== 'object' || Array.isArray(obj)) continue;
    } catch { continue; }
      const control = typeof entry.controlId === 'string' && /^[\w-]{1,64}$/.test(entry.controlId)
        ? {controlId:entry.controlId} : {};
      result.push({plugin:entry.plugin,id:entry.id,label:String(entry.label || entry.id).slice(0,160),enabled:entry.enabled !== false,settings,...control});
  }
  return result;
}

export function audioProperties(source) {
  return {
    sendLive: source?.sendLive !== false, sendVod: source?.sendVod !== false,
    listen: source?.listen === true && source?.type !== 'system',
    volume: clamp(number(source?.volume, 1), 0, 10), muted: source?.muted === true,
    balance: clamp(number(source?.balance, 0), -1, 1), mono: source?.mono === true,
    syncOffset: clamp(number(source?.syncOffset, 0), 0, 5000),
    audioFilters: readAudioFilters(source?.audioFilters),
    obsAudio: readObsStack(source?.obsAudio),
  };
}

export function readAudioFilters(raw) {
  return {
    highpass: clamp(number(raw?.highpass, 0), 0, 300), lowpass: clamp(number(raw?.lowpass, 0), 0, 20000),
    bass: clamp(number(raw?.bass, 0), -18, 18), middle: clamp(number(raw?.middle, 0), -18, 18),
    treble: clamp(number(raw?.treble, 0), -18, 18),
    gate: raw?.gate === true, gateDb: clamp(number(raw?.gateDb, -45), -80, -15),
    suppression: clamp(number(raw?.suppression, 0), 0, 24),
    compressor: raw?.compressor === true, threshold: clamp(number(raw?.threshold, -18), -60, 0),
    ratio: clamp(number(raw?.ratio, 3), 1, 20),
    limiter: raw?.limiter === true, ceiling: clamp(number(raw?.ceiling, -1), -24, 0),
  };
}

export const toDecibels = volume => volume > 0 ? Math.max(-60, 20 * Math.log10(volume)) : -60;
export const fromDecibels = db => db <= -60 ? 0 : 10 ** (db / 20);

export function transformProperties(source) {
  const left = clamp(number(source?.crop?.left, 0), 0, 0.98);
  const top = clamp(number(source?.crop?.top, 0), 0, 0.98);
  return {
    x: clamp(number(source?.x, 0), -2, 2), y: clamp(number(source?.y, 0), -2, 2),
    w: clamp(number(source?.w, 1), 0.02, 3), h: clamp(number(source?.h, 1), 0.02, 3),
    rotation: number(source?.rotation, 0) % 360, stretch: source?.stretch === true,
    flipX: source?.flipX === true, flipY: source?.flipY === true,
    crop: {
      left, top, right: clamp(number(source?.crop?.right, 0), 0, 0.98 - left),
      bottom: clamp(number(source?.crop?.bottom, 0), 0, 0.98 - top),
    },
  };
}

export function visualFilters(source) {
  return {
    opacity: clamp(number(source?.opacity, 1), 0, 1),
    brightness: clamp(number(source?.brightness, 1), 0, 2),
    contrast: clamp(number(source?.contrast, 1), 0, 2),
    saturation: clamp(number(source?.saturation, 1), 0, 2),
    hue: clamp(number(source?.hue, 0), -180, 180), blur: clamp(number(source?.blur, 0), 0, 30),
    grayscale: clamp(number(source?.grayscale, 0), 0, 1), sepia: clamp(number(source?.sepia, 0), 0, 1),
    invert: clamp(number(source?.invert, 0), 0, 1),
    key: source?.key === true,
    keyColor: /^#[0-9a-f]{6}$/i.test(source?.keyColor ?? '') ? source.keyColor : '#00ff00',
    keyTolerance: clamp(number(source?.keyTolerance, .15), .01, .65),
    keySmoothness: clamp(number(source?.keySmoothness, .10), .005, .5),
    keySpill: clamp(number(source?.keySpill, .55), 0, 1),
  };
}
