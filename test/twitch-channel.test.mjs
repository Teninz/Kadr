import test from 'node:test';
import assert from 'node:assert/strict';
import { createTwitchLiveTools } from '../twitch-live-tools.mjs';
import { createTwitchAuth } from '../twitch-auth.mjs';

test('Twitch link validates identity, searches categories and updates only the selected game', async t => {
  const clientId = 'localfixtureclientid';
  const calls = [];
  let scopes;
  const request = async (url, options) => {
    const path = new URL(url).pathname;
    calls.push({ path, options });
    if (path === '/oauth2/device') {
      scopes = options.body.get('scopes').split(' ');
      assert(scopes.includes('channel:manage:broadcast'));
      return Response.json({ device_code: 'internal', user_code: 'TESTONLY', expires_in: 90, interval: 5 });
    }
    if (path === '/oauth2/token') return Response.json({ access_token: 'fixture-access', refresh_token: 'fixture-refresh' });
    if (path === '/oauth2/validate') return Response.json({ user_id: '84', login: 'demo', client_id: clientId, scopes });
    assert.equal(options.headers['Client-Id'], clientId);
    if (path === '/helix/search/categories') {
      assert.equal(new URL(url).searchParams.get('query'), 'Игра & шоу');
      return Response.json({ data: [{ id: '32', name: 'Игра & шоу' }] });
    }
    assert.equal(path, '/helix/channels');
    assert.equal(new URL(url).searchParams.get('broadcaster_id'), '84');
    if (options.method === 'PATCH') return new Response(null, {status:204});
    return Response.json({data:[{broadcaster_id:'84', title:'Old', game_id:'7', game_name:'Talk', tags:['test']}]});
  };
  t.mock.timers.enable({ apis: ['Date'], now: 1800000000000 });
  const auth = createTwitchAuth(null, request, '');
  const tools = createTwitchLiveTools(auth);
  await assert.rejects(auth.begin('invalid'), /Client ID/);
  const challenge = await auth.begin(clientId);
  assert.equal(challenge.pending.code, 'TESTONLY');
  assert(!JSON.stringify(challenge).includes('internal'));
  await auth.poll();
  assert.equal(calls.length, 1);
  t.mock.timers.tick(5000);
  const linked = await auth.poll();
  assert.equal(linked.broadcastAccess, true);
  assert(!JSON.stringify(linked).includes('fixture-access'));
  const channel = await tools.channel();
  assert.equal(channel.channelId, '84');
  const [game] = await tools.categories('Игра & шоу');
  const count = calls.length;
  await assert.rejects(tools.updateChannel({channelId:'45', categoryId:game.id}), /Аккаунт изменился/);
  await assert.rejects(tools.updateChannel({categoryId:'bad'}), /категорию/);
  await assert.rejects(tools.updateChannel({title:' '}), /название/);
  await assert.rejects(tools.updateChannel({}), /Нет изменений/);
  assert.equal(calls.length, count);
  await tools.updateChannel({channelId:channel.channelId, categoryId:game.id});
  assert.deepEqual(JSON.parse(calls.at(-1).options.body), { game_id: '32' });
  await tools.updateChannel({channelId:channel.channelId, title:' Новый эфир ', categoryId:''});
  assert.deepEqual(JSON.parse(calls.at(-1).options.body), { title:'Новый эфир', game_id:'' });
});

test('cancelled device login stops polling without issuing credentials', async () => {
  let requests = 0;
  const auth = createTwitchAuth(null, async () => {
    requests++;
    return Response.json({ device_code:'private', user_code:'DEMO', expires_in:120, interval:5 });
  }, 'democlientidfortest');
  await auth.begin();
  await auth.cancel();
  assert.equal((await auth.poll()).pending, null);
  await assert.rejects(auth.key(), /Привяжите/);
  assert.equal(requests, 1);
});
