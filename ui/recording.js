import { formats } from './recording-config.js';

let configuration;
export function engineConfig() {
  configuration ??= fetch('/api/config').then(async response => {
    if (!response.ok) throw Error('Локальный сервер записи недоступен.');
    return response.json();
  }).catch(error => { configuration = undefined; throw error; });
  return configuration;
}

export async function recordingApi(path, { body, json } = {}) {
  const config = await engineConfig();
  const headers = { 'X-Workbench-Token': config.token };
  if (json !== undefined) {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(json);
  }
  const response = await fetch(`/api/${path}`, { method: body === undefined ? 'GET' : 'POST', headers, body });
  const result = await response.json();
  if (!response.ok) throw Error(result.error);
  return result;
}

function videoProfile() {
  const choices = [
    ['video/x-matroska;codecs=avc1', 'h264'],
    ['video/mp4;codecs=avc1', 'h264'],
    ['video/webm;codecs=vp8', 'vp8'],
  ];
  const supported = choices.find(([mimeType]) => MediaRecorder.isTypeSupported(mimeType));
  if (!supported) throw Error('Браузер не поддерживает видео для записи.');
  return supported;
}

export function prepareStream(recorder, route, codec, onError, {
  maxBuffered = 96 * 1024 * 1024, chunkSize = 8 * 1024 * 1024,
  backlogMessage = 'Хранилище не успевает записывать фрагменты.', delayMs = 0,
} = {}) {
  const state = { recorder, codec, offset: 0, bytes: 0, failure: undefined };
  let wake;
  let discarded = false;
  state.discard = () => { discarded = true; wake?.(); };
  let queue = Promise.resolve();
  let sequence = 0;
  state.done = new Promise(resolve => recorder.addEventListener('stop', () => resolve(queue), { once: true }));
  const fail = error => {
    if (state.failure) return;
    state.failure = error;
    onError(error);
  };
  recorder.addEventListener('error', event => fail(event.error));
  recorder.addEventListener('dataavailable', ({ data }) => {
    if (!data.size || state.failure || discarded) return;
    const due = performance.now() + delayMs;
    state.bytes += data.size;
    if (state.bytes > maxBuffered) {
      fail(Error(backlogMessage));
      return;
    }
    queue = queue.then(async () => {
      if (state.failure || discarded) return;
      if (delayMs && performance.now() < due) {
        await new Promise(resolve => {
          const timer = setTimeout(resolve, Math.ceil(due - performance.now()));
          wake = () => { clearTimeout(timer); resolve(); };
        });
        wake = undefined;
      }
      if (discarded) return;
      for (let offset = 0; offset < data.size; offset += chunkSize) {
        if (discarded) return;
        await recordingApi(`${route}/${sequence++}`, { body: data.slice(offset, offset + chunkSize, data.type) });
      }
    }).catch(fail).finally(() => {
      state.bytes -= data.size;
    });
  });
  return state;
}

class CaptureOutput {
  constructor(media, plan, settings, route, onError) {
    this.plan = plan;
    this.mixers = [];
    this.streams = [];
    try {
      const [mimeType, codec] = videoProfile();
      this.video = plan.canvas.captureStream(settings.fps).getVideoTracks()[0];
      const video = new MediaRecorder(new MediaStream([this.video]), { mimeType, videoBitsPerSecond: settings.bitrate * 1000 });
      this.streams.push(prepareStream(video, `${route}/0`, codec, onError));
      for (const [index, track] of plan.tracks.entries()) {
        const mix = media.recordingMix(track.resolveSources);
        this.mixers.push(mix);
        const audio = new MediaRecorder(new MediaStream([mix.track]), { mimeType: 'audio/webm;codecs=opus', audioBitsPerSecond: settings.audioRate * 1000 });
        this.streams.push(prepareStream(audio, `${route}/${index + 1}`, 'opus', onError));
      }
    } catch (error) {
      this.dispose();
      throw error;
    }
  }

  frame() {
    this.plan.render?.();
    for (const mix of this.mixers) mix.update();
  }

  dispose() {
    this.video?.stop();
    for (const mix of this.mixers) mix.dispose();
  }
}

export class Recorder {
  phase = 'idle';
  switching = false;
  elapsed = 0;
  runningSince = null;
  #run;
  #current;
  #pendingSwitch;
  #saveQueue = Promise.resolve();
  #results = [];
  #errors = [];
  #complete;
  #frameSince = 0;
  #frames = 0;
  actualFps = null;

  constructor(onChange) {
    this.onChange = onChange;
  }

  setPhase(phase) {
    this.phase = phase;
    this.onChange();
  }

  async start(plans, media, settings, details) {
    this.setPhase('starting');
    this.elapsed = 0;
    this.#results = [];
    this.#errors = [];
    this.#saveQueue = Promise.resolve();
    let segment;
    try {
      this.#run = await recordingApi('runs', { json: { directory: settings.directory } });
      segment = await this.#prepare(plans, media, settings, details);
      this.runningSince = this.#begin(segment, false);
      this.#current = segment;
      this.#resetCadence();
      const completion = new Promise(resolve => { this.#complete = resolve; });
      this.setPhase('recording');
      return completion;
    } catch (error) {
      if (segment) await this.#discard(segment);
      if (this.#run) await recordingApi(`runs/${this.#run.id}/finish`, { json: {} }).catch(() => {});
      this.#run = undefined;
      this.runningSince = null;
      this.setPhase('idle');
      throw error;
    }
  }

  async #prepare(plans, media, settings, details) {
    if (plans.some(plan => plan.tracks.length)) await media.audio();
    for (const plan of plans) {
      if (plan.tracks.length > (formats[plan.format].maxTracks ?? 6)) {
        throw Error(`Для «${plan.name}» формат ${formats[plan.format].label} допускает только одну дорожку.`);
      }
    }
    const result = await recordingApi(`runs/${this.#run.id}/segments`, { json: {
      ...details, bitrate: settings.bitrate, audioRate: settings.audioRate, encoder: settings.encoder,
      sampleRate: settings.sampleRate, channels: settings.channels, fps: settings.fps,
      outputs: plans.map(plan => ({ name: plan.name, format: plan.format, trackNames: plan.tracks.map(track => track.name) })),
    } });
    const segment = { ...result, details, outputs: [], started: [], since: null, elapsed: 0 };
    const onError = error => {
      segment.error ??= error.message;
      if (segment === this.#current) this.stop();
    };
    try {
      for (const [index, plan] of plans.entries()) {
        segment.outputs.push(new CaptureOutput(media, plan, settings, `takes/${segment.id}/${index}`, onError));
      }
      return segment;
    } catch (error) {
      await this.#discard(segment);
      throw error;
    }
  }

  #begin(segment, paused) {
    for (const output of segment.outputs) output.frame();
    const boundary = performance.now();
    for (const stream of segment.outputs.flatMap(output => output.streams)) {
      stream.offset = performance.now() - boundary;
      stream.recorder.start(1000);
      segment.started.push(stream);
      if (paused) stream.recorder.pause();
    }
    segment.since = paused ? null : boundary;
    return boundary;
  }

  switchStage(plans, media, settings, details, onBoundary) {
    if (this.switching || !['recording', 'paused'].includes(this.phase)) return false;
    this.switching = true;
    this.onChange();
    this.#pendingSwitch = this.#switch(plans, media, settings, details, onBoundary).finally(() => {
      this.switching = false;
      this.#pendingSwitch = undefined;
      this.onChange();
    });
    return this.#pendingSwitch;
  }

  async #switch(plans, media, settings, details, onBoundary) {
    const candidate = await this.#prepare(plans, media, settings, details);
    let undo;
    try {
      if (!['recording', 'paused'].includes(this.phase)) {
        await this.#discard(candidate);
        return false;
      }
      undo = onBoundary?.();
      const boundary = this.#begin(candidate, this.phase === 'paused');
      const previous = this.#current;
      this.#current = candidate;
      this.#saveSegment(previous, boundary);
      this.#resetCadence();
      return true;
    } catch (error) {
      undo?.();
      await this.#discard(candidate);
      throw error;
    }
  }

  async #drain(segment) {
    for (const stream of segment.started) if (stream.recorder.state !== 'inactive') stream.recorder.stop();
    try { await Promise.all(segment.started.map(stream => stream.done)); }
    finally { for (const output of segment.outputs) output.dispose(); }
  }

  async #discard(segment) {
    try { await this.#drain(segment); }
    finally { await recordingApi(`takes/${segment.id}/discard`, { json: {} }).catch(() => {}); }
  }

  #saveSegment(segment, boundary) {
    if (segment.since !== null) segment.elapsed += boundary - segment.since;
    // Stop capture and drain browser chunks at once. Serialize FFmpeg work while the next stage keeps recording.
    const drained = this.#drain(segment).then(() => null, error => error);
    this.#saveQueue = this.#saveQueue.then(async () => {
      try {
        const failure = await drained;
        if (failure) throw failure;
        if (!segment.elapsed && !segment.error) {
          await recordingApi(`takes/${segment.id}/discard`, { json: {} });
          return;
        }
        const result = await recordingApi(`takes/${segment.id}/finish`, { json: {
          activeMs: segment.elapsed,
          streams: segment.outputs.map(output => output.streams.map(({ offset, codec }) => ({ offset, codec }))),
        } });
        this.#results.push(...result.results);
        if (segment.error) this.#errors.push(segment.error);
      } catch (error) {
        const recovery = await recordingApi(`takes/${segment.id}/abandon`, { json: {} }).catch(() => null);
        for (const output of segment.outputs) this.#results.push({
          name: output.plan.name, scene: segment.details.scene.name, stage: segment.details.stage,
          index: segment.index, error: error.message, scratch: recovery?.scratch ?? segment.directory,
        });
      }
    });
  }

  frame() {
    for (const output of this.#current?.outputs ?? []) output.frame();
    if (this.phase !== 'recording') return;
    const now = performance.now();
    this.#frames++;
    if (now - this.#frameSince >= 2200) {
      this.actualFps = this.#frames * 1000 / (now - this.#frameSince);
      this.#frames = 0;
      this.#frameSince = now;
    }
  }

  #resetCadence() {
    this.actualFps = null;
    this.#frames = 0;
    this.#frameSince = performance.now();
  }

  togglePause() {
    if (this.switching || !this.#current) return;
    if (this.phase === 'recording') {
      for (const stream of this.#current.started) stream.recorder.pause();
      const now = performance.now();
      this.elapsed += now - this.runningSince;
      this.#current.elapsed += now - this.#current.since;
      this.runningSince = this.#current.since = null;
      this.setPhase('paused');
    } else if (this.phase === 'paused') {
      for (const stream of this.#current.started) stream.recorder.resume();
      this.runningSince = this.#current.since = performance.now();
      this.#resetCadence();
      this.setPhase('recording');
    }
  }

  stop() {
    if (!['recording', 'paused'].includes(this.phase)) return;
    const boundary = performance.now();
    if (this.runningSince !== null) this.elapsed += boundary - this.runningSince;
    this.runningSince = null;
    this.setPhase('saving');
    const segment = this.#current;
    this.#current = undefined;
    this.#saveSegment(segment, boundary);
    void this.#finish();
  }

  async #finish() {
    await this.#pendingSwitch?.catch(() => {});
    await this.#saveQueue;
    const { id, directory } = this.#run;
    await recordingApi(`runs/${id}/finish`, { json: {} }).catch(error => this.#errors.push(error.message));
    const result = { directory, results: this.#results, error: [...new Set(this.#errors)].join(' ') };
    this.#run = undefined;
    this.#resetCadence();
    this.setPhase('idle');
    this.#complete(result);
  }

  seconds() {
    const live = this.runningSince === null ? 0 : performance.now() - this.runningSince;
    return Math.floor((this.elapsed + live) / 1000);
  }
}
