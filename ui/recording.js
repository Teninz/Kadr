import { kText, kFmt } from './i18n.js';
import { formats } from './recording-config.js';
import { encodingLabel } from './record-encoders.js';
import { GpuRecorder, prepareGpuGroup } from './gpu-recording.js';
import { renderBatch } from './render-batch.js';
import { RecordingInputs } from './fast-input.js';

let configuration;
export function engineConfig() {
  configuration ??= fetch('/api/config').then(async response => {
    if (!response.ok) throw Error(kText('Локальный сервер записи недоступен.'));
    return response.json();
  }).catch(error => { configuration = undefined; throw error; });
  return configuration;
}

export async function recordingApi(path, { body, json, frame, signal } = {}) {
  const config = await engineConfig();
  const headers = { 'X-Workbench-Token': config.token };
  if (frame) {
    headers['X-Pixel-Format'] = frame.format;
    headers['X-Frame-Index'] = String(frame.index);
  }
  if (json !== undefined) {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(json);
  }
  const response = await fetch(`/api/${path}`, { method: body === undefined ? 'GET' : 'POST', headers, body, signal });
  const result = await response.json();
  if (!response.ok) throw Object.assign(Error(kText(result.error)), { status: response.status, original: result.error });
  return result;
}

function videoProfile() {
  const choices = [
    ['video/x-matroska;codecs=avc1', 'h264'],
    ['video/mp4;codecs=avc1', 'h264'],
    ['video/webm;codecs=vp8', 'vp8'],
  ];
  const supported = choices.find(([mimeType]) => MediaRecorder.isTypeSupported(mimeType));
  if (!supported) throw Error(kText('Браузер не поддерживает видео для записи.'));
  return supported;
}

export function prepareStream(recorder, route, codec, onError, {
  maxBuffered = 96 * 1024 * 1024, chunkSize = 8 * 1024 * 1024,
  backlogMessage = kText('Хранилище не успевает записывать фрагменты.'), delayMs = 0,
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
  // If the encoder stops, still persist completed AVC packets already in
  // flight. Storage failures below must abort the queue to preserve ordering.
  recorder.addEventListener('error', event => {
    if (recorder instanceof GpuRecorder) onError(event.error);
    else fail(event.error);
  });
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

function videoPort(route) {
  const {port1,port2} = new MessageChannel();
  const replies = [];
  port1.onmessage = ({data}) => replies.shift()?.(data);
  window.postMessage({type:'kadr:video-port',route},location.origin,[port2]);
  return {
    send(buffer,frame) {
      return new Promise(resolve => {
        const timer = setTimeout(() => resolve({error:kText('Нет ответа от кодировщика.')}),10000);
        replies.push(response => { clearTimeout(timer); resolve(response); });
        port1.postMessage({...frame,buffer});
      });
    },
    close() { port1.close(); },
  };
}

// Bound frames in flight and keep only the newest frame in the processor.
// The server fills skipped frame slots using the previous image, preserving audio sync.
function rawStream(track, route, settings, plan, onError) {
  const reader = new MediaStreamTrackProcessor({track,maxBufferSize:1}).readable.getReader();
  let since, elapsed = 0, sequence = 0, previous = -1;
  const state = {codec:'raw',offset:0,encoded:0,repeated:0};
  async function pump() {
    const port = window.kadrDesktop ? videoPort(route) : null;
    const pending = [];
    async function acknowledge() {
      const progress = await pending.shift();
      if (progress.error) throw Error(kText(progress.error));
      state.encoded = progress.encoded;
      state.repeated = progress.repeated;
    }
    try {
      while (recorder.state !== 'inactive') {
        const {value:frame,done} = await reader.read();
        if (done) {
          if (recorder.state !== 'inactive') throw Error(kText('Холст перестал передавать кадры.'));
          break;
        }
        try {
          if (recorder.state !== 'recording') continue;
          const position = (elapsed + performance.now() - since) * settings.fps / 1000;
          // Allow sub-frame scheduler jitter without alternating skips and duplicates.
          const index = Math.abs(position - previous - 1) < 0.9 ? previous + 1 : Math.floor(position);
          if (index <= previous) continue;
          if (frame.displayWidth !== plan.canvas.width || frame.displayHeight !== plan.canvas.height || !frame.format)
            throw Error(kText('Неподдерживаемый размер или формат кадра.'));
          const frameBytes = frame.allocationSize();
          const buffer = new Uint8Array(frameBytes);
          await frame.copyTo(buffer);
          const format = frame.format;
          frame.close();
          if (port) pending.push(port.send(buffer,{format,index}));
          else pending.push(recordingApi(route + '/' + sequence++, {body:buffer,frame:{format,index}}));
          // A cold GPU context can take several frame intervals to open. Allow up
          // to 20 frames / 48 MiB for startup, then drain to three in flight.
          const capacity = index < settings.fps && !state.encoded
            ? Math.min(20,Math.max(3,Math.floor(48 * 1024 * 1024 / frameBytes))) : 3;
          while (pending.length >= (port ? capacity : 1)) await acknowledge();
          previous = index;
        } finally { frame.close(); }
      }
      while (pending.length) await acknowledge();
    } catch (error) {
      await Promise.allSettled(pending);
      state.failure = error;
      onError(Error(plan.name + ' · ' + error.message));
    } finally { port?.close(); }
  }
  const recorder = state.recorder = {
    state:'inactive',
    start() { since = performance.now(); this.state = 'recording'; state.done = pump(); },
    pause() { elapsed += performance.now() - since; this.state = 'paused'; },
    resume() { since = performance.now(); this.state = 'recording'; },
    stop() { this.state = 'inactive'; void reader.cancel().catch(() => {}); },
  };
  return state;
}

class CaptureOutput {
  constructor(media, plan, settings, route, onError, gpu) {
    this.plan = plan;
    this.mixers = [];
    this.streams = [];
    try {
      this.gpu = gpu;
      this.direct = !gpu && plan.encoding && plan.encoding.encoder !== 'auto';
      if (!gpu) this.video = plan.canvas.captureStream(this.direct ? 0 : settings.fps).getVideoTracks()[0];
      if (gpu) {
        this.streams.push(prepareStream(gpu,route+'/0','h264',onError));
      } else if (this.direct) {
        this.streams.push(rawStream(this.video,route + '/0',settings,plan,onError));
      } else {
        const [mimeType, codec] = videoProfile();
        const video = new MediaRecorder(new MediaStream([this.video]), { mimeType, videoBitsPerSecond: settings.bitrate * 1000 });
        this.streams.push(prepareStream(video, route + '/0', codec, onError));
      }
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

  frame(now) {
    if (this.gpu) this.gpu.capture(this.plan,now,this.plan.videoKey?.());
    else this.plan.render?.();
    if (this.direct) this.video.requestFrame();
    for (const mix of this.mixers) mix.update();
  }

  dispose() {
    this.gpu?.close();
    this.video?.stop();
    for (const mix of this.mixers) mix.dispose();
  }
}

// Measure the render loop separately from encoder drops and repeated frames.
// Times are relative to the file, so a pause never counts as a stall.
export function sampleCadence(segment, now) {
  if (segment.since == null) return;
  const at = segment.elapsed + now - segment.since;
  const previous = segment.lastRender ?? segment.elapsed;
  const gap = at - previous;
  if (gap > (segment.longestGap?.ms ?? 0)) segment.longestGap = { at: previous, ms: gap };
  segment.lastRender = at;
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
  #warm = [];
  #retain = false;
  #generation = 0;
  actualFps = null;
  loopFps = null;

  inputRates() {
    return this.#current?.inputs?.rates(performance.now()) ?? [];
  }
  get targetFps(){return this.#current?.targetFps ?? 0;}

  constructor(onChange) {
    this.onChange = onChange;
  }

  get readyEncoders() { return this.#warm.length; }
  releaseWarm() {
    this.#generation++;
    this.#retain=false;
    for (const gpu of this.#warm) gpu.close();
    this.#warm=[];
  }

  // Only test black frames. No run, filesystem, media devices or timers
  // are opened until the user actually starts recording.
  async prime({settings,plans}) {
    if (this.phase!=='idle') return;
    this.releaseWarm();
    this.#retain=true;
    const generation=this.#generation;
    const data={...settings,width:plans[0].canvas.width,height:plans[0].canvas.height};
    const group=await prepareGpuGroup(data,plans.map(p=>p.encoding),[],plans.map(p=>p.videoKey?.()));
    for (const gpu of group) if (gpu) {
      if (gpu.shared || generation!==this.#generation || this.phase!=='idle') gpu.close();
      else this.#warm.push(gpu);
    }
  }

  get gpuEpoch() {
    const segment = this.#current;
    return this.phase === 'recording' && segment?.since != null && segment.outputs.every(output => output.gpu)
      ? segment.since - segment.elapsed : null;
  }

  encoders() {
    return (this.#current?.outputs ?? []).map(({plan,streams:[video],gpu,rate}) => {
      if (gpu) return {name:plan.name,label:encodingLabel(plan.encoding),renderer:gpu.renderer,shared:gpu.shared,frames:gpu.frames,dropped:gpu.dropped,repeated:gpu.repeated,rate};
      const label = video.codec === 'raw' ? encodingLabel(plan.encoding) +
        (video.encoded ? '' : kText(' · запуск…')) : video.codec === 'h264' ? 'Chromium · H.264' : 'Chromium · VP8 → x264';
      return {name:plan.name,label,repeated:video.repeated || 0};
    });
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
        throw Error(kFmt`Для «${plan.name}» формат ${formats[plan.format].label} допускает только одну дорожку.`);
      }
    }
    const data = {
      ...details, bitrate: settings.bitrate, audioRate: settings.audioRate,
      sampleRate: settings.sampleRate, channels: settings.channels, fps: settings.fps,
      width: plans[0].canvas.width, height: plans[0].canvas.height,
      outputs: plans.map(plan => ({ name: plan.name, format: plan.format, ...plan.encoding, trackNames: plan.tracks.map(track => track.name) })),
    };
    const pool=this.#current ? this.#current.outputs.map(output=>output.gpu).filter(Boolean) : [...this.#warm];
    let gpu;
    try { gpu=await prepareGpuGroup(data,data.outputs,pool,plans.map(plan=>plan.videoKey?.())); }
    finally {
      for (const previous of this.#warm)previous.close();
      this.#warm=[];
    }
    let result;
    try { result = await recordingApi(`runs/${this.#run.id}/segments`, { json:data }); }
    catch(error) { gpu.forEach(rec=>rec?.close()); throw error; }
    const segment = { ...result, details, outputs: [], started: [], since: null, elapsed: 0,targetFps:settings.fps };
    if (settings.fps>60 || (settings.fps===60 && gpu.filter(Boolean).length>1))
      segment.inputs = new RecordingInputs(media.resources,settings.fps);
    const onError = error => {
      segment.error ??= error.message;
      if (segment === this.#current) this.stop();
    };
    try {
      for (const [index, plan] of plans.entries()) {
        segment.outputs.push(new CaptureOutput(media, plan, settings, `takes/${segment.id}/${index}`, onError,gpu[index]));
      }
      // Allocate the device and compile shaders before starting the clock.
      // Never prime a new scene while the previous stage is still recording.
      if (!this.#current) renderBatch(()=>{
        for (const output of segment.outputs) {
          if (output.gpu && output.plan.compositor) output.plan.gpuFrame({timestamp:0})?.close();
        }
      });
      return segment;
    } catch (error) {
      gpu.forEach(rec=>rec?.close());
      await this.#discard(segment);
      throw error;
    }
  }

  #begin(segment, paused) {
    for (const output of segment.outputs) if (!output.gpu) output.frame();
    const boundary = performance.now();
    for (const stream of segment.outputs.flatMap(output => output.streams)) {
      stream.offset = performance.now() - boundary;
      stream.recorder.start(1000);
      segment.started.push(stream);
      if (paused) stream.recorder.pause();
    }
    segment.since = paused ? null : boundary;
    if (!paused) renderBatch(()=>{
      for (const output of segment.outputs) if (output.gpu) output.frame(boundary);
    });
    if (segment.error) throw Error(kText(segment.error));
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
    segment.inputs?.close();
    for (const stream of segment.started) if (stream.recorder.state !== 'inactive') stream.recorder.stop();
    for (const compositor of new Set(segment.outputs.map(output=>output.plan.compositor))) compositor?.close();
    try { await Promise.all(segment.started.map(stream => stream.done)); }
    finally { for (const output of segment.outputs) output.dispose(); }
  }

  async #discard(segment) {
    try { await this.#drain(segment); }
    finally { await recordingApi(`takes/${segment.id}/discard`, { json: {} }).catch(() => {}); }
  }

  #saveSegment(segment, boundary) {
    sampleCadence(segment, boundary);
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
          longestGap: segment.longestGap,
          streams: segment.outputs.map(output => output.streams.map(({ offset, codec }) => ({ offset, codec }))),
          gpuStats: segment.outputs.map(({gpu}) => gpu && ({frames:gpu.frames,dropped:gpu.dropped,repeated:gpu.repeated,durationMs:gpu.durationMs})),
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

  sampleInputs(now) {
    if (this.phase==='recording') this.#current?.inputs?.sample(this.#current.outputs,now);
  }

  frame() {
    if (this.phase !== 'recording') return;
    const now = performance.now();
    sampleCadence(this.#current, now);
    renderBatch(() => {
      for (const output of this.#current?.outputs ?? []) output.frame(now);
    });
    // A synchronous encoder failure may have started draining this segment.
    if (!this.#current || this.phase !== 'recording') return;
    this.#frames++;
    if (now - this.#frameSince >= 2200) {
      const factor = 1000 / (now - this.#frameSince);
      this.loopFps = this.#frames * factor;
      // Report the slowest output. A timer tick need not yield an AVC packet.
      this.actualFps = Math.min(...this.#current.outputs.map(output => {
        if (!output.gpu) return this.loopFps;
        const frames = output.gpu.frames;
        const rate = (frames - output.lastFrames) * factor;
        output.rate=rate;
        output.lastFrames = frames;
        return rate;
      }));
      this.#frames = 0;
      this.#frameSince = now;
    }
  }

  #resetCadence() {
    for (const output of this.#current?.outputs ?? []) {
      output.lastFrames = output.gpu?.frames;
      output.rate=null;
    }
    this.loopFps = null;
    this.actualFps = null;
    this.#frames = 0;
    this.#frameSince = performance.now();
  }

  togglePause() {
    if (this.switching || !this.#current) return;
    if (this.phase === 'recording') {
      this.#current.inputs?.close();
      for (const stream of this.#current.started) stream.recorder.pause();
      const now = performance.now();
      sampleCadence(this.#current, now);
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
    // Keep an idle owner until the broadcast ends. Starting a second
    // recording should not reinitialize the video driver during a stream.
    if (this.#retain && !segment.error)
      this.#warm=segment.outputs.map(output=>output.gpu?.reserve()).filter(Boolean);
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
