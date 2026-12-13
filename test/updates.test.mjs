import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { mkdtemp, writeFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { newer, checkRelease, downloadRelease, loadUI, sha256, verifyFile, unpackUI, installerName } from '../desktop/update-core.mjs';

const {publicKey, privateKey} = generateKeyPairSync('ed25519');
const controller = new AbortController();
const runtime = sha256('engine');
const setup = Buffer.from('fake installer');
const version = '0.25.0';
const entry = (name, value) => [name, Buffer.from(value).toString('base64')];
const ui = gzipSync(JSON.stringify([entry('app.js', 'test'), entry('index.html', '<title>Кадр 0.25.0</title>')]));
const info = bytes => ({size:bytes.length,sha256:sha256(bytes)});
const manifest = {schema:1, version, runtime, ui:info(ui), setup:info(setup)};
const envelope = {manifest, signature:sign(null, Buffer.from(JSON.stringify(manifest)), privateKey).toString('base64')};
const release = {tag_name:'v'+version,assets:[{name:installerName(version), state:'uploaded', size:setup.length, digest:'sha256:'+manifest.setup.sha256}]};
const mock = (latest=release, signed=envelope) => async url => {
  if (url.endsWith('releases/latest')) return Response.json(latest);
  if (url.endsWith('release.json?ref=v'+version)) return Response.json(signed);
  throw Error('unexpected download');
};
const check = (fetcher=mock(),engine=runtime) => checkRelease(fetcher,'0.24.0',engine,publicKey,controller.signal);
async function scratch(t) {
  const dir = await mkdtemp(join(tmpdir(),'kadr-update-'));
  t.after(() => rm(dir,{recursive:true,force:true}));
  return dir;
}

test('updates use numeric versions and stable GitHub releases only',async () => {
  assert(newer('0.10.0','0.9.9'));
  for (const tag of ['0.24.0','0.24.0-beta','0.20.2','1.02.0','1.2.3/../']) assert(!newer(tag,'0.24.0'));
  for (const attrs of [{draft:true},{prerelease:true},{tag_name:'v0.23.0'}]) assert.equal(await check(mock({...release,...attrs})),null);
});
test('checking reads metadata only and selects the installer for a runtime change', async () => {
  assert.equal((await check()).mode,'ui');
  assert.equal((await check(mock(),sha256('different runtime'))).mode,'setup');
  await assert.rejects(check(mock(release,{...envelope,manifest:{...manifest,version:'1.0.0'}})),/Подпись/);
  await assert.rejects(check(mock({...release,assets:[]})),/Установщик/);
});
test('signed UI round trip, rollback on corruption and stale version rejection',async t=>{
  const dir = await scratch(t);
  const plan = await check();
  const events = [];
  const path = await downloadRelease(async()=>new Response(ui),plan,dir,controller.signal,p=>events.push(p));
  assert.equal(events.at(-1),100);
  await writeFile(join(dir,'active.json'), JSON.stringify(envelope));
  const read = () => loadUI(dir,'0.24.0',runtime,publicKey);
  assert.equal((await read()).files.get('app.js').toString(),'test');
  assert.equal(await loadUI(dir,version,runtime,publicKey),null);
  assert.equal(await loadUI(dir,'0.24.0',sha256('other'),publicKey),null);
  await writeFile(path,Buffer.alloc(ui.length));
  assert.equal(await read(),null);
});
test('failed and cancelled downloads leave no executable, verified files checked again',async t=>{
  const dir = await scratch(t);
  const plan = await check(mock(),sha256('other'));
  for (const bad of [setup.subarray(1), Buffer.alloc(setup.length), Buffer.alloc(1000)]) {
    await assert.rejects(downloadRelease(async()=>new Response(bad), plan, dir, controller.signal, ()=>{}));
    assert.deepEqual(await readdir(dir),[]);
  }
  await assert.rejects(downloadRelease(async()=>new Response(setup),plan,dir,AbortSignal.abort(),()=>{}));
  assert.deepEqual(await readdir(dir),[]);
  const path = await downloadRelease(async()=>new Response(setup),plan,dir,controller.signal,()=>{});
  await verifyFile(path,manifest.setup);
  await writeFile(path,Buffer.alloc(setup.length));
  await assert.rejects(verifyFile(path,manifest.setup),/сумма/);
});
test('interface archive cannot write arbitrary files',()=>{
  const bad = gzipSync(JSON.stringify([entry('../app.js','x')]));
  assert.throws(()=>unpackUI(bad,{ui:info(bad)}),/состав/);
});
