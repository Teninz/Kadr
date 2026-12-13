// Run only on the publisher's Windows account. The application receives the public key only.
import { createPrivateKey, createPublicKey, generateKeyPairSync } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const directory = join(process.env.LOCALAPPDATA, 'KadrPublisher');
const location = join(directory, 'release-key.dpapi');
const pub = 'desktop/update.pub';

function protect(data, operation) {
  const script = "$ErrorActionPreference='Stop'; Add-Type -AssemblyName System.Security; " +
    '$bytes=[Convert]::FromBase64String([Console]::In.ReadToEnd());' +
    '[Console]::Write([Convert]::ToBase64String([Security.Cryptography.ProtectedData]::' + operation +
    '($bytes,$null,[Security.Cryptography.DataProtectionScope]::CurrentUser)))';
  const output = execFileSync(join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe'),
    ['-NoProfile', '-NonInteractive', '-Command', script], { windowsHide: true, input: data.toString('base64') });
  return Buffer.from(output.toString(), 'base64');
}

export function publisherKey() {
  const key = createPrivateKey({ key: protect(readFileSync(location), 'Unprotect'), type: 'pkcs8', format: 'der' });
  if (createPublicKey(key).export({ type: 'spki', format: 'pem' }).trim() !== readFileSync(pub, 'utf8').trim())
    throw Error('Ключ выпуска не соответствует ключу приложения.');
  return key;
}

if (process.argv.includes('--init')) {
  if (existsSync(pub) || existsSync(location)) throw Error('Ключ уже существует.');
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  mkdirSync(directory, { recursive: true });
  writeFileSync(location, protect(privateKey.export({ type: 'pkcs8', format: 'der' }), 'Protect'), { flag: 'wx' });
  writeFileSync(pub, publicKey.export({ type: 'spki', format: 'pem' }), { flag: 'wx' });
  publisherKey();
}
