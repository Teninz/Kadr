export function createMeter(scale, peak, previous) {
  return {
    scale, peak, track: scale.parentElement,
    value: previous?.value ?? 0, held: previous?.held ?? 0, until: previous?.until ?? 0,
    clipUntil: previous?.clipUntil ?? 0,
  };
}

export function startAudioMeters(channels, readLevels) {
  let previous;
  function frame(now) {
    requestAnimationFrame(frame);
    if (document.hidden || document.querySelector('.dock.mixer')?.hidden) return;
    const elapsed = Math.min(.1, (now - (previous ?? now)) / 1000);
    previous = now;
    for (const [source, meters] of channels) {
      const levels = readLevels(source);
      for (const [index, meter] of meters.entries()) {
        const value = levels[index] ?? 0;
        const old = meter.value;
        const response = value > old ? .055 : .20;
        const difference = value - old;
        meter.value = Math.abs(difference) < .002 ? value : old - difference * Math.expm1(-elapsed / response);
        if (value >= meter.held) {
          meter.held = value;
          meter.until = now + 850;
        } else if (now >= meter.until) {
          meter.held = Math.max(value, meter.held - elapsed * .8);
        }
        if (value >= 1) meter.clipUntil = now + 1200;
        meter.track.classList.toggle('clipping', now < meter.clipUntil);
        if (meter.value !== old || !meter.scale.style.clipPath) {
          meter.scale.style.clipPath = `inset(0 ${100 * (1 - meter.value)}% 0 0)`;
        }
        meter.peak.hidden = meter.held <= 0;
        if (!meter.peak.hidden) meter.peak.style.left = `min(calc(100% - 2px), ${meter.held * 100}%)`;
      }
    }
  }
  requestAnimationFrame(frame);
}
