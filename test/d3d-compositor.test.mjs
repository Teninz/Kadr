import test from 'node:test';
import assert from 'node:assert/strict';
import { D3DCompositor, hardwareD3D11, layerGeometry, videoLayers } from '../ui/d3d-compositor.js';
import { renderBatch, batch } from '../ui/render-batch.js';
import { readRecording } from '../ui/recording-config.js';

const base={type:'camera',id:'a',visible:true,x:0,y:0,w:1,h:1};
const solid={...base,type:'color',color:'#abcdef',id:'b'};
const resources=new Map([['a',{element:{videoWidth:800,videoHeight:600,readyState:2}}]]);

test('D3D11 requires opt-in and a matching hardware backend',()=>{
  assert.equal(readRecording().d3d11,false);
  assert.equal(readRecording({d3d11:'true'}).d3d11,false);
  assert.equal(readRecording({d3d11:true}).d3d11,true);
  for(const name of ['ANGLE (NVIDIA, Direct3D11 vs_5_0 ps_5_0, D3D11)','ANGLE (AMD D3D11)'])
    assert.ok(hardwareD3D11(name));
  for(const name of [null,'','ANGLE (Vulkan)','ANGLE (D3D11 WARP)','ANGLE (Microsoft Basic Render Driver Direct3D11)','ANGLE (D3D11 SwiftShader)'])
    assert.ok(!hardwareD3D11(name));
});

test('one unsupported visible layer sends the full scene to the normal compositor',()=>{
  const plan = sources=>videoLayers(sources,resources,1920,1080);
  assert.deepEqual(plan([solid,base]).map(l=>l.s.id),['a','b']);
  for(const extra of [{type:'text'},{type:'browser'},{type:'chat'},{type:'obs-plugin'},
    {id:'missing'},{obsVideo:[{enabled:true}]},{rotation:30},{saturation:0},{blur:1},{hue:-40}]){
    const layer={...base,...extra};
    assert.equal(plan([layer,base]),null);
    assert.equal(plan([{...layer,visible:false},base]).length,1);
  }
  assert.equal(plan([solid]),null);
  assert.equal(plan([{...base,type:'microphone'},{...base,key:true}]).length,1);
  assert.equal(plan(Array(17).fill(base)),null);
  assert.equal(videoLayers([base],new Map([['a',{element:{videoWidth:1,videoHeight:1,readyState:1}}]]),1,1),null);
});

test('layer fit, stretch, crop and mirrored corners match the editor coordinates',()=>{
  assert.deepEqual(layerGeometry(base,1920,1080,800,600).box,[.125,0,.75,1]);
  const flip={...base,flipX:true,flipY:true,crop:{left:.25,bottom:.5},stretch:true};
  const geometry=layerGeometry(flip,1920,1080,800,600);
  assert.deepEqual(geometry.uv,[1,.5,-.75,-.5]);
  assert.deepEqual(geometry.box,[0,0,1,1]);
  assert.deepEqual(layerGeometry({...flip,type:'color'},1920,1080,1,1).box,[0,.5,.75,.5]);
});

test('an unavailable device falls back once and never returns stale frames',t=>{
  let probes=0;
  const previous=Object.getOwnPropertyDescriptor(globalThis,'OffscreenCanvas');
  t.after(()=>previous ? Object.defineProperty(globalThis,'OffscreenCanvas',previous) : delete globalThis.OffscreenCanvas);
  globalThis.OffscreenCanvas=class {getContext(){probes++;return null;}};
  const compositor=new D3DCompositor(800,600);
  for(let i=0;i<3;i++)assert.equal(compositor.frame({sources:[base]},'#000000',resources,{timestamp:i},true),null);
  assert.equal(probes,1);
  assert.ok(compositor.unavailable);
  compositor.close();
});

test('shared snapshots are closed on success or encoder errors',()=>{
  let count=0;
  for(const failed of [false,true]){
    const execute=()=>renderBatch(()=>{
      batch.snapshots=new Map([[{}, {frame:{close:()=>count++}}]]);
      renderBatch(()=>{ if(failed)throw Error('test'); });
    });
    if(failed)assert.throws(execute,/test/);
    else execute();
    assert.equal(batch,null);
  }
  assert.equal(count,2);
});
