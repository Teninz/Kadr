// Unknown sources may produce frames asynchronously. Only freeze layers whose
// pixels are fully controlled by the editor, including plain text and colors.
const audio = new Set(['microphone', 'system', 'application']);
export function liveScene(scene) {
  return scene?.sources.some(source => source.visible && !audio.has(source.type) &&
    (source.type !== 'color' && source.type !== 'text' || source.obsVideo?.some(filter => filter.enabled))) ?? false;
}

export function loopFrequency({ visible, moving, captureRate, recording, streamRate }) {
  const preview = visible && moving ? Math.min(60, captureRate) : 0;
  return Math.max(preview, recording ? captureRate : 0, streamRate);
}

// Align GPU-only recording with its own segment clock. Schedule within
// the first quarter of the encoder's acceptance window so that a late
// Windows wakeup can still land in the intended slot. Never spin-wait.
export function firstDeadline(now, interval, epoch) {
  if (epoch == null) return now + interval;
  const slot = Math.max(1, Math.round((now - epoch) / interval));
  return epoch + slot * interval - Math.min(4, interval * .25);
}

// Use elapsed time rather than frame counts for the preview and composition
// counters. An idle canvas has no timer, so old samples expire on read.
export function renderCounters() {
  let since, previews = 0, composites = 0, last;
  function roll(now) {
    if (since === undefined) since = now;
    const duration = now - since;
    if (duration < 1000) return;
    last = duration > 2500 ? undefined : {
      preview: Math.round(previews * 1000 / duration),
      composition: Math.round(composites * 1000 / duration),
    };
    previews = composites = 0;
    since = now;
  }
  return {
    tick(now, preview, composition) {
      roll(now);
      if (preview) previews++;
      if (composition) composites++;
    },
    read(now) {
      roll(now);
      return last ?? { preview: 0, composition: 0 };
    },
  };
}
