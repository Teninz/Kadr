import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createMeter, startAudioMeters } from '../ui/audio-meters.js';

test('meter scheduling sleeps when disconnected, suspends when minimized and resumes without duplicate callbacks', t => {
  const jobs = new Map(), frames = new Map();
  let id = 0, reads = 0, connected = false;
  const mixer = { hidden:false };
  const globals = {
    document: { hidden:false, querySelector:()=>mixer },
    setTimeout(fn) { jobs.set(++id,fn); return id; },
    clearTimeout(key) { jobs.delete(key); },
    requestAnimationFrame(fn) { frames.set(++id,fn); return id; },
    cancelAnimationFrame(key) { frames.delete(key); },
  };
  for (const [name,value] of Object.entries(globals)) {
    const original = Object.getOwnPropertyDescriptor(globalThis,name);
    Object.defineProperty(globalThis,name,{value,configurable:true});
    t.after(()=>{
      if(original) Object.defineProperty(globalThis,name,original);
      else delete globalThis[name];
    });
  }
  function next(queue,now) {
    assert.equal(queue.size,1);
    const [[key,fn]] = queue;
    queue.delete(key);
    fn(now);
  }
  const track = { classList:{toggle(){}} };
  const meter = createMeter({style:{},parentElement:track},{style:{}});
  const visible = startAudioMeters(new Map([['input',[meter]]]),()=>{
    reads++;
    return [connected ? .8 : 0];
  },()=>connected);
  next(frames,0);
  assert.equal(reads,1);
  assert.equal(frames.size,0);
  assert.equal(jobs.size,1);
  visible(false);
  assert.equal(jobs.size,0);
  connected=true;
  visible(true);
  visible(true);
  next(frames,200);
  next(frames,217);
  assert.ok(meter.value>0 && meter.value<.8);
  assert.equal(meter.held,.8);
  assert.equal(reads,3);
  visible(false);
  assert.equal(frames.size,0);
  mixer.hidden=true;
  visible(true);
  next(frames,300);
  assert.equal(reads,3);
  assert.equal(jobs.size,1);
  visible(false);
  assert.equal(jobs.size,0);
});
