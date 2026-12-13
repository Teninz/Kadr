import { execFile, spawn } from 'node:child_process';
import { mkdtemp, rmdir, unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const run = promisify(execFile);
const source = fileURLToPath(new URL('./native/WindowsAudio.cs', import.meta.url));
const compiler = join(process.env.SystemRoot ?? 'C:\\Windows', 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe');

async function build() {
  const directory = await mkdtemp(join(tmpdir(), 'obs-workbench-audio-'));
  const binary = join(directory, 'WindowsAudio.exe');
  try {
    await run(compiler, ['/nologo', '/optimize+', '/platform:x64', `/out:${binary}`, source], { windowsHide: true, timeout: 15_000 });
    return { binary, directory };
  } catch (error) {
    await unlink(binary).catch(() => {});
    await rmdir(directory).catch(() => {});
    throw Error(`Не удалось запустить захват Windows. ${error.stdout?.trim() || error.message}`);
  }
}

export function createAudioService(binaryPath) {
  let helper;
  let closed = false;
  const streams = new Set();

  async function devices() {
    if (!binaryPath || closed) return [];
    const { stdout } = await run(binaryPath, ['list'], { windowsHide: true, timeout: 5000 });
    return stdout.split(/\r?\n/).filter(Boolean).map(line => {
      const [flow, preferred, id, label] = line.split('\t');
      return { kind: flow === '0' ? 'desktop' : 'microphone', preferred: preferred === '1', id,
        name: Buffer.from(label, 'base64').toString('utf8') || 'Аудиоустройство Windows' };
    });
  }

  async function capture(kind, response, endpoint) {
    if (endpoint && !/^[a-zA-Z0-9+/]{1,2048}={0,2}$/.test(endpoint)) throw Error('Некорректный идентификатор устройства.');
    if (closed || streams.size >= 4) throw Error('Каналы захвата Windows заняты.');
    const slot = {};
    streams.add(slot);
    const cancel = () => slot.child?.kill();
    response.once('close', cancel);
    try {
      helper ??= binaryPath ? Promise.resolve({ binary: binaryPath })
        : build().catch(error => { helper = undefined; throw error; });
      const { binary } = await helper;
      if (response.destroyed || closed) return;
      const child = spawn(binary, endpoint ? [kind, endpoint] : [kind], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
      child.stdin.on('error', () => {});
      slot.child = child;
      let errorText = '';
      let started = false;
      const exit = new Promise(resolve => {
        child.once('close', code => resolve(code));
        child.once('error', error => { errorText += error.message; });
      });
      child.stderr.setEncoding('utf8');
      child.stderr.on('data', chunk => { errorText = (errorText + chunk).slice(-900); });
      const timeout = setTimeout(cancel, 4500);
      async function* pcm() {
        let header = Buffer.alloc(0);
        for await (const chunk of child.stdout) {
          if (started) { yield chunk; continue; }
          header = Buffer.concat([header, chunk]);
          if (header.length < 4) continue;
          const nameSize = header.readUInt32LE(0);
          if (nameSize > 4096) throw Error('Некорректный ответ захвата Windows.');
          if (header.length < nameSize + 4) continue;
          const device = header.toString('utf8', 4, nameSize + 4);
          response.writeHead(200, {
            'Content-Type': 'application/octet-stream', 'Cache-Control': 'no-store',
            'X-Workbench-Device': encodeURIComponent(device), 'X-Content-Type-Options': 'nosniff',
          });
          response.flushHeaders();
          started = true;
          clearTimeout(timeout);
          const samples = header.subarray(nameSize + 4);
          if (samples.length) yield samples;
        }
        const code = await exit;
        if (!started) throw Error(errorText.trim() || `Устройство Windows недоступно (${code ?? 'тайм-аут'}).`);
      }
      const iterator = pcm();
      let first;
      // A quiet render endpoint may have no PCM packets. Establish the HTTP response as soon as the device opens.
      const data = (async function* () {
        if (first && !first.done) yield first.value;
        yield* iterator;
      })();
      try {
        first = await iterator.next();
        await pipeline(Readable.from(data), response);
      } catch (error) {
        if (!response.destroyed) throw error;
      } finally {
        clearTimeout(timeout);
        child.kill();
        await exit;
      }
    } finally {
      response.off('close', cancel);
      streams.delete(slot);
    }
  }

  async function close() {
    closed = true;
    await Promise.all([...streams].map(({ child }) => child && new Promise(resolve => {
      if (child.exitCode !== null || child.signalCode !== null) return resolve();
      child.once('close', resolve);
      child.kill();
    })));
    const compiled = await helper?.catch(() => null);
    if (compiled?.directory) {
      await unlink(compiled.binary).catch(() => {});
      await rmdir(compiled.directory).catch(() => {});
    }
  }

  return { capture, devices, close };
}
