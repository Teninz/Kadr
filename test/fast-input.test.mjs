import test from 'node:test';
import assert from 'node:assert/strict';
import { RecordingInputs, fullFrameInput } from '../ui/fast-input.js';
import { renderBatch, batch } from '../ui/render-batch.js';
import { frameRates, captureFps } from '../ui/recording-config.js';

const source = {id:'cam',name:'Demo',visible:true,type:'display',x:0,y:0,w:1,h:1};
const node = {videoWidth:1920,videoHeight:1080,readyState:4};
const resources = new Map([['cam',{element:node}]]);
const direct = sources => fullFrameInput(sources,resources,1920,1080);

test('144 FPS preset preserves separate budgets for simultaneous outputs',()=>{
  const mode = {width:1920,height:1080,fps:144};
  const gpu = {encoder:'gpu_h264'};
  assert.ok(frameRates.includes(144));
  assert.equal(captureFps(mode,1,[gpu]),144);
  assert.equal(captureFps(mode,2,[gpu,gpu]),120);
  assert.equal(captureFps(mode,5,Array(5).fill(gpu)),60);
});

test('direct frames never bypass canvas edits, layers, filters or rescaling',()=>{
  renderBatch(()=>{
    const input={};
    batch.live=new Map([[node,input]]);
    assert.equal(direct([source,{type:'microphone',visible:true}]),input);
    assert.equal(direct([source,source]),undefined);
    assert.equal(fullFrameInput([source],resources,1280,720),undefined);
    for(const patch of [{rotation:90},{x:.1},{w:.5},{flipX:true},{crop:{left:.1}},
      {opacity:.9},{key:true},{brightness:1.1},{obsVideo:[{enabled:true}]},{visible:false}])
      assert.equal(direct([{...source,...patch}]),undefined,JSON.stringify(patch));
  });
  assert.equal(direct([source]),undefined);
});

test('parallel outputs share a bounded queue, restore the display and release all frames',async t=>{
  const original=globalThis.MediaStreamTrackProcessor;
  t.after(()=>{if(original)globalThis.MediaStreamTrackProcessor=original;else delete globalThis.MediaStreamTrackProcessor;});
  let controller, readers=0, cancelled=0;
  globalThis.MediaStreamTrackProcessor=class {
    constructor(){
      readers++;
      this.readable=new ReadableStream({start(c){controller=c;},cancel(){cancelled++;}});
    }
  };
  const applied=[], closed=[];
  const track={readyState:'live',enabled:true,getConstraints:()=>({frameRate:{ideal:60}}),
    async applyConstraints(value){applied.push(value);}};
  const media=new Map([['cam',{element:node,stream:{getVideoTracks:()=>[track]}}]]);
  const inputs=new RecordingInputs(media,144);
  const output={plan:{videoSources:()=>[source]}};
  const sample=now=>renderBatch(()=>{
    inputs.sample([output,output],now);
    return batch.live.get(node)?.id;
  });
  assert.equal(sample(0),undefined);
  for(let id=0;id<5;id++)controller.enqueue({id,displayWidth:1920,displayHeight:1080,close(){closed.push(id);}});
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(readers,1);
  const now=performance.now();
  assert.equal(sample(now),2);
  assert.equal(sample(now),2);
  assert.equal(sample(now+7),3);
  assert.equal(sample(now+14),4);
  assert.equal(sample(now+21),4);
  assert.equal(sample(now+120),undefined);
  inputs.close();
  assert.equal(cancelled,1);
  assert.deepEqual(closed,[0,1,2,3,4]);
  assert.deepEqual(applied,[{frameRate:{ideal:144,max:144}},{frameRate:{ideal:60}}]);
  const camera={plan:{videoSources:()=>[{...source,type:'camera'}]}};
  renderBatch(()=>inputs.sample([camera],now+130));
  renderBatch(()=>inputs.sample([],now+137));
  assert.equal(cancelled,2);
  assert.equal(applied.length,2);
});

test('unavailable processor and rejected screen rate keep ordinary composition usable',async t=>{
  const prev=globalThis.MediaStreamTrackProcessor;
  t.after(()=>{if(prev)globalThis.MediaStreamTrackProcessor=prev;else delete globalThis.MediaStreamTrackProcessor;});
  globalThis.MediaStreamTrackProcessor=class {constructor(){throw Error('unsupported');}};
  const track={readyState:'live',enabled:true,getConstraints:()=>({}),async applyConstraints(){throw Error('rate');}};
  const inputs=new RecordingInputs(new Map([['cam',{element:node,stream:{getVideoTracks:()=>[track]}}]]),144);
  renderBatch(()=>{
    inputs.sample([{plan:{videoSources:()=>[source]}}],performance.now());
    assert.equal(direct([source]),undefined);
  });
  inputs.close();
});
