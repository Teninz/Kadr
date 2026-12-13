import { kText, kFmt, translateMarkup } from '../ui/i18n.js';
translateMarkup(document.body);
document.title=kText(document.title);
const list = document.getElementById('capture-list');
const confirm = document.getElementById('confirm');
const buttons = [...document.querySelectorAll('#types button')];
let data;
let chosen = null;

function show(type) {
  chosen = null;
  confirm.disabled = true;
  for (const button of buttons) button.setAttribute('aria-pressed', button.dataset.type === type);
  const entries = data?.sources.filter(source => source.id.startsWith(type)) ?? [];
  list.replaceChildren(...entries.map((source, index) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'source';
    button.setAttribute('aria-pressed', 'false');
    const label = type === 'screen:' ? kFmt`Экран ${index + 1}` : source.name;
    const preview = document.createElement(source.thumbnail ? 'img' : 'div');
    preview.className = 'thumbnail';
    if (source.thumbnail) {
      preview.alt = '';
      preview.src = source.thumbnail;
    }
    const name = document.createElement('span');
    name.textContent = label;
    button.append(preview, name);
    button.title = label;
    button.addEventListener('click', () => {
      list.querySelector('[aria-pressed=true]')?.setAttribute('aria-pressed', 'false');
      button.setAttribute('aria-pressed', 'true');
      chosen = source.id;
      confirm.disabled = false;
    });
    button.addEventListener('dblclick', () => confirm.click());
    if (source.id === data.preferred) {
      button.setAttribute('aria-pressed', 'true');
      chosen = source.id;
      confirm.disabled = false;
    }
    return button;
  }));
  if (!entries.length) {
    const empty = document.createElement('p');
    empty.className = 'empty';
    empty.textContent = type === 'screen:' ? kText('Доступных экранов нет.') : kText('Доступных окон нет.');
    list.append(empty);
  }
}

document.getElementById('cancel').onclick = () => window.capturePicker.select(null, false);
confirm.onclick = () => window.capturePicker.select(chosen, document.getElementById('system-audio').checked);
document.addEventListener('keydown', event => {
  if (event.key === 'Escape') window.capturePicker.select(null, false);
});
for (const button of buttons) button.onclick = () => show(button.dataset.type);
window.capturePicker.list().then(response => {
  data = response;
  document.documentElement.dataset.theme = data?.dark ? 'dark' : 'light';
  document.getElementById('audio-option').hidden = !data?.audio;
  if (data?.game) {
    document.getElementById('types').hidden = true;
    document.querySelector('h1').textContent = data.fullscreen ? kText('Выберите монитор с игрой') : kText('Выберите окно игры');
  }
  show(data?.game && !data.fullscreen ? 'window:' : 'screen:');
});
