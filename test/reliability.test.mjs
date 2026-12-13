import test from 'node:test';
import assert from 'node:assert/strict';
import { bitratePlan } from '../ui/bitrate.js';
import { readOutput } from '../ui/recording-config.js';
import { reconcileSources, channelIssue, affectedOutputs } from '../ui/recording-checks.js';
import { Streamer } from '../ui/streaming.js';
import { DefaultAudio } from '../ui/default-audio.js';
import { MediaSources } from '../ui/media.js';
import { copyScene, currentStage } from '../ui/scene-stages.js';
import { packCollection, unpackCollection, remapMedia, retiredImports, shareable } from '../ui/collection-archive.js';
import { createHistory } from '../recording-history.mjs';
import { createRecovery } from '../recording-recovery.mjs';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

test('capture stops retrying after three backoffs, manual restart resets the limit', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let attempts = 0;
  const devices = new DefaultAudio({ audio: async () => { attempts++; throw Error('offline'); } }, () => {});
  const request = () => devices.sync([{ id: 'a', visible: true, kind: 'desktop' }], new Set(['a']));
  const settle = () => new Promise(resolve => setImmediate(resolve));
  request();
  await settle();
  for (const ms of [2000, 6000, 15000]) {
    assert.equal(devices.status('a').exhausted, false);
    t.mock.timers.tick(ms);
    await settle();
  }
  assert.equal(devices.status('a').exhausted, true);
  t.mock.timers.tick(60000);
  request();
  await settle();
  assert.equal(attempts, 4);
  devices.disconnect('a');
  request();
  await settle();
  assert.equal(attempts, 5);
  devices.sync([]);
});

test('cancelling while a camera waits for its first frame releases the track', async t => {
  let stopped = false;
  const stream = { getTracks: () => [{ stop() { stopped = true; } }] };
  class Video {
    play() { return new Promise((resolve, reject) => { this.cancel = reject; }); }
    pause() { this.cancel(new DOMException('cancelled', 'AbortError')); }
    removeAttribute() {}
    load() {}
  }
  const previous = Object.getOwnPropertyDescriptor(navigator, 'mediaDevices');
  Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia: async () => stream } });
  globalThis.HTMLVideoElement = Video;
  globalThis.document = { createElement: () => new Video() };
  t.after(() => {
    delete globalThis.HTMLVideoElement;
    delete globalThis.document;
    if (previous) Object.defineProperty(navigator, 'mediaDevices', previous);
    else delete navigator.mediaDevices;
  });
  const media = new MediaSources();
  const pending = media.connect({ type: 'camera', id: 'camera' });
  await new Promise(resolve => setImmediate(resolve));
  media.disconnect('camera');
  assert.equal(stopped, true);
  await assert.rejects(pending, { name: 'AbortError' });
  assert.equal(media.resources.size, 0);
});

test('Windows capture is opt-in per channel, aborts on mute and cancels pending microphone startup', async t => {
  const opened = [], closed = [];
  const media = {
    audio: async () => {},
    context: { audioWorklet: { addModule: async () => {} } },
    attachDefault: id => () => closed.push(id),
  };
  const original = globalThis.AudioWorkletNode;
  globalThis.AudioWorkletNode = class { port = { close() {}, postMessage() {} }; };
  t.after(() => {
    if (original) globalThis.AudioWorkletNode = original;
    else delete globalThis.AudioWorkletNode;
  });
  t.mock.method(globalThis, 'fetch', async (url, opts) => {
    if (url === '/api/config') return Response.json({ token: 'test' });
    opened.push(url);
    return new Response(new ReadableStream({ start(controller) {
      opts.signal.addEventListener('abort', () => controller.close(), { once: true });
    } }));
  });
  const devices = new DefaultAudio(media, () => {});
  const sources = [{ id: 'a', visible: true, kind: 'desktop' }, { id: 'b', visible: true, kind: 'microphone' }];
  const both = new Set(['a', 'b']);
  devices.sync(sources);
  assert.equal(devices.status('a'), undefined);
  devices.sync(sources, both);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(devices.status('a').phase, 'ready');
  assert.equal(devices.status('b').phase, 'connecting');
  sources[0].muted = true;
  sources[1].visible = false;
  devices.sync(sources, both);
  assert.deepEqual(closed, ['a']);
  assert.deepEqual(opened, ['/api/audio/desktop']);
  sources[1].visible = true;
  devices.sync(sources, both);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(devices.status('b').phase, 'ready');
  devices.sync([]);
  assert.deepEqual(opened, ['/api/audio/desktop', '/api/audio/microphone']);
  assert.deepEqual(closed, ['a', 'b']);
});

test('a pinned microphone retries its own endpoint, never the default input', async t => {
  const requests = [];
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const settle = () => new Promise(resolve => setImmediate(resolve));
  const original = globalThis.AudioWorkletNode;
  globalThis.AudioWorkletNode = class { port = { close() {}, postMessage() {} }; };
  t.after(() => {
    if (original) globalThis.AudioWorkletNode = original;
    else delete globalThis.AudioWorkletNode;
  });
  t.mock.method(globalThis, 'fetch', async (url, opts) => {
    if (url === '/api/config') return Response.json({ token: 'test' });
    requests.push(opts.headers['X-Workbench-Endpoint']);
    return Response.json({error:'offline'}, { status: 503 });
  });
  const audio = new DefaultAudio({
    audio: async () => {},
    context: { audioWorklet: { addModule: async () => {} } },
    attachDefault: () => () => {},
  }, () => {});
  const mic = {id:'mic', visible:true, kind:'microphone'};
  const sync = id => audio.sync([mic], new Set(['mic']), { microphone: {id} });
  sync('cGlubmVk');
  await settle();
  t.mock.timers.tick(2000);
  await settle();
  assert.deepEqual(requests, ['cGlubmVk', 'cGlubmVk']);
  sync('bmV3');
  await settle();
  assert.equal(requests[2], 'bmV3');
  sync('');
  await settle();
  assert.deepEqual(requests, ['cGlubmVk', 'cGlubmVk', 'bmV3', undefined]);
  audio.sync([]);
});

test('duplicate scene keeps local media, independent transforms and external audio routing', () => {
  const output = readOutput({ id: 'layers', kind: 'layers', sourceIds: ['image'], layout: [{ id: 'image', x: .3 }],
    audioMode: 'tracks', tracks: [{ name: 'voice', sourceIds: ['mic', 'other-scene', 'default-desktop'] }] });
  const scene = { id: 'old', name: 'A', sources: [{ id: 'image', type: 'image', assetId: 'original' }, { id: 'mic', type: 'microphone' }],
    outputs: [readOutput({ id: 'program' }), output], presets: [{ name: 'Preset', outputs: [structuredClone(output)] }],
    stages: [{ id: 'first', canvasIds: ['program'] }, { id: 'second', canvasIds: ['layers'] }], stageId: 'second' };
  const copy = copyScene(scene, 'B');
  assert.notEqual(copy.id, scene.id);
  assert.notEqual(copy.stageId, scene.stageId);
  assert.equal(copy.sources[0].assetId, 'original');
  assert.notEqual(copy.sources[0].id, scene.sources[0].id);
  assert.deepEqual(currentStage(copy).canvasIds, [copy.outputs[1].id]);
  for (const canvas of [copy.outputs[1], copy.presets[0].outputs[0]]) {
    assert.equal(canvas.sceneId, copy.id);
    assert.equal(canvas.layout[0].id, copy.sources[0].id);
    assert.deepEqual(canvas.tracks[0].sourceIds, [copy.sources[1].id, 'other-scene', 'default-desktop']);
    canvas.layout[0].x = .8;
  }
  assert.equal(output.layout[0].x, .3);
  assert.equal(scene.presets[0].outputs[0].layout[0].x, .3);
});

test('only interrupted broadcasts can retry and stop cancels the countdown', async () => {
  const streamer = new Streamer(() => {}, assert.fail);
  const profile = { reconnect: 3, retrySeconds: 5 };
  const job = { live: true, attempt: 0, profile, restart: assert.fail };
  for (const change of [{ live: false }, { attempt: 3 }, { cancelled: true }, { profile: { reconnect: 0 } }]) {
    assert.equal(streamer.scheduleRetry({ ...job, ...change }, 'Обрыв связи'), false);
  }
  assert.equal(streamer.scheduleRetry(job, 'Сервер отклонил эфир. Проверьте ключ.'), false);
  assert.equal(streamer.scheduleRetry(job, 'Сохраните ключ трансляции в настройках.'), false);
  assert.equal(streamer.scheduleRetry({ ...job, live: false, attempt: 2 }, 'Подключение прервано'), true);
  assert.equal(streamer.phase, 'retrying');
  assert.equal(streamer.retry.attempt, 3);
  await streamer.stop();
  assert.equal(streamer.retry, null);
  assert.equal(streamer.phase, 'idle');
});

test('archive preserves shared files under fresh IDs and rejects damaged media', async () => {
  const project = { scenes: [{ sources: [{ type: 'image', assetId: 'original' }, { type: 'image', assetId: 'original' }] }] };
  const file = new File(['test-data'], 'Рисунок.png', { type: 'image/png' });
  let reads = 0;
  const blob = await packCollection(project, () => { reads++; return file; });
  assert.equal(reads, 1);
  const { project: restored, files, missing } = await unpackCollection(blob, structuredClone);
  assert.deepEqual(missing, []);
  const entries = remapMedia(restored, files);
  assert.equal(entries.length, 1);
  const [[id, copy]] = entries;
  assert.notEqual(id, 'original');
  assert.deepEqual(restored.scenes[0].sources.map(item => item.assetId), [id, id]);
  assert.equal(copy.name, file.name);
  assert.deepEqual(retiredImports(restored, project), [id]);
  assert.deepEqual(retiredImports(restored, restored), []);
  assert.deepEqual(retiredImports(project, restored), []);
  assert.equal(await copy.text(), 'test-data');
  await assert.rejects(unpackCollection(new Blob([blob.slice(0, -1), 'X']), structuredClone), /повреждён/);
  await assert.rejects(unpackCollection(blob.slice(0, -1), structuredClone), /список медиа/);
  await assert.rejects(packCollection(project, () => null), /Подключите файл/);
  const partial = await packCollection(project, () => null, undefined, true);
  assert.equal((await unpackCollection(partial, structuredClone)).missing.length, 2);
});

test('shared copy strips private settings without altering the personal collection', () => {
  const source = { type: 'obs-plugin', obsSettings: 'private', widgetUrl: 'private', captureLabel: 'private', deviceId: 'private' };
  const project = { scenes: [{ sources: [source] }], recording: { directory: 'private', globalKeys: ['view:load'] },
    streaming: { profiles: { twitch: { address: 'private', chat: { target: 'private' }, auth: 'account', clientId: 'private' } } } };
  const copy = shareable(project);
  assert(!JSON.stringify(copy).includes('private'));
  assert.equal(copy.scenes[0].sources[0].autoConnect, false);
  assert.deepEqual(copy.recording.globalKeys, []);
  assert.equal(source.obsSettings, 'private');
  assert.equal(project.streaming.profiles.twitch.auth, 'account');
});

test('recording history persists the latest 100 successful results across restarts', async () => {
  const root = await mkdtemp(join(tmpdir(), 'kadr-history-'));
  const path = join(root, 'history.json');
  const video = join(root, 'test.mkv');
  await writeFile(video, 'test');
  const history = createHistory(path);
  await Promise.all([
    history.add(Array.from({ length: 100 }, (_, i) => ({ name: String(i), path: video })), 'Запись'),
    history.add([{ name: 'failed', error: 'failed', path: video }, { name: 'last', path: video,
      stats: { frames: 40, dropped: 10 }, sync: { tracks: [{track:1, driftMs:123}],
        longestGap:{at:200,ms:400}, corrected:[{track:1, driftMs:123}], videoDeltaMs:10 } }], 'Повтор', 2000),
  ]);
  const entries = await createHistory(path).list();
  assert.equal(entries.length, 100);
  assert.equal(entries[0].name, 'last');
  assert.equal(entries[0].duration, 2000);
  assert.equal(entries[0].bytes, 4);
  assert.equal(entries[0].stats.dropped, 10);
  assert.deepEqual(entries[0].longestGap, {at:200,ms:400});
  assert.deepEqual(entries[0].corrected, entries[0].tracks);
  assert.equal(entries[0].videoDeltaMs,10);
  assert.equal(new Set(entries.map(entry => entry.id)).size, 100);
  await assert.rejects(history.preview(video, 'unused'), /недоступен/);
});

test('recovery skips active takes and supports manual rediscovery after dismissal', async () => {
  const root = await mkdtemp(join(tmpdir(), 'kadr-test-'));
  const scratch = join(root, '2026-12-12 08-15-00-000001', '001 - Сцена', '001 - Этап', '.workbench-abc123');
  await mkdir(scratch, { recursive: true });
  const manifest = JSON.stringify({ stem: 'Этап', outputs: [{ name: 'Камера', trackNames: [] }] });
  await writeFile(join(scratch, 'session.json'), manifest);
  const sessions = new Map([['active', { scratch }]]);
  const journal = () => createRecovery(join(root, 'journal'), sessions, output => output, stem => stem, assert.fail);
  await journal().begin(scratch);
  assert.deepEqual(await journal().list(root), []);
  sessions.clear();
  const recovery = journal();
  const [entry] = await recovery.list();
  assert.equal(entry.title, 'Этап');
  assert.equal(entry.scratch, scratch);
  await recovery.dismiss(entry.id);
  assert.deepEqual(await journal().list(), []);
  assert.deepEqual(await journal().list(root), [entry]);
  assert.equal(await readFile(join(scratch, 'session.json'), 'utf8'), manifest);
  await writeFile(join(scratch, 'recovered.json'), '{}');
  assert.deepEqual(await journal().list(root), []);
});

test('4K recommendations use the stage capture limit, manual bitrate is independent', () => {
  const video = { width: 3840, height: 2160, fps: 600, rateProfile: 'balance' };
  for (const [outputs, limit, expected] of [[1, 60, 57500], [5, 12, 18500]]) {
    const calculate = overrides => bitratePlan({ ...video, ...overrides }, { channels: 2 }, Array(outputs).fill(1));
    const rates = calculate();
    assert.equal(rates.limit, limit);
    assert.equal(rates.videoRate, expected);
    assert.deepEqual(rates.recommendations, calculate({ fps: limit }).recommendations);
    assert.equal(calculate({ rateMode: 'manual', bitrate: 30000 }).videoRate, 30000);
  }
});

test('removed sources are detached from stage layouts, cross-scene audio and presets', () => {
  const layer = (id, sourceIds) => readOutput({ id, sourceIds, kind: 'layers', layout: sourceIds.map(id => ({ id })) });
  const video = layer('video', ['missing', 'background']);
  const empty = layer('empty', ['missing']);
  const solid = { ...layer('solid', ['missing']), background: '#ff00ff' };
  const audio = readOutput({ id: 'program', audioMode: 'tracks', tracks: [{ name: 'voice', sourceIds: ['missing'] },
    { name: 'mix', sourceIds: ['mic', 'missing', 'desktop'] }] });
  const stage = { canvasIds: ['video', 'empty', 'solid'] };
  const scene = { name: 'A', sources: [{ id: 'background', type: 'color' }], outputs: [video, empty, solid],
    presets: [{ name: 'test', outputs: [structuredClone(empty)] }], stages: [stage, structuredClone(stage)] };
  const project = { scenes: [scene, { name: 'B', sources: [{ id: 'mic', type: 'microphone' }], outputs: [audio],
    stages: [], presets: [] }], recording: { defaultAudio: [{ id: 'desktop' }] }, mixerOrder: ['missing', 'desktop'] };
  assert.equal(affectedOutputs(project, [{ id: 'missing' }]).length, 5);
  reconcileSources(project);
  assert.deepEqual(video.sourceIds, ['background']);
  assert.deepEqual(video.layout.map(item => item.id), ['background']);
  assert.deepEqual(project.mixerOrder, ['desktop']);
  for (const item of scene.stages) assert.deepEqual(item.canvasIds, ['video', 'solid']);
  assert.equal(scene.presets[0].outputs[0].enabled, false);
  assert.deepEqual(audio.tracks, [{ name: 'mix', sourceIds: ['mic', 'desktop'] }]);
  assert.equal(readOutput(audio).removedAudio, true);
  const snapshot = structuredClone(project);
  reconcileSources(project);
  assert.deepEqual(project, snapshot);
});

test('unavailable channels are flagged without treating quiet speech as a fault', () => {
  const mic = { visible: true, global: true, volume: 1 };
  const input = { gain: {} };
  const ready = { phase: 'ready' };
  assert.equal(channelIssue(mic, input, ready), '');
  for (const change of [{ muted: true }, { volume: 0 }, { visible: false }]) assert(channelIssue({ ...mic, ...change }, input, ready));
  assert(channelIssue(mic, input, { phase: 'offline' }));
  assert(channelIssue(mic, null, ready));
  assert(channelIssue({ visible: true }, { gain: {}, stream: { getAudioTracks: () => [] } }));
});

test('cancel drops queued frames, normal live stop drains them', async t => {
  let abort;
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    if (url === '/api/config') return Response.json({ token: 'test' });
    abort = JSON.parse(options.body).abort;
    return Response.json({});
  });
  for (const [phase, immediate, expected] of [['connecting', undefined, true], ['buffering', undefined, true],
    ['live', undefined, false], ['live', true, true]]) {
    const streamer = new Streamer(() => {}, assert.fail);
    let discarded = false;
    streamer.phase = phase;
    streamer.job = { id: 'test', delay: 5, video: { stop() {} }, mix: { dispose() {} },
      capture: { recorder: { state: 'inactive' }, discard() { discarded = true; }, done: Promise.resolve() } };
    await streamer.stop('', immediate);
    assert.equal(abort, expected);
    assert.equal(discarded, expected);
    assert.equal(streamer.phase, 'idle');
  }
});
