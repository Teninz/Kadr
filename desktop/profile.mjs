import { existsSync } from 'node:fs';
import { cp, mkdir, mkdtemp, rename, rm } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';

export async function initializeProfile(profile, legacy, port) {
  if (existsSync(profile)) return;
  const parent = dirname(profile);
  await mkdir(parent, { recursive: true });
  const staging = await mkdtemp(join(parent, 'Profile-migration-'));
  try {
    const origin = `http_127.0.0.1_${port}.indexeddb`;
    const stores = ['Local Storage/leveldb', `IndexedDB/${origin}.leveldb`, `IndexedDB/${origin}.blob`,
      'MediaDeviceSalts', 'MediaDeviceSalts-journal'];
    for (const store of stores) {
      if (!legacy || !existsSync(join(legacy, store))) continue;
      const destination = join(staging, store);
      await mkdir(dirname(destination), { recursive: true });
      await cp(join(legacy, store), destination, { recursive: true, filter: path => basename(path) !== 'LOCK' });
    }
    await rename(staging, profile);
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}
