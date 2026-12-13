import { test } from 'node:test';
import assert from 'node:assert/strict';
import { canListen, fileRoute, streamInputs } from '../ui/audio-routing.js';
import { audioProperties } from '../ui/source-config.js';
import { channelIssue } from '../ui/recording-checks.js';
import { liveArgs } from '../streaming-server.mjs';
import { readStreamProfile } from '../ui/stream-config.js';

test('legacy channels stay live, isolated apps can be archive only, system audio cannot feed itself', () => {
  const app = { type: 'application', sendLive: false };
  const mic = { type: 'microphone', sendVod: false };
  const desktop = { type: 'system', sendLive: false, sendVod: false };
  const original = [app, mic, desktop];
  assert.deepEqual(streamInputs(original, false), [mic]);
  assert.deepEqual(streamInputs(original, true), [app, mic]);
  assert.equal(audioProperties({}).sendLive, true);
  assert.equal(audioProperties({}).sendVod, true);
  assert.equal(canListen(desktop), false);
  assert.equal(canListen(app), true);
  assert.equal(canListen({type:'display', captureAudio: true}), false);
  assert.equal(channelIssue({ ...app, visible: true }, {gain:{}}, {phase:'offline'}), 'недоступен');
});

test('file routing removes empty assignments, enforces format limits and keeps order', () => {
  const tracks = [{ name: 'Speech', sourceIds: ['a','b','a'] }, { name: 'Music', sourceIds: ['c'] }, { name:'Empty', sourceIds:[] }];
  assert.deepEqual(fileRoute({}, tracks, 'mkv').tracks.map(t => t.sourceIds), [['a','b'],['c']]);
  assert.throws(() => fileRoute({format:'flv'}, tracks, 'mkv'));
  assert.equal(fileRoute({}, tracks.slice(2), 'mp4').audioMode,'off');
  assert.equal(tracks[0].sourceIds.length, 3);
});

test('Twitch archive adds one extra input mapped after the primary AAC', () => {
  const profile = readStreamProfile('twitch');
  for (const vod of [false,true]) {
    const args = liveArgs(profile, 'libx264', vod);
    assert.deepEqual(args.filter((_,i) => args[i-1] === '-map'), vod ? ['0:v:0','0:a:0','1:a:0'] : ['0:v:0','0:a:0']);
    assert.equal(args.includes('pipe:3'), vod);
  }
});
