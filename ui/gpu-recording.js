import { kText } from './i18n.js';
// Encode at the canvas boundary. Only compressed AVC is sent to the local
// recording service. The system chooses the GPU, independently of FFmpeg.
export const gpuId = 'gpu_h264';
const bytes=(...args)=>Uint8Array.of(...args);
const text=s=>new TextEncoder().encode(s);
function join(...parts) {
  const result=new Uint8Array(parts.reduce((size,p)=>size+p.length,0));
  let offset=0;
  for(const p of parts){result.set(p,offset);offset+=p.length;}
  return result;
}
function uint(n) {
  const values=[];
  do { values.unshift(n%256); n=Math.floor(n/256); } while(n>0);
  return bytes(...values);
}
function size(n) {
  for(let width=1;width<=4;width++) {
    const marker=2**(7*width);
    if(n<marker-1)return uint(marker+n);
  }
  throw Error(kText('Слишком большой видеокадр.'));
}
const tag=(id,data)=>join(uint(id),size(data.length),data);
const number=(id,n)=>tag(id,uint(n));

// A live Matroska segment needs no seek or end marker. Each cluster carries
// its own absolute millisecond timestamp so dropping a frame cannot shift audio.
export function avcHeader({width,height,fps},description) {
  const app=text('Kadr');
  return join(
    tag(0x1a45dfa3,join(number(0x4286,1),number(0x42f7,1),number(0x42f2,4),number(0x42f3,8),
      tag(0x4282,text('matroska')),number(0x4287,4),number(0x4285,2))),
    uint(0x18538067),bytes(1,255,255,255,255,255,255,255),
    tag(0x1549a966,join(number(0x2ad7b1,1000000),tag(0x4d80,app),tag(0x5741,app))),
    tag(0x1654ae6b,tag(0xae,join(number(0xd7,1),number(0x73c5,1),number(0x83,1),
      number(0x23e383,Math.round(1e9/fps)),tag(0x86,text('V_MPEG4/ISO/AVC')),
      tag(0x63a2,description),tag(0xe0,join(number(0xb0,width),number(0xba,height)))))));
}

export function avcCluster(chunk,base=0) {
  const time=number(0xe7,Math.round((chunk.timestamp-base)/1000));
  const block=join(bytes(0xa3),size(chunk.byteLength+4),bytes(0x81,0,0,chunk.type==='key'?128:0));
  const head=join(uint(0x1f43b675),size(time.length+block.length+chunk.byteLength),time,block);
  const buffer=new Uint8Array(head.length+chunk.byteLength);
  buffer.set(head);
  chunk.copyTo(buffer.subarray(head.length));
  return buffer;
}

export function gpuConfig({width,height,fps,bitrate},mode) {
  const blocks=Math.ceil(width/16)*Math.ceil(height/16);
  const level=[[3600,108000,'1f'],[5120,216000,'20'],[8192,245760,'28'],
    [8704,522240,'2a'],[22080,589824,'32'],[36864,983040,'33'],[36864,2073600,'34']]
    .find(([limit,rate])=>blocks<=limit && blocks*fps<=rate);
  if(!level || !['vbr','cbr'].includes(mode))throw Error(kText('Для GPU H.264 уменьшите FPS или разрешение и выберите CBR или VBR.'));
  return {codec:'avc1.6400'+level[2],width,height,framerate:fps,bitrate:bitrate*1000,
    hardwareAcceleration:'prefer-hardware',latencyMode:'realtime',avc:{format:'avc'},
    bitrateMode:mode==='cbr'?'constant':'variable'};
}

async function timed(work) {
  let timer;
  try {
    return await Promise.race([work,new Promise((_,reject)=>{
      timer=setTimeout(()=>reject(Error(kText('Кодировщик GPU не отвечает.'))),10000);
    })]);
  } finally {clearTimeout(timer);}
}

// A late timer can be followed by an early one. Accept the late sample in
// the next slot without synthesizing frames. The grace period is bounded
// in time and cannot mask a sustained backlog or a real encoder stall.
export function captureIndex(position, next, fps, lateTicks) {
  const lag = position - next;
  const tolerance = lateTicks < 2 ? Math.max(.82,Math.min(1.25,fps*.021)) : .82;
  return lag >= 0 && lag < tolerance ? next : Math.max(0, Math.round(position));
}

export class GpuRecorder extends EventTarget {
  state='inactive';
  frames=0;
  #previous;
  repeated=0;
  renderer='';
  dropped=0;
  #encoder;
  #session;
  #leader;
  #splitting;
  get shared() { return Boolean(this.#leader); }
  #base;
  #end=-1;
  #submitted=0;
  #drained;
  #elapsed=0;
  #since=0;
  #last=-1;
  #lateTicks=0;
  #key=-Infinity;
  #parts=[];
  #bytes=0;
  #description;
  #lastTimestamp=-1;
  get durationMs() {
    if (this.#lastTimestamp < 0 || this.#base == null || this.frames !== this.#submitted) return undefined;
    return (this.#lastTimestamp - this.#base) / 1000 + 1000 / this.settings.fps;
  }
  #priming=true;
  #error;
  #stopping=false;

  constructor(settings,mode) {
    super();
    this.settings=settings;
    this.settingsMode=mode;
    this.config=gpuConfig(settings,mode);
  }

  async prepare(pool) {
    // Some hardware backends cap the encoder's rate-control hint at 120.
    // Preserve the actual frame clock, AVC level and Matroska time base.
    let supported = globalThis.VideoEncoder && (await VideoEncoder.isConfigSupported(this.config)).supported;
    if (!supported && globalThis.VideoEncoder && this.config.framerate > 120) {
      const hint = {...this.config, framerate:120};
      supported = (await VideoEncoder.isConfigSupported(hint)).supported;
      if (supported) this.config = hint;
    }
    if (!supported)
      throw Error(kText('GPU H.264 недоступен для этого режима. Выберите другой кодировщик или уменьшите FPS.'));
    // At a stage boundary the last packets of the old file can arrive
    // after the next keyframe was submitted. Route by timestamp range.
    const match=pool.findIndex(rec=>rec.#session && !rec.#error && !rec.#leader && !rec.#splitting &&
      rec.#encoder.state==='configured' && JSON.stringify(rec.config)===JSON.stringify(this.config));
    if(match>=0) {
      const previous=pool.splice(match,1)[0];
      this.#session=previous.#session;
      this.#encoder=previous.#encoder;
      this.#description=previous.#description;
      this.#session.owners.add(this);
      this.#priming=false;
      return;
    }
    this.#openEncoder();
    const {width,height}=this.config;
    const blank=new OffscreenCanvas(width,height);
    blank.getContext('2d',{alpha:false}).fillRect(0,0,width,height);
    const sample=new VideoFrame(blank,{timestamp:0});
    try {this.#encoder.encode(sample,{keyFrame:true});} finally {sample.close();}
    await timed(this.#encoder.flush());
    if(this.#error)throw this.#error;
    if(!this.#description)throw Error(kText('GPU не вернул параметры H.264.'));
    this.#priming=false;
  }

  #openEncoder() {
    const session=this.#session={owners:new Set([this]),last:0};
    this.#encoder=new VideoEncoder({
      output:(chunk,meta)=>{
        let payload;
        // Every matching owner uses the same base. Copy compressed bytes
        // once even when several independent file writers consume them.
        const cluster=base=>payload??=avcCluster(chunk,base);
        for(const rec of session.owners) {
          if(!rec.#priming && !(chunk.timestamp>=rec.#base && chunk.timestamp<=rec.#end))continue;
          try {rec.#output(chunk,meta,cluster);}
          catch(error){rec.#fail(error);}
          // Parallel files have overlapping ranges. A later stage starts
          // beyond the previous end and must not receive its delayed packets.
        }
      },
      error:error=>{for(const rec of session.owners)rec.#fail(error);},
    });
    this.#encoder.configure(this.config);
  }

  follow(leader) {
    this.#leader=leader;
    this.#session=leader.#session;
    this.#session.owners.add(this);
    this.#encoder=leader.#encoder;
    this.config=leader.config;
    this.#description=leader.#description;
    this.#priming=false;
  }

  reserve() {
    if (!this.#session || this.#leader || this.#splitting || this.#error) return;
    const spare=new GpuRecorder(this.settings,this.settingsMode);
    spare.follow(this);
    spare.#leader=null;
    return spare;
  }

  async #split() {
    try {
      // Freeze the old timestamp range before waiting. A frame delivered
      // after the edit must never enter the edited file from the old feed.
      if (this.frames<this.#submitted) await timed(this.#encoder.flush());
      if (this.#stopping || this.#error) return;
      this.close();
      this.#openEncoder();
      this.#key=-Infinity;
    } catch (error) { this.#fail(error); }
  }

  #fail(error) {
    if(this.#error)return;
    this.#error=error;
    if(!this.#priming)this.dispatchEvent(Object.assign(new Event('error'),{error}));
  }

  #output(chunk,meta,cluster) {
    const desc=meta?.decoderConfig?.description;
    if(desc) {
      const next=new Uint8Array(desc);
      if(this.frames && (next.length!==this.#description.length || next.some((v,i)=>v!==this.#description[i])))
        throw Error(kText('Параметры видеопотока изменились во время записи.'));
      this.#description=next;
    }
    if(this.#priming || this.#error)return;
    if(!this.frames) {
      if(chunk.type!=='key')throw Error(kText('Первый кадр H.264 должен быть ключевым.'));
      this.#parts.push(avcHeader(this.settings,this.#description));
    }
    if(chunk.timestamp<=this.#lastTimestamp)throw Error(kText('Нарушена последовательность кадров GPU.'));
    this.#lastTimestamp=chunk.timestamp;
    const data=cluster(this.#base);
    this.#parts.push(data);
    this.#bytes+=data.length;
    this.frames++;
    if(this.frames===this.#submitted)this.#drained?.();
    if(this.#bytes>=2*1024*1024 || this.#parts.length>=Math.max(1,this.settings.fps/2))this.#emit();
  }

  #emit() {
    if(!this.#parts.length)return;
    const data=new Blob(this.#parts,{type:'video/x-matroska'});
    this.#parts=[];
    this.#bytes=0;
    this.dispatchEvent(Object.assign(new Event('dataavailable'),{data}));
  }

  start() {
    if(this.#error)throw this.#error;
    this.state='recording';
    this.#since=performance.now();
  }
  pause() {
    this.#previous=undefined;
    this.#elapsed+=performance.now()-this.#since;
    this.state='paused';
  }
  resume() {
    this.#since=performance.now();
    this.#key=-Infinity;
    this.state='recording';
  }
  capture(plan,now,videoKey) {
    if(this.state!=='recording' || this.#error || this.#splitting)return;
    const leader=this.#leader;
    const changed=this.videoKey!=null && this.videoKey!==videoKey;
    this.videoKey=videoKey;
    if (!leader && changed) {
      // When the first canvas changes, keep the old encoder with the
      // remaining canvases. Only the edited view needs a new keyframe.
      const peers=[...this.#session.owners].filter(owner=>owner.#leader===this);
      if (peers.length) {
        const [next,...rest]=peers;
        next.#leader=null;
        for (const other of rest)other.#leader=next;
        this.#splitting=this.#split().finally(()=>{this.#splitting=null;});
        return;
      }
    }
    if (leader) {
      if (videoKey==null || videoKey!==leader.videoKey) {
        this.#leader=null;
        this.#splitting=this.#split().finally(()=>{this.#splitting=null;});
        return;
      }
      this.#base=leader.#base;
      this.#end=leader.#end;
      this.#last=leader.#last;
      this.#key=leader.#key;
      this.#lateTicks=leader.#lateTicks;
      this.#previous=leader.#previous;
      this.#submitted=leader.#submitted;
      this.renderer=leader.renderer;
      this.dropped=leader.dropped;
      this.repeated=leader.repeated;
      return;
    }
    const {fps}=this.settings;
    const position=(this.#elapsed+now-this.#since)*fps/1000;
    // Keep an established cadence across timer jitter. Snap back to the
    // recording clock after a genuine stall instead of accumulating delay.
    const next=this.#last+1;
    const index=captureIndex(position,next,fps,this.#lateTicks);
    if(index<=this.#last || this.#encoder.encodeQueueSize>=6)return;
    try {
      // VideoFrame can read unchanged pixels. captureStream plans still need
      // a fresh canvas paint, even if they display the same static slide.
      this.#base ??= this.#session.last+Math.round(1e6/fps);
      const timestamp=Math.round(index*1e6/fps);
      const timing={timestamp:this.#base+timestamp,duration:Math.round((index+1)*1e6/fps)-timestamp};
      const input=plan.inputFrame?.();
      let frame;
      if(input) {
        try {frame=new VideoFrame(input,{...timing,alpha:'discard'});}
        catch { /* Fall back to composition if the device frame cannot be wrapped. */ }
        if(frame && input===this.#previous)this.repeated++;
      }
      this.#previous=frame ? input : undefined;
      if(frame)this.renderer='VideoFrame → GPU';
      else if((frame=plan.gpuFrame?.(timing)))this.renderer='Direct3D 11 · ANGLE';
      else {
        this.renderer=plan.compositor?.unavailable ? kText('Canvas 2D · Direct3D 11 недоступен') : 'Canvas 2D';
        let surface = plan.canvas;
        if (plan.gpuSurface) surface = plan.gpuSurface();
        else plan.render?.();
        frame=new VideoFrame(surface,timing);
      }
      const keyFrame=index-this.#key>=fps*(this.settings.keyframe ?? 2);
      try {this.#encoder.encode(frame,{keyFrame});} finally {frame.close();}
      this.#session.last=this.#end=this.#base+timestamp;
      this.#submitted++;
      if(keyFrame)this.#key=index;
      this.dropped+=index-this.#last-1;
      this.#lateTicks=position-index>=.82 ? this.#lateTicks+1 : 0;
      this.#last=index;
    } catch(error){this.#fail(error);}
  }
  async stop() {
    if(this.#stopping)return;
    this.#stopping=true;
    this.state='inactive';
    try {
      if(this.#splitting)await this.#splitting;
      const shared=this.#session?.owners.size>1;
      if(shared && this.frames<this.#submitted && !this.#error) {
        // A shared flush can stall the next file. Allow the encoder to
        // deliver late packets naturally, with a bound for missing packets.
        await new Promise(resolve=>{
          const timer=setTimeout(resolve,150);
          this.#drained=()=>{clearTimeout(timer);resolve();};
        });
        this.#drained=null;
      }
      if(!this.#error && this.#last>=0 && (!shared || this.frames<this.#submitted))
        await timed(this.#encoder.flush());
    } catch(error){this.#fail(error);}
    finally {
      this.dropped=Math.max(0,this.#last+1-this.frames);
      this.#emit();
      this.close();
      this.dispatchEvent(new Event('stop'));
    }
  }
  close() {
    this.#previous=undefined;
    if(!this.#session)return;
    this.#session.owners.delete(this);
    if(!this.#session.owners.size && this.#encoder && this.#encoder.state!=='closed')this.#encoder.close();
    this.#session=null;
  }
}

// Keep all sessions open together during preflight, including mixed profiles.
export async function prepareGpuGroup(settings,outputs,pool=[],keys=[]) {
  const group=outputs.map(o=>o.encoder===gpuId ? new GpuRecorder(settings,o.rateControl) : null);
  try {
    // Let the active stream submit frames between driver initializations.
    const leaders=new Map();
    for (const [i,recorder] of group.entries()) {
      if (!recorder)continue;
      const key=keys[i]==null ? null : JSON.stringify([outputs[i].rateControl,keys[i]]);
      if (key && leaders.has(key))recorder.follow(leaders.get(key));
      else {
        await recorder.prepare(pool);
        if (key)leaders.set(key,recorder);
      }
    }
  } catch (error) {
    group.forEach(rec=>rec?.close());
    throw Error(kText('Проверка GPU H.264. ')+error.message+kText(' Проверьте число одновременных записей.'));
  }
  return group;
}
