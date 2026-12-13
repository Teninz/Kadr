import { kText } from './i18n.js';
import { defaultBackground } from './recording-config.js';

// Video layers belong to one scene, audio assignments can cross scene boundaries.
export function reconcileSources(project) {
  const known = new Set([...project.recording.defaultAudio, ...project.scenes.flatMap(s => s.sources)].map(s => s.id));
  project.mixerOrder = project.mixerOrder.filter(id => known.has(id));
  for (const scene of project.scenes) {
    const video = new Set(scene.sources.filter(s => !['microphone', 'system', 'application'].includes(s.type)).map(s => s.id));
    const clean = (output, preset) => {
      const hadLayers = output.sourceIds.length;
      output.sourceIds = output.sourceIds.filter(id => video.has(id));
      output.layout = output.layout.filter(layer => output.sourceIds.includes(layer.id));
      if (output.kind === 'layers' && hadLayers && !output.sourceIds.length &&
          output.background === defaultBackground && !output.recordDrawings) {
        output.enabled = false;
        if (!preset) for (const stage of scene.stages) stage.canvasIds = stage.canvasIds.filter(id => id !== output.id);
      }
      output.tracks = output.tracks.filter(track => {
        const assigned = track.sourceIds.length;
        track.sourceIds = track.sourceIds.filter(id => known.has(id));
        if (!assigned || track.sourceIds.length) return true;
        if (output.audioMode === 'tracks') output.removedAudio = true;
        return false;
      });
      if (output.audioMode === 'tracks' && !output.tracks.length) output.audioMode = 'off';
    };
    for (const output of scene.outputs) clean(output, false);
    for (const preset of scene.presets) for (const output of preset.outputs) clean(output, true);
  }
}

export function affectedOutputs(project, sources, deletingScene) {
  const ids = new Set(sources.map(s => s.id));
  const labels = [];
  for (const scene of project.scenes) {
    if (scene === deletingScene) continue;
    const check = (output, prefix) => {
      const affected = output.tracks.filter(track => track.sourceIds.some(id => ids.has(id)));
      const layers = output.sourceIds.filter(id => ids.has(id));
      if (!layers.length && !affected.length) return;
      const empty = layers.length && layers.length === output.sourceIds.length && output.kind === 'layers' &&
        output.background === defaultBackground && !output.recordDrawings;
      const details = affected.map(track => '«' + track.name + '»').join(', ');
      labels.push([prefix, output.name, empty && kText('холст исключится из записи'), details && kText('звук ') + details].filter(Boolean).join(' · '));
    };
    for (const output of scene.outputs) check(output, scene.name);
    for (const preset of scene.presets) for (const output of preset.outputs) check(output, scene.name + kText(' / пресет «') + preset.name + '»');
  }
  return labels;
}

export function channelIssue(source, resource, status) {
  if (!source.visible) return kText('отключён');
  if (source.muted || source.volume === 0) return kText('заглушён');
  if ((source.global || source.type === 'application') && status?.phase !== 'ready') return status?.phase === 'connecting' ? kText('подключается') : kText('недоступен');
  if (!resource?.gain) return kText('нет аудиосигнала от устройства');
  if (resource.stream && !resource.stream.getAudioTracks().some(track => track.readyState === 'live' && track.enabled && !track.muted)) return kText('нет активной аудиодорожки');
  return '';
}
