import { kText } from './i18n.js';
import { engineConfig } from './recording.js';

const wait = (ms, signal) => new Promise(resolve => {
  if (signal.aborted) return resolve();
  const timer = setTimeout(finish, ms);
  function finish() {
    clearTimeout(timer);
    signal.removeEventListener('abort', finish);
    resolve();
  }
  signal.addEventListener('abort', finish, { once: true });
});

export class DefaultAudio {
  #entries = new Map();
  #processor;

  constructor(media, onChange) {
    this.media = media;
    this.onChange = onChange;
  }

  status(id) { return this.#entries.get(id)?.status; }

  disconnect(id) {
    const entry = this.#entries.get(id);
    if (!entry) return;
    this.#entries.delete(id);
    entry.controller.abort();
    entry.release?.();
  }

  sync(sources, requested = new Set(), devices = {}) {
    const enabled = new Set(sources.filter(source => source.visible && !source.muted && requested.has(source.id)).map(source => source.id));
    for (const id of this.#entries.keys()) if (!enabled.has(id)) this.disconnect(id);
    for (const source of sources) {
      if (!enabled.has(source.id)) continue;
      const endpoint = source.kind === 'application' ? source.appKey : devices[source.kind]?.id || '';
      if (this.#entries.get(source.id)?.endpoint === endpoint) continue;
      this.disconnect(source.id);
      const entry = { endpoint, controller: new AbortController(), status: { phase: 'connecting' } };
      this.#entries.set(source.id, entry);
      this.#run(source, entry, source.kind === 'microphone' && enabled.size > 1);
    }
  }

  async #worklet() {
    await this.media.audio();
    const context = this.media.context;
    this.#processor ??= context.audioWorklet.addModule('/pcm-processor.js').catch(error => {
      this.#processor = undefined;
      throw error;
    });
    await this.#processor;
    return new AudioWorkletNode(context, 'workbench-pcm', { numberOfInputs: 0, numberOfOutputs: 1, outputChannelCount: [2] });
  }

  async #receive(kind, input, onReady, signal, endpoint) {
    if (kind === 'application') {
      if (!endpoint || !window.kadrDesktop?.applicationAudio) throw Error(kText('Выберите приложение в свойствах источника.'));
      if (signal.aborted) return;
      return new Promise((resolve, reject) => {
        const abort = () => { stop(); resolve(); };
        const stop = window.kadrDesktop.applicationAudio(endpoint, packet => {
          if (signal.aborted) return;
          if (packet.error) {
            signal.removeEventListener('abort', abort);
            stop();
            reject(Error(packet.error));
          } else if (packet.name) onReady(packet.name);
          else if (packet.pcm) {
            const buffer = new Uint8Array(packet.pcm).buffer;
            input.port.postMessage(buffer, [buffer]);
          }
        });
        signal.addEventListener('abort', abort, { once: true });
      });
    }
    const config = await engineConfig();
    const headers = { 'X-Workbench-Token': config.token };
    if (endpoint) headers['X-Workbench-Endpoint'] = endpoint;
    const response = await fetch(`/api/audio/${kind}`, { headers, signal });
    if (!response.ok) {
      const details = await response.json().catch(() => ({}));
      throw Error(kText(details.error) || kText('Захват Windows недоступен.'));
    }
    const name = decodeURIComponent(response.headers.get('X-Workbench-Device') || '');
    onReady(name);
    const reader = response.body.getReader();
    try {
      while (!signal.aborted) {
        const { value, done } = await reader.read();
        if (done) break;
        const buffer = value.byteOffset || value.byteLength !== value.buffer.byteLength ? value.slice().buffer : value.buffer;
        input.port.postMessage(buffer, [buffer]);
      }
    } finally {
      await reader.cancel().catch(() => {});
      reader.releaseLock();
    }
  }

  async #run(source, entry, stagger) {
    const { signal } = entry.controller;
    const update = status => {
      if (signal.aborted) return;
      entry.status = status;
      this.onChange();
    };
    if (stagger) await wait(450, signal);
    let failures = 0;
    while (!signal.aborted) {
      let opened;
      let reason = kText('Устройство Windows отключено или сменилось.');
      try {
        if (!entry.release) {
          const input = await this.#worklet();
          if (signal.aborted) { input.port.close(); return; }
          entry.input = input;
          const detach = this.media.attachDefault(source.id, input);
          entry.release = () => { detach(); input.port.close(); };
        }
        await this.#receive(source.kind, entry.input, name => {
          opened = performance.now();
          update({ phase: 'ready', name });
        }, signal, entry.endpoint);
      } catch (error) {
        reason = error.message;
      }
      if (!signal.aborted) {
        entry.input?.port.postMessage('reset');
        if (opened !== undefined && performance.now() - opened > 30000) failures = 0;
        const delay = [2000, 6000, 15000][failures++] ?? (source.kind === 'application' && entry.endpoint ? 30000 : 0);
        update({ phase: 'offline', error: reason, exhausted: !delay });
        if (!delay) return;
        await wait(delay, signal);
        update({ phase: 'connecting' });
      }
    }
  }
}
