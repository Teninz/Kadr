// Build the runtime fingerprint before packaging. Sign the actual outputs only after packaging.
import { readFileSync as read, writeFileSync, readdirSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { sign } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { extractFile, listPackage } from '@electron/asar';
import { sha256, installerName, validated, unpackUI } from '../desktop/update-core.mjs';

const pkg = JSON.parse(read('package.json'));
const { version } = pkg;
const output = '../Kadr-Windows';
const runtimeFile = 'update-runtime.txt';
const shared = ['chat-routing','stream-config','recording-config','record-encoders','source-config','layer-edits','drawing','i18n','language-data'];
// Native and server-side code, including renderer modules imported by those services,
// must match. A release number alone does not require replacing the runtime.
const input = [...readdirSync('.').filter(f => f.endsWith('.mjs')),
  ...['native','desktop'].flatMap(dir => readdirSync(dir).map(name => dir + '/' + name)),
  ...shared.map(name => 'ui/' + name + '.js'), 'Kadr.ico'];
const lock = JSON.parse(read('package-lock.json'));
delete pkg.version;
delete lock.version;
delete lock.packages[''].version;
const fingerprint = path => sha256(read(path));
const binaries = readdirSync('build-resources', {recursive:true,withFileTypes:true})
  .filter(entry => entry.isFile() && entry.name !== runtimeFile)
  .map(entry => join(entry.parentPath, entry.name)).sort();
const runtime = sha256(JSON.stringify([pkg, lock, input.sort().map(path => [path, fingerprint(path)]),
  binaries.map(path => [path, fingerprint(path)])]));
if (process.argv.includes('--runtime')) {
  mkdirSync('build-resources', { recursive: true });
  writeFileSync(join('build-resources', runtimeFile), runtime);
  console.log('Runtime', runtime);
} else {
  const { publisherKey } = await import('./update-keys.mjs');
  const folder = join(output, 'win-unpacked', 'resources');
  const asar = join(folder, 'app.asar');
  if (read(join(folder, runtimeFile),'utf8') !== runtime ||
      JSON.parse(extractFile(asar, 'package.json')).version !== version) throw Error('Rebuild before signing.');
  const entries = listPackage(asar).map(name => name.replaceAll('\\','/').replace(/^\//, ''))
    .filter(name => /^ui\/.+\.(html|js|css|png)$/.test(name)).sort().map(path => {
      const file = extractFile(asar, join(...path.split('/')));
      if (!file.equals(read(path))) throw Error('Rebuild before signing ' + path);
      return [path.slice(3), file.toString('base64')];
    });
  const ui = gzipSync(JSON.stringify(entries), {level:9});
  const name = installerName(version);
  const setup = read(join(output, name));
  const info = bytes => ({size:bytes.length,sha256:sha256(bytes)});
  const manifest = {schema:1, version, runtime, ui:info(ui), setup:info(setup)};
  const signature = sign(null, Buffer.from(JSON.stringify(manifest)), publisherKey()).toString('base64');
  const envelope = {manifest,signature};
  validated(envelope, read('desktop/update.pub'));
  unpackUI(ui, manifest);
  mkdirSync('updates', {recursive:true});
  writeFileSync('updates/interface.gz', ui);
  writeFileSync('updates/release.json', JSON.stringify(envelope, null, 2) + '\n');
  writeFileSync(join(output, name + '.sha256'), manifest.setup.sha256 + '  ' + name + '\n');
  console.log(manifest);
}
