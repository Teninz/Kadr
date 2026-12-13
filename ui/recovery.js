import { kText } from './i18n.js';
import { recordingApi } from './recording.js';

const $ = id => document.getElementById(id);
function node(tag, text = '', className = '') {
  const el = document.createElement(tag);
  el.className = className;
  el.textContent = text;
  if (tag === 'button') el.type = 'button';
  return el;
}

export function folderButton(path) {
  const button = node('button', kText('Открыть папку'));
  button.onclick = async () => {
    try { await window.kadrDesktop.openRecordFolder(path); }
    catch { button.textContent = kText('Папка недоступна'); }
  };
  return button;
}

export let recovering = false;
export async function showRecovery({ automatic, directory, idle, openDialog, message }) {
  if (recovering || !idle()) {
    if (!automatic) message(kText('Сначала завершите запись и трансляцию.'), true);
    return;
  }
  const pending = await recordingApi('unfinished', { json: {} });
  if (automatic && !pending.length) return;
  if ($('dialog').open || $('settings-dialog').open || !idle()) {
    if (pending.length) message(kText('Есть незавершённые записи. Откройте «Проект → Восстановить записи».'), true);
    return;
  }
  const list = node('div', '', 'recovery-list');
  const info = node('p', kText('Читаемые фрагменты будут собраны в новые MKV рядом с исходниками. Последние секунды могут быть потеряны. Исходные данные сохранятся.'), 'settings-note');
  const search = node('button', kText('Найти в папке…'));
  search.hidden = !window.kadrDesktop;
  function display(entries) {
    list.replaceChildren();
    if (!entries.length) list.append(node('p', kText('Незавершённых записей не найдено. Для старых версий выберите папку записей или отдельного этапа.'), 'settings-note'));
    for (const entry of entries) {
      const card = node('section', '', 'recovery-entry');
      const actions = node('div', '', 'recovery-actions');
      const restore = node('button', kText('Восстановить'));
      const dismiss = node('button', kText('Не напоминать'));
      dismiss.title = kText('Фрагменты останутся в папке. Их можно будет найти вручную.');
      dismiss.onclick = async () => {
        dismiss.disabled = true;
        try {
          await recordingApi('forget-reminder', { json: { id: entry.id } });
          card.remove();
          if (!list.childElementCount) display([]);
        } catch (error) { report.textContent = error.message; }
        finally { dismiss.disabled = false; }
      };
      actions.append(restore);
      if (window.kadrDesktop) actions.append(folderButton(entry.folder));
      actions.append(dismiss);
      const report = node('div', '', 'recovery-report');
      report.setAttribute('role', 'status');
      card.append(node('strong', entry.title), node('span', entry.names.join(' · ')),
        node('small', new Date(entry.date).toLocaleString(globalThis.document?.documentElement?.lang || 'ru-RU') + ' · ' + entry.folder, 'settings-note'), actions, report);
      restore.onclick = async () => {
        if (recovering || search.disabled) return;
        const buttons = [...$('dialog').querySelectorAll('button:not(:disabled)')];
        for (const button of buttons) button.disabled = true;
        recovering = true;
        report.textContent = kText('Проверяю фрагменты и собираю файлы…');
        try {
          const result = await recordingApi('recover', { json: { id: entry.id } });
          report.replaceChildren();
          for (const file of result.results) {
            report.append(node('div', file.name + ' · ' + (file.error || file.path), file.error ? 'take-warning' : ''));
            for (const warning of file.warnings) report.append(node('div', warning, 'take-warning'));
          }
          actions.replaceChildren();
          if (!result.complete) actions.append(restore, dismiss);
          if (window.kadrDesktop) actions.append(folderButton(result.folder));
        } catch (error) { report.textContent = error.message; }
        finally {
          recovering = false;
          for (const button of buttons) button.disabled = false;
        }
      };
      list.append(card);
    }
  }
  search.onclick = async () => {
    search.disabled = true;
    try {
      const selected = await window.kadrDesktop.selectDirectory(directory);
      if (selected) {
        search.textContent = kText('Ищу фрагменты…');
        display(await recordingApi('unfinished', { json: { directory: selected } }));
      }
    } catch (error) { info.textContent = error.message; }
    finally { search.disabled = false; search.textContent = kText('Найти в папке…'); }
  };
  display(pending);
  openDialog(kText('Восстановить записи'), [info, list, search], () => {}, kText('Готово'), true);
}
