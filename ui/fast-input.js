import { batch } from './render-batch.js';
import { videoLayers } from './d3d-compositor.js';

// Only bypass composition if the entire output is an unmodified live input.
// Keep decisions per tick so an edit, cut or overlay takes effect immediately.
export function fullFrameInput(sources, resources, width, height) {
  const layers = videoLayers(sources, resources, width, height);
  if (layers?.length !== 1) return;
  const {s, node} = layers[0];
  if (!['display','camera','game'].includes(s.type) || s.key || (s.opacity ?? 1) !== 1 ||
      s.flipX || s.flipY || s.x !== 0 || s.y !== 0 || s.w !== 1 || s.h !== 1 ||
      Object.values(s.crop ?? {}).some(Boolean) ||
      (node.displayWidth ?? node.videoWidth) !== width || (node.displayHeight ?? node.videoHeight) !== height) return;
  if (resources.get(s.id)?.texture===node) return node;
  return batch?.live?.get(node);
}

// An HTML video can advance at desktop refresh rate even when the input is
// faster. Read once per track, with room for short bursts of timer jitter.
class Input {
  count = 0;
  start = performance.now();
  pending = [];
  constructor(track, display, fps) {
    this.track = track;
    // Leave camera mode and microphone constraints under user control.
    if (display && fps>60 && track.applyConstraints && track.getConstraints) {
      this.original = track.getConstraints();
      track.applyConstraints({...this.original, frameRate:{ideal:fps,max:fps}}).catch(()=>{});
    }
    if (globalThis.MediaStreamTrackProcessor) this.read();
  }
  async read() {
    try {
      const processor = new MediaStreamTrackProcessor({track:this.track, maxBufferSize:3});
      this.reader = processor.readable.getReader();
      while (!this.closed) {
        const {value, done} = await this.reader.read();
        if (done) break;
        if (this.closed) { value.close(); break; }
        if (this.pending.length >= 3) this.pending.shift().close();
        this.pending.push(value);
        this.count++;
        this.received = performance.now();
      }
    } catch { /* Unsupported input. Continue through the normal compositor. */ }
    finally { this.clear(); }
  }
  clear() {
    for (const frame of this.pending.splice(0)) frame.close();
    this.current?.close();
    this.current = undefined;
    this.closed = true;
  }
  take(now) {
    if (now - this.received > 100) {
      for (const frame of this.pending.splice(0)) frame.close();
      this.current?.close();
      this.current = this.received = undefined;
      return;
    }
    if (this.tick !== now && this.pending.length) {
      this.current?.close();
      this.current = this.pending.shift();
    }
    this.tick = now;
    return this.current;
  }
  release() {
    if (this.original && this.track.readyState === 'live')
      this.track.applyConstraints(this.original).catch(()=>{});
    this.clear();
    this.reader?.cancel().catch(()=>{});
  }
}

// One bounded queue per active source, even with multiple parallel canvases.
// Frames are borrowed for a single synchronous render batch.
export class RecordingInputs {
  #inputs = new Map();
  constructor(resources, fps) {
    this.resources = resources;
    this.fps = fps;
  }
  sample(outputs, now) {
    const active = new Set();
    batch.live = new Map();
    for (const {plan} of outputs) {
      for (const source of plan.videoSources()) {
        if (!source.visible || !['display','camera','game'].includes(source.type)) continue;
        const resource = this.resources.get(source.id);
        const track = resource?.stream?.getVideoTracks()[0];
        if (!track?.enabled || track.readyState !== 'live' || track.muted) continue;
        const node = resource.element;
        active.add(track);
        if (!this.#inputs.has(track))
          this.#inputs.set(track, new Input(track,source.type !== 'camera',this.fps));
        const input = this.#inputs.get(track);
        input.name = source.name;
        const frame = input.take(now);
        if (frame && frame.displayWidth === node?.videoWidth && frame.displayHeight === node.videoHeight &&
            !frame.rotation && !frame.flip) batch.live.set(node,frame);
      }
    }
    for (const [track, input] of this.#inputs) if (!active.has(track)) {
      input.release();
      this.#inputs.delete(track);
    }
  }
  rates(now) {
    const result = [];
    for (const input of this.#inputs.values()) {
      if (input.closed || !input.reader) continue;
      if (now-input.start >= 1000) {
        input.rate = input.count*1000/(now-input.start);
        input.start = now;
        input.count = 0;
      }
      if (input.rate != null) result.push({name:input.name, fps:input.rate});
    }
    return result;
  }
  close() {
    for (const input of this.#inputs.values()) input.release();
    this.#inputs.clear();
  }
}
