import { readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { createLocalServer } from './local-server.mjs';

const { version } = JSON.parse(await readFile(new URL('./package.json', import.meta.url), 'utf8'));
const port = Number(process.env.OBS_WORKBENCH_PORT) || 47861;
const host = `127.0.0.1:${port}`;
const origin = `http://${host}`;
const appUrl = `${origin}/?version=${encodeURIComponent(version)}`;
const profile = join(process.env.LOCALAPPDATA, 'OBS Workbench', 'Browser');
const browser = [
  join(process.env.ProgramFiles, 'Google', 'Chrome', 'Application', 'chrome.exe'),
  join(process.env['ProgramFiles(x86)'], 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
  join(process.env.LOCALAPPDATA, 'Google', 'Chrome', 'Application', 'chrome.exe'),
].find(existsSync);

// Pin the UI and recording server to the version loaded by this process.
const { server, closeAudio } = await createLocalServer(origin, version);
server.on('close', () => { closeAudio().catch(error => console.error(error.message)); });

function launch({ ownsServer = false } = {}) {
  if (!browser) {
    console.log(`Откройте в Chrome или Edge: ${appUrl}`);
    return;
  }
  const started = Date.now();
  const child = spawn(browser, [
    `--user-data-dir=${profile}`, `--app=${appUrl}`, '--no-first-run',
    '--no-default-browser-check', '--window-size=1280,900',
    '--disable-background-timer-throttling', '--disable-backgrounding-occluded-windows',
    '--disable-renderer-backgrounding', '--autoplay-policy=no-user-gesture-required',
  ], { stdio: 'ignore' });
  child.on('error', error => console.error(error.message));
  child.on('exit', code => {
    // Chromium can forward this launch to an existing browser process and exit.
    if (ownsServer && server.listening && (code !== 0 || Date.now() - started >= 1500)) server.close();
  });
}

server.on('error', async error => {
  if (error.code === 'EADDRINUSE') {
    const running = await fetch(origin, { signal: AbortSignal.timeout(1000) }).catch(() => null);
    if (running?.headers.get('X-OBS-Workbench') === '1') {
      const runningVersion = running.headers.get('X-OBS-Workbench-Version');
      if (runningVersion === version) {
        if (!process.argv.includes('--serve')) launch();
        return;
      }
      console.error(`Запущена версия ${runningVersion ?? 'предыдущего выпуска'}. Завершите запись, закройте окно и консоль приложения, затем снова откройте Start.cmd.`);
      process.exitCode = 1;
      return;
    }
  }
  console.error(error.message);
  process.exitCode = 1;
});

server.listen(port, '127.0.0.1', () => {
  console.log(`Кадр ${version} • ${origin}`);
  if (!process.argv.includes('--serve')) launch({ ownsServer: true });
});
