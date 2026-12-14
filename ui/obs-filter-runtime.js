import { createGpuFilters, gpuPlan } from './gpu-filters.js';
import { batch } from './render-batch.js';

const video = new Map();
const signatures = new WeakMap();
const worklets = new WeakMap();
const bridge = () => globalThis.window?.kadrDesktop;

function report(error) {
  window.dispatchEvent(new CustomEvent('kadr:filter-error',{detail:error.message}));
}
function close(item) {
  item.closed = true;
  if (item.handle) bridge().closeObsSource(item.handle);
  item.gpu?.dispose();
  item.detach?.();
}
function start(kind,chain,w,h) {
  const item = {handle:crypto.randomUUID(),last:performance.now()};
  item.ready = bridge().openObsFilters(item.handle,kind,chain,w,h);
  return item;
}

export function pruneVideoFilters(now = performance.now()) {
  for (const [id,item] of video) if (now-item.last>7000) {
    close(item);
    video.delete(id);
  }
}

// The same source can appear in the preview, program and several recordings.
// Overlap IPC and rendering, but bound latency and reuse the last finished frame.
export function filteredFrame(source,node,paint) {
  if (!source.obsVideo?.length || !bridge()?.openObsFilters) return node;
  const chain=source.obsVideo.filter(entry=>entry.enabled);
  if (!chain.length) return node;
  const generated = ['color','text'].includes(source.type);
  if (!generated && (!node || (node.tagName==='VIDEO' && node.readyState<2))) return null;
  const width=generated ? Math.max(2,Math.round(source.w*1920)) : node.displayWidth || node.videoWidth || node.naturalWidth || node.width;
  const height=generated ? Math.max(2,Math.round(source.h*1080)) : node.displayHeight || node.videoHeight || node.naturalHeight || node.height;
  if (!width || !height) return null;
  const scale=Math.min(1,1920/width,1920/height,Math.sqrt(1920*1080/(width*height)));
  const w=Math.max(1,Math.floor(width*scale)),h=Math.max(1,Math.floor(height*scale));
  const now=performance.now();
  // Studio mode may have both a pending edit and an on-air version of the
  // same source. Keep their graphs independent until the old one is idle.
  if (!signatures.has(source.obsVideo)) signatures.set(source.obsVideo,JSON.stringify(chain));
  const key=source.id+':'+source.type+':'+width+'x'+height+(source.obsNativeOnly?':native:':':auto:')+signatures.get(source.obsVideo);
  let item=video.get(key);
  if (!item || (item.closed && item.entries!==source.obsVideo)) {
    const canvas=()=>Object.assign(document.createElement('canvas'),{width:w,height:h});
    let gpu;
    if (!source.obsNativeOnly) {
      try { gpu=createGpuFilters(gpuPlan(chain),w,h); } catch { gpu=null; }
    }
    item={entries:source.obsVideo,gpu,busy:0,sequence:0,displayed:0};
    item.fallback=()=>{
      item.gpu?.dispose();
      item.gpu=null;
      Object.assign(item,start('video',chain,w,h),{output:canvas(),
        input:canvas().getContext('2d',{willReadFrequently:true})});
      item.ready.then(()=>{item.active=true;},e=>{if(!item.closed){close(item);report(e);}});
    };
    if (!gpu) item.fallback();
    else if (generated || width!==w || height!==h) item.input=canvas().getContext('2d');
    video.set(key,item);
  }
  item.last=now;
  if (item.gpu) {
    // Reuse a completed render across preview and parallel files. Generated
    // sources are static until a property changes, including in Studio mode.
    const stamp=generated ? JSON.stringify([source.type,source.color,source.text,source.size,source.textAlign,source.h]) : null;
    if (item.gpuReady && !item.gpu.lost() && (generated ? stamp===item.stamp : batch?.filtered.get(item)===node)) return item.gpu.canvas;
    try {
      const ctx=item.input;
      if (ctx) {
        ctx.clearRect(0,0,w,h);
        if (generated) paint(ctx); else ctx.drawImage(node,0,0,w,h);
      }
      if (item.gpu.draw(ctx?.canvas ?? node)) {
        item.sent=now;
        item.gpuReady=true;
        if (!generated) batch?.filtered.set(item,node);
        item.stamp=stamp;
        return item.gpu.canvas;
      }
    } catch { /* Reopen the entire chain in libobs on upload failure. */ }
    item.fallback();
  }
  if (item.active && !item.closed && item.busy<2 && (!item.sent || now-item.sent>=1000/60-1)) {
    item.sent=now;
    item.busy++;
    const sequence=++item.sequence;
    void (async()=>{
      try {
        const ctx=item.input;
        ctx.clearRect(0,0,w,h);
        if (generated) paint(ctx); else ctx.drawImage(node,0,0,w,h);
        const image=ctx.getImageData(0,0,w,h);
        const bytes=await bridge().processObsFilters(item.handle,new Uint8Array(image.data.buffer));
        if(item.closed || sequence<=item.displayed)return;
        const rgba=new Uint8ClampedArray(bytes.buffer,bytes.byteOffset,bytes.byteLength);
        item.output.getContext('2d').putImageData(new ImageData(rgba,w,h),0,0);
        item.displayed=sequence;
        item.rendered=true;
      } catch(error) {
        if(!item.closed){close(item);report(error);}
      } finally {item.busy--;}
    })();
  }
  // Never show an unfiltered frame while the selected effect is starting.
  return item.rendered && !item.closed ? item.output : null;
}

export function releaseAudioFilters(resource) {
  if (resource.obsGraph) close(resource.obsGraph);
  resource.obsGraph=null;
}

export function updateAudioFilters(resource,source,context) {
  if (!bridge()?.openObsFilters) return;
  const chain=source?.obsAudio?.filter(entry=>entry.enabled) ?? [];
  const signature=JSON.stringify(chain);
  if (resource.obsGraph?.signature===signature) return;
  releaseAudioFilters(resource);
  if (!chain.length) return;
  const item=resource.obsGraph=start('audio',chain,1,1);
  item.signature=signature;
  if (!worklets.has(context)) worklets.set(context,context.audioWorklet.addModule('/obs-audio.js'));
  function failure(error) {
    if (item.closed) return;
    close(item);
    report(error);
  }
  Promise.all([item.ready,worklets.get(context)]).then(()=>{
    if(item.closed)return;
    const node=new AudioWorkletNode(context,'kadr-obs-filter',{outputChannelCount:[2],channelCount:2,channelCountMode:'explicit'});
    node.port.onmessage=async ({data})=>{
      if(item.closed)return;
      try {
        const bytes=await bridge().processObsFilters(item.handle,new Uint8Array(data.buffer));
        if (!item.closed) node.port.postMessage(bytes,[bytes.buffer]);
      } catch(error){failure(error);}
    };
    resource.dynamics.disconnect(resource.gain);
    resource.dynamics.connect(node);
    node.connect(resource.gain);
    item.detach=()=>{
      node.port.close();
      resource.dynamics.disconnect(node);
      node.disconnect();
      resource.dynamics.connect(resource.gain);
    };
  }).catch(failure);
}
