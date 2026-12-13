import { kText } from './i18n.js';
import { curves, directions, effects, groups, readEffect, readTransitionSettings } from './scene-transitions.js';
import { paintTransition } from './transition-render.js';

const node = (tag, text, className) => Object.assign(document.createElement(tag), { textContent: text ?? '', className: className ?? '' });
const button = (text, css) => Object.assign(node('button', text, css), { type: 'button' });
function canvas(width = 640, height = 360) {
  return Object.assign(document.createElement('canvas'), { width, height });
}

function demo(context, incoming) {
  const { width, height } = context.canvas;
  context.fillStyle = incoming ? '#392640' : '#192d4f';
  context.fillRect(0, 0, width, height);
  context.fillStyle = incoming ? '#d79cd3' : '#98baff';
  context.beginPath();
  if (incoming) context.roundRect(width * .53, height * .15, height * .58, height * .58, height * .1);
  else context.arc(width * .29, height * .43, height * .3, 0, 2 * Math.PI);
  context.fill();
  context.fillStyle = '#f4f0ff';
  context.font = `600 ${Math.round(height * .18)}px sans-serif`;
  context.fillText(incoming ? kText('Б') : kText('А'), width * (incoming ? .79 : .64), height * .8);
}

function labeled(title, control) {
  const label = node('label', '', 'field');
  label.append(node('span', title), control);
  return label;
}

function select(entries, value) {
  const control = node('select');
  for (const [key, title] of entries) control.append(new Option(title, key));
  control.value = value;
  return control;
}

export function makeTransitionEditor(settings, scenes, programId, render) {
  const draft = readTransitionSettings(settings);
  const root = node('div', '', 'transition-editor');
  const filters = node('div', '', 'transition-filters');
  const grid = node('div', '', 'transition-grid');
  const sidebar = node('section', '', 'transition-workbench');
  const library = node('div', '', 'transition-library');
  library.append(filters, grid);
  root.append(library, sidebar);
  const view = canvas();
  view.setAttribute('aria-label', kText('Предпросмотр перехода'));
  const ctx = view.getContext('2d', { alpha: false });
  const a = canvas(), b = canvas();
  const samples = [canvas(120, 68), canvas(120, 68)];
  samples.forEach((picture, index) => demo(picture.getContext('2d'), !!index));
  const picks = [['', kText('Демонстрация')], ...scenes.map(scene => [scene.id, scene.name])];
  const other = scenes.find(scene => scene.id !== programId);
  const from = select(picks, other ? programId : '');
  const to = select(picks, other?.id ?? '');
  const picker = node('div', '', 'transition-pickers');
  picker.append(labeled(kText('Из сцены'), from), labeled(kText('В сцену'), to));
  const play = button(kText('Воспроизвести'));
  const time = Object.assign(node('input'), { type: 'range', min: '0', max: '100', value: '50' });
  time.setAttribute('aria-label', kText('Позиция перехода'));
  const transport = node('div', '', 'transition-transport');
  transport.append(play, time);
  const controls = node('div', '', 'transition-controls');
  sidebar.append(picker, view, transport, controls);
  let group = 'all';
  let animation;
  const cardMap = new Map();
  const filterMap = new Map();

  function options() { return draft.transitionProfiles[draft.transition] ?? readEffect(draft.transition); }

  function sceneFrame(picture, value, incoming) {
    const scene = scenes.find(entry => entry.id === value);
    const context = picture.getContext('2d', { alpha: false });
    if (scene) render(context, scene);
    else demo(context, incoming);
  }

  function show(progress = time.valueAsNumber / 100) {
    sceneFrame(a, from.value, false);
    sceneFrame(b, to.value, true);
    paintTransition(ctx, a, b, draft.transition, options(), progress);
  }

  function stop() {
    cancelAnimationFrame(animation);
    animation = undefined;
    play.textContent = kText('Воспроизвести');
  }

  play.onclick = () => {
    if (animation) { stop(); return; }
    const duration = options().duration;
    if (!duration) { show(1); return; }
    const start = performance.now();
    play.textContent = kText('Пауза');
    function animate(now) {
      if (!root.isConnected || !root.closest('dialog')?.open) { stop(); return; }
      const progress = Math.max(0, Math.min(1, (now - start) / duration));
      time.value = String(Math.round(progress * 100));
      show(progress);
      if (progress < 1) animation = requestAnimationFrame(animate);
      else stop();
    }
    animation = requestAnimationFrame(animate);
  };
  time.oninput = () => { stop(); show(); };
  from.onchange = to.onchange = () => show();

  function updateCards() {
    for (const [key, item] of cardMap) {
      item.hidden = group !== 'all' && effects[key].group !== group;
      item.setAttribute('aria-pressed', key === draft.transition);
    }
    for (const [key, item] of filterMap) item.setAttribute('aria-pressed', key === group);
  }

  for (const [key, title] of [['all', kText('Все')], ...groups]) {
    const filter = button(title);
    filter.onclick = () => { group = key; updateCards(); };
    filterMap.set(key, filter);
    filters.append(filter);
  }

  function edit() {
    const id = draft.transition;
    const { label, values, duration } = effects[id];
    controls.replaceChildren(node('h3', label));
    time.disabled = !duration;
    if (!duration) {
      controls.append(node('p', kText('Новая сцена появляется сразу.'), 'settings-note'));
      return;
    }
    const opts = options();
    const captions = { duration: kText('Длительность, мс'), curve: kText('Темп'), direction: kText('Направление'),
      color: kText('Цвет'), amount: id === 'soft' ? kText('Мягкость края, %') : kText('Интенсивность, %') };
    for (const key of ['duration', 'curve', ...Object.keys(values)]) {
      const control = key === 'curve' || key === 'direction'
        ? select(Object.entries(key === 'curve' ? curves : directions), opts[key])
        : Object.assign(node('input'), { type: key === 'color' ? 'color' : 'number', value: opts[key] });
      if (control.type === 'number') {
        control.min = key === 'duration' ? '50' : '0';
        control.max = key === 'duration' ? '5000' : '100';
      }
      control.oninput = () => {
        draft.transitionProfiles[id] = readEffect(id, { ...options(), [key]: control.type === 'number' ? control.valueAsNumber : control.value });
        show();
      };
      control.onchange = () => { control.value = options()[key]; };
      controls.append(labeled(captions[key], control));
    }
    const reset = button(kText('Сбросить параметры'), 'transition-reset');
    reset.onclick = () => { draft.transitionProfiles[id] = readEffect(id); edit(); show(); };
    controls.append(reset);
  }

  for (const [key, effect] of Object.entries(effects)) {
    const item = button('', 'transition-card');
    const thumb = canvas(120, 68);
    paintTransition(thumb.getContext('2d', { alpha: false }), ...samples, key, readEffect(key), .43);
    item.append(thumb, node('span', effect.label));
    item.onclick = () => {
      stop();
      draft.transition = key;
      time.value = '50';
      updateCards();
      edit();
      show();
    };
    grid.append(item);
    cardMap.set(key, item);
  }
  updateCards();
  edit();
  show();
  return { element: root, read: () => readTransitionSettings(draft) };
}
