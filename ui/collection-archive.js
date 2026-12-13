import { kText } from './i18n.js';
// A length-prefixed UTF-8 manifest followed by the original media, once per asset.
// Blob slices keep large recordings out of the JS heap.
const magic = 'KADR0001';
const limit = 16 * 1024 * 1024;
const block = 8 * 1024 * 1024;
const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: true });

export function mediaSources(project) {
  return project.scenes.flatMap(scene => scene.sources).filter(item => ['image', 'media'].includes(item.type));
}

export function shareable(project) {
  const copy = structuredClone(project);
  for (const source of copy.recording.defaultAudio ?? []) {
    delete source.listen;
    delete source.obsAudio;
  }
  for (const scene of copy.scenes) for (const source of scene.sources) {
    delete source.appKey;
    delete source.listen;
    source.obsSettings = '{}';
    delete source.obsAudio;
    delete source.obsVideo;
    source.widgetUrl = source.deviceId = source.captureLabel = '';
    if (source.type === 'game') source.gameTarget = '';
    if (source.type === 'obs-plugin') source.autoConnect = false;
  }
  for (const profile of Object.values(copy.streaming.profiles)) {
    profile.address = '';
    if (profile.chat) profile.chat.target = '';
    if (profile.auth) profile.auth = 'key';
    delete profile.clientId;
  }
  copy.recording.directory = '';
  copy.recording.globalKeys = [];
  return copy;
}

async function checksum(blob) {
  const parts = [];
  for (let i = 0; i < blob.size; i += block) {
    const bytes = await blob.slice(i, i + block).arrayBuffer();
    parts.push(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)));
  }
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', await new Blob(parts).arrayBuffer()));
  return Array.from(hash, n => n.toString(16).padStart(2, '0')).join('');
}

export async function packCollection(project, get, progress = () => {}, allowMissing = false) {
  const files = [];
  const blobs = [];
  const seen = new Set();
  for (const source of mediaSources(project)) {
    const id = source.assetId;
    if (seen.has(id)) continue;
    seen.add(id);
    const file = id && await get(id);
    if (!file) {
      if (allowMissing) continue;
      throw Error(kText('Подключите файл источника «') + source.name + kText('» перед созданием архива.'));
    }
    progress(kText('Упаковываю · ') + file.name);
    files.push({ id, name: file.name, size: file.size, type: file.type, hash: await checksum(file) });
    blobs.push(file);
  }
  const json = encoder.encode(JSON.stringify({ project, files }));
  if (json.length > limit) throw Error(kText('Описание коллекции превышает 16 МБ.'));
  const header = new Uint8Array(12);
  header.set(encoder.encode(magic));
  new DataView(header.buffer).setUint32(8, json.length);
  return new Blob([header, json, ...blobs], { type: 'application/octet-stream' });
}

export async function unpackCollection(blob, read, progress = () => {}) {
  const header = await blob.slice(0, 12).arrayBuffer();
  if (header.byteLength !== 12 || decoder.decode(header.slice(0, 8)) !== magic) throw Error(kText('Неизвестный формат архива КАДР.'));
  const length = new DataView(header).getUint32(8);
  let offset = 12 + length;
  if (length > limit || offset > blob.size) throw Error(kText('Повреждено описание архива.'));
  const data = JSON.parse(decoder.decode(await blob.slice(12, offset).arrayBuffer()));
  const project = read(data.project);
  const sources = mediaSources(project);
  const required = new Set(sources.map(s => s.assetId));
  const files = new Map();
  if (!Array.isArray(data.files)) throw Error(kText('Список медиа отсутствует.'));
  for (const item of data.files) {
    if (!item.id || !required.has(item.id) || files.has(item.id) || !Number.isSafeInteger(item.size) ||
        item.size < 0 || offset + item.size > blob.size || typeof item.name !== 'string') throw Error(kText('Повреждён список медиа.'));
    progress(kText('Проверяю · ') + item.name);
    const bytes = blob.slice(offset, offset + item.size);
    if (await checksum(bytes) !== item.hash) throw Error(kText('Файл «') + item.name + kText('» повреждён.'));
    files.set(item.id, new File([bytes], item.name, { type: item.type }));
    offset += item.size;
  }
  if (offset !== blob.size) throw Error(kText('Размер архива не совпадает с описанием.'));
  const missing = sources.filter(source => !files.has(source.assetId));
  return { project, files, missing };
}

export function remapMedia(project, files) {
  const keys = new Map([...files.keys()].map(id => [id, 'archive-' + crypto.randomUUID()]));
  for (const source of mediaSources(project)) source.assetId = keys.get(source.assetId) ?? '';
  return [...files].map(([key, file]) => [keys.get(key), file]);
}

// Only retire files created by archive import. Other IDs can be referenced by legacy JSON exports.
export function retiredImports(previous, next) {
  const keep = new Set(mediaSources(next).map(source => source.assetId));
  return [...new Set(mediaSources(previous).map(source => source.assetId)
    .filter(id => /^archive-[a-f0-9-]{36}$/.test(id) && !keep.has(id)))];
}
