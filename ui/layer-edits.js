import { kText } from './i18n.js';
import { transformProperties, visualFilters } from './source-config.js';

export function groupFields(raw) {
  const groupId = typeof raw?.groupId === 'string' && /^[\w-]{1,80}$/.test(raw.groupId) ? raw.groupId : '';
  return { groupId, groupName: groupId ? String(raw.groupName ?? '').trim().slice(0, 60) || kText('Группа') : '' };
}

// Only compositing properties are reversible. The device, its running stream,
// audio controls and plugin connection stay attached to the original object.
function layerValues(source) {
  const { id, name, visible, locked, text, color, size, textAlign } = source;
  return { id, name, visible, locked, text, color, size, textAlign, obsVideo: source.obsVideo, obsNativeOnly: source.obsNativeOnly,
    ...transformProperties(source), ...visualFilters(source), ...groupFields(source) };
}

export function composition(scene) {
  return { ...scene, sources: scene.sources.map(source => ({ ...source, ...layerValues(source) })),
    outputs: [{ ...scene.outputs[0] }] };
}

export function snapshot(scene, canvas) {
  if (canvas) {
    const { layout, sourceIds, fill, background } = canvas;
    return { canvas, values: structuredClone({ layout, sourceIds, fill, background }) };
  }
  return { scene, refs: scene.sources.slice(), values: {
    sources: scene.sources.map(layerValues), background: scene.outputs[0].background,
  } };
}

export function restore(frame) {
  if (frame.canvas) Object.assign(frame.canvas, structuredClone(frame.values));
  else {
    frame.scene.sources = frame.refs.map((ref, i) => Object.assign(ref, frame.values.sources[i]));
    frame.scene.outputs[0].background = frame.values.background;
  }
}

export function differs(a, b) { return JSON.stringify(a.values) !== JSON.stringify(b.values); }

// Reconciliation after a deletion can affect assignments in other scenes.
// Retain only changed fields. Never roll back later unrelated routing edits.
export function watchAssignments(project) {
  const fields = [];
  function track(target, keys) {
    for (const key of keys) fields.push({ target, key, before: structuredClone(target[key]) });
  }
  track(project, ['mixerOrder']);
  for (const scene of project.scenes) {
    for (const stage of scene.stages) track(stage, ['canvasIds']);
    for (const output of [...scene.outputs, ...scene.presets.flatMap(p => p.outputs)]) {
      track(output, ['sourceIds', 'layout', 'enabled', 'tracks', 'removedAudio', 'audioMode']);
    }
  }
  return () => fields.filter(field => {
    field.after = structuredClone(field.target[field.key]);
    return JSON.stringify(field.before) !== JSON.stringify(field.after);
  });
}

export function applyAssignments(fields, forward) {
  for (const { target, key, before, after } of fields) {
    const current = forward ? before : after;
    if (JSON.stringify(target[key]) === JSON.stringify(current)) target[key] = structuredClone(forward ? after : before);
  }
}

export class LayerHistory {
  past = [];
  future = [];
  clear() { this.past.length = this.future.length = 0; }
  add(entry) {
    if (!differs(entry.before, entry.after)) return;
    this.past.push(entry);
    if (this.past.length > 50) this.past.shift();
    this.future.length = 0;
  }
  next(redo) { return (redo ? this.future : this.past).at(-1); }
  step(redo) {
    const entry = this.next(redo);
    if (!entry) return;
    restore(redo ? entry.after : entry.before);
    applyAssignments(entry.fields, redo);
    (redo ? this.past : this.future).push((redo ? this.future : this.past).pop());
    return entry;
  }
}

export function selectedLayers(sources, ids) {
  return sources.filter(source => ids.has(source.id));
}

export function boundsOf(items) {
  const x = Math.min(...items.map(s => s.x));
  const y = Math.min(...items.map(s => s.y));
  return { x, y, w: Math.max(...items.map(s => s.x + s.w)) - x, h: Math.max(...items.map(s => s.y + s.h)) - y };
}

export function moveBlock(items, block, target, after) {
  if (!target || block.includes(target)) return false;
  const rest = items.filter(item => !block.includes(item));
  const index = rest.indexOf(target);
  if (index < 0) return false;
  rest.splice(index + Number(after), 0, ...block);
  items.splice(0, items.length, ...rest);
  return true;
}
