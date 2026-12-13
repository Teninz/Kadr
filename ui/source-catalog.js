const node = (tag, css, text) => Object.assign(document.createElement(tag), { className: css ?? '', textContent: text ?? '' });
const button = (css, text) => Object.assign(node('button', css, text), { type: 'button' });

const sections = [
  ['Захват', [
    ['screen', 'Экран', 'display', 'screen'], ['window', 'Окно', 'display', 'window'],
    ['game', 'Игра', 'game'], ['camera', 'Камера', 'camera'],
  ]],
  ['Медиа', [
    ['image', 'Изображение', 'image'], ['media', 'Видео или аудиофайл', 'media'],
    ['text', 'Текст', 'text'], ['color', 'Цвет', 'color'],
  ]],
  ['Аудио', [
    ['application', 'Звук приложения', 'application'],
    ['microphone', 'Микрофон', 'microphone'], ['system', 'Системный звук', 'system', 'screen'],
  ]],
  ['Оверлеи', [
    ['browser', 'Браузер / виджет', 'browser'], ['chat', 'Чат Twitch', 'chat'], ['obs-plugin', 'Плагин OBS', 'obs-plugin'],
  ]],
];

const hints = {
  application: 'Звук программы и её дочерних процессов появится в микшере. Браузер может передавать звук всех вкладок.',
  display: 'Выберите экран или окно, чтобы увидеть его миниатюру.',
  game: 'Захватите игру напрямую через DirectX / OpenGL или выберите окно либо монитор.',
  camera: 'Выберите камеру и запустите предпросмотр.',
  image: 'Выберите файл изображения.',
  media: 'Выберите видео или аудиофайл.',
  microphone: 'Запустите предпросмотр, чтобы проверить сигнал микрофона.',
  system: 'Выберите экран и запустите предпросмотр звука.',
  browser: 'Введите адрес виджета и запустите предпросмотр.',
  'obs-plugin': 'Выберите пакет и тип источника, затем запустите предпросмотр.',
};

export function captureHint(type) { return hints[type] ?? ''; }

export function sourceCards(entries, { glyphs, paint, press, selected = () => false, multiple = false }) {
  const grid = node('div', 'source-card-grid');
  if (!entries.length) {
    grid.append(node('p', 'source-catalog-empty', 'В этой коллекции пока нет подходящих источников.'));
    return grid;
  }
  const running = new Set();
  const frames = new Map();
  const observer = new IntersectionObserver(changes => {
    for (const { target, isIntersecting } of changes) {
      if (isIntersecting) running.add(target);
      else running.delete(target);
    }
  });
  for (const { source, label } of entries) {
    const card = button('source-catalog-card');
    card.dataset.sourceId = source.id;
    card.title = source.name;
    if (multiple) card.setAttribute('aria-pressed', selected(source));
    const visual = node('span', 'source-card-image');
    const fallback = node('span', 'source-catalog-glyph', glyphs[source.type]);
    fallback.setAttribute('aria-hidden', 'true');
    const canvas = node('canvas');
    canvas.width = 240;
    canvas.height = 135;
    canvas.hidden = true;
    visual.append(fallback, canvas);
    card.append(visual, node('strong', '', source.name), node('span', 'source-card-caption', label));
    grid.append(card);
    frames.set(card, { source, canvas, fallback });
    observer.observe(card);
    card.onclick = () => {
      press(source);
      if (multiple) card.setAttribute('aria-pressed', selected(source));
    };
  }
  let previous = -Infinity;
  function frame(now) {
    if (!grid.isConnected || !grid.closest('dialog')?.open) { observer.disconnect(); return; }
    if (now - previous > 220) {
      previous = now;
      for (const card of running) {
        const { source, canvas, fallback } = frames.get(card);
        const drawn = paint(canvas.getContext('2d'), source);
        canvas.hidden = !drawn;
        fallback.hidden = drawn;
      }
    }
    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);
  return grid;
}

export function sourceCatalog({ glyphs, audio, entries, paint, choose }) {
  const root = node('div', 'source-catalog');
  const sidebar = node('nav', 'source-catalog-nav');
  sidebar.setAttribute('aria-label', 'Типы источников');
  const body = node('section', 'source-catalog-body');
  const editor = node('div', 'source-catalog-editor');
  const mode = node('h3', 'source-catalog-title');
  const recent = node('div', 'source-catalog-recent');
  body.append(mode, recent, editor);
  root.append(sidebar, body);
  const all = new Map();
  function active(key) {
    for (const [id, control] of all) {
      if (id === key) control.setAttribute('aria-current', 'true');
      else control.removeAttribute('aria-current');
    }
  }
  function browse(kind, seed) {
    const key = kind[0];
    active(key);
    recent.replaceChildren();
    mode.textContent = seed ? seed.name : kind[1];
    editor.hidden = false;
    choose(kind[2], kind[3], seed);
  }
  function list() {
    active('recent');
    choose();
    mode.textContent = 'Недавние источники';
    editor.hidden = true;
    const search = node('input', 'source-catalog-search');
    search.type = 'search';
    search.placeholder = 'Поиск по имени источника или сцены';
    search.setAttribute('aria-label', search.placeholder);
    const results = node('div');
    function filter() {
      const query = search.value.trim().toLocaleLowerCase('ru');
      const matches = query ? entries.filter(({ source, label }) => (source.name + ' ' + label).toLocaleLowerCase('ru').includes(query)) : entries.slice(0, 18);
      results.replaceChildren(sourceCards(matches, { glyphs, paint, press(source) {
        const key = source.type === 'display' ? (source.captureSurface === 'window' ? 'window' : 'screen') : source.type;
        const type = sections.flatMap(([, items]) => items).find(item => item[0] === key);
        if (type) browse(type, source);
      } }));
    }
    recent.replaceChildren(search, node('p', 'source-catalog-empty', 'Выберите источник, чтобы создать копию с его настройками.'), results);
    search.oninput = filter;
    filter();
  }
  const recentButton = button('source-kind-button', 'Недавние');
  recentButton.dataset.catalogType = 'recent';
  recentButton.onclick = list;
  sidebar.append(recentButton);
  all.set('recent', recentButton);
  for (const [name, items] of sections) {
    if (audio && name !== 'Аудио') continue;
    const group = node('div', 'source-kind-group');
    group.append(node('span', 'source-kind-caption', name));
    for (const item of items) {
      const [key, label, kind] = item;
      const pick = button('source-kind-button');
      const icon = node('span', 'source-catalog-glyph', key === 'window' ? '▤' : glyphs[kind]);
      icon.setAttribute('aria-hidden', 'true');
      pick.append(icon, node('span', '', label));
      pick.dataset.catalogType = key;
      all.set(key, pick);
      pick.onclick = () => browse(item);
      group.append(pick);
    }
    sidebar.append(group);
  }
  return {
    element: root, editor,
    show() { if (entries.length) list(); else all.get(audio ? 'microphone' : 'screen').click(); },
    select(key) { all.get(key)?.click(); },
  };
}

export function sourcePreview({ paint, read, media }) {
  const root = node('section', 'source-preview');
  const canvas = node('canvas', 'source-preview-canvas');
  canvas.width = 480;
  canvas.height = 270;
  canvas.setAttribute('aria-label', 'Предпросмотр добавляемого источника');
  const empty = node('p', 'source-preview-empty');
  const meter = node('meter', 'source-preview-meter');
  meter.min = 0;
  meter.max = 1;
  meter.low = 0.25;
  meter.high = 0.85;
  meter.optimum = 0.6;
  meter.setAttribute('aria-label', 'Уровень входного звука');
  const meterLabel = node('span', 'source-level-label', 'Уровень сигнала');
  const sound = node('div', 'source-preview-audio');
  sound.append(meterLabel, meter);
  root.append(canvas, empty, sound);
  const context = canvas.getContext('2d');
  let previous = -Infinity;
  function frame(now) {
    if (!root.isConnected || !root.closest('dialog')?.open) return;
    if (now - previous > 60 && !root.closest('[hidden]')) {
      previous = now;
      const draft = read();
      const resource = draft.source && media.resources.get(draft.source.id);
      const audible = Boolean(resource?.previewMeter);
      const drawn = draft.source && paint(context, draft.source, draft.thumbnail);
      canvas.hidden = !drawn;
      sound.hidden = !audible;
      empty.hidden = drawn || audible;
      if (!empty.hidden) empty.textContent = draft.detail;
      if (audible) meter.value = media.previewLevel(draft.source.id);
    }
    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);
  return root;
}
