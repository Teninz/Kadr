// Preview, program, stream and recorders render synchronously. An input may
// change on the next timer callback even if its DOM node is still the same.
export let batch = null;

export function renderBatch(draw) {
  if (batch) return draw();
  batch = { keys: [], filtered: new Map() };
  try { return draw(); }
  finally { batch = null; }
}
