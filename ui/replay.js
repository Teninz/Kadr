import { kText } from './i18n.js';
import { engineConfig } from './recording.js';

const maxBytes = 96 * 1024 * 1024;
const interval = 2500;
const mimeType = 'video/webm;codecs=vp8,opus';

export class ReplayBuffer {
  async start(seconds, media, sources, draw, notify) {
    if (this.active) return;
    if (!MediaRecorder.isTypeSupported(mimeType)) throw Error(kText('Буфер повтора недоступен в этой сборке.'));
    await media.audio();
    if (this.active) return;
    const canvas = document.createElement('canvas');
    canvas.width = 1280;
    canvas.height = 720;
    const context = canvas.getContext('2d', { alpha: false });
    const video = canvas.captureStream(0).getVideoTracks()[0];
    const mix = media.recordingMix(sources);
    const stream = new MediaStream([video, mix.track]);
    const segments = [];
    let bytes = 0;
    let current;
    let rollover;
    let writing = false;
    const frame = () => { draw(context); mix.update(); video.requestFrame(); };
    const frames = setInterval(frame, 1000 / 30);
    const rotate = () => {
      clearTimeout(rollover);
      if (current?.recorder.state === 'recording') current.recorder.stop();
    };
    function begin() {
      const recorder = new MediaRecorder(stream, { mimeType, videoBitsPerSecond: 3_800_000, audioBitsPerSecond: 160_000 });
      const chunks = [];
      const start = performance.now();
      let finish;
      const done = new Promise(resolve => { finish = resolve; });
      current = { recorder, done };
      recorder.ondataavailable = event => { if (event.data.size) chunks.push(event.data); };
      recorder.onerror = () => { finish(); notify(kText('Буфер повтора остановлен из-за ошибки захвата.'), true); };
      recorder.onstop = () => {
        const end = performance.now();
        const data = new Blob(chunks);
        if (data.size && end - start >= 75) {
          segments.push({ data, duration: end - start });
          bytes += data.size;
          let time = segments.reduce((sum, part) => sum + part.duration, 0);
          while (segments.length > 1 && (time - segments[0].duration >= seconds * 1000 || bytes > maxBytes)) {
            const removed = segments.shift();
            bytes -= removed.data.size;
            time -= removed.duration;
          }
        }
        if (video.readyState === 'live') begin();
        finish();
      };
      recorder.start();
      frame();
      rollover = setTimeout(rotate, interval);
    }
    this.active = {
      seconds,
      stop() {
        clearInterval(frames);
        video.stop();
        mix.dispose();
        rotate();
      },
      async save(directory) {
        if (writing) throw Error(kText('Предыдущий повтор ещё сохраняется.'));
        writing = true;
        try {
          await new Promise(resolve => setTimeout(resolve, 180));
          const done = current.done;
          rotate();
          await done;
          if (!segments.length) throw Error(kText('Буфер ещё пуст. Подождите несколько секунд.'));
          const parts = [...segments];
          const buffer = parts.flatMap(({ data, duration }) => {
            const header = new Uint8Array(8);
            const view = new DataView(header.buffer);
            view.setUint32(0, data.size);
            view.setUint32(4, Math.round(duration));
            return [header, data];
          });
          const { token } = await engineConfig();
          const response = await fetch('/api/replay', { method: 'POST', headers: {
            'X-Workbench-Token': token, 'X-Replay-Directory': encodeURIComponent(directory), 'X-Replay-Seconds': String(seconds),
          }, body: new Blob(buffer) });
          const result = await response.json();
          if (!response.ok) throw Error(kText(result.error));
          return result;
        } finally { writing = false; }
      },
    };
    begin();
  }

  stop() {
    this.active?.stop();
    this.active = null;
  }
}
