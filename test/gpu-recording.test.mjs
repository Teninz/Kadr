import test from 'node:test';
import assert from 'node:assert/strict';
import {gpuConfig,prepareGpuGroup,avcCluster,gpuId,captureIndex} from '../ui/gpu-recording.js';
import {readRecording,captureFps} from '../ui/recording-config.js';
import {bitratePlan} from '../ui/bitrate.js';
import {checkedProfiles,videoArgs} from '../recording-encoders.mjs';

const settings={width:1920,height:1080,fps:60,bitrate:8000};
const profile={encoder:gpuId,rateControl:'cbr',format:'mkv'};
test('short jitter keeps adjacent GPU frames, persistent lateness returns to the clock',()=>{
  assert.equal(captureIndex(1.91,1,60,0),1);
  assert.equal(captureIndex(2.16,2,60,1),2);
  assert.equal(captureIndex(3.96,3,60,0),3);
  assert.equal(captureIndex(4.93,4,60,1),4);
  assert.equal(captureIndex(5.96,5,60,2),6);
  assert.equal(captureIndex(12.8,7,60,0),13);
  assert.equal(captureIndex(13.2,14,60,0),13);
  assert.equal(captureIndex(14.98,14,24,0),15);
});
test('GPU encoding stays out of the FFmpeg raw writer and retains its rate mode',()=>{
  assert.equal(readRecording(profile).encoder,gpuId);
  assert.deepEqual(checkedProfiles({...settings,outputs:[profile]}),[null]);
  assert.throws(()=>checkedProfiles({...settings,outputs:[{...profile,rateControl:'cqp'}]}));
  assert.throws(()=>videoArgs(profile,60,8000));
  const cfg=gpuConfig(settings,'cbr');
  assert.equal(cfg.codec,'avc1.64002a');
  assert.equal(cfg.hardwareAcceleration,'prefer-hardware');
  assert.equal(cfg.bitrateMode,'constant');
  assert.equal(gpuConfig({...settings,width:3840,height:2160},'vbr').codec,'avc1.640034');
  assert.throws(()=>gpuConfig({...settings,fps:600},'vbr'));
});
test('five Full HD GPU canvases can request 60 fps without changing limits for legacy or mixed outputs',()=>{
  const outputs=Array.from({length:5},()=>({enabled:true}));
  const config={...profile,outputs,mode:'parallel'};
  assert.equal(bitratePlan(settings,config).limit,60);
  assert.equal(captureFps(settings,5,outputs,profile),60);
  assert.equal(captureFps({...settings,fps:30},5,outputs,profile),30);
  assert.equal(captureFps({...settings,width:3840,height:2160},5,outputs,profile),12);
  outputs[2].encoder='h264_nvenc';
  assert.equal(bitratePlan(settings,config).limit,48);
  assert.equal(captureFps(settings,5),48);
});
test('cluster timestamp resets per stage and encodes time gaps independently of frame count',()=>{
  const chunk={timestamp:6042000,type:'key',byteLength:3,copyTo:b=>b.set([1,2,3])};
  assert.deepEqual([...avcCluster(chunk,6000000)],[31,67,182,117,140,231,129,42,163,135,129,0,0,128,1,2,3]);
});
test('stage change shares a matching encoder while delayed packets stay with their own file',async t=>{
  const machines=[];
  const install=(id,value)=>{
    const original=Object.getOwnPropertyDescriptor(globalThis,id);
    Object.defineProperty(globalThis,id,{value,configurable:true});
    t.after(()=>original ? Object.defineProperty(globalThis,id,original) : delete globalThis[id]);
  };
  install('OffscreenCanvas',class { getContext(){return {fillRect(){}};} });
  install('VideoFrame',class { constructor(node,{timestamp}){this.timestamp=timestamp;} close(){} });
  install('VideoEncoder',class {
    static isConfigSupported(){return {supported:true};}
    constructor({output}){this.output=output;this.queue=[];this.state='configured';machines.push(this);}
    configure(){}
    encode({timestamp},{keyFrame}){this.queue.push({timestamp,type:keyFrame?'key':'delta',byteLength:1,copyTo:b=>b[0]=1});}
    async flush(){
      for(const chunk of this.queue.splice(0))this.output(chunk,{decoderConfig:{description:Uint8Array.of(1,2,3).buffer}});
    }
    close(){this.state='closed';}
  });
  const [a]=await prepareGpuGroup(settings,[profile]);
  const [b]=await prepareGpuGroup(settings,[profile],[a]);
  assert.equal(machines.length,1);
  a.start();a.capture({},performance.now());
  b.start();b.capture({},performance.now());
  await a.stop();
  assert.equal(a.frames,1);
  assert.equal(b.frames,1);
  assert.equal(a.durationMs,1000/settings.fps);
  assert.equal(b.durationMs,1000/settings.fps);
  assert.equal(machines[0].state,'configured');
  b.pause();b.capture({},performance.now()+5000);
  await b.stop();
  assert.equal(b.frames,1);
  assert.equal(machines[0].state,'closed');
  // The backend accepts only up to 120 for rate control. Encoded packets
  // and the finished segment must still follow the requested 144 Hz clock.
  VideoEncoder.isConfigSupported = cfg=>({supported:cfg.framerate<=120});
  const [fast]=await prepareGpuGroup({...settings,fps:144},[profile]);
  assert.equal(fast.config.framerate,120);
  assert.equal(fast.config.codec,'avc1.640034');
  fast.start();
  const start=performance.now(), frame={};
  for(let i=0;i<144;i++) fast.capture({inputFrame:()=>frame},start+i*1000/144);
  await fast.stop();
  assert.equal(fast.frames,144);
  assert.equal(fast.repeated,143);
  assert.ok(Math.abs(fast.durationMs-1000)<.001);
  VideoEncoder.isConfigSupported = ()=>({supported:false});
  await assert.rejects(prepareGpuGroup({...settings,fps:144},[profile]),/GPU H.264/);
});
