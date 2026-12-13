import { randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { readFile, rename, stat, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);
export function createHistory(path) {
  let entries;
  let queue = Promise.resolve();
  let rendering = false;
  async function load() {
    if (entries) return entries;
    const raw = path && await readFile(path, 'utf8').catch(error => {
      if (error.code !== 'ENOENT') throw error;
    });
    const items = raw ? JSON.parse(raw) : [];
    if (!Array.isArray(items)) throw Error('Не удалось прочитать историю записей.');
    return entries = items;
  }
  function add(files, kind, duration = null) {
    queue = queue.then(async () => {
      const items = await load();
      const batch = [];
      for (const file of files) {
        if (!file.path || file.error) continue;
        const info = await stat(file.path).catch(() => null);
        if (!info?.isFile()) continue;
        batch.push({ id: randomUUID(), date: info.mtimeMs, name: file.name, kind, path: file.path,
          folder: dirname(file.path), bytes: info.size, duration, scene: file.scene, stage: file.stage,
          stats: file.stats, videoDeltaMs: file.sync?.videoDeltaMs, longestGap: file.sync?.longestGap,
          tracks: file.sync?.tracks, corrected: file.sync?.corrected,
          warnings: file.sync?.warnings ?? file.warnings ?? [] });
      }
      if (!batch.length) return;
      entries = [...batch, ...items].slice(0, 100);
      if (path) {
        await writeFile(path + '.tmp', JSON.stringify(entries));
        await rename(path + '.tmp', path);
      }
    }).catch(error => console.warn('История записей', error.message));
    return queue;
  }
  async function list() {
    await queue;
    return load();
  }
  async function preview(id, ffmpeg) {
    const item = (await list()).find(file => file.id === id);
    if (!item || rendering) throw Error('Предпросмотр недоступен. Повторите попытку.');
    rendering = true;
    try {
      // Use the first local segment for HLS. Never follow links from a playlist.
      const source = item.path.replace(/\.m3u8$/i, '-00000.ts');
      if (!(await stat(source).catch(() => null))?.isFile()) throw Error();
      const { stdout } = await run(ffmpeg, ['-v', 'error', '-nostdin', '-protocol_whitelist', 'file,pipe',
        '-format_whitelist', 'matroska,webm,mov,mp4,m4a,3gp,3g2,mj2,mpegts,flv', '-i', source,
        '-map', '0:v:0', '-map', '0:a:0?', '-t', '6', '-vf', 'fps=20,scale=640:360:force_original_aspect_ratio=decrease:force_divisible_by=2',
        '-c:v', 'libx264', '-threads:v', '2', '-preset', 'veryfast', '-pix_fmt', 'yuv420p', '-crf', '25',
        '-c:a', 'aac', '-ac', '2', '-b:a', '96k', '-movflags', 'frag_keyframe+empty_moov+default_base_moof',
        '-f', 'mp4', 'pipe:1'], { windowsHide: true, encoding: 'buffer', timeout: 20000, maxBuffer: 12 * 1024 * 1024 });
      if (!stdout.length) throw Error();
      return stdout;
    } catch { throw Error('Предпросмотр недоступен. Проверьте, остался ли файл в папке записи.'); }
    finally { rendering = false; }
  }
  return { add, list, preview };
}
