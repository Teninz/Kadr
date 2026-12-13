import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readObsStack, audioProperties } from '../ui/source-config.js';
import { acceptsFilter } from '../ui/obs-plugins.js';
import { shareable } from '../ui/collection-archive.js';
import { snapshot, restore, differs } from '../ui/layer-edits.js';
import { readRecording } from '../ui/recording-config.js';

const gain={plugin:'obs-filters',id:'gain_filter',settings:'{"db":-6}',enabled:true,label:'Gain'};
test('OBS chains preserve order and bypass, drop malformed entries and limit stack depth',()=>{
  const muted={...gain,enabled:false};
  const items=[gain,muted,{...gain,id:'../file'},{...gain,settings:'null'},{...gain,settings:'['},{...gain,settings:'[]'},null];
  assert.deepEqual(readObsStack(items),[gain,muted]);
  assert.equal(readObsStack(Array(20).fill(gain)).length,8);
  assert.deepEqual(audioProperties({obsAudio:items}).obsAudio,[gain,muted]);
  const recording=readRecording({});
  recording.defaultAudio[0].obsAudio=items;
  assert.deepEqual(readRecording(recording).defaultAudio[0].obsAudio,[gain,muted]);
});

test('unsupported and obsolete filters are not selectable',()=>{
  assert.equal(acceptsFilter({flags:32769},'video'),true);
  assert.equal(acceptsFilter({flags:6},'audio'),true);
  for(const flags of [1025,1030,0,5]){
    assert.equal(acceptsFilter({flags},'video'),false);
    assert.equal(acceptsFilter({flags},'audio'),false);
  }
});

test('shared archives strip native settings including global mixer channels',()=>{
  const s={obsAudio:[gain],obsVideo:[gain],obsSettings:gain.settings};
  const original={recording:{defaultAudio:[s]},scenes:[{sources:[s]}],streaming:{profiles:{}}};
  assert.ok(!JSON.stringify(shareable(original)).includes('gain_filter'));
  assert.equal(s.obsAudio[0],gain);
});

test('video stack edits participate in layer undo without rolling back sound',()=>{
  const source={obsVideo:[]};
  const scene={sources:[source],outputs:[{}]};
  const before=snapshot(scene);
  source.obsVideo=[{...gain,id:'color_filter_v2'}];
  source.obsAudio=[gain];
  assert.ok(differs(before,snapshot(scene)));
  restore(before);
  assert.deepEqual(source.obsVideo,[]);
  assert.deepEqual(source.obsAudio,[gain]);
});
