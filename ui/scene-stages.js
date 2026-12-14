import { kText, kFmt } from './i18n.js';
import { defaultOutput, MAX_OUTPUTS, readOutput } from './recording-config.js';

export const createStage = (name, canvasIds = []) => ({ id: crypto.randomUUID(), name, canvasIds: [...canvasIds] });

export const mainCanvas = scene => scene.outputs[0];
export const currentStage = scene => scene.stages.find(stage => stage.id === scene.stageId) ?? scene.stages[0];

export function copyScene(scene, name) {
  const copy = structuredClone(scene);
  copy.id = crypto.randomUUID();
  copy.name = name;
  const sourceIds = new Map();
  const canvasIds = new Map();
  for (const source of copy.sources) {
    const next = crypto.randomUUID();
    sourceIds.set(source.id, next);
    source.id = next;
  }
  const remap = key => sourceIds.get(key) ?? key;
  const remapControl = key => key.replace(/^([^:]+):([^:]+)/, (_, kind, id) => kind + ':' + remap(id));
  for (const boards of [copy.pluginBoards,...(copy.pluginGroups?.saved??[]).map(group=>group.boards)])
    for (const [pad, keys] of Object.entries(boards ?? {})) boards[pad] = keys.map(remapControl);
  if (copy.pluginLabels) copy.pluginLabels = Object.fromEntries(Object.entries(copy.pluginLabels).map(([key,value])=>[remapControl(key),value]));
  for (const canvas of [...copy.outputs, ...copy.presets.flatMap(preset => preset.outputs)]) {
    // A preset and its live canvas can refer to the same output.
    if (!canvasIds.has(canvas.id)) canvasIds.set(canvas.id, crypto.randomUUID());
    canvas.id = canvasIds.get(canvas.id);
    canvas.sceneId = copy.id;
    canvas.sourceIds = canvas.sourceIds.map(remap);
    for (const layer of canvas.layout) layer.id = remap(layer.id);
    for (const track of canvas.tracks) track.sourceIds = track.sourceIds.map(remap);
  }
  for (const stage of copy.stages) {
    const active = stage.id === scene.stageId;
    stage.id = crypto.randomUUID();
    if (active) copy.stageId = stage.id;
    stage.canvasIds = stage.canvasIds.map(key => canvasIds.get(key)).filter(Boolean);
  }
  return copy;
}

export function stageCanvases(scene, stage = currentStage(scene)) {
  const wanted = new Set(stage.canvasIds);
  return scene.outputs.filter(output => wanted.has(output.id));
}

export function readSceneCanvases(raw, sceneId, fallback = {}) {
  const source = Array.isArray(raw) ? raw : [];
  const ids = new Set();
  const outputs = source.map((entry, index) => {
    const output = readOutput(entry, index);
    output.sceneId = sceneId;
    if (ids.has(output.id)) output.id = crypto.randomUUID();
    ids.add(output.id);
    return output;
  });
  const main = outputs.findIndex(item => item.kind === 'program');
  if (main >= 0) outputs.unshift(...outputs.splice(main, 1));
  else outputs.unshift({ ...defaultOutput(), sceneId, name: kText('Сцена'), ...fallback });
  return outputs;
}

export function readSceneStages(raw, stageId, outputs, defaultIds = [outputs[0].id]) {
  const known = new Set(outputs.map(item => item.id));
  const ids = new Set();
  const usableId = value => typeof value === 'string' && /^[\w-]{1,80}$/.test(value) && !ids.has(value);
  const stages = (Array.isArray(raw) ? raw : []).filter(item => item && typeof item === 'object').map((item, index) => {
    const id = usableId(item.id) ? item.id : crypto.randomUUID();
    ids.add(id);
    const name = typeof item.name === 'string' ? item.name.trim().slice(0, 96) : '';
    const canvasIds = Array.isArray(item.canvasIds) ? [...new Set(item.canvasIds.filter(value => known.has(value)))].slice(0, MAX_OUTPUTS) : [];
    return { id, name: name || kFmt`Этап ${index + 1}`, canvasIds };
  });
  if (!stages.length) stages.push(createStage(kText('Основной этап'), defaultIds.slice(0, MAX_OUTPUTS)));
  return { stages, stageId: stages.some(stage => stage.id === stageId) ? stageId : stages[0].id };
}
