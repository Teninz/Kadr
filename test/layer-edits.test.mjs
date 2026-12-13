import { test } from 'node:test';
import assert from 'node:assert/strict';
import { composition, snapshot, restore, differs, moveBlock, boundsOf, LayerHistory, watchAssignments } from '../ui/layer-edits.js';
import { resolveOutput, saveOutputLayout } from '../ui/canvas-outputs.js';
import { readOutput } from '../ui/recording-config.js';
import { reconcileSources } from '../ui/recording-checks.js';

function setup() {
  const sources = ['a','b','c'].map((id,i) => ({ id, type:'color', name:id, visible:true, locked:false, x:i/4, y:.25, w:.25, h:.25 }));
  const main = { ...readOutput({kind:'program'},0), background:'#131313' };
  const layer = readOutput({kind:'layers',sourceIds:['a','b'],audioMode:'tracks',tracks:[{name:'T',sourceIds:['b']}]},1);
  const scene = {id:'demo',sources,outputs:[main,layer],presets:[],stages:[{canvasIds:[main.id,layer.id]}]};
  return {scene,layer,project:{scenes:[scene],mixerOrder:['a','b'],recording:{defaultAudio:[]}}};
}

test('A committed layout isolates changes, keeps media ids and never rewinds the mixer', () => {
  const {scene}=setup();
  const a=scene.sources[0];
  const saved=snapshot(scene);
  const live=composition(scene);
  a.visible=false; a.muted=true; a.x=.7;
  scene.outputs[0].background='#aa2222';
  scene.sources.reverse();
  assert.equal(live.sources[0].id,'a');
  assert(live.sources[0].visible);
  assert.equal(live.outputs[0].background,'#131313');
  assert(differs(saved,snapshot(scene)));
  restore(saved);
  assert.equal(scene.sources[0],a);
  assert(a.muted && a.visible);
  assert(!differs(saved,snapshot(scene)));
});

test('Undo restores deleted source identity and layer routes, redo drops them again', () => {
  const {scene,project,layer}=setup();
  const original=scene.sources[1];
  const before=snapshot(scene);
  const changes=watchAssignments(project);
  scene.sources.splice(1,1);
  reconcileSources(project);
  const history=new LayerHistory();
  history.add({before,after:snapshot(scene),fields:changes()});
  assert.deepEqual(layer.sourceIds,['a']);
  assert.equal(layer.audioMode,'off');
  history.step(false);
  assert.deepEqual(layer.sourceIds,['a','b']);
  assert.deepEqual(layer.tracks[0].sourceIds,['b']);
  assert.equal(scene.sources[1],original);
  assert.deepEqual(project.mixerOrder,['a','b']);
  history.step(true);
  assert.equal(layer.audioMode,'off');
  assert.equal(scene.sources.length,2);
});

test('Canvas groups survive reload and stay independent from scene layers', () => {
  const {scene,layer}=setup();
  const draft=resolveOutput(scene,layer);
  draft.sources.forEach(s=>Object.assign(s,{groupId:'g-1',groupName:'Заставка'}));
  saveOutputLayout(layer,draft);
  assert.equal(scene.sources[0].groupId,undefined);
  assert.deepEqual(resolveOutput(scene,readOutput(JSON.parse(JSON.stringify(layer)),1)).sources.map(s=>s.groupName),['Заставка','Заставка']);
  assert.deepEqual(boundsOf(draft.sources),{x:0,y:.25,w:.5,h:.25});
});

test('Block reordering maintains internal order and new edits invalidate the redo branch', () => {
  const {scene}=setup();
  const history=new LayerHistory();
  const before=snapshot(scene);
  moveBlock(scene.sources,scene.sources.slice(0,2),scene.sources[2],true);
  assert.deepEqual(scene.sources.map(s=>s.id),['c','a','b']);
  history.add({before,after:snapshot(scene),fields:[]});
  history.step(false);
  assert(history.next(true));
  for(let n=1;n<=60;n++){
    const previous=snapshot(scene);
    scene.sources[0].x=n/100;
    history.add({before:previous,after:snapshot(scene),fields:[]});
  }
  assert.equal(history.past.length,50);
  assert.equal(history.next(true),undefined);
});
