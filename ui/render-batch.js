// Preview, program, stream and recorders render synchronously. An input may
// change on the next timer callback even if its DOM node is still the same.
export let batch = null;

// Video settings (size, frame rate and bitrate) are segment-wide. The
// encoder pool separately checks rate control. Audio and container differ
// per file. Keep this key live so edits can split a shared stream safely.
export function canvasVideoKey(item,studio) {
  if (studio || item.recordDrawings || !item.sceneId) return null;
  return JSON.stringify([item.sceneId,item.background,item.kind,
    item.kind==='layers' ? [item.sourceIds,item.layout,item.fill] : null]);
}

// resolveOutput only overrides geometry, visibility and editing metadata.
// Filters, assets and live resources belong to the same scene source ID.
function sameLayer(a,b) {
  if (!a.id || a.id!==b.id || a.type!==b.type) return false;
  for (const key of ['x','y','w','h','stretch','rotation','flipX','flipY']) if (a[key]!==b[key]) return false;
  return ['left','right','top','bottom'].every(side=>(a.crop?.[side]??0)===(b.crop?.[side]??0));
}

// Only reuse a clean layer stack at the bottom, within the current tick.
export function layeredSurface(scene,item,sources,canvas,paint,extend) {
  if (!batch || item.recordDrawings) {paint();return canvas;}
  const layers=sources.filter(s=>s.visible && !['microphone','system','application'].includes(s.type));
  const entries=batch.compositions??=[];
  let base;
  for(const entry of entries) {
    if(entry.scene!==scene || entry.background!==item.background ||
        entry.canvas.width!==canvas.width || entry.canvas.height!==canvas.height ||
        !entry.layers.length || entry.layers.length>layers.length)continue;
    const offset=layers.length-entry.layers.length;
    if(!entry.layers.every((layer,i)=>sameLayer(layer,layers[i+offset])))continue;
    if(!offset)return entry.canvas;
    if(!base || entry.layers.length>base.layers.length)base=entry;
  }
  if(base)extend(base.canvas,layers.slice(0,layers.length-base.layers.length));
  else paint();
  entries.push({scene,background:item.background,layers,canvas});
  return canvas;
}

// GPU encoders consume a snapshot synchronously. A clean program canvas can
// serve several files in this batch. Never reuse a canvas with annotations,
// a layer selection, a different background or another output resolution.
export function programSurface(scene, item, canvas, paint) {
  if (!batch || item.kind !== 'program' || item.recordDrawings) {
    paint();
    return canvas;
  }
  const surfaces = batch.surfaces ??= [];
  const found = surfaces.find(entry => entry.scene === scene && entry.background === item.background &&
    entry.canvas.width === canvas.width && entry.canvas.height === canvas.height);
  if (found) return found.canvas;
  paint();
  surfaces.push({scene, background:item.background, canvas});
  return canvas;
}

export function renderBatch(draw) {
  if (batch) return draw();
  batch = { keys: [], filtered: new Map() };
  try { return draw(); }
  finally {
    const snapshots = batch.snapshots;
    batch = null;
    if (snapshots) for (const entry of snapshots.values()) entry.frame.close();
  }
}
