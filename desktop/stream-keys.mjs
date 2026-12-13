import { safeStorage } from 'electron';
import { readFile, writeFile, rename, unlink } from 'node:fs/promises';
import { join } from 'node:path';

export function createStreamKeyVault(root) {
  const path = join(root, 'stream-keys.json');
  let tail = Promise.resolve();
  const persistent = () => safeStorage.isEncryptionAvailable();

  async function read() {
    try {
      const text = await readFile(path, 'utf8');
      return new Map(Object.entries(JSON.parse(text)));
    } catch (error) {
      if (error.code === 'ENOENT') return new Map();
      throw Error('Не удалось открыть хранилище ключей трансляции.');
    }
  }

  return {
    persistent,
    async get(id) {
      await tail;
      const value = (await read()).get(id);
      try { return value ? safeStorage.decryptString(Buffer.from(value, 'base64')) : ''; }
      catch { throw Error('Не удалось расшифровать ключ. Вставьте новый ключ в настройках.'); }
    },
    set(id, key) {
      const operation = tail.then(async () => {
        const keys = await read();
        if (key === null) keys.delete(id);
        else keys.set(id, safeStorage.encryptString(key).toString('base64'));
        const temp = path + '.new';
        try {
          await writeFile(temp, JSON.stringify(Object.fromEntries(keys)), { mode: 0o600 });
          await rename(temp, path);
        } finally { await unlink(temp).catch(() => {}); }
      });
      tail = operation.catch(() => {});
      return operation;
    },
  };
}
