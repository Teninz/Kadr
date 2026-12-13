import test from 'node:test';
import assert from 'node:assert/strict';
import {gpuPlan} from '../ui/gpu-filters.js';
import {snapshot,restore,differs} from '../ui/layer-edits.js';

const filter=(id,params={})=>({plugin:'obs-filters',id,enabled:true,settings:JSON.stringify(params)});
const sharp=filter('sharpness_filter_v2');

test('GPU plan preserves the order of the full chain and explicit zero values',()=>{
  const chain=[sharp,filter('color_filter_v2',{saturation:-1,opacity:0}),filter('sharpness_filter_v2',{sharpness:0})];
  const steps=gpuPlan(chain);
  assert.deepEqual(steps.map(step=>step.id),chain.map(entry=>entry.id));
  assert.equal(steps[0].params.sharpness,.08);
  assert.equal(steps[1].params.opacity,0);
  assert.equal(steps[1].params.saturation,-1);
  assert.equal(steps[2].params.sharpness,0);
  assert.equal(sharp.settings,'{}');
});

test('unsupported DLLs, settings and invalid data keep the entire chain in libobs',()=>{
  for(const entry of [{...sharp,plugin:'external'},filter('other'),filter('toString'),
      filter(sharp.id,{sharpness:2}),filter(sharp.id,{sharpness:'0.3'}),filter(sharp.id,{unknown:0}),
      {...sharp,settings:'{'},filter(sharp.id,null),filter(sharp.id,[]),filter('chroma_key_filter_v2',{key_color_type:'other'})]) {
    assert.equal(gpuPlan([sharp,entry,sharp]),null);
  }
  assert.equal(gpuPlan([]),null);
  assert.equal(gpuPlan(Array(9).fill(sharp)),null);
  assert.equal(gpuPlan(Array(8).fill(sharp)).length,8);
});

test('key filters use their own defaults and respect custom key colors',()=>{
  const blue={key_color_type:'blue'};
  const steps=gpuPlan([filter('chroma_key_filter_v2',blue),filter('color_key_filter_v2',blue),
    filter('chroma_key_filter_v2',{key_color_type:'custom',key_color:123}),filter('luma_key_filter_v2')]);
  assert.deepEqual(steps.slice(0,3).map(s=>s.params.key_color),[0xff9900,0xff0000,123]);
  assert.equal(steps[3].params.luma_max,1);
});

test('undo restores the filter engine selected for a source',()=>{
  const source={id:'test',obsVideo:[sharp],obsNativeOnly:true};
  const scene={sources:[source],outputs:[{}]};
  const before=snapshot(scene);
  source.obsNativeOnly=false;
  assert.ok(differs(before,snapshot(scene)));
  restore(before);
  assert.equal(source.obsNativeOnly,true);
});
