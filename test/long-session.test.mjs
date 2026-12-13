import assert from 'node:assert/strict';
import test from 'node:test';
import { verifyRecordingClock } from '../recording-clock.mjs';
import { sampleCadence } from '../ui/recording.js';
import { diagnosticLines } from '../ui/history.js';
import { Streamer } from '../ui/streaming.js';

const duration = 7200000;
test('two hours: fixed-rate end timestamp avoids the video scan, audio follows the active clock', async () => {
  const calls = [];
  const video = { durationMs: duration - 130, offset: 10 };
  const tracks = [0, 2000, -1800, -12000].map(delta => ({ offset: 20, length: duration - 20 + delta }));
  const result = await verifyRecordingClock('test', video, tracks, duration, 60,
    async (_, stream, selector) => { calls.push(selector); return stream.length; });
  assert.deepEqual(calls, Array(4).fill('0:a:0'));
  assert.equal(result.videoDeltaMs, -120);
  assert.deepEqual(result.corrected, [{ track: 2, driftMs: 2000 }, { track: 3, driftMs: -1800 }]);
  assert.equal(result.tempos[0], 1);
  assert.ok(result.tempos[1] > 1 && result.tempos[2] < 1);
  assert.equal(result.tempos[3], 1);
  assert.equal(result.warnings.length, 1);
  assert.match(result.warnings[0], /Дорожка 4/);
});

test('a stalled video tail never retimes audio, even on multi-hour takes', async () => {
  const result = await verifyRecordingClock('test', {}, [{}], duration, 30,
    async (_, stream, selector) => selector === '0:v:0' ? duration - 12000 : duration);
  assert.deepEqual(result.tempos, [1]);
  assert.equal(result.videoDeltaMs, -12000);
  assert.match(result.warnings[0], /конец файла/);
});

test('unreadable audio is isolated, short clips are not stretched', async () => {
  for (const active of [5000, 30000]) {
    const clock = await verifyRecordingClock('', {durationMs:active}, [{}, {length:active+100}],
      active, 60, async (_, s) => { if (!s.length) throw Error(); return s.length; });
    assert.equal(clock.warnings.length, active === 5000 ? 0 : 1);
    assert.deepEqual(clock.corrected.map(c => c.track), active === 5000 ? [] : [2]);
  }
});

test('render gap location is relative to each file and excludes pauses', () => {
  const segment = { since: 500, elapsed: 0 };
  for (const at of [500, 530, 560]) sampleCadence(segment, at);
  Object.assign(segment, { since:null, elapsed:60 });
  sampleCadence(segment, 7000);
  segment.since = 8000;
  for (const at of [8030, 8420, 8450]) sampleCadence(segment, at);
  assert.deepEqual(segment.longestGap, { at:90, ms:390 });
  const next = { since:8450, elapsed:0 };
  sampleCadence(next, 8475);
  assert.deepEqual(next.longestGap, { at:0, ms:25 });
});

test('history distinguishes repeated vs missing frames and supports old files', () => {
  assert.deepEqual(diagnosticLines(null, {}), []);
  const lines = diagnosticLines({ encoder:'GPU', frames:90, dropped:10 }, {
    longestGap:{at:3602500,ms:540}, tracks:[{track:3,driftMs:200}], corrected:[{track:3}]
  });
  assert.match(lines[0], /10\.00%/);
  assert.match(lines[1], /01:00:02/);
  assert.match(lines[2], /до коррекции.*\+200/);
  assert.match(diagnosticLines({ encoder:'CPU', frames:50, repeated:10 })[0], /20\.00%/);
});

test('two transient status timeouts preserve live capture, valid status resets misses, third failure stops', async t => {
  const streamer = new Streamer(() => {}, assert.fail);
  const job = streamer.job = {id:'local', live:true, attempt:2};
  let healthy = false;
  t.mock.method(globalThis, 'fetch', async url => {
    if (url === '/api/config') return Response.json({token:'test'});
    if (healthy) return Response.json({phase:'live',outMs:31000});
    throw Error('timeout');
  });
  const stop = t.mock.method(streamer, 'stop', async () => {});
  const poll = async () => { await streamer.poll(job); clearTimeout(job.timer); };
  await poll(); await poll();
  assert.equal(stop.mock.callCount(),0);
  healthy = true;
  await poll();
  assert.equal(job.missedPolls,0);
  assert.equal(job.attempt,0);
  healthy = false;
  await poll(); await poll(); await poll();
  assert.equal(stop.mock.callCount(),1);
});

test('a platform rejection stops reconnecting in any language', async t => {
  const messages = [];
  const streamer = new Streamer(() => {}, reason => messages.push(reason));
  const job = streamer.job = { id:'local', live:true, attempt:1, profile:{reconnect:5,retrySeconds:5},
    video:{stop(){}}, mix:{dispose(){}} };
  t.mock.method(globalThis, 'fetch', async url => url === '/api/config' ?
    Response.json({token:'test'}) : Response.json({ phase:'failed', rejected:true, error:'Access denied' }));
  await streamer.poll(job);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(streamer.phase,'idle');
  assert.deepEqual(messages,['Access denied']);
});
