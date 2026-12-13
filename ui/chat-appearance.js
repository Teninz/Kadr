import { kText } from './i18n.js';
import { fonts, layouts, ranges, readAppearance, readLibrary, section, themes } from './chat-themes.js';
export { readAppearance };
const storageKey = 'kadr-chat-appearance';

function stored() {
  try { return JSON.parse(localStorage.getItem(storageKey)); } catch { return null; }
}
export function loadAppearance() { return readAppearance(stored()); }
export function saveAppearance(style, library = stored()?.library) {
  localStorage.setItem(storageKey, JSON.stringify({ ...readAppearance(style), library: readLibrary(library) }));
}

export function stylePanel(panel, style) {
  const values = {
    size: style.panelSize + 'px', spacing: style.spacing + 'px', font: fonts[style.panelFont],
    radius: style.panelRadius + 'px', gap: style.panelGap + 'px',
    text: style.panelText, user: style.panelName, background: style.panelBackground, accent: style.panelAccent,
  };
  for (const [key, value] of Object.entries(values)) {
    const color = value.startsWith('#');
    panel.style.setProperty('--chat-' + key, color && !style.panelCustom ? '' : value);
  }
  Object.assign(panel.dataset, { chatTheme: style.panelTheme, times: style.times, layout: style.panelLayout,
    stacked: style.panelStack, custom: style.panelCustom });
}

export function clockLabel(value) {
  const date = new Date(value);
  return value && Number.isFinite(date.valueOf()) ? date.toLocaleTimeString(globalThis.document?.documentElement?.lang || 'ru-RU', { hour: '2-digit', minute: '2-digit' }) : '';
}

const segmenter = new Intl.Segmenter('ru', { granularity: 'grapheme' });
function layoutMessage(ctx, runs, style, maxWidth) {
  const positions = [];
  let x = 0, row = 0, widest = 0;
  const next = () => { row++; x = 0; };
  const place = (run, span) => {
    if (x && x + span > maxWidth) next();
    if (!x && !run.image && !run.text.trim()) return;
    positions.push({ ...run, x, row, span });
    x += span;
    widest = Math.max(x, widest);
  };
  const icon = Math.ceil(style.overlaySize * 1.14);
  for (const run of runs) {
    ctx.font = (run.author || style.bold ? '700 ' : '400 ') + style.overlaySize + 'px "' + fonts[style.font] + '", sans-serif';
    if (run.image) {
      place({ ...run, icon }, Math.min(80, icon * run.image.naturalWidth / run.image.naturalHeight));
      continue;
    }
    const text = { ...run, font: ctx.font };
    const width = ctx.measureText(run.text).width;
    if (width <= maxWidth) place(text, width);
    else for (const { segment } of segmenter.segment(run.text)) {
      place({ ...text, text: segment }, ctx.measureText(segment).width);
    }
    if (run.author && style.stack) next();
  }
  return { positions, rows: (positions.at(-1)?.row ?? 0) + 1, widest };
}

export function paintOverlay(canvas, messages, style, runsFor) {
  const ctx = canvas.getContext('2d');
  const { width, height } = canvas;
  ctx.clearRect(0, 0, width, height);
  ctx.save();
  ctx.textBaseline = 'middle';
  const inset = Math.max(12, style.padding + 6, Math.ceil(style.radius / 2));
  const lineHeight = Math.ceil(style.overlaySize * 1.4);
  let y = height - 2;
  for (const message of messages.slice(-style.overlayCount).reverse()) {
    const runs = runsFor(message);
    const author = { text: message.user + (style.stack ? '' : ': '), author: true };
    const { positions, rows, widest } = layoutMessage(ctx, style.names ? [author, ...runs] : runs, style, width - inset * 2);
    const h = rows * lineHeight + 2 * style.padding;
    const top = y - h;
    if (top < 0 && y < height - 2) break;
    const w = style.layout === 'bubble' ? Math.min(width, Math.ceil(widest + 2 * inset)) : width;
    if (style.layout !== 'plain') {
      ctx.save();
      ctx.beginPath();
      const radius = style.layout === 'bubble' ? [style.radius, style.radius, style.radius, 2] : style.radius;
      ctx.roundRect(1, top + 1, w - 2, h - 2, radius);
      ctx.fillStyle = style.background;
      ctx.globalAlpha = style.overlayOpacity / 100;
      ctx.fill();
      ctx.globalAlpha = 1;
      if (style.layout === 'card') {
        ctx.lineWidth = 2;
        ctx.strokeStyle = style.accent;
        ctx.stroke();
      }
      if (style.layout === 'bar') {
        ctx.clip();
        ctx.fillStyle = style.accent;
        ctx.fillRect(0, top, 6, h);
      }
      ctx.restore();
    }
    ctx.save();
    if (style.shadow) { ctx.shadowColor = '#000'; ctx.shadowBlur = 5; ctx.shadowOffsetY = 2; }
    for (const run of positions) {
      const center = top + style.padding + (run.row + .5) * lineHeight;
      const x = inset + run.x;
      if (run.image) ctx.drawImage(run.image, x, center - run.icon / 2, run.span, run.icon);
      else {
        ctx.font = run.font;
        ctx.fillStyle = run.author ? style.name : style.text;
        if (style.layout === 'plain' && style.shadow) {
          ctx.strokeStyle = '#000b';
          ctx.lineWidth = 3;
          ctx.lineJoin = 'round';
          ctx.strokeText(run.text, x, center);
        }
        ctx.fillText(run.text, x, center);
      }
    }
    ctx.restore();
    y = top - style.gap;
    if (y <= 0) break;
  }
  ctx.restore();
}

const sample = [
  { user: kText('Марина'), text: kText('Всем привет! Как слышно?'), at: '20:42', color: '#bd81ea' },
  { user: 'PixelFox', text: kText('Отлично. Ждём начала игры!'), at: '20:43', color: '#399f87' },
  { user: kText('Илья'), text: kText('Сегодня будем играть с подписчиками?'), at: '20:44', color: '#d38a46' },
  { user: 'Nord', text: kText('Я в команде ✨'), at: '20:45', color: '#658ade' },
  { user: kText('Лиса'), text: kText('Классный новый фон!'), at: '20:46', color: '#e48093' },
  { user: kText('Марина'), text: kText('Подскажите, как попасть в лобби?'), at: '20:47', color: '#bd81ea' },
];
const make = (tag, text = '', className = '') => Object.assign(document.createElement(tag), { textContent: text, className });
const button = (text, onclick) => Object.assign(make('button', text), { type: 'button', onclick });

export function chatAppearanceEditor(initial, target = 'panel') {
  let style = readAppearance(initial);
  let view = target;
  let library = readLibrary(stored()?.library);
  const editor = make('section', '', 'chat-editor');
  const toolbar = make('div', '', 'chat-editor-top');
  const tabs = make('div', '', 'chat-editor-tabs');
  for (const [value, title] of [['panel', kText('Панель')], ['overlay', kText('На холсте')]]) {
    const tab = button(title, () => { view = value; render(); });
    tab.dataset.view = value;
    tabs.append(tab);
  }
  const note = make('span', '', 'settings-note');
  toolbar.append(tabs, note);
  const gallery = make('div', '', 'chat-gallery');
  const cards = make('div', '', 'chat-cards');
  const libraryList = make('div', '', 'chat-library');
  const name = make('input');
  name.placeholder = kText('Название стиля');
  name.setAttribute('aria-label', name.placeholder);
  name.maxLength = 40;
  name.onkeydown = event => {
    if (event.key === 'Enter') { event.preventDefault(); save.click(); }
  };
  const save = button(kText('Сохранить'), () => {
    const label = name.value.trim();
    const item = { label, view, style: section(style, view) };
    const index = library.findIndex(entry => entry.view === view && entry.label === label);
    if (index >= 0) library[index] = item;
    else library.push(item);
    name.value = '';
    renderLibrary();
    const position = library.filter(entry => entry.view === view).indexOf(item);
    libraryList.children[position]?.scrollIntoView({ block: 'nearest' });
  });
  const saveRow = make('div', '', 'chat-save');
  saveRow.append(name, save);
  function checkName() {
    const label = name.value.trim();
    const exists = library.some(entry => entry.view === view && entry.label === label);
    save.disabled = !label || (!exists && library.length >= 100);
    save.textContent = exists ? kText('Обновить') : kText('Сохранить');
    save.title = library.length >= 100 && !exists ? kText('Сохранено 100 стилей. Удалите один или обновите существующий.') : kText('Сохранится после нажатия «Применить»');
  }
  name.oninput = checkName;
  gallery.append(make('strong', kText('Готовые стили')), cards, make('strong', kText('Мои стили')), saveRow, libraryList,
    make('span', kText('Стили сохранятся после нажатия «Применить».'), 'settings-note'));
  const controls = make('div', '', 'chat-editor-fields');
  const preview = make('div', '', 'chat-editor-preview');
  const heading = make('div', '', 'chat-preview-heading');
  const backdrop = make('select');
  backdrop.setAttribute('aria-label', kText('Подложка предпросмотра'));
  for (const [value, label] of [['scene',kText('Сумерки')], ['grid',kText('Сетка')], ['light',kText('Светлая')], ['dark',kText('Тёмная')]]) backdrop.add(new Option(label, value));
  const example = make('div');
  backdrop.onchange = () => { example.dataset.backdrop = backdrop.value; };
  heading.append(make('strong', kText('Предпросмотр')), backdrop);
  const hint = make('span', '', 'settings-note');
  preview.append(heading, example, hint);
  const body = make('div', '', 'chat-editor-body');
  body.append(gallery, controls, preview);
  editor.append(toolbar, body);

  const choices = new Map();
  function mark() {
    const current = JSON.stringify(section(style, view));
    for (const [control, preset] of choices) control.setAttribute('aria-pressed', JSON.stringify(section(preset, view)) === current);
  }
  function choose(preset, label = '') {
    Object.assign(style, section(preset, view));
    name.value = label;
    checkName();
    renderFields();
    updatePreview();
  }
  function renderLibrary() {
    choices.clear();
    cards.replaceChildren();
    for (const theme of themes) {
      const tile = button('', () => choose(theme[view]));
      const swatch = make('span', '', 'chat-swatch');
      const p = theme.overlay;
      swatch.style.backgroundColor = p.background;
      swatch.style.color = p.text;
      swatch.style.borderColor = p.accent;
      swatch.dataset.layout = p.layout;
      swatch.dataset.compact = p.overlaySize === 22;
      swatch.style.fontFamily = fonts[p.font];
      const user = make('b', 'Fox');
      user.style.color = p.name;
      swatch.append(user, kText(' Привет!'));
      swatch.setAttribute('aria-hidden', 'true');
      tile.append(swatch, theme.label);
      choices.set(tile, theme[view]);
      cards.append(tile);
    }
    libraryList.replaceChildren();
    for (const item of library.filter(entry => entry.view === view)) {
      const row = make('div');
      const load = button(item.label, () => choose(item.style, item.label));
      load.title = item.label;
      const remove = button('×', () => {
        library = library.filter(entry => entry !== item);
        if (name.value === item.label) name.value = '';
        renderLibrary();
      });
      remove.title = kText('Удалить стиль «') + item.label + '»';
      remove.setAttribute('aria-label', remove.title);
      choices.set(load, item.style);
      row.append(load, remove);
      libraryList.append(row);
    }
    checkName();
    mark();
  }

  function updatePreview() {
    mark();
    if (view === 'panel') {
      example.className = 'chat-log chat-example-panel';
      stylePanel(example, style);
      example.replaceChildren(...sample.map(message => {
        const line = make('p');
        const user = make('strong', message.user + (style.panelStack ? '' : ':'));
        if (style.originalNames) user.style.color = message.color;
        line.append(make('time', message.at, 'chat-time'), user, ' ', message.text);
        return line;
      }));
      example.scrollTop = example.scrollHeight;
    } else {
      example.className = 'chat-example-overlay';
      backdrop.onchange();
      const canvas = make('canvas');
      Object.assign(canvas, { width: 450, height: 630 });
      example.replaceChildren(canvas);
      paintOverlay(canvas, sample, style, message => message.text.split(/(\s+)/).filter(Boolean).map(text => ({ text })));
    }
    const bar = ['bar','card'].includes(view === 'panel' ? style.panelLayout : style.layout);
    for (const row of controls.querySelectorAll('label')) {
      const key = row.dataset.key;
      row.hidden = (['panelAccent','accent'].includes(key) && !bar)
        || (['panelText','panelName','panelBackground','panelAccent'].includes(key) && !style.panelCustom)
        || (key === 'panelName' && style.originalNames)
        || (['stack','name'].includes(key) && !style.names)
        || (['background','overlayOpacity','radius'].includes(key) && style.layout === 'plain');
    }
  }

  function field(title, key, type, unit = '') {
    const label = make('label', '', 'chat-editor-row');
    label.dataset.key = key;
    const input = make(typeof type === 'object' ? 'select' : 'input');
    input.setAttribute('aria-label', title);
    if (typeof type === 'object') {
      for (const [value, text] of Object.entries(type)) input.add(new Option(text, value));
    } else input.type = type;
    if (type === 'range') {
      const [min, max] = ranges[key];
      Object.assign(input, { min, max, step: 1 });
    }
    if (type === 'checkbox') input.checked = style[key];
    else input.value = style[key];
    const output = make('output', style[key] + unit);
    input.oninput = () => {
      style[key] = type === 'checkbox' ? input.checked : type === 'range' ? Number(input.value) : input.value;
      output.textContent = input.value + unit;
      updatePreview();
    };
    label.append(make('span', title), input);
    if (type === 'range') label.append(output);
    controls.append(label);
  }

  function renderFields() {
    controls.replaceChildren();
    const group = text => controls.append(make('strong', text));
    const slider = (title, key, unit = '') => field(title, key, 'range', unit);
    const toggle = (title, key) => field(title, key, 'checkbox');
    const color = (title, key) => field(title, key, 'color');
    if (view === 'panel') {
      group(kText('Встроенный чат'));
      field(kText('Сообщения'), 'panelLayout', layouts);
      field(kText('Шрифт'), 'panelFont', fonts);
      slider(kText('Размер текста'), 'panelSize');
      slider(kText('Отступ внутри'), 'spacing');
      slider(kText('Интервал'), 'panelGap');
      slider(kText('Скругление'), 'panelRadius');
      toggle(kText('Время отправки'), 'times');
      toggle(kText('Имя над сообщением'), 'panelStack');
      toggle(kText('Цвета пользователей'), 'originalNames');
      group(kText('Палитра'));
      toggle(kText('Свои цвета'), 'panelCustom');
      color(kText('Текст'), 'panelText');
      color(kText('Имена'), 'panelName');
      color(kText('Фон'), 'panelBackground');
      color(kText('Акцент'), 'panelAccent');
      group(kText('Панель и страница площадки'));
      field(kText('Тема'), 'panelTheme', { system: kText('Как в Кадре'), dark: kText('Тёмная'), light: kText('Светлая') });
      slider(kText('Масштаб страницы'), 'zoom', '%');
    } else {
      group(kText('Сообщения'));
      field(kText('Оформление'), 'layout', layouts);
      slider(kText('Лимит сообщений'), 'overlayCount');
      slider(kText('Отступ внутри'), 'padding');
      slider(kText('Интервал'), 'gap');
      slider(kText('Скругление'), 'radius');
      group(kText('Текст'));
      field(kText('Шрифт'), 'font', fonts);
      slider(kText('Размер текста'), 'overlaySize');
      toggle(kText('Полужирный'), 'bold');
      toggle(kText('Тень текста'), 'shadow');
      toggle(kText('Показывать имена'), 'names');
      toggle(kText('Имя над сообщением'), 'stack');
      group(kText('Палитра'));
      slider(kText('Плотность фона'), 'overlayOpacity', '%');
      color(kText('Фон'), 'background');
      color(kText('Акцент'), 'accent');
      color(kText('Текст'), 'text');
      color(kText('Имена'), 'name');
    }
    controls.scrollTop = 0;
  }
  function render() {
    const panel = view === 'panel';
    for (const tab of tabs.children) tab.setAttribute('aria-pressed', tab.dataset.view === view);
    note.textContent = panel ? kText('Только для вас · панель оператора') : kText('Для зрителей · источник «Чат Twitch»');
    hint.textContent = panel ? kText('Образец встроенного чата Twitch. Для страниц площадок доступны тема и масштаб.')
      : kText('Пример на тестовых сообщениях. Подложка видна только здесь.');
    backdrop.hidden = panel;
    name.value = '';
    renderLibrary();
    renderFields();
    gallery.scrollTop = 0;
    updatePreview();
  }
  render();
  return { editor, read: () => readAppearance(style), library: () => library };
}
