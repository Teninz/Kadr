class WorkbenchPcm extends AudioWorkletProcessor {
  constructor() {
    super();
    this.capacity = Math.round(sampleRate * 0.18);
    this.warmup = Math.round(sampleRate * 0.03);
    this.ring = new Float32Array(this.capacity * 2);
    this.reset();
    this.port.onmessage = ({ data }) => {
      if (data === 'reset') this.reset();
      else this.push(new Uint8Array(data));
    };
  }

  reset() {
    this.start = 0;
    this.count = 0;
    this.playing = false;
    this.tail = new Uint8Array(0);
  }

  push(bytes) {
    if (this.tail.length) {
      const joined = new Uint8Array(this.tail.length + bytes.length);
      joined.set(this.tail);
      joined.set(bytes, this.tail.length);
      bytes = joined;
    }
    const length = bytes.length - bytes.length % 4;
    this.tail = bytes.slice(length);
    const frames = length / 4;
    const view = new DataView(bytes.buffer, bytes.byteOffset, length);
    for (let frame = Math.max(0, frames - this.capacity); frame < frames; frame++) {
      if (this.count === this.capacity) {
        this.start = (this.start + 1) % this.capacity;
        this.count--;
      }
      const write = (this.start + this.count) % this.capacity;
      this.ring[write * 2] = view.getInt16(frame * 4, true) / 32768;
      this.ring[write * 2 + 1] = view.getInt16(frame * 4 + 2, true) / 32768;
      this.count++;
    }
  }

  process(_, outputs) {
    const [left, right] = outputs[0];
    if (!left || !right) return true;
    if (!this.playing && this.count >= this.warmup) this.playing = true;
    if (!this.playing) return true;
    const frames = Math.min(left.length, this.count);
    for (let frame = 0; frame < frames; frame++) {
      const read = (this.start + frame) % this.capacity;
      left[frame] = this.ring[read * 2];
      right[frame] = this.ring[read * 2 + 1];
    }
    this.start = (this.start + frames) % this.capacity;
    this.count -= frames;
    if (frames < left.length) this.playing = false;
    return true;
  }
}

registerProcessor('workbench-pcm', WorkbenchPcm);
