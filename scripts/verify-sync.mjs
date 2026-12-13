import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { createRecordingApi } from '../recording-server.mjs';

const run = promisify(execFile);
const ffmpeg = process.env.KADR_FFMPEG || fileURLToPath(new URL('../build-resources/ffmpeg/ffmpeg.exe', import.meta.url));
// Generate media faster than real time. No capture devices or external services.
const long = process.argv.includes('--long');
const duration = long ? 7200 : 120;
const drift = long ? 2 : 0.24;
const expectedMarker = long ? 7190 : 110;
const driftedMarker = long ? 7191.997 : 110.22;
const missingTime = long ? 75 : 3;
const directory = await mkdtemp(join(tmpdir(), 'kadr-clock-'));
const execute = (args, encoding = 'utf8') => run(ffmpeg, ['-hide_banner', '-v', 'error', ...args], { encoding, windowsHide: true });
const video = join(directory, 'video.mp4');
const drifted = join(directory, 'drifted.webm');
const stable = join(directory, 'stable.webm');
const truncated = join(directory, 'truncated.webm');
const tone = (frequency, start, length) => `aevalsrc=0.6*sin(2*PI*${frequency}*t)*(between(t\\,2\\,2.2)+between(t\\,${start}\\,${start + 0.2})):s=48000:d=${length}`;
await Promise.all([
  execute(['-f', 'lavfi', '-i', 'color=c=black:s=160x90:r=25', '-t', String(duration), '-threads:v', '2', '-c:v', 'libx264', '-preset', 'ultrafast', video]),
  execute(['-f', 'lavfi', '-i', tone(880, driftedMarker, duration + drift), '-c:a', 'libopus', drifted]),
  execute(['-f', 'lavfi', '-i', tone(440, expectedMarker, duration), '-c:a', 'libopus', stable]),
  execute(['-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=mono', '-t', String(duration - missingTime), '-c:a', 'libopus', truncated]),
]);
const server = createServer((request, response) => api(request, response));
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const origin = `http://127.0.0.1:${server.address().port}`;
const api = createRecordingApi(origin, { ffmpegPath: ffmpeg });
const { token } = await fetch(`${origin}/api/config`).then(response => response.json());
async function post(path, content, binary = false, expected = 200) {
  const response = await fetch(`${origin}/api/${path}`, { method: 'POST', headers: {
    'X-Workbench-Token': token, 'Origin': origin, 'Content-Type': binary ? 'application/octet-stream' : 'application/json',
  }, body: binary ? content : JSON.stringify(content) });
  const data = await response.json();
  assert.equal(response.status, expected, JSON.stringify(data));
  return data;
}

async function marker(file, track, target = expectedMarker) {
  const start = target - 0.55;
  const { stdout } = await execute(['-ss', String(start), '-i', file, '-t', '1', '-map', `0:a:${track}`, '-ac', '1', '-ar', '16000', '-f', 's16le', 'pipe:1'], 'buffer');
  for (let offset = 0; offset + 320 <= stdout.length; offset += 320) {
    let sum = 0;
    for (let frame = 0; frame < 160; frame++) sum += (stdout.readInt16LE(offset + frame * 2) / 32768) ** 2;
    if (Math.sqrt(sum / 160) > 0.1) return start + offset / 32000;
  }
  throw Error('Audio marker not found.');
}
try {
  const created = await post('takes', { directory, fps: 25, outputs: [{ format: 'mkv', name: 'Audio timing', trackNames: ['drift', 'stable', 'gap'] }] }, false, 201);
  const packets = await Promise.all([video, drifted, stable, truncated].map(path => readFile(path)));
  await Promise.all(packets.map((packet, index) => post(`takes/${created.id}/0/${index}/0`, packet, true)));
  const ended = await post(`takes/${created.id}/finish`, { activeMs: duration * 1000, streams: [[{ codec: 'h264' }, { offset: 12 }, { offset: 12 }, { offset: 12 }]] });
  const result = ended.results[0];
  assert(!result.error, result.error);
  assert.deepEqual(result.sync.corrected.map(row => row.track), [1], JSON.stringify(result.sync));
  assert.equal(result.sync.warnings.length, 1, JSON.stringify(result.sync));
  assert.match(result.sync.warnings[0], /Дорожка 3/);
  const [correctedMarker, stableMarker] = await Promise.all([marker(result.path, 0), marker(result.path, 1)]);
  const first = await Promise.all([marker(result.path, 0, 2), marker(result.path, 1, 2)]);
  assert(Math.abs(first[0] - first[1]) < 0.065);
  assert(first.every(time => Math.abs(time - 2) < 0.065));
  assert(Math.abs(stableMarker - expectedMarker) < 0.065);
  assert(Math.abs(stableMarker - correctedMarker) < 0.065, JSON.stringify({ stableMarker, correctedMarker }));
  console.log(JSON.stringify({ directory, duration, first, applied: result.sync, correctedMarker, stableMarker, separationMs: Math.round(1000 * Math.abs(stableMarker - correctedMarker)) }, null, 2));
} finally {
  await api.close();
  server.closeAllConnections();
  server.close();
}
