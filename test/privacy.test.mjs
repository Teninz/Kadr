import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {bundle} from '../scripts/legal.mjs';
import {legalDocs} from '../ui/legal-text.js';
import {acceptTerms, accepted, agreementKey, allowNativeChat, savePrivacy, updateChecks} from '../ui/privacy.js';
import {twitchClientId, kadrClientId} from '../ui/twitch-settings.js';

test('shipped documents are complete and match the repository', () => {
  const read = path => readFileSync(new URL('../' + path, import.meta.url), 'utf8').replaceAll('\r\n','\n');
  assert.equal(read('ui/legal-text.js'),bundle());
  const {version} = JSON.parse(read('package.json'));
  assert.equal(Object.keys(legalDocs).length,4);
  for (const {body} of Object.values(legalDocs)) {
    assert.ok(body.includes(version));
    for (const [,ref] of body.matchAll(/\]\(([^)]+)\.md\)/g)) assert.ok(Object.hasOwn(legalDocs,ref));
    assert.doesNotMatch(body,/Проект от|\[контакт издателя\]/);
  }
  for (const [,scope] of read('twitch-auth.mjs').matchAll(/'((?:channel|moderator|user):[a-z_:]+)'/g)) {
    assert.ok(legalDocs.PRIVACY.body.includes(scope),scope);
  }
  assert.match(read('ui/index.html'),/src="\/startup.js"/);
  assert.doesNotMatch(read('ui/index.html'),/src="\/app.js"/);
});

test('public Twitch client is the fallback only for blank IDs', () => {
  assert.equal(twitchClientId(''),kadrClientId);
  assert.equal(twitchClientId(undefined),'cy3d21wbb2wexqi1k7lzg414kk28ip');
  assert.equal(twitchClientId(' demoPublicClientId '),'demoPublicClientId');
  assert.equal(twitchClientId('bad!'),null);
});

test('a consent revision is local, independent of optional connections and fails closed', () => {
  const data = new Map();
  const browser = new EventTarget();
  let changes = 0;
  browser.addEventListener('kadr:chat-permission',() => changes++);
  globalThis.window = browser;
  globalThis.localStorage = {getItem:k => data.get(k) ?? null, setItem:(k,v) => data.set(k,v)};
  try {
    assert.equal(allowNativeChat(),false);
    for (const value of ['null','{','{"revision":"old"}']) {
      data.set(agreementKey,value);
      assert.equal(accepted(),false);
    }
    savePrivacy({updates:false,nativeChat:false});
    assert.equal(accepted(),false);
    acceptTerms();
    assert.equal(accepted(),true);
    assert.equal(updateChecks(),false);
    assert.equal(allowNativeChat(),false);
    savePrivacy({updates:true,nativeChat:true});
    savePrivacy({updates:false,nativeChat:true});
    assert.equal(changes,1);
    savePrivacy({updates:false,nativeChat:false});
    assert.equal(changes,2);
    assert.equal(accepted(),true);
  } finally { delete globalThis.window; delete globalThis.localStorage; }
});
