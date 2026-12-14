import test from 'node:test';
import assert from 'node:assert/strict';
import { layeredSurface, renderBatch } from '../ui/render-batch.js';
import { previewBudget } from '../ui/render-policy.js';
import { fullFrameInput } from '../ui/fast-input.js';
import { readStreamProfile } from '../ui/stream-config.js';
import { liveArgs } from '../streaming-server.mjs';

const game={id:'game',visible:true,type:'game',x:0,y:0,w:1,h:1};
const chat={...game,type:'text',id:'chat'};
const frame={width:1920,height:1080};
test('shared game textures bypass painting only when unchanged',()=>{
  const texture={displayWidth:1920,displayHeight:1080};
  const media=new Map([[game.id,{element:texture,texture}]]);
  assert.equal(fullFrameInput([game],media,1920,1080),texture);
  assert.equal(fullFrameInput([chat,game],media,1920,1080),undefined);
  assert.equal(fullFrameInput([game],media,1280,720),undefined);
  assert.equal(fullFrameInput([{...game,rotation:90}],media,1920,1080),undefined);
});

test('only reuse an identical bottom stack within one frame',()=>{
  const scene={},item={background:'#000'};
  let paints=0,extendsCount=0;
  const draw=(sources,options=item,owner=scene,size=frame)=>layeredSurface(owner,options,sources,{...size},
    ()=>paints++, (base,extra)=>{assert.equal(base,first);assert.deepEqual(extra,[chat]);extendsCount++;});
  let first;
  renderBatch(()=>{
    first=draw([game]);
    assert.equal(first,draw([{...game}]));
    const composed=draw([chat,game]);
    assert.equal(composed,draw([chat,game]));
    assert.equal(extendsCount,1);
    assert.equal(paints,1);
    draw([game,chat]);
    draw([{...game,crop:{top:15}}]);
    draw([{...game,flipX:true}]);
    draw([game],{background:'#fff'});
    draw([game],{...item,recordDrawings:true});
    draw([game],item,{});
    draw([game],item,scene,{width:1280,height:720});
    assert.equal(paints,8);
  });
  renderBatch(()=>assert.notEqual(first,draw([game])));
  assert.equal(paints,9);
});
test('preview throttles during overload and recovers at idle',()=>{
  assert.equal(previewBudget(0,0,{gpu:100}),60);
  assert.equal(previewBudget(0,60,{videoEncoder:98}),15);
  assert.equal(previewBudget(60,0,{cpu:91},60),30);
  assert.equal(previewBudget(60,60,{},40),15);
  assert.equal(previewBudget(144,0,{},144),30);
  assert.equal(previewBudget(60,60,{},60),60);
});
test('manual encoders keep the existing path unless direct H.264 is requested',()=>{
  const profile=raw=>readStreamProfile('twitch',raw);
  assert.equal(profile({}).directAVC,true);
  assert.equal(profile({encoder:'auto',directAVC:false}).directAVC,false);
  assert.equal(profile({encoder:'h264_nvenc'}).directAVC,false);
  const settings=profile({encoder:'h264_nvenc',directAVC:true});
  assert.equal(settings.directAVC,true);
  for(const vod of [false,true]){
    const args=liveArgs(settings,'gpu_h264',vod);
    const values=flag=>args.flatMap((v,i)=>v===flag?[args[i+1]]:[]);
    assert.deepEqual(values('-i'),vod?['pipe:0','pipe:3','pipe:4']:['pipe:0','pipe:3']);
    assert.deepEqual(values('-map'),vod?['0:v:0','1:a:0','2:a:0']:['0:v:0','1:a:0']);
    assert.deepEqual(values('-c:v'),['copy']);
    assert.deepEqual(values('-c:a'),['aac']);
    assert.ok(!liveArgs(settings,'h264_nvenc',vod).includes('copy'));
  }
});
