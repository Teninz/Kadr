import { kText } from './i18n.js';
import { formats, MAX_TRACKS } from './recording-config.js';

const node = (tag, cls = '', text = '') => Object.assign(document.createElement(tag), { className: cls, textContent: text });
const button = (text, click) => Object.assign(node('button', '', text), { type: 'button', onclick: click });
function check(title, checked, onchange, disabled = false) {
  const box = Object.assign(node('input'), { type: 'checkbox', checked, title, disabled });
  box.setAttribute('aria-label', title);
  box.onchange = () => onchange(box.checked);
  return box;
}

export const canListen = source => ['microphone', 'media', 'application'].includes(source.type);
export const systemCapture = source => source.type === 'system' || source.captureAudio === true;
export function possibleEcho(sources) {
  const audible = sources.filter(s => s.visible && !s.muted && s.volume !== 0);
  return audible.some(systemCapture) && audible.some(s => s.type === 'application');
}
export const streamInputs = (sources, vod) => sources.filter(s =>
  s.sendLive !== false || vod && s.sendVod !== false || !['application', 'microphone', 'system'].includes(s.type));

export function applicationPicker(seed, title) {
  const element = node('div', 'field');
  const select = node('select');
  select.setAttribute('aria-label', kText('Приложение'));
  const hint = node('span', 'settings-note');
  let automatic = title.value;
  select.onchange = () => {
    if (!seed && select.value && title.value === automatic) title.value = automatic = select.selectedOptions[0].dataset.name;
  };
  const refresh = button(kText('Обновить список'), async () => {
    const key = select.value || seed?.appKey;
    refresh.disabled = true;
    select.replaceChildren(new Option(kText('Выберите приложение'), ''));
    hint.textContent = kText('Ищу открытые окна…');
    try {
      if (!window.kadrDesktop?.audioApps) throw Error(kText('Для захвата звука приложения нужен КАДР для Windows.'));
      const apps = await window.kadrDesktop.audioApps();
      for (const app of apps) {
        const option = new Option(app.name + '  ·  PID ' + app.id.split('.')[1], app.id);
        option.dataset.name = app.name;
        select.add(option);
      }
      if (key) {
        const same = apps.filter(a => a.id.split('.')[0] === key.split('.')[0]);
        if (apps.some(a => a.id === key)) select.value = key;
        else if (same.length === 1) select.value = same[0].id;
        else if (seed?.appKey === key) select.add(new Option(kText('Сохранённое приложение недоступно'), key, false, true));
      }
      hint.textContent = apps.length ? kText('Захватывается всё приложение, включая дочерние процессы. Чтобы не было эха, проверьте маршруты звука рабочего стола.') : kText('Откройте программу и обновите список.');
    } catch (error) { hint.textContent = error.message; }
    finally { refresh.disabled = false; }
  });
  element.append(select, refresh, hint);
  refresh.click();
  return { element, key: () => select.value };
}

// Keep the monitor separate from the recording graph and never open playback on profile load.
export class MonitorOutput {
  constructor(media, resolve, report) {
    Object.assign(this, { media, resolve, report });
  }
  get active() { return Boolean(this.mix); }
  update() { this.mix?.update(); }
  stop() {
    if (!this.active) return;
    this.player.onerror = null;
    this.player.pause();
    this.player.srcObject = null;
    this.mix.dispose();
    this.mix = this.player = null;
  }
  async set(sink, level) {
    if (!sink) return this.stop();
    if (this.active && this.sink === sink) { this.player.volume = level; return; }
    await this.media.audio();
    const player = new Audio();
    player.volume = level;
    const mix = this.media.recordingMix(this.resolve);
    try {
      await player.setSinkId(sink);
      player.srcObject = new MediaStream([mix.track]);
      await player.play();
    } catch {
      player.srcObject = null;
      mix.dispose();
      throw Error(kText('Не удалось включить прослушивание. Выберите доступное устройство вывода.'));
    }
    this.stop();
    Object.assign(this, { player, sink, mix });
    player.onerror = () => { this.stop(); this.report(kText('Прослушивание остановлено. Проверьте устройство вывода.')); };
  }
}

export function fileRoute(item, tracks, format) {
  const max = formats[item.format || format].maxTracks ?? MAX_TRACKS;
  const assigned = tracks.filter(t => t.sourceIds.length).map(t => ({ name: t.name, sourceIds: [...new Set(t.sourceIds)] }));
  if (assigned.length > max) throw Error(kText('Для «') + item.name + kText('» доступно дорожек · ') + max);
  return { audioMode: assigned.length ? 'tracks' : 'off', tracks: assigned, removedAudio: false };
}

export function routingEditor({ project, scene, channels, audioRoutes, active, recording, streaming, headphones }) {
  const element = node('div', 'audio-routing');
  const rows = new Map(channels.map(s => [s.id, { source: s, live: s.sendLive !== false,
    vod: s.sendVod !== false, listen: canListen(s) && !!s.listen }]));
  const files = scene.outputs.map(item => {
    const tracks = audioRoutes(scene, item).map(t => {
      const sources = t.resolveSources();
      for (const source of sources) if (!rows.has(source.id)) rows.set(source.id, { source, external: true });
      return { name: t.name, sourceIds: sources.map(s => s.id) };
    });
    if (!tracks.length) tracks.push({ name: kText('Дорожка 1'), sourceIds: [] });
    return { item, tracks, mode: item.audioMode, max: formats[item.format || project.recording.format].maxTracks ?? MAX_TRACKS };
  });
  const canvas = node('select');
  canvas.setAttribute('aria-label', kText('Холст записи'));
  for (const { item } of files) canvas.add(new Option(item.name + (active.includes(item) ? '' : kText(' · вне этапа')), item.id));
  if (active.length) canvas.value = active[0].id;
  const file = () => files[canvas.selectedIndex];
  const mode = node('select');
  mode.setAttribute('aria-label', kText('Звук файла'));
  mode.add(new Option(kText('Общий микс'), 'mix'));
  mode.add(new Option(kText('По дорожкам'), 'tracks'));
  mode.add(new Option(kText('Без звука'), 'off'));
  mode.disabled = recording;
  mode.onchange = () => {
    const f = file();
    f.mode = mode.value;
    f.changed = true;
    if (f.mode !== 'tracks') {
      const routes = audioRoutes(scene, f.item, f.mode);
      f.tracks = [{ name: kText('Общий звук'), sourceIds: routes.flatMap(t => t.resolveSources().map(s => s.id)) }];
    }
    render();
  };
  const add = button(kText('+ Дорожка'), () => {
    const f = file();
    if (f.tracks.length >= f.max) return;
    f.tracks.push({ name: kText('Дорожка ') + (f.tracks.length + 1), sourceIds: [] });
    f.mode = 'tracks';
    render();
  });
  const top = node('div', 'routes-top');
  top.append(node('strong', '', kText('Холст записи')), canvas, mode, add);
  const vodLabel = node('label', 'checkbox');
  const vod = check(kText('Отдельный звук архива Twitch'), !!project.twitchVod, render, streaming);
  vodLabel.append(vod, kText('Отдельный звук архива Twitch · β'));
  const vodNote = node('span', 'settings-note', project.streaming.provider === 'twitch'
    ? kText('Снимите отметку в «Архиве», чтобы оставить канал только в прямом эфире.')
    : kText('Вторая дорожка отправляется только при трансляции на Twitch.'));
  const table = node('table');
  const pane = node('div', 'routes-pane');
  pane.append(table);
  const help = node('div', 'settings-note');
  const warning = node('div', 'routes-warning');
  const sink = node('select');
  sink.setAttribute('aria-label', kText('Устройство прослушивания'));
  sink.add(new Option(kText('Выключено'), ''));
  sink.add(new Option(kText('Системное устройство'), 'default'));
  const last = headphones.active ? headphones.sink : localStorage.getItem('kadr-monitor-output');
  if (last && last !== 'default') sink.add(new Option(kText('Сохранённое устройство'), last));
  if (headphones.active) sink.value = last;
  navigator.mediaDevices.enumerateDevices().then(devices => {
    for (const d of devices.filter(d => d.kind === 'audiooutput' && d.deviceId && !['default', 'communications'].includes(d.deviceId))) {
      const option = [...sink.options].find(o => o.value === d.deviceId);
      const label = d.label || kText('Выход ') + (sink.length - 1);
      if (option) option.textContent = label;
      else sink.add(new Option(label, d.deviceId));
    }
  }).catch(() => {});
  const level = Object.assign(node('input'), { type: 'range', min: 0, max: 100,
    value: headphones.active ? Math.round(headphones.player.volume * 100) : localStorage.getItem('kadr-monitor-level') ?? 35 });
  level.setAttribute('aria-label', kText('Громкость прослушивания'));
  const percent = node('output');
  level.oninput = () => { percent.textContent = level.value + '%'; };
  level.oninput();
  const bottom = node('div', 'routes-bottom');
  bottom.append(node('strong', '', kText('Прослушивание')), sink, level, percent);
  function warn() {
    const audible = [...rows.values()].filter(r => r.source.visible && !r.source.muted && r.source.volume !== 0);
    const duplicate = group => possibleEcho(group.map(r => r.source));
    const risks = [];
    if (duplicate(audible.filter(r => r.live))) risks.push(kText('эфир'));
    if (vod.checked && duplicate(audible.filter(r => r.vod))) risks.push(kText('архив Twitch'));
    for (const f of files) if (f.tracks.some(t => duplicate(audible.filter(r => t.sourceIds.includes(r.source.id))))) risks.push(f.item.name);
    const notes = [];
    if (risks.length) notes.push(kText('Звук приложения может дублироваться через системный захват в следующих миксах — ') + risks.join(', ') + '.');
    if (sink.value && audible.some(r => systemCapture(r.source))) notes.push(kText('Выберите наушники, звук которых не захватывается как системный. Иначе прослушивание попадёт в запись или эфир.'));
    if (!sink.value && audible.some(r => r.listen)) notes.push(kText('Для прослушивания выберите устройство вывода.'));
    if (channels.length && !audible.some(r => r.live)) notes.push(kText('В эфире нет включённых каналов.'));
    if (vod.checked && !audible.some(r => r.vod)) notes.push(kText('В архиве Twitch будет тишина.'));
    warning.textContent = notes.join(' ');
    warning.hidden = !notes.length;
  }
  function render() {
    const f = file();
    mode.value = f.mode;
    add.disabled = recording || f.tracks.length >= f.max;
    table.replaceChildren();
    const header = table.createTHead().insertRow();
    for (const label of [kText('Канал'), kText('Эфир'), kText('Архив'), kText('Слушать'), ...f.tracks.map((t, i) => kText('Файл ') + (i + 1))]) {
      const th = node('th', '', label);
      if (header.cells.length >= 4) th.title = f.tracks[header.cells.length - 4].name;
      header.append(th);
    }
    const body = table.createTBody();
    for (const row of rows.values()) {
      const s = row.source;
      const tr = body.insertRow();
      const name = tr.insertCell();
      name.textContent = name.title = s.name;
      if (row.external || !s.visible || s.muted) name.append(node('small', '', row.external ? kText(' · из другой сцены') : kText(' · выключен')));
      for (const [key, title, disabled] of [['live', kText('Эфир')], ['vod', kText('Архив Twitch'), !vod.checked], ['listen', kText('Прослушивание'), !canListen(s)]]) {
        const cell = tr.insertCell();
        if (row.external || key === 'listen' && disabled) {
          cell.textContent = '—';
          cell.title = row.external ? kText('Вне программы') : kText('Повторный вывод системного звука вызывает эхо');
        } else cell.append(check(s.name + ' · ' + title, row[key], value => { row[key] = value; warn(); }, disabled));
      }
      f.tracks.forEach((track, i) => {
        tr.insertCell().append(check(s.name + kText(' · Файл ') + (i + 1) + ' · ' + track.name, track.sourceIds.includes(s.id), value => {
          track.sourceIds = track.sourceIds.filter(id => id !== s.id);
          if (value) track.sourceIds.push(s.id);
          mode.value = f.mode = 'tracks';
          f.changed = true;
          warn();
        }, recording));
      });
    }
    help.textContent = recording ? kText('Остановите запись, чтобы изменить дорожки файла.') :
      kText('В одном столбце каналы смешиваются. Пустые дорожки пропускаются. Изменение столбца файла закрепит состав его каналов.');
    if (!rows.size) help.textContent = kText('Добавьте аудиоисточники в микшере.');
    warn();
  }
  sink.onchange = warn;
  canvas.onchange = render;
  element.append(top, vodLabel, vodNote, pane, help, bottom,
    node('div', 'settings-note', kText('Уровень прослушивания не влияет на запись. Вывод включается на текущий сеанс после применения.')), warning);
  render();
  return { element, async apply() {
    const changes = files.filter(f => f.changed).map(f => [f.item, f.mode === 'tracks'
      ? fileRoute(f.item, f.tracks, project.recording.format) : { audioMode: f.mode, removedAudio: false }]);
    if (sink.value && ![...rows.values()].some(r => r.listen)) throw Error(kText('Отметьте каналы в столбце «Слушать» или выключите прослушивание.'));
    await headphones.set(sink.value, Number(level.value) / 100);
    if (sink.value) localStorage.setItem('kadr-monitor-output', sink.value);
    localStorage.setItem('kadr-monitor-level', level.value);
    for (const r of rows.values()) if (!r.external) Object.assign(r.source, { sendLive: r.live, sendVod: r.vod, listen: r.listen });
    for (const [item, props] of changes) Object.assign(item, props);
    project.twitchVod = vod.checked;
  } };
}
