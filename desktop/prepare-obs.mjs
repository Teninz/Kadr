import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { cp, copyFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { prepareQt } from './prepare-qt.mjs';

const run = promisify(execFile);
const path = name => fileURLToPath(new URL(name, import.meta.url));
const resources = path('../build-resources');
const scratch = await mkdtemp(join(tmpdir(), 'kadr-obs-build-'));
const obsVersion = '33.0.1';
const release = `https://github.com/obsproject/obs-studio/releases/download/${obsVersion}/OBS-Studio-${obsVersion}-Windows-x64.zip`;
const source = `https://github.com/obsproject/obs-studio/archive/refs/tags/${obsVersion}.zip`;
const zigVersion = '0.14.1';
const zigName = `zig-x86_64-windows-${zigVersion}`;
const redist = 'https://download.visualstudio.microsoft.com/download/pr/78d061c5-9ef3-42ab-98ed-3309d1095dc4/9C02C9ED120F671B900E6B9471D890E3B2414117A7E53F4AE2E855466FA2B7C9/VC_redist.x64.exe';
const obsLibraries = ['obs.dll', 'libobs-d3d11.dll', 'libobs-winrt.dll', 'avcodec-62.dll', 'avformat-62.dll', 'avutil-60.dll',
  'swscale-9.dll', 'swresample-6.dll', 'zlib.dll', 'w32-pthreads.dll', 'libx264-164.dll', 'libcurl.dll', 'srt.dll', 'librist.dll'];

async function archive(file, url, checksum, override) {
  const destination = override || join(scratch, file);
  if (!override) {
    try { await run('curl.exe', ['--fail', '--location', '--silent', '--show-error', '--max-time', '600', url, '-o', destination]); }
    catch {
      await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
        'Invoke-WebRequest -UseBasicParsing -Uri $env:KADR_BUILD_URL -OutFile $env:KADR_BUILD_ARCHIVE'],
      { env: { ...process.env, KADR_BUILD_URL: url, KADR_BUILD_ARCHIVE: destination }, timeout: 600000 });
    }
  }
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(destination)) hash.update(chunk);
  if (hash.digest('hex') !== checksum) throw Error(`Unexpected SHA-256 for ${file}.`);
  return destination;
}

try {
  const zip = await archive('obs-runtime.zip', release, '0d9436451c2d772b33428e3fdae9776f071895c335de17283176306fb72651d3', process.env.KADR_OBS_ARCHIVE);
  const zig = await archive('zig.zip', `https://ziglang.org/download/${zigVersion}/${zigName}.zip`,
    '554f5378228923ffd558eac35e21af020c73789d87afeabf4bfd16f2e6feed2c', process.env.KADR_ZIG_ARCHIVE);
  const sourceZip = await archive('obs-source.zip', source,
    '0f228b960c099c6f6bca9f09a0c3516f14fdf1dd96e1d4702145c5d3ba8cba31', process.env.KADR_OBS_SOURCE_ARCHIVE);
  const redistributable = await archive('VC_redist.x64.exe', redist,
    '9c02c9ed120f671b900e6b9471d890e3b2414117a7e53f4ae2e855466fa2b7c9', process.env.KADR_VC_REDIST);
  const folders = ['data/libobs','core/win-capture','core/obs-filters'];
  await run('tar.exe', ['-xf', zip, '-C', scratch, '--exclude', '*.pdb', ...obsLibraries.map(file => `bin/64bit/${file}`), ...folders]);
  await run('tar.exe', ['-xf', zig, '-C', scratch]);
  await run('tar.exe', ['-xf', sourceZip, '-C', scratch, `obs-studio-${obsVersion}/COPYING`]);
  const runtime = join(resources, 'ObsRuntime');
  await mkdir(runtime, { recursive: true });
  for (const folder of ['bin', 'data','core']) await cp(join(scratch, folder), join(runtime, folder), { recursive: true, force: true });
  await copyFile(join(scratch, `obs-studio-${obsVersion}`, 'COPYING'), join(runtime, 'COPYING'));
  await copyFile(redistributable, join(runtime, 'VC_redist.x64.exe'));
  await writeFile(join(runtime, 'THIRD-PARTY.txt'), [
    `OBS Project, libobs ${obsVersion} and its Windows runtime libraries from the official OBS Studio release.`,
    'libobs, obs-filters and win-capture are distributed under the GNU General Public License, version 2 or later. See COPYING.',
    `Binary release: ${release}`,
    `Source: ${source}`,
    'Official build dependencies and recipes: https://github.com/obsproject/obs-deps',
    `Microsoft Visual C++ Redistributable x64 v14: ${redist}`,
    '',
    'The Kadr native plugin host and frontend adapters are supplied in HostSource. See also ../ObsQt/NOTICE.txt.',
  ].join('\n'));
  await prepareQt(resources,scratch,archive);
  const native = ['ObsSourceHost.cs', 'GameTextures.cs', 'ObsSourceProperties.cs', 'ObsFilterHost.cs', 'ObsFrontend.c','ObsQtHost.cs','ObsQtFrontend.cpp'];
  const hostSource = join(runtime, 'HostSource');
  await mkdir(hostSource, { recursive: true });
  await Promise.all(native.map(file => copyFile(path(`../native/${file}`), join(hostSource, file))));
  const compiler = join(process.env.SystemRoot, 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe');
  await run(compiler, ['/nologo', '/optimize+', '/platform:x64', '/r:System.Drawing.dll', '/r:System.Web.Extensions.dll',
    '/r:System.IO.Compression.dll', '/r:System.IO.Compression.FileSystem.dll', `/out:${join(resources, 'ObsSourceHost.exe')}`,
    ...native.filter(file => file.endsWith('.cs')).map(file => path(`../native/${file}`))]);
  const frontend = join(resources, 'ObsFrontend');
  const dll = 'obs-frontend-api.dll';
  await mkdir(frontend, { recursive: true });
  await run(join(scratch, zigName, 'zig.exe'), ['cc', '-target', 'x86_64-windows-gnu', '-shared', '-O2', '-s',
    path('../native/ObsFrontend.c'), '-o', join(scratch, dll), '-luser32']);
  await copyFile(join(scratch, dll), join(frontend, dll));
  console.log(`Prepared and compiled the standalone libobs ${obsVersion} plugin host.`);
} finally {
  await rm(scratch, { recursive: true, force: true });
}
