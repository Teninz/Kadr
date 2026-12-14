import assert from 'node:assert/strict';
import { spawn, execFile } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdir, mkdtemp, readFile, readdir } from 'node:fs/promises';
import { once } from 'node:events';
import { dirname, join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { tmpdir } from 'node:os';

const run = promisify(execFile);
const wait = delay => new Promise(resolve => setTimeout(resolve, delay));
// Isolate all profiles and keep the resulting MKV files for inspection.
const work = tmpdir();
const testRoot = await mkdtemp(join(work, 'kadr-desktop-test-'));
const oldProfile = join(testRoot, 'legacy');
const newProfile = join(testRoot, 'desktop');
const recordingDirectory = join(testRoot, 'records');
await mkdir(recordingDirectory);
const portProbe = createServer();
portProbe.listen(0, '127.0.0.1');
await once(portProbe, 'listening');
const port = portProbe.address().port;
const origin = `http://127.0.0.1:${port}`;
// Target the unpacked application, including its matching FFmpeg binary.
const exe = resolve(process.argv.find(arg=>arg.startsWith('--exe='))?.slice(6) || '../Kadr-Windows/win-unpacked/Kadr.exe');
const ffmpeg = join(dirname(exe),'resources','ffmpeg','ffmpeg.exe');

const processes = new Set();

async function until(test, label, duration = 12000) {
  const deadline = Date.now() + duration;
  let error;
  while (Date.now() < deadline) {
    try { const result = await test(); if (result) return result; }
    catch (failure) { error = failure; }
    await wait(100);
  }
  throw Error(`${label}${error ? `: ${error.message}` : ''}`);
}

function start(exe, args, env = process.env, windowsHide = !process.argv.includes("--preview")) {
  const child = spawn(exe, args, { windowsHide, env, stdio: ['ignore', 'ignore', 'pipe'] });
  processes.add(child);
  child.stderr.on('data', chunk => { if (process.argv.includes('--verbose')) process.stderr.write(chunk); });
  child.once('exit', () => processes.delete(child));
  return child;
}

async function control(url) {
  const socket = new WebSocket(url);
  await once(socket, 'open');
  let id = 0;
  const pending = new Map();
  socket.addEventListener('message', event => {
    const message = JSON.parse(event.data);
    const task = pending.get(message.id);
    if (!task) return;
    pending.delete(message.id);
    if (message.error) task.reject(Error(message.error.message));
    else task.resolve(message.result);
  });
  socket.addEventListener('close', () => {
    for (const { reject } of pending.values()) reject(Error('DevTools connection closed.'));
    pending.clear();
  });
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    pending.set(++id, { resolve, reject });
    socket.send(JSON.stringify({ id, method, params }));
  });
  async function evaluate(expression, userGesture = false) {
    const reply = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture });
    if (reply.exceptionDetails) throw Error(reply.exceptionDetails.exception?.description || reply.exceptionDetails.text);
    return reply.result.value;
  }
  return { send, evaluate, close: () => socket.close() };
}

const debugPort = root => until(async () => Number((await readFile(join(root, 'DevToolsActivePort'), 'utf8')).split(/\r?\n/)[0]), 'Find DevTools port');
const targets = async port => (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
const browser = async port => control((await (await fetch(`http://127.0.0.1:${port}/json/version`)).json()).webSocketDebuggerUrl);
const page = (port, filter) => until(async () => (await targets(port)).find(filter), 'Find renderer');

await new Promise(r=>portProbe.close(r));

const args=['--use-fake-device-for-media-stream','--mute-audio','--remote-debugging-port=0','--user-data-dir='+newProfile,'--kadr-legacy-profile='+oldProfile];
let previousPort;
async function openStudio() {
 const app=start(exe,args,{...process.env,OBS_WORKBENCH_PORT:String(port)});
 const p=await until(async()=>{ const candidate=await debugPort(join(newProfile,'Profile'));return candidate!==previousPort && candidate; },'New process port');
 previousPort=p;
 const main=await control((await page(p,t=>t.url===origin+'/')).webSocketDebuggerUrl);
 const e=main.evaluate;

 async function close(){const done=once(app,'exit');await e('window.close()').catch(()=>{});await done;main.close()}
 return {e,main,close};
}
const audio=JSON.stringify({desktop:{id:'off',name:''},microphone:{id:'off',name:''}});
const seeded=()=>`localStorage.setItem('kadr-audio-devices-v1',${JSON.stringify(audio)});localStorage.setItem('kadr-open-inputs-at-launch','no');localStorage.setItem('kadr-check-updates','off')`;

try {
 const {e,main,close}=await openStudio();
 await until(()=>e('!!document.querySelector("#welcome[open]")'),'welcome');
 await e(`${seeded()};document.querySelector('#welcome-updates').checked=false;document.querySelector('#welcome-devices').checked=false;document.querySelector('#welcome-terms').click();document.querySelector('#welcome-start').click()`);
 await until(()=>e('!!document.querySelector("#scenes .item")'),'ready');
 const n=Number(process.argv.find(arg=>arg.startsWith('--n='))?.slice(4)||1);
 const fps=Number(process.argv.find(arg=>arg.startsWith('--fps='))?.slice(6)||144);
 const rate=Number(process.argv.find(arg=>arg.startsWith('--rate='))?.slice(7)||fps);
 const time=Number(process.argv.find(arg=>arg.startsWith('--ms='))?.slice(5)||8000);
 const d3d=process.argv.includes('--d3d');
 const tone=process.argv.includes('--tone');
 assert.ok(Number.isInteger(n) && n>=1 && n<=5 && fps>=1 && fps<=600 && rate>=1 && rate<=600 && time>=1000 && time<=120000);
 await e("document.querySelector('#snap-toggle').click()");await wait(300);
 await main.send('Page.enable');await main.send('Page.addScriptToEvaluateOnNewDocument',{source:`(()=>{
 window.metrics={track:0,encode:0,draw:0,native:0,ts:0};
 const enc=VideoEncoder.prototype.encode;const Orig=window.MediaStreamTrackProcessor;
 if(Orig)window.MediaStreamTrackProcessor=class extends Orig{constructor(arg){super(arg);metrics.native++}};
 VideoEncoder.prototype.encode=function(...args){metrics.encode++;return enc.apply(this,args)};
 const old=CanvasRenderingContext2D.prototype.drawImage;
 CanvasRenderingContext2D.prototype.drawImage=function(...args){metrics.draw++;return old.apply(this,args)};
 navigator.mediaDevices.getUserMedia=async ({video})=>{
  if(!video)throw Error('audio off');
  const track=new MediaStreamTrackGenerator({kind:'video'});
  const writer=track.writable.getWriter();
  // A changing grayscale patch allows independent measurement after decoding.
  const c=document.createElement('canvas');c.width=1920;c.height=1080;
  const g=c.getContext('2d',{alpha:false});
  const start=performance.now();
  function paint(){
   const i=++metrics.track;
   g.fillStyle='rgb(28,32,55)';g.fillRect(0,0,1920,1080);
   for(let j=0;j<20;j++){g.fillStyle='hsl('+j*18+',50%,50%)';g.fillRect((i*5+j*110)%1920,160,52,920);}
   const v=24+((i*43)%200);g.fillStyle='rgb('+v+','+v+','+v+')';g.fillRect(0,0,320,160);
   const f=new VideoFrame(c,{timestamp:Math.round((performance.now()-start)*1000)});
   writer.write(f).catch(error=>metrics.error=error.message).finally(()=>f.close());
   if(track.readyState!=='ended')setTimeout(paint,Math.max(1,Math.ceil(start+i*1000/${rate}-performance.now())));
  }
  paint();
  const stream=new MediaStream([track]);
  if(${tone}){
    const ctx=new AudioContext({sampleRate:48000});
    const oscillator=ctx.createOscillator(), sink=ctx.createMediaStreamDestination();
    oscillator.connect(sink);
    oscillator.start();
    stream.addTrack(sink.stream.getAudioTracks()[0]);
    window.toneContext=ctx;
  }
  return stream;
 };
 })()`});
 await e("localStorage.setItem('kadr-open-inputs-at-launch','yes')");
 await e(`(()=>{
  const key='obs-workbench-project-v1',p=JSON.parse(localStorage.getItem(key));
  Object.assign(p.settings,{width:1920,height:1080,outputWidth:1920,outputHeight:1080,fps:${fps}});
  const scene=p.scenes[0];
  scene.sources=[{id:'perf',type:'camera',autoConnect:true,captureEnabled:true,name:'test',visible:true,color:'#dc7828',x:0,y:0,w:1,h:1}];
  if(${process.argv.includes('--layer')})scene.sources.unshift({id:'overlay',type:'color',visible:true,name:'layer',color:'#f15b5b',x:.6,y:.4,w:.15,h:.2});
  scene.sources.find(s=>s.id==='perf').captureAudio=${tone};
  scene.outputs=Array.from({length:${n}},(_,i)=>({kind:'program',sceneId:scene.id,name:'Test'+i,id:'test'+i,background:'#000000',format:'mkv',audioMode:${tone}?'mix':'off',enabled:true}));
  scene.stages=[{id:'one',name:'One',canvasIds:scene.outputs.map(o=>o.id)}];scene.stageId='one';
  Object.assign(p.recording,{d3d11:${d3d},mode:'parallel',encoder:'gpu_h264',rateControl:'cbr'});
  localStorage.setItem(key,JSON.stringify(p));
 })()`);
 await main.send('Page.reload'); await wait(2300);

 console.log('source',await e('window.metrics'),await e("document.querySelector('#status').textContent"),testRoot);
 await e("document.querySelector('#record').click()");
 await until(()=>e("!!document.querySelector('#record-directory')"),'prompt').catch(async err=>{console.log(await e("document.querySelector('#status').textContent"));throw err});
 await e(`(()=>{const d=document.querySelector('#record-directory'); d.value=${JSON.stringify(recordingDirectory)};d.dispatchEvent(new Event('input',{bubbles:true}))})()`);
 await wait(850);
 await e("if(document.querySelector('#accept-audio-risk'))document.querySelector('#accept-audio-risk').checked=true;document.querySelector('#dialog-submit').click()");
 await until(()=>e("!document.querySelector('#pause').hidden"),'running').catch(async err=>{console.log(await e("[document.querySelector('#dialog-error').innerText,document.querySelector('#status').textContent,window.metrics]"));throw err});

 if(process.argv.includes('--pause')){
   await wait(1200);
   const toggle=()=>e("document.querySelector('#pause').click()");
   await toggle();
   await until(()=>e("document.querySelector('#capture-state').dataset.phase==='paused'"),'paused');
   await wait(900);
   await toggle();
   await until(()=>e("document.querySelector('#capture-state').dataset.phase==='recording'"),'resumed');
 }
 const read=()=>e("({...window.metrics,now:performance.now()})");
 const sock=await browser(previousPort);const cores=async()=> (await sock.send('SystemInfo.getProcessInfo')).processInfo.reduce((sum,p)=>sum+p.cpuTime,0);
 const startCpu=await cores();const a=await read();
 const usage=[];
 const started=Date.now();
 while(Date.now()-started<time){
   await wait(Math.min(2000,time-(Date.now()-started)));
   usage.push(await e("document.querySelector('#load-data').textContent"));
 }
 console.log('load',usage.join(' / '));
 const b=await read();console.log('cores',((await cores()-startCpu)*1000/(b.now-a.now)).toFixed(2));sock.close();
 const perSecond=k=>+((b[k]-a[k])*1000/(b.now-a.now)).toFixed(2);
 await e("document.querySelector('#fps').dispatchEvent(new Event('pointerenter'))"); console.log('rates',JSON.stringify({n,fps,d3d,source:perSecond('track'),enc:perSecond('encode'),draws:perSecond('draw'),readers:b.native}),await e("[document.querySelector('#record-encoder').title,document.querySelector('#fps').title,document.visibilityState]"));
 await e("document.querySelector('#record').click()");
 await until(()=>e("!document.querySelector('#take-links').hidden"),'done',45000);
 const files=(await readdir(recordingDirectory,{recursive:true})).filter(f=>f.endsWith('.mkv'));
 await close();
 assert.equal(files.length,n);
 for(const f of files){
  const {stdout,stderr}=await run(ffmpeg,['-hide_banner','-i',join(recordingDirectory,f),'-vf','crop=64:64:48:48,scale=1:1,format=gray','-fps_mode','passthrough','-f','rawvideo','-'],{windowsHide:true,encoding:'buffer'});
  const info=stderr.toString(),seconds=info.match(/Duration: (\d+):(\d+):([.\d]+)/);
  console.log(info.split("\n").filter(l=>l.includes("Video:")||l.includes("bitrate:")).slice(0,2));const duration=+seconds[3]+seconds[2]*60+seconds[1]*3600;
  // Count adjacent changes, not insertions in the stream or different PTS.
  const unique=stdout.filter((x,i)=>!i||Math.abs(x-stdout[i-1])>5).length;
  console.log('file',JSON.stringify({frames:stdout.length,unique,duration,fps:+(stdout.length/duration).toFixed(2),changed:+(unique/duration).toFixed(2)}));
  assert.ok(unique>1,'Expected a changing frame marker');
  if(tone){
    const {stderr:audio}=await run(ffmpeg,['-hide_banner','-i',join(recordingDirectory,f),
      '-vn','-af','volumedetect','-f','null','-'],{windowsHide:true});
    const level=Number(audio.match(/mean_volume: ([-.\d]+) dB/)?.[1]);
    const last=Array.from(audio.matchAll(/time=(\d+):(\d+):([.\d]+)/g)).at(-1);
    const delta=last ? 3600*last[1]+60*last[2]+Number(last[3])-duration : NaN;
    console.log('audio', {level,delta});
    assert.ok(level>-60 && Math.abs(delta)<.15);
  }
 }
}finally{for(const child of processes)child.kill()}
