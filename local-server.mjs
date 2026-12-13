import { createServer } from 'node:http';
import { readFile, readdir } from 'node:fs/promises';
import { createRecordingApi } from './recording-server.mjs';

const contentTypes = {
  js: 'text/javascript; charset=utf-8',
  css: 'text/css; charset=utf-8',
  png: 'image/png',
};
const csp = "default-src 'self'; img-src 'self' blob: data: https://static-cdn.jtvnw.net https://cdn.betterttv.net https://cdn.7tv.app; media-src blob:; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'";

export async function createLocalServer(origin, version, options = {}) {
  const { host } = new URL(origin);
  const ui = new URL('./ui/', import.meta.url);
  const contents = file => options.uiFiles ? options.uiFiles.get(file) : readFile(new URL(file, ui));
  const files = (options.uiFiles ? [...options.uiFiles.keys()] : await readdir(ui)).filter(name => /\.(js|css)$/.test(name));
  files.push('assets/kadr.png');
  const assets = new Map(await Promise.all(files.map(async file => [`/${file}`, {
    content: await contents(file),
    type: contentTypes[file.split('.').at(-1)],
  }])));
  assets.set('/', { content: await contents('index.html'), type: 'text/html; charset=utf-8' });
  const recordingApi = createRecordingApi(origin, options);
  const server = createServer((request, response) => {
    if (request.headers.host !== host ||
        (options.desktopKey && request.headers['x-kadr-desktop'] !== options.desktopKey)) {
      return response.writeHead(404).end();
    }
    if (request.url.startsWith('/api/')) return recordingApi(request, response);
    const path = request.url === `/?version=${encodeURIComponent(version)}` ? '/' : request.url;
    const asset = assets.get(path);
    if (request.method !== 'GET' || !asset) return response.writeHead(404).end();
    response.writeHead(200, {
      'Content-Type': asset.type,
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'X-OBS-Workbench': '1',
      'X-OBS-Workbench-Version': version,
      'Content-Security-Policy': csp,
    }).end(asset.content);
  });
  return { server, closeAudio: recordingApi.close, attachVideo: recordingApi.attachVideo };
}
