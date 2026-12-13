// Preview, program, stream and recorders render synchronously. An input may
// change on the next timer callback even if its DOM node is still the same.
export let batch = null;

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
