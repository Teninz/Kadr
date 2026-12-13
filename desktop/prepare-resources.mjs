import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { copyFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const run = promisify(execFile);
const file = name => fileURLToPath(new URL(name, import.meta.url));
const resources = file('../build-resources');
const compiler = join(process.env.SystemRoot, 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe');
const release = 'ffmpeg-9.0.2-essentials_build';
const hash = '4705843ccaaf54257c16ad90f3e952ece33c17df964ecf7bfdbb0f49c7171077';
const url = `https://www.gyan.dev/ffmpeg/builds/packages/${release}.7z`;
const scratch = await mkdtemp(join(tmpdir(), 'kadr-build-'));

try {
  const archive = join(scratch, 'ffmpeg.7z');
  if (process.env.KADR_FFMPEG_ARCHIVE) await copyFile(process.env.KADR_FFMPEG_ARCHIVE, archive);
  else await run('curl.exe', ['--fail', '--location', '--silent', '--show-error', '--max-time', '180', url, '-o', archive]);
  const checksum = createHash('sha256');
  for await (const chunk of createReadStream(archive)) checksum.update(chunk);
  if (checksum.digest('hex') !== hash) throw Error('FFmpeg archive checksum differs from the pinned release.');
  const paths = ['bin/ffmpeg.exe', 'LICENSE', 'README.txt'];
  await run('tar.exe', ['-xf', archive, '-C', scratch, ...paths.map(path => `${release}/${path}`)]);
  const ffmpeg = join(resources, 'ffmpeg');
  await mkdir(ffmpeg, { recursive: true });
  await Promise.all(paths.map(path => copyFile(join(scratch, release, path), join(ffmpeg, path.split('/').at(-1)))));
  const { stdout } = await run(join(ffmpeg, 'ffmpeg.exe'), ['-version'], { windowsHide: true });
  await writeFile(join(ffmpeg, 'BUILD.txt'), [
    'FFmpeg runs as an independent executable.',
    'Windows build by Gyan Doshi, licensed under GPLv3. See LICENSE.',
    `Binary archive: ${url}`,
    'Source: https://github.com/FFmpeg/FFmpeg/tree/946fcce07b',
    '',
    stdout,
  ].join('\n'));
  await run(compiler, ['/nologo', '/optimize+', '/platform:x64', `/out:${join(resources, 'WindowsAudio.exe')}`,
    file('../native/WindowsAudio.cs')], { windowsHide: true });
  await run(compiler, ['/nologo', '/optimize+', '/platform:x64', `/out:${join(resources, 'WindowsCamera.exe')}`,
    file('../native/WindowsCamera.cs')], { windowsHide: true });
  await import('./prepare-obs.mjs');
  console.log('Prepared FFmpeg 9.0.2 and the Windows audio and camera helpers.');
} finally {
  await rm(scratch, { recursive: true, force: true });
}
