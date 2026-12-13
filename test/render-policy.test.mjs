import test from 'node:test';
import assert from 'node:assert/strict';
import { firstDeadline, loopFrequency, liveScene, renderCounters } from '../ui/render-policy.js';
import { programSurface, renderBatch } from '../ui/render-batch.js';

test('freeze editor-only pixels but keep animated and unknown sources live', () => {
  const sources = ['microphone','application','system','color','text'].map(type => ({type,visible:true}));
  const scene = {sources};
  assert.equal(liveScene({sources:[]}),false);
  assert.equal(liveScene(scene),false);
  for(const type of ['display','image','camera','chat','game','browser','media','custom']) {
    const source={type,visible:false};
    sources.push(source);
    assert.equal(liveScene(scene),false);
    source.visible=true;
    assert.equal(liveScene(scene),true);
    sources.pop();
  }
  sources.at(-1).obsVideo=[{enabled:true}];
  assert.equal(liveScene(scene),true);
  sources.at(-1).obsVideo[0].enabled=false;
  assert.equal(liveScene(scene),false);
});

test('recording and streaming clocks survive minimize and idle previews', () => {
  const request = {visible:true, moving:true, recording:false, captureRate:600, streamRate:0};
  assert.equal(loopFrequency(request),60);
  assert.equal(loopFrequency({...request,captureRate:24}),24);
  for (const override of [{visible:false},{moving:false},{visible:false,moving:false}]) {
    const state = {...request,...override};
    assert.equal(loopFrequency(state),0);
    assert.equal(loopFrequency({...state,recording:true}),600);
    assert.equal(loopFrequency({...state,streamRate:60}),60);
    assert.equal(loopFrequency({...state,recording:true,captureRate:30,streamRate:60}),60);
    assert.equal(loopFrequency({...state,recording:true,captureRate:120,streamRate:30}),120);
  }
});

test('preview counter excludes reused frames and expires without a running timer', () => {
  const stats=renderCounters();
  for(let n=0;n<60;n++) stats.tick(n*1000/60,n%2===0,n%3===0);
  assert.deepEqual(stats.read(1000),{preview:30,composition:20});
  assert.deepEqual(stats.read(5000),{preview:0,composition:0});
  stats.tick(5001,false,true);
  assert.deepEqual(stats.read(6000),{preview:0,composition:1});
});

test('GPU timer follows the recording epoch across pauses and stage changes', () => {
  assert.equal(firstDeadline(100,20,null),120);
  assert.equal(firstDeadline(103,20,100),116);
  assert.equal(firstDeadline(503,20,100),496);
  assert.equal(firstDeadline(503,20,500),516);
  assert.equal(firstDeadline(103,4,100),103);
  assert.equal(firstDeadline(100,2,100),101.5);
});

test('share only clean equal program surfaces in a synchronous batch', () => {
  const scene={},program={kind:'program',background:'#000000'};
  const a={width:1920,height:1080},b={...a};
  let draws=0;
  const draw=(options={}, owner=scene,canvas=b)=>programSurface(owner,{...program,...options},canvas,()=>draws++);
  renderBatch(()=>{
    assert.equal(draw({},scene,a),a);
    assert.equal(draw(),a);
    assert.equal(draws,1);
    assert.equal(draw({recordDrawings:true}),b);
    assert.equal(draw({kind:'layers'}),b);
    assert.equal(draw({background:'#ffffff'}),b);
    assert.equal(draw({},{}),b);
    const small={width:1280,height:720};
    assert.equal(draw({},scene,small),small);
    assert.equal(draws,6);
  });
  assert.equal(draw(),b);
  assert.equal(renderBatch(()=>draw()),b);
  assert.equal(draws,8);
});
