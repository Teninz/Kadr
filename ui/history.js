import { kText, kFmt } from './i18n.js';
import { engineConfig, recordingApi } from './recording.js';
import { folderButton } from './recovery.js';

function node(tag, name, text = '') {
  const el = document.createElement(tag);
  el.className = name;
  el.textContent = text;
  if (tag === 'button') el.type = 'button';
  return el;
}

function timestamp(seconds) {
  return [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60]
    .map(n => String(n).padStart(2, '0')).join(':');
}

// Reports in the local history may have been written in a previous session.
export function diagnosticWarning(text) {
  let match = /^Дорожка (\d+) расходится с видео на (\d+) мс\./.exec(text);
  if (match) return kFmt`Дорожка ${match[1]} расходится с видео на ${match[2]} мс. Проверьте этот файл.`;
  match = /^Не удалось измерить длину аудиодорожки (\d+)\./.exec(text);
  if (match) return kFmt`Не удалось измерить длину аудиодорожки ${match[1]}.`;
  match = /^Пропущено кадров GPU: (\d+)\./.exec(text);
  if (match) return kFmt`Пропущено кадров GPU: ${match[1]}. Уменьшите FPS или число записей.`;
  match = /^Повторено кадров: (\d+) из (\d+)\./.exec(text);
  if (match) return kFmt`Повторено кадров: ${match[1]} из ${match[2]}. Проверьте нагрузку или снизьте FPS.`;
  return kText(text);
}

export function diagnosticLines(stats, sync) {
  const lines = [];
  if (stats) {
    const dropped = stats.dropped != null;
    const count = dropped ? stats.dropped : stats.repeated;
    const total = stats.frames + (dropped ? count : 0);
    const ratio = count && total ? ' (' + (100 * count / total).toFixed(2) + '%)' : '';
    lines.push(stats.encoder + kText(' · кадров ') + stats.frames +
      (dropped ? kText(' · пропущено ') : kText(' · повторено ')) + count + ratio);
  }
  const gap = sync?.longestGap;
  if (gap) {
    const at = timestamp(Math.floor(gap.at / 1000));
    lines.push(kFmt`Задержка отрисовки ${gap.ms} мс на ${at}`);
  }
  const signed = n => (n > 0 ? '+' : '') + n;
  if (Number.isFinite(sync?.videoDeltaMs)) lines.push(kFmt`Видео относительно таймера: ${signed(sync.videoDeltaMs)} мс`);
  for (const { track, driftMs } of sync?.tracks ?? []) {
    lines.push(sync.corrected?.some(change => change.track === track)
      ? kFmt`Дорожка ${track} до коррекции: ${signed(driftMs)} мс`
      : kFmt`Дорожка ${track} относительно таймера: ${signed(driftMs)} мс`);
  }
  return lines;
}

function details(item) {
  const duration = timestamp(Math.round(item.duration / 1000));
  const date = new Date(item.date).toLocaleString(globalThis.document?.documentElement?.lang || 'ru-RU', { dateStyle: 'short', timeStyle: 'short' });
  const size = item.bytes < 1048576 ? Math.ceil(item.bytes / 1024) + kText(' КБ') : (item.bytes / 1048576).toFixed(1) + kText(' МБ');
  return [date, item.duration && duration, item.path.endsWith('.m3u8') ? kText('HLS · плейлист ') + size : size].filter(Boolean).join(' · ');
}

export function showHistory(openDialog) {
  const panel = node('div', 'take-history');
  const search = node('input', 'history-search');
  search.type = 'search';
  search.placeholder = kText('Найти по сцене, этапу или имени файла');
  search.setAttribute('aria-label', search.placeholder);
  const list = node('div', 'history-list');
  const preview = node('div', 'history-preview');
  const info = node('div', 'settings-note', kText('Загружаю записи…'));
  panel.append(search, info, list, preview);
  let url, controller;
  let items = [];
  function reset() {
    controller?.abort();
    preview.querySelector('video')?.pause();
    preview.replaceChildren();
    if (url) URL.revokeObjectURL(url);
    url = undefined;
  }
  function show(item, row) {
    reset();
    for (const button of list.children) button.setAttribute('aria-pressed', button === row);
    const label = node('strong', '', item.name);
    const path = node('div', 'settings-note', item.path);
    const player = node('div', 'history-player');
    const view = node('button', 'history-play', kText('▶  Предпросмотр · до 6 с'));
    const controls = node('div', 'recovery-actions');
    controls.append(view);
    if (window.kadrDesktop) controls.append(folderButton(item.folder));
    const format = item.path.split('.').at(-1).toUpperCase();
    player.hidden = true;
    preview.append(label, node('div', '', format + ' · ' + details(item)), controls, player);
    for (const warning of item.warnings ?? []) preview.append(node('div', 'take-warning', diagnosticWarning(warning)));
    const lines = diagnosticLines(item.stats, item);
    if (lines.length) {
      const report = node('details', 'history-report');
      report.open = Boolean(item.warnings?.length || item.longestGap || item.corrected?.length);
      report.append(node('summary', '', kText('Кадры и синхронизация')));
      for (const text of lines) report.append(node('div', '', text));
      preview.append(report);
    }
    preview.append(path);
    preview.scrollTop = 0;
    view.onclick = async () => {
      view.disabled = true;
      player.hidden = false;
      controller = new AbortController();
      const { signal } = controller;
      player.textContent = kText('Готовлю фрагмент…');
      try {
        const { token } = await engineConfig();
        const response = await fetch('/api/history/preview', { method: 'POST', signal,
          headers: { 'X-Workbench-Token': token, 'Content-Type': 'application/json' }, body: JSON.stringify({ id: item.id }) });
        if (!response.ok) throw Error((await response.json()).error);
        const data = await response.blob();
        if (signal.aborted) return;
        const video = node('video', '');
        video.controls = true;
        video.muted = true;
        video.src = url = URL.createObjectURL(data);
        player.replaceChildren(video);
        await video.play();
        view.remove();
      } catch (error) {
        if (!signal.aborted) { player.textContent = error.message; view.disabled = false; }
      }
    };
  }
  function render() {
    reset();
    const query = search.value.trim().toLowerCase();
    const matches = items.filter(item => [item.kind, item.scene, item.stage, item.name, item.path].join(' ').toLowerCase().includes(query));
    info.textContent = items.length ? kText('Показано ') + matches.length + kText(' из ') + items.length + kText(' · Последние 100 файлов') : kText('Здесь появятся записи, повторы и восстановленные файлы.');
    list.replaceChildren(...matches.map(item => {
      const row = node('button', 'history-row');
      if (item.warnings?.length) row.append(node('small', 'take-warning', kFmt`Есть предупреждения · ${item.warnings.length}`));
      row.append(node('small', '', [item.kind, item.scene, item.stage].filter(Boolean).join(' / ')),
        node('strong', '', item.name), node('small', 'settings-note', details(item)));
      row.onclick = () => show(item, row);
      return row;
    }));
    if (matches.length) show(matches[0], list.firstChild);
    else preview.textContent = query ? kText('Совпадений нет') : kText('История пока пуста');
  }
  openDialog(kText('История записей'), [panel], () => {}, kText('Закрыть'), true, reset);
  search.oninput = render;
  recordingApi('history').then(data => { items = data; if (panel.isConnected) render(); })
    .catch(error => { info.textContent = error.message; });
}
