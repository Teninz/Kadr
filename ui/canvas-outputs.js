import { transformProperties } from './source-config.js';
import { groupFields } from './layer-edits.js';

export function resolveOutput(scene, output) {
  const included = new Set(output.sourceIds);
  const sources = new Map((scene?.sources ?? []).filter(source => included.has(source.id) && !['microphone', 'system', 'application'].includes(source.type))
    .map(source => [source.id, source]));
  const result = [];
  for (const saved of output.layout ?? []) {
    const source = sources.get(saved.id);
    if (!source) continue;
    result.push({ ...source, ...saved });
    sources.delete(saved.id);
  }
  for (const source of sources.values()) result.push({ ...source });
  if (output.fill && result.length === 1) Object.assign(result[0], { x: 0, y: 0, w: 1, h: 1, stretch: false });
  return { name: output.name, sources: result };
}

export function saveOutputLayout(output, scene) {
  output.fill = false;
  output.layout = scene.sources.map(source => ({ id: source.id, ...transformProperties(source), ...groupFields(source), visible: source.visible, locked: source.locked }));
}
