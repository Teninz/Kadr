import { spawn, execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, rename, rmdir, stat, statfs, unlink, writeFile } from 'node:fs/promises';
import { createRecovery } from './recording-recovery.mjs';
import { createHistory } from './recording-history.mjs';
import { cpus, homedir } from 'node:os';
import { delimiter, dirname, join, resolve } from 'node:path';
import { randomBytes, randomUUID } from 'node:crypto';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { audioRates, formats, MAX_OUTPUTS, MAX_TRACKS, MAX_VIDEO_RATE, MIN_VIDEO_RATE, sampleRates, validFps } from './ui/recording-config.js';
import { createAudioService } from './audio-server.mjs';
import { verifyRecordingClock } from './recording-clock.mjs';
import { checkedProfiles, detectHardware, testGroup, rawWriter } from './recording-encoders.mjs';
import { createStreamingService, StreamError } from './streaming-server.mjs';
import { createTwitchAuth, TwitchError } from './twitch-auth.mjs';
import { createTwitchLiveTools } from './twitch-live-tools.mjs';

const MAX_CHUNK = 16 * 1024 * 1024;
const run = promisify(execFile);
const defaultDirectory = join(homedir(), 'Videos', 'OBS Workbench');

class RequestError extends Error {
  constructor(message, code = 400) {
    super(message);
    this.code = code;
  }
}

async function locateFFmpeg(bundledPath) {
  const candidates = [bundledPath, process.env.OBS_WORKBENCH_FFMPEG, fileURLToPath(new URL('./bin/ffmpeg.exe', import.meta.url))];
  for (const entry of (process.env.PATH ?? '').split(delimiter)) if (entry) candidates.push(join(entry, 'ffmpeg.exe'));
  const python = join(process.env.LOCALAPPDATA ?? homedir(), 'Programs', 'Python');
  for (const version of await readdir(python).catch(() => [])) {
    const binaries = join(python, version, 'Lib', 'site-packages', 'imageio_ffmpeg', 'binaries');
    for (const binary of await readdir(binaries).catch(() => [])) {
      if (/^ffmpeg-.*\.exe$/i.test(binary)) candidates.push(join(binaries, binary));
    }
  }
  for (const path of candidates) {
    if (!path || !existsSync(path)) continue;
    try {
      const { stdout } = await run(path, ['-version'], { windowsHide: true, timeout: 3500 });
      if (/^ffmpeg version /m.test(stdout)) return { path, version: stdout.split(/\r?\n/)[0] };
    } catch { /* Try the next installed build. */ }
  }
  return null;
}

function cpuTimes() {
  let idle = 0;
  let total = 0;
  for (const cpu of cpus()) {
    idle += cpu.times.idle;
    total += Object.values(cpu.times).reduce((sum, value) => sum + value, 0);
  }
  return { idle, total };
}

async function gpuLoad() {
  try {
    const { stdout } = await run(join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'nvidia-smi.exe'), [
      '--query-gpu=utilization.gpu,utilization.encoder', '--format=csv,noheader,nounits',
    ], { windowsHide: true, timeout: 2600 });
    const rows = stdout.trim().split(/\r?\n/).map(line => line.split(',').map(cell => /^\s*\d+\s*$/.test(cell) ? Number(cell) : null));
    const maximum = index => Math.max(-1, ...rows.map(row => row[index] ?? -1));
    if (maximum(0) >= 0) return { gpu: maximum(0), videoEncoder: maximum(1) < 0 ? null : maximum(1) };
  } catch { /* WDDM covers Intel and AMD when the NVIDIA utility is absent. */ }
  const script = `
    $groups = Get-CimInstance Win32_PerfFormattedData_GPUPerformanceCounters_GPUEngine -ErrorAction Stop | Group-Object { $_.Name -replace '^pid_\\d+_', '' }
    $gpu = $null
    $encode = $null
    foreach ($group in $groups) {
      $value = [Math]::Min(100, ($group.Group | Measure-Object UtilizationPercentage -Sum).Sum)
      if ($group.Name -match '_engtype_VideoEncode$') { $encode = [Math]::Max([int]$encode, $value) }
      elseif ($group.Name -match '_engtype_(3D|Compute[^_]*)$') { $gpu = [Math]::Max([int]$gpu, $value) }
    }
    @{gpu=$gpu;videoEncoder=$encode} | ConvertTo-Json -Compress`;
  try {
    const { stdout } = await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { windowsHide: true, timeout: 5000 });
    return JSON.parse(stdout);
  } catch {
    return { gpu: null, videoEncoder: null };
  }
}

async function readBody(request, limit) {
  const chunks = [];
  let total = 0;
  for await (const chunk of request) {
    total += chunk.length;
    if (total > limit) throw new RequestError('Слишком большой запрос.', 413);
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, total);
}

async function jsonBody(request) {
  if (request.headers['content-type'] !== 'application/json') throw new RequestError('Ожидается JSON.');
  const bytes = await readBody(request, 32_768);
  try { return JSON.parse(bytes); }
  catch { throw new RequestError('Некорректный JSON.'); }
}

function send(response, status, result) {
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
  response.end(JSON.stringify(result));
}

function filename(value) {
  return String(value ?? '').replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').trim().replace(/[. ]+$/g, '').slice(0, 62) || 'Запись';
}

function directoryFor(value) {
  if (typeof value !== 'string' || !value.trim()) return defaultDirectory;
  if (!/^[A-Z]:[\\/]/i.test(value) || value.length > 1000 || /[:*?"<>|\u0000-\u001f]/.test(value.slice(2))) {
    throw new RequestError('Укажите полный путь к локальной папке, например D:\\Видео.');
  }
  return resolve(value);
}

const dateStem = () => new Date().toLocaleString('sv-SE').replace(/:/g, '-');
const ordinal = value => String(value).padStart(3, '0');
const shortName = (value, max) => filename(value).slice(0, max).replace(/[. ]+$/g, '');

async function listDirectories(initial) {
  let directory = directoryFor(initial);
  for (;;) {
    const parent = dirname(directory);
    try {
      const entries = await readdir(directory, { withFileTypes: true });
      const folders = entries.filter(entry => entry.isDirectory()).map(entry => ({ name: entry.name, path: join(directory, entry.name) }));
      folders.sort((a, b) => a.name.localeCompare(b.name, 'ru', { numeric: true, sensitivity: 'base' }));
      return { directory, parent: directory === parent ? null : parent, folders };
    } catch (error) {
      if (!['ENOENT', 'ENOTDIR'].includes(error.code) || directory === parent) {
        throw new RequestError('Не удалось прочитать папку. Введите другой локальный путь.');
      }
      directory = parent;
    }
  }
}

function outputSpec(data, index) {
  if (!Object.hasOwn(formats, data?.format)) throw new RequestError('Выберите формат записи.');
  if (!Array.isArray(data.trackNames) || data.trackNames.length > (formats[data.format].maxTracks ?? MAX_TRACKS)) {
    throw new RequestError(`Формат ${formats[data.format].label} не поддерживает указанное количество аудиодорожек.`);
  }
  return { name: filename(data.name || `Запись ${index + 1}`), format: data.format,
    trackNames: data.trackNames.map((name, index) => String(name || `Дорожка ${index + 1}`).slice(0, 72)) };
}

function processFFmpeg(path, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(path, ['-hide_banner', '-nostdin', '-loglevel', 'error', ...args], { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
    let stderr = '';
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', chunk => { stderr = (stderr + chunk).slice(-2400); });
    child.on('error', reject);
    child.on('close', code => code === 0 ? resolve() : reject(Error(stderr.trim() || `FFmpeg завершился с кодом ${code}.`)));
  });
}

async function mux(path, session, output, index) {
  const format = formats[output.format];
  const suffix = session.segment ? shortName(output.name, 40) : output.name;
  const target = join(session.directory, `${session.stem} - ${index + 1} - ${suffix}.${format.extension}`);
  const [video, ...audio] = output.streams;
  if (!video.sequence) throw Error('Видеопоток пуст.');
  if (audio.some(stream => !stream.sequence)) throw Error('Одна или несколько аудиодорожек пусты.');
  const clock = await verifyRecordingClock(path, video, audio, session.activeMs, session.fps);
  const args = ['-n'];
  for (const stream of output.streams) {
    args.push('-protocol_whitelist', 'file,pipe');
    const offset = Math.max(0, stream.offset ?? 0) / 1000;
    if (offset > 0) args.push('-itsoffset', offset.toFixed(4));
    args.push('-i', stream.path);
  }
  args.push('-map', '0:v:0');
  audio.forEach((_, track) => args.push('-map', `${track + 1}:a:0`, `-metadata:s:a:${track}`, `title=${output.trackNames[track]}`));
  const copy = output.encoding || (session.encoder === 'auto' && video.codec === 'h264');
  if (copy) args.push('-c:v', 'copy');
  else args.push('-c:v', 'libx264', '-preset', 'veryfast', '-pix_fmt', 'yuv420p', '-b:v', `${session.bitrate}k`, '-threads:v', '3',
    '-enc_time_base:v', 'demux', '-fps_mode', 'passthrough');
  if (audio.length) {
    args.push('-c:a', 'aac', '-b:a', `${session.audioRate}k`, '-ar', String(session.sampleRate), '-ac', String(session.channels));
    for (const [index, tempo] of clock.tempos.entries()) {
      const correction = tempo === 1 ? '' : `,atempo=${tempo.toFixed(8)}`;
      args.push(`-filter:a:${index}`, `aresample=${session.sampleRate}:async=1000${correction}`);
    }
  }
  if (output.encoding?.encoder.startsWith('hevc_') && ['mp4','mov'].includes(format.muxer)) args.push('-tag:v','hvc1');
  if (format.flags) args.push('-movflags', format.flags);
  if (format.muxer === 'hls') {
    const segmentPath = `${target.slice(0, -5).replaceAll('%', '%%')}-%05d.ts`;
    args.push('-hls_time', '2', '-hls_playlist_type', 'vod', '-hls_flags', 'independent_segments+temp_file', '-hls_segment_filename', segmentPath);
  }
  args.push('-f', format.muxer, target);
  await processFFmpeg(path, args);
  const info = await stat(target);
  if (output.stats && output.stats.dropped > Math.max(2, output.stats.frames * 0.05))
    clock.warnings.push('Пропущено кадров GPU: ' + output.stats.dropped + '. Уменьшите FPS или число записей.');
  if (output.stats && output.stats.repeated > Math.max(2, output.stats.frames * 0.05))
    clock.warnings.push('Повторено кадров: ' + output.stats.repeated + ' из ' + output.stats.frames + '. Проверьте нагрузку или снизьте FPS.');
  const { corrected, warnings, videoDeltaMs, tracks } = clock;
  return { name: output.name, path: target, bytes: info.size, stats:output.stats,
    sync: { corrected, warnings, videoDeltaMs, tracks, longestGap: session.longestGap } };
}

async function removeScratch(session) {
  const files = [...session.outputs.flatMap(output => output.streams.map(stream => stream.path)), join(session.scratch, 'session.json')];
  for (const path of files) await unlink(path).catch(error => { if (error.code !== 'ENOENT') throw error; });
  await rmdir(session.scratch);
}

export function createRecordingApi(origin, { ffmpegPath, audioBinary, streamVault, recoveryRoot, historyPath } = {}) {
  const token = randomBytes(32).toString('hex');
  const audioService = createAudioService(audioBinary);
  const twitch = createTwitchAuth(streamVault);
  const twitchLive = createTwitchLiveTools(twitch);
  const streaming = createStreamingService(streamVault, twitch);
  const sessions = new Map();
  const recovery = createRecovery(recoveryRoot, sessions, outputSpec, shortName, processFFmpeg);
  const history = createHistory(historyPath);
  const runs = new Map();
  let ffmpeg;
  let lastCpu = cpuTimes();
  let cpu = null;
  let cpuAt = 0;
  let cachedGpu = Promise.resolve({ gpu: null, videoEncoder: null });
  let sampled = 0;
  let detection;
  const cancelWriters = session => Promise.all(session.outputs?.map(output => output.writer?.cancel()) ?? []);

  async function prepareTake(data, directory, segment) {
    if (!Array.isArray(data?.outputs) || !data.outputs.length || data.outputs.length > MAX_OUTPUTS) {
      throw new RequestError('Включите от одного до пяти холстов.');
    }
    const specs = data.outputs.map(outputSpec);
    const profiles = checkedProfiles(data);
    if (profiles.some(Boolean)) await testGroup(ffmpeg.path,data);
    const id = randomUUID();
    const session = { id, directory, busy: true, segment, bytes: 0 };
    sessions.set(id, session);
    try {
      await mkdir(directory, { recursive: true });
      const scratch = await mkdtemp(join(directory, '.workbench-'));
      const stem = segment ? `${ordinal(segment.index)} - ${shortName(segment.scene, 26)} - ${shortName(segment.stage, 26)}`
        : `${dateStem()}-${id.slice(0, 6)}`;
      const outputs = specs.map((output, index) => ({ ...output, streams: Array.from({ length: 1 + output.trackNames.length }, (_, stream) => ({
        path: join(scratch, `${index + 1}-${stream}.webm`), sequence: 0, busy: false,
      })) }));
      Object.assign(session, { scratch, stem, outputs, audioRate: audioRates.includes(data.audioRate) ? data.audioRate : 160,
        sampleRate: sampleRates.includes(data.sampleRate) ? data.sampleRate : 48000, channels: data.channels === 1 ? 1 : 2,
        fps: validFps(data.fps) ? data.fps : 30,
        bitrate: Math.max(MIN_VIDEO_RATE, Math.min(MAX_VIDEO_RATE, Math.round(Number(data.bitrate) || 6000))),
        encoder: data.encoder === 'libx264' ? 'libx264' : 'auto' });
      for (const [i,profile] of profiles.entries()) if (profile) {
        outputs[i].encoding = profile;
        outputs[i].writer = rawWriter(ffmpeg.path, outputs[i].streams[0].path, profile, data);
      }
      for (const [i,out] of data.outputs.entries()) if (out.encoder==='gpu_h264') {
        outputs[i].encoding={encoder:'gpu_h264'};
      }
      await writeFile(join(scratch, 'session.json'), JSON.stringify({ stem, segment, outputs: specs }, null, 2), { flush: true });
      await recovery.begin(scratch);
      session.busy = false;
      return { id, directory, index: segment?.index };
    } catch (error) {
      sessions.delete(id);
      throw error;
    }
  }

  async function requireFFmpeg() {
    ffmpeg ??= await locateFFmpeg(ffmpegPath);
    if (!ffmpeg) throw new RequestError('Для сохранения записей нужен FFmpeg. Добавьте ffmpeg.exe в PATH или в папку bin приложения.');
  }

  async function saveReplay(request) {
    await requireFFmpeg();
    const raw = await readBody(request, 100 * 1024 * 1024);
    let directory;
    try { directory = directoryFor(decodeURIComponent(request.headers['x-replay-directory'] ?? '')); }
    catch (error) { throw new RequestError(error instanceof URIError ? 'Некорректный путь повтора.' : error.message); }
    const seconds = Math.max(5, Math.min(90, Number(request.headers['x-replay-seconds']) || 30));
    const clips = [];
    let position = 0;
    while (position + 8 <= raw.length && clips.length < 100) {
      const size = raw.readUInt32BE(position);
      const ms = raw.readUInt32BE(position + 4);
      position += 8;
      if (size < 32 || position + size > raw.length || ms < 75 || ms > 6500 ||
          raw.readUInt32BE(position) !== 0x1a45dfa3) throw new RequestError('Повтор содержит повреждённый фрагмент.');
      clips.push({ bytes: raw.subarray(position, position + size), duration: ms / 1000 });
      position += size;
    }
    if (!clips.length || position !== raw.length) throw new RequestError('Нет данных для повтора.');
    const out = join(directory, 'Повторы');
    await mkdir(out, { recursive: true });
    const scratch = await mkdtemp(join(out, '.replay-'));
    const sourceFiles = clips.map((_, index) => `part-${index}.webm`);
    const path = join(out, `Повтор ${dateStem()}-${randomUUID().slice(0, 6)}.mp4`);
    const list = 'segments.txt';
    const partial = 'replay.mp4';
    try {
      await Promise.all(clips.map((clip, index) => writeFile(join(scratch, sourceFiles[index]), clip.bytes)));
      await writeFile(join(scratch, list), clips.map((clip, index) => `file '${sourceFiles[index]}'\nduration ${clip.duration.toFixed(3)}`).join('\n'));
      const duration = clips.reduce((total, clip) => total + clip.duration, 0);
      await run(ffmpeg.path, ['-hide_banner', '-loglevel', 'error', '-nostdin', '-f', 'concat', '-safe', '1', '-i', list,
        '-ss', Math.max(0, duration - seconds).toFixed(3), '-map', '0:v:0', '-map', '0:a:0',
        '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '21', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '160k',
        '-movflags', '+faststart', partial], { cwd: scratch, windowsHide: true, timeout: 180000 });
      await rename(join(scratch, partial), path);
      await history.add([{ name: 'Повтор', path }], 'Повтор', Math.min(seconds, duration) * 1000);
      return { path };
    } catch {
      throw new RequestError('Не удалось сохранить повтор в выбранной папке.', 502);
    } finally {
      await Promise.all([...sourceFiles, list, partial].map(file => unlink(join(scratch, file)).catch(() => {})));
      await rmdir(scratch).catch(() => {});
    }
  }

  async function handle(request, response) {
    const url = request.url;
    if (url === '/api/config' && request.method === 'GET') {
      if (request.headers['sec-fetch-site'] === 'cross-site') throw new RequestError('Запрос отклонён.', 403);
      twitch.boot();
      ffmpeg ??= await locateFFmpeg(ffmpegPath);
      return send(response, 200, { token, directory: defaultDirectory, ffmpeg: ffmpeg?.version ?? null });
    }
    if (request.headers['x-workbench-token'] !== token || (request.method !== 'GET' && request.headers.origin !== origin)) {
      throw new RequestError('Запрос отклонён.', 403);
    }
    if (url === '/api/recording/encoders' && request.method === 'POST') {
      await requireFFmpeg();
      detection ??= detectHardware(ffmpeg.path).finally(() => { detection = null; });
      return send(response,200,{available:await detection});
    }
    if (url === '/api/recording/test' && request.method === 'POST') {
      await requireFFmpeg();
      const data = await jsonBody(request);
      return send(response,200,{tested:await testGroup(ffmpeg.path,data,24)});
    }
    if (url === '/api/history' && request.method === 'GET') return send(response, 200, await history.list());
    if (url === '/api/history/preview' && request.method === 'POST') {
      const { id } = await jsonBody(request);
      await requireFFmpeg();
      const video = await history.preview(id, ffmpeg.path);
      response.writeHead(200, { 'Content-Type': 'video/mp4', 'Cache-Control': 'no-store', 'Content-Length': video.length });
      return response.end(video);
    }
    if (url === '/api/space' && request.method === 'POST') {
      let path = directoryFor((await jsonBody(request)).directory);
      while (dirname(path) !== path && !existsSync(path)) path = dirname(path);
      const disk = await statfs(path);
      const pending = [...sessions.values()].reduce((total, entry) => total + entry.bytes +
        (entry.outputs ?? []).reduce((n,out) => n + (out.streams[0].written || 0),0), 0);
      return send(response, 200, { free: disk.bavail * disk.bsize, pending });
    }
    if (url === '/api/unfinished' && request.method === 'POST') {
      const { directory } = await jsonBody(request);
      return send(response, 200, await recovery.list(directory ? directoryFor(directory) : undefined));
    }
    if (url === '/api/forget-reminder' && request.method === 'POST') {
      return send(response, 200, await recovery.dismiss((await jsonBody(request)).id));
    }
    if (url === '/api/recover' && request.method === 'POST') {
      const { id } = await jsonBody(request);
      await requireFFmpeg();
      const result = await recovery.restore(id, ffmpeg.path);
      await history.add(result.results, 'Восстановлено');
      return send(response, 200, result);
    }
    if (url === '/api/replay' && request.method === 'POST') return send(response, 200, await saveReplay(request));
    if (url === '/api/twitch/status' && request.method === 'GET') return send(response, 200, await twitch.status());
    if (url === '/api/twitch/channel' && request.method === 'GET') return send(response, 200, await twitchLive.channel());
    if (url === '/api/twitch/chat' && request.method === 'GET') return send(response, 200, twitchLive.snapshot());
    if (request.method === 'POST' && url.startsWith('/api/twitch/')) {
      const commands = {
        device: body => twitch.begin(body.clientId), poll: twitch.poll, cancel: twitch.cancel,
        unlink: () => { twitchLive.disconnect(); return twitch.unlink(); },
        channel: twitchLive.updateChannel, categories: body => twitchLive.categories(body.query),
        'chat-connect': body => twitchLive.connect(body.channel),
        'chat-disconnect': twitchLive.disconnect, 'chat-send': body => twitchLive.send(body.message),
        'chat-moderate': twitchLive.moderate,
      };
      const action = url.slice('/api/twitch/'.length);
      if (!Object.hasOwn(commands, action)) throw new RequestError('Маршрут Twitch не найден.', 404);
      return send(response, 200, await commands[action](await jsonBody(request)));
    }
    if (url.startsWith('/api/live/')) {
      if (request.method === 'POST' && url === '/api/live/credentials') return send(response, 200, await streaming.credentials(await jsonBody(request)));
      const streamCommand = { '/api/live/start': streaming.start, '/api/live/scan': streaming.scan, '/api/live/test': streaming.test };
      if (request.method === 'POST' && Object.hasOwn(streamCommand, url)) {
        const data = await jsonBody(request);
        await requireFFmpeg();
        const result = await streamCommand[url](ffmpeg.path, data);
        return send(response, 200, result);
      }
      const live = /^\/api\/live\/([a-f0-9-]{36})(?:\/(stop|\d{1,10})|\/(vod|audio)\/(\d{1,10}))?$/.exec(url);
      if (live && request.method === 'GET' && !live[2] && !live[3]) return send(response, 200, streaming.status(live[1]));
      if ((live?.[2] || live?.[3]) && request.method === 'POST') {
        const result = live[2] === 'stop'
          ? await streaming.stop(live[1], (await jsonBody(request)).abort === true)
          : await streaming.chunk(live[1], Number(live[2] ?? live[4]), await readBody(request, 4 * 1024 * 1024), live[3]);
        return send(response, 200, result);
      }
      throw new RequestError('Маршрут трансляции не найден.', 404);
    }
    if (url === '/api/directories' && request.method === 'POST') {
      const data = await jsonBody(request);
      return send(response, 200, await listDirectories(data?.directory));
    }
    if (url === '/api/audio/devices' && request.method === 'GET') {
      return send(response, 200, await audioService.devices());
    }
    if (request.method === 'GET' && (url === '/api/audio/desktop' || url === '/api/audio/microphone')) {
      try { return await audioService.capture(url.slice('/api/audio/'.length), response, request.headers['x-workbench-endpoint']); }
      catch (error) {
        if (!response.destroyed && !response.headersSent) send(response, 503, { error: error.message });
        else if (!response.destroyed) response.end();
        return;
      }
    }
    if (url === '/api/load' && request.method === 'GET') {
      if (Date.now() - cpuAt > 700) {
        const current = cpuTimes();
        const elapsed = current.total - lastCpu.total;
        if (elapsed > 0) {
          cpu = Math.max(0, Math.min(100, Math.round(100 * (1 - (current.idle - lastCpu.idle) / elapsed))));
          lastCpu = current;
          cpuAt = Date.now();
        }
      }
      if (Date.now() - sampled > 2500) {
        sampled = Date.now();
        cachedGpu = gpuLoad();
      }
      return send(response, 200, { cpu, ...await cachedGpu });
    }
    if (url === '/api/runs' && request.method === 'POST') {
      const data = await jsonBody(request);
      await requireFFmpeg();
      if (runs.size || sessions.size) throw new RequestError('Предыдущая запись ещё не завершена.', 409);
      const parent = directoryFor(data?.directory);
      const id = randomUUID();
      const entry = { id, scenes: new Map(), next: 1, busy: true };
      runs.set(id, entry);
      try {
        await mkdir(parent, { recursive: true });
        entry.directory = await mkdtemp(join(parent, `${dateStem()}-`));
        entry.busy = false;
        return send(response, 201, { id, directory: entry.directory });
      } catch (error) {
        runs.delete(id);
        throw error;
      }
    }
    const runAction = /^\/api\/runs\/([a-f0-9-]{36})\/(segments|finish)$/.exec(url);
    if (runAction && request.method === 'POST') {
      const entry = runs.get(runAction[1]);
      if (!entry) throw new RequestError('Запись не найдена.', 404);
      if (runAction[2] === 'finish') {
        if (entry.busy || [...sessions.values()].some(session => session.segment?.runId === entry.id)) {
          throw new RequestError('Этапы записи ещё сохраняются.', 409);
        }
        runs.delete(entry.id);
        await rmdir(entry.directory).catch(() => {});
        return send(response, 200, { directory: entry.directory });
      }
      const data = await jsonBody(request);
      if (entry.busy || !runs.has(entry.id)) throw new RequestError('Папка записи ещё готовится или уже закрыта.', 409);
      if (!/^[\w-]{1,80}$/.test(data?.scene?.id ?? '')) throw new RequestError('Выберите сцену.');
      const scene = filename(data.scene.name);
      const stage = filename(data.stage);
      const index = entry.next;
      let sceneFolder = entry.scenes.get(data.scene.id);
      sceneFolder ??= `${ordinal(entry.scenes.size + 1)} - ${shortName(scene, 36)}`;
      const directory = join(entry.directory, sceneFolder, `${ordinal(index)} - ${shortName(stage, 36)}`);
      entry.busy = true;
      try {
        const prepared = await prepareTake(data, directory, { runId: entry.id, index, scene, stage });
        entry.scenes.set(data.scene.id, sceneFolder);
        entry.next++;
        return send(response, 201, prepared);
      } finally {
        entry.busy = false;
      }
    }
    if (url === '/api/takes' && request.method === 'POST') {
      const data = await jsonBody(request);
      await requireFFmpeg();
      if (runs.size || sessions.size) throw new RequestError('Предыдущая запись ещё не завершена.', 409);
      return send(response, 201, await prepareTake(data, directoryFor(data?.directory)));
    }
    const match = /^\/api\/takes\/([a-f0-9-]{36})(?:\/(\d)\/(\d)\/(\d+)|\/(finish|abandon|discard))?$/.exec(url);
    const session = match && sessions.get(match[1]);
    if (!session || request.method !== 'POST') throw new RequestError('Запись не найдена.', 404);
    if (session.busy) throw new RequestError('Идёт сохранение записи.', 409);
    if (match[5] === 'abandon') {
      await cancelWriters(session);
      sessions.delete(session.id);
      return send(response, 200, { scratch: session.scratch });
    }
    if (match[5] === 'discard') {
      if (!session.segment || session.outputs.some(output => output.streams.some(stream => stream.busy))) {
        throw new RequestError('Этап ещё записывается.', 409);
      }
      session.busy = true;
      try {
        await cancelWriters(session);
        await removeScratch(session);
        await recovery.finish(session.scratch);
        await rmdir(session.directory).catch(() => {});
        await rmdir(dirname(session.directory)).catch(() => {});
        return send(response, 200, { discarded: true });
      } finally { sessions.delete(session.id); }
    }
    if (match[5] === 'finish') {
      const data = await jsonBody(request);
      if (session.busy || session.outputs.some(output => output.streams.some(stream => stream.busy))) throw new RequestError('Идёт запись данных.', 409);
      session.busy = true;
      session.activeMs = typeof data?.activeMs === 'number' ? Math.max(0, data.activeMs) : 0;
      const gap = data?.longestGap;
      if (Number.isFinite(gap?.ms) && Number.isFinite(gap.at) && gap.at >= 0 &&
          gap.ms >= Math.max(100, 3000 / session.fps) && gap.at + gap.ms <= session.activeMs + 1) {
        session.longestGap = { at: Math.round(gap.at), ms: Math.round(gap.ms) };
      }
      const results = [];
      try {
        await Promise.all(session.outputs.map(async output => {
          if (!output.writer) return;
          try { output.stats = await output.writer.finish(session.activeMs); }
          catch (error) { output.encodingError = error; }
        }));
        for (const [index, output] of session.outputs.entries()) {
          const timing = data?.streams?.[index];
          output.streams.forEach((stream, streamIndex) => {
            stream.offset = Math.max(0, Math.min(2500, Number(timing?.[streamIndex]?.offset) || 0));
            stream.codec = timing?.[streamIndex]?.codec === 'h264' ? 'h264' : 'vp8';
          });
          try {
            if (output.encodingError) throw output.encodingError;
            if (output.encoding?.encoder==='gpu_h264') {
              const {frames,dropped,durationMs,repeated=0}=data.gpuStats?.[index] ?? {};
              if (output.streams[0].codec!=='h264' || !Number.isSafeInteger(frames) || frames<1 ||
                  !Number.isSafeInteger(dropped) || dropped<0) throw Error('Некорректная запись GPU H.264.');
              output.stats={encoder:'GPU H.264',frames,dropped,repeated:Number.isSafeInteger(repeated) && repeated>=0 ? Math.min(frames,repeated) : 0};
              if (Number.isFinite(durationMs) && durationMs > 0 &&
                  Math.abs(durationMs - (frames + dropped) * 1000 / session.fps) < 1)
                output.stats.durationMs = durationMs;
            }
            if (output.stats?.durationMs) output.streams[0].durationMs = output.stats.durationMs;
            results.push(await mux(ffmpeg.path, session, output, index));
          }
          catch (error) { results.push({ name: output.name, error: error.message, scratch: session.scratch }); }
        }
        if (results.every(result => !result.error)) {
          await recovery.finish(session.scratch);
          await removeScratch(session).catch(() => {});
        }
        const completed = session.segment ? results.map(result => ({ ...result,
          scene: session.segment.scene, stage: session.segment.stage, index: session.segment.index })) : results;
        await history.add(completed, 'Запись', session.activeMs);
        return send(response, 200, { results: completed });
      } finally {
        sessions.delete(session.id);
      }
    }
    const output = session.outputs[Number(match[2])];
    const stream = output?.streams[Number(match[3])];
    if (!stream) throw new RequestError('Поток не найден.', 404);
    const sequence = Number(match[4]);
    if (stream.busy || sequence !== stream.sequence) throw new RequestError('Нарушен порядок записи фрагментов.', 409);
    stream.busy = true;
    try {
      const writer = match[3] === '0' && output.writer;
      const chunk = await readBody(request, writer ? 3840 * 2160 * 4 : MAX_CHUNK);
      if (!chunk.length) throw new RequestError('Пустой фрагмент.');
      let progress;
      if (writer) {
        progress = await writer.frame(chunk,request.headers['x-pixel-format'],Number(request.headers['x-frame-index']));
        if (sequence % 30 === 0) stream.written = (await stat(stream.path).catch(() => null))?.size ?? 0;
      } else {
        await writeFile(stream.path, chunk, { flag: 'a' });
        session.bytes += chunk.length;
      }
      stream.sequence++;
      return send(response, 200, { sequence, ...progress });
    } finally { stream.busy = false; }
  }

  const api = async (request, response) => {
    try { await handle(request, response); }
    catch (error) {
      if (!response.headersSent) send(response, error instanceof RequestError || error instanceof StreamError || error instanceof TwitchError
        ? error.code : 500, { error: error.message });
    }
  };
  // The trusted Electron renderer transfers frame buffers directly, avoiding HTTP copies.
  api.attachVideo = (route,port) => {
    const key = /^takes\/([a-f0-9-]{36})\/([0-4])\/0$/.exec(route);
    const session = key && sessions.get(key[1]);
    const output = session?.outputs?.[Number(key?.[2])];
    if (!output?.writer || session.busy || output.port) return port.close();
    const stream = output.streams[0];
    output.port = port;
    let tail = Promise.resolve();
    port.on('message',({data}) => {
      tail = tail.then(async () => {
        if (session.busy || !sessions.has(session.id)) throw Error('Этап уже закрыт.');
        if (!ArrayBuffer.isView(data?.buffer)) throw Error('Ошибка передачи кадра.');
        stream.busy = true;
        try {
          const progress = await output.writer.frame(data.buffer,data.format,data.index);
          if (++stream.sequence % 30 === 0) stream.written = (await stat(stream.path).catch(() => null))?.size ?? 0;
          port.postMessage(progress);
        } finally { stream.busy = false; }
      }).catch(error => port.postMessage({error:error.message}));
    });
    port.start();
  };
  api.close = () => { twitchLive.disconnect(); twitch.close(); return Promise.all([audioService.close(), streaming.close(), ...Array.from(sessions.values(),cancelWriters)]); };
  return api;
}
