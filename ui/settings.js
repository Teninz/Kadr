import { profileImporter } from './profile-import.js';
import { audioRates, defaultBackground, defaultOutput, formats, frameRates, MAX_FPS, MAX_OUTPUTS, MAX_TRACKS, MAX_VIDEO_RATE,
  MIN_VIDEO_RATE, readRecording, resolutions, sampleRates, validFps } from './recording-config.js';
import { engineConfig, recordingApi } from './recording.js';
import { gpuId,prepareGpuGroup } from './gpu-recording.js';
import { encoderNames, encodingFor, formatError, hardware, modesFor, qualityLimit, rateModes } from './record-encoders.js';
import { devicePicker } from './audio-devices.js';
import { bitratePlan, bitrateProfiles } from './bitrate.js';
import { readStreaming, streamAddress, streamPlatforms } from './stream-config.js';
import { streamSettings } from './stream-settings.js';
import { chatPlatform, chatTarget } from './chat-routing.js';
import { allowNativeChat, legalLinks, savePrivacy, updateChecks, legalRevision } from './privacy.js';

const $ = id => document.getElementById(id);
const videoSource = source => !['system', 'microphone', 'application'].includes(source.type);
export const canCarryAudio = source => ['microphone', 'system', 'media', 'application'].includes(source.type) || source.captureAudio;

function node(tag, className, text) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (text) element.textContent = text;
  return element;
}

function button(title, action) {
  const element = node('button', '', title);
  element.type = 'button';
  element.addEventListener('click', action);
  return element;
}

function field(title, control) {
  const label = node('label', 'field');
  label.append(node('span', '', title), control);
  return label;
}

function note(text) { return node('p', 'settings-note', text); }

let helpSequence = 0;
function withHelp(control, label, text) {
  const wrapper = node('div', 'has-help');
  const tip = node('div', 'field-tooltip', text);
  tip.id = `field-help-${++helpSequence}`;
  tip.setAttribute('role', 'tooltip');
  const trigger = button('?', () => trigger.setAttribute('aria-expanded', trigger.getAttribute('aria-expanded') !== 'true'));
  trigger.className = 'help-trigger';
  trigger.setAttribute('aria-label', `Пояснение: ${label}`);
  trigger.setAttribute('aria-describedby', tip.id);
  trigger.setAttribute('aria-expanded', 'false');
  trigger.addEventListener('blur', () => trigger.setAttribute('aria-expanded', 'false'));
  trigger.addEventListener('keydown', event => {
    if (event.key !== 'Escape') return;
    event.preventDefault();
    event.stopPropagation();
    trigger.setAttribute('aria-expanded', 'false');
    trigger.blur();
  });
  wrapper.append(control, trigger, tip);
  return wrapper;
}

function section(title, ...content) {
  const block = node('section', 'recording-section');
  block.append(node('h5', '', title), ...content);
  return block;
}

function columns(...content) {
  const grid = node('div', 'settings-columns');
  grid.append(...content);
  return grid;
}

function control(type, value, callback) {
  const input = document.createElement('input');
  input.type = type;
  input.value = value;
  input.addEventListener('input', () => callback(type === 'number' ? input.valueAsNumber : input.value));
  return input;
}

function choose(entries, current, callback) {
  const select = document.createElement('select');
  for (const [value, label] of entries) select.add(new Option(label, value));
  select.value = current;
  select.addEventListener('change', () => callback(select.value));
  return select;
}

function check(title, current, callback) {
  const label = node('label', 'checkbox');
  const checkbox = document.createElement('input');
  checkbox.type = 'checkbox';
  checkbox.checked = current;
  checkbox.addEventListener('change', () => callback(checkbox.checked));
  label.append(checkbox, node('span', '', title));
  return label;
}

function sourcePicker(title, sources, selected, callback) {
  const block = node('fieldset', 'source-picker');
  block.append(node('legend', '', title));
  if (!sources.length) block.append(note('Нет доступных источников.'));
  for (const { id, label } of sources) {
    block.append(check(label, selected.includes(id), checked => {
      if (checked && !selected.includes(id)) selected.push(id);
      if (!checked && selected.includes(id)) selected.splice(selected.indexOf(id), 1);
      callback?.();
    }));
  }
  const stale = selected.filter(id => !sources.some(source => source.id === id));
  if (stale.length) block.append(button(`Убрать недоступные источники (${stale.length})`, () => {
    for (const id of stale) selected.splice(selected.indexOf(id), 1);
    block.querySelector('button')?.remove();
    callback?.();
  }));
  return block;
}

const formatOptions = Object.entries(formats).map(([id, format]) => [id, format.label]);
const formatGuides = {
  mkv: 'MKV удобен для нескольких аудиодорожек. Проверьте, открывает ли его ваш редактор.',
  hybrid_mp4: 'Hybrid MP4 подходит для монтажа и загрузки. После завершения Workbench формирует обычный MP4.',
  hybrid_mov: 'Hybrid MOV подходит для монтажного процесса с QuickTime. После завершения Workbench формирует обычный MOV.',
  mp4: 'MP4 широко воспроизводится и поддерживается редакторами. Готовый файл появляется после завершения записи.',
  mov: 'MOV — контейнер QuickTime, распространённый в видеоредакторах.',
  fragmented_mp4: 'Фрагментированный MP4 хранит видео блоками. Некоторые редакторы требуют обычный MP4.',
  fragmented_mov: 'Фрагментированный MOV хранит видео блоками. Совместимость с редакторами зависит от приложения.',
  mpegts: 'MPEG-TS подходит для приложений, которые ожидают транспортный поток.',
  flv: 'FLV рассчитан на старые проигрыватели и поддерживает только одну звуковую дорожку.',
  hls: 'HLS создаёт плейлист .m3u8 и сегменты .ts. Для воспроизведения храните их вместе.',
};
const tabs = [
  ['general', 'Общие', 'general'], ['stream', 'Трансляция', 'network'], ['output', 'Вывод', 'output'],
  ['audio', 'Аудио', 'audio'], ['video', 'Видео', 'video'],
  ['hotkeys', 'Горячие клавиши', 'scan'], ['parallel', 'Параллельная запись', 'output'],
  ['privacy', 'Конфиденциальность', 'network'],
];

export function shortcut(event) {
  if (['Control', 'Alt', 'Shift', 'Meta', 'Escape', 'Tab'].includes(event.key) || !event.code) return '';
  const modifiers = [event.ctrlKey && 'Ctrl', event.altKey && 'Alt', event.shiftKey && 'Shift'].filter(Boolean);
  if (!modifiers.length && !/^F([1-9]|1[0-2])$/.test(event.code)) return '';
  return [...modifiers, event.code].join('+');
}

const shortcutText = value => value.replace(/\b(Key|Digit)([A-Z0-9])\b/g, '$2');

export function openSettings({ project, scene, stage, startTab, canvasId, actions, defaultAudioStatus, previewTheme, startupDevices, quick, devices, apply, registerKeys, editBroadcast }) {
  const dialog = $('settings-dialog');
  if (dialog.open) return;
  const body = $('settings-body');
  const nav = $('settings-nav');
  const alert = $('settings-alert');
  const output = readRecording(structuredClone({
    ...project.recording, mode: 'parallel', presets: scene.presets,
    outputs: scene.outputs.map(item => ({ ...item, enabled: stage.canvasIds.includes(item.id) })),
  }));
  const video = { ...project.settings };
  const streaming = readStreaming(project.streaming);
  const privacy = {updates:updateChecks(), nativeChat:allowNativeChat()};
  const streamChecks = {};
  let detection;
  function encoderFields(item) {
    const inherited = item !== output;
    const group = section(inherited ? 'Кодирование холста' : 'Кодирование записи');
    const choices = Object.entries(encoderNames);
    if (inherited) choices.unshift(['','Из вкладки «Вывод»']);
    const encoder = choose(choices,item.encoder || (inherited ? '' : 'auto'),value => {
      item.encoder = value;
      if (!modesFor(value).includes(item.rateControl)) item.rateControl = 'vbr';
      item.quality = qualityLimit(value) === 255 ? 96 : 22;
      draw();
    });
    encoder.className = 'record-encoder-select';
    const params = node('div');
    function draw() {
      const {encoder:id} = encodingFor(item,output);
      if (inherited && !item.encoder) return params.replaceChildren(note(encoderNames[id]));
      if (id === 'auto') return params.replaceChildren(note('Старый режим записи. Chromium выбирает обработчик самостоятельно. Для гарантированного выбора укажите кодировщик выше.'));
      const mode = choose(modesFor(id).map(key => [key,rateModes[key]]),item.rateControl,value => {
        item.rateControl = value;
        draw();
      });
      const fields = [field('Управление качеством',mode)];
      const quality = ['crf','cqp'].includes(item.rateControl);
      if (quality) {
        const level = control('number',item.quality,value => { item.quality = value; });
        level.min = 1;
        level.max = qualityLimit(id);
        fields.push(field(item.rateControl.toUpperCase() + ' · 1–' + level.max,level));
      }
      if (id===gpuId) return params.replaceChildren(columns(...fields),note(
        'Для нескольких холстов. КАДР передаёт на сохранение уже сжатое видео. Видеокарту выбирает система. Для проверки запустите «Проверить холсты вместе».'));
      params.replaceChildren(columns(...fields),note(quality
        ? 'Меньше число — выше качество. Битрейт и размер файла зависят от изображения. Оценка места на диске приблизительная.'
        : 'Битрейт задаётся во вкладке «Вывод». VBR допускает пики до 150% от цели.'));
    }
    draw();
    group.append(field('Кодировщик видео',encoder),params);
    return group;
  }

  function encoderCheck() {
    const status = note('');
    status.setAttribute('role','status');
    const result = note('');
    result.classList.add('encoder-result');
    result.setAttribute('role','status');
    const group = node('div','encoder-check');
    const scan = button('Обновить список',() => { detection = null; void detect(); });
    async function detect() {
      scan.disabled = test.disabled = true;
      status.textContent = 'Проверяю аппаратные кодировщики на тестовых кадрах…';
      try {
        detection ??= recordingApi('recording/encoders',{json:{}});
        const {available:found} = await detection;
        const available = [...found];
        try {
          const probes = await prepareGpuGroup({width:1280,height:720,fps:30,bitrate:4500},[{encoder:gpuId,rateControl:'vbr'}]);
          probes[0].close();
          available.unshift(gpuId);
        } catch { /* Leave the individual FFmpeg encoders available. */ }
        if (!group.isConnected) return;
        for (const select of body.querySelectorAll('.record-encoder-select')) {
          for (const option of select.options) if (hardware.includes(option.value) || option.value===gpuId) {
            option.disabled = !available.includes(option.value);
            option.textContent = encoderNames[option.value] + (option.disabled ? ' · недоступен' : '');
          }
        }
        status.textContent = available.length ? 'Проверено в 720p · ' + available.map(id => encoderNames[id]).join(', ')
          : 'Аппаратные кодировщики не запустились. Проверьте драйвер или выберите x264.';
      } catch (e) { status.textContent = e.message; }
      finally { scan.disabled = test.disabled = false; }
    }
    const test = button('Проверить холсты вместе',async () => {
      const enabled = output.outputs.filter(item => item.enabled);
      const outputs = enabled.map(item => ({...encodingFor(item,output),format:item.format || output.format}));
      const rates = bitratePlan(video,output);
      const data = {width:video.outputWidth,height:video.outputHeight,fps:rates.limit,bitrate:rates.videoRate,outputs};
      result.dataset.result = '';
      result.textContent = 'Проверяю одновременный запуск…';
      scan.disabled = test.disabled = true;
      try {
        const probes=await prepareGpuGroup(data,outputs);
        let tested;
        try {
          ({tested}=await recordingApi('recording/test',{json:data}));
          tested.push(...outputs.filter(out=>out.encoder===gpuId).map(()=>encoderNames[gpuId]));
        } finally {probes.forEach(probe=>probe?.close());}
        if (!result.textContent) return;
        result.dataset.result = 'success';
        const summary=[...new Set(tested)].map(label=>{
          const count=tested.filter(item=>item===label).length;
          return count>1 ? count+' × '+label : label;
        });
        result.textContent = tested.length ? 'Запустились одновременно · ' + summary.join(', ') + '. ' +
          (tested.length < enabled.length ? 'Холсты Chromium в тест не входят. ' : '') +
          'Устойчивый FPS зависит от сцены.' : 'Для проверки выберите аппаратный кодировщик или x264. Холсты Chromium в тест не входят.';
      } catch (e) { result.dataset.result = 'error'; result.textContent = e.message; }
      finally { scan.disabled = test.disabled = false; }
    });
    group.append(status,columns(test,scan),result);
    queueMicrotask(() => { if (group.isConnected) void detect(); });
    return group;
  }
  let tab = startTab ?? 'general';
  let engine;
  let engineError = '';
  let presetIndex = -1;
  let presetName = '';
  let presetsOpen = false;
  let applied = false;
  const focusedCanvas = output.outputs.find(item => item.id === canvasId);
  const expanded = new Set(focusedCanvas ? [focusedCanvas] : []);
  const scenes = project.scenes;
  const audioSources = [
    ...output.defaultAudio.map(source => ({ id: source.id, label: `Глобальные / ${source.name}` })),
    ...scenes.flatMap(scene => scene.sources.filter(canCarryAudio).map(source => ({ id: source.id, label: `${scene.name} / ${source.name}` }))),
  ];

  function error(text = '') {
    alert.hidden = !text;
    alert.textContent = text;
  }

  function rateStatus() {
    const panel = node('div', 'rate-panel');
    function refresh() {
      const result = bitratePlan(video, output);
      const format = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 1 });
      const storage = Number.isFinite(result.total) ? format.format(result.total * 3600 / 8_000_000) : '—';
      const videoRate = Number.isFinite(result.videoRate) ? format.format(result.videoRate / 1000) : '—';
      const summary = node('div', 'rate-head');
      summary.append(node('span', '', `Видео ${videoRate} Мбит/с`),
        node('span', '', `AAC ${result.audioRate} кбит/с на дорожку`), node('span', '', `Оценка ${storage} ГБ/ч по целевому битрейту`));
      panel.replaceChildren(summary, node('p', 'settings-note', 'Битрейт задаёт качество и нагрузку. При сохранении длинной записи приложение сверяет длительность потоков по временным меткам.'));
      for (const notice of result.notices) {
        const item = node('p', `rate-notice ${notice.level}`, notice.text);
        if (notice.level === 'load') item.setAttribute('role', 'status');
        panel.append(item);
      }
      return result;
    }
    return { panel, refresh };
  }

  const sections = {
    privacy() {
      return [
        node('h3','privacy-heading','Конфиденциальность'),
        section('Подключения на этом компьютере',
          ...(window.kadrDesktop?.updates ? [check('Проверять обновления через GitHub при запуске', privacy.updates, value => { privacy.updates = value; })] : []),
          check('Подключать аудиоустройства и камеры при запуске', startupDevices, value => { startupDevices = value; }),
          check('Разрешить встроенный чат Twitch с BetterTTV и 7TV', privacy.nativeChat, value => { privacy.nativeChat = value; }),
          note('При подключении встроенного чата BetterTTV и 7TV получают идентификатор канала. Отключение завершит этот сеанс чата. Веб-чат настраивается отдельно во вкладке «Трансляция».')),
        section('Аккаунт Twitch и локальные данные',
          note('Для проверки привязки КАДР обращается к Twitch при запуске и каждый час. Сеанс можно отозвать в настройках трансляции. Введённый вручную ключ удаляется отдельно.'),
          button('Настроить трансляцию', () => { tab = 'stream'; render(true); })),
        section('Документы КАДР',legalLinks(),
          note('Редакция ' + legalRevision + ' · Выбор хранится в локальном профиле. Для обращений — jfarm372@gmail.com')),
      ];
    },
    stream() { return [streamSettings(streaming, render, { node, field, choose, control, button, note, columns, withHelp, editBroadcast }, streamChecks)]; },
    general() {
      const theme = node('div', 'theme-options');
      const cards = [['dark', 'Тёмная'], ['light', 'Светлая']].map(([value, label]) => {
        const item = button('', () => {
          output.theme = value;
          previewTheme(value);
          for (const card of theme.children) card.setAttribute('aria-pressed', card.dataset.themeChoice === value);
        });
        item.dataset.themeChoice = value;
        item.setAttribute('aria-pressed', output.theme === value);
        const preview = node('span', 'theme-sample');
        preview.setAttribute('aria-hidden', 'true');
        preview.append(node('i'), node('i'), node('i'));
        item.append(preview, node('span', '', label));
        return item;
      });
      theme.append(...cards);
      return [
        node('h3', '', 'Интерфейс'),
        node('h4', '', 'Тема оформления'), theme,
        ...(window.kadrDesktop?.importProfiles ? [profileImporter(video, output, streaming, {node,button,note,choose,check})] : []),
        node('h4', '', 'Запуск одной кнопкой'),
        check('Сразу записывать в сохранённую папку', quick.record, value => { quick.record = value; }),
        check('Сразу выходить в эфир без подтверждения', quick.live, value => { quick.live = value; }),
        note('Только для кнопок «Начать запись» и «Начать трансляцию». Горячие клавиши и удалённые команды сохраняют подтверждение.'),
        node('h4', '', 'Производительность'),
        check('Показывать нагрузку CPU и GPU в строке состояния', output.showLoad, value => { output.showLoad = value; }),
        note('Предупреждение о высокой загрузке появляется во время записи, даже если показатели скрыты.'),
      ];
    },
    output() {
      const directory = control('text', output.directory, value => { output.directory = value; });
      directory.placeholder = engine?.directory ?? 'Видео / OBS Workbench';
      const report = rateStatus();
      const rate = control('number', video.bitrate, value => { video.bitrate = value; report.refresh(); });
      rate.min = MIN_VIDEO_RATE;
      rate.max = MAX_VIDEO_RATE;
      rate.step = 1;
      function updateRate() {
        const current = report.refresh();
        rate.readOnly = video.rateMode !== 'manual';
        rate.value = rate.readOnly ? current.suggestedVideo : video.bitrate;
        for (const card of profiles.children) card.setAttribute('aria-pressed', rate.readOnly && card.dataset.profile === video.rateProfile);
      }
      const mode = choose([['auto', 'Автоматический подбор'], ['manual', 'Ручной битрейт']], video.rateMode, value => { video.rateMode = value; updateRate(); });
      const profiles = node('div', 'bitrate-profiles');
      const { recommendations, limit } = bitratePlan(video, output);
      const format = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 1 });
      for (const [key, profile] of Object.entries(bitrateProfiles)) {
        const card = button('', () => {
          video.rateProfile = key;
          video.rateMode = mode.value = 'auto';
          updateRate();
        });
        card.dataset.profile = key;
        card.append(node('strong', '', profile.title), node('span', 'bitrate-value', `${format.format(recommendations[key] / 1000)} Мбит/с`),
          node('span', 'settings-note', profile.description));
        profiles.append(card);
      }
      updateRate();
      return [
        node('h3', '', 'Запись'),
        field('Папка записи', directory),
        recordingFormatField('Формат записи по умолчанию', output.format, false, value => { output.format = value; }),
        encoderFields(output), encoderCheck(),
        node('h4', '', `Битрейт для ${video.outputWidth} × ${video.outputHeight} при ${limit} FPS` +
          (limit < video.fps ? ` · цель ${video.fps} FPS` : '')), profiles,
        note('Рекомендации рассчитаны для H.264. Читаемость мелких деталей также зависит от исходника, разрешения и движения в кадре.'),
        columns(field('Режим битрейта видео', mode), field('Битрейт видео, кбит/с', rate)), report.panel,
        note(engine?.ffmpeg ? `Обработчик файлов: ${engine.ffmpeg}` : engineError || 'Проверяю наличие FFmpeg…'),
      ];
    },
    audio() {
      const report = rateStatus();
      const rate = choose(audioRates.map(rate => [rate, `${rate} кбит/с`]), output.audioRate, value => { output.audioRate = Number(value); report.refresh(); });
      function updateRate() {
        const current = report.refresh();
        rate.disabled = output.audioRateMode !== 'manual';
        rate.value = rate.disabled ? current.suggestedAudio : output.audioRate;
      }
      const mode = choose([['auto', 'Автоматический подбор'], ['manual', 'Ручной битрейт']], output.audioRateMode, value => { output.audioRateMode = value; updateRate(); });
      updateRate();
      return [
        node('h3', '', 'Глобальные аудиоустройства'),
        check('Подключать аудиоустройства и камеры при запуске', startupDevices, value => { startupDevices = value; }),
        note('КАДР сам восстанавливает каналы микшера. Если выключить автоподключение, устройства откроются при подготовке записи, запуске эфира или буфера повтора. Проверить канал отдельно можно через его меню в микшере.'),
        ...(window.kadrDesktop ? [devicePicker(output.defaultAudio, devices)] : output.defaultAudio.map(source => {
          const device = defaultAudioStatus(source.id)?.name;
          const label = device ? `По умолчанию (${device})` : 'По умолчанию (Windows)';
          return field(source.name, choose([['default', label], ['off', 'Отключено']], source.visible ? 'default' : 'off', value => { source.visible = value === 'default'; }));
        })),
        node('h3', '', 'Запись звука'),
        field('Частота дискретизации', choose(sampleRates.map(rate => [rate, `${rate / 1000} кГц`]), output.sampleRate, value => { output.sampleRate = Number(value); })),
        field('Каналы', choose([[1, 'Моно'], [2, 'Стерео']], output.channels, value => { output.channels = Number(value); updateRate(); })),
        columns(field('Режим битрейта AAC', mode), field('Битрейт AAC на дорожку', rate)), report.panel,
        note('В микшере задаются уровни и отключение звука. Источники каждой звуковой дорожки назначаются во вкладке «Параллельная запись».'),
      ];
    },
    video() {
      const sizes = resolutions.map(size => [size, size.replace('x', ' × ') + (size === '3840x2160' ? ' (4K UHD)' : '')]);
      const manual = control('number', video.fps, value => { video.fps = value; });
      manual.min = 1;
      manual.max = MAX_FPS;
      manual.step = 'any';
      const manualField = field('Частота кадров вручную, FPS', manual);
      const preset = choose(frameRates.map(fps => [fps, String(fps)]), frameRates.includes(video.fps) ? video.fps : 60, value => {
        video.fps = Number(value);
      });
      const presetField = field('Общие значения FPS', preset);
      function updateMode(value) {
        video.fpsMode = value;
        presetField.hidden = value === 'manual';
        manualField.hidden = value !== 'manual';
      }
      const fpsMode = choose([['preset', 'Общие значения'], ['manual', 'Вручную']], video.fpsMode, value => {
        if (value === 'preset') video.fps = Number(preset.value);
        else manual.value = video.fps;
        updateMode(value);
      });
      updateMode(video.fpsMode);
      return [
        node('h3', '', 'Холст и выход'),
        field('Базовое разрешение (холст)', choose(sizes, `${video.width}x${video.height}`, value => {
          [video.width, video.height] = value.split('x').map(Number);
        })),
        field('Выходное разрешение (запись)', choose(sizes, `${video.outputWidth}x${video.outputHeight}`, value => {
          [video.outputWidth, video.outputHeight] = value.split('x').map(Number);
        })),
        field('Режим выбора FPS', fpsMode), presetField, manualField,
        note(`Вручную можно задать от 1 до ${MAX_FPS} FPS. Это целевая частота. Фактическая запись зависит от источника и нагрузки.`),
      ];
    },
    hotkeys() {
      const rows = [node('h3', '', 'Горячие клавиши'), note('Нажмите F1–F12 или сочетание с Ctrl, Alt либо Shift. «Везде» включает команду в других приложениях. Старт записи и эфира требует подтверждения. Ctrl+Shift+F10 зарезервировано для повтора.')];
      const search = node('input', 'key-search');
      search.type = 'search';
      search.placeholder = 'Найти команду, сцену или сочетание';
      search.setAttribute('aria-label', search.placeholder);
      const empty = note('Совпадений нет. Измените запрос или очистите поиск.');
      empty.hidden = true;
      rows.push(search, empty);
      const items = [];
      function filterCommands() {
        const words = search.value.toLowerCase().trim().split(/\s+/);
        const showGroups = new Set();
        for (const { line, input, heading, action } of items) {
          const text = [action.label, action.group, input.value].join(' ').toLowerCase();
          line.hidden = !words.every(word => text.includes(word));
          if (!line.hidden) showGroups.add(heading);
        }
        for (const { heading } of items) heading.hidden = !showGroups.has(heading);
        empty.hidden = Boolean(showGroups.size);
      }
      search.oninput = filterCommands;
      let group, heading;
      for (const action of actions) {
        if (group !== action.group) {
          group = action.group;
          heading = node('h4', '', group);
          rows.push(heading);
        }
        const line = node('div', 'hotkey-row');
        const input = node('input');
        items.push({ line, input, heading, action });
        input.readOnly = true;
        input.value = shortcutText(output.hotkeys[action.id] ?? '');
        input.placeholder = 'Нажмите сочетание';
        input.setAttribute('aria-label', action.label);
        const global = check('Везде', output.globalKeys.includes(action.id), enabled => {
          output.globalKeys = output.globalKeys.filter(id => id !== action.id);
          if (enabled) output.globalKeys.push(action.id);
        });
        const box = global.querySelector('input');
        box.disabled = !input.value;
        box.setAttribute('aria-label', 'Везде · ' + action.label);
        input.addEventListener('keydown', event => {
          const key = shortcut(event);
          if (!key) return;
          event.preventDefault();
          event.stopPropagation();
          if (key === 'Ctrl+Shift+F10' || key === 'Ctrl+KeyZ') return error('Это сочетание зарезервировано для повтора или отмены рисования.');
          const conflict = actions.find(item => item.id !== action.id && output.hotkeys[item.id] === key);
          if (conflict) return error(`Сочетание уже назначено на «${conflict.label}».`);
          output.hotkeys[action.id] = key;
          box.disabled = false;
          input.value = shortcutText(key);
          error();
        });
        line.append(node('span', '', action.label), input);
        if (window.kadrDesktop) line.append(global);
        line.append(button('Очистить', () => {
          delete output.hotkeys[action.id];
          output.globalKeys = output.globalKeys.filter(id => id !== action.id);
          input.value = '';
          box.checked = false;
          box.disabled = true;
          error();
        }));
        rows.push(line);
      }
      return rows;
    },
    parallel() {
      const preset = choose([['-1', 'Выберите пресет'], ...output.presets.map((item, index) => [index, item.name])], presetIndex, value => { presetIndex = Number(value); });
      const title = control('text', presetName, value => { presetName = value; });
      title.maxLength = 96;
      const presetBar = node('div', 'settings-row');
      presetBar.append(field('Сохранённый пресет', preset), button('Загрузить', () => {
        if (presetIndex < 0) return error('Выберите пресет.');
        const incoming = structuredClone(output.presets[presetIndex].outputs);
        const main = incoming.find(item => item.kind === 'program');
        if (main) main.id = output.outputs[0].id;
        const existing = new Map(output.outputs.map(item => [item.id, { ...item, enabled: false }]));
        for (const item of incoming) existing.set(item.id, { ...item, sceneId: scene.id });
        output.outputs = [...existing.values()];
        expanded.clear();
        presetName = output.presets[presetIndex].name;
        render();
      }), button('Удалить', () => {
        if (presetIndex < 0) return error('Выберите пресет.');
        output.presets.splice(presetIndex, 1);
        presetIndex = -1;
        render();
      }));
      const store = node('div', 'settings-row');
      store.append(field('Имя пресета', title), button('Сохранить пресет', () => {
        const name = presetName.trim();
        if (!name) return error('Укажите имя пресета.');
        try { validateOutputs(); } catch (failure) { return error(failure.message); }
        const existing = output.presets.findIndex(item => item.name === name);
        const snapshot = { name, outputs: structuredClone(output.outputs) };
        if (existing >= 0) output.presets[existing] = snapshot;
        else {
          if (output.presets.length >= 30) return error('Доступно до 30 пресетов.');
          output.presets.push(snapshot);
        }
        presetIndex = existing >= 0 ? existing : output.presets.length - 1;
        render();
      }));
      const presets = node('details', 'preset-disclosure');
      presets.open = presetsOpen;
      const panel = node('div', 'preset-panel');
      panel.append(presetBar, store);
      presets.append(node('summary', '', 'Пресеты холстов'), panel);
      const cards = node('div', 'recording-cards');
      const count = node('span', 'recording-list-count');
      const updateCount = () => { count.textContent = `Включено ${output.outputs.filter(item => item.enabled).length} из ${MAX_OUTPUTS}`; };
      updateCount();
      for (const [index, item] of output.outputs.entries()) cards.append(outputCard(item, index, updateCount));
      const append = button('Добавить запись', () => {
        const item = { ...defaultOutput(), name: `Запись ${output.outputs.length + 1}`, kind: 'layers', sceneId: scene.id,
          enabled: output.outputs.filter(item => item.enabled).length < MAX_OUTPUTS };
        output.outputs.push(item);
        expanded.add(item);
        render();
        body.querySelector('.recording-card:last-child').scrollIntoView({ block: 'start' });
      });
      const heading = node('div', 'recording-list-heading');
      heading.append(node('h3', '', `Холсты · ${scene.name}`), count, append);
      return [heading, note(`Этап «${stage.name}». Откройте холст, чтобы включить его на этом этапе. Формат, слои и звук холста общие для всех этапов сцены.`),
        encoderCheck(), cards, presets];
    },
  };

  function recordingFormatField(label, selected, allowDefault, update) {
    const guide = note(formatGuides[selected || output.format]);
    guide.classList.add('format-guide');
    const choices = allowDefault ? [['', 'Из вкладки «Вывод»'], ...formatOptions] : formatOptions;
    const select = choose(choices, selected, value => {
      update(value);
      guide.textContent = formatGuides[value || output.format];
    });
    const block = node('div', 'format-field');
    block.append(withHelp(field(label, select), label,
      'Для нескольких дорожек обычно удобен MKV. Для монтажа и загрузки обычно подходит Hybrid MP4. FLV позволяет выбрать только одну дорожку; HLS сохраняет плейлист с отдельными сегментами.'), guide);
    return block;
  }

  function outputCard(item, index, updateCount) {
    const card = node('details', 'recording-card');
    card.open = expanded.has(item);
    card.addEventListener('toggle', () => {
      if (card.open) expanded.add(item);
      else expanded.delete(item);
    });
    const head = node('summary', 'recording-card-head');
    const title = node('strong');
    const summary = node('span', 'recording-summary');
    const state = node('span', 'recording-card-state');
    function updateSummary() {
      title.textContent = index === 0 ? 'Основной' : item.name.trim() || `Запись ${index + 1}`;
      const video = item.kind === 'program' ? 'Программа' : `Слои: ${item.sourceIds.length}`;
      const audio = { mix: 'Общий микс', tracks: `Дорожки: ${item.tracks.length}`, off: 'Без звука' }[item.audioMode];
      summary.textContent = `${video} · ${formats[item.format || output.format].label.split(' (')[0]} · ${audio}`;
      state.textContent = item.enabled ? 'Включён' : 'Выключен';
      state.dataset.armed = item.enabled;
    }
    updateSummary();
    const nameInput = control('text', item.name, value => { item.name = value; updateSummary(); });
    nameInput.maxLength = 96;
    const remove = button('Удалить запись', () => { expanded.delete(item); output.outputs.splice(index, 1); render(); });
    head.append(title, summary, state);
    const details = node('div', 'recording-card-body');
    const participation = check('Включить на этом этапе', item.enabled, value => {
      if (value && output.outputs.filter(item => item.enabled).length >= MAX_OUTPUTS) {
        participation.querySelector('input').checked = false;
        return error('На одном этапе можно записывать до пяти холстов одновременно.');
      }
      item.enabled = value;
      updateSummary();
      updateCount();
      error();
    });
    const file = section('Файл', participation, columns(field('Имя файла', nameInput), recordingFormatField('Формат файла', item.format, true, value => {
      item.format = value;
      updateSummary();
    })));
    const kind = choose([['program', 'Полная сцена'], ['layers', 'Выбранные слои']], item.kind, value => {
      item.kind = value;
      render();
    });
    file.append(encoderFields(item));
    kind.disabled = index === 0;
    const video = section('Изображение', withHelp(field('Видео', kind), 'Видео',
      '«Полная сцена» записывает все видимые источники сцены. «Выбранные слои» сохраняют только отметки в списке ниже с настройками этого холста.'));
    if (item.kind === 'layers') {
      const choices = scene.sources.filter(videoSource).map(source => ({ id: source.id, label: source.name }));
      const fill = check('Один источник — на весь холст', item.fill, value => { item.fill = value; });
      const enableFill = () => {
        fill.querySelector('input').disabled = item.sourceIds.length !== 1;
        item.layout = item.layout.filter(layer => item.sourceIds.includes(layer.id));
        updateSummary();
      };
      enableFill();
      video.append(withHelp(sourcePicker(item.layout.length ? 'Выбранные слои' : 'Слои в порядке сцены', choices, item.sourceIds, enableFill), 'Слои',
        'Например, отметьте фон, рамку и игру, чтобы записать их вместе. Для отдельного файла камеры добавьте второй выход и отметьте только камеру.'),
      withHelp(fill, 'Один источник на весь холст', 'Впишите одиночный источник в весь кадр с сохранением пропорций. Удобно для отдельного файла камеры, которая в основной сцене занимает только угол.'));
    }
    const audio = section('Аудио', withHelp(field('Звук', choose([['mix', item.kind === 'program' ? 'Общий микс программы' : 'Общий микс выбранных источников'],
      ['tracks', 'Назначить источники по дорожкам'], ['off', 'Без звука']], item.audioMode, value => {
      item.audioMode = value;
      item.removedAudio = false;
      if (value === 'tracks' && !item.tracks.length) item.tracks.push({ name: 'Дорожка 1', sourceIds: [] });
      render();
    })), 'Звук', 'Общий микс объединяет источники на одной дорожке. Для программы в него входят глобальные микрофон и звук рабочего стола. Выберите назначение по дорожкам, чтобы менять отдельные звуки при монтаже.'));
    if (item.removedAudio) {
      audio.append(note('После удаления источника убраны пустые дорожки. Проверьте назначение звука.'),
        button('Подтвердить текущий звук', () => { item.removedAudio = false; render(); }));
    }
    if (item.audioMode === 'tracks') {
      audio.append(note('Например, на дорожку 1 добавьте микрофон и игру для общего звука, а на дорожку 2 — только микрофон для монтажа.'));
      for (const [trackIndex, track] of item.tracks.entries()) {
        const row = node('div', 'settings-row');
        const title = control('text', track.name, value => { track.name = value; });
        title.maxLength = 72;
        const drop = button('Убрать дорожку', () => { item.tracks.splice(trackIndex, 1); render(); });
        row.append(field(`Дорожка ${trackIndex + 1}`, title), drop);
        const trackPanel = node('div', 'track-panel');
        trackPanel.append(row, sourcePicker('Звук на этой дорожке', audioSources, track.sourceIds));
        audio.append(trackPanel);
      }
      const append = button('Добавить дорожку', () => {
        item.tracks.push({ name: `Дорожка ${item.tracks.length + 1}`, sourceIds: [] });
        render();
      });
      append.disabled = item.tracks.length >= MAX_TRACKS;
      audio.append(append);
    }
    details.append(file, video, audio);
    if (index > 0) details.append(remove);
    card.append(head, details);
    return card;
  }

  function validateOutputs() {
    if (output.outputs.filter(item => item.enabled).length > MAX_OUTPUTS) throw Error('На одном этапе можно записывать до пяти холстов одновременно.');
    for (const [index, item] of output.outputs.entries()) {
      if (!item.enabled) continue;
      const label = item.name.trim() || `Запись ${index + 1}`;
      const profile = item.encoder ? item : output;
      const issue = formatError(profile.encoder,item.format || output.format);
      if (issue) throw Error(label + ' · ' + issue);
      if (['crf','cqp'].includes(profile.rateControl) && (!Number.isInteger(profile.quality) ||
          profile.quality < 1 || profile.quality > qualityLimit(profile.encoder))) throw Error(label + ' · Проверьте число качества.');
      if (item.kind === 'layers') {
        if ((!item.sourceIds.length && item.background === defaultBackground && !item.recordDrawings) ||
          !item.sourceIds.every(id => scene.sources.some(source => source.id === id && videoSource(source)))) {
          expanded.add(item);
          throw Error(`Для «${label}» выберите видеослой, цвет подложки или включите «Рисунки в запись» на холсте.`);
        }
      }
      if (item.audioMode === 'tracks') {
        const format = formats[item.format || output.format];
        if (item.tracks.length > (format.maxTracks ?? MAX_TRACKS)) {
          expanded.add(item);
          throw Error(`«${label}» допускает только одну звуковую дорожку в формате ${format.label}.`);
        }
        if (!item.tracks.length || item.tracks.some(track => !track.sourceIds.length || track.sourceIds.some(id => !audioSources.some(source => source.id === id)))) {
          expanded.add(item);
          throw Error(`Выберите доступный источник для каждой звуковой дорожки в «${label}».`);
        }
      }
    }
  }

  function render(resetScroll = false) {
    error();
    const scroll = resetScroll ? 0 : body.scrollTop;
    presetsOpen = body.querySelector('.preset-disclosure')?.open ?? presetsOpen;
    nav.replaceChildren(...tabs.map(([key, label, tone]) => {
      const item = button(label, () => { tab = key; render(true); });
      item.dataset.tone = tone;
      item.setAttribute('aria-pressed', tab === key);
      return item;
    }));
    body.dataset.tone = tabs.find(([key]) => key === tab)?.[2] ?? 'general';
    body.replaceChildren(...sections[tab]());
    body.scrollTop = scroll;
  }

  $('settings-apply').onclick = async () => {
    try {
      const profile = streaming.profiles[streaming.provider];
    if (profile.chat.target.trim() && !chatTarget(chatPlatform(streaming.provider, profile.address), profile.chat.target)) {
      tab = 'stream';
      (streamChecks[streaming.provider] ??= {}).section = 'chat';
      render();
      return error('Проверьте канал или ссылку чата для выбранной площадки.');
    }
      const platform = streamPlatforms[streaming.provider];
      if (!Number.isInteger(profile.bitrate) || profile.bitrate < 500 || profile.bitrate > platform.cap ||
          (profile.server === 'manual' && profile.address && !streamAddress(profile.address))) {
        tab = 'stream';
        render(true);
        throw Error(`Проверьте адрес RTMP(S) и битрейт эфира. Допустимый битрейт — от 500 до ${platform.cap} кбит/с.`);
      }
      if (!validFps(video.fps)) {
        tab = 'video';
        render(true);
        throw Error(`Укажите частоту кадров от 1 до ${MAX_FPS} FPS.`);
      }
      if (video.rateMode === 'manual' && (!Number.isInteger(video.bitrate) || video.bitrate < MIN_VIDEO_RATE || video.bitrate > MAX_VIDEO_RATE)) {
        tab = 'output';
        render(true);
        throw Error('Укажите целый битрейт видео от 500 до 400 000 кбит/с.');
      }
      try { validateOutputs(); } catch (failure) { tab = 'parallel'; render(true); throw failure; }
      if (!Number.isFinite(video.bitrate)) video.bitrate = bitratePlan(video, output).suggestedVideo;
      const recording = readRecording(output);
      if (window.kadrDesktop && registerKeys && recording.globalKeys.length) {
        $('settings-apply').disabled = true;
        const conflicts = await registerKeys(recording, actions);
        if (!dialog.open) return;
        if (conflicts.length) {
          tab = 'hotkeys';
          render();
          const first = actions.find(action => action.id === conflicts[0]);
          const input = [...body.querySelectorAll('.hotkey-row input[readonly]')].find(item => item.getAttribute('aria-label') === first?.label);
          input?.focus();
          return error('Windows не приняла сочетание для «' + first?.label + '». Оно занято или не поддерживается. Измените его или снимите «Везде».');
        }
      }
      apply(recording, video, readStreaming(streaming), startupDevices, quick, devices);
      savePrivacy(privacy);
      applied = true;
      dialog.close();
    } catch (failure) { error(failure.message); }
    finally { $('settings-apply').disabled = false; }
  };
  $('settings-cancel').onclick = () => dialog.close();
  $('settings-close').onclick = () => dialog.close();
  dialog.addEventListener('close', () => {
    if (!applied) previewTheme(project.recording.theme);
  }, { once: true });
  body.oninput = () => { const result = body.querySelector('.encoder-result'); if (result) result.textContent = ''; };
  render(true);
  dialog.showModal();
  nav.querySelector('[aria-pressed=true]')?.focus({ preventScroll: true });
  engineConfig().then(value => {
    engine = value;
    if (!value.ffmpeg) engineError = 'FFmpeg не найден. Добавьте ffmpeg.exe в PATH или в папку bin приложения.';
    if (dialog.open && tab === 'output') render();
  }).catch(failure => { engineError = failure.message; if (dialog.open && tab === 'output') render(); });
}
