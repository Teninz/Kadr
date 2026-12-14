import { execFile, spawn } from 'node:child_process';
import { randomFillSync, randomUUID } from 'node:crypto';
import { connect, isIP } from 'node:net';
import { connect as connectTls } from 'node:tls';
import { cpus, totalmem } from 'node:os';
import { createInterface } from 'node:readline';
import { promisify } from 'node:util';
import { setTimeout as wait } from 'node:timers/promises';
import { canTestStreamNetwork, readStreamProfile, recommendStreams, streamEndpoint, streamPlatforms, twitchEndpoint } from './ui/stream-config.js';

const run = promisify(execFile);
const manualEncoders = ['h264_nvenc', 'h264_qsv', 'h264_amf', 'libx264'];
const streamKeyPattern = /^[\w~.+=-]{1,512}$/;

export class StreamError extends Error {
  constructor(message, code = 400) {
    super(message);
    this.code = code;
  }
}

function endpoint(data) {
  const provider = data?.provider;
  if (!Object.hasOwn(streamPlatforms, provider)) throw new StreamError('Выберите площадку.');
  const profile = readStreamProfile(provider, data.profile);
  const address = streamEndpoint(profile);
  const scope = profile.server === 'manual' ? `${provider}/${address}` : provider;
  return { provider, profile, address, scope };
}

function encoderArgs(id, preset, fps, keyframe, bitrate) {
  const index = { fast: 0, balanced: 1, quality: 2 }[preset];
  const args = ['-c:v', id, '-b:v', `${bitrate}k`, '-maxrate', `${bitrate}k`, '-minrate', `${bitrate}k`,
    '-bufsize', `${2 * bitrate}k`, '-g', String(fps * keyframe), '-bf', '0'];
  if (id === 'h264_nvenc') return [...args, '-preset', ['p3', 'p4', 'p5'][index], '-tune', 'll', '-rc', 'cbr', '-forced-idr', '1'];
  if (id === 'h264_qsv') return [...args, '-preset', ['fast', 'medium', 'slow'][index], '-pix_fmt', 'nv12'];
  if (id === 'h264_amf') return [...args, '-quality', ['speed', 'balanced', 'quality'][index], '-rc', 'cbr'];
  return [...args, '-preset', ['veryfast', 'faster', 'fast'][index], '-tune', 'zerolatency',
    '-x264-params', 'nal-hrd=cbr:scenecut=0', '-threads:v', '4'];
}

function streamOutputArgs(profile, encoder, audio, vod = false) {
  return ['-map', '0:v:0', '-map', audio, ...(vod ? ['-map', '1:a:0'] : []), '-r', String(profile.fps), '-pix_fmt', 'yuv420p',
    ...encoderArgs(encoder, profile.preset, profile.fps, profile.keyframe, profile.bitrate),
    '-af', 'aresample=async=1000:first_pts=0', '-c:a', 'aac', '-b:a', `${profile.audioRate}k`, '-ar', String(profile.sampleRate),
    '-ac', '2', '-f', 'flv', '-flvflags', 'no_duration_filesize'];
}

export function liveArgs(profile, encoder, vod) {
  if (encoder==='gpu_h264') {
    // The AVC stream already carries capture PTS and keyframes. Do not
    // resample it to a fake constant frame rate, decode or encode it again.
    const audio=pipe=>['-thread_queue_size','256','-f','webm','-probesize','32k','-analyzeduration','150000','-i',pipe];
    return ['-hide_banner','-loglevel','warning','-nostats','-nostdin','-stats_period','0.5','-progress','pipe:1',
      '-thread_queue_size','256','-f','matroska','-probesize','64k','-analyzeduration','350000','-i','pipe:0',
      ...audio('pipe:3'),...(vod?audio('pipe:4'):[]),
      '-map','0:v:0','-map','1:a:0',...(vod?['-map','2:a:0']:[]),'-c:v','copy',
      '-af','aresample=async=1000:first_pts=0','-c:a','aac','-b:a',profile.audioRate+'k',
      '-ar',String(profile.sampleRate),'-ac','2','-f','flv','-flvflags','no_duration_filesize','-rw_timeout','8000000'];
  }
  return ['-hide_banner', '-loglevel', 'warning', '-nostats', '-nostdin', '-stats_period', '0.5', '-progress', 'pipe:1',
    '-thread_queue_size', '256', '-f', 'webm', '-probesize', '64k', '-analyzeduration', '350000', '-i', 'pipe:0',
    ...(vod ? ['-thread_queue_size', '256', '-f', 'webm', '-probesize', '32k', '-analyzeduration', '150000', '-i', 'pipe:3'] : []),
    ...streamOutputArgs(profile, encoder, '0:a:0', vod), '-rw_timeout', '8000000'];
}

function observeProgress(stdout, consume) {
  const lines = createInterface({ input: stdout });
  let stats = {};
  lines.on('line', line => {
    const index = line.indexOf('=');
    if (index < 0) return;
    stats[line.slice(0, index)] = line.slice(index + 1);
    if (line.startsWith('progress=')) {
      consume(stats);
      stats = {};
    }
  });
  return lines;
}

async function bench(ffmpeg, id, frames, profile) {
  const start = performance.now();
  const { width, height, fps, preset, keyframe, bitrate } = profile;
  try {
    await run(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-nostdin', '-filter_threads', '2', '-f', 'lavfi',
      '-i', `testsrc2=s=${width}x${height}:r=${fps}`, '-frames:v', String(frames),
      ...encoderArgs(id, preset, fps, keyframe, bitrate), '-f', 'null', '-'],
    { windowsHide: true, timeout: 4200, maxBuffer: 32_000 });
    return { id, available: true, fps: Math.round(frames * 1000 / Math.max(1, performance.now() - start)) };
  } catch { return { id, available: false, fps: 0 }; }
}

async function chooseEncoder(path, profile) {
  if (profile.encoder !== 'auto') return profile.encoder;
  for (const id of manualEncoders.slice(0, -1)) {
    if ((await bench(path, id, 4, profile)).available) return id;
  }
  return 'libx264';
}

function probeFailure(error, secure) {
  if (['ENOTFOUND', 'EAI_AGAIN'].includes(error.code)) return 'DNS не разрешил адрес';
  if (error.code === 'ECONNREFUSED') return 'Соединение отклонено';
  if (/CERT|SELF_SIGNED/.test(error.code ?? '')) return 'Сертификат не прошёл проверку';
  if (/^ERR_SSL.*ALERT|^ERR_TLS_ALERT/.test(error.code ?? '')) return 'Сервер отклонил TLS';
  if (/^(ERR_SSL|ERR_TLS)/.test(error.code ?? '')) return 'Не удалось установить TLS';
  return secure ? 'Соединение для TLS прервано' : 'Соединение прервано';
}

export function probeStream(address, handshake = false) {
  const url = new URL(address);
  const secure = url.protocol === 'rtmps:';
  const host = url.hostname.replace(/^\[|\]$/g, '');
  return new Promise(resolve => {
    const start = performance.now();
    const options = { host, port: Number(url.port) || (secure ? 443 : 1935) };
    const socket = secure ? connectTls({ ...options, ...(isIP(host) ? {} : { servername: host }) }) : connect(options);
    const complete = (error = '') => {
      clearTimeout(timeout);
      socket.destroy();
      resolve({ latency: error ? null : Math.round(performance.now() - start), error });
    };
    const timeout = setTimeout(() => complete('Истекло время ожидания'), handshake ? 3200 : 2400);
    socket.once('error', error => complete(probeFailure(error, secure)));
    socket.once('end', () => complete(handshake ? 'Сервер не ответил по RTMP' : 'Соединение закрыто'));
    socket.once(secure ? 'secureConnect' : 'connect', () => {
      if (!handshake) { complete(); return; }
      const reply = Buffer.alloc(3073);
      let length = 0;
      let echoSent = false;
      socket.on('data', chunk => {
        const before = length;
        length += chunk.copy(reply, length);
        if (reply[0] !== 3) { complete('Некорректный ответ RTMP'); return; }
        if (before < 1537 && length >= 1537) {
          socket.write(reply.subarray(1, 1537), error => {
            if (error) { complete(probeFailure(error, secure)); return; }
            echoSent = true;
            if (length === reply.length) complete();
          });
        }
        if (length === reply.length && echoSent) complete();
      });
      const hello = randomFillSync(Buffer.alloc(1537));
      hello[0] = 3;
      hello.fill(0, 1, 9);
      socket.write(hello);
    });
  });
}

async function checkServer(label, address, server, handshake = false) {
  const samples = [];
  let error = '';
  for (let i = 0; i < 3; i++) {
    const result = await probeStream(address, handshake);
    if (result.latency !== null) samples.push(result.latency);
    else error = result.error;
  }
  samples.sort((a, b) => a - b);
  return { label, server, address, count: samples.length, latency: samples[Math.floor(samples.length / 2)] ?? null,
    spread: samples.length ? samples.at(-1) - samples[0] : null, transport: address.startsWith('rtmps:') ? 'rtmps' : 'rtmp',
    error: samples.length === 3 ? '' : error };
}

const rejectedBroadcast = stderr => /denied|unauthori|invalid.*key|badname|publish.*fail|forbidden/i.test(stderr);

function classify(stderr) {
  if (rejectedBroadcast(stderr)) {
    return 'Сервер отклонил эфир. Проверьте ключ и доступ к трансляциям на площадке.';
  }
  if (/connect|network|timed out|broken pipe|input\/output|certificate/i.test(stderr)) {
    return 'Связь с сервером трансляции прервалась. Проверьте адрес и исходящее соединение.';
  }
  return 'Обработчик трансляции прервался. Проверьте сервер или выберите другой кодировщик.';
}

export function createStreamingService(vault, twitch) {
  const keys = new Map();
  let opening = false;
  let scanning = false;
  let testing = false;
  let testProcess;
  let current;
  let closed = false;

  async function savedKey(profile, scope) {
    const key = profile.auth === 'account' ? await twitch.key() : keys.get(scope) || (vault?.persistent() && await vault.get(scope));
    if (!key || !streamKeyPattern.test(key)) throw new StreamError('Сохраните ключ трансляции в настройках.');
    return key;
  }

  async function credentials(data) {
    const { profile, scope, address } = endpoint(data);
    const stored = vault?.persistent() || false;
    if (!address) return { saved: false, stored };
    if (profile.auth === 'account') {
      const { login } = await twitch.status();
      return { saved: Boolean(login), stored, login };
    }
    if (Object.hasOwn(data, 'key')) {
      const key = data.key;
      if (key !== null && (typeof key !== 'string' || !streamKeyPattern.test(key))) {
        throw new StreamError('Вставьте ключ из кабинета площадки без пробелов и без адреса.');
      }
      if (vault && (stored || key === null)) await vault.set(scope, key);
      if (key === null) keys.delete(scope);
      else keys.set(scope, key);
    }
    return { saved: Boolean(keys.get(scope) || (stored && await vault.get(scope))), stored };
  }

  async function scan(path, data) {
    if (closed || testing || scanning || opening || (current && !current.ended)) throw new StreamError('Сканирование доступно между эфирами и тестами.', 409);
    scanning = true;
    try {
      const { provider, profile, address } = endpoint(data);
      const targets = streamPlatforms[provider].servers.map(([label, server]) => ({ label, server }));
      if (profile.server === 'manual' && address) targets.push({ label: 'Мой сервер', server: 'manual' });
      const network = Promise.all(targets.map(async ({ label, server }) => {
        const routes = provider === 'twitch'
          ? await Promise.all(['rtmps', 'rtmp'].map(transport => checkServer(label, twitchEndpoint(server, transport), server, true)))
          : [await checkServer(label, server === 'manual' ? address : server, server)];
        return { label, routes };
      }));
      const encoders = [];
      for (const id of manualEncoders) {
        encoders.push(await bench(path, id, 48, { ...profile, width: 1280, height: 720, fps: 30, preset: 'fast' }));
      }
      const servers = await network;
      const score = row => row.latency + row.spread * .6 + (3 - row.count) * 800;
      const best = servers.flatMap(server => server.routes).filter(row => row.count >= 2).sort((a, b) =>
        Number(b.transport === 'rtmps') - Number(a.transport === 'rtmps') || score(a) - score(b))[0] ?? null;
      const cores = cpus();
      return { cpu: cores[0]?.model ?? '', threads: cores.length, memory: Math.round(totalmem() / 2 ** 30),
        encoders, servers, best, recommendations: recommendStreams(provider, profile, encoders, best) };
    } finally { scanning = false; }
  }

  async function test(path, data) {
    if (closed || testing || scanning || opening || (current && !current.ended)) {
      throw new StreamError('Завершите эфир, сканирование или текущий тест.', 409);
    }
    testing = true;
    try {
      const { provider, profile, address, scope } = endpoint(data);
      const network = data.mode === 'network';
      if (!['local', 'network'].includes(data.mode) || (network && !canTestStreamNetwork(provider, profile))) {
        throw new StreamError('Проверка отправки доступна для Twitch и локального сервера RTMP(S).');
      }
      let output = 'pipe:3';
      if (network) {
        const key = await savedKey(profile, scope);
        output = `${address}/${key}${provider === 'twitch' ? '?bandwidthtest=true' : ''}`;
      }
      const encoder = await chooseEncoder(path, profile);
      if (closed) throw new StreamError('Приложение закрывается.', 409);
      const pace = network ? ['-re'] : [];
      const args = ['-hide_banner', '-loglevel', 'warning', '-nostats', '-nostdin', '-stats_period', '0.5', '-progress', 'pipe:1',
        ...pace, '-f', 'lavfi', '-i', `testsrc2=s=${profile.width}x${profile.height}:r=${profile.fps}`,
        ...pace, '-f', 'lavfi', '-i', `anoisesrc=color=pink:amplitude=0.08:r=${profile.sampleRate}`,
        '-t', '10', ...streamOutputArgs(profile, encoder, '1:a:0'), '-rw_timeout', '8000000'];
      if (network && address.startsWith('rtmps:')) args.push('-tls_verify', '1');
      const child = spawn(path, [...args, output], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe', 'pipe'] });
      testProcess = child;
      let stderr = '';
      let encodedBytes = 0;
      let stats = {};
      let firstSample;
      let lastSample;
      let timedOut = false;
      const lines = observeProgress(child.stdout, next => {
        stats = next;
        const bytes = Number(next.total_size);
        const mediaMs = Number(next.out_time_us) / 1000;
        if (bytes > 0 && mediaMs > 0) {
          const sample = { bytes, time: performance.now(), mediaMs };
          firstSample ??= sample;
          lastSample = sample;
        }
      });
      child.stdio[3].on('data', chunk => { encodedBytes += chunk.length; });
      child.stderr.setEncoding('utf8').on('data', chunk => { stderr = (stderr + chunk).slice(-3500); });
      const timer = setTimeout(() => { timedOut = true; child.kill(); }, 33_000);
      try {
        const code = await new Promise((resolve, reject) => {
          child.once('error', () => reject(new StreamError('Не удалось запустить FFmpeg для проверки.', 502)));
          child.once('close', resolve);
        });
        if (timedOut) throw new StreamError('Тест не успел обработать или отправить поток за 33 секунды.', 504);
        if (code !== 0) throw new StreamError(network ? classify(stderr) : 'Кодировщик не смог обработать выбранный режим.', 502);
        const mediaMs = Number(stats.out_time_us) / 1000;
        const bytes = network ? Number(stats.total_size) : encodedBytes;
        if (!(mediaMs >= 9500 && bytes > 0)) throw new StreamError('Тест завершился без достаточных данных для измерения.', 502);
        const sampleMs = lastSample && lastSample.time - firstSample.time;
        const sentKbps = network && sampleMs >= 1000 ? Math.round((lastSample.bytes - firstSample.bytes) * 8 / sampleMs) : null;
        return { mode: data.mode, encoder, kbps: Math.round(bytes * 8 / mediaMs), sentKbps,
          speed: Number.parseFloat(stats.speed) || null, seconds: Math.round(mediaMs / 1000) };
      } finally {
        clearTimeout(timer);
        lines.close();
        testProcess = undefined;
      }
    } finally { testing = false; }
  }

  async function start(path, data) {
    if (closed || opening || scanning || testing || (current && !current.ended)) throw new StreamError('Подготовка, тест или другой эфир уже выполняется.', 409);
    opening = true;
    try {
      const { profile, address, scope } = endpoint(data);
      if (!address) throw new StreamError('Укажите адрес сервера RTMP или RTMPS.');
      const key = await savedKey(profile, scope);
      const direct=data.directAVC===true && profile.directAVC;
      const encoder = direct ? 'gpu_h264' : await chooseEncoder(path, profile);
      if (closed) throw new StreamError('Приложение закрывается.', 409);
      const vod = data.provider === 'twitch' && data.vod === true;
      const args = liveArgs(profile, encoder, vod);
      if (address.startsWith('rtmps:')) args.push('-tls_verify', '1');
      const child = spawn(path, [...args, `${address}/${key}`], { windowsHide: true, stdio: Array(3+Number(vod)+Number(direct)).fill('pipe') });
      const session = { id: randomUUID(), child, encoder, phase: profile.delay ? 'buffering' : 'connecting', sequence: 0, busy: false,
        bufferUntil: Date.now() + profile.delay * 1000,
        error: '', frames: 0, outMs: 0, kbps: null, speed: null, lastFrameAt: Date.now() };
      current = session;
      if (direct) session.audio = { sequence:0, busy:false, pipe:child.stdio[3] };
      if (vod) session.vod = { sequence:0, busy:false, pipe:child.stdio[direct ? 4 : 3] };
      for (const pipe of child.stdio.slice(3)) pipe.on('error',()=>{});
      let stderr = '';
      let lastMeasurement;
      const lines = observeProgress(child.stdout, stats => {
        const frames = Number(stats.frame);
        const out = Number(stats.out_time_us) / 1000;
        const bytes = Number(stats.total_size);
        if (frames > session.frames && Number.isFinite(out) && out > 0) {
          session.lastFrameAt = Date.now();
          session.frames = frames;
          session.outMs = out;
          if (!session.stopping) session.phase = 'live';
          if (lastMeasurement && bytes > lastMeasurement.bytes && out > lastMeasurement.out) {
            session.kbps = Math.round((bytes - lastMeasurement.bytes) * 8 / (out - lastMeasurement.out));
          }
          if (Number.isFinite(bytes)) lastMeasurement = { bytes, out };
          session.speed = Number.parseFloat(stats.speed) || null;
        }
      });
      child.stderr.setEncoding('utf8').on('data', chunk => { stderr = (stderr + chunk).slice(-3500); });
      child.stdin.on('error', () => {});
      child.once('error', () => { session.error = 'Не удалось запустить FFmpeg для трансляции.'; });
      const watchdog = setInterval(() => {
        if (session.stopping || Date.now() - Math.max(session.bufferUntil, session.lastFrameAt) < 22000) return;
        session.error = 'Сервер или кодировщик слишком долго не принимал кадры.';
        child.kill();
      }, 1000);
      session.done = new Promise(resolve => child.once('close', code => {
        clearInterval(watchdog);
        lines.close();
        session.ended = true;
        session.rejected = rejectedBroadcast(stderr);
        if (!session.stopping || code !== 0) session.error ||= classify(stderr);
        session.phase = session.error ? 'failed' : 'idle';
        resolve();
      }));
      return { id: session.id, encoder };
    } finally { opening = false; }
  }

  function status(id) {
    const session = current;
    if (!session || session.id !== id) throw new StreamError('Сеанс трансляции завершён.', 404);
    const { phase, error, encoder, frames, outMs, kbps, speed } = session;
    return { phase, error, encoder, frames, outMs, kbps, speed, rejected: Boolean(session.rejected),
      bufferMs: Math.max(0, session.bufferUntil - Date.now()) };
  }

  async function chunk(id, sequence, bytes, vod = false) {
    status(id);
    const session = current;
    if (session.ended || session.stopping) throw new StreamError(session.error || 'Эфир завершён.', 409);
    const lane = vod==='audio' ? session.audio : vod ? session.vod : session;
    if (!lane || lane.busy || sequence !== lane.sequence || !bytes.length) throw new StreamError('Нарушен порядок фрагментов эфира.', 409);
    lane.busy = true;
    try {
      const pipe = lane.pipe ?? session.child.stdin;
      await new Promise((resolve, reject) => pipe.write(bytes, error => error ? reject(error) : resolve()));
      lane.sequence++;
    } catch { throw new StreamError(session.error || 'Обработчик перестал принимать данные.', 502); }
    finally { lane.busy = false; }
    return { sequence };
  }

  async function stop(id, abort) {
    status(id);
    const session = current;
    if (!session.ended && !session.stopping) {
      session.stopping = true;
      session.phase = 'stopping';
      if (abort) session.child.kill();
      else {
        session.child.stdin.end();
        session.vod?.pipe.end();
        session.audio?.pipe.end();
      }
    }
    await Promise.race([session.done, wait(4500, null, { ref: false })]);
    if (!session.ended) {
      session.child.kill();
      await session.done;
    }
    return status(id);
  }

  return {
    credentials, scan, test, start, status, chunk, stop,
    async close() {
      closed = true;
      testProcess?.kill();
      if (current && !current.ended) await stop(current.id, true);
    },
  };
}
