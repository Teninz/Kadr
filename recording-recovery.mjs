import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstat, mkdir, mkdtemp, readFile, readdir, rename, unlink, writeFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { promisify } from 'node:util';

const execute = promisify(execFile);
const keyOf = path => createHash('sha256').update(path.toLowerCase()).digest('hex');
const scratchName = /^\.workbench-[\w-]{6}$/;
const mediaInput = path => ['-protocol_whitelist', 'file,pipe', '-format_whitelist',
  'matroska,webm,mov,mp4,m4a,3gp,3g2,mj2', '-i', path];
const rawPath = (dir, output, track) => join(dir, (output + 1) + '-' + track + '.webm');
const children = async dir => (await readdir(dir, { withFileTypes: true }).catch(() => []))
  .filter(item => item.isDirectory()).map(item => join(dir, item.name));

async function readable(ffmpeg, path, video) {
  try {
    if (!(await lstat(path)).isFile()) return false;
    const args = video ? ['-map', '0:v:0', '-frames:v', '1', '-vf', 'scale=8:8', '-pix_fmt', 'rgb24', '-f', 'rawvideo']
      : ['-map', '0:a:0', '-frames:a', '1', '-f', 's16le'];
    const { stdout } = await execute(ffmpeg, ['-v', 'error', '-nostdin', ...mediaInput(path), ...args, 'pipe:1'],
      { windowsHide: true, encoding: 'buffer', timeout: 20000 });
    return stdout.length > 0;
  } catch { return false; }
}

// Each stage has its own journal entry. Switching stages can overlap with finalizing the last one.
export function createRecovery(root, sessions, normalize, shortName, runFFmpeg) {
  const known = new Map();
  const active = path => [...sessions.values()].some(session => session.scratch?.toLowerCase() === path.toLowerCase());
  const journal = path => join(root, keyOf(path) + '.json');
  let busy = false;

  async function begin(scratch) {
    if (!root) return;
    await mkdir(root, { recursive: true });
    await writeFile(journal(scratch), JSON.stringify({ scratch }), { flag: 'wx', flush: true });
  }
  async function finish(scratch) {
    known.delete(keyOf(scratch));
    if (root) await unlink(journal(scratch)).catch(() => {});
  }
  async function inspect(scratch) {
    if (!scratchName.test(basename(scratch)) || active(scratch)) return;
    const file = join(scratch, 'session.json');
    const info = await lstat(file);
    if (!info.isFile() || info.size > 128000 || !(await lstat(scratch)).isDirectory()) return;
    if (await lstat(join(scratch, 'recovered.json')).catch(() => null)) return;
    const data = JSON.parse(await readFile(file, 'utf8'));
    if (!Array.isArray(data.outputs) || !data.outputs.length || data.outputs.length > 5) return;
    const outputs = data.outputs.map(normalize);
    const id = keyOf(scratch);
    const item = { id, scratch, folder: dirname(scratch), date: info.mtimeMs,
      title: shortName(data.stem, 80), names: outputs.map(out => out.name) };
    known.set(id, { ...item, outputs });
    return item;
  }
  async function list(directory) {
    const paths = new Set();
    if (root) for (const name of await readdir(root).catch(() => [])) {
      if (!/^[a-f0-9]{64}\.json$/.test(name)) continue;
      try {
        const { scratch } = JSON.parse(await readFile(join(root, name), 'utf8'));
        if (basename(journal(scratch)) === name) paths.add(scratch);
      } catch { /* An incomplete entry must not hide other stages. */ }
    }
    // Older builds only wrote session.json. Scan the selected recording tree on explicit request.
    if (directory) {
      async function scan(folder, depth) {
        if (scratchName.test(basename(folder))) { paths.add(folder); return; }
        for (const path of await children(folder)) {
          if (scratchName.test(basename(path))) paths.add(path);
          else if (depth && /^(?:\d{4}-\d\d-\d\d |\d{3,} - )/.test(basename(path))) await scan(path, depth - 1);
        }
      }
      await scan(directory, 3);
    }
    const results = [];
    for (const scratch of paths) {
      const item = await inspect(scratch).catch(() => null);
      if (item) results.push(item);
    }
    return results.sort((a, b) => b.date - a.date);
  }
  async function restore(id, ffmpeg) {
    const entry = known.get(id);
    if (busy || !entry || active(entry.scratch)) throw Error('Этап недоступен или уже восстанавливается.');
    busy = true;
    try {
      const { scratch, outputs } = entry;
      const folder = await mkdtemp(join(entry.folder, 'Восстановлено-'));
      const results = [];
      for (const [index, output] of outputs.entries()) {
        const name = output.name;
        const result = { name, warnings: [] };
        results.push(result);
        try {
          const video = rawPath(scratch, index, 0);
          if (!await readable(ffmpeg, video, true)) throw Error('Нет читаемых кадров видео.');
          const args = ['-n', ...mediaInput(video)];
          const maps = ['-map', '0:v:0'];
          let count = 0;
          for (const [track, label] of output.trackNames.entries()) {
            const audio = rawPath(scratch, index, track + 1);
            if (!await readable(ffmpeg, audio, false)) {
              result.warnings.push('Не удалось прочитать дорожку «' + label + '».');
              continue;
            }
            args.push(...mediaInput(audio));
            maps.push('-map', (count + 1) + ':a:0', '-metadata:s:a:' + count, 'title=' + label);
            count++;
          }
          const path = join(folder, (index + 1) + ' - ' + shortName(name, 40) + '.mkv');
          const temp = join(folder, (index + 1) + '.partial.mkv');
          await runFFmpeg(ffmpeg, [...args, ...maps, '-c', 'copy', temp]);
          if (!await readable(ffmpeg, temp, true)) throw Error('Не удалось проверить собранное видео.');
          await rename(temp, path);
          result.path = path;
        } catch (error) { result.error = error.message; }
      }
      const complete = results.every(result => result.path && !result.warnings.length);
      if (complete) {
        await writeFile(join(scratch, 'recovered.json'), JSON.stringify({ folder, results }), { flag: 'wx' });
        await finish(scratch);
      }
      return { folder, results, complete };
    } finally { busy = false; }
  }
  async function dismiss(id) {
    const entry = known.get(id);
    if (busy || !entry || active(entry.scratch)) throw Error('Этап недоступен.');
    await finish(entry.scratch);
    return { dismissed: true };
  }
  return { begin, finish, list, restore, dismiss };
}
