import { kText, kFmt } from './i18n.js';
import { readObsStack } from './source-config.js';
import { filterEditor, pluginManager } from './obs-plugins.js';
import { setupQtWorkspace } from './qt-workspace.js';
import { pruneVideoFilters } from './obs-filter-runtime.js';
import { batch, canvasVideoKey, layeredSurface, programSurface, renderBatch } from './render-batch.js';
import { previewBudget } from './render-policy.js';
import { D3DCompositor } from './d3d-compositor.js';
import { pruneKeys } from './video-key.js';
import { asset, MediaSources, storeImport } from './media.js';
import { mediaSources, packCollection, unpackCollection, remapMedia, retiredImports, shareable } from './collection-archive.js';
import { fullFrameInput } from './fast-input.js';
import { captureFps, defaultBackground, defaultOutput, formats, frameRates, MAX_OUTPUTS, MAX_VIDEO_RATE,
  MIN_VIDEO_RATE, readPresets, readRecording, resolutions, replayDurations, validBackground, validFps } from './recording-config.js';
import { engineConfig, Recorder, recordingApi } from './recording.js';
import { encodingFor, encodingLabel } from './record-encoders.js';
import { folderButton, recovering, showRecovery } from './recovery.js';
import { diagnosticLines, diagnosticWarning, showHistory } from './history.js';
import { Streamer } from './streaming.js';
import { audioSyncNotice, readStreaming, streamEncoders, streamEndpoint, streamPlatforms } from './stream-config.js';
import { canCarryAudio, openSettings, shortcut } from './settings.js';
import { readDocument } from './privacy.js';
import { devicePicker, readDevices, saveDevices } from './audio-devices.js';
import { DefaultAudio } from './default-audio.js';
import { setupUpdates } from './updates.js';
import { routingEditor, MonitorOutput, streamInputs, canListen, applicationPicker, possibleEcho } from './audio-routing.js';
import { createMeter, startAudioMeters } from './audio-meters.js';
import { firstDeadline, liveScene, loopFrequency, renderCounters } from './render-policy.js';
import { audioProperties, readAudioFilters, clamp, fromDecibels, toDecibels, transformProperties, visualFilters } from './source-config.js';
import { bindReorder, place } from './reorder.js';
import { mediaAspect, renderScene, sourceContains } from './render-scene.js';
import { bitratePlan, bitrateProfiles } from './bitrate.js';
import { affectedOutputs, reconcileSources, channelIssue } from './recording-checks.js';
import { alignmentGuides, alignmentOptions, alignPosition, resizePosition, snapPosition } from './canvas-alignment.js';
import { resolveOutput, saveOutputLayout } from './canvas-outputs.js';
import { readDockLayout, setupDockLayout } from './dock-layout.js';
import { readDrawingLayers } from './drawing.js';
import { setupDrawing } from './drawing-ui.js';
import { copyScene, createStage, currentStage, mainCanvas, readSceneCanvases, readSceneStages, stageCanvases } from './scene-stages.js';
import { setupStreamChat } from './stream-chat.js';
import { chatPlatform, chatTarget, readChatSettings } from './chat-routing.js';
import { chatAppearanceEditor, loadAppearance, saveAppearance } from './chat-appearance.js';
import { menuLeft } from './chat-viewport.js';
import { composition, snapshot, restore, differs, groupFields, LayerHistory, watchAssignments, applyAssignments, selectedLayers, boundsOf, moveBlock } from './layer-edits.js';
import { twitchBroadcastForm } from './twitch-broadcast.js';
import { setupBroadcastDock } from './broadcast-dock.js';
import { twitchSettings } from './twitch-settings.js';
import { ReplayBuffer } from './replay.js';
import { effects, groups, readEffect, readTransitionSettings } from './scene-transitions.js';
import { paintTransition } from './transition-render.js';
import { makeTransitionEditor } from './transition-editor.js';
import { obsInteraction, obsSourceEditor } from './obs-source-editor.js';
import { pluginActions, readBoards, readLabels, readGroups, changeGroup, setupCommandPanels } from './plugin-commands.js';
import { captureHint, sourceCards, sourceCatalog, sourcePreview } from './source-catalog.js';

const $ = id => document.getElementById(id);
const types = {
  display: kText('Захват экрана или окна'), game: kText('Игра'), chat: kText('Чат Twitch'), camera: kText('Устройство захвата видео'),
  image: kText('Изображение'), media: kText('Медиаисточник'), browser: kText('Браузер / виджет'), text: kText('Текст'), color: kText('Источник цвета'),
  microphone: kText('Захват входного аудиопотока'), system: kText('Захват системного звука'),
  application: kText('Звук приложения'),
  'obs-plugin': kText('Видеоисточник из плагина OBS'),
};
const glyphs = { display: '▣', game: '⌖', chat: '≡', camera: '◩', image: '▧', media: '▶', browser: '◎', text: 'T', color: '◼', microphone: '♪', system: '♫', 'obs-plugin': '◇' };
glyphs.application = '♬';
const audioOnly = source => ['microphone', 'system', 'application'].includes(source.type);
const liveType = source => ['display', 'game', 'camera', 'microphone', 'system'].includes(source.type);
const localDevice = source => source.type === 'camera' || source.type === 'microphone';
const displayType = source => ['display', 'game', 'system'].includes(source.type);
const assetType = type => type === 'image' || type === 'media';
const externalVideo = source => source.type === 'browser' || source.type === 'obs-plugin';
const id = () => crypto.randomUUID();
const number = (value, fallback) => typeof value === 'number' && Number.isFinite(value) ? value : fallback;
const name = (value, fallback) => typeof value === 'string' && value.trim() ? value.trim().slice(0, 96) : fallback;
const color = (value, fallback) => /^#[0-9a-f]{6}$/i.test(value) ? value : fallback;
const defaultSettings = { width: 1920, height: 1080, outputWidth: 1920, outputHeight: 1080, fps: 30, fpsMode: 'preset',
  bitrate: 7000, rateMode: 'auto', rateProfile: 'balance', snapEnabled: true };
const backgroundColors = [
  [kText('Чёрный'), '#000000'], [kText('Белый'), '#ffffff'], [kText('Хромакей · зелёный'), '#00ff00'],
  [kText('Хромакей · синий'), '#0000ff'], [kText('Хромакей · пурпурный'), '#ff00ff'], [kText('Хромакей · красный'), '#ff0000'],
  [kText('Хромакей · голубой'), '#00ffff'], [kText('Хромакей · жёлтый'), '#ffff00'],
];
function makeScene(title) {
  const sceneId = id();
  const outputs = readSceneCanvases(undefined, sceneId, { recordDrawings: true });
  return { id: sceneId, name: title, sources: [], outputs, presets: [], ...readSceneStages(undefined, undefined, outputs) };
}

function sharedRecordingSettings({ mode, mainEnabled, outputs, presets, ...rest }) { return rest; }

const storageKey = 'obs-workbench-project-v1';
const cameraSizes = ['640x480', '1280x720', '1920x1080'];

function readProject(input) {
  if (input?.version !== 1 || !Array.isArray(input.scenes) || !input.scenes.length) {
    throw Error(kText('Ожидается коллекция сцен OBS Workbench в формате версии 1.'));
  }
  const recording = readRecording(input.recording);
  const ids = new Set(recording.defaultAudio.map(source => source.id));
  const uniqueId = value => {
    const candidate = typeof value === 'string' && /^[\w-]{1,80}$/.test(value) && !ids.has(value) ? value : id();
    ids.add(candidate);
    return candidate;
  };
  const scenes = input.scenes.slice(0, 100).map(scene => ({
    id: uniqueId(scene?.id), name: name(scene?.name, kText('Сцена')),
    pluginBoards: readBoards(scene?.pluginBoards),
    pluginGroups: readGroups(scene?.pluginGroups),
    pluginLabels: readLabels(scene?.pluginLabels),
    drawings: readDrawingLayers(scene?.drawings),
    sources: Array.isArray(scene?.sources) ? scene.sources.slice(0, 100).filter(source => Object.hasOwn(types, source?.type)).map(source => ({
      id: uniqueId(source.id), name: name(source.name, types[source.type]), type: source.type,
      text: typeof source.text === 'string' ? source.text.slice(0, 500) : '',
      color: color(source.color, '#ffffff'), size: clamp(number(source.size, 90), 12, 400),
      ...audioProperties(source), ...transformProperties(source), ...visualFilters(source), ...groupFields(source),
      obsVideo:readObsStack(source.obsVideo),
      obsNativeOnly:source.obsNativeOnly===true,
      visible: source.visible !== false, locked: source.locked === true,
      captureAudio: source.captureAudio === true,
      ...(source.type === 'application' ? { kind: 'application',
        appKey: typeof source.appKey === 'string' && /^[A-F0-9]{64}\.\d{1,10}\.\d{16,20}$/.test(source.appKey) ? source.appKey : '' } : {}),
      gameMode: ['direct','fullscreen'].includes(source.gameMode) ? source.gameMode : 'window',
      gameTarget: typeof source.gameTarget === 'string' ? source.gameTarget.slice(0,2048) : '',
      gameCursor: source.gameCursor !== false,
      widgetUrl: typeof source.widgetUrl === 'string' ? source.widgetUrl.slice(0, 3000) : '',
      widgetWidth: clamp(number(source.widgetWidth, 800), 160, 1920),
      widgetHeight: clamp(number(source.widgetHeight, 600), 160, 1920),
      widgetTransparent: source.widgetTransparent !== false,
      widgetAudio: source.widgetAudio === true,
      obsPlugin: typeof source.obsPlugin === 'string' && /^[a-f0-9]{64}$/.test(source.obsPlugin) ? source.obsPlugin : '',
      obsSource: typeof source.obsSource === 'string' ? source.obsSource.slice(0, 128) : '',
      obsSettings: typeof source.obsSettings === 'string' ? source.obsSettings.slice(0, 128000) : '{}',
      autoConnect: source.autoConnect !== false,
      captureEnabled: source.captureEnabled !== false,
      captureSurface: ['monitor', 'window', 'browser'].includes(source.captureSurface) ? source.captureSurface : '',
      captureLabel: typeof source.captureLabel === 'string' ? source.captureLabel.slice(0, 200) : '',
      deviceId: typeof source.deviceId === 'string' ? source.deviceId.slice(0, 256) : '',
      assetId: typeof source.assetId === 'string' ? source.assetId.slice(0, 80) : '',
      fileName: typeof source.fileName === 'string' ? source.fileName.slice(0, 255) : '',
      createdAt: number(source.createdAt, 0),
      cameraSize: cameraSizes.includes(source.cameraSize) ? source.cameraSize : '',
      cameraFps: frameRates.includes(source.cameraFps) ? source.cameraFps : 0,
      loop: source.loop !== false, textAlign: ['left', 'center', 'right'].includes(source.textAlign) ? source.textAlign : 'left',
    })) : [],
  }));
  const settings = { ...defaultSettings };
  if (resolutions.includes(`${input.settings?.width}x${input.settings?.height}`)) {
    settings.width = input.settings.width;
    settings.height = input.settings.height;
  }
  settings.outputWidth = settings.width;
  settings.outputHeight = settings.height;
  if (resolutions.includes(`${input.settings?.outputWidth}x${input.settings?.outputHeight}`)) {
    settings.outputWidth = input.settings.outputWidth;
    settings.outputHeight = input.settings.outputHeight;
  }
  if (validFps(input.settings?.fps)) settings.fps = input.settings.fps;
  if (input.settings?.fpsMode === 'manual' || !frameRates.includes(settings.fps)) settings.fpsMode = 'manual';
  settings.bitrate = Math.round(clamp(number(input.settings?.bitrate, 6000), MIN_VIDEO_RATE, MAX_VIDEO_RATE));
  settings.rateMode = input.settings?.rateMode === 'manual' || (input.settings?.rateMode === undefined && Number.isFinite(input.settings?.bitrate)) ? 'manual' : 'auto';
  if (Object.hasOwn(bitrateProfiles, input.settings?.rateProfile)) settings.rateProfile = input.settings.rateProfile;
  Object.assign(settings, readTransitionSettings(input.settings));
  settings.snapEnabled = input.settings?.snapEnabled !== false;
  settings.showOutline = input.settings?.showOutline !== false;
  const selectedId = scenes.find(scene => scene.id === input.selectedId)?.id ?? scenes[0].id;
  const fallback = {
    background: validBackground(input.settings?.background) ? input.settings.background.toLowerCase() : defaultBackground,
    recordDrawings: input.settings?.recordDrawings !== false,
  };
  const containsScene = id => scenes.some(scene => scene.id === id);
  const belongsTo = (output, sceneId) => (output.kind === 'layers' && containsScene(output.sceneId) ? output.sceneId : selectedId) === sceneId;
  for (const [index, scene] of scenes.entries()) {
    const raw = input.scenes[index];
    const inherited = recording.outputs.filter(output => belongsTo(output, scene.id));
    const legacy = !Array.isArray(raw?.outputs);
    scene.outputs = readSceneCanvases(legacy ? inherited : raw.outputs, scene.id, legacy ? fallback : { recordDrawings: true });
    if (legacy) {
      const first = mainCanvas(scene);
      if (recording.mode !== 'parallel' || !inherited.some(item => item.id === first.id)) first.background = fallback.background;
      first.recordDrawings = fallback.recordDrawings;
    }
    const defaultIds = recording.mode === 'parallel' && legacy && (inherited.length || scene.id === selectedId)
      ? inherited.filter(output => output.enabled).map(output => output.id)
      : (legacy && scene.id === selectedId && !recording.mainEnabled ? [] : [mainCanvas(scene).id]);
    Object.assign(scene, readSceneStages(raw?.stages, raw?.stageId, scene.outputs, defaultIds));
    scene.presets = legacy ? recording.presets.flatMap(preset => {
      const outputs = preset.outputs.filter(output => belongsTo(output, scene.id));
      return outputs.length ? [{ name: preset.name, outputs: readSceneCanvases(outputs, scene.id, { ...fallback, enabled: false }) }] : [];
    }) : readPresets(raw.presets);
  }
  const ordered = new Set([...recording.defaultAudio, ...scenes.flatMap(scene => scene.sources)].map(source => source.id));
  const mixerOrder = Array.isArray(input.mixerOrder) ? [...new Set(input.mixerOrder.filter(id => ordered.has(id)))]: [];
  const loaded = { version: 1, scenes, selectedId, settings, recording: sharedRecordingSettings(recording), mixerOrder,
    docks: readDockLayout(input.docks), streaming: readStreaming(input.streaming), twitchVod: input.twitchVod === true };
  reconcileSources(loaded);
  return loaded;
}

let project;
let loadError;
try {
  const saved = localStorage.getItem(storageKey);
  project = saved && readProject(JSON.parse(saved));
} catch (error) {
  loadError = error.message;
}
project ??= { version: 1, scenes: [makeScene(kText('Сцена'))], settings: { ...defaultSettings, ...readTransitionSettings() } };
project.selectedId ??= project.scenes[0].id;
project.recording ??= sharedRecordingSettings(readRecording());
project.mixerOrder ??= [];
project.docks ??= readDockLayout();
project.streaming ??= readStreaming();
let sourceId = null;
let programId = project.selectedId;
let studio = false;
let onAir;
let committed;
let routingChanges = [];
const layerHistory = new LayerHistory();
let selection = new Set();
const retiredLayers = new Map();
const pendingAssetsKey = 'kadr-retired-layer-assets';
let clipboardLayers = [];
let programTransition;
let recordingTransition;
const transitionBuffers = new WeakMap();
let stopRenderTimer;
let renderRate;
let loopRate = 0;
let loopEpoch = null;
let movingPreview = false;
let windowVisible = true;
let editorVisible = !document.hidden;
let pendingPreview;
let editRevision = 0;
const counters = renderCounters();
let lastPreviewFrame = -Infinity;
let fpsHint = '';
let scenePasses = 0;
let reducedPreviewUntil = 0;
let renderedProgram = null;
let submitDialog;
let disposeDialog;
let drag;
let lastTake;
let loadSample;
let pollingLoad = false;
let popupAnchor;
let captureRisk = '';
let diskWarning = '';
let recordingRate = 0;
let canvasId = null;
let canvasComposition;
let lastDrawingOwner;
const drawingOrigins = new Set();

const selected = () => project.scenes.find(scene => scene.id === project.selectedId);
const program = () => onAir ?? project.scenes.find(scene => scene.id === programId) ?? selected();
const activeCanvas = () => selected().outputs.find(output => output.id === canvasId && output !== mainCanvas(selected()));
const drawingOwner = () => activeCanvas() ?? selected();
const canvasBackground = () => (activeCanvas() ?? mainCanvas(selected())).background;
const canvasScene = () => activeCanvas() ? canvasComposition : selected();
const currentSource = () => canvasScene()?.sources.find(source => source.id === sourceId);
const sourceScene = output => project.scenes.find(scene => scene.id === output.sceneId);
const outputScene = output => resolveOutput(sourceScene(output), output);
const media = new MediaSources((sourceId, error) => {
  if (!allSources().some(source => source.id === sourceId)) return;
  message(error || kText('Захват остановлен. Подключите источник в списке слева.'), Boolean(error));
  refresh();
}, (sourceId, event) => {
  const source = allSources().find(item => item.id === sourceId);
  if (!source) return;
  if (event.kind === 'commands') {
    commandPanels.refresh();
    if (project.recording.globalKeys.length || registered.size) void syncKeys();
  } else if (event.kind === 'settings' && typeof event.settings === 'string' && event.settings.length <= 128000) {
    source.obsSettings = event.settings;
    save();
  } else if (event.kind === 'showProperties') {
    if ($('settings-dialog').open || $('dialog-submit').disabled) return;
    if ($('dialog').open) closeDialog();
    editSource(source);
  }
});
const defaultAudio = new DefaultAudio(media, () => {
  updateProgramAudio();
  refreshMixer();
});
const recorder = new Recorder(updateRecordControls);
window.kadrDesktop?.onQtPanel?.((id,action)=>{
  if (['failed','closed','detached','crash'].includes(action)) {
    qtWorkspace.remove(id);
    document.querySelector('.obs-manager')?.dispatchEvent(new Event('qtclosed'));
    if(action==='crash') message(kText('Сбой расширения. Подробности в менеджере плагинов.'),true);
    if(action==='detached') message(kText('Панель открыта в отдельном окне.'),true);
    return;
  }
  if (action==='start' && recorder.phase==='idle' && !document.querySelector('dialog[open]'))
    void record().catch(error=>message(error.message,true));
  if (action==='stop' && ['recording','paused'].includes(recorder.phase))
    void Promise.resolve(recorder.stop()).catch(error=>message(error.message,true));
});
const headphones = new MonitorOutput(media, () => programAudioSources().filter(s => canListen(s) && s.listen), error => {
  refresh();
  message(error, true);
});
const streamer = new Streamer(updateStreamControls, error => message(error, true));
const preview = $('preview');
const output = $('program');
const previewContext = preview.getContext('2d', { alpha: false });
const outputContext = output.getContext('2d', { alpha: false });
const programContent = document.createElement('canvas');
const programContext = programContent.getContext('2d');
const meterElements = new Map();
const pendingConnections = new WeakSet();
const startupKey = 'kadr-open-inputs-at-launch';
let startupDevices = localStorage.getItem(startupKey) !== 'no';
let audioDevices = readDevices();
// These choices belong to this installation. Imported scenes cannot authorize a one-click broadcast.
const quickStart = {
  record: localStorage.getItem('kadr-quick-record') === 'yes',
  live: localStorage.getItem('kadr-quick-live') === 'yes',
};
const preparingOutput = new Set();
let choosingFolder = false;
function setQuickStart(kind, enabled) {
  localStorage.setItem('kadr-quick-' + kind, enabled ? 'yes' : 'no');
  quickStart[kind] = enabled;
}
const monitoring = new Set();
const deviceRequests = new Map();
const temporaryDevices = new Map();
let preparingStage = false;
const drawing = setupDrawing({
  preview, owner: drawingOwner, ready: () => !drag, save,
  repaint() { editRevision++; showOutline(); frame(true, false); },
  onStrokeStart(owner) {
    lastDrawingOwner = owner;
    if (recorder.phase !== 'idle' && recorder.phase !== 'saving') drawingOrigins.add(owner);
  },
});

function message(text, isError = false) {
  $('status').textContent = text;
  $('status').title = text;
  $('take-links').hidden = true;
  $('status').classList.toggle('error', isError);
}

let commandPanels;
function save() {
  invalidatePreview();
  updateStudio();
  commandPanels?.refresh();
  try {
    localStorage.setItem(storageKey, JSON.stringify(project));
    if (project.recording.globalKeys.length || registered.size) syncKeys();
    return true;
  } catch (error) {
    message(kFmt`Не удалось сохранить коллекцию. ${error.message}`, true);
  }
}

const dockLayout = setupDockLayout(document.querySelector('main'), $('stage'), () => project.docks, layout => {
  project.docks = layout;
  save();
});
const qtWorkspace=setupQtWorkspace(dockLayout,()=>actions['obs-manager'](),message);
commandPanels = setupCommandPanels({
  layout:dockLayout, scene:selected, audio:()=>project.recording.defaultAudio, resources:media.resources,
  pending:()=>pendingConnections,
  async connect(source) {
    if (pendingConnections.has(source)) return;
    if (media.resources.has(source.id)) {
      if (committed?.refs.includes(source))
        throw Error(kText('Этот источник в программе. Чтобы заменить подключение, добавьте новый слой в предпросмотр или переключите программу на другую сцену.'));
      media.disconnect(source.id);
      source.autoConnect = false;
    } else {
      await reconnectSource(source);
      if (!media.resources.has(source.id)) return;
      source.autoConnect = true;
    }
    save();
    refresh();
  },
  keys:()=>project.recording.hotkeys, save, popup:openPopup, report:message, interact:interactWithObsSource,
  add:()=>editSource(undefined,false,'obs-plugin'),
  editGroup(scene,action) {
    const current=scene.pluginGroups.name;
    const remove=action==='delete';
    const name=nameInput(action==='rename'?current:'');
    name.maxLength=64;
    const title={new:kText('Новая группа пультов'),duplicate:kText('Дублировать группу'),
      rename:kText('Переименовать группу'),delete:kText('Удалить группу пультов')}[action];
    openDialog(title,[remove?element('p','settings-note',current+' · '+kText('Источники и фильтры останутся на сцене.')):field(kText('Название'),name)],()=>{
      if(action==='rename' && name.value.trim()===current)return;
      if(!changeGroup(scene,action,name.value.trim())) throw Error(kText('Укажите уникальное название группы.'));
      save();
    },remove?kText('Удалить'):kText('Применить'));
    if(!remove) name.select();
  },
  rename(item) {
    const scene=selected();
    const title=input('text',scene.pluginLabels?.[item.id] ?? '');
    title.maxLength=64;
    title.placeholder=item.original || item.label;
    openDialog(kText('Подпись кнопки'),[field(kText('Оставьте пустым для исходной подписи'),title)],()=>{
      scene.pluginLabels ??= {};
      if (title.value.trim()) scene.pluginLabels[item.id]=title.value.trim();
      else delete scene.pluginLabels[item.id];
      save();
    });
    title.select();
  },
  apply(changes) {
    const finish = startEdit(kText('Команды плагинов'),false,null);
    for (const {item,enabled} of changes) item.set(enabled);
    updateProgramAudio();
    finish();
    refresh();
  }
});
const broadcastDock = setupBroadcastDock($('broadcast-panel'), {
  layout:dockLayout, provider:() => project.streaming.provider, node:element, field, changed:updateViewMenu,
});

function updateCanvasComposition() {
  const output = activeCanvas();
  if (!output) {
    canvasId = null;
    canvasComposition = undefined;
  } else if (!drag) {
    canvasComposition = output.kind === 'layers' ? outputScene(output) : { name: output.name, sources: [] };
  }
}

function storeCanvasLayout() {
  const output = activeCanvas();
  if (output?.kind === 'layers') saveOutputLayout(output, canvasComposition);
}

function showTheme(theme) {
  document.documentElement.dataset.theme = theme;
  window.kadrDesktop?.setTheme(theme);
  const switcher = $('theme-switch');
  const light = theme === 'light';
  switcher.setAttribute('aria-label', light ? kText('Включить тёмную тему') : kText('Включить светлую тему'));
  switcher.title = switcher.getAttribute('aria-label');
  $('theme-label').textContent = light ? kText('Тёмная тема') : kText('Светлая тема');
}

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
}

const paths = {
  history: 'M2 7a6 6 0 1 1 1.2 4.7 M2 3v4h4 M8 4.8V8l2.4 1.6',
  folder: 'M1.5 4a1 1 0 0 1 1-1H6l1.5 1.7h6a1 1 0 0 1 1 1v6.6a1 1 0 0 1-1 1h-11a1 1 0 0 1-1-1zM2 7h12',
  layers: 'M1.5 5 8 1.8 14.5 5 8 8.3z M1.5 8l6.5 3.3L14.5 8M1.5 11l6.5 3.3 6.5-3.3',
  camera: 'M2 4h8v8H2z M10 7l4-2v6l-4-2',
  display: 'M1.5 2.5h13v9h-13z M8 12v2 M5.5 14h5',
  game: 'M6 4h4q3 0 3.6 3l1 4c.5 2-1.6 2.5-2.6 1.4L10 10H6l-2 2.4C3 13.5.9 13 1.4 11l1-4Q3 4 6 4z M4 7.3h3 M5.5 5.8v3 M10 8h.1 M11.6 6.6h.1',
  image: 'M2 2h12v12H2z M2 12l4-4 3 3 2-2 3 3 M11 5.5a1 1 0 1 1-2 0 1 1 0 1 1 2 0',
  media: 'M4 2.5v11L13 8z',
  browser: 'M1.5 8a6.5 6.5 0 1 0 13 0 6.5 6.5 0 1 0-13 0 M2 8h12M8 1.5q-5 6.5 0 13 5-6.5 0-13',
  text: 'M3 5V3h10v2 M8 3v10 M6 13h4',
  microphone: 'M6 4a2 2 0 0 1 4 0v3a2 2 0 0 1-4 0z M3.5 7a4.5 4.5 0 0 0 9 0 M8 12v2',
  application: 'M1 3h14v10H1z M1 6h14 M5 10h1 M8 8v3 M11 9v1',
  color: 'M8 1.5s4.7 5.8 4.7 8a4.7 4.7 0 0 1-9.4 0c0-2.2 4.7-8 4.7-8z',
  chat: 'M2 2.5h12v9H8l-4 2.5v-2.5H2z M5 6h6 M5 8.5h4',
  expand: 'M3.5 6 8 10.5 12.5 6',
  check: 'M3 8l3.5 3.5 6.5-7',
  pause: 'M5.5 3.5v9M10.5 3.5v9',
  plus: 'M3 8h10M8 3v10',
  broadcast: 'M6.5 8a1.5 1.5 0 1 0 3 0 1.5 1.5 0 1 0-3 0 M5 5a4.2 4.2 0 0 0 0 6 M11 5a4.2 4.2 0 0 1 0 6 M3 3a7 7 0 0 0 0 10 M13 3a7 7 0 0 1 0 10',
  bin: 'M2 4h12M6 4V2h4v2M4 4l.6 10h6.8L12 4M7 7v4M9 7v4',
  edit: 'M2 14l1-4 8.5-8.5 3 3L6 13zM10 3l3 3',
  eye: 'M1 8s3-5 7-5 7 5 7 5-3 5-7 5-7-5-7-5z M10 8a2 2 0 1 1-4 0 2 2 0 0 1 4 0z',
  hidden: 'M2 2l12 12 M4 4C2 6 1 8 1 8s3 5 7 5c1 0 2-.3 3-1 M7 3h1c4 0 7 5 7 5s-.5 1-1.5 2',
  lock: 'M4 7h8v7H4z M6 7V5a2 2 0 0 1 4 0v2',
  unlock: 'M4 7h8v7H4z M6 7V5a2 2 0 0 1 4 0',
  speaker: 'M2 6h3l4-3v10l-4-3H2z M11 5c2 1 2 5 0 6 M13 3c3 2 3 8 0 10',
  mute: 'M2 6h3l4-3v10l-4-3H2z M11 6l4 4 M15 6l-4 4',
  grip: 'M5 3h.1 M11 3h.1 M5 8h.1 M11 8h.1 M5 13h.1 M11 13h.1',
  gear: 'M8 5a3 3 0 1 0 0 6 3 3 0 0 0 0-6z M7 1h2l.7 2.2 1 .6 2.1-.5 1 1.7-1.5 1.7v1.6l1.5 1.7-1 1.7-2.1-.5-1 .6L9 15H7l-.7-2.2-1-.6-2.1.5-1-1.7 1.5-1.7V7.7L2.2 6l1-1.7 2.1.5 1-.6z',
};

function symbol(icon) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 16 16');
  svg.setAttribute('aria-hidden', 'true');
  svg.classList.add('ui-symbol');
  const path = document.createElementNS(svg.namespaceURI, 'path');
  path.setAttribute('d', paths[icon] ?? paths.layers);
  svg.append(path);
  return svg;
}

$('quick-history').prepend(symbol('history'));
$('take-folder').prepend(symbol('folder'));
$('canvas-list').append(symbol('expand'));
$('dialog-close').onclick = () => $('dialog').requestClose();
$('quick-add').onclick = () => $('source-tools').firstElementChild?.click();
$('take-folder').onclick = async () => {
  if (!lastTake?.directory) return;
  try { await window.kadrDesktop.openRecordFolder(lastTake.directory); }
  catch { recordingResult(); }
};

function tool(icon, title, callback, pressed) {
  const button = element('button', 'icon', paths[icon] ? '' : icon);
  button.type = 'button';
  button.title = title;
  button.setAttribute('aria-label', title);
  if (pressed !== undefined) button.setAttribute('aria-pressed', pressed);
  if (paths[icon]) button.append(symbol(icon));
  button.addEventListener('click', callback);
  return button;
}

function transitionOptions(id = project.settings.transition) {
  return readEffect(id, project.settings.transitionProfiles[id]);
}

function beginTransition(from, to, snapshot) {
  const id = project.settings.transition;
  if (id !== 'cut' && from !== to) return { id, from, to, snapshot, options: transitionOptions(id), start: performance.now() };
}

function change(programNext, removing = false) {
  const scene = project.scenes.find(scene => scene.id === programNext);
  if (!scene || (programId === programNext && !studioDirty())) return;
  let snapshot;
  if (project.settings.transition !== 'cut' && (programTransition || removing)) {
    drawProgram();
    snapshot = document.createElement('canvas');
    snapshot.width = programContent.width;
    snapshot.height = programContent.height;
    snapshot.getContext('2d').drawImage(programContent, 0, 0);
  }
  const previous = program();
  commitProgram(scene);
  programTransition = beginTransition(previous, program(), snapshot);
  programId = programNext;
  collectLayers();
}

function selectScene(scene) {
  if (scene === selected() && !activeCanvas()) return;
  switchWorkspace(scene, currentStage(scene), null).catch(error => message(error.message, true));
}

async function switchWorkspace(scene, stage, nextCanvas = canvasId, confirmed = false) {
  if (drag || preparingStage || recorder.switching || ['starting', 'saving'].includes(recorder.phase)) return;
  const taking = ['recording', 'paused'].includes(recorder.phase);
  if (taking && (scene !== selected() || stage !== currentStage(scene))) {
    if (!confirmed) {
      preparingStage = true;
      try { await requestDevices('next', stageInputs(scene, stage)); }
      finally { preparingStage = false; }
      if (!['recording', 'paused'].includes(recorder.phase)) return releaseDevices('next');
      const review = checkAudio(scene, stage);
      if (review.risk) {
        openDialog(kText('Проверка звука · ') + stage.name, [review.panel,
          element('p', 'settings-note', kText('Текущий этап продолжится до подтверждения. Для изменения назначений завершите запись.'))],
          () => {
            if (!['recording', 'paused'].includes(recorder.phase)) throw Error(kText('Запись завершена.'));
            return switchWorkspace(scene, stage, nextCanvas, true);
          }, kText('Перейти с текущим звуком'), false, () => releaseDevices('next'));
        return;
      }
    }
    try {
      const next = prepareStageRecording(scene, stage);
      const previous = selected();
      const switched = await recorder.switchStage(next.plans, media, next.settings, next.details, () => {
        const prior = recordingTransition;
        recordingTransition = recorder.phase === 'recording' ? beginTransition(previous, scene) : undefined;
        return () => { recordingTransition = prior; };
      });
      if (!switched) return;
      deviceRequests.set('record', stageInputs(scene, stage));
      captureRisk = next.risk;
      recordingRate = next.bytesPerSecond;
    } finally { releaseDevices('next'); }
  }
  project.selectedId = scene.id;
  scene.stageId = stage.id;
  if (!studio) change(scene.id);
  save();
  activateCanvas(nextCanvas);
  updateRecordControls();
  if (taking) message(kFmt`Записывается этап «${stage.name}» · ${scene.name}.`);
}

function activateCanvas(nextId) {
  if (drag) return;
  selection.clear();
  canvasId = nextId;
  sourceId = null;
  updateCanvasComposition();
  sizePreview();
  refresh();
  frame(true);
  $('canvas-tabs').querySelector('[aria-current="true"]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
}

function refreshStages() {
  const scene = selected();
  const stage = currentStage(scene);
  const sceneLabel = $('routing-scene');
  sceneLabel.textContent = scene.name;
  sceneLabel.title = scene.name;
  const select = $('stage-select');
  select.replaceChildren(...scene.stages.map(stage => new Option(stage.name, stage.id)));
  select.value = stage.id;
  select.title = stage.name;
  const summary = $('routing-record-summary');
  const canvases = stageCanvases(scene, stage);
  const count = canvases.length;
  const label = !count ? kText('Выберите холсты') : ({
    recording: kText('Идёт запись · ') + count, paused: kText('На паузе · ') + count,
    starting: kText('Подготовка…'), saving: kText('Сохранение…'),
  })[recorder.phase] ?? kFmt`${count} ${count === 1 ? kText('холст') : count < 5 ? kText('холста') : kText('холстов')} для записи`;
  summary.dataset.phase = recorder.phase;
  if (summary.textContent !== label) summary.textContent = label;
  summary.dataset.armed = Boolean(count);
  summary.title = count ? canvases.map(canvas => canvas === mainCanvas(scene) ? kText('Основной') : canvas.name).join(', ')
    : kText('Отметьте нужные холсты на вкладках перед началом записи');
  select.disabled = recorder.switching || ['starting', 'saving'].includes(recorder.phase);
  $('add-stage').disabled = $('stage-options').disabled = recorder.phase !== 'idle';
}

$('stage-select').addEventListener('change', event => {
  const scene = selected();
  const stage = scene.stages.find(item => item.id === event.currentTarget.value);
  event.currentTarget.value = currentStage(scene).id;
  if (stage) switchWorkspace(scene, stage).catch(error => message(error.message, true));
});

function editStage(previous) {
  if (recorder.phase !== 'idle') return;
  const scene = selected();
  const title = nameInput(previous?.name ?? kFmt`Этап ${scene.stages.length + 1}`);
  openDialog(previous ? kText('Переименовать этап') : kText('Добавить этап'), [
    field(kText('Название'), title),
    ...(previous ? [] : [element('p', 'settings-note', kText('На новом этапе будет тот же набор холстов. Включённые холсты можно изменить независимо.'))]),
  ], () => {
    const label = name(title.value, kText('Этап'));
    if (scene.stages.some(stage => stage !== previous && stage.name.toLocaleLowerCase() === label.toLocaleLowerCase())) {
      throw Error(kText('У этой сцены уже есть этап с таким названием.'));
    }
    if (previous) previous.name = label;
    else {
      const stage = createStage(label, currentStage(scene).canvasIds);
      scene.stages.push(stage);
      scene.stageId = stage.id;
    }
    save();
    updateRecordControls();
  }, previous ? kText('Сохранить') : kText('Создать'));
  title.select();
}

$('add-stage').onclick = () => editStage();
$('stage-options').addEventListener('click', event => {
  event.stopPropagation();
  const scene = selected();
  const stage = currentStage(scene);
  delete $('popup').dataset.menu;
  openPopup([
    [kText('Переименовать этап…'), () => editStage(stage)],
    [kText('Удалить этап…'), () => openDialog(kText('Удалить этап?'), [element('p', '', kFmt`Удалить этап «${stage.name}» из сцены «${scene.name}»?`)], () => {
      scene.stages.splice(scene.stages.indexOf(stage), 1);
      scene.stageId = scene.stages[0].id;
      save();
      updateRecordControls();
    }, kText('Удалить')), scene.stages.length < 2],
  ], event.currentTarget);
});

function excludeCanvas(scene, output) {
  for (const stage of scene.stages) stage.canvasIds = stage.canvasIds.filter(id => id !== output.id);
}

function toggleCanvasRecording(target, stage) {
  if (recorder.phase !== 'idle' || !selected().outputs.includes(target) || currentStage(selected()) !== stage) return;
  if (stage.canvasIds.includes(target.id)) stage.canvasIds = stage.canvasIds.filter(id => id !== target.id);
  else if (stage.canvasIds.length < MAX_OUTPUTS) stage.canvasIds.push(target.id);
  else return message(kText('На одном этапе можно записывать до пяти холстов одновременно.'), true);
  save();
  updateRecordControls();
}

function refreshCanvasTabs() {
  const scene = selected();
  const stage = currentStage(scene);
  const first = mainCanvas(scene);
  const idle = recorder.phase === 'idle';
  const list = $('canvas-tabs');
  const focused = document.activeElement?.dataset.canvasControl;
  const tabs = [[null, kText('Основной'), stage.canvasIds.includes(first.id)],
    ...scene.outputs.slice(1).map(item => [item, item.name, stage.canvasIds.includes(item.id)])];
  const signature = JSON.stringify([scene.id, stage.id, canvasId, recorder.phase, tabs.map(([item, title, enabled]) => [item?.id, title, enabled])]);
  if (list.dataset.signature !== signature) {
    list.dataset.signature = signature;
    list.replaceChildren(...tabs.map(([item, title, enabled]) => {
      const tab = element('div', 'canvas-tab');
      const key = item?.id ?? 'main';
      const open = element('button', 'canvas-tab-name', title);
      open.type = 'button';
      open.title = title;
      open.dataset.canvasControl = `${key}:select`;
      if ((item?.id ?? null) === canvasId) open.setAttribute('aria-current', 'true');
      open.onclick = () => activateCanvas(item?.id ?? null);
      const arm = element('button', 'canvas-arm');
      arm.type = 'button';
      arm.dataset.canvasControl = `${key}:arm`;
      arm.disabled = !idle;
      arm.setAttribute('aria-pressed', enabled);
      arm.dataset.phase = enabled ? recorder.phase : 'off';
      const state = enabled ? ({ recording: kText('Идёт запись'), paused: kText('На паузе'), saving: kText('Сохраняется'), starting: kText('Подготовка') })[recorder.phase] ?? kText('Выбран для записи') : kText('Вне записи');
      arm.setAttribute('aria-label', kFmt`Холст «${title}» · ${state}`);
      arm.title = state + (idle ? (enabled ? kText(' · Исключить из этапа') : kText(' · Включить в этап')) : '');
      if (enabled && recorder.phase !== 'recording') arm.append(symbol(recorder.phase === 'paused' ? 'pause' : 'check'));
      arm.onclick = () => toggleCanvasRecording(item ?? first, stage);
      bindContextMenu(tab, open, point => canvasMenu(item ?? first, open, point));
      tab.append(open, arm);
      return tab;
    }));
    if (focused) [...list.querySelectorAll('button')].find(button => button.dataset.canvasControl === focused)?.focus({ preventScroll: true });
    updateTabOverflow();
  }
  $('add-canvas').disabled = !idle;
}

function updateTabOverflow() {
  const list = $('canvas-tabs');
  const menu = $('canvas-list');
  const width = list.clientWidth + (menu.hidden ? 0 : menu.offsetWidth + parseFloat(getComputedStyle(list.parentElement).gap));
  const last = list.lastElementChild;
  menu.hidden = !last || last.getBoundingClientRect().right - list.getBoundingClientRect().left + list.scrollLeft + 2 <= width;
  list.querySelector('[aria-current=true]')?.parentElement.scrollIntoView({ block: 'nearest', inline: 'nearest' });
}
new ResizeObserver(updateTabOverflow).observe($('canvas-tabs').parentElement);
$('canvas-tabs').addEventListener('wheel', event => {
  const list = event.currentTarget;
  if (!event.deltaY || event.deltaX || event.ctrlKey || list.scrollWidth <= list.clientWidth) return;
  list.scrollLeft += event.deltaY;
  event.preventDefault();
}, { passive: false });
$('canvas-list').onclick = event => {
  event.stopPropagation();
  $('popup').dataset.menu = 'canvases';
  openPopup(selected().outputs.map((item, index) => {
    const key = index ? item.id : null;
    return [index ? item.name : kText('Основной'), () => activateCanvas(key), key === canvasId];
  }), event.currentTarget);
};

function addCanvas() {
  if (recorder.phase !== 'idle') return;
  const scene = selected();
  const stage = currentStage(scene);
  const title = nameInput(kFmt`Холст ${scene.outputs.length + 1}`);
  openDialog(kText('Добавить холст записи'), [field(kText('Название'), title),
    element('p', 'settings-note', kFmt`Холст будет доступен на всех этапах сцены «${scene.name}».`)], () => {
    const sourceIds = scene.sources.filter(source => source.visible && !audioOnly(source)).map(source => source.id);
    const output = { ...defaultOutput(), name: name(title.value, kText('Холст')), kind: 'layers', sceneId: scene.id, sourceIds };
    scene.outputs.push(output);
    if (sourceIds.length && stage.canvasIds.length < MAX_OUTPUTS) stage.canvasIds.push(output.id);
    save();
    activateCanvas(output.id);
    updateRecordControls();
  }, kText('Создать'));
  title.select();
}

function editCanvasLayers(output = activeCanvas()) {
  if (!output || output.kind !== 'layers' || recorder.phase !== 'idle') return;
  const owner = selected();
  if (!owner.outputs.includes(output)) return;
  const stage = currentStage(owner);
  const scene = sourceScene(output);
  if (!scene) return message(kText('Выберите сцену для этого холста в настройках параллельной записи.'), true);
  const included = new Set(output.sourceIds);
  const entries = scene.sources.filter(source => !audioOnly(source)).map(source => ({ source, label: types[source.type] }));
  if (!entries.length) return message(kFmt`Добавьте видеоисточники в сцену «${scene.name}», затем выберите их для холста.`, true);
  const ids = new Set(entries.filter(({ source }) => included.has(source.id)).map(({ source }) => source.id));
  const cards = sourceCards(entries, { glyphs, paint: paintSourcePreview, multiple: true,
    selected: source => ids.has(source.id), press(source) {
      if (ids.has(source.id)) ids.delete(source.id);
      else ids.add(source.id);
    } });
  const layers = element('div', 'source-layer-catalog');
  layers.append(element('p', '', kFmt`Выберите источники сцены «${scene.name}» для этого холста.`), cards);
  openDialog(kFmt`Источники холста «${output.name}»`, [layers], () => {
    const finish = startEdit(kText('Состав холста'), true, output);
    output.sourceIds = [...ids];
    output.layout = output.layout.filter(layer => ids.has(layer.id));
    if (!ids.size && output.background === defaultBackground && !output.recordDrawings) excludeCanvas(owner, output);
    else if (!included.size && stage.canvasIds.length < MAX_OUTPUTS && !stage.canvasIds.includes(output.id)) stage.canvasIds.push(output.id);
    if (output === activeCanvas() && !ids.has(sourceId)) sourceId = null;
    finish();
    refresh();
    updateRecordControls();
  }, kText('Применить'), true);
}

function duplicateItem(scene, canvas) {
  if (recorder.phase !== 'idle' || !project.scenes.includes(scene)) return;
  const items = canvas ? scene.outputs : project.scenes;
  const main = canvas === mainCanvas(scene);
  const base = (main ? kText('Основной') : (canvas ?? scene).name).slice(0, 76);
  const exists = value => items.some(item => item.name.toLowerCase() === value.toLowerCase());
  let initial = base + kText(' · копия');
  for (let i = 2; exists(initial); i++) initial = base + kText(' · копия ') + i;
  const title = nameInput(initial);
  const note = canvas ? kText('Расположение слоёв можно менять независимо. Источники и их свойства общие. Отметьте новую вкладку, чтобы включить её в запись.')
    : kText('В копии будут свои источники, холсты и этапы. Экран и окна потребуется выбрать заново. Исходная сцена останется активной.');
  openDialog(canvas ? kText('Дублировать холст') : kText('Дублировать сцену'), [
    field(kText('Название'), title), element('p', 'settings-note', note),
  ], async () => {
    if (recorder.phase !== 'idle' || !items.includes(canvas ?? scene)) throw Error(kText('Дублирование сейчас недоступно.'));
    const value = title.value.trim();
    if (!value || exists(value)) throw Error(kText('Задайте уникальное название.'));
    if (!canvas) {
      if (project.scenes.length >= 100) throw Error(kText('Коллекция уже содержит 100 сцен.'));
      const copy = copyScene(scene, value);
      project.scenes.splice(project.scenes.indexOf(scene) + 1, 0, copy);
      save();
      refresh();
      $('scenes').children[project.scenes.indexOf(copy)]?.scrollIntoView({ block: 'nearest' });
      void restoreSources(copy.sources);
      return;
    }
    const copy = structuredClone(canvas);
    Object.assign(copy, { id: id(), name: value, kind: 'layers', enabled: false });
    if (canvas.kind === 'program') {
      const sources = scene.sources.filter(source => !audioOnly(source));
      copy.sourceIds = sources.map(source => source.id);
      saveOutputLayout(copy, { sources });
      copy.drawings = structuredClone(main ? scene.drawings ?? [] : canvas.drawings ?? []);
      if (canvas.audioMode === 'mix') {
        const sourceIds = programAudioSources(scene).filter(canCarryAudio).map(source => source.id);
        copy.audioMode = sourceIds.length ? 'tracks' : 'off';
        copy.tracks = [{ name: kText('Общий звук'), sourceIds }];
      }
    } else if (copy.fill) saveOutputLayout(copy, outputScene(canvas));
    scene.outputs.splice(scene.outputs.indexOf(canvas) + 1, 0, copy);
    save();
    activateCanvas(copy.id);
    updateRecordControls();
  }, kText('Создать копию'));
  title.select();
}

function editCanvasSource(source) {
  const canvas = activeCanvas();
  const original = canvas ? sourceScene(canvas)?.sources.find(entry => entry.id === source.id) : source;
  if (original) editSource(original);
}

async function interactWithObsSource(source) {
  if (!media.resources.has(source.id)) await reconnectSource(source);
  const resource = media.resources.get(source.id);
  if (!resource?.obsInput) return;
  openDialog(kFmt`Взаимодействие · ${source.name}`, [obsInteraction(resource)], () => {}, kText('Готово'), true);
}

function renameCanvas(scene, output) {
  if (recorder.phase !== 'idle' || !scene.outputs.includes(output) || output === mainCanvas(scene)) return;
  const title = nameInput(output.name);
  openDialog(kText('Переименовать холст'), [field(kText('Название'), title)], () => {
    output.name = name(title.value, kText('Холст'));
    save();
    refresh();
  }, kText('Применить'));
  title.select();
}

function deleteCanvas(scene, output) {
  if (recorder.phase !== 'idle' || !scene.outputs.includes(output) || output === mainCanvas(scene)) return;
  openDialog(kText('Удалить холст?'), [element('p', '', kFmt`Удалить вкладку «${output.name}»?`)], () => {
    const showing = selected() === scene && activeCanvas() === output;
    scene.outputs = scene.outputs.filter(item => item !== output);
    layerHistory.clear();
    collectLayers();
    excludeCanvas(scene, output);
    save();
    if (showing) activateCanvas(null);
    updateRecordControls();
  }, kText('Удалить'));
}

function canvasMenu(output, anchor, point) {
  const scene = selected();
  const index = scene.outputs.indexOf(output);
  if (index < 0 || drag) return;
  const stage = currentStage(scene);
  const idle = recorder.phase === 'idle';
  const main = index === 0;
  const selectedId = main ? null : output.id;
  const recording = stage.canvasIds.includes(output.id);
  delete $('popup').dataset.menu;
  openPopup([
    [kText('Открыть предпросмотр'), () => activateCanvas(selectedId), selectedId === canvasId],
    [recording ? kFmt`Исключить из записи · ${stage.name}` : kFmt`Записывать на этапе «${stage.name}»`, () => toggleCanvasRecording(output, stage), !idle, '', 'output'],
    [kText('Звук и формат файла…'), () => settings('parallel', output.id), !idle || streamer.phase !== 'idle'],
    [kText('Дублировать холст…'), () => duplicateItem(scene, output), !idle],
    null,
    [kText('Цвет подложки…'), () => canvasBackgroundMenu(output, anchor, point)],
    [output.recordDrawings ? kText('Отключить рисунки в записи') : kText('Включить рисунки в запись'), () => toggleCanvasDrawings(output)],
    ...(!main ? [
      null,
      [kText('Выбрать слои…'), () => editCanvasLayers(output), !idle || output.kind !== 'layers'],
      [kText('Переименовать холст…'), () => renameCanvas(scene, output), !idle],
      [kText('Переместить влево'), () => move(scene.outputs, output, -1), !idle || index <= 1],
      [kText('Переместить вправо'), () => move(scene.outputs, output, 1), !idle || index === scene.outputs.length - 1],
      [kText('Удалить холст…'), () => deleteCanvas(scene, output), !idle, '', 'danger'],
    ] : []),
  ], anchor, point);
}

$('canvas-options').addEventListener('click', event => {
  event.stopPropagation();
  canvasMenu(activeCanvas() ?? mainCanvas(selected()), event.currentTarget);
});
bindContextMenu($('surface'), preview, point => canvasMenu(activeCanvas() ?? mainCanvas(selected()), preview, point));

function updateBackgroundSwatch() {
  $('canvas-background').firstElementChild.style.background = canvasBackground();
}

function updateDrawingCapture() {
  const settings = activeCanvas() ?? mainCanvas(selected());
  $('canvas-record-drawings').setAttribute('aria-pressed', settings.recordDrawings);
}

function toggleCanvasDrawings(output) {
  output.recordDrawings = !output.recordDrawings;
  updateDrawingCapture();
  save();
  frame(true, false);
}

$('canvas-record-drawings').addEventListener('click', () => toggleCanvasDrawings(activeCanvas() ?? mainCanvas(selected())));

function canvasBackgroundMenu(output, anchor, point) {
  const background = output.background;
  const set = value => {
    const finish = startEdit(kText('Фон холста'), false, output === mainCanvas(selected()) ? null : output);
    output.background = value;
    finish();
    updateBackgroundSwatch();
    frame(true);
  };
  delete $('popup').dataset.menu;
  openPopup([
    ...backgroundColors.map(([title, value]) => [`${title}${background === value ? ' ✓' : ''}`, () => set(value), false, value]),
    [kText('Свой цвет…'), () => {
      const control = input('color', background);
      openDialog(kText('Цвет подложки холста'), [field(kText('Цвет'), control)], () => set(control.value), kText('Применить'));
    }],
  ], anchor, point);
}

$('canvas-background').addEventListener('click', event => {
  event.stopPropagation();
  canvasBackgroundMenu(activeCanvas() ?? mainCanvas(selected()), event.currentTarget);
});

const collapsed = new Set();
const layerSelection = () => selectedLayers(canvasScene().sources, selection);
const members = source => source.groupId ? canvasScene().sources.filter(item => item.groupId === source.groupId) : [source];

function clearSelection() { selection.clear(); sourceId = null; }
function setSelection(ids) {
  const valid = new Set(canvasScene().sources.map(s => s.id));
  selection = new Set(ids.filter(key => valid.has(key)));
  sourceId = [...selection].at(-1) ?? null;
}

function selectLayers(ids) {
  setSelection(ids);
  for (const row of $('sources').querySelectorAll('[data-reorder-id]')) {
    const active = selection.has(row.dataset.reorderId);
    row.classList.toggle('selected', active);
    row.querySelector('.item').setAttribute('aria-pressed', active);
  }
  refreshSourceTools();
  showOutline();
}

function selectAllLayers() { selectLayers(canvasScene().sources.map(s => s.id)); }

function copyLayers() {
  const layers = layerSelection();
  if (!layers.length) return;
  clipboardLayers = structuredClone(layers);
  collectLayers();
  message(kText('Скопировано слоёв · ') + layers.length);
}

function pasteLayers(duplicate = false) {
  const originals = duplicate ? layerSelection() : clipboardLayers;
  if (!originals.length || drag) return;
  if (activeCanvas()) return message(kText('Вставьте копию на основной холст, затем выберите её в слоях записи.'), true);
  const scene = selected();
  if (originals.length + scene.sources.length > 100) return message(kText('Лимит сцены — 100 источников.'), true);
  const names = new Set(scene.sources.map(source => source.name));
  const groups = new Map();
  const copies = structuredClone(originals);
  for (const source of copies) {
    const base = source.name.slice(0, 87);
    for (let n = 2; names.has(source.name); n++) source.name = base + ' ' + n;
    names.add(source.name);
    source.id = id();
    source.createdAt = Date.now();
    if (source.groupId) {
      if (originals.filter(s => s.groupId === source.groupId).length === 1) Object.assign(source, groupFields());
      else {
        if (!groups.has(source.groupId)) groups.set(source.groupId, id());
        source.groupId = groups.get(source.groupId);
      }
    }
    if (canCarryAudio(source)) source.muted = true;
    if (liveType(source) || externalVideo(source)) {
      source.autoConnect = false;
      source.captureEnabled = false;
      source.widgetAudio = false;
    }
  }
  changeLayers(duplicate ? kText('Дублирование') : kText('Вставка'), () => {
    scene.sources.unshift(...copies);
    setSelection(copies.map(s => s.id));
  });
  void restoreSources(copies.filter(s => assetType(s.type)));
  message(kText('Добавлено копий · ') + copies.length + (copies.some(s => liveType(s) || externalVideo(s)) ? kText('. Подключите их в списке источников.') : '')
    + (copies.some(canCarryAudio) ? kText(' Звук копий выключен.') : ''));
}

function selectSource(source, event = {}) {
  if (!source) return selectLayers([]);
  if (event.ctrlKey || event.shiftKey) {
    const ids = new Set(selection);
    if (!ids.delete(source.id)) ids.add(source.id);
    selectLayers([...ids]);
  } else selectLayers([source.id]);
}

function changeLayers(label, run) {
  const finish = startEdit(label);
  run();
  storeCanvasLayout();
  finish();
  refresh();
}

function groupLayers(rename) {
  const layers = layerSelection();
  if (layers.length < 2 && !rename) return;
  const items = canvasScene().sources;
  const groups = new Set(items.map(s => s.groupId).filter(Boolean));
  const title = nameInput(rename?.groupName || kText('Группа ') + (groups.size + 1));
  title.maxLength = 60;
  openDialog(rename ? kText('Переименовать группу') : kText('Сгруппировать источники'),
    [field(kText('Название группы'), title), element('p','settings-note', kText('Слоёв в группе · ') + layers.length)],
    () => changeLayers(rename ? kText('Название группы') : kText('Группировка'), () => {
      const groupId = rename?.groupId || id();
      const groupName = name(title.value, kText('Группа')).slice(0,60);
      const index = items.indexOf(layers[0]);
      const rest = items.filter(s => !layers.includes(s));
      rest.splice(index, 0, ...layers);
      items.splice(0, items.length, ...rest);
      for (const source of layers) Object.assign(source, { groupId, groupName });
    }), rename ? kText('Сохранить') : kText('Сгруппировать'));
  title.select();
}

function ungroupLayers() {
  const ids = new Set(layerSelection().map(s => s.groupId).filter(Boolean));
  if (!ids.size) return;
  changeLayers(kText('Разгруппировка'), () => {
    for (const source of canvasScene().sources) if (ids.has(source.groupId)) Object.assign(source, groupFields());
  });
}

function folderRow(entry) {
  const folder = element('div','layer-folder');
  const group = members(entry);
  const closed = collapsed.has(entry.groupId);
  const toggle = tool(closed ? '▸' : '▾', closed ? kText('Развернуть группу') : kText('Свернуть группу'), () => {
    if (closed) collapsed.delete(entry.groupId); else collapsed.add(entry.groupId);
    refresh();
  });
  toggle.setAttribute('aria-expanded', !closed);
  const pick = () => selectLayers(group.map(s => s.id));
  const label = element('button','folder-name',entry.groupName + ' · ' + group.length);
  label.title = kText('Выделить группу «') + entry.groupName + '»';
  label.onclick = pick;
  folder.oncontextmenu = event => {
    event.preventDefault();
    pick();
    delete $('popup').dataset.menu;
    openPopup([[kText('Переименовать группу…'), () => groupLayers(entry)], [kText('Разгруппировать'), ungroupLayers],
      [kText('Удалить вместе со слоями…'), deleteSource]], label, event);
  };
  const enabled = group.some(s => s.visible);
  const locked = group.every(s => s.locked);
  folder.append(toggle, label,
    tool(enabled ? 'eye' : 'hidden', enabled ? kText('Скрыть группу') : kText('Показать группу'),
      () => changeLayers(kText('Видимость группы'), () => group.forEach(s => { s.visible = !enabled; }))),
    tool(locked ? 'lock' : 'unlock', locked ? kText('Разблокировать группу') : kText('Закрепить группу'),
      () => changeLayers(kText('Блокировка группы'), () => group.forEach(s => { s.locked = !locked; }))));
  return folder;
}

function item(id, label, active, callback) {
  const row = element('div', `row${active ? ' selected' : ''}`);
  const button = element('button', 'item', label);
  button.title = label;
  row.dataset.reorderId = id;
  button.dataset.reorderHandle = '';
  button.draggable = true;
  button.setAttribute('aria-pressed', active);
  button.addEventListener('click', callback);
  row.append(button);
  return row;
}

const quickSize = $('preview-format');
quickSize.replaceChildren(...resolutions.map(size => new Option(size.replace('x',' × '),size)));
function sizeTarget() {
  const s = project.settings;
  if (activeCanvas()) return kText('Запись всех холстов');
  return s.width === s.outputWidth && s.height === s.outputHeight ? kText('Холст и запись') : kText('Основной холст');
}
function syncQuickSize() {
  const s = project.settings;
  quickSize.value = activeCanvas() ? s.outputWidth+'x'+s.outputHeight : s.width+'x'+s.height;
  quickSize.disabled = recorder.phase !== 'idle' || streamer.phase !== 'idle' || preparingOutput.size > 0;
  quickSize.title = quickSize.disabled ? kText('Доступно после завершения записи и эфира') : sizeTarget()+kText(' · изменить разрешение');
  quickSize.setAttribute('aria-label',quickSize.title);
}
quickSize.onchange = () => {
  const size=quickSize.value;
  syncQuickSize();
  if (quickSize.disabled || !resolutions.includes(size) || size===quickSize.value) return;
  if (replayBuffer.active || outputs.camera || drag) return message(kText('Завершите перемещение, буфер повтора или вывод виртуальной камеры перед сменой разрешения.'),true);
  const s=project.settings, target=sizeTarget();
  const [width,height]=size.split('x').map(Number);
  if (activeCanvas() || (s.width===s.outputWidth && s.height===s.outputHeight)) {
    s.outputWidth=width; s.outputHeight=height;
  }
  if (!activeCanvas()) Object.assign(s,{width,height});
  configureCanvas();
  save();
  refresh();
  message(target+' · '+size.replace('x',' × '));
};
$('mini-scenes').onchange = e => selectScene(project.scenes.find(s=>s.id===e.target.value));
$('mini-sources').onchange = e => selectSource(canvasScene().sources.find(s=>s.id===e.target.value));

function refresh() {
  invalidatePreview();
  commandPanels.refresh();
  const scene = selected();
  updateCanvasComposition();
  const editing = canvasScene();
  $('mini-scenes').replaceChildren(...project.scenes.map(s=>new Option(s.name,s.id,false,s===scene)));
  $('mini-sources').replaceChildren(new Option(editing.sources.length?kText('Выбрать источник'):kText('Нет источников'),''),
    ...editing.sources.map(s=>new Option(s.name,s.id)));
  $('mini-sources').disabled=!editing.sources.length;
  const output = activeCanvas();
  const studioPreview = studio && !output;
  refreshStages();
  refreshCanvasTabs();
  updateBackgroundSwatch();
  updateDrawingCapture();
  drawing.refresh();
  const focusedScene = $('scenes').contains(document.activeElement)
    ? document.activeElement.closest('[data-reorder-id]')?.dataset.reorderId : undefined;
  $('scenes').replaceChildren(...project.scenes.map((entry, index) => {
    const row = item(entry.id, entry.name, entry === scene, () => selectScene(entry));
    row.dataset.number = String(index + 1).padStart(2, '0');
    if (studio && entry.id === programId) {
      const marker = element('span', 'program-marker');
      marker.title = kText('В программе');
      marker.setAttribute('aria-label', marker.title);
      marker.append(symbol('broadcast'));
      row.append(marker);
    }
    row.addEventListener('dblclick', () => renameScene(entry));
    const button = row.firstElementChild;
    bindContextMenu(row, button, point => sceneMenu(entry, button, point));
    return row;
  }));
  if (focusedScene) {
    const rows = [...$('scenes').children];
    (rows.find(row => row.dataset.reorderId === focusedScene) ?? rows.find(row => row.dataset.reorderId === scene.id))
      ?.firstElementChild.focus({ preventScroll: true });
  }
  setSelection([...selection]);
  const folders = new Set();
  $('sources').replaceChildren(...editing.sources.flatMap(entry => {
    const connected = !(liveType(entry) || assetType(entry.type) || externalVideo(entry)) || media.resources.has(entry.id);
    const row = item(entry.id, entry.name, selection.has(entry.id), event => selectSource(entry, event));
    row.querySelector('.item').title += kText(' · Ctrl или Shift для выбора нескольких слоёв');
    const glyph = element('span', 'source-kind');
    glyph.append(symbol(entry.type === 'system' ? 'speaker' : entry.type));
    glyph.title = types[entry.type];
    glyph.setAttribute('aria-hidden', 'true');
    row.classList.add('source-row');
    row.firstElementChild.replaceChildren(glyph, element('span', 'source-name', entry.name));
    row.append(
      tool(entry.visible ? 'eye' : 'hidden', entry.visible ? kText('Скрыть источник') : kText('Показать источник'), () => {
        changeLayers(kText('Видимость слоя'), () => { entry.visible = !entry.visible; });
      }, !entry.visible),
      tool(entry.locked ? 'lock' : 'unlock', entry.locked ? kText('Разблокировать источник') : kText('Заблокировать источник'), () => {
        changeLayers(kText('Блокировка слоя'), () => { entry.locked = !entry.locked; });
      }, entry.locked),
    );
    row.addEventListener('dblclick', () => editCanvasSource(entry));
    row.addEventListener('contextmenu', event => {
      event.preventDefault();
      if (!selection.has(entry.id)) selectSource(entry);
      sourceMenu(row.querySelector('.item'), event);
    });
    if (!connected) {
      const source = output ? sourceScene(output)?.sources.find(source => source.id === entry.id) : entry;
      if (source) {
        const pending = pendingConnections.has(source);
        const label = pending ? kText('Подключение…') : source.type === 'game' ? kText('Выбрать окно игры') : displayType(source) ? kText('Выбрать экран или окно')
          : externalVideo(source) ? kText('Подключить видеоисточник') : assetType(source.type) ? kText('Открыть файл') : source.type === 'camera' ? kText('Подключить камеру') : kText('Подключить звук');
        const reconnect = element('button', 'source-reconnect', label);
        reconnect.type = 'button';
        reconnect.title = source.captureLabel ? kFmt`Прошлый выбор: ${source.captureLabel}` : label;
        reconnect.setAttribute('aria-label', `${label} · ${source.name}`);
        reconnect.disabled = pending;
        reconnect.onclick = () => reconnectSource(source).catch(error => message(error.message, true));
        row.append(reconnect);
      }
    }
    if (!entry.groupId) return row;
    row.classList.add('group-member');
    row.hidden = collapsed.has(entry.groupId);
    if (folders.has(entry.groupId)) return row;
    folders.add(entry.groupId);
    return [folderRow(entry), row];
  }));
  if (!editing.sources.length) {
    const empty = element('div', 'empty empty-sources');
    empty.append(symbol('layers'), element('strong', '', output?.kind === 'program' ? kText('Текущая программа') : kText('Нет источников')));
    if (output?.kind !== 'program') {
      const add = element('button', '', output ? kText('Выбрать слои') : kText('Добавить источник'));
      add.onclick = () => $('source-tools').firstElementChild?.click();
      empty.append(add);
    }
    $('sources').append(empty);
  }
  refreshSourceTools();
  $('scene-tools').replaceChildren(
    tool('plus', kText('Добавить сцену'), addScene),
    tool('bin', kText('Удалить сцену'), () => deleteScene(scene)),
    tool('edit', kText('Переименовать сцену'), () => renameScene(selected())),
    tool('↑', kText('Переместить сцену вверх'), () => move(project.scenes, scene, -1)),
    tool('↓', kText('Переместить сцену вниз'), () => move(project.scenes, scene, 1)),
  );
  $('scene-tools').children[1].disabled = project.scenes.length === 1 || recorder.phase !== 'idle';
  $('scene-tools').children[0].disabled = $('scene-tools').children[2].disabled = recorder.phase !== 'idle';
  $('scene-tools').children[3].disabled = project.scenes[0] === scene;
  $('scene-tools').children[4].disabled = project.scenes.at(-1) === scene;
  $('transition').value = project.settings.transition;
  $('duration').value = transitionOptions().duration;
  $('duration').disabled = project.settings.transition === 'cut';
  $('preview-label').hidden = !studioPreview;
  $('program-view').hidden = !studioPreview;
  $('transition-now').hidden = !studioPreview;
  updateStudio();
  $('studio').setAttribute('aria-pressed', studio);
  syncQuickSize();
  $('snap-toggle').setAttribute('aria-pressed', project.settings.snapEnabled);
  $('outline-toggle').setAttribute('aria-pressed', project.settings.showOutline !== false);
  $('fps').textContent = `${project.settings.fps} FPS`;
  $('twitch-info').hidden = project.streaming.provider !== 'twitch';
  syncDevices();
  updateProgramAudio();
  refreshMixer();
  fitSurfaces();
}

function refreshSourceTools() {
  $('mini-sources').value = sourceId ?? '';
  const scene = canvasScene();
  const source = currentSource();
  const multi = selection.size > 1;
  $('source-actions').hidden = !source || multi;
  $('selection-actions').hidden = !multi;
  $('selection-count').textContent = kText('Слоёв · ') + selection.size;
  $('selection-actions').querySelector('[data-action=layer-ungroup]').hidden = !layerSelection().some(s => s.groupId);
  $('quick-add').hidden = Boolean(source) || activeCanvas()?.kind === 'program';
  $('quick-add').replaceChildren(symbol('plus'), activeCanvas() ? kText('Выбрать слои') : kText('Добавить источник'));
  for (const button of $('source-actions').querySelectorAll('button')) {
    const movesSource = button.id === 'align-source' || ['fit', 'transform'].includes(button.dataset.action);
    button.disabled = !source || (movesSource && (source.locked || audioOnly(source)));
  }
  $('resize-mode').value = source?.stretch ? 'stretch' : 'fit';
  $('resize-mode').disabled = !source || source.locked || audioOnly(source);
  const sourceButtons = [
    tool('plus', activeCanvas() ? kText('Выбрать слои') : kText('Добавить источник'), () => activeCanvas() ? editCanvasLayers() : editSource()),
    tool('bin', kText('Удалить источник (Delete)'), deleteSource),
    tool('gear', kText('Свойства источника'), () => source && editCanvasSource(source)),
    tool('↑', kText('Поднять источник'), () => move(scene.sources, source, -1)),
    tool('↓', kText('Опустить источник'), () => move(scene.sources, source, 1)),
  ];
  for (const button of sourceButtons.slice(1)) button.disabled = !source;
  sourceButtons[2].disabled ||= multi;
  sourceButtons[0].disabled = activeCanvas()?.kind === 'program' || (Boolean(activeCanvas()) && recorder.phase !== 'idle');
  sourceButtons[1].disabled ||= Boolean(activeCanvas()) && recorder.phase !== 'idle';
  sourceButtons[3].disabled ||= selection.has(scene.sources[0]?.id);
  sourceButtons[4].disabled ||= selection.has(scene.sources.at(-1)?.id);
  $('quick-add').disabled = sourceButtons[0].disabled;
  const emptyButton = $('sources').querySelector('.empty-sources button');
  if (emptyButton) emptyButton.disabled = sourceButtons[0].disabled;
  $('source-tools').replaceChildren(...sourceButtons);
}

function programAudioSources(scene = program()) {
  return [...project.recording.defaultAudio.filter(source => source.visible), ...scene.sources];
}

function liveInputs() {
  return streamInputs(programAudioSources(), project.streaming.provider === 'twitch' && project.twitchVod);
}

function updateProgramAudio() {
  // Keep the visual snapshot, but let mute, fader and filter changes reach
  // running outputs and their input checks immediately.
  if (onAir) committed.refs.forEach((ref, i) => Object.assign(onAir.sources[i], audioProperties(ref)));
  media.updateAudio([...project.recording.defaultAudio, ...allSources(), ...(onAir?.sources ?? [])]);
  headphones.update();
}

function stageInputs(scene, stage) {
  return stageCanvases(scene, stage).flatMap(item => [
    ...(item.kind === 'program' ? recordedScene(scene, item) : outputScene(item)).sources.filter(source => source.type === 'camera'),
    ...audioRoutes(scene, item).flatMap(track => track.resolveSources()),
  ]);
}

// Keep the Windows endpoints closed until a mixer check or an output needs them.
// Each output owns its request so cancelling one never interrupts another.
function syncDevices() {
  if (onAir) committed.refs.forEach((ref, i) => Object.assign(onAir.sources[i], audioProperties(ref)));
  document.querySelector('.mixer-tools [data-action="audio-routing"]').setAttribute('aria-pressed', headphones.active);
  const wanted = new Set(monitoring);
  for (const [kind, sources] of deviceRequests) {
    const inputs = kind === 'live' ? liveInputs() : kind === 'replay' ? programAudioSources()
      : kind === 'record' && studio ? stageInputs(selected(), currentStage(selected())) : sources;
    for (const source of inputs) if (source.visible) wanted.add(source.id);
  }
  const defaults = project.recording.defaultAudio;
  const apps = new Map([...allSources(), ...program().sources].filter(s => s.type === 'application').map(s => [s.id, s]));
  for (const source of programAudioSources()) {
    if (startupDevices && (source.global || source.type === 'application') ||
        headphones.active && canListen(source) && source.listen) wanted.add(source.id);
  }
  defaultAudio.sync([...defaults, ...apps.values()], audioDevices ? wanted : new Set(), audioDevices ?? {});
  for (const [key, task] of temporaryDevices) {
    if (wanted.has(key) && (task.source.type !== 'microphone' || !task.source.muted)) continue;
    temporaryDevices.delete(key);
    if (media.resources.get(key) === task.resource) media.disconnect(key);
  }
  if ((!deviceRequests.size && !headphones.active) || !audioDevices) return;
  const connectedSources = new Set([...allSources(), ...(committed?.refs ?? [])]);
  for (const source of connectedSources) {
    if (!wanted.has(source.id) || !localDevice(source) || source.autoConnect === false ||
        source.captureEnabled === false || (source.type === 'microphone' && source.muted) ||
        media.resources.has(source.id) || temporaryDevices.has(source.id) || pendingConnections.has(source)) continue;
    const task = { source };
    temporaryDevices.set(source.id, task);
    pendingConnections.add(source);
    task.ready = media.connect(source).then(resource => {
      task.resource = resource;
      if (temporaryDevices.get(source.id) === task) rememberCapture(source, resource);
    }).catch(error => {
      if (error.name !== 'AbortError') message(source.name + ' · ' + error.message, true);
    }).finally(() => {
      pendingConnections.delete(source);
      if (temporaryDevices.get(source.id) === task || deviceRequests.size) refresh();
    });
  }
}

function requestDevices(kind, sources) {
  deviceRequests.set(kind, sources);
  syncDevices();
  refreshMixer();
  return waitForInputs(sources);
}

function connectingSource(source) {
  if (pendingConnections.has(source)) return true;
  const original = committed?.refs.find(item => item.id === source.id);
  return Boolean(original && pendingConnections.has(original));
}

async function waitForInputs(sources) {
  const limit = performance.now() + 6000;
  while (performance.now() < limit && sources.some(source => connectingSource(source) ||
      defaultAudio.status(source.id)?.phase === 'connecting')) {
    await new Promise(resolve => setTimeout(resolve, 60));
  }
}

function releaseDevices(kind) {
  if (deviceRequests.delete(kind)) refresh();
}

function mixerSources() {
  const indices = new Map(project.mixerOrder.map((id, index) => [id, index]));
  const rank = source => indices.get(source.id) ?? indices.size;
  return programAudioSources().map(source => committed?.refs.find(s => s.id === source.id) ?? source)
    .filter(source => canCarryAudio(source) || media.resources.get(source.id)?.gain)
    .sort((left, right) => rank(left) - rank(right));
}

function refreshMixer() {
  const previousMeters = new Map(meterElements);
  meterElements.clear();
  const inputs = mixerSources();
  $('mixer').replaceChildren(...inputs.map(source => {
    const channel = element('div', `channel${source.muted ? ' muted' : ''}`);
    channel.dataset.reorderId = source.id;
    const top = element('div', 'channel-top');
    const db = element('output', 'channel-db');
    const slider = document.createElement('input');
    slider.type = 'range';
    slider.min = -60;
    slider.max = 20;
    slider.step = 0.5;
    slider.value = toDecibels(source.volume);
    slider.setAttribute('aria-label', kFmt`Громкость: ${source.name}`);
    const updateDb = () => {
      db.textContent = source.volume ? kFmt`${toDecibels(source.volume).toFixed(1)} дБ` : kText('−∞ дБ');
      slider.setAttribute('aria-valuetext', db.textContent);
      slider.style.setProperty('--fader', `${(Number(slider.value) + 60) / 80 * 100}%`);
    };
    slider.addEventListener('input', () => {
      source.volume = fromDecibels(Number(slider.value));
      updateDb();
      updateProgramAudio();
      save();
    });
    const mute = tool(source.muted ? 'mute' : 'speaker', kFmt`${source.muted ? kText('Включить') : kText('Отключить')} звук: ${source.name}`, () => toggleMute(source), source.muted);
    mute.classList.add('channel-mute');
    const gear = tool('gear', kFmt`Настройки звука: ${source.name}`, event => {
      event.stopPropagation();
      audioMenu(source, gear);
    });
    gear.classList.add('channel-gear');
    const title = element('strong', '', source.name);
    title.title = source.name;
    const grip = tool('grip', kFmt`Перетащить канал «${source.name}» (Alt+↑/↓)`, () => {});
    grip.dataset.reorderHandle = '';
    grip.draggable = true;
    grip.classList.add('channel-grip');
    const meter = element('div', 'stereo-meter');
    const ruler = element('div', 'meter-ruler');
    ruler.setAttribute('aria-hidden', 'true');
    for (const tick of [-60, -20, -9, 0]) {
      const mark = element('span', '', String(tick).replace('-', '−'));
      mark.style.left = `${(tick + 60) / 60 * 100}%`;
      ruler.append(mark);
    }
    const meters = ['L', 'R'].map((side, index) => {
      const line = element('div', 'meter-line');
      const bar = element('div', 'meter');
      bar.title = kFmt`${side} · шкала dBFS. Жёлтая зона от −20, красная от −9, отметка перегруза на 0.`;
      const scale = element('div', 'scale');
      const peak = element('div', 'peak');
      peak.hidden = true;
      bar.append(scale, peak);
      line.append(element('span', 'meter-side', side), bar);
      meter.append(line);
      return createMeter(scale, peak, previousMeters.get(source.id)?.[index]);
    });
    meter.append(ruler);
    const controls = element('div', 'channel-bottom');
    updateDb();
    top.append(grip, mute, title);
    if (source.global || source.type === 'application') {
      const status = defaultAudio.status(source.id);
      if (status?.phase === 'ready') title.title = [source.name, status.name].filter(Boolean).join(' · ');
      else if (status && !status.exhausted) {
        const text = status?.phase === 'offline' ? kText('Недоступно') : kText('Подключение…');
        const deviceName = audioDevices?.[source.kind]?.name;
        if (deviceName) title.title = deviceName + ' · ' + text;
        const indicator = element('span', 'device-status');
        indicator.setAttribute('aria-label', text);
        indicator.setAttribute('role', 'img');
        indicator.title = deviceName ? title.title : status?.error || text;
        top.append(indicator);
      }
    }
    const indicators = [headphones.active && source.listen && canListen(source) && kText('Слушаю'),
      source.sendLive === false && kText('Без эфира'),
      project.streaming.provider === 'twitch' && project.twitchVod && source.sendVod === false && kText('Без VOD')].filter(Boolean);
    if (indicators.length) {
      const badge = element('span', 'route-indicator', indicators[0]);
      badge.title = indicators.join(' · ');
      top.append(badge);
    }
    top.append(db, gear);
    controls.append(meter, slider);
    meterElements.set(source.id, meters);
    channel.addEventListener('contextmenu', event => {
      event.preventDefault();
      audioMenu(source, gear, event);
    });
    channel.append(top, controls);
    if ((source.global || source.type === 'application') && !source.muted) {
      const state = defaultAudio.status(source.id);
      if (state?.exhausted || source.type === 'application' && state?.phase === 'offline') {
        const connect = element('button', 'channel-connect', kText('Повторить подключение'));
        connect.title = state.error;
        connect.setAttribute('aria-label', connect.textContent + ' · ' + source.name);
        connect.onclick = () => {
          defaultAudio.disconnect(source.id);
          syncDevices();
          refreshMixer();
        };
        channel.append(connect);
      }
    }
    return channel;
  }));
  if (!inputs.length) $('mixer').append(element('div', 'empty', kText('Аудиоисточники этой сцены появятся здесь.')));
}

function fitSurfaces() {
  for (const view of document.querySelectorAll('.stage .view:not([hidden])')) {
    const surface = view.querySelector('.surface');
    const canvas = surface.querySelector('canvas');
    const ratio = canvas.width / canvas.height;
    const heading = view.querySelector('h2');
    const height = Math.max(0, view.clientHeight - (heading.hidden ? 0 : heading.offsetHeight + 6));
    const width = Math.floor(Math.min(view.clientWidth, height * ratio));
    surface.style.width = `${width}px`;
    surface.style.height = `${Math.floor(width / ratio)}px`;
  }
  showOutline();
}

const stageSize = new ResizeObserver(fitSurfaces);
stageSize.observe($('stage'));
stageSize.observe($('stage').querySelector('.stage-views'));

const streamChat = setupStreamChat($('twitch-chat-panel'), {
  profile: () => { const { provider, profiles } = project.streaming; return { provider, settings: profiles[provider] }; },
  reveal: focus => dockLayout.showChat(focus), editConnection: editChatConnection, editStyle: editChatAppearance,
});
const chatOverlay = streamChat.overlay;
const draw = (context, scene, background) => {
  scenePasses++;
  renderScene(context, scene, media.resources, background, chatOverlay);
};
const replayBuffer = new ReplayBuffer();
let replayGlobalKey = false;
let producerTimer;
let producerBusy = false;
let outputs = {};
let outputRevision = 0;
async function checkOutputs() {
  const revision = ++outputRevision;
  const info = await window.kadrDesktop.outputsInfo();
  if (revision === outputRevision) {
    outputs = info ?? {};
    updateViewMenu();
  }
  return info;
}
const producer = Object.assign(document.createElement('canvas'), { width: 1280, height: 720 });

function renderProgramOutput(context) {
  const transitioning = drawProgram();
  const { width, height } = context.canvas;
  context.fillStyle = mainCanvas(program()).background;
  context.fillRect(0, 0, width, height);
  const ratio = Math.min(width / programContent.width, height / programContent.height);
  const w = programContent.width * ratio;
  const h = programContent.height * ratio;
  context.drawImage(programContent, (width - w) / 2, (height - h) / 2, w, h);
  if (!transitioning && mainCanvas(program()).recordDrawings) paintCanvasDrawings(context, [program()], true);
}

async function syncProgramOutputs() {
  clearInterval(producerTimer);
  producerTimer = undefined;
  if (!window.kadrDesktop) return;
  const info = await checkOutputs();
  if (!info?.projector && !info?.camera) return;
  const context = producer.getContext('2d', { alpha: false });
  producerTimer = setInterval(() => {
    if (producerBusy) return;
    producerBusy = true;
    renderProgramOutput(context);
    producer.toBlob(async image => {
      try {
        if (image) window.kadrDesktop.programFrame(new Uint8Array(await image.arrayBuffer()));
      } finally { producerBusy = false; }
    }, 'image/jpeg', .76);
  }, 1000 / 30);
}

async function showProjector() {
  if (!window.kadrDesktop) throw Error(kText('Проектор доступен в приложении Windows.'));
  const { displays, projector } = await window.kadrDesktop.outputsInfo();
  if (projector) { await window.kadrDesktop.projector(); await syncProgramOutputs(); announceView('projector'); return; }
  const output = options(Object.fromEntries(displays.map((display, index) =>
    [display.id, `${display.label || kFmt`Монитор ${index + 1}`} · ${display.width} × ${display.height}`])), displays.at(-1)?.id);
  openDialog(kText('Проектор программы'), [field(kText('Монитор'), output), element('p', 'settings-note', kText('Нажмите Esc в окне проектора, чтобы его закрыть.'))], async () => {
    await window.kadrDesktop.projector(Number(output.value));
    await syncProgramOutputs();
    announceView('projector');
  }, kText('Открыть проектор'));
}

async function toggleCamera() {
  if (!window.kadrDesktop) throw Error(kText('Виртуальная камера доступна в приложении Windows.'));
  const { camera } = await window.kadrDesktop.outputsInfo();
  await window.kadrDesktop.camera();
  await syncProgramOutputs();
  announceView('virtual-camera');
  message(camera ? kText('Виртуальная камера остановлена.') : kText('Камера включена. В другой программе выберите OBS Virtual Camera.'));
}

let savingReplays = 0;
async function saveReplay() {
  if (!replayBuffer.active) throw Error(kText('Сначала включите буфер повтора в меню «Проект».'));
  message(kText('Сохраняю повтор…'));
  savingReplays++;
  try {
    const { path } = await replayBuffer.active.save(project.recording.directory);
    message(kFmt`Повтор сохранён в ${path}`);
    return path;
  } finally { savingReplays--; }
}

async function toggleReplay() {
  if (!audioDevices) return setupAudio();
  if (replayBuffer.active) {
    replayBuffer.stop();
    releaseDevices('replay');
    await window.kadrDesktop?.replayKey(false);
    replayGlobalKey = false;
    message(kText('Буфер повтора выключен.'));
    return;
  }
  const seconds = options(Object.fromEntries(replayDurations.map(value => [value, kFmt`${value} с`])), project.recording.replaySeconds);
  openDialog(kText('Буфер повтора'), [field(kText('Сколько секунд хранить'), seconds),
    element('p', 'settings-note', kText('Ctrl+Shift+F10 сохраняет последние секунды программы и общий звук в подпапку «Повторы».'))], async () => {
    await requestDevices('replay', programAudioSources());
    try { await replayBuffer.start(Number(seconds.value), media, programAudioSources, renderProgramOutput, message); }
    catch (error) { releaseDevices('replay'); throw error; }
    project.recording.replaySeconds = Number(seconds.value);
    replayGlobalKey = await window.kadrDesktop?.replayKey(true) === true;
    save();
    message(replayGlobalKey ? kText('Буфер включён · Ctrl+Shift+F10 сохраняет повтор.') : kText('Буфер включён · Ctrl+Shift+F10 работает в окне «Кадра».'));
  }, kText('Включить'));
}

async function remoteControlDialog() {
  if (!window.kadrDesktop) throw Error(kText('Внешнее управление доступно в приложении Windows.'));
  let state = await window.kadrDesktop.remote(false);
  const details = element('div', 'field');
  const address = input('text', '');
  address.readOnly = true;
  const token = input('text', '');
  token.readOnly = true;
  const toggle = element('button');
  toggle.type = 'button';
  function update() {
    toggle.textContent = state ? kText('Отключить управление') : kText('Включить управление');
    address.value = state?.url ?? '';
    token.value = state?.token ?? '';
    details.hidden = !state;
  }
  toggle.onclick = async () => {
    toggle.disabled = true;
    try { state = await window.kadrDesktop.remote(true); update(); }
    catch (error) { message(error.message, true); }
    finally { toggle.disabled = false; }
  };
  details.append(field(kText('Локальный адрес'), address), field(kText('Токен Bearer'), token),
    element('p', 'settings-note', kText('GET /status возвращает сцены и состояния. POST /command принимает команду JSON. Токен меняется при каждом включении.')));
  update();
  openDialog(kText('Внешнее управление'), [toggle, details], () => {}, kText('Закрыть'));
}

async function control({ command, value }) {
  if (command === 'status') return { ok: true, recording: recorder.phase, stream: streamer.phase, replay: Boolean(replayBuffer.active),
    scene: selected().id, program: program().id, scenes: project.scenes.map(({ id, name }) => ({ id, name })) };
  if ($('dialog').open || $('settings-dialog').open) throw Error(kText('Закройте открытое окно параметров.'));
  if (command === 'scene') {
    const scene = project.scenes.find(item => item.id === value || item.name === value);
    if (!scene) throw Error(kText('Сцена не найдена.'));
    if (drag || recorder.switching || ['starting', 'saving'].includes(recorder.phase)) throw Error(kText('Смена сцены пока недоступна.'));
    if (scene !== selected() || activeCanvas()) await switchWorkspace(scene, currentStage(scene), null);
    if (scene !== selected() && !$('dialog').open) throw Error(kText('Смена сцены была отменена.'));
  } else if (command === 'transition') { change(project.selectedId); refresh(); }
  else if (command === 'record-start' && recorder.phase === 'idle') await record();
  else if (command === 'record-stop') { void recorder.stop(); }
  else if (command === 'record-pause') await recorder.togglePause();
  else if (command === 'stream-start' && streamer.phase === 'idle') await stream();
  else if (command === 'stream-stop') { void streamer.stop(); }
  else if (command === 'replay-save') return { ok: true, path: await saveReplay() };
  else throw Error(kText('Команда недоступна в текущем состоянии.'));
  return { ok: true, confirmation: $('dialog').open };
}

function copyProgram(context, background) {
  const { width, height } = context.canvas;
  context.fillStyle = background;
  context.fillRect(0, 0, width, height);
  context.drawImage(programContent, 0, 0, width, height);
}

function drawCanvasVideo(context, item, composition) {
  if (item.kind === 'program') draw(context, sourceScene(item), item.background);
  else draw(context, composition ?? outputScene(item), item.background);
}

function outputDrawingOwners(item) {
  return item.kind === 'program' ? (item === mainCanvas(sourceScene(item)) ? [sourceScene(item)] : [sourceScene(item), item]) : [item];
}

function paintCanvasDrawings(context, owners, share) {
  if (owners[0] === onAir && committed) owners[0] = committed.scene;
  const sceneId = owners[0]?.sceneId ?? owners[0]?.id;
  if (share) for (const source of drawingOrigins) {
    if ((source.sceneId ?? source.id) === sceneId && !owners.includes(source)) owners.push(source);
  }
  drawing.paintOwners(context, owners);
}

function renderSceneTransition(context, scene, background, transition) {
  const progress = transition?.to === scene ? (performance.now() - transition.start) / transition.options.duration : 1;
  if (progress >= 1) {
    draw(context, scene, background);
    return;
  }
  const { width, height } = context.canvas;
  if (!transitionBuffers.has(context)) transitionBuffers.set(context, [0, 1].map(() => document.createElement('canvas').getContext('2d', { alpha: false })));
  const [before, after] = transitionBuffers.get(context);
  for (const buffer of [before, after]) {
    if (buffer.canvas.width !== width) buffer.canvas.width = width;
    if (buffer.canvas.height !== height) buffer.canvas.height = height;
  }
  if (!transition.snapshot) {
    draw(before, transition.from, mainCanvas(transition.from).background);
    paintCanvasDrawings(before, [transition.from], mainCanvas(transition.from).recordDrawings);
  }
  draw(after, scene, background);
  paintCanvasDrawings(after, [scene], mainCanvas(scene).recordDrawings);
  paintTransition(context, transition.snapshot ?? before.canvas, after.canvas, transition.id, transition.options, progress);
  return true;
}

function drawProgram() {
  const scene = program();
  const animating = renderSceneTransition(programContext, scene, mainCanvas(scene).background, programTransition);
  if (!animating && programTransition) {
    programTransition = undefined;
    collectLayers();
    // The last frame can also be rendered by the replay buffer or projector.
    // Give the editor its final still and re-evaluate the preview clock.
    invalidatePreview();
  }
  return animating;
}

function frame(forcePreview = false, capture = true) {
  return renderBatch(() => renderFrame(forcePreview,capture));
}

// Coalesce a burst of edits into one preview. Never submit an extra frame
// to an encoder just because the user dragged a layer or changed a setting.
function invalidatePreview() {
  editRevision++;
  if (!editorVisible || pendingPreview != null) return;
  pendingPreview = requestAnimationFrame(() => {
    pendingPreview = undefined;
    if (!editorVisible) return;
    scheduleFrames();
    frame(true, false);
  });
}

let previewLimit=60;
function previewRate(now) {
  const active=recorder.phase==='recording';
  if ((active || streamer.fps) && project.recording.priority==='game') return 15;
  return Math.min(active && renderRate>=120 ? 30 : 60,
    (active || streamer.fps) && now<reducedPreviewUntil ? previewLimit : 60);
}
function renderFrame(forcePreview, capture) {
  const before = scenePasses;
  const canvas = activeCanvas();
  const now = performance.now();
  const previewInterval = 1000 / previewRate(now);
  const previewDue = editorVisible && (forcePreview || (movingPreview && now >= lastPreviewFrame + previewInterval - 1));
  const streamDue = capture && streamer.due(now);
  if (capture) recorder.sampleInputs(now);
  const liveFrame=streamDue ? streamer.job?.plan?.inputFrame?.() : null;
  const needsProgram = (previewDue && !canvas) || (streamDue && !liveFrame) || (studio && recorder.phase === 'recording');
  if (!needsProgram && programTransition && (!editorVisible || canvas) &&
      now >= programTransition.start + programTransition.options.duration) {
    programTransition = undefined;
    collectLayers();
  }
  const transitioning = needsProgram && drawProgram();
  // Give the selected output the first submission slot. Both outputs use
  // the same clean composition and precede the editor-only drawing pass.
  const filesFirst=project.recording.priority==='record';
  if (streamDue && !filesFirst) streamer.frame(now,liveFrame);
  if (capture) {
    renderedProgram = needsProgram && !transitioning ? program() : null;
    try { recorder.frame(); } finally { renderedProgram = null; }
  }
  if (streamDue && filesFirst) streamer.frame(now,liveFrame);
  if (previewDue) {
    // Keep the cadence across timer jitter without accumulating overdue frames.
    lastPreviewFrame = forcePreview || now-lastPreviewFrame>2*previewInterval
      ? now : lastPreviewFrame + previewInterval;
    if (canvas) {
      drawCanvasVideo(previewContext, canvas, canvasComposition);
      paintCanvasDrawings(previewContext, outputDrawingOwners(canvas), canvas.recordDrawings);
    } else {
      const shown = program();
      const target = studio ? outputContext : previewContext;
      copyProgram(target, mainCanvas(shown).background);
      if (!transitioning) paintCanvasDrawings(target, [shown], mainCanvas(shown).recordDrawings);
      if (studio) {
        const draft = selected();
        draw(previewContext, draft, mainCanvas(draft).background);
        paintCanvasDrawings(previewContext, [draft], mainCanvas(draft).recordDrawings);
      }
    }
  }
  counters.tick(now,previewDue,scenePasses !== before);
}

function sizePreview() {
  const settings = project.settings;
  const secondary = activeCanvas();
  const width = secondary ? settings.outputWidth : settings.width;
  const height = secondary ? settings.outputHeight : settings.height;
  if (preview.width !== width) preview.width = width;
  if (preview.height !== height) preview.height = height;
}

function configureCanvas() {
  output.width = programContent.width = project.settings.width;
  output.height = programContent.height = project.settings.height;
  sizePreview();
  programTransition = recordingTransition = undefined;
  frame(true);
  scheduleFrames();
}

function scheduleFrames() {
  const canvases = stageCanvases(selected());
  const captureRate = captureFps(project.settings, canvases.length,canvases,project.recording);
  const fps = Math.max(captureRate, streamer.fps);
  fpsHint = project.recording.priority==='game' ? kText('Игра · запись до 30 FPS') : captureRate < project.settings.fps
    ? kFmt`Цель ${project.settings.fps} FPS. Лимит захвата для этого разрешения и числа файлов — ${captureRate} FPS.`
    : kText('Во время записи: частота отрисовки холста и целевая частота.');
  renderRate = fps;
  const canvas = activeCanvas();
  movingPreview = canvas
    ? liveScene(canvas.kind==='program' ? sourceScene(canvas) : canvasComposition)
    : Boolean(programTransition || liveScene(program()) || (studio && liveScene(selected())));
  const nextRate = loopFrequency({visible:editorVisible, moving:movingPreview, captureRate,
    recording:recorder.phase==='recording', streamRate:streamer.fps});
  const epoch = streamer.fps ? null : recorder.gpuEpoch;
  if (loopRate === nextRate && loopEpoch === epoch) return;
  stopRenderTimer?.();
  stopRenderTimer = undefined;
  loopRate = nextRate;
  loopEpoch = epoch;
  if (!loopRate) return;
  const interval = 1000 / loopRate;
  // A message resets timer nesting for intervals below Chromium's 4 ms timer minimum.
  const channel = interval < 10 ? new MessageChannel() : null;
  let timer;
  let stopped = false;
  let next = firstDeadline(performance.now(), interval, epoch);
  function tick() {
    if (stopped) return;
    frame();
    if (stopped) return;
    const now = performance.now();
    next += interval;
    if (epoch == null) next = Math.max(next,now + 0.5);
    else if (next < now - interval * .5) next = firstDeadline(now + interval,interval,epoch);
    timer = setTimeout(dispatch, Math.ceil(Math.max(0, next - now)));
  }
  const dispatch = channel ? () => channel.port2.postMessage(null) : tick;
  if (channel) channel.port1.onmessage = tick;
  timer = setTimeout(dispatch, Math.max(0, Math.ceil(next - performance.now())));
  stopRenderTimer = () => {
    stopped = true;
    clearTimeout(timer);
    channel?.port1.close();
    channel?.port2.close();
  };
}

function showOutline() {
  const layers = layerSelection().filter(s => s.visible && !s.locked && !audioOnly(s));
  const item = layers.length > 1 ? { ...boundsOf(layers), visible: true } : layers[0];
  const outline = $('outline');
  for (const box of outline.parentNode.querySelectorAll('.selection-box')) box.remove();
  outline.hidden = drawing.enabled || project.settings.showOutline === false || !item?.visible || item.locked || audioOnly(item);
  if (outline.hidden) return;
  if (layers.length > 1) for (const layer of layers) {
    const box = element('div', 'selection-box');
    Object.assign(box.style, { left: layer.x * 100 + '%', top: layer.y * 100 + '%',
      width: layer.w * 100 + '%', height: layer.h * 100 + '%', transform: 'rotate(' + (layer.rotation ?? 0) + 'deg)' });
    outline.before(box);
  }
  outline.style.left = `${item.x * 100}%`;
  outline.style.top = `${item.y * 100}%`;
  outline.style.width = `${item.w * 100}%`;
  outline.style.height = `${item.h * 100}%`;
  outline.style.transform = `rotate(${item.rotation ?? 0}deg)`;
}

function startDrag(event, resize) {
  if (event.button !== 0 || drag || drawing.enabled) return;
  const rect = preview.getBoundingClientRect();
  if (!rect.width || !rect.height) return;
  const x = (event.clientX - rect.left) / rect.width;
  const y = (event.clientY - rect.top) / rect.height;
  const hit = resize ? currentSource() : canvasScene().sources.find(entry => (
    entry.visible && !audioOnly(entry) && sourceContains(entry, x, y, rect.width, rect.height)
  ));
  if (!resize) {
    if (!hit) return selectSource(null);
    if (event.shiftKey || event.ctrlKey) return selectSource(hit, event);
    if (event.altKey) selectSource(hit);
    else if (!selection.has(hit.id) || selection.size === 1) selectLayers(members(hit).map(s => s.id));
    if (hit.locked) return;
  }
  const layers = layerSelection().filter(s => s.visible && !s.locked && !audioOnly(s));
  if (!layers.length) return;
  const source = layers.length === 1 ? layers[0] : boundsOf(layers);
  const neighbors = canvasScene().sources.filter(entry => !layers.includes(entry) && entry.visible && !audioOnly(entry));
  const intrinsic = resize && !source.stretch ? mediaAspect(source, media.resources.get(source.id)?.element) : undefined;
  const aspect = resize && !source.stretch
    ? (intrinsic ?? source.w * preview.width / (source.h * preview.height)) * (rect.width / preview.width) / (rect.height / preview.height)
    : undefined;
  drag = { source, resize, rect, x, y, initial: { ...source }, pointer: event.pointerId,
    layers: layers.map(item => ({ item, from: { x: item.x, y: item.y, w: item.w, h: item.h } })),
    finish: startEdit(resize ? kText('Масштаб') : kText('Перемещение')),
    aspect, targets: alignmentGuides(neighbors, rect.width, rect.height), held: {}, moved: false };
  event.currentTarget.setPointerCapture(event.pointerId);
  event.preventDefault();
}

function showAlignmentGuides(guides = {}) {
  const x = $('guide-x');
  const y = $('guide-y');
  const label = $('guide-label');
  x.hidden = !guides.x;
  y.hidden = !guides.y;
  label.hidden = x.hidden && y.hidden;
  if (guides.x) x.style.left = `clamp(1px, ${guides.x.target * 100}%, calc(100% - 1px))`;
  if (guides.y) y.style.top = `clamp(1px, ${guides.y.target * 100}%, calc(100% - 1px))`;
  if (!label.hidden) label.textContent = [...new Set([guides.x?.label, guides.y?.label].filter(Boolean))].join(' · ');
}

function updateDrag(event) {
  const { source, initial, rect } = drag;
  const dx = (event.clientX - rect.left) / rect.width - drag.x;
  const dy = (event.clientY - rect.top) / rect.height - drag.y;
  if (!drag.moved && Math.hypot(dx * rect.width, dy * rect.height) < 2) return;
  drag.moved = true;
  const snap = project.settings.snapEnabled && !event.ctrlKey;
  if (drag.resize) {
    const { guides, ...geometry } = resizePosition(initial, {
      handle: drag.resize, dx: dx * rect.width, dy: dy * rect.height, width: rect.width, height: rect.height,
      aspect: drag.aspect, targets: snap ? drag.targets : null, held: drag.held,
    });
    Object.assign(source, geometry);
    drag.held = guides;
  } else {
    source.x = clamp(initial.x + dx, -2, 2);
    source.y = clamp(initial.y + dy, -2, 2);
    if (snap) {
      const snapped = snapPosition(source, rect.width, rect.height, drag.targets, drag.held);
      source.x = snapped.x;
      source.y = snapped.y;
      drag.held = snapped.guides;
    } else drag.held = {};
  }
  if (drag.layers.length > 1) {
    const sx = source.w / initial.w, sy = source.h / initial.h;
    for (const { item, from } of drag.layers) Object.assign(item, {
      x: clamp(source.x + (from.x - initial.x) * sx, -2, 2),
      y: clamp(source.y + (from.y - initial.y) * sy, -2, 2),
      w: clamp(from.w * sx, .02, 3), h: clamp(from.h * sy, .02, 3),
    });
  }
  showAlignmentGuides(drag.held);
  invalidatePreview();
  storeCanvasLayout();
  showOutline();
}

preview.addEventListener('pointerdown', event => startDrag(event, false));
for (const handle of $('outline').querySelectorAll('[data-resize]')) {
  handle.addEventListener('pointerdown', event => startDrag(event, handle.dataset.resize));
}
document.addEventListener('pointermove', event => {
  if (!drag || event.pointerId !== drag.pointer) return;
  drag.lastPoint = { clientX: event.clientX, clientY: event.clientY };
  updateDrag(event);
});
for (const eventName of ['keydown', 'keyup']) document.addEventListener(eventName, event => {
  if (event.key === 'Control' && drag?.moved) updateDrag({ ...drag.lastPoint, ctrlKey: event.ctrlKey });
});
for (const eventName of ['pointerup', 'pointercancel', 'lostpointercapture']) document.addEventListener(eventName, event => {
  if (drag?.pointer !== event.pointerId) return;
  const { layers, finish, moved } = drag;
  drag = null;
  showAlignmentGuides();
  if (eventName === 'pointerup') {
    if (moved) finish();
  } else {
    for (const { item, from } of layers) Object.assign(item, from);
    storeCanvasLayout();
    showOutline();
  }
});

function alignSource(source, option) {
  if (!source || source.locked || audioOnly(source)) return;
  changeLayers(kText('Выравнивание'), () => Object.assign(source, alignPosition(source, preview.width, preview.height, option)));
}

$('align-source').addEventListener('click', event => {
  event.stopPropagation();
  const source = currentSource();
  if (!source || source.locked || audioOnly(source)) return;
  delete $('popup').dataset.menu;
  openPopup(alignmentOptions.map(([option, label]) => [label, () => alignSource(source, option)]), event.currentTarget);
});

function fitSource() {
  const source = currentSource();
  if (!source || source.locked || audioOnly(source)) return;
  changeLayers(kText('Вписать в холст'), () => Object.assign(source, { x: 0, y: 0, w: 1, h: 1, stretch: false }));
}

$('resize-mode').addEventListener('change', event => {
  const source = currentSource();
  if (!source || drag || source.locked || audioOnly(source)) return;
  const finish = startEdit(kText('Пропорции'));
  source.stretch = event.currentTarget.value === 'stretch';
  const aspect = !source.stretch && mediaAspect(source, media.resources.get(source.id)?.element);
  if (aspect) {
    const ratio = clamp(aspect * preview.height / preview.width, 0.02 / 3, 3 / 0.02);
    const h = clamp(Math.min(source.h, source.w / ratio), Math.max(0.02, 0.02 / ratio), Math.min(3, 3 / ratio));
    const w = h * ratio;
    Object.assign(source, { x: clamp(source.x + (source.w - w) / 2, -2, 2), y: clamp(source.y + (source.h - h) / 2, -2, 2), w, h });
  }
  storeCanvasLayout();
  finish();
  showOutline();
  frame(true, false);
});

function move(items, entry, offset) {
  if (items === canvasScene().sources && entry) {
    const block = layerSelection();
    const neighbor = items[items.indexOf(offset < 0 ? block[0] : block.at(-1)) + offset];
    if (neighbor) reorderItems(items, entry.id, neighbor.id, offset > 0);
    return;
  }
  const index = items.indexOf(entry);
  const next = index + offset;
  if (index < 0 || next < 0 || next >= items.length) return;
  [items[index], items[next]] = [items[next], items[index]];
  if (items === canvasComposition?.sources) storeCanvasLayout();
  save();
  refresh();
}

function reorderItems(items, from, to, after) {
  if (items === canvasScene().sources) {
    const moving = items.find(s => s.id === from), target = items.find(s => s.id === to);
    if (!moving || !target) return;
    const singleGroup = moving.groupId && moving.groupId === target.groupId;
    const picked = selection.has(from) ? layerSelection() : [moving];
    const block = singleGroup ? [moving] : items.filter(s => picked.includes(s) || s.groupId && picked.some(p => p.groupId === s.groupId));
    const anchor = singleGroup ? target : members(target).at(after ? -1 : 0);
    return changeLayers(kText('Порядок слоёв'), () => moveBlock(items, block, anchor, after));
  }
  if (!place(items, items.find(item => item.id === from), items.find(item => item.id === to), after)) return;
  if (items === canvasComposition?.sources) storeCanvasLayout();
  save();
  refresh();
}

bindReorder($('scenes'), (from, to, after) => reorderItems(project.scenes, from, to, after));
bindReorder($('sources'), (from, to, after) => reorderItems(canvasScene().sources, from, to, after));
bindReorder($('mixer'), (from, to, after) => {
  const order = [...new Set([...project.mixerOrder, ...mixerSources().map(source => source.id)])];
  if (!place(order, from, to, after)) return;
  project.mixerOrder = order;
  save();
  refreshMixer();
});

function releaseDialog() {
  const cleanup = disposeDialog;
  disposeDialog = undefined;
  cleanup?.();
}

function closeDialog() {
  $('dialog').close();
  releaseDialog();
}

function openDialog(title, fields, action, label = 'OK', wide = false, cleanup) {
  releaseDialog();
  disposeDialog = cleanup;
  $('dialog').classList.toggle('wide-dialog', wide);
  $('dialog-title').textContent = title;
  $('dialog-fields').replaceChildren(...fields);
  $('dialog-error').hidden = true;
  $('dialog-submit').textContent = label;
  $('dialog-submit').disabled = false;
  $('dialog').querySelector('[data-action=cancel]').disabled = false;
  submitDialog = action;
  $('dialog').showModal();
}

function field(label, input) {
  const wrapper = element('label', input.type === 'checkbox' ? 'checkbox' : 'field');
  if (input.type === 'checkbox') wrapper.append(input, document.createTextNode(label));
  else wrapper.append(document.createTextNode(label), input);
  return wrapper;
}

function input(type, value) {
  const node = document.createElement('input');
  node.type = type;
  if (type === 'checkbox') node.checked = value;
  else if (value !== undefined) node.value = value;
  return node;
}

function options(values, current) {
  const node = document.createElement('select');
  for (const [value, text] of Object.entries(values)) node.add(new Option(text, value));
  if (current !== undefined) node.value = current;
  return node;
}

function numberField(value, minimum, maximum, step = 1) {
  const control = input('number', value);
  control.min = minimum;
  control.max = maximum;
  control.step = step;
  control.required = true;
  return control;
}

function formGrid(...controls) {
  const grid = element('div', 'form-grid');
  grid.append(...controls);
  return grid;
}

function toggleMute(source) {
  source.muted = !source.muted;
  syncDevices();
  updateProgramAudio();
  save();
  refreshMixer();
}

function audioRoutingDialog() {
  const scene = selected();
  const editor = routingEditor({ project, scene, channels: mixerSources(), audioRoutes,
    active: stageCanvases(scene), recording: recorder.phase !== 'idle', streaming: streamer.phase !== 'idle', headphones });
  openDialog(kText('Маршруты звука · ') + program().name, [editor.element], async () => {
    await editor.apply();
    save();
    refresh();
    message(headphones.active ? kText('Маршруты сохранены · прослушивание включено') : kText('Маршруты звука сохранены'));
  }, kText('Применить'), true);
}

function audioPropertiesDialog(source) {
  const channels = source ? [source] : mixerSources();
  if (!channels.length) return message(kText('Добавьте аудиоисточник, чтобы настроить звук.'));
  const rows = channels.map(channel => {
    const state = audioProperties(channel);
    const controls = {
      gain: numberField(Number(toDecibels(state.volume).toFixed(1)), -60, 20, 0.1),
      balance: numberField(Math.round(state.balance * 100), -100, 100),
      delay: numberField(Math.round(state.syncOffset), 0, 5000),
      mono: input('checkbox', state.mono), mute: input('checkbox', state.muted),
    };
    const group = element('fieldset', 'properties-group');
    group.append(element('legend', '', channel.name),
      formGrid(field(kText('Громкость, дБ'), controls.gain), field(kText('Баланс L / R (%)'), controls.balance),
        field(kText('Смещение синхронизации, мс'), controls.delay)),
      formGrid(field(kText('Свести стерео в моно'), controls.mono), field(kText('Отключить звук'), controls.mute)));
    return { group, channel, controls, originalGain: controls.gain.valueAsNumber };
  });
  openDialog(source ? kFmt`Свойства звука · ${source.name}` : kText('Расширенные свойства аудио'), [
    element('p', '', kText('Баланс −100 оставляет левый канал, +100 — правый. Положительное смещение задерживает звук относительно видео.')),
    ...rows.map(row => row.group),
  ], () => {
    for (const { channel, controls, originalGain } of rows) Object.assign(channel, {
      volume: controls.gain.valueAsNumber === originalGain ? channel.volume : fromDecibels(controls.gain.valueAsNumber),
      balance: controls.balance.valueAsNumber / 100, syncOffset: controls.delay.valueAsNumber,
      mono: controls.mono.checked, muted: controls.mute.checked,
    });
    syncDevices();
    updateProgramAudio();
    save();
    refreshMixer();
  }, kText('Применить'), true);
}

function transformDialog(source = currentSource()) {
  if (!source || audioOnly(source) || source.locked) return;
  const state = transformProperties(source);
  const { width, height } = preview;
  const x = numberField(Math.round(state.x * width), -width * 2, width * 2);
  const y = numberField(Math.round(state.y * height), -height * 2, height * 2);
  const w = numberField(Math.ceil(state.w * width), Math.ceil(width * 0.02), width * 3);
  const h = numberField(Math.ceil(state.h * height), Math.ceil(height * 0.02), height * 3);
  const rotation = numberField(Number(state.rotation.toFixed(1)), -360, 360, 0.1);
  const scale = options({ fit: kText('Сохранять пропорции'), stretch: kText('Растягивать по размеру') }, state.stretch ? 'stretch' : 'fit');
  rotation.setAttribute('aria-label', kText('Поворот в градусах'));
  scale.setAttribute('aria-label', kText('Режим масштабирования'));
  const flipX = input('checkbox', state.flipX);
  const flipY = input('checkbox', state.flipY);
  const edges = { left: kText('Слева, %'), top: kText('Сверху, %'), right: kText('Справа, %'), bottom: kText('Снизу, %') };
  const crop = Object.fromEntries(Object.keys(edges).map(edge => [edge, numberField(Number((state.crop[edge] * 100).toFixed(1)), 0, 98, 0.1)]));
  const transform = element('section', 'transform-panel');
  const row = (title, ...controls) => {
    const group = element('div', 'transform-row');
    const values = element('div', 'transform-values');
    values.append(...controls);
    group.append(element('span', 'transform-caption', title), values);
    return group;
  };
  const advanced = element('details', 'transform-more');
  advanced.open = state.flipX || state.flipY || Object.values(state.crop).some(Boolean);
  advanced.append(element('summary', '', kText('Отражение и обрезка')),
    row(kText('Отражение'), field(kText('По горизонтали'), flipX), field(kText('По вертикали'), flipY)),
    row(kText('Обрезка'), ...Object.entries(edges).map(([edge, label]) => field(label, crop[edge]))));
  transform.append(row(kText('Позиция, пикс.'), field('X', x), field('Y', y)),
    row(kText('Размер, пикс.'), field(kText('Ширина'), w), field(kText('Высота'), h)),
    row(kText('Поворот, °'), rotation), row(kText('Масштабирование'), scale), advanced);
  openDialog(kFmt`Трансформация · ${source.name}`, [transform], () => {
    const edges = Object.fromEntries(Object.entries(crop).map(([edge, control]) => [edge, control.valueAsNumber / 100]));
    if (edges.left + edges.right > 0.980001 || edges.top + edges.bottom > 0.980001) throw Error(kText('Обрезка с двух сторон может занимать до 98% ширины или высоты.'));
    const finish = startEdit(kText('Трансформация'));
    Object.assign(source, transformProperties({ x: x.valueAsNumber / width, y: y.valueAsNumber / height,
      w: w.valueAsNumber / width, h: h.valueAsNumber / height, rotation: rotation.valueAsNumber,
      stretch: scale.value === 'stretch', flipX: flipX.checked, flipY: flipY.checked, crop: edges }));
    storeCanvasLayout();
    finish();
    refreshSourceTools();
    showOutline();
  }, kText('Применить'));
}

function videoFiltersDialog(source) {
  if (audioOnly(source)) return;
  const state = visualFilters(source);
  const specs = [
    ['opacity', kText('Непрозрачность, %'), 0, 100, 100], ['brightness', kText('Яркость, %'), 0, 200, 100],
    ['contrast', kText('Контраст, %'), 0, 200, 100], ['saturation', kText('Насыщенность, %'), 0, 200, 100],
    ['hue', kText('Оттенок, °'), -180, 180, 1], ['blur', kText('Размытие, пикс.'), 0, 30, 1],
    ['grayscale', kText('Чёрно-белый, %'), 0, 100, 100], ['sepia', kText('Сепия, %'), 0, 100, 100],
    ['invert', kText('Инверсия, %'), 0, 100, 100],
  ];
  const controls = specs.map(([key, label, min, max, scale]) => [key, label, scale, numberField(Math.round(state[key] * scale), min, max)]);
  const key = input('checkbox', state.key);
  const color = input('color', state.keyColor);
  const tolerance = numberField(Math.round(state.keyTolerance * 100), 1, 65);
  const feather = numberField(Math.round(state.keySmoothness * 100), 1, 50);
  const spill = numberField(Math.round(state.keySpill * 100), 0, 100);
  const chroma = element('fieldset', 'properties-group');
  chroma.append(element('legend', '', kText('Хромакей')), field(kText('Удалять цвет из видеослоя'), key),
    formGrid(field(kText('Цвет'), color), field(kText('Допуск, %'), tolerance), field(kText('Смягчение, %'), feather), field(kText('Подавление оттенка, %'), spill)));
  chroma.hidden = ['text', 'color'].includes(source.type);
  const obs = filterEditor(source,'video');
  const nativeOnly = input('checkbox', source.obsNativeOnly===true);
  obs.element.insertBefore(field(kText('Всегда использовать оригинальные фильтры libobs'),nativeOnly),obs.element.querySelector('.obs-packages'));
  openDialog(kFmt`Фильтры · ${source.name}`, [
    obs.element,
    formGrid(...controls.map(([, label, , input]) => field(label, input))), chroma,
  ], () => {
    const finish = startEdit(kText('Фильтры'), false, null);
    source.obsVideo = obs.read();
    source.obsNativeOnly = nativeOnly.checked;
    Object.assign(source, visualFilters({ ...Object.fromEntries(controls.map(([key, , scale, input]) => [key, input.valueAsNumber / scale])),
      key: key.checked, keyColor: color.value, keyTolerance: tolerance.valueAsNumber / 100, keySmoothness: feather.valueAsNumber / 100, keySpill: spill.valueAsNumber / 100 }));
    finish();
    updateCanvasComposition();
  }, kText('Применить'), true);
}

function audioFiltersDialog(source) {
  const settings = readAudioFilters(source.audioFilters);
  const fieldSpec = [
    ['highpass', kText('Срез низких, Гц'), 0, 300], ['lowpass', kText('Срез высоких, Гц'), 0, 20000],
    ['bass', kText('Низкие, дБ'), -18, 18], ['middle', kText('Средние, дБ'), -18, 18], ['treble', kText('Высокие, дБ'), -18, 18],
    ['gate', kText('Шумовой гейт')], ['gateDb', kText('Порог шума, дБ'), -80, -15], ['suppression', kText('Ослабление ниже порога, дБ'), 0, 24],
    ['compressor', kText('Компрессор')], ['threshold', kText('Порог компрессии, дБ'), -60, 0], ['ratio', kText('Степень компрессии'), 1, 20],
    ['limiter', kText('Ограничитель пиков')], ['ceiling', kText('Предел, дБ'), -24, 0],
  ];
  const controls = fieldSpec.map(([key, title, min, max]) =>
    [key, title, min === undefined ? input('checkbox', settings[key]) : numberField(settings[key], min, max)]);
  const obs = filterEditor(source,'audio');
  openDialog(kFmt`Аудиофильтры · ${source.name}`, [
    obs.element,
    element('p', 'settings-note', kText('Нулевой срез оставляет весь диапазон. Ослабление снижает шум ниже заданного порога.')),
    formGrid(...controls.map(([, title, control]) => field(title, control))),
  ], () => {
    source.obsAudio = obs.read();
    source.audioFilters = readAudioFilters(Object.fromEntries(controls.map(([key, , control]) =>
      [key, control.type === 'checkbox' ? control.checked : control.valueAsNumber])));
    updateProgramAudio();
    save();
  }, kText('Применить'), true);
}

function nameInput(initial) {
  const node = input('text', initial);
  node.required = true;
  node.maxLength = 96;
  return node;
}

function addScene() {
  if (recorder.phase !== 'idle') return message(kText('Создать сцену можно после завершения записи.'), true);
  if (project.scenes.length >= 100) return message(kText('Коллекция уже содержит 100 сцен.'), true);
  const title = nameInput(kFmt`Сцена ${project.scenes.length + 1}`);
  openDialog(kText('Добавить сцену'), [field(kText('Название'), title)], () => {
    const value = name(title.value, kText('Сцена'));
    if (project.scenes.some(scene => scene.name === value)) throw Error(kText('Сцена с таким названием уже существует.'));
    const scene = makeScene(value);
    project.scenes.push(scene);
    selectScene(scene);
  });
  title.select();
}

function renameScene(scene) {
  if (recorder.phase !== 'idle') return message(kText('Переименовать сцену можно после завершения записи.'), true);
  const title = nameInput(scene.name);
  openDialog(kText('Переименовать сцену'), [field(kText('Название'), title)], () => {
    const value = name(title.value, kText('Сцена'));
    if (project.scenes.some(other => other !== scene && other.name === value)) throw Error(kText('Сцена с таким названием уже существует.'));
    scene.name = value;
    save();
    refresh();
  });
  title.select();
}

async function forgetSource(source) {
  media.disconnect(source.id);
  if (source.assetId && !project.scenes.some(scene => scene.sources.some(entry => entry.assetId === source.assetId))) {
    await asset('delete', source.assetId);
  }
}

function rememberCapture(source, resource) {
  const track = resource.stream?.getVideoTracks()[0] ?? resource.stream?.getAudioTracks()[0];
  if (!track) return;
  source.captureLabel = (resource.captureLabel || track.label).slice(0, 200);
  if (displayType(source)) source.captureSurface = track.getSettings().displaySurface ?? '';
}

async function reconnectSource(source) {
  if (pendingConnections.has(source)) return;
  if (assetType(source.type) && !source.assetId) return editSource(source);
  pendingConnections.add(source);
  refresh();
  try {
    const resource = await media.connect(source);
    if (liveType(source)) {
      rememberCapture(source, resource);
      source.captureEnabled = true;
      save();
    }
  } catch (error) {
    if (error.name === 'AbortError') return;
    if (assetType(source.type)) editSource(source);
    else if (error.name !== 'NotAllowedError') throw error;
  } finally {
    pendingConnections.delete(source);
    refresh();
  }
}

function removalNotice(sources, removingScene) {
  const impacts = affectedOutputs(project, sources, removingScene);
  return impacts.length ? [element('div', 'take-warning', kText('Назначения обновятся. Пустые аудиодорожки будут удалены.')),
    ...impacts.map(label => element('div', 'settings-note', label))] : [];
}

function deleteScene(scene) {
  if (project.scenes.length <= 1 || recorder.phase !== 'idle' || !project.scenes.includes(scene)) return;
  if (onAir?.id === scene.id) return message(kText('Сначала выведите в программу другую сцену.'), true);
  openDialog(kText('Удалить сцену?'), [element('p', '', kFmt`Сцена «${scene.name}» будет удалена вместе с источниками, холстами и этапами.`), ...removalNotice(scene.sources, scene)], () => {
    const current = selected();
    const next = current === scene ? project.scenes.find(item => item !== scene) : current;
    if (programId === scene.id) change(next.id, true);
    project.scenes.splice(project.scenes.indexOf(scene), 1);
    layerHistory.clear();
    collectLayers();
    reconcileSources(project);
    if (current === scene) selectScene(next);
    else {
      save();
      refresh();
    }
    Promise.all(scene.sources.map(forgetSource)).catch(error => message(error.message, true));
  }, kText('Удалить'));
}

function deleteSource() {
  const sources = layerSelection();
  if (!sources.length || drag) return;
  const ids = new Set(sources.map(source => source.id));
  const output = activeCanvas();
  const scene = selected();
  if (recorder.phase !== 'idle' && (output || stageCanvases(scene).some(item => item.kind === 'program' ||
      item.sourceIds.some(key => ids.has(key)) || item.tracks.some(track => track.sourceIds.some(key => ids.has(key)))))) {
    return message(kText('Завершите запись перед удалением слоёв записываемого холста.'), true);
  }
  if (output) {
    const finish = startEdit(kText('Удаление с холста'), true);
    output.sourceIds = output.sourceIds.filter(key => !ids.has(key));
    output.layout = output.layout.filter(layer => !ids.has(layer.id));
    if (!output.sourceIds.length && output.background === defaultBackground && !output.recordDrawings) excludeCanvas(scene, output);
    clearSelection();
    finish();
    refresh();
    updateRecordControls();
    return;
  }
  const multiple = sources.length > 1;
  openDialog(multiple ? kText('Удалить выбранные источники?') : kText('Удалить источник?'), [
    element('p', '', (multiple ? kText('Слоёв к удалению · ') + sources.length + '. ' : '') +
      sources.map(s => '«' + s.name + '»').join(', ') + kText(' из сцены «') + scene.name + '».'),
    ...removalNotice(sources),
  ], () => {
    const finish = startEdit(kText('Удаление слоёв'), true);
    scene.sources = scene.sources.filter(source => !ids.has(source.id));
    reconcileSources(project);
    clearSelection();
    finish();
    retireLayers(sources);
    refresh();
    updateRecordControls();
  }, kText('Удалить'));
}

function paintSourcePreview(context, source, thumbnail) {
  const resource = source.type === 'chat' ? chatOverlay : media.resources.get(source.id)?.element;
  if (source.type === 'text' || source.type === 'color' || (resource && mediaAspect(source, resource) &&
      (!(resource instanceof HTMLVideoElement) || resource.readyState >= 2))) {
    const layer = { ...source, visible: true, x: .02, y: .02, w: .96, h: .96 };
    renderScene(context, { sources: [layer] }, media.resources, undefined, chatOverlay);
    return true;
  }
  if (thumbnail?.complete && thumbnail.naturalWidth) {
    context.clearRect(0, 0, context.canvas.width, context.canvas.height);
    const scale = Math.min(context.canvas.width / thumbnail.naturalWidth, context.canvas.height / thumbnail.naturalHeight);
    const width = thumbnail.naturalWidth * scale, height = thumbnail.naturalHeight * scale;
    context.drawImage(thumbnail, (context.canvas.width - width) / 2, (context.canvas.height - height) / 2, width, height);
    return true;
  }
  return false;
}

function editSource(existing, audio = false, initialType) {
  const scene = existing ? project.scenes.find(scene => scene.sources.includes(existing)) : selected();
  if (!scene) return;
  if (!existing && scene.sources.length >= 100) return message(kText('В сцене уже 100 источников.'), true);
  const allowed = audio ? { microphone: types.microphone, system: types.system, application: types.application } : types;
  const type = options(allowed, existing?.type ?? Object.keys(allowed)[0]);
  type.disabled = Boolean(existing);
  const title = nameInput(existing?.name ?? types[type.value]);
  const details = element('div', 'field');
  const visible = input('checkbox', true);
  let seed = existing;
  let draftId = existing?.id ?? id();
  let desktopKind;
  let desktopChoice;
  let thumbnail;
  let captureListVersion = 0;
  let previewKey;
  let previewFile;
  let previewTask;
  let captureList;
  let controls;
  function buildDetails() {
    const kind = type.value;
    const file = input('file');
    const colorInput = input('color', seed?.color ?? (kind === 'color' ? '#235c9a' : '#ffffff'));
    const text = document.createElement('textarea');
    text.maxLength = 500;
    text.rows = 3;
    text.value = seed?.text ?? kText('Текст');
    const size = input('number', seed?.size ?? 90);
    size.min = 12;
    size.max = 400;
    const captureAudio = input('checkbox', seed?.captureAudio ?? false);
    const gameMode = options({ ...(window.kadrDesktop || seed?.gameMode === 'direct' ? {direct:kText('DirectX / OpenGL · напрямую (β)')} : {}),
      window: kText('Захват окна'), fullscreen: kText('Захват всего монитора') }, seed?.gameMode ?? 'window');
    const widgetUrl = input('url', seed?.widgetUrl ?? '');
    widgetUrl.maxLength = 3000;
    widgetUrl.placeholder = 'https://…';
    const widgetWidth = numberField(seed?.widgetWidth ?? (kind === 'obs-plugin' ? 640 : 800), 160, 1920);
    const widgetHeight = numberField(seed?.widgetHeight ?? (kind === 'obs-plugin' ? 480 : 600), 160, 1920);
    const widgetTransparent = input('checkbox', seed?.widgetTransparent !== false);
    const widgetAudio = input('checkbox', seed?.widgetAudio === true);
    const reconnect = input('checkbox', !existing || !media.resources.has(existing.id));
    const autoConnect = input('checkbox', seed?.autoConnect !== false);
    const devices = options({ '': kText('Устройство по умолчанию') });
    const cameraSize = options({ '': kText('По умолчанию'), ...Object.fromEntries(cameraSizes.map(value => [value, value.replace('x', ' × ')])) }, seed?.cameraSize ?? '');
    const cameraFps = options({ 0: kText('По умолчанию'), ...Object.fromEntries(frameRates.map(value => [value, value])) }, seed?.cameraFps ?? 0);
    const loop = input('checkbox', seed?.loop !== false);
    const textAlign = options({ left: kText('По левому краю'), center: kText('По центру'), right: kText('По правому краю') }, seed?.textAlign ?? 'left');
    controls = { file, colorInput, text, size, captureAudio, reconnect, autoConnect, devices, cameraSize, cameraFps, loop, textAlign,
      gameMode, widgetUrl, widgetWidth, widgetHeight, widgetTransparent, widgetAudio };
    const fields = [];
    if (kind === 'application') {
      controls.app = applicationPicker(seed, title);
      fields.push(controls.app.element);
    }
    if (kind === 'obs-plugin') {
      controls.obs = obsSourceEditor(seed, media.resources.get(existing?.id));
      details.classList.add('obs-source-form');
      const quality = element('details', 'transform-more');
      quality.append(element('summary', '', kText('Разрешение передачи кадров в «Кадр»')),
        formGrid(field(kText('Макс. ширина'), widgetWidth), field(kText('Макс. высота'), widgetHeight)));
      fields.push(controls.obs.element, quality, field(kText('Подключать при запуске'), autoConnect));
    } else details.classList.remove('obs-source-form');
    if (assetType(kind)) {
      file.accept = kind === 'image' ? 'image/*' : 'video/*,audio/*';
      file.required = !seed?.assetId;
      fields.push(field(seed?.fileName ? kFmt`Заменить «${seed.fileName}»` : kText('Локальный файл'), file));
      if (kind === 'media') fields.push(field(kText('Зациклить воспроизведение'), loop));
    }
    if (kind === 'color' || kind === 'text') fields.push(field(kText('Цвет'), colorInput));
    if (kind === 'text') fields.push(field(kText('Текст'), text), formGrid(field(kText('Размер'), size), field(kText('Выравнивание'), textAlign)));
    if (kind === 'display') fields.push(field(kText('Запросить системный звук'), captureAudio));
    if (kind === 'chat') fields.push(element('p', 'settings-note', kText('На холсте появятся сообщения канала, подключённого в панели «Чат Twitch».')));
    if (kind === 'game') {
      const target = controls.gameTarget = options({'':kText('Выберите запущенную игру')});
      const cursor = controls.gameCursor = input('checkbox',seed?.gameCursor !== false);
      const direct = element('div','field');
      const system = field(kText('Запросить системный звук'),captureAudio);
      const info = element('p','settings-note','');
      const refreshGames = element('button','',kText('Обновить список игр'));
      refreshGames.type = 'button';
      refreshGames.onclick = async () => {
        const selected = target.value || seed?.gameTarget;
        refreshGames.disabled = true;
        info.textContent = kText('Ищу открытые окна…');
        try {
          const choices = await window.kadrDesktop.directGames();
          target.replaceChildren(new Option(kText('Выберите запущенную игру'),''),...choices.map(x => new Option(x.name,x.id)));
          target.value = choices.some(x => x.id === selected) ? selected : '';
          info.textContent = kText('Выберите окно игры DirectX или OpenGL. Совместимость проверяется при подключении. Звук добавьте в микшере через «Звук приложения».');
        } catch (e) { info.textContent = e.message; }
        finally { refreshGames.disabled = false; }
      };
      direct.append(field(kText('Игра'),target),refreshGames,field(kText('Показывать курсор'),cursor),info);
      const update = () => {
        direct.hidden = gameMode.value !== 'direct';
        system.hidden = !direct.hidden;
        if (!direct.hidden) void refreshGames.onclick();
      };
      gameMode.addEventListener('change',update);
      update();
      fields.push(field(kText('Режим захвата игры'),gameMode),direct,system);
    }
    if (kind === 'browser') fields.push(field(kText('URL страницы или виджета'), widgetUrl),
      field(kText('Подключать при запуске'), autoConnect),
      formGrid(field(kText('Ширина'), widgetWidth), field(kText('Высота'), widgetHeight)),
      field(kText('Прозрачный фон страницы'), widgetTransparent), field(kText('Воспроизводить звук через системный выход'), widgetAudio),
      element('p', 'settings-note', kText('Подходит для ссылок на Alert Box, виджеты и оверлеи Streamlabs или StreamElements. URL сохраняется в коллекции сцен.')));
    if (kind === 'camera' || kind === 'microphone') {
      fields.push(field(kText('Устройство'), devices));
      fields.push(field(kText('Подключать автоматически'), autoConnect));
      if (!startupDevices) fields.push(element('p', 'settings-note', kText('Устройство подключится, когда понадобится для записи, эфира или буфера повтора. Автозапуск доступен в настройках аудио.')));
      if (kind === 'camera') fields.push(formGrid(field(kText('Предпочтительное разрешение'), cameraSize), field(kText('Частота кадров'), cameraFps)));
      navigator.mediaDevices.enumerateDevices().then(list => {
        const wanted = kind === 'camera' ? 'videoinput' : 'audioinput';
        for (const device of list.filter(item => item.kind === wanted && item.deviceId && item.deviceId !== 'default')) {
          devices.add(new Option(device.label || `${kind === 'camera' ? kText('Камера') : kText('Микрофон')} ${devices.length}`, device.deviceId));
        }
        if (seed?.deviceId) {
          if (![...devices.options].some(option => option.value === seed.deviceId)) devices.add(new Option(kText('Выбранное устройство недоступно'), seed.deviceId));
          devices.value = seed.deviceId;
        }
      }).catch(() => {});
    }
    if (existing && liveType(existing)) fields.push(field(kText('Подключить заново'), reconnect));
    if (existing && media.resources.has(existing.id) && liveType(existing)) {
      const disconnect = element('button', '', kText('Отключить захват'));
      if (committed?.refs.includes(existing)) {
        disconnect.disabled = true;
        disconnect.title = kText('Переключите программу на другую сцену перед отключением устройства.');
      }
      disconnect.type = 'button';
      disconnect.addEventListener('click', () => {
        media.disconnect(existing.id);
        existing.captureEnabled = false;
        save();
        closeDialog();
        refresh();
      });
      fields.push(disconnect);
    }
    if (displayType({ type: kind }) && (existing || !window.kadrDesktop)) {
      if (existing?.captureLabel) fields.push(element('p', 'settings-note', kFmt`Последний выбор: ${existing.captureLabel}`));
      fields.push(element('p', '', kind === 'system'
        ? kText('Выберите экран или вкладку и разрешите передачу звука в окне браузера.')
        : kind === 'game' ? kText('При прямом захвате программа не переключится на монитор, если игра недоступна.')
          : kText('После подтверждения откроется выбор экрана или окна.')));
    }
    details.replaceChildren(...fields);
  }
  function readSource(withDetails = true) {
    const kind = type.value;
    const source = {
      locked: false, x: 0, y: 0, w: 1, h: 1, volume: 1, muted: false, ...seed,
      id: draftId, visible: existing?.visible ?? visible.checked, type: kind, name: name(title.value, types[kind]),
      captureAudio: ['display', 'game'].includes(kind) && controls.captureAudio.checked,
      gameMode: controls.gameMode.value, autoConnect: controls.autoConnect.checked,
      color: controls.colorInput.value, size: controls.size.valueAsNumber, text: controls.text.value,
      deviceId: controls.devices.value, cameraSize: controls.cameraSize.value, cameraFps: Number(controls.cameraFps.value),
      loop: controls.loop.checked, textAlign: controls.textAlign.value,
    };
    if (kind === 'game') {
      source.gameTarget = controls.gameTarget.value;
      source.gameCursor = controls.gameCursor.checked;
      if (source.gameMode === 'direct') {
        source.captureAudio = false;
        source.captureLabel = source.gameTarget ? controls.gameTarget.selectedOptions[0].textContent : '';
      }
    }
    if (kind === 'browser' || kind === 'obs-plugin') {
      Object.assign(source, { widgetWidth: controls.widgetWidth.valueAsNumber, widgetHeight: controls.widgetHeight.valueAsNumber });
    }
    if (kind === 'browser') Object.assign(source, { widgetUrl: controls.widgetUrl.value.trim(),
      widgetTransparent: controls.widgetTransparent.checked, widgetAudio: controls.widgetAudio.checked });
    if (!existing && desktopKind) source.captureSurface = desktopKind === 'screen' ? 'monitor' : 'window';
    if (kind === 'application') Object.assign(source, { kind, appKey: controls.app.key() });
    if (kind === 'obs-plugin' && withDetails) Object.assign(source, controls.obs.read());
    return source;
  }

  const previewButton = element('button', 'source-preview-button', kText('Запустить предпросмотр'));
  previewButton.type = 'button';
  const previewStatus = element('p', 'source-connection-status');
  previewStatus.setAttribute('role', 'status');
  const needsConnection = source => liveType(source) || assetType(source.type) || externalVideo(source);

  function connectionKey(source) {
    if (displayType(source)) return JSON.stringify([source.type, source.gameMode, source.gameTarget,source.gameCursor,source.captureAudio, desktopChoice?.id]);
    if (assetType(source.type)) return source.assetId ?? source.type;
    if (localDevice(source)) return JSON.stringify([source.type, source.deviceId, source.cameraSize, source.cameraFps]);
    return JSON.stringify([source.type, source.widgetWidth, source.widgetHeight, source.widgetUrl, source.widgetTransparent,
      source.obsPlugin, source.obsSource, source.obsSettings]);
  }

  function clearPreview() {
    if (previewTask || previewKey) media.disconnect(draftId);
    previewTask = undefined;
    previewKey = undefined;
    previewFile = undefined;
    previewButton.disabled = false;
    previewButton.textContent = kText('Запустить предпросмотр');
    previewStatus.textContent = '';
    previewStatus.classList.remove('error');
  }

  function requireCapture(source) {
    if (source.type === 'game' && source.gameMode === 'direct') {
      if (!source.gameTarget) throw Error(kText('Выберите запущенную игру.'));
      return;
    }
    if (window.kadrDesktop && !existing && displayType(source) && !desktopChoice) {
      throw Error(kText('Выберите экран или окно в списке.'));
    }
  }

  async function launchPreview() {
    const source = readSource();
    requireCapture(source);
    const file = controls.file.files[0];
    if (assetType(source.type) && !source.assetId && !file) throw Error(kText('Выберите локальный файл.'));
    if (!needsConnection(source)) return;
    const key = connectionKey(source);
    clearPreview();
    previewButton.disabled = true;
    previewStatus.textContent = kText('Подключаю предпросмотр…');
    const pending = media.connect(source, { desktopSource: desktopChoice, file, preview: true });
    previewTask = pending;
    try {
      await pending;
      if (previewTask !== pending) return;
      previewKey = key;
      previewFile = file;
      previewButton.textContent = kText('Перезапустить предпросмотр');
      previewStatus.textContent = kText('Предпросмотр подключён');
    } catch (error) {
      if (previewTask === pending && error.name !== 'AbortError') throw error;
    } finally {
      if (previewTask === pending) {
        previewTask = undefined;
        previewButton.disabled = false;
      }
    }
  }

  function startPreview() {
    void launchPreview().catch(error => {
      previewStatus.textContent = error.name === 'NotAllowedError' ? kText('Подключение отменено или запрещено.') : error.message;
      previewStatus.classList.add('error');
    });
  }
  previewButton.onclick = startPreview;

  function showCapture(choice) {
    clearPreview();
    desktopChoice = choice;
    thumbnail = undefined;
    if (choice?.thumbnail) {
      thumbnail = new Image();
      thumbnail.src = choice.thumbnail;
    }
    for (const button of captureList.querySelectorAll('[data-capture-id]')) {
      button.setAttribute('aria-pressed', String(button.dataset.captureId === choice?.id));
    }
  }

  async function loadCapture() {
    const version = ++captureListVersion;
    captureSection.hidden = type.value === 'game' && controls.gameMode.value === 'direct';
    if (captureSection.hidden) { showCapture(undefined); return; }
    const mode = type.value === 'game' ? (controls.gameMode.value === 'fullscreen' ? 'screen' : 'window') : desktopKind;
    showCapture(undefined);
    captureList.replaceChildren(element('p', '', kText('Ищу доступные экраны и окна…')));
    try {
      const choices = await window.kadrDesktop.catalogCaptureSources(mode);
      if (version !== captureListVersion || !captureList.isConnected) return;
      const tiles = choices.map(choice => {
        const pick = element('button', 'source-catalog-card', '');
        pick.type = 'button';
        pick.dataset.captureId = choice.id;
        pick.title = choice.name;
        const frame = element('span', 'source-card-image');
        if (choice.thumbnail) {
          const image = document.createElement('img');
          image.alt = '';
          image.src = choice.thumbnail;
          frame.append(image);
        } else frame.append(element('span', 'source-catalog-glyph', glyphs.display));
        pick.append(frame, element('strong', '', choice.name));
        pick.onclick = () => showCapture(choice);
        return pick;
      });
      captureList.replaceChildren(...(tiles.length ? tiles : [element('p', '', kText('Подходящих экранов или окон нет.'))]));
      showCapture(choices.find(choice => choice.name === seed?.captureLabel) ?? (choices.length === 1 && mode === 'screen' ? choices[0] : undefined));
    } catch (error) {
      if (version === captureListVersion) captureList.replaceChildren(element('p', '', error.message));
    }
  }

  async function commit() {
    const source = readSource();
    const kind = source.type;
    if (kind === 'application') {
      if (!source.appKey) throw Error(kText('Выберите открытое приложение.'));
      if (scene.sources.some(s => s !== existing && s.type === kind && s.appKey === source.appKey))
        throw Error(kText('Приложение уже есть в этой сцене. Назначьте его канал в меню «Маршруты».'));
      if (existing && committed?.refs.includes(existing) && existing.appKey !== source.appKey)
        throw Error(kText('Сначала переключите программу на другую сцену.'));
    }
    if (scene.sources.some(entry => entry !== existing && entry.name === source.name)) throw Error(kText('В этой сцене уже есть источник с таким названием.'));
    if (!existing && scene.sources.length >= 100) throw Error(kText('В сцене уже 100 источников.'));
    requireCapture(source);
    const file = controls.file.files[0];
    if (existing && committed?.refs.includes(existing) && media.resources.has(existing.id) && (file || externalVideo(source) ||
        liveType(source) && (controls.reconnect.checked || connectionKey(source) !== connectionKey(existing)))) {
      throw Error(kText('Этот источник в программе. Чтобы заменить подключение, добавьте новый слой в предпросмотр или переключите программу на другую сцену.'));
    }
    await previewTask?.catch(() => {});
    const staged = !existing && previewKey === connectionKey(source) && previewFile === file && media.resources.get(source.id);

    if (assetType(kind) && file) {
      source.assetId = id();
      source.fileName = file.name;
      try {
        await asset('put', source.assetId, file);
        if (!staged) await media.connect(source);
      } catch (error) {
        await asset('delete', source.assetId).catch(() => {});
        throw error;
      }
    } else if (assetType(kind) && !existing && !staged) {
      await media.connect(source);
    } else if (kind === 'obs-plugin') {
      const resource = media.resources.get(source.id);
      if (existing && resource?.obsRequest && existing.obsPlugin === source.obsPlugin && existing.obsSource === source.obsSource &&
          existing.widgetWidth === source.widgetWidth && existing.widgetHeight === source.widgetHeight) {
        await resource.obsRequest({ kind: 'update', settings: source.obsSettings });
      } else if (!staged) await media.connect(source);
    } else if (kind === 'browser' && !staged) {
      await media.connect(source);
    } else if (liveType(source) && (!existing || controls.reconnect.checked || source.deviceId !== existing.deviceId || source.captureAudio !== existing.captureAudio ||
      (kind === 'game' && (source.gameMode !== (existing.gameMode ?? 'window') ||
        (source.gameMode === 'direct' && (source.gameTarget !== existing.gameTarget || source.gameCursor !== existing.gameCursor)))) ||
      (kind === 'camera' && (source.cameraSize !== (existing.cameraSize ?? '') || source.cameraFps !== (existing.cameraFps ?? 0))))) {
      rememberCapture(source, staged || await media.connect(source, { desktopSource: desktopChoice }));
      source.captureEnabled = true;
      if (existing) source.visible = true;
    }
    const resource = media.resources.get(source.id);
    if (staged) {
      media.finishPreview(resource);
      resource.widgetAudio?.(source.widgetAudio);
    }
    if (kind === 'media' && resource?.element instanceof HTMLVideoElement) {
      const player = resource.element;
      player.loop = source.loop;
      if (staged) {
        player.currentTime = 0;
        void player.play().catch(() => {});
      }
    }
    const finish = startEdit(existing ? kText('Свойства слоя') : kText('Добавление слоя'), false, null);
    if (existing) {
      const oldAsset = existing.assetId;
      Object.assign(existing, source);
      if (oldAsset && oldAsset !== source.assetId && !project.scenes.some(item => item.sources.some(entry => entry.assetId === oldAsset))) {
        asset('delete', oldAsset).catch(error => message(error.message, true));
      }
    } else {
      if (!seed) {
        if (kind === 'text') Object.assign(source, { x: 0.04, y: 0.05, w: 0.9, h: 0.22 });
        if (kind === 'camera') Object.assign(source, { x: 0.65, y: 0.65, w: 0.32, h: 0.32 });
        if (kind === 'chat') Object.assign(source, { x: 0.72, y: 0.34, w: 0.26, h: 0.64 });
        if (kind === 'obs-plugin' && source.obsSource === 'slime_chat_native') Object.assign(source, { x: 0.64, y: 0.3, w: 0.35, h: 0.68 });
      }
      source.createdAt = Date.now();
      scene.sources.unshift(source);
    }
    if (scene === selected()) setSelection([source.id]);
    finish();
    refresh();
    if (kind === 'application' && possibleEcho(programAudioSources(scene))) {
      message(kText('Звук приложения может дублироваться. Проверьте «Микшер звука → Маршруты».'), true);
    }
  }

  if (existing) {
    buildDetails();
    openDialog(kText('Свойства источника'), [field(kText('Тип'), type), field(kText('Название'), title), details], commit);
    return;
  }

  const fields = element('div', 'source-catalog-fields');
  const previewPane = element('div', 'source-preview-pane');
  const captureSection = element('section', 'source-capture-choices');
  const captureHeader = element('div', 'source-capture-header');
  const reload = element('button', '', kText('Обновить'));
  reload.type = 'button';
  reload.onclick = () => void loadCapture();
  captureHeader.append(element('strong', '', kText('Доступные экраны и окна')), reload);
  captureList = element('div', 'source-card-grid');
  captureSection.append(captureHeader, captureList);
  fields.append(field(kText('Название'), title), details, captureSection, field(kText('Показать в сцене'), visible));
  previewPane.append(sourcePreview({ paint: paintSourcePreview, media, read() {
    const source = controls && type.value ? readSource(false) : null;
    return { source, thumbnail, detail: captureHint(source?.type) };
  } }), previewButton, previewStatus);
  const entries = project.scenes.flatMap(owner => owner.sources.map(source => ({ source, label: owner.name })))
    .filter(entry => !audio || audioOnly(entry.source)).sort((a, b) => (b.source.createdAt ?? 0) - (a.source.createdAt ?? 0));
  const catalog = sourceCatalog({ audio, glyphs, entries, paint: paintSourcePreview, choose(kind, mode, copy) {
    clearPreview();
    captureListVersion++;
    controls = undefined;
    seed = copy && structuredClone(copy);
    if (seed) Object.assign(seed, groupFields());
    draftId = id();
    desktopKind = mode;
    desktopChoice = undefined;
    thumbnail = undefined;
    $('dialog-error').hidden = true;
    $('dialog-submit').disabled = !kind;
    $('dialog-submit').textContent = copy ? kText('Добавить копию') : kText('Добавить');
    if (!kind) return;
    type.value = kind;
    const base = copy?.name ?? (mode === 'window' ? kText('Захват окна') : mode === 'screen' && kind === 'display' ? kText('Захват экрана') : types[kind]);
    title.value = base;
    for (let counter = 2; scene.sources.some(source => source.name === title.value); counter++)
      title.value = String(base).slice(0, 90) + ' ' + counter;
    visible.checked = true;
    buildDetails();
    previewButton.hidden = !needsConnection({ type: kind }) || assetType(kind);
    captureSection.hidden = !(window.kadrDesktop && displayType({ type: kind }));
    if (!captureSection.hidden) void loadCapture();
    if (assetType(kind)) {
      controls.file.addEventListener('change', () => {
        clearPreview();
        if (controls.file.files.length || seed?.assetId) startPreview();
      });
      if (seed?.assetId) startPreview();
    }
    if (kind === 'game') controls.gameMode.onchange = () => { if (window.kadrDesktop) void loadCapture(); };
    if (kind === 'chat') previewStatus.textContent = kText('Сообщения появятся после подключения канала Twitch.');
  } });
  details.addEventListener('input', event => {
    if (!(previewKey || previewTask) || event.target === controls.file) return;
    const keys = [controls.captureAudio, controls.gameMode, controls.gameTarget, controls.gameCursor, controls.widgetUrl, controls.widgetWidth, controls.widgetHeight,
      controls.widgetTransparent, controls.devices, controls.cameraSize, controls.cameraFps];
    if (keys.includes(event.target) || controls.obs?.element.contains(event.target)) clearPreview();
  });
  catalog.editor.append(previewPane, fields);
  let committed = false;
  openDialog(kText('Добавить источник'), [catalog.element], async () => {
    catalog.element.inert = true;
    try {
      await commit();
      committed = true;
    } finally { catalog.element.inert = false; }
  }, kText('Добавить'), true, () => {
    captureListVersion++;
    if (!committed) media.disconnect(draftId);
  });
  catalog.show();
  if (initialType) catalog.select(initialType);

}

function setupAudio() {
  if ($('dialog').open || $('settings-dialog').open) return;
  const choices = {};
  const channels = structuredClone(project.recording.defaultAudio);
  const picker = devicePicker(channels, choices, true);
  openDialog(kText('Настройка звука'), [
    element('p', 'settings-note', kText('Выберите устройства для всех сцен. КАДР запомнит их на этом компьютере. Изменить выбор можно в разделе «Настройки → Аудио».')),
    picker,
    element('p', 'settings-note', kText('Если у вас Bluetooth-наушники и отдельный микрофон, выберите их в разных строках.')),
  ], () => {
    audioDevices = saveDevices(choices);
    project.recording.defaultAudio = channels;
    save();
    refresh();
    void restoreSources();
  }, kText('Сохранить выбор'), false, () => {
    if (!audioDevices) message(kText('Звук ещё не настроен. Откройте настройки аудио или нажмите «Начать запись».'));
    setTimeout(() => {
      if (!$('dialog').open && !$('settings-dialog').open) void recoveryDialog(true).catch(error => message(error.message, true));
    }, 0);
  });
  picker.querySelector('select')?.focus();
}

function settings(startTab, focusedCanvasId = canvasId) {
  if (!audioDevices) return setupAudio();
  if (recorder.phase !== 'idle' || streamer.phase !== 'idle') return message(kText('Сначала завершите запись и трансляцию.'), true);
  const scene = selected();
  const stage = currentStage(scene);
  if ($('settings-dialog').open) return;
  if (window.kadrDesktop) {
    void window.kadrDesktop.hotkeys([]);
    $('settings-dialog').addEventListener('close', () => syncKeys(true), { once: true });
  }
  openSettings({ project, scene, stage, startTab, canvasId: focusedCanvasId, registerKeys, actions: hotkeyActions(), previewTheme: showTheme, startupDevices, quick: { ...quickStart }, editBroadcast: editTwitchBroadcast,
    canReload:()=>recorder.phase==='idle' && streamer.phase==='idle' && !preparingOutput.size &&
      !savingReplays && !recovering && !archiving && !replayBuffer.active && !outputs.camera && !outputs.projector,
    devices: structuredClone(audioDevices), defaultAudioStatus: id => defaultAudio.status(id), apply(recording, video, streaming, auto, quick, devices) {
    if (window.kadrDesktop) audioDevices = saveDevices(devices);
    setQuickStart('record', quick.record);
    setQuickStart('live', quick.live);
    if (startupDevices !== auto) {
      localStorage.setItem(startupKey, auto ? 'yes' : 'no');
      startupDevices = auto;
      monitoring.clear();
    }
    for (const source of recording.defaultAudio) if (!source.visible) monitoring.delete(source.id);
    layerHistory.clear();
    collectLayers();
    scene.outputs = readSceneCanvases(recording.outputs, scene.id);
    scene.presets = recording.presets;
    const existing = new Set(scene.outputs.map(output => output.id));
    for (const item of scene.stages) item.canvasIds = item.canvasIds.filter(id => existing.has(id));
    stage.canvasIds = scene.outputs.filter(output => output.enabled).map(output => output.id);
    project.recording = sharedRecordingSettings(recording);
    project.settings = video;
    project.streaming = streaming;
    void broadcastDock.sync();
    void streamChat.sync({ refresh: true });
    updateCanvasComposition();
    configureCanvas();
    save();
    refresh();
    updateRecordControls();
    updateStreamControls();
    showLoad();
    pollLoad();
  } });
}

function updateSettingsAccess() {
  syncQuickSize();
  const busy = recorder.phase !== 'idle' || streamer.phase !== 'idle';
  for (const button of document.querySelectorAll('.controls :is(#parallel-settings, [data-action=settings])')) {
    button.disabled = busy;
    button.title = busy ? kText('Доступно после завершения записи и трансляции') : button.textContent;
  }
}

function updateStreamControls() {
  if (['idle','stopping','retrying'].includes(streamer.phase)) recorder.releaseWarm();
  updateStudio();
  if (streamer.phase === 'idle' && !preparingOutput.has('live')) releaseDevices('live');
  updateSettingsAccess();
  const button = $('stream');
  const state = $('stream-state');
  const { phase, stats } = streamer;
  button.dataset.phase = phase;
  button.disabled = phase === 'stopping' || preparingOutput.has('live');
  button.title = phase === 'live' && streamer.job?.delay ? kText('ПКМ — остановить сразу или отправить остаток буфера') : '';
  button.textContent = { idle: kText('Начать трансляцию'), connecting: kText('Отменить подключение'), live: kText('Завершить трансляцию'),
    buffering: kText('Отменить запуск эфира'), retrying: kText('Отменить переподключение'), stopping: kText('Завершаю эфир…') }[phase];
  state.hidden = phase === 'idle';
  const platform = streamPlatforms[project.streaming.provider].label + (streamer.job?.archive ? ' · VOD' : '');
  const details = stats ? [platform, stats.outMs > 0 && kFmt`${Math.floor(stats.outMs / 1000)} с`, stats.encoder==='gpu_h264' ? 'GPU · H.264' : streamEncoders[stats.encoder], stats.kbps && kFmt`${stats.kbps} кбит/с`,
    stats.speed && stats.speed < .85 && kText('Кодирование отстаёт')].filter(Boolean).join(' · ') : platform;
  state.textContent = phase === 'live' && streamer.job?.missedPolls ? kText('Проверяю состояние эфира…')
    : phase === 'live' ? kFmt`В эфире · ${details}`
    : phase === 'retrying' ? kFmt`Обрыв связи · попытка ${streamer.retry.attempt}/${streamer.retry.limit} через ${streamer.retry.seconds} с`
    : phase === 'buffering' ? kFmt`Буфер задержки · ${Math.ceil((stats?.bufferMs ?? (streamer.job?.delay ?? 0) * 1000) / 1000)} с`
      : phase === 'connecting' ? kFmt`Подключение · ${platform}` : phase === 'stopping'
        ? streamer.job?.delay && streamer.job.draining ? kText('Отправляю остаток буфера') : kText('Закрываю соединение') : '';
  state.title = streamer.retry?.reason ?? state.textContent;
  if (phase === 'idle') button.prepend(symbol('broadcast'));
  button.setAttribute('aria-label', button.textContent);
  scheduleFrames();
  showLoad();
}

bindContextMenu($('stream'), $('stream'), point => {
  if (streamer.phase !== 'live') return;
  delete $('popup').dataset.menu;
  const stop = immediate => {
    if (streamer.phase === 'live') return streamer.stop('', immediate);
  };
  openPopup([
    [streamer.job.delay ? kText('Завершить с задержкой') : kText('Завершить трансляцию'), () => stop(false)],
    [kText('Остановить сразу · сбросить буфер'), () => stop(true), false, '', 'danger'],
  ], $('stream'), point);
});

// Only the two local buttons can skip a confirmation. Remote and hotkey calls keep the dialog.
async function outputButton(kind, action, output) {
  if (preparingOutput.has(kind) || (kind === 'record' && choosingFolder)) return;
  if (output.phase !== 'idle' || !quickStart[kind]) return action();
  const button = $(kind === 'live' ? 'stream' : 'record');
  preparingOutput.add(kind);
  if (kind === 'record') syncRecordFolder();
  syncQuickSize();
  button.disabled = true;
  const caption = button.textContent;
  button.textContent = kText('Подготовка…');
  try {
    await action(true);
  } catch (error) {
    if (output.phase === 'idle') releaseDevices(kind);
    throw error;
  } finally {
    preparingOutput.delete(kind);
    if (kind === 'record') syncRecordFolder();
    syncQuickSize();
    if (output.phase === 'idle') {
      button.textContent = caption;
      if (kind === 'live') button.prepend(symbol('broadcast'));
      button.disabled = kind === 'record' && !stageCanvases(selected()).length;
    } else if (kind === 'live') updateStreamControls();
    else updateRecordControls();
  }
}

function missingAudio(sources) {
  return sources.filter(source => source.visible && canCarryAudio(source) && !source.muted && source.volume !== 0 &&
    channelIssue(source, media.resources.get(source.id), defaultAudio.status(source.id)));
}

async function stream(direct = false) {
  if (!audioDevices) return setupAudio();
  if (!direct && preparingOutput.has('live')) return;
  if (streamer.phase !== 'idle') return streamer.stop();
  if (streamer.phase !== 'idle' || $('dialog').open || $('settings-dialog').open) return;
  const { provider, profiles } = project.streaming;
  const profile = profiles[provider];
  const address = streamEndpoint(profile);
  const platform = streamPlatforms[provider];
  if (!address) return settings('stream');
  const config = { provider, profile, vod: provider === 'twitch' && project.twitchVod === true };
  const originalProgram = program();
  const result = await recordingApi('live/credentials', { json: config });
  if (!result.saved) {
    if (recorder.phase === 'idle') return settings('stream');
    return message(profile.auth === 'account' ? kText('Привяжите Twitch в настройках перед записью.')
      : kText('Ключ трансляции не настроен. Его можно добавить в настройках перед записью.'), true);
  }
  if (streamer.phase !== 'idle' || $('dialog').open || $('settings-dialog').open) return;
  const note = audioSyncNotice(profile.audioRate, platform.audio);
  const warnings = [];
  if (direct) {
    await requestDevices('live', liveInputs());
    if (program() !== originalProgram || project.streaming.profiles[provider] !== profile ||
        $('dialog').open || $('settings-dialog').open) throw Error(kText('Программа или настройки изменились. Повторите запуск эфира.'));
    const unavailable = missingAudio(liveInputs());
    if (!unavailable.length) return launch();
    warnings.push(element('p', 'take-warning', kText('Недоступны каналы звука · ') + unavailable.map(source => source.name).join(', ')));
  }
  const quick = input('checkbox', quickStart.live);
  openDialog(kText('Начать трансляцию'), [
    ...warnings,
    element('strong', '', `${platform.label} · ${new URL(address).host}`),
    ...(result.login ? [element('p', 'settings-note', kFmt`Канал @${result.login}`)] : []),
    element('p', '', kFmt`${profile.width} × ${profile.height} · ${profile.fps} FPS · ${profile.bitrate} кбит/с · AAC ${profile.audioRate} кбит/с`),
    element('p', 'settings-note', kText('Программа «') + program().name + kText('» · звук по маршрутам микшера') +
      (config.vod ? kText(' · отдельная дорожка архива Twitch (β)') : '')),
    ...missingAudio(liveInputs()).filter(s => !direct && defaultAudio.status(s.id)?.phase === 'offline').map(s =>
      element('p', 'take-warning', kText('Недоступен канал «') + s.name + '»')),
    ...(profile.delay ? [element('p', 'settings-note', kFmt`Задержка эфира · ${profile.delay} с`)] : []),
    ...(profile.reconnect ? [element('p', 'settings-note', kFmt`При обрыве КАДР повторит подключение до ${profile.reconnect} раз с интервалом ${profile.retrySeconds} с.`)] : []),
    ...(address.startsWith('rtmp:') ? [element('p', 'rate-notice load', kText('Этот сервер принимает RTMP без шифрования.'))]: []),
    ...(note ? [element('p', 'rate-notice load', note)] : []),
    field(kText('В следующий раз выходить в эфир одной кнопкой без подтверждения'), quick),
  ], async () => {
    await requestDevices('live', liveInputs());
    launch();
    setQuickStart('live', quick.checked);
  }, kText('Начать трансляцию'), false, () => { if (streamer.phase === 'idle') releaseDevices('live'); });

  function launch() {
    try { assertConnected(liveInputs()); }
    catch (error) { releaseDevices('live'); throw error; }
    drawProgram();
    const composition = document.createElement('canvas');
    composition.width = programContent.width;
    composition.height = programContent.height;
    const content = composition.getContext('2d', { alpha: false });
    void streamer.start(config, media, () => programAudioSources().filter(s => s.sendLive !== false), context => {
      const scene = program();
      const main = mainCanvas(scene);
      const { width, height } = context.canvas;
      const ratio = Math.min(width / programContent.width, height / programContent.height);
      const w = programContent.width * ratio;
      const h = programContent.height * ratio;
      if (width===programContent.width && height===programContent.height) {
        copyProgram(context,main.background);
        if (!programTransition) paintCanvasDrawings(context,[scene],main.recordDrawings);
        return;
      }
      copyProgram(content, main.background);
      if (!programTransition) paintCanvasDrawings(content, [scene], main.recordDrawings);
      context.fillStyle = '#000';
      context.fillRect(0, 0, width, height);
      context.drawImage(composition, (width - w) / 2, (height - h) / 2, w, h);
    }, 0, () => programAudioSources().filter(s => s.sendVod !== false), () => {
      const scene=program();
      if (studio || programTransition || drag || drawing.moving || mainCanvas(scene).recordDrawings ||
          scene.drawings?.some(layer=>layer.visible && layer.strokes.length) ||
          programContent.width!==profile.width || programContent.height!==profile.height) return;
      return fullFrameInput(scene.sources,media.resources,profile.width,profile.height);
      }, () => {
        if (!project.recording.prewarm || recorder.phase!=='idle') return;
        const scene=selected(), stage=currentStage(scene);
        if (stageCanvases(scene,stage).some(item=>encodingFor(item,project.recording).encoder==='gpu_h264'))
          return recorder.prime(prepareStageRecording(scene,stage));
      });
  }
}

function updateRecordControls() {
  window.kadrDesktop?.qtRecordingState?.(recorder.phase==='paused'?2:recorder.phase==='recording'?1:0);
  updateStudio();
  syncClock();
  if (recorder.phase === 'idle' && !preparingOutput.has('record')) releaseDevices('record');
  updateSettingsAccess();
  const active = ['recording', 'paused'].includes(recorder.phase);
  const button = $('record');
  syncRecordFolder();
  const count = stageCanvases(selected()).length;
  button.disabled = preparingOutput.has('record') || ['starting', 'saving'].includes(recorder.phase) || (recorder.phase === 'idle' && !count);
  button.title = count ? '' : kText('Включите хотя бы один холст на этом этапе.');
  button.classList.toggle('recording', active);
  button.textContent = active ? kText('Остановить запись') : { starting: kText('Подготовка…'), saving: kText('Сохранение…'), idle: count > 1 ? kFmt`Начать запись (${count})` : kText('Начать запись') }[recorder.phase];
  button.setAttribute('aria-label', button.textContent);
  $('pause').hidden = !active;
  $('pause').disabled = recorder.switching;
  $('pause').textContent = recorder.phase === 'paused' ? kText('Продолжить запись') : kText('Приостановить запись');
  $('pause').title = $('pause').textContent;
  $('pause').setAttribute('aria-label', $('pause').textContent);
  $('pause').prepend(symbol(recorder.phase === 'paused' ? 'media' : 'pause'));
  $('clock').dataset.phase = recorder.phase;
  if (active) $('take-links').hidden = true;
  $('record-light').className = active ? (recorder.phase === 'paused' ? 'paused' : 'live') : '';
  $('capture-state').textContent = recorder.switching && active ? kText('Смена этапа…')
    : { idle: kText('Готово'), starting: kText('Подготовка'), recording: kText('Идёт запись'), paused: kText('На паузе'), saving: kText('Сохранение') }[recorder.phase];
  $('capture-state').dataset.phase = recorder.phase;
  refreshStages();
  refreshCanvasTabs();
  $('scene-tools').children[0].disabled = recorder.phase !== 'idle';
  $('scene-tools').children[1].disabled = project.scenes.length === 1 || recorder.phase !== 'idle';
  $('scene-tools').children[2].disabled = recorder.phase !== 'idle';
  refreshSourceTools();
  scheduleFrames();
  showLoad();
}

function allSources() { return project.scenes.flatMap(scene => scene.sources); }

function assertConnected(sources) {
  const stopped = sources.find(source => !source.global && source.visible && !(source.type === 'microphone' && source.muted) &&
    (liveType(source) || assetType(source.type) || externalVideo(source)) && !media.resources.has(source.id));
  if (stopped) throw Error(kFmt`Перед записью подключите «${stopped.name}» в списке источников.`);
}

function recordedScene(scene, item) {
  return studio && item === mainCanvas(scene) ? program() : scene;
}

function audioRoutes(scene, item, mode = item.audioMode) {
  if (mode === 'mix') {
    const resolveSources = () => (item.kind === 'program' ? programAudioSources(recordedScene(scene, item)) : outputScene(item).sources).filter(canCarryAudio);
    return item.kind === 'program' || resolveSources().length ? [{ name: kText('Общий звук'), resolveSources }] : [];
  }
  if (mode !== 'tracks') return [];
  const catalog = new Map([...project.recording.defaultAudio, ...allSources()].filter(canCarryAudio).map(source => [source.id, source]));
  return item.tracks.map(track => ({
    name: track.name, expected: track.sourceIds.length,
    resolveSources: () => track.sourceIds.map(id => catalog.get(id)).filter(Boolean),
  }));
}

function checkAudio(scene, stage, compact = false, preparing = false) {
  const panel = element('div', 'take-audio');
  const entries = [];
  const counts = [];
  let risk = false;
  let affectedId;
  for (const item of stageCanvases(scene, stage)) {
    const tracks = audioRoutes(scene, item);
    counts.push(tracks.length);
    const entry = element('div', 'take-channels');
    const count = tracks.length;
    const audio = count ? count + ' ' + (count === 1 ? kText('дорожка') : count < 5 ? kText('дорожки') : kText('дорожек')) : kText('Без звука');
    entry.append(element('strong', '', compact ? audio : item.name + ' · ' + audio));
    if (item.removedAudio) {
      affectedId ??= item.id;
      entry.append(element('div', 'take-warning', kText('После удаления источника убраны пустые аудиодорожки.')));
      risk = true;
    }
    for (const [index, track] of tracks.entries()) {
      const sources = track.resolveSources();
      if (possibleEcho(sources)) entry.append(element('div', 'take-warning', kText('Дорожка ') + (index + 1) + kText(' · приложение может дублироваться в системном звуке.')));
      const issues = sources.map(source => {
        const owner = item.audioMode === 'mix' && item.kind === 'layers'
          ? scene.sources.find(original => original.id === source.id) ?? source : source;
        return channelIssue(owner, media.resources.get(owner.id), defaultAudio.status(owner.id));
      });
      const silent = issues.every(Boolean) && !(preparing && (issues.includes(kText('подключается')) || sources.some(connectingSource)));
      const labels = sources.map((s, i) => s.name + (issues[i] ? ' (' + issues[i] + ')' : ''));
      const label = (index + 1) + '. ' + track.name + ' · ' + (labels.join(', ') || kText('Нет активных источников'));
      entry.append(element('div', silent || issues.some(Boolean) ? 'take-warning' : '', label));
      if (silent) {
        affectedId ??= item.id;
        risk = true;
        entry.append(element('strong', 'take-warning', kText('На этой дорожке возможна тишина.')));
      }
    }
    entries.push(entry);
  }
  panel.replaceChildren(...entries);
  return { panel, risk, counts, affectedId };
}

function recordingPlans(scene, stage) {
  const configuration = project.recording;
  const dimensions = project.settings;
  const compositor = configuration.d3d11 && window.kadrDesktop
    ? new D3DCompositor(dimensions.outputWidth,dimensions.outputHeight) : null;
  const outputs = stageCanvases(scene, stage);
  if (!outputs.length) throw Error(kFmt`Включите хотя бы один холст на этапе «${stage.name}».`);
  return outputs.map((item, index) => {
    const title = name(item.name, kFmt`Запись ${index + 1}`);
    const selectedIds = new Set(item.sourceIds);
    const composition = () => {
      if (!batch) return outputScene(item);
      const layouts=batch.layouts??=new Map();
      if (!layouts.has(item)) layouts.set(item,outputScene(item));
      return layouts.get(item);
    };
    const groupSources = () => composition().sources;
    const videoSources = item.kind === 'program' ? () => recordedScene(scene, item).sources : groupSources;
    const sources = videoSources();
    if (item.kind === 'layers' && (sources.length !== selectedIds.size || (!sources.length && item.background === defaultBackground && !item.recordDrawings))) {
      throw Error(kFmt`Для «${title}» выберите видеослои, цвет подложки или включите «Рисунки в запись».`);
    }
    assertConnected(sources.filter(source => !audioOnly(source)));
    const tracks = audioRoutes(scene, item);
    if (item.audioMode === 'tracks' && (!tracks.length || tracks.some(track => !track.expected || track.resolveSources().length !== track.expected))) {
      throw Error(kFmt`Проверьте источники звука «${title}».`);
    }
    const details = { name: title, format: item.format || configuration.format, tracks, encoding:encodingFor(item,configuration) };
    const canvas = document.createElement('canvas');
    canvas.width = dimensions.outputWidth;
    canvas.height = dimensions.outputHeight;
    const context = canvas.getContext('2d', { alpha: false });
    let paintedRevision;
    function render(reuseStatic = false) {
      const reusable = reuseStatic && !studio && item.kind === 'program' && !recordingTransition &&
        !programTransition && !drawing.moving && !liveScene(scene);
      if (reusable && paintedRevision === editRevision) return;
      paintedRevision = undefined;
      if (studio && item === mainCanvas(scene)) {
        const shown = program();
        copyProgram(context, mainCanvas(shown).background);
        if (!programTransition && item.recordDrawings) paintCanvasDrawings(context, [shown], true);
        return;
      }
      let animating;
      if (item.kind === 'program' && recordingTransition?.to === scene) {
        animating = renderSceneTransition(context, scene, item.background, recordingTransition);
        if (!animating) recordingTransition = undefined;
      } else if (item.kind==='program' && renderedProgram===scene && item.background===mainCanvas(scene).background &&
          canvas.width===programContent.width && canvas.height===programContent.height) {
        copyProgram(context,item.background);
      } else drawCanvasVideo(context, item, item.kind==='layers' ? composition() : undefined);
      if (!animating && item.recordDrawings) paintCanvasDrawings(context, outputDrawingOwners(item), true);
      if (reusable) paintedRevision = editRevision;
    }
    const renderGpu = () => render(true);
    return { ...details, canvas, render, compositor, videoSources,
      videoKey:()=>canvasVideoKey(item,studio), inputFrame() {
      if (studio || recordingTransition || programTransition || drag || item.recordDrawings) return;
      return fullFrameInput(videoSources(),media.resources,canvas.width,canvas.height);
    }, gpuFrame(timing) {
      if (!compositor || studio || recordingTransition || programTransition || drag) return null;
      if (item.recordDrawings && (drawing.moving || drawingOrigins.size ||
          outputDrawingOwners(item).some(owner=>owner.drawings?.some(layer=>layer.visible && layer.strokes.length)))) return null;
      const full = item.kind === 'program';
      const sample = compositor.frame(full ? scene : composition(),item.background,media.resources,timing,full);
      // The rates tooltip counts ticks with new pixels, including ticks
      // whose editor preview is static while another canvas has live video.
      if (sample) scenePasses++;
      return sample;
    }, gpuSurface() {
      if (studio || recordingTransition || programTransition) {
        render();
        return canvas;
      }
      // The preview has already composited this exact program. Snapshot
      // its clean backing store before the next tick, never the editor UI.
      if (item.kind==='program' && !item.recordDrawings && renderedProgram===scene &&
          item.background===mainCanvas(scene).background && canvas.width===programContent.width &&
          canvas.height===programContent.height) return programContent;
      if (item.kind==='layers' && !item.recordDrawings)
        return layeredSurface(scene,item,groupSources(),canvas,renderGpu,(base,sources)=>{
          scenePasses++;
          renderScene(context,{sources},media.resources,item.background,chatOverlay,base);
        });
      return programSurface(scene, item, canvas, renderGpu);
    } };
  });
}

function prepareStageRecording(scene, stage) {
  const plans = recordingPlans(scene, stage);
  const rates = bitratePlan(project.settings, project.recording, plans.map(plan => plan.tracks.length),plans);
  return {
    plans, details: { scene: { id: scene.id, name: scene.name }, stage: stage.name },
    bytesPerSecond: rates.total * 125,
    risk: rates.notices.find(notice => notice.level === 'load')?.text ?? '',
    settings: { ...project.settings, ...project.recording, fps: rates.limit, bitrate: rates.videoRate, audioRate: rates.audioRate },
  };
}

function syncRecordFolder() {
  const button = $('record-folder');
  if (!button.firstChild) button.append(symbol('folder'));
  button.hidden = recorder.phase !== 'idle';
  button.disabled = choosingFolder || preparingOutput.has('record');
  button.title = [kText('Выбрать папку'), project.recording.directory].filter(Boolean).join('\n');
}

function validateRecordFolder(folder) {
  if (folder.length > 1000 || !/^[A-Z]:[\\/]/i.test(folder) || /[:*?"<>|]/.test(folder.slice(2))) {
    throw Error(kText('Укажите полный путь к локальной папке, например D:\\Видео.'));
  }
}

async function chooseRecordFolder() {
  if (choosingFolder || preparingOutput.has('record') || recorder.phase !== 'idle') return;
  const recording = project.recording;
  const apply = folder => {
    if (!folder || project.recording !== recording || recorder.phase !== 'idle') return;
    validateRecordFolder(folder);
    const previous = recording.directory;
    recording.directory = folder;
    if (save()) message(kText('Папка сохранения') + ' · ' + folder);
    else recording.directory = previous;
    syncRecordFolder();
  };
  if (!window.kadrDesktop) {
    const directory = input('text', recording.directory);
    directory.required = true;
    directory.maxLength = 1000;
    openDialog(kText('Папка записи'), recordingFolderField(directory),
      () => apply(directory.value.trim()), kText('Выбрать папку'));
    return;
  }
  choosingFolder = true;
  syncRecordFolder();
  try {
    apply(await window.kadrDesktop.selectDirectory(recording.directory));
  } finally {
    choosingFolder = false;
    syncRecordFolder();
    $('record-folder').focus();
  }
}

function recordingFolderField(directory) {
  const path = element('div', 'record-directory');
  const browse = element('button', '', kText('Обзор…'));
  browse.type = 'button';
  path.append(field(kText('Папка сохранения'), directory), browse);
  if (window.kadrDesktop) {
    browse.onclick = async () => {
      browse.disabled = true;
      try {
        const selectedDirectory = await window.kadrDesktop.selectDirectory(directory.value.trim());
        if (selectedDirectory) {
          directory.value = selectedDirectory;
          directory.dispatchEvent(new Event('input'));
        }
      } catch (error) { message(error.message, true); }
      finally { browse.disabled = false; }
    };
    return [path];
  }
  const browser = element('section', 'record-folder-browser');
  browser.id = 'record-folder-browser';
  browser.setAttribute('aria-label', kText('Просмотр папок'));
  browse.setAttribute('aria-controls', browser.id);
  const setOpen = open => {
    browser.hidden = !open;
    browse.setAttribute('aria-expanded', open);
  };
  setOpen(false);

  const control = (label, click) => {
    const button = element('button', '', label);
    button.type = 'button';
    button.onclick = click;
    return button;
  };

  async function openFolder(value) {
    browse.disabled = true;
    setOpen(true);
    browser.replaceChildren(element('p', 'settings-note', kText('Загружаю папки…')));
    try {
      const listing = await recordingApi('directories', { json: { directory: value } });
      if (!browser.isConnected) return;
      const current = element('p', 'record-folder-path', listing.directory);
      current.title = listing.directory;
      const controls = element('div', 'record-folder-controls');
      const up = control(kText('Вверх'), () => openFolder(listing.parent));
      up.disabled = !listing.parent;
      const pick = control(kText('Выбрать эту папку'), () => {
        directory.value = listing.directory;
        directory.dispatchEvent(new Event('input'));
        setOpen(false);
        directory.focus();
      });
      controls.append(up, pick);
      const folders = element('div', 'record-folder-list');
      folders.append(...listing.folders.map(folder => control(folder.name, () => openFolder(folder.path))));
      if (!listing.folders.length) folders.append(element('p', 'settings-note', kText('Вложенных папок нет.')));
      browser.replaceChildren(current, controls, folders);
      up.focus();
      if (up.disabled) pick.focus();
    } catch (error) {
      if (browser.isConnected) browser.replaceChildren(element('p', 'record-folder-error', error.message));
    } finally {
      browse.disabled = false;
    }
  }

  browse.onclick = () => {
    if (browser.hidden) void openFolder(directory.value.trim());
    else setOpen(false);
  };
  return [path, browser];
}

async function record(direct = false) {
  if (choosingFolder) return;
  if (!audioDevices) return setupAudio();
  if (!direct && preparingOutput.has('record')) return;
  if (['recording', 'paused'].includes(recorder.phase)) return recorder.stop();
  if (recorder.phase !== 'idle' || $('dialog').open || $('settings-dialog').open) return;
  const scene = selected();
  const stage = currentStage(scene);
  const canvases = stageCanvases(scene, stage);
  if (!canvases.length) return message(kFmt`Включите хотя бы один холст на этапе «${stage.name}».`, true);
  let connecting = true;
  const inputs = stageInputs(scene, stage);
  const preparing = requestDevices('record', inputs).finally(() => { connecting = false; });
  const folder = project.recording.directory;
  if (direct && /^[A-Z]:[\\/]/i.test(folder) && !/[:*?"<>|]/.test(folder.slice(2))) {
    const [disk] = await Promise.all([recordingApi('space', { json: { directory: folder } }).catch(() => null), preparing]);
    if (selected() !== scene || currentStage(scene) !== stage || $('dialog').open || $('settings-dialog').open ||
        project.recording.directory !== folder) throw Error(kText('Условия записи изменились. Повторите запуск записи.'));
    const check = checkAudio(scene, stage);
    const rate = bitratePlan(project.settings, project.recording, check.counts,canvases).total * 125;
    if (disk && disk.free - disk.pending >= rate * 2 * 900 && !check.risk && !missingAudio(inputs).length) {
      return launch(folder);
    }
  }
  const directory = input('text', project.recording.directory);
  directory.id = 'record-directory';
  directory.required = true;
  directory.maxLength = 1000;
  const summary = element('div', 'record-start-summary');
  const outputs = element('ul', 'record-start-canvases take-audio');
  for (const canvas of canvases) {
    const format = formats[canvas.format || project.recording.format].label.split(' (')[0];
    const row = element('li');
    const isMain = canvas === mainCanvas(scene);
    const title = element('div', '', isMain ? kText('Основной') : canvas.name);
    title.append(element('small','record-start-format',encodingLabel(encodingFor(canvas,project.recording))));
    if (studio && isMain) title.append(element('small', 'record-start-format', kText('Программа · ') + program().name));
    if (isMain && canvas.name !== kText('Основной')) title.append(element('small', 'record-start-format', kFmt`Имя файла · ${canvas.name}`));
    row.append(title, element('span', 'record-start-format', format));
    outputs.append(row);
  }
  const fps = captureFps(project.settings, canvases.length,canvases,project.recording);
  const mode = `${project.settings.outputWidth} × ${project.settings.outputHeight} · ${fps} FPS`;
  summary.append(element('strong', 'record-start-path', `${scene.name} / ${stage.name}`),
    element('div', 'record-start-label', mode + (fps < project.settings.fps ? kText(' · ограничение захвата') : '')), outputs);
  const review = checkAudio(scene, stage, true, connecting);
  function displayAudio(panel) {
    [...panel.children].forEach((entry, index) => {
      const row = outputs.children[index];
      row.querySelector('.take-channels')?.remove();
      row.append(entry);
    });
  }
  let audioState = review.panel.textContent;
  displayAudio(review.panel);
  const consent = input('checkbox', false);
  consent.id = 'accept-audio-risk';
  const approval = field(kText('Продолжить с текущим звуком, даже если дорожка пустая'), consent);
  approval.hidden = !review.risk;
  const configure = element('button', '', kText('Настроить звук…'));
  configure.type = 'button';
  configure.disabled = streamer.phase !== 'idle';
  configure.onclick = () => { closeDialog(); settings('parallel', checkAudio(scene, stage).affectedId ?? canvases[0].id); };
  const space = element('div', 'settings-note');
  const rates = bitratePlan(project.settings, project.recording, review.counts,canvases);
  const perHour = rates.total * 3600 / 8_000_000;
  let spaceTimer;
  function checkSpace() {
    clearTimeout(spaceTimer);
    const folder = directory.value.trim();
    directory.title = folder;
    if (document.activeElement !== directory) requestAnimationFrame(() => { directory.scrollLeft = directory.scrollWidth; });
    space.textContent = '';
    if (!folder) return;
    spaceTimer = setTimeout(async () => {
      try {
        const { free } = await recordingApi('space', { json: { directory: folder } });
        if (directory.value.trim() !== folder) return;
        const gb = free / 1e9;
        const minutes = Math.floor(gb * 30 / perHour);
        space.className = minutes < 15 ? 'take-warning' : 'settings-note';
        const time = minutes < 60 ? minutes + kText(' мин') : Math.floor(minutes / 60) + kText(' ч ') + minutes % 60 + kText(' мин');
        const format = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 1 });
        space.textContent = kFmt`Свободно ${format.format(gb)} ГБ · около ${format.format(perHour)} ГБ/ч · с запасом на сборку ≈ ${time}`;
      } catch { if (folder === directory.value.trim()) space.textContent = kText('Не удалось оценить свободное место.'); }
    }, 200);
  }
  directory.oninput = checkSpace;
  checkSpace();
  function refreshAudio() {
    const next = checkAudio(scene, stage, true, connecting);
    if (audioState !== next.panel.textContent) {
      audioState = next.panel.textContent;
      displayAudio(next.panel);
      consent.checked = false;
    }
    approval.hidden = !next.risk;
    return next.risk;
  }
  const audioTimer = setInterval(refreshAudio, 700);
  const quick = input('checkbox', quickStart.record);
  openDialog(kText('Проверка перед записью'), [summary, configure, approval, ...recordingFolderField(directory), space,
    field(kText('В следующий раз сразу записывать в эту папку'), quick),
    element('p', 'settings-note', kText('В выбранной папке появится отдельная папка сеанса.'))], async () => {
    await preparing;
    const folder = directory.value.trim();
    validateRecordFolder(folder);
    if (refreshAudio() && !consent.checked) throw Error(kText('Проверьте звук или подтвердите запись с текущими назначениями.'));
    launch(folder);
    setQuickStart('record', quick.checked);
  }, kText('Начать запись'), false, () => {
    clearInterval(audioTimer);
    clearTimeout(spaceTimer);
    if (recorder.phase === 'idle') releaseDevices('record');
  });
  engineConfig().then(config => { if (directory.isConnected && !directory.value) { directory.value = config.directory; checkSpace(); } })
    .catch(error => { if (directory.isConnected) directory.placeholder = error.message; });

  function launch(folder) {
    const prepared = prepareStageRecording(scene, stage);
    project.recording.directory = prepared.settings.directory = folder;
    save();
    if (programId !== scene.id && !studio) change(scene.id);
    startRecording(prepared).catch(error => message(error.message, true));
  }
}

async function startRecording(prepared) {
  recordingTransition = undefined;
  captureRisk = prepared.risk;
  recordingRate = prepared.bytesPerSecond;
  let watching = true;
  const checkDisk = async () => {
    try {
      const { free, pending } = await recordingApi('space', { json: { directory: prepared.settings.directory } });
      if (!watching || recorder.phase === 'idle') return;
      const seconds = (free - pending) / (recordingRate * 2);
      diskWarning = seconds < 300 ? (seconds < 60 ? kText('Мало места · завершите запись') : kText('Мало места · осталось около ') + Math.floor(seconds / 60) + kText(' мин')) : '';
      showLoad();
    } catch { /* The next check retries if the drive was temporarily unavailable. */ }
  };
  const diskTimer = setInterval(checkDisk, 10000);
  drawingOrigins.add(drawingOwner());
  if (project.scenes.some(scene => scene === lastDrawingOwner || scene.outputs.includes(lastDrawingOwner))) drawingOrigins.add(lastDrawingOwner);
  message('');
  let result;
  try {
    void checkDisk();
    result = await recorder.start(prepared.plans, media, prepared.settings, prepared.details);
  } finally {
    watching = false;
    clearInterval(diskTimer);
    diskWarning = '';
    showLoad();
    drawingOrigins.clear();
  }
  lastTake = result;
  const saved = result.results.filter(file => !file.error).length;
  const failed = result.results.length - saved;
  const text = failed ? kFmt`Сохранено ${saved} из ${result.results.length} · Ошибка записи`
    : saved === 1 ? kFmt`Запись сохранена: ${result.results[0].name}` : kFmt`Сохранено файлов: ${saved}`;
  const warnings = result.results.reduce((count, file) => count + (file.sync?.warnings.length ?? 0), 0);
  const status = warnings ? kFmt`Есть предупреждения · ${text}` : text;
  message(result.error ? `${status} ${result.error}` : status, Boolean(failed || result.error || warnings));
  $('take-links').hidden = false;
  $('take-folder').hidden = !window.kadrDesktop || !result.directory || !saved;
  $('take-folder').title = result.directory ?? '';
  if (result.directory) $('status').title += '\n' + result.directory;
}

function recoveryDialog(automatic = false) {
  return showRecovery({ automatic, openDialog, message, directory: project.recording.directory,
    idle: () => recorder.phase === 'idle' && streamer.phase === 'idle' });
}

function recordingResult() {
  if (!lastTake) return message(kText('В этом сеансе ещё не было записей.'));
  const fields = lastTake.results.map(file => {
    const line = element('div', 'field');
    const report = [...diagnosticLines(file.stats, file.sync), ...(file.sync?.warnings ?? []).map(diagnosticWarning)];
    const detail = file.error ? kFmt`${file.error}\nПромежуточные данные: ${file.scratch}` : [file.path, ...report].join('\n');
    const value = element('textarea');
    value.value = detail;
    value.readOnly = true;
    value.rows = file.error ? 4 : Math.min(9, 2 + report.length);
    const title = [file.index ? String(file.index).padStart(3, '0') : '', file.scene, file.stage, file.name].filter(Boolean).join(' · ');
    value.setAttribute('aria-label', title);
    line.append(element('strong', '', title), value);
    return line;
  });
  if (window.kadrDesktop && lastTake.directory) fields.push(folderButton(lastTake.directory));
  openDialog(kText('Последняя запись'), fields, () => {}, kText('Закрыть'));
}

function showRates() {
  const rates = counters.read(performance.now());
  const games=allSources().filter(source=>source.type==='game' && source.gameMode==='direct')
    .map(source=>{
      const resource=media.resources.get(source.id);
      if (!resource || resource.gameFps==null) return;
      const rate=performance.now()-resource.lastGameFrame>1500 ? 0 : resource.gameFps;
      return [source.name,resource.texture?'D3D11':'JPEG',rate.toFixed(1)+' FPS'].join(' · ');
    });
  const live=streamer.job?.gpu;
  const encoders=recorder.encoders();
  const title = [fpsHint,
    recorder.readyEncoders>0 && kText('Подготовлено кодировщиков')+' · '+recorder.readyEncoders,
    encoders.some(item=>item.shared) && kText('Кодировщиков на запись')+' · '+encoders.filter(item=>!item.shared).length+' / '+encoders.length,
    kFmt`Обновлений предпросмотра в секунду · ${rates.preview}`,
    kFmt`Кадров с новой отрисовкой в секунду · ${rates.composition}`,
    recorder.phase==='recording' && recorder.loopFps !== null &&
      kFmt`Циклов записи в секунду · ${recorder.loopFps.toFixed(1)}`,
    ...recorder.inputRates().map(({name,fps})=>kText('Источник')+' · '+name+' · '+fps.toFixed(1)+' FPS'),
    ...games,
    live && kText('Эфир')+' · GPU H.264 · '+live.renderer+kText(' · кадров ')+live.frames+kText(' · пропущено ')+live.dropped,
    ...encoders.filter(item=>item.rate!=null).map(item=>item.name+' · '+item.rate.toFixed(1)+' FPS'+
      kText(' · пропущено ')+item.dropped+kText(' · повторено кадров ')+item.repeated),
    kText('Статичный кадр можно записывать без повторной отрисовки.'),
  ].filter(Boolean).join('\n');
  if ($('fps').title !== title) $('fps').title = title;
}
$('fps').addEventListener('pointerenter',showRates);

function showLoad() {
  if (!editorVisible) return;
  showRates();
  const encoders = recorder.encoders();
  const badge = $('record-encoder');
  if (badge.hidden !== !encoders.length) badge.hidden = !encoders.length;
  const labels = [...new Set(encoders.map(item => item.label))];
  const encoderLabel = labels.length > 1 ? kText('Кодировщики · ') + encoders.length : labels[0] ?? '';
  if (badge.textContent !== encoderLabel) badge.textContent = encoderLabel;
  const encoderTitle = encoders.map(item => item.name + ' · ' + item.label +
    (item.shared ? ' · '+kText('Общий видеопоток') : '') +
    (item.renderer ? ' · ' + item.renderer : '') +
    (item.frames!=null ? kText(' · кадров ') + item.frames + kText(' · пропущено ') + item.dropped : '') +
    (item.repeated ? kText(' · повторено кадров ') + item.repeated : '')).join('\n');
  if (badge.title !== encoderTitle) badge.title = encoderTitle;
  const visible = project.recording.showLoad;
  if ($('toggle-load').getAttribute('aria-pressed') !== String(visible))
    $('toggle-load').setAttribute('aria-pressed', visible);
  if ($('load-data').hidden !== !visible) $('load-data').hidden = !visible;
  const percent = value => value === null || value === undefined ? '—' : `${value}%`;
  const load = kFmt`CPU ${percent(loadSample?.cpu)} · GPU ${percent(loadSample?.gpu)} · Кодирование ${percent(loadSample?.videoEncoder)}`;
  if ($('load-data').textContent !== load) $('load-data').textContent = load;
  const loadTitle = visible ? load + kText(' · Скрыть показатели') : kText('Показать показатели нагрузки');
  if ($('toggle-load').title !== loadTitle) $('toggle-load').title = loadTitle;
  const limits = [['CPU', loadSample?.cpu], ['GPU', loadSample?.gpu], [kText('кодировщика GPU'), loadSample?.videoEncoder]];
  const high = limits.filter(([, value]) => value >= 85).map(([label, value]) => `${label} ${value}%`);
  const slow = recorder.phase === 'recording' && recorder.actualFps !== null && recorder.actualFps < recorder.targetFps * 0.84;
  const limit = recorder.phase==='recording' && recorder.targetFps < project.settings.fps;
  const preview=previewRate(performance.now());
  const reduced = preview<60 && performance.now()<reducedPreviewUntil;
  const details = diskWarning ? diskWarning : high.length ? kFmt`Высокая нагрузка: ${high.join(', ')}`
    : limit ? kFmt`Лимит захвата ${recorder.targetFps} из ${project.settings.fps} FPS`
      : slow ? kFmt`Запись · ${recorder.actualFps.toFixed(0)} из ${recorder.targetFps} FPS`
        : reduced ? kFmt`Предпросмотр временно до ${preview} FPS` : captureRisk ? kText('Высокая нагрузка при выбранных настройках') : '';
  const hideWarning = (recorder.phase === 'idle' && streamer.phase === 'idle') || !details;
  if ($('load-warning').hidden !== hideWarning) $('load-warning').hidden = hideWarning;
  if ($('load-warning').textContent !== details) $('load-warning').textContent = details;
  const warningTitle = [details, captureRisk].filter(Boolean).join('\n');
  if ($('load-warning').title !== warningTitle) $('load-warning').title = warningTitle;
  const fps = (recorder.phase === 'recording' && recorder.actualFps !== null ? `${recorder.actualFps.toFixed(0)} / ${project.settings.fps} FPS` : `${project.settings.fps} FPS`) +
    (preview<60 ? kFmt` · просмотр ${preview}` : '');
  if ($('fps').textContent !== fps) $('fps').textContent = fps;
}

async function pollLoad() {
  if (pollingLoad || ((!editorVisible || !project.recording.showLoad) && recorder.phase === 'idle' && streamer.phase === 'idle')) return;
  pollingLoad = true;
  try { loadSample = await recordingApi('load'); }
  catch { loadSample = undefined; }
  finally {
    const budget=previewBudget(recorder.phase==='recording' ? recorder.targetFps : 0,
      streamer.fps,loadSample,recorder.actualFps);
    const now=performance.now();
    if (budget<60 && (now>=reducedPreviewUntil || budget<=previewLimit)) {
      reducedPreviewUntil=now+6000;
      previewLimit=budget;
    }
    if (recorder.phase!=='recording' && !streamer.fps) reducedPreviewUntil=0;
    pollingLoad = false;
    showLoad();
  }
}

function toggleLoad() {
  project.recording.showLoad = !project.recording.showLoad;
  announceView('toggle-load');
  save();
  showLoad();
  pollLoad();
}

function studioDirty() {
  return Boolean(committed && differs(committed, snapshot(committed.scene)));
}

function commitProgram(scene) {
  onAir = studio ? composition(scene) : undefined;
  committed = studio ? snapshot(scene) : undefined;
  routingChanges = [];
}

function updateStudio() {
  const same = programId === project.selectedId;
  const dirty = same && studioDirty();
  $('program-label').textContent = (streamer.phase === 'live' ? kText('В эфире') : kText('Программа')) + ' · ' + program().name;
  $('transition-now').disabled = same && !dirty;
  $('preview-title').textContent = (dirty ? kText('Черновик · ') : kText('Предпросмотр · ')) + selected().name;
  $('preview-label').classList.toggle('has-draft', dirty);
  $('discard-draft').hidden = !dirty;
  $('discard-draft').disabled = recorder.phase !== 'idle' && dirty && membershipDiffers(committed);
  $('discard-draft').title = $('discard-draft').disabled ? kText('Состав слоёв можно вернуть после остановки записи') : kText('Вернуть слои из программы');
  $('program-label').title = kText('Изменения композиции появятся после перехода. Микшер и рисование работают сразу.');
}

function membershipDiffers(frame) {
  if (frame.canvas) return JSON.stringify(frame.values.sourceIds) !== JSON.stringify(frame.canvas.sourceIds);
  const ids = new Set(frame.refs.map(source => source.id));
  return ids.size !== frame.scene.sources.length || frame.scene.sources.some(source => !ids.has(source.id));
}

function resetStudio() {
  if (!committed || !studioDirty() || drag || $('discard-draft').disabled) return;
  const scene = committed.scene;
  const removed = scene.sources.filter(source => !committed.refs.includes(source));
  const finish = startEdit(kText('Сброс черновика'), true, null);
  restore(committed);
  for (const fields of routingChanges.slice().reverse()) applyAssignments(fields, false);
  reconcileSources(project);
  clearSelection();
  finish();
  retireLayers(removed);
  refresh();
  updateRecordControls();
  frame(true, false);
}

function collectLayers() {
  if (!retiredLayers.size) return;
  const active = allSources();
  const saved = new Set([...layerHistory.past, ...layerHistory.future]
    .flatMap(step => [...(step.before.refs ?? []), ...(step.after.refs ?? [])]));
  for (const [key, source] of retiredLayers) {
    if (active.includes(source)) { retiredLayers.delete(key); continue; }
    if (committed?.refs.includes(source) || programTransition?.from.sources.some(s => s.id === key)) continue;
    if (media.resources.has(key) || pendingConnections.has(source)) media.disconnect(key);
    if (saved.has(source) || source.assetId && clipboardLayers.some(layer => layer.assetId === source.assetId)) continue;
    retiredLayers.delete(key);
    if (source.assetId && ![...retiredLayers.values()].some(entry => entry.assetId === source.assetId)) {
      void forgetSource(source).catch(error => message(error.message, true));
    }
  }
  // Media held by undo is temporary. Recheck it against the persisted
  // collection next launch, after the session history has gone away.
  if (window.kadrDesktop) {
    try {
      const assets = [...retiredLayers.values()].map(layer => layer.assetId).filter(Boolean);
      if (assets.length) localStorage.setItem(pendingAssetsKey, JSON.stringify([...new Set(assets)]));
      else localStorage.removeItem(pendingAssetsKey);
    } catch { /* A full profile should never cause an edit to fail. */ }
  }
}

function releaseExpiredAssets() {
  if (!window.kadrDesktop || loadError) return;
  try {
    const pending = JSON.parse(localStorage.getItem(pendingAssetsKey));
    if (!Array.isArray(pending) || !localStorage.getItem(storageKey)) return;
    const used = new Set(allSources().map(source => source.assetId));
    localStorage.removeItem(pendingAssetsKey);
    for (const key of pending) {
      if (typeof key === 'string' && /^[a-f0-9-]{36}$/i.test(key) && !used.has(key)) {
        void asset('delete', key).catch(error => message(error.message, true));
      }
    }
  } catch { /* Skip cleanup for incomplete or unreadable profiles. */ }
}

function retireLayers(sources) {
  for (const source of sources) retiredLayers.set(source.id, source);
  collectLayers();
}

function startEdit(label, routing = false, canvas = activeCanvas()) {
  const scene = selected();
  const before = snapshot(scene, canvas);
  const previous = [...selection];
  const assignments = routing && watchAssignments(project);
  return () => {
    const after = snapshot(scene, canvas);
    const fields = assignments ? assignments() : [];
    if (committed?.scene === scene && fields.length) routingChanges.push(fields);
    layerHistory.add({ label, scene, canvas, before, after, fields, previous, current: [...selection] });
    collectLayers();
    save();
  };
}

function canStep(redo) {
  const edit = layerHistory.next(redo);
  if (!edit || drag || !project.scenes.includes(edit.scene) || edit.scene !== selected()) return false;
  if (edit.canvas && !edit.scene.outputs.includes(edit.canvas)) return false;
  return recorder.phase === 'idle' || !membershipDiffers(redo ? edit.after : edit.before);
}

function stepLayers(redo = false) {
  const edit = layerHistory.next(redo);
  if (!edit) return;
  if (!canStep(redo)) return message(edit.scene !== selected() ? kText('Откройте сцену «') + edit.scene.name + kText('» для отмены.') : kText('Состав слоёв можно менять после остановки записи.'), true);
  const previous = edit.scene.sources.slice();
  layerHistory.step(redo);
  const removed = previous.filter(source => !edit.scene.sources.includes(source));
  const added = edit.scene.sources.filter(source => !previous.includes(source));
  if (removed.length || added.length) reconcileSources(project);
  if (committed?.scene === edit.scene && edit.fields.length) {
    routingChanges.push(redo ? edit.fields : edit.fields.map(field => ({ ...field, before: field.after, after: field.before })));
  }
  retireLayers(removed);
  canvasId = edit.canvas?.id ?? null;
  updateCanvasComposition();
  setSelection(redo ? edit.current : edit.previous);
  sizePreview();
  save();
  refresh();
  updateRecordControls();
  frame(true, false);
  if (added.length) {
    void restoreSources(added);
    if (added.some(source => displayType(source) && !media.resources.has(source.id))) {
      message(kText('Слои восстановлены. Для захвата снова выберите экран или окно.'));
    }
  }
}

function toggleStudio() {
  if (drag) return;
  if (!studio) {
    programTransition = undefined;
    const current = program();
    studio = true;
    commitProgram(current);
    refresh();
    announceView('studio');
    return;
  }
  const exit = () => {
    studio = false;
    programTransition = undefined;
    programId = project.selectedId;
    commitProgram(selected());
    collectLayers();
    refresh();
    announceView('studio');
  };
  if (programId !== project.selectedId || studioDirty()) {
    $('popup').hidden = true;
    openDialog(kText('Выйти из студии?'), [element('p', '', kText('В программу сразу попадёт текущий предпросмотр «') + selected().name + '».')], exit, kText('Показать и выйти'));
  } else exit();
}

function download(blob, fileName) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}

function exportCollection() {
  download(new Blob([JSON.stringify(project, null, 2)], { type: 'application/json' }), kText('Коллекция сцен.workbench.json'));
}

let archiving = false;
function exportArchive() {
  const redact = input('checkbox', false);
  const note = element('p', 'take-warning', kText('Личная копия не зашифрована. Она содержит адреса виджетов и настройки плагинов. Ключи из хранилища Windows и сами плагины в архив не входят.'));
  const progress = element('div', 'settings-note');
  redact.onchange = () => {
    note.textContent = redact.checked ? kText('Будут исключены адреса виджетов, чатов и ручных серверов, настройки плагинов, пути и идентификаторы устройств. Проверьте тексты и сами медиа перед отправкой.')
      : kText('Личная копия включает адреса виджетов и настройки плагинов. Файл не зашифрован.');
  };
  openDialog(kText('Архив коллекции'), [
    element('strong', '', kText('Сцен · ') + project.scenes.length + kText('   /   Медиаисточников · ') + mediaSources(project).length),
    element('p', 'settings-note', kText('Сцены, этапы, холсты, настройки и локальные медиа сохранятся одним файлом .kadr.')),
    field(kText('Подготовить копию для передачи'), redact), note, progress,
  ], async () => {
    archiving = true;
    redact.disabled = true;
    try {
      const archive = await packCollection(redact.checked ? shareable(project) : structuredClone(project),
        key => asset('get', key), text => { progress.textContent = text; });
      download(archive, kText('КАДР ') + new Date().toLocaleDateString('sv-SE') + (redact.checked ? kText(' общий') : '') + '.kadr');
    } finally { archiving = false; redact.disabled = false; }
  }, kText('Сохранить архив'));
}

async function restoreSources(sources = allSources()) {
  const backingProject = project;
  const candidates = sources.filter(source => !media.resources.has(source.id) && !pendingConnections.has(source)
    && (assetType(source.type) && source.assetId || source.type === 'browser' && source.widgetUrl && source.autoConnect !== false
      || source.type === 'obs-plugin' && source.obsPlugin && source.visible && source.autoConnect !== false
      || audioDevices && startupDevices && localDevice(source) && source.visible && source.captureEnabled !== false && source.autoConnect !== false &&
         (source.type !== 'microphone' || !source.muted)));
  for (const source of candidates) pendingConnections.add(source);
  refresh();
  const results = await Promise.allSettled(candidates.map(async source => {
    try {
      const resource = await media.connect(source);
      if (localDevice(source) && backingProject === project) rememberCapture(source, resource);
    } finally {
      pendingConnections.delete(source);
      if (backingProject === project) refresh();
    }
  }));
  if (backingProject !== project) return;
  if (candidates.length) save();
  if (results.some(result => result.status === 'rejected' && result.reason?.name !== 'AbortError')) {
    message(kText('Некоторые источники требуют подключения. Проверьте список источников.'));
  }
  refresh();
}

async function importCollection(file, previous = false) {
  if (!file) return message(kText('Локальной копии перед импортом пока нет.'));
  if (archiving || recorder.phase !== 'idle' || streamer.phase !== 'idle' || replayBuffer.active) {
    return message(kText('Сначала завершите запись, эфир и буфер повтора.'), true);
  }
  archiving = true;
  try {
    const archive = previous || /\.kadr$/i.test(file.name);
    let incoming, files, missing;
    if (archive) {
      const result = await unpackCollection(file, readProject, text => message(text));
      incoming = result.project;
      files = result.files;
      missing = result.missing;
    } else {
      if (file.size > 10_000_000) throw Error(kText('Размер файла коллекции превышает 10 МБ.'));
      incoming = readProject(JSON.parse(await file.text()));
      missing = [];
      for (const source of mediaSources(incoming)) {
        if (!source.assetId || !await asset('get', source.assetId)) missing.push(source);
      }
    }
    if (!previous) for (const source of [...incoming.recording.defaultAudio,...incoming.scenes.flatMap(scene=>scene.sources)]) {
      for (const entry of [...source.obsAudio,...(source.obsVideo ?? [])]) entry.enabled = false;
    }
    if ($('dialog').open || $('settings-dialog').open) throw Error(kText('Закройте открытое окно и повторите импорт.'));
    message('');
    const progress = element('div', 'settings-note');
    const keys = input('checkbox', previous);
    const fields = [element('strong', '', kText('Сцен · ') + incoming.scenes.length + kText('   /   Медиа · ') + (files?.size ?? kText('по ссылкам'))),
      element('p', '', kText('Текущая коллекция будет заменена. Вернуть её можно через «Сцены → До последнего импорта».')),
      element('p', 'settings-note', kText('Импортируйте только доверенные проекты. Подключатся доступные устройства, виджеты и установленные плагины.'))];
    if (missing.length) fields.push(element('div', 'take-warning', kText('Потребуется указать файлы для ') + missing.map(s => '«' + s.name + '»').join(', ')));
    if (incoming.recording.globalKeys.length) fields.push(field(kText('Включить глобальные клавиши из коллекции'), keys));
    fields.push(progress);
    openDialog(previous ? kText('Вернуть коллекцию до импорта?') : kText('Импортировать коллекцию?'), fields, async () => {
      if (recorder.phase !== 'idle' || streamer.phase !== 'idle' || replayBuffer.active) throw Error(kText('Сначала завершите запись, трансляцию и буфер повтора.'));
      const replacement = structuredClone(incoming);
      if (!keys.checked) replacement.recording.globalKeys = [];
      const entries = archive ? remapMedia(replacement, files) : [];
      const retired = retiredImports(project, replacement);
      archiving = true;
      try {
        const backup = await packCollection(structuredClone(project), key => asset('get', key), text => { progress.textContent = text; }, true);
        progress.textContent = kText('Сохраняю локальную копию и новые файлы…');
        await storeImport(entries, backup);
        try {
          localStorage.setItem(storageKey, JSON.stringify(replacement));
        } catch (error) {
          await Promise.allSettled(entries.map(([id]) => asset('delete', id)));
          throw error;
        }
      } finally { archiving = false; }
      defaultAudio.sync([]);
      headphones.stop();
      setQuickStart('record', false);
      setQuickStart('live', false);
      deviceRequests.clear();
      temporaryDevices.clear();
      monitoring.clear();
      media.disconnectAll();
      layerHistory.clear();
      clipboardLayers = [];
      selection.clear();
      studio = false;
      onAir = committed = programTransition = undefined;
      routingChanges = [];
      collectLayers();
      project = replacement;
      // The backup owns its copy by now, and the new project has been persisted.
      void Promise.allSettled(retired.map(id => asset('delete', id)));
      lastDrawingOwner = undefined;
      void syncKeys(true);
      void streamChat.sync({ refresh: true });
      canvasId = null;
      updateCanvasComposition();
      dockLayout.apply();
      void broadcastDock.sync();
      showTheme(project.recording.theme);
      programId = project.selectedId;
      sourceId = null;
      configureCanvas();
      save();
      await restoreSources();
      updateRecordControls();
      updateStreamControls();
      showLoad();
    }, kText('Импортировать'));
  } catch (error) {
    message(kFmt`Коллекция не загружена. ${error.message}`, true);
  } finally { archiving = false; }
}

$('import').addEventListener('change', event => {
  const file = event.target.files[0];
  event.target.value = '';
  if (file) void importCollection(file);
});

async function editTwitchBroadcast() {
  if ($('dialog').open) return;
  const state = await recordingApi('twitch/status').catch(error => {
    message(error.message, true);
    return null;
  });
  if (!state || $('dialog').open) return;
  function button(label, action) {
    const control = element('button', '', label);
    control.type = 'button';
    control.onclick = action;
    return control;
  }
  if (!state.login || state.broadcastAccess === false) {
    const profile = { ...project.streaming.profiles.twitch };
    const link = twitchSettings(profile, {
      node: element, field, button, note: text => element('p', 'settings-note', text),
      control(type, value, change) {
        const entry = input(type, value);
        entry.oninput = () => change(entry.value);
        return entry;
      },
      async onLinked(result) {
        const target = project.streaming.profiles.twitch;
        target.clientId = result.clientId;
        save();
        if (target.auth !== 'key') return;
        const key = await recordingApi('live/credentials', { json: { provider: 'twitch', profile: target } }).catch(() => null);
        if (key?.saved === false && target === project.streaming.profiles.twitch && streamer.phase === 'idle') {
          target.auth = 'account';
          save();
        }
      },
      onEdit() { closeDialog(); void editTwitchBroadcast(); },
    });
    link.panel.classList.add('twitch-link-dialog');
    openDialog(kText('Привязать учётную запись Twitch'), [
      element('p', 'settings-note', kText('Для изменения данных эфира подтвердите доступ к каналу через Twitch. Ключ для отправки видео можно оставить прежним.')),
      link.panel,
    ], () => {
      project.streaming.profiles.twitch.clientId = profile.clientId;
      save();
    }, kText('Готово'));
    link.show(true);
    return;
  }
  if (!$('settings-dialog').open && project.streaming.provider === 'twitch') {
    broadcastDock.open(state);
    return;
  }
  if (broadcastDock.dirty()) {
    openDialog(kText('Данные эфира'), [element('p','',kText('В панели «Данные эфира» остались изменения. Сохраните их или обновите панель перед редактированием в настройках.'))], () => {});
    return;
  }
  const { form, save: apply } = twitchBroadcastForm({ node: element, field, button });
  openDialog(kText('Данные эфира · @') + state.login, [form], async () => {
    await apply();
    broadcastDock.refresh();
    message(kText('Данные эфира сохранены в Twitch.'));
  }, kText('Сохранить в Twitch'));
}

function editChatConnection() {
  if ($('dialog').open) return;
  const { provider, profiles } = project.streaming;
  const profile = profiles[provider];
  const selected = chatPlatform(provider, streamEndpoint(profile));
  const current = readChatSettings(selected, profile.chat);
  const placeholder = { twitch: kText('@канал'), kick: kText('kick.com/канал или логин'),
    youtube: kText('@канал или ссылка на эфир') }[selected] ?? 'https://…';
  const target = input('text', current.target);
  target.placeholder = placeholder;
  target.maxLength = 2000;
  target.spellcheck = false;
  const auto = input('checkbox', current.auto);
  const view = options({ native: kText('Чат «Кадра» через аккаунт'), platform: kText('Страница Twitch') }, current.view);
  const label = streamPlatforms[selected].label;
  const hint = selected === 'twitch' ? kText('С привязанным аккаунтом канал определяется автоматически. При входе по ключу укажите канал один раз.')
    : selected === 'youtube' ? kText('Ссылка на конкретный эфир открывает его чат. Сохранённый @канал позволяет искать текущий публичный эфир.')
      : selected === 'kick' ? kText('Укажите логин канала или ссылку на его страницу.')
        : kText('Укажите HTTPS-ссылку на чат или адрес локальной панели чата.');
  openDialog(kFmt`Чат · ${label}`, [field(selected === 'custom' || selected === 'rutube' ? kText('Адрес чата') : kText('Канал или ссылка'), target),
    ...(selected === 'twitch' ? [field(kText('Режим панели'), view)] : []),
    field(kText('Открывать автоматически'), auto), element('p', 'settings-note', hint)], () => {
    if (target.value.trim() && !chatTarget(selected, target.value)) throw Error(kText('Проверьте канал или ссылку для выбранной площадки.'));
    profile.chat = readChatSettings(selected, { target: target.value, auto: auto.checked, view: view.value });
    save();
    void streamChat.sync({ manual: true });
  }, kText('Сохранить'));
}

function editChatAppearance(target = 'panel') {
  if ($('dialog').open) return;
  const { editor, read, library } = chatAppearanceEditor(loadAppearance(), target === 'overlay' ? 'overlay' : 'panel');
  openDialog(kText('Оформление чата'), [editor], () => {
    const style = read();
    saveAppearance(style, library());
    streamChat.applyAppearance(style);
  }, kText('Применить'), true);
}

setInterval(() => { pruneVideoFilters(); pruneKeys(); },3000);
window.addEventListener('kadr:filter-error',e=>message(kText('Фильтр OBS · ') + e.detail,true));
if (!window.kadrDesktop?.obsModules) document.querySelector('[data-menu=plugins]').hidden = true;
const actions = {
  ...Object.fromEntries(['commands','pad1','pad2','qt'].map(id=>[id,()=>{
    dockLayout.commandPanel(id,!dockLayout.hasPanel(id));
    announceView(id);
  }])),
  'obs-manager': () => openDialog(kText('Менеджер плагинов'),[pluginManager(closeDialog,qtWorkspace)],()=>{},kText('Готово'),true),
  'obs-add': () => editSource(undefined,false,'obs-plugin'),
  'obs-filters': () => {
    const source = allSources().find(s => s.id === currentSource()?.id);
    if (!source) return message(kText('Сначала выберите источник на холсте или в списке.'));
    if (audioOnly(source)) audioFiltersDialog(source);
    else videoFiltersDialog(source);
  },
  'discard-draft': resetStudio,
  'layer-undo': () => stepLayers(false),
  'layer-redo': () => stepLayers(true),
  'layer-all': () => selectAllLayers(),
  'layer-copy': copyLayers,
  'layer-paste': () => pasteLayers(),
  'layer-duplicate': () => pasteLayers(true),
  'layer-group': () => groupLayers(),
  'layer-ungroup': () => ungroupLayers(),
  cancel: closeDialog,
  properties: () => currentSource() && editCanvasSource(currentSource()),
  'add-canvas': addCanvas,
  'toggle-outline': () => {
    project.settings.showOutline = project.settings.showOutline === false;
    announceView('toggle-outline');
    $('outline-toggle').setAttribute('aria-pressed', project.settings.showOutline);
    showOutline();
    save();
  },
  'reset-docks': () => { dockLayout.reset(); void broadcastDock.sync(); void streamChat.sync({refresh:true}); },
  'lock-docks': () => { dockLayout.toggleLock(); announceView('lock-docks'); },
  fit: fitSource, transform: () => transformDialog(), 'audio-properties': () => audioPropertiesDialog(),
  'toggle-snap': () => {
    project.settings.snapEnabled = !project.settings.snapEnabled;
    $('snap-toggle').setAttribute('aria-pressed', project.settings.snapEnabled);
    save();
  },
  'add-audio': () => editSource(null, true),
  'audio-routing': audioRoutingDialog,
  transition: () => { change(project.selectedId); refresh(); },
  'transition-editor': () => {
    const editor = makeTransitionEditor(project.settings, project.scenes, programId, (context, scene) => {
      draw(context, scene, mainCanvas(scene).background);
      paintCanvasDrawings(context, [scene], mainCanvas(scene).recordDrawings);
    });
    openDialog(kText('Переходы между сценами'), [editor.element], () => {
      Object.assign(project.settings, editor.read());
      save();
      refresh();
    }, kText('Применить'), true);
  },
  record: () => outputButton('record', record, recorder), stream: () => outputButton('live', stream, streamer),
  'record-folder': chooseRecordFolder,
  'stream-settings': () => settings('stream'), pause: () => recorder.togglePause(), studio: toggleStudio, settings: () => settings(),
  'twitch-broadcast': editTwitchBroadcast,
  'broadcast-panel': async () => {
    if (dockLayout.hasBroadcast()) broadcastDock.hide();
    else await editTwitchBroadcast();
    if (broadcastDock.available()) announceView('broadcast-panel');
  },
  'twitch-chat': () => {
    if (viewState['twitch-chat']()) dockLayout.hideChat();
    else void streamChat.sync({ manual: true }).catch(error => message(error.message, true));
    announceView('twitch-chat');
  },
  'chat-appearance': editChatAppearance,
  'replay-toggle': toggleReplay, 'replay-save': saveReplay, 'virtual-camera': toggleCamera,
  projector: showProjector, 'remote-control': remoteControlDialog,
  'parallel-settings': () => settings('parallel'), 'toggle-load': toggleLoad, 'recording-result': recordingResult,
  'recording-recover': () => recoveryDialog(),
  history: () => showHistory(openDialog),
  'toggle-theme': () => {
    project.recording.theme = project.recording.theme === 'light' ? 'dark' : 'light';
    showTheme(project.recording.theme);
    save();
  },
  export: exportCollection, import: () => $('import').click(), archive: exportArchive,
  'undo-import': async () => importCollection(await asset('get', ['collection-before-import']), true),
  updates: () => checkUpdates?.(),
  documents: () => readDocument(),
  about: () => openDialog(document.title, [element('p', '', kText('Студия записи и трансляций для Windows.'))], () => {}),
};

$('more-preview-tools').addEventListener('click', event => {
  event.stopPropagation();
  const anchor = event.currentTarget;
  const popup = $('popup');
  if (!popup.hidden && popupAnchor === anchor) return void (popup.hidden = true);
  const source = currentSource();
  const locked = !source || source.locked || audioOnly(source);
  const entries = [
    [kText('Вписать в холст'), actions.fit, locked],
    [project.settings.snapEnabled ? kText('Отключить привязки') : kText('Включить привязки'), actions['toggle-snap']],
    [project.settings.showOutline === false ? kText('Показать рамку') : kText('Скрыть рамку'), actions['toggle-outline']],
  ];
  if (!$('source-actions').querySelector('[data-action=transform]').getClientRects().length) {
    entries.unshift([kText('Трансформация…'), actions.transform, locked]);
  }
  delete popup.dataset.menu;
  openPopup(entries, anchor);
});
const registered = new Set();
let activeBindings = '';
function bindings(recording, actions) {
  const allowed = new Set(actions.map(item => item.id));
  return recording.globalKeys.filter(id => allowed.has(id) && recording.hotkeys[id])
    .map(id => ({ id, key: recording.hotkeys[id] }));
}

async function registerKeys(recording, actions) {
  const conflicts = await window.kadrDesktop.hotkeys(bindings(recording, actions));
  if (conflicts.length) await window.kadrDesktop.hotkeys([]);
  return conflicts;
}

async function syncKeys(force = false) {
  if (!window.kadrDesktop || $('settings-dialog').open) return;
  const entries = bindings(project.recording, hotkeyActions());
  const signature = JSON.stringify(entries);
  if (!force && signature === activeBindings) return;
  activeBindings = signature;
  try {
    const conflicts = await window.kadrDesktop.hotkeys(entries);
    if (activeBindings !== signature) return;
    registered.clear();
    for (const { id } of entries) if (!conflicts.includes(id)) registered.add(id);
    if (conflicts.length) message(kText('Сочетания заняты в Windows и работают только в окне КАДР · ') +
      conflicts.map(id => project.recording.hotkeys[id]).join(', '), true);
  } catch (error) { registered.clear(); activeBindings = ''; message(error.message, true); }
}

window.kadrDesktop?.onShortcut((id, key) => {
  if (!registered.has(id) || project.recording.hotkeys[id] !== key || $('settings-dialog').open || $('dialog').open) return;
  if (document.hasFocus() && document.activeElement?.closest('input,textarea,select,[contenteditable]')) return;
  const action = hotkeyActions().find(item => item.id === id);
  if (action) Promise.resolve().then(action.run).catch(error => message(error.message, true));
});

function hotkeyActions() {
  const file = [
    ['record:start', kText('Начать запись'), () => recorder.phase === 'idle' && record()],
    ['record:stop', kText('Остановить запись'), () => recorder.stop()],
    ['record:pause', kText('Пауза / продолжить запись'), () => recorder.togglePause()],
    ['stream:start', kText('Начать трансляцию'), () => streamer.phase === 'idle' && stream()],
    ['stream:stop', kText('Завершить трансляцию'), () => streamer.stop()],
    ['view:studio', kText('Режим студии'), toggleStudio],
    ['view:transition', kText('Переход из предпросмотра в программу'), () => {
      if (studio && !drag && !activeCanvas() && !$('transition-now').disabled) actions.transition();
    }],
    ['view:load', kText('Показать или скрыть нагрузку'), toggleLoad],
    ['replay:save', kText('Сохранить повтор'), saveReplay],
  ].map(([id, label, run]) => ({ id, label, run, group: kText('Общие') }));
  const sceneActions = project.scenes.map(scene => ({ id: `scene:${scene.id}`, label: kFmt`Перейти к сцене «${scene.name}»`, group: kText('Переключение сцен'), run: () => selectScene(scene) }));
  const pluginKeys = allSources().flatMap(source => pluginActions(source, media.resources.get(source.id))
    .filter(item => /^[\w:.-]{1,200}$/.test(item.id))
    .map(item => ({id:item.id, label:[item.group,item.label].filter(Boolean).join(' · '),
      group:kFmt`Плагин · ${source.name}`,run:async()=>{
        const note = await item.run();
        if (note) message(source.name+' · '+note);
        commandPanels.refresh();
      }})));
  const stages = project.scenes.flatMap(scene => scene.stages.map(stage => ({
    id: 'stage:' + scene.id + ':' + stage.id, group: kText('Этапы · ') + scene.name, label: stage.name,
    run: () => switchWorkspace(scene, stage, scene === selected() ? canvasId : null),
  })));
  const audio = [...project.recording.defaultAudio, ...allSources().filter(canCarryAudio)].map(source => ({
    id: 'mute:' + source.id, group: kText('Микшер'), label: kText('Вкл. / выкл. · ') + source.name, run: () => toggleMute(source),
  }));
  return [...file, ...audio, ...sceneActions, ...stages, ...pluginKeys, ...project.scenes.flatMap(scene => scene.sources.map(source => ({
    id: `source:${source.id}`, group: kFmt`Источники · ${scene.name}`, label: kFmt`Показать / скрыть «${source.name}»`, run() {
      const finish = scene === selected() ? startEdit(kText('Видимость слоя'), false, null) : save;
      source.visible = !source.visible;
      finish();
      refresh();
    },
  })))];
}
const panelMenu = window.kadrDesktop?.obsModules ? [[kText('Команды плагинов'),'commands'],[kText('Пульт 1'),'pad1'],[kText('Пульт 2'),'pad2'],[kText('Панели Qt'),'qt']] : [];
const menus = {
  plugins: [...panelMenu, null, [kText('Менеджер плагинов…'),'obs-manager'],[kText('Добавить источник OBS…'),'obs-add'],[kText('Фильтры выбранного источника…'),'obs-filters']],
  file: [[kText('Настройки'), 'settings'], [kText('Настройки трансляции'), 'stream-settings'], [kText('Данные эфира Twitch…'), 'twitch-broadcast'],
    [kText('Параллельная запись'), 'parallel-settings'], [kText('Буфер повтора…'), 'replay-toggle'], [kText('Сохранить повтор'), 'replay-save'],
    [kText('Внешнее управление…'), 'remote-control'], [kText('Последняя запись'), 'recording-result'],
    [kText('История записей…'), 'history'], [kText('Восстановить записи…'), 'recording-recover']],
  edit: [[kText('Отменить'), 'layer-undo'], [kText('Повторить'), 'layer-redo'], null,
    [kText('Копировать'), 'layer-copy'], [kText('Вставить'), 'layer-paste'], [kText('Дублировать'), 'layer-duplicate'], null,
    [kText('Выделить всё'), 'layer-all'], [kText('Сгруппировать…'), 'layer-group'], [kText('Разгруппировать'), 'layer-ungroup'], null,
    [kText('Свойства источника'), 'properties'], [kText('Редактировать трансформацию'), 'transform'], [kText('Вписать в холст'), 'fit'], [kText('Маршруты звука'), 'audio-routing'], [kText('Расширенные свойства аудио'), 'audio-properties']],
  view: [[kText('Данные эфира Twitch'),'broadcast-panel'], [kText('Чат эфира'), 'twitch-chat'], [kText('Оформление чата…'), 'chat-appearance'], null,
    [kText('Режим студии'), 'studio'], [kText('Рамка источника'), 'toggle-outline'], [kText('Нагрузка CPU и GPU'), 'toggle-load'], null,
    [kText('Проектор программы'), 'projector'], [kText('Виртуальная камера'), 'virtual-camera'], null,
    ...panelMenu, null, [kText('Блокировка панелей'), 'lock-docks'], [kText('Сбросить расположение панелей'), 'reset-docks']],
  collection: [[kText('Сохранить архив с медиа…'), 'archive'], [kText('Экспортировать коллекцию в JSON'), 'export'],
    [kText('Импортировать коллекцию…'), 'import'], [kText('До последнего импорта…'), 'undo-import']],
  help: [...(window.kadrDesktop?.updates ? [[kText('Проверить обновления…'), 'updates']] : []), [kText('Документы и конфиденциальность…'),'documents'], [kText('О программе'), 'about']],
};

const viewState = {
  ...Object.fromEntries(panelMenu.map(([,id])=>[id,()=>dockLayout.hasPanel(id)])),
  'broadcast-panel': () => dockLayout.hasBroadcast(),
  'twitch-chat': () => !document.querySelector('[data-dock=chat]').hidden,
  studio: () => studio,
  'toggle-outline': () => project.settings.showOutline !== false,
  'toggle-load': () => project.recording.showLoad,
  'lock-docks': () => project.docks.locked,
  projector: () => outputs.projector,
  'virtual-camera': () => outputs.camera,
};
let feedbackTimer;
function announceView(action) {
  updateViewMenu();
  const title = menus.view.find(item => item?.[1] === action)[0];
  const feedback = $('view-feedback');
  feedback.textContent = title + (viewState[action]() ? kText(' · Вкл') : kText(' · Выкл'));
  clearTimeout(feedbackTimer);
  feedbackTimer = setTimeout(() => { feedback.textContent = ''; }, 1800);
}

function updateViewMenu() {
  const popup = $('popup');
  if (popup.hidden || !['view','plugins'].includes(popup.dataset.menu)) return;
  for (const entry of popup.querySelectorAll('[data-switch]')) {
    const active = Boolean(viewState[entry.dataset.switch]());
    entry.setAttribute('aria-checked', active);
    entry.lastElementChild.textContent = active ? kText('Вкл') : kText('Выкл');
  }
}

function showMenu(button) {
  const popup = $('popup');
  if (!popup.hidden && popup.dataset.menu === button.dataset.menu) {
    popup.hidden = true;
    return;
  }
  popup.dataset.menu = button.dataset.menu;
  const tones = { settings: 'general', 'stream-settings': 'network', 'twitch-broadcast': 'network', 'twitch-chat': 'audio', 'parallel-settings': 'output',
    'recording-result': 'output', 'audio-properties': 'audio', studio: 'video', import: 'general', export: 'network' };
  const view = button.dataset.menu === 'view';
  openPopup(menus[button.dataset.menu].map(item => {
    if (!item) return null;
    const [title, action] = item;
    if (action.startsWith('layer-')) {
      const clipboardKey = { 'layer-copy': 'Ctrl+C', 'layer-paste': 'Ctrl+V', 'layer-duplicate': 'Ctrl+D' }[action];
      if (clipboardKey) return [title, actions[action], action === 'layer-paste' ? !clipboardLayers.length || Boolean(activeCanvas())
        : !selection.size || action === 'layer-duplicate' && Boolean(activeCanvas()), '', '', clipboardKey];
      const redo = action === 'layer-redo';
      const history = redo || action === 'layer-undo';
      const entry = history && layerHistory.next(redo);
      const keys = { 'layer-undo': 'Ctrl+Z', 'layer-redo': 'Ctrl+Shift+Z', 'layer-all': 'Ctrl+A', 'layer-group': 'Ctrl+G', 'layer-ungroup': 'Ctrl+Shift+G' };
      const disabled = history ? !canStep(redo) : action === 'layer-group' ? selection.size < 2 :
        action === 'layer-ungroup' ? !layerSelection().some(s => s.groupId) : !canvasScene().sources.length;
      return [title + (entry ? ' · ' + entry.label : ''), actions[action], disabled, '', '', keys[action]];
    }
    const desktopOnly = action === 'projector' || action === 'virtual-camera';
      const unavailable = action === 'broadcast-panel' && !broadcastDock.available() && !dockLayout.hasBroadcast();
      return [title, actions[action], unavailable || (desktopOnly && !window.kadrDesktop), '', view ? null : tones[action] ?? button.dataset.tone,
      '', (view || button.dataset.menu === 'plugins') && viewState[action] ? action : null];
  }), button);
  if (view && window.kadrDesktop) void checkOutputs().catch(error => message(error.message, true));
}

function bindContextMenu(target, anchor, open) {
  anchor.setAttribute('aria-haspopup', 'menu');
  target.addEventListener('contextmenu', event => {
    event.preventDefault();
    open(event);
  });
  target.addEventListener('keydown', event => {
    if (event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10')) return;
    event.preventDefault();
    open();
  });
}

function sceneMenu(scene, anchor, point) {
  const index = project.scenes.indexOf(scene);
  if (index < 0 || drag) return;
  const idle = recorder.phase === 'idle';
  delete $('popup').dataset.menu;
  openPopup([
    [kText('Открыть сцену'), () => selectScene(scene), (scene === selected() && !activeCanvas()) || recorder.switching ||
      ['starting', 'saving'].includes(recorder.phase)],
    [kText('Переименовать сцену…'), () => renameScene(scene), !idle],
    [kText('Дублировать сцену…'), () => duplicateItem(scene), !idle || project.scenes.length >= 100],
    [kText('Переместить вверх'), () => move(project.scenes, scene, -1), !idle || index === 0],
    [kText('Переместить вниз'), () => move(project.scenes, scene, 1), !idle || index === project.scenes.length - 1],
    null,
    [kText('Удалить сцену…'), () => deleteScene(scene), !idle || project.scenes.length <= 1, '', 'danger'],
  ], anchor, point);
}

function openPopup(entries, anchor, point) {
  const popup = $('popup');
  popupAnchor = anchor;
  const rect = anchor.getBoundingClientRect();
  const x = point?.clientX || rect.left;
  const y = point?.clientY || rect.bottom;
  popup.replaceChildren(...entries.map(row => {
    if (!row) {
      const separator = element('div', 'popup-rule');
      separator.setAttribute('role', 'separator');
      return separator;
    }
    const [title, run, disabled, swatch, tone, hotkey, toggle] = row;
    const entry = element('button', '', title);
    if (tone) entry.dataset.tone = tone;
    if (hotkey) entry.append(element('kbd', '', hotkey));
    if (swatch) {
      const sample = element('span', 'background-swatch');
      sample.style.background = swatch;
      sample.setAttribute('aria-hidden', 'true');
      entry.prepend(sample);
    }
    entry.setAttribute('role', toggle ? 'menuitemcheckbox' : 'menuitem');
    if (toggle) {
      entry.dataset.switch = toggle;
      const state = element('span', 'view-state');
      state.setAttribute('aria-hidden', 'true');
      entry.append(state);
    }
    entry.disabled = Boolean(disabled);
    entry.addEventListener('click', event => {
      event.stopPropagation();
      if (!toggle || toggle === 'projector' || toggle === 'virtual-camera') {
        popup.hidden = true;
        if (anchor.isConnected) anchor.focus({ preventScroll: true });
      }
      try { Promise.resolve(run()).catch(error => message(error.message, true)); }
      catch (error) { message(error.message, true); }
    });
    return entry;
  }));
  popup.hidden = false;
  updateViewMenu();
  const left = Math.max(4, Math.min(x, innerWidth - popup.offsetWidth - 4));
  const top = Math.max(4, Math.min(y, innerHeight - popup.offsetHeight - 4));
  popup.style.left = menuLeft(left, top, popup.offsetWidth, popup.offsetHeight, streamChat.bounds(), innerWidth) + 'px';
  popup.style.top = top + 'px';
  streamChat.position();
  popup.querySelector('button:not(:disabled)')?.focus({ preventScroll: true });
}

window.addEventListener('blur', () => { $('popup').hidden = true; });
$('popup').addEventListener('keydown', event => {
  if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
  const controls = [...event.currentTarget.querySelectorAll('button:not(:disabled)')];
  if (!controls.length) return;
  event.preventDefault();
  const index = controls.indexOf(document.activeElement);
  const next = event.key === 'Home' ? 0 : event.key === 'End' ? controls.length - 1
    : (index + (event.key === 'ArrowDown' ? 1 : -1) + controls.length) % controls.length;
  controls[next].focus();
});

function sourceMenu(anchor, point) {
  const source = currentSource();
  if (!source) return;
  delete $('popup').dataset.menu;
  if (selection.size > 1) {
    const layers = layerSelection();
    const visible = layers.some(s => s.visible);
    const locked = layers.every(s => s.locked);
    return openPopup([
      [kText('Сгруппировать…'), () => groupLayers(), false, '', '', 'Ctrl+G'],
      [kText('Разгруппировать'), ungroupLayers, !layers.some(s => s.groupId), '', '', 'Ctrl+Shift+G'],
      [visible ? kText('Скрыть выбранные') : kText('Показать выбранные'), () => changeLayers(kText('Видимость слоёв'), () => layers.forEach(s => { s.visible = !visible; }))],
      [locked ? kText('Разблокировать выбранные') : kText('Заблокировать выбранные'), () => changeLayers(kText('Блокировка слоёв'), () => layers.forEach(s => { s.locked = !locked; }))],
      [kText('Удалить выбранные…'), deleteSource, false, '', 'danger', 'Delete'],
    ], anchor, point);
  }
  const cannotTransform = source.locked || audioOnly(source);
  const entries = [
    [kText('Свойства источника…'), () => editCanvasSource(source)],
    [kText('Редактировать трансформацию…'), () => transformDialog(source), cannotTransform],
    ...alignmentOptions.slice(0, 3).map(([option, label]) => [label, () => alignSource(source, option), cannotTransform]),
    [kText('Вписать в холст'), fitSource, cannotTransform],
    [kText('Сбросить трансформацию'), () => {
      changeLayers(kText('Сброс трансформации'), () => Object.assign(source, transformProperties()));
    }, cannotTransform],
  ];
  const canvas = activeCanvas();
  const original = canvas ? sourceScene(canvas)?.sources.find(entry => entry.id === source.id) : source;
  if (original?.type === 'obs-plugin') entries.splice(1, 0, [kText('Взаимодействовать…'), () => interactWithObsSource(original)]);
  if (original && !audioOnly(original)) entries.push([kText('Фильтры изображения…'), () => videoFiltersDialog(original)]);
  if (original?.type === 'chat') entries.push([kText('Оформление чата…'), () => editChatAppearance('overlay')]);
  if (original && canCarryAudio(original)) entries.push([kText('Свойства звука…'), () => audioPropertiesDialog(original)]);
  if (source.groupId) entries.push([kText('Разгруппировать'), ungroupLayers]);
  entries.push([kText('Удалить источник…'), deleteSource, Boolean(canvas) && recorder.phase !== 'idle', '', 'danger', 'Delete']);
  openPopup(entries, anchor, point);
}

function audioMenu(source, anchor, point) {
  delete $('popup').dataset.menu;
  openPopup([
    ...((source.global || source.type === 'application') && !startupDevices && !source.muted && !deviceRequests.size ? [
      [monitoring.has(source.id) ? kText('Завершить проверку звука') : kText('Проверить звук'), () => {
        if (monitoring.has(source.id)) monitoring.delete(source.id);
        else monitoring.add(source.id);
        syncDevices();
        refreshMixer();
      }],
    ] : []),
    [source.muted ? kText('Включить звук') : kText('Отключить звук'), () => toggleMute(source), false, '', source.muted ? 'audio' : 'danger'],
    [source.mono ? kText('Вернуть стерео') : kText('Свести в моно'), () => {
      source.mono = !source.mono;
      updateProgramAudio();
      save();
      refreshMixer();
    }],
    [kText('Сбросить громкость до 0 дБ'), () => { source.volume = 1; updateProgramAudio(); save(); refreshMixer(); }, source.volume === 1],
    null,
    [kText('Свойства звука…'), () => audioPropertiesDialog(source), false, '', 'audio'],
    [kText('Аудиофильтры…'), () => audioFiltersDialog(source), false, '', 'audio'],
    [kText('Расширенные свойства аудио…'), () => audioPropertiesDialog()],
    [kText('Маршруты звука…'), audioRoutingDialog],
    [source.global ? kText('Глобальные аудиоустройства…') : kText('Свойства источника…'), () => source.global ? settings('audio') : editSource(source)],
    null,
    [kText('Назначить дорожки записи…'), () => settings('parallel'), false, '', 'output'],
  ], anchor, point);
}

document.addEventListener('click', event => {
  const button = event.target.closest('button');
  if (button?.dataset.menu) return showMenu(button);
  $('popup').hidden = true;
  const action = actions[button?.dataset.action];
  if (action) Promise.resolve(action()).catch(error => message(error.message, true));
});

$('dialog-form').addEventListener('submit', async event => {
  event.preventDefault();
  const submit = $('dialog-submit');
  if (submit.disabled) return;
  const cancel = $('dialog').querySelector('[data-action=cancel]');
  submit.disabled = cancel.disabled = $('dialog-close').disabled = true;
  $('dialog-error').hidden = true;
  try {
    await submitDialog();
    closeDialog();
  } catch (error) {
    $('dialog-error').textContent = error.message;
    $('dialog-error').hidden = false;
  } finally {
    submit.disabled = cancel.disabled = $('dialog-close').disabled = false;
  }
});
$('dialog').addEventListener('cancel', event => {
  if ($('dialog').querySelector('[data-action=cancel]').disabled) event.preventDefault();
  else closeDialog();
});
$('dialog').addEventListener('close', () => { if (!$('dialog').open) releaseDialog(); });
for (const [group, label] of groups) {
  const options = document.createElement('optgroup');
  options.label = label;
  for (const [id, effect] of Object.entries(effects)) {
    if (effect.group === group) options.append(new Option(effect.label, id));
  }
  $('transition').append(options);
}
$('transition').addEventListener('change', event => {
  project.settings.transition = event.target.value;
  refresh();
  save();
});
$('duration').addEventListener('change', event => {
  const id = project.settings.transition;
  const options = readEffect(id, { ...transitionOptions(), duration: event.target.valueAsNumber });
  project.settings.transitionProfiles[id] = options;
  event.target.value = options.duration;
  save();
});
document.addEventListener('keydown', event => {
  if (document.querySelector('.legal-reader[open]')) return;
  if (event.key === 'Escape' && !$('popup').hidden) {
    $('popup').hidden = true;
    if (popupAnchor?.isConnected) popupAnchor.focus();
    return;
  }
  if (event.defaultPrevented || event.repeat || $('dialog').open || $('settings-dialog').open || event.target.closest?.('input, textarea, select, [contenteditable]')) return;
  if (event.ctrlKey && !event.altKey && !event.metaKey && !drag) {
    const key = event.code;
    if (key === 'KeyZ' && !event.shiftKey && drawing.enabled) {
      drawing.undo();
      return event.preventDefault();
    }
    const tasks = { KeyZ: () => stepLayers(event.shiftKey), KeyY: () => stepLayers(true),
      KeyG: () => event.shiftKey ? ungroupLayers() : groupLayers(), KeyA: selectAllLayers };
    if (!event.shiftKey && !window.getSelection()?.toString()) {
      if (selection.size) Object.assign(tasks, { KeyC: copyLayers, KeyD: () => pasteLayers(true) });
      if (clipboardLayers.length) tasks.KeyV = () => pasteLayers();
    }
    if (tasks[key]) {
      event.preventDefault();
      $('popup').hidden = true;
      tasks[key]();
      return;
    }
  }
  if (event.key === 'Escape' && !drag && !drawing.enabled) selectSource(null);
  if (event.key === 'Delete' && !event.ctrlKey && !event.altKey && !event.shiftKey && !event.metaKey &&
      $('popup').hidden && currentSource()) {
    event.preventDefault();
    deleteSource();
    return;
  }
  const key = shortcut(event);
  if (!key) return;
  if (key === 'Ctrl+Shift+F10' && replayBuffer.active && !replayGlobalKey) {
    event.preventDefault();
    void saveReplay().catch(error => message(error.message, true));
    return;
  }
  const action = hotkeyActions().find(item => project.recording.hotkeys[item.id] === key);
  if (!action || registered.has(action.id)) return;
  event.preventDefault();
  Promise.resolve().then(action.run).catch(error => message(error.message, true));
});
addEventListener('beforeunload', event => {
  if (recorder.phase === 'idle' && streamer.phase === 'idle' && !preparingOutput.size && !savingReplays && !recovering && !archiving) return;
  event.preventDefault();
  event.returnValue = true;
});
const setMeterVisibility = startAudioMeters(meterElements, id => media.levels(id),
  id => Boolean(media.resources.get(id)?.analysers));
function syncVisibility() {
  const visible = windowVisible && !document.hidden;
  if (editorVisible === visible) return;
  editorVisible = visible;
  setMeterVisibility(visible);
  streamChat.setVisible(visible);
  if (!visible) {
    cancelAnimationFrame(pendingPreview);
    pendingPreview = undefined;
  }
  scheduleFrames();
  if (visible) {
    invalidatePreview();
    syncClock();
    showLoad();
    void pollLoad();
  }
}
window.kadrDesktop?.onVisibility?.(visible => { windowVisible = visible; syncVisibility(); });
document.addEventListener('visibilitychange',syncVisibility);
window.kadrDesktop?.onReplay(() => { void saveReplay().catch(error => message(error.message, true)); });
window.kadrDesktop?.onRemote(control);
if (window.kadrDesktop) setInterval(() => {
  if (producerTimer) void checkOutputs().then(info => {
    if (!info?.projector && !info?.camera) { clearInterval(producerTimer); producerTimer = undefined; }
  }).catch(() => {});
}, 1500);
function syncClock() {
  const elapsed = recorder.seconds();
  const text = [Math.floor(elapsed / 3600), Math.floor(elapsed / 60) % 60, elapsed % 60]
    .map(value => String(value).padStart(2, '0')).join(':');
  if ($('timer').textContent !== text) $('timer').textContent = text;
}
setInterval(() => {
  if (!editorVisible || recorder.phase === 'idle') return;
  syncClock();
  if (recorder.phase === 'recording') showLoad();
}, 200);

showTheme(project.recording.theme);
configureCanvas();
refresh();
updateRecordControls();
setInterval(pollLoad, 3000);
pollLoad();
message(loadError ? kFmt`Локальная коллекция не загрузилась. ${loadError}` : '', Boolean(loadError));
releaseExpiredAssets();
restoreSources();
void syncKeys(true);
if (!audioDevices) setupAudio();
else void recoveryDialog(true).catch(error => message(kText('Проверка незавершённых записей · ') + error.message, true));
void streamChat.sync();
void broadcastDock.sync();
window.addEventListener('kadr:stream-link-changed', () => void broadcastDock.sync());
window.addEventListener('kadr:stream-link-changed', () => void streamChat.sync({ refresh: true }));
window.addEventListener('kadr:chat-permission', () => void streamChat.sync({ refresh: true }));
const checkUpdates = setupUpdates({
  openDialog, closeDialog, beforeRestart: () => localStorage.setItem(storageKey, JSON.stringify(project)),
  busy: () => recorder.phase !== 'idle' || streamer.phase !== 'idle' || preparingOutput.size ||
    recovering || archiving || savingReplays || replayBuffer.active || outputs.camera || outputs.projector || drag,
});
