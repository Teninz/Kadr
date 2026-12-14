import { kText, kFmt } from './i18n.js';
import { sourceCommands } from './plugin-commands.js';
import { releaseAudioFilters, updateAudioFilters } from './obs-filter-runtime.js';
const audioTypes = new Set(['microphone', 'system']);
const displayTypes = new Set(['display', 'game', 'system']);
const gameFrames = new Map();
function countGameFrame(resource) {
  const now=performance.now();
  resource.lastGameFrame=now;
  resource.rateStart??=now;
  resource.frameCount=(resource.frameCount??0)+1;
  if (now-resource.rateStart>=1000) {
    resource.gameFps=resource.frameCount*1000/(now-resource.rateStart);
    resource.frameCount=0;
    resource.rateStart=now;
  }
}
if (globalThis.window) window.addEventListener('pagehide',()=>{
  for (const receive of gameFrames.values()) receive(null);
  gameFrames.clear();
});
if (globalThis.window) window.addEventListener('message', event => {
  if (event.source!==window || event.origin!==location.origin || event.data?.type!=='kadr:game-frame') return;
  const {handle,frame}=event.data;
  const receive=gameFrames.get(handle);
  if (receive) receive(frame);
  else frame.close();
});

function openAssets() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('workbench-media', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('files');
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

export async function asset(mode, key, file) {
  const database = await openAssets();
  try {
    return await new Promise((resolve, reject) => {
      const transaction = database.transaction('files', mode === 'get' ? 'readonly' : 'readwrite');
      const store = transaction.objectStore('files');
      let result;
      const request = mode === 'put' ? store.put(file, key) : store[mode](key);
      request.onsuccess = () => { result = request.result; };
      transaction.oncomplete = () => resolve(result);
      transaction.onabort = () => reject(transaction.error);
    });
  } finally {
    database.close();
  }
}

export async function storeImport(entries, backup) {
  const database = await openAssets();
  try {
    await new Promise((resolve, reject) => {
      const tx = database.transaction('files', 'readwrite');
      tx.oncomplete = resolve;
      tx.onabort = () => reject(tx.error ?? Error(kText('Не удалось сохранить импорт.')));
      const store = tx.objectStore('files');
      try {
        store.put(backup, ['collection-before-import']);
        for (const [id, file] of entries) store.add(file, id);
      } catch (error) { tx.abort(); reject(error); }
    });
  } finally { database.close(); }
}

export class MediaSources {
  resources = new Map();
  context = null;
  meterSink = null;
  #connections = new Map();

  constructor(onEnded, onObsEvent) {
    this.onEnded = onEnded;
    this.onObsEvent = onObsEvent;
  }

  async audio() {
    if (!this.context) {
      // Metering and recording never require a physical playback endpoint.
      this.context = new AudioContext({ sampleRate: 48000, sinkId: { type: 'none' } });
      this.meterSink = this.context.createGain();
      this.meterSink.gain.value = 0;
      this.meterSink.connect(this.context.destination);
      this.dynamicsReady = this.context.audioWorklet?.addModule('/dynamics-processor.js')
        .then(() => { this.dynamicsAvailable = true; }).catch(() => {});
    }
    if (this.context.state === 'suspended') await this.context.resume();
    await this.dynamicsReady;
  }

  async connect(source, { desktopSource, file: previewFile, preview = false } = {}) {
    const resource = {};
    const connection = new AbortController();
    this.#connections.get(source.id)?.abort();
    this.#connections.set(source.id, connection);
    const cancelStream = () => {
      for (const track of resource.stream?.getTracks() ?? []) track.stop();
      if (resource.element?.srcObject) {
        resource.element.pause();
        resource.element.srcObject = null;
        resource.element.load();
      }
    };
    try {
      const game = source.type === 'game' && source.gameMode === 'direct';
      if (displayTypes.has(source.type) && !game) {
        const surface = source.gameMode === 'fullscreen' ? 'monitor' : 'window';
        if (desktopSource) {
          const ready = await window.kadrDesktop?.prepareCatalogCapture(desktopSource.kind, desktopSource.id);
          if (!ready) throw Error(kText('Обновите список экранов и окон, затем выберите источник.'));
          resource.captureLabel = desktopSource.name;
        } else if (source.type === 'game') await window.kadrDesktop?.prepareGameCapture(source.captureLabel, source.gameMode);
        resource.stream = await navigator.mediaDevices.getDisplayMedia({
          video: { frameRate: { ideal: 60 }, ...(source.type === 'game' ? { displaySurface: surface }
            : desktopSource ? { displaySurface: desktopSource.kind === 'screen' ? 'monitor' : 'window' }
              : source.captureSurface ? { displaySurface: source.captureSurface } : {}) },
          audio: source.type === 'system' || source.captureAudio,
          systemAudio: 'include',
          surfaceSwitching: 'include',
          selfBrowserSurface: 'exclude',
        });
        if (source.type === 'game') {
          if (resource.stream.getVideoTracks()[0]?.getSettings().displaySurface !== surface) {
            throw Error(kFmt`Для источника «Игра» выберите ${surface === 'monitor' ? kText('монитор с полноэкранной игрой') : kText('отдельное окно')}.`);
          }
          if (!desktopSource) resource.captureLabel = await window.kadrDesktop?.gameWindow();
        }
        if (source.type === 'system' && !resource.stream.getAudioTracks().length) {
          for (const track of resource.stream.getTracks()) track.stop();
          throw Error(kText('Включите передачу системного звука в окне выбора источника.'));
        }
        if (source.type === 'system') {
          for (const track of resource.stream.getVideoTracks()) track.enabled = false;
        }
      }
      if (source.type === 'browser' || source.type === 'obs-plugin' || game) {
        const desktop = window.kadrDesktop;
        if (!desktop) throw Error(kText('Этот источник доступен в приложении «Кадр» для Windows.'));
        const native = game || source.type === 'obs-plugin';
        const handle = crypto.randomUUID();
        let closed = false;
        let revision = 0;
        let timer;
        resource.cleanup = () => {
          closed = true;
          gameFrames.delete(handle);
          resource.texture?.close();
          resource.texture=null;
          clearTimeout(timer);
          if (native) desktop.closeObsSource(handle);
          else desktop.closeWidget(handle);
        };
        if (game) {
          if (!source.gameTarget) throw Error(kText('Выберите запущенную игру в свойствах источника.'));
          if (!preview && !(await desktop.directGames()).some(x => x.id === source.gameTarget))
            throw Error(kText('Игра не найдена. Откройте её и выберите окно в свойствах источника.'));
          if (desktop.gameTextures) gameFrames.set(handle,frame=>{
            resource.texture?.close();
            resource.texture=resource.element=frame;
            if (!frame) return;
            countGameFrame(resource);
          });
          await desktop.openObsSource(handle,{plugin:'builtin-game',source:'game_capture',textures:desktop.gameTextures,sourceId:source.id,name:source.name,
            settings:JSON.stringify({window:source.gameTarget,capture_cursor:source.gameCursor !== false}),width:1920,height:1080});
        } else if (native) {
          resource.obsInput = command => desktop.obsInput(handle, command);
          let issued = 0, applied = 0;
          resource.obsRequest = async command => {
            const request = ++issued;
            const result = await desktop.obsRequest(handle, command);
            if (!closed && request > applied && command.kind !== 'draft') {
              applied = request;
              resource.obsCommands = sourceCommands(result);
              if (!preview && this.resources.get(source.id) === resource)
                this.onObsEvent?.(source.id, {kind:'commands'});
            }
            return result;
          };
          await desktop.openObsSource(handle, { plugin: source.obsPlugin, source: source.obsSource, sourceId: source.id, name: source.name,
            settings: source.obsSettings, width: source.widgetWidth, height: source.widgetHeight });
          void resource.obsRequest({kind:'describe'}).catch(() => {});
        }
        else {
          resource.widgetAudio = enabled => desktop.widgetAudio(handle, enabled);
          await desktop.openWidget(handle, { url: source.widgetUrl, width: source.widgetWidth,
            height: source.widgetHeight, transparent: source.widgetTransparent, audio: !preview && source.widgetAudio });
        }
        const poll = async () => {
          try {
            const frame = await (native ? desktop.obsSourceFrame(handle, revision) : desktop.widgetFrame(handle, revision));
            if (frame?.error && !closed) {
              resource.cleanup();
              if (this.resources.get(source.id) === resource) {
                this.disconnect(source.id);
                this.onEnded(source.id, frame.error);
              }
              return;
            }
            if (!closed && game && frame?.events?.some(event => event.kind === 'waiting')) {
              resource.texture?.close();
              resource.texture=resource.element=null;
            }
            if (!closed && !game) for (const event of frame?.events ?? []) this.onObsEvent?.(source.id, event);
            if (frame?.png && !closed) {
              const image = new Image();
              const url = URL.createObjectURL(new Blob([frame.png], { type: game ? 'image/jpeg' : 'image/png' }));
              try {
                image.src = url;
                await image.decode();
                if (!closed) {
                  if (game) {
                    resource.texture?.close();
                    resource.texture=null;
                    countGameFrame(resource);
                  }
                  resource.element = image;
                }
                revision = frame.revision;
              } finally { URL.revokeObjectURL(url); }
            }
          } catch {}
          if (!closed) timer = setTimeout(poll, game ? (resource.texture ? 150 : 10) : native ? 60 : 80);
        };
        void poll();
      }
      if (source.type === 'camera' || source.type === 'microphone') {
        const device = source.deviceId ? { deviceId: { exact: source.deviceId } } : {};
        const camera = { ...device };
        if (source.cameraSize) {
          const [width, height] = source.cameraSize.split('x').map(Number);
          Object.assign(camera, { width: { ideal: width }, height: { ideal: height } });
        }
        if (source.cameraFps) camera.frameRate = { ideal: source.cameraFps };
        resource.stream = await navigator.mediaDevices.getUserMedia({
          video: source.type === 'camera' && camera,
          audio: source.type === 'microphone' && device,
        });
      }
      if (resource.stream) {
        connection.signal.throwIfAborted();
        // A camera may never produce the first frame needed by play().
        connection.signal.addEventListener('abort', cancelStream, { once: true });
      }
      if (resource.stream && !audioTypes.has(source.type)) {
        resource.element = document.createElement('video');
        resource.element.srcObject = resource.stream;
        resource.element.muted = true;
        await resource.element.play();
      }
      if (resource.stream?.getAudioTracks().length) {
        await this.audio();
        resource.input = this.context.createMediaStreamSource(resource.stream);
        this.attachAudio(resource);
      }
      if (source.type === 'image' || source.type === 'media') {
        const file = previewFile ?? await asset('get', source.assetId);
        if (!file) throw Error(kText('Файл источника отсутствует. Выберите его в свойствах.'));
        resource.url = URL.createObjectURL(file);
        if (source.type === 'image') {
          resource.element = new Image();
          resource.element.src = resource.url;
          await resource.element.decode();
        } else {
          resource.element = document.createElement('video');
          resource.element.src = resource.url;
          resource.element.loop = source.loop !== false;
          await this.audio();
          resource.input = this.context.createMediaElementSource(resource.element);
          this.attachAudio(resource);
          await resource.element.play();
        }
      }
      if (this.#connections.get(source.id) !== connection) {
        throw new DOMException(kText('Подключение источника было отменено.'), 'AbortError');
      }
      if (preview && resource.input) {
        const analyser = this.context.createAnalyser();
        analyser.fftSize = 256;
        resource.input.connect(analyser);
        analyser.connect(this.meterSink);
        resource.previewMeter = { analyser, samples: new Float32Array(analyser.fftSize) };
      }
    } catch (error) {
      this.dispose(resource);
      throw error;
    } finally {
      connection.signal.removeEventListener('abort', cancelStream);
      if (this.#connections.get(source.id) === connection) this.#connections.delete(source.id);
    }
    this.dispose(this.resources.get(source.id));
    this.resources.set(source.id, resource);
    for (const track of resource.stream?.getTracks() ?? []) {
      track.addEventListener('ended', () => {
        if (this.resources.get(source.id) !== resource) return;
        this.disconnect(source.id);
        this.onEnded(source.id);
      }, { once: true });
    }
    return resource;
  }

  attachAudio(resource) {
    const context = this.context;
    const gain = context.createGain();
    gain.gain.value = 0;
    const stereo = context.createGain();
    const mono = context.createGain();
    mono.channelCount = 1;
    mono.channelCountMode = 'explicit';
    mono.gain.value = 0;
    const delay = context.createDelay(5);
    delay.channelCount = 2;
    delay.channelCountMode = 'explicit';
    const channels = context.createChannelSplitter(2);
    const merge = context.createChannelMerger(2);
    const meterChannels = context.createChannelSplitter(2);
    const sides = [context.createGain(), context.createGain()];
    const analysers = [context.createAnalyser(), context.createAnalyser()];
    const equalizer = ['highpass', 'lowpass', 'lowshelf', 'peaking', 'highshelf'].map((type, index) => {
      const node = context.createBiquadFilter();
      node.type = type;
      node.frequency.value = [0, context.sampleRate / 2, 150, 1000, 5500][index];
      return node;
    });
    const compressor = context.createDynamicsCompressor();
    compressor.ratio.value = 1;
    compressor.knee.value = 0;
    const dynamics = this.dynamicsAvailable ? new AudioWorkletNode(context, 'kadr-source-dynamics',
      { outputChannelCount: [2] }) : context.createGain();
    const fader = context.createGain();
    fader.gain.value = 0;

    resource.input.connect(stereo);
    resource.input.connect(mono);
    stereo.connect(delay);
    mono.connect(delay);
    delay.connect(channels);
    for (let index = 0; index < 2; index++) {
      channels.connect(sides[index], index);
      sides[index].connect(merge, 0, index);
      analysers[index].fftSize = 256;
      meterChannels.connect(analysers[index], index);
      analysers[index].connect(this.meterSink);
    }
    const chain = [merge, ...equalizer, compressor, fader, dynamics, gain];
    for (let index = 1; index < chain.length; index++) chain[index - 1].connect(chain[index]);
    gain.gain.value = 1;
    gain.connect(meterChannels);
    Object.assign(resource, { gain, stereo, mono, delay, sides, analysers, meterChannels, fader, equalizer, compressor, dynamics,
      samples: new Float32Array(256), processing: [channels, ...sides, ...chain.slice(0, -1), meterChannels, ...analysers] });
  }

  attachDefault(id, input) {
    const resource = { input };
    this.attachAudio(resource);
    this.disconnect(id);
    this.resources.set(id, resource);
    return () => {
      if (this.resources.get(id) === resource) this.disconnect(id);
    };
  }

  updateAudio(configuredSources) {
    const sources = new Map(configuredSources.map(source => [source.id, source]));
    const now = this.context?.currentTime ?? 0;
    for (const [id, resource] of this.resources) {
      if (!resource.gain) continue;
      const source = sources.get(id);
      const volume = source?.visible && !source.muted ? source.volume : 0;
      const balance = source?.balance ?? 0;
      const mono = source?.mono === true;
      resource.fader.gain.setTargetAtTime(volume, now, 0.015);
      resource.stereo.gain.setTargetAtTime(mono ? 0 : 1, now, 0.015);
      resource.mono.gain.setTargetAtTime(mono ? 1 : 0, now, 0.015);
      resource.sides[0].gain.setTargetAtTime(1 - Math.max(0, balance), now, 0.015);
      resource.sides[1].gain.setTargetAtTime(1 + Math.min(0, balance), now, 0.015);
      resource.delay.delayTime.setValueAtTime((source?.syncOffset ?? 0) / 1000, now);
      updateAudioFilters(resource,source,this.context);
      const settings = source?.audioFilters;
      resource.equalizer[0].frequency.setTargetAtTime(settings?.highpass || 0, now, .02);
      resource.equalizer[1].frequency.setTargetAtTime(settings?.lowpass || this.context.sampleRate / 2, now, .02);
      for (const [index, key] of ['bass', 'middle', 'treble'].entries()) resource.equalizer[index + 2].gain.setTargetAtTime(settings?.[key] ?? 0, now, .02);
      resource.compressor.threshold.setTargetAtTime(settings?.threshold ?? -18, now, .02);
      resource.compressor.ratio.setTargetAtTime(settings?.compressor ? settings.ratio : 1, now, .02);
      const params = resource.dynamics.parameters;
      params?.get('gate').setValueAtTime(settings?.gate ? 1 : 0, now);
      params?.get('floor').setValueAtTime(settings?.gateDb ?? -45, now);
      params?.get('reduction').setValueAtTime(settings?.suppression ?? 0, now);
      params?.get('ceiling').setValueAtTime(settings?.limiter ? 10 ** (settings.ceiling / 20) : 0, now);
    }
  }

  levels(id) {
    const resource = this.resources.get(id);
    if (!resource?.analysers) return [0, 0];
    return resource.analysers.map(analyser => {
      analyser.getFloatTimeDomainData(resource.samples);
      let peak = 0;
      const samples = resource.samples;
      for (let i=0; i<samples.length; i++) peak = Math.max(peak, Math.abs(samples[i]));
      return Math.max(0, Math.min(1, 1 + 20 * Math.log10(peak) / 60));
    });
  }

  previewLevel(id) {
    const meter = this.resources.get(id)?.previewMeter;
    if (!meter) return 0;
    meter.analyser.getFloatTimeDomainData(meter.samples);
    let peak = 0;
    for (const sample of meter.samples) peak = Math.max(peak, Math.abs(sample));
    return Math.max(0, Math.min(1, 1 + 20 * Math.log10(peak) / 60));
  }

  finishPreview(resource) {
    if (!resource?.previewMeter) return;
    resource.input.disconnect(resource.previewMeter.analyser);
    resource.previewMeter.analyser.disconnect();
    delete resource.previewMeter;
  }

  recordingMix(resolveSources) {
    const context = this.context;
    const destination = context.createMediaStreamDestination();
    const silence = context.createConstantSource();
    silence.offset.value = 0;
    silence.connect(destination);
    silence.start();
    const channels = new Map();
    return {
      track: destination.stream.getAudioTracks()[0],
      update: () => {
        const wanted = new Set(resolveSources().map(source => source.id));
        for (const [id, node] of channels) {
          if (!wanted.has(id) || this.resources.get(id)?.gain !== node) {
            node.disconnect(destination);
            channels.delete(id);
          }
        }
        for (const id of wanted) {
          const node = this.resources.get(id)?.gain;
          if (!node || channels.has(id)) continue;
          node.connect(destination);
          channels.set(id, node);
        }
      },
      dispose: () => {
        for (const node of channels.values()) node.disconnect(destination);
        silence.stop();
        silence.disconnect();
        for (const track of destination.stream.getTracks()) track.stop();
      },
    };
  }

  dispose(resource) {
    if (!resource) return;
    releaseAudioFilters(resource);
    this.finishPreview(resource);
    resource.cleanup?.();
    for (const track of resource.stream?.getTracks() ?? []) track.stop();
    if (resource.element instanceof HTMLVideoElement) {
      resource.element.pause();
      resource.element.srcObject = null;
      resource.element.removeAttribute('src');
      resource.element.load();
    }
    if (resource.gain) {
      resource.input.disconnect(resource.stereo);
      resource.input.disconnect(resource.mono);
      resource.gain.disconnect(resource.meterChannels);
      for (const node of [resource.stereo, resource.mono, resource.delay, ...resource.processing]) node.disconnect();
    }
    if (resource.url) URL.revokeObjectURL(resource.url);
  }

  disconnect(id) {
    this.#connections.get(id)?.abort();
    this.#connections.delete(id);
    this.dispose(this.resources.get(id));
    this.resources.delete(id);
  }

  disconnectAll() {
    for (const key of this.resources.keys()) this.disconnect(key);
    for (const pending of this.#connections.values()) pending.abort();
    this.#connections.clear();
  }
}
