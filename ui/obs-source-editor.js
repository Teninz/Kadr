import { kText } from './i18n.js';
const node = (tag, text) => Object.assign(document.createElement(tag), { textContent: text ?? '' });
const button = label => Object.assign(node('button', label), { type: 'button' });

function field(title, control, description) {
  const label = node('label');
  label.className = control.type === 'checkbox' ? 'checkbox' : 'field';
  if (control.type === 'checkbox') label.append(control, document.createTextNode(title));
  else label.append(node('span', title), control);
  if (description) { label.title = description; control.title = description; }
  return label;
}

export function propertyForm(container, properties, values, change, action, actionOnly = false) {
  const expanded = new Set([...container.querySelectorAll('details[open]')].map(group => group.dataset.property));
  const focused = document.activeElement?.dataset?.property;
  const output = document.createDocumentFragment();
  function add(parent, entries) {
    for (const p of entries ?? []) {
      if (!p.visible) continue;
      if (p.kind === 12) {
        const group = node('details');
        group.className = 'obs-property-group';
        group.dataset.property = p.name;
        group.open = expanded.has(p.name);
        group.append(node('summary', p.label));
        const members = node('div');
        members.className = 'field';
        if (p.style === 2 && !actionOnly) {
          const enabled = Object.assign(node('input'), { type: 'checkbox', checked: !!values[p.name], disabled: !p.enabled });
          enabled.onchange = () => change(p, enabled.checked);
          members.append(field(kText('Использовать'), enabled));
        }
        add(members, p.children);
        if (members.children.length) { group.append(members); parent.append(group); }
        continue;
      }
      if (p.kind === 8) {
        const control = button(p.label);
        control.dataset.property = p.name;
        control.disabled = !p.enabled || !action || p.style === 1;
        if (!action && actionOnly) continue;
        control.onclick = () => void action(p, control);
        parent.append(control);
        continue;
      }
      if (p.kind === 4 && p.style === 3) {
        if (actionOnly && !/(_status|_result)$/.test(p.name)) continue;
        const tip = node('p', p.label);
        tip.className = 'settings-note obs-property-info';
        tip.dataset.property = p.name;
        parent.append(tip);
        continue;
      }
      if (actionOnly) continue;
      const value = values[p.name];
      let input, read;
      if (p.kind === 1) {
        input = Object.assign(node('input'), { type: 'checkbox', checked: !!value });
        read = () => input.checked;
      } else if (p.kind === 2 || p.kind === 3) {
        input = Object.assign(node('input'), { type: 'number', value: value ?? '', min: p.min, max: p.max, step: p.step || 'any' });
        read = () => input.valueAsNumber;
      } else if (p.kind === 4 || p.kind === 5) {
        input = p.style === 2 && p.kind === 4 ? Object.assign(node('textarea'), { rows: 5 })
          : Object.assign(node('input'), { type: p.style === 1 && p.kind === 4 ? 'password' : 'text' });
        input.value = value ?? '';
        if (p.mono) input.classList.add('obs-property-mono');
        read = () => input.value;
      } else if (p.kind === 6) {
        input = node('select');
        for (const [index, item] of p.items.entries()) {
          const option = new Option(item.label, index);
          option.disabled = item.disabled;
          option.selected = item.value === value;
          input.append(option);
        }
        read = () => p.items[Number(input.value)]?.value;
      } else if (p.kind === 7 || p.kind === 13) {
        const rgb = Number(value) || 0;
        input = Object.assign(node('input'), { type: 'color', value: '#' + [rgb & 255, rgb >> 8 & 255, rgb >> 16 & 255].map(v => v.toString(16).padStart(2, '0')).join('') });
        read = () => {
          const [, red, green, blue] = input.value.match(/#(..)(..)(..)/);
          return ((rgb & 0xff000000) | parseInt(red, 16) | parseInt(green, 16) << 8 | parseInt(blue, 16) << 16) >>> 0;
        };
      } else continue;
      input.disabled = !p.enabled;
      input.dataset.property = p.name;
      input.oninput = () => { if (input.validity.valid) change(p, read(), false); };
      input.onchange = () => { if (input.validity.valid) change(p, read(), true); };
      const label = field(p.suffix ? p.label + ' ' + p.suffix : p.label, input, p.description);
      if (p.kind === 5 && window.kadrDesktop?.obsPath) {
        const browse = button(kText('Обзор…'));
        browse.disabled = input.disabled;
        browse.onclick = async () => {
          const path = await window.kadrDesktop.obsPath(p.style);
          if (path && input.isConnected) { input.value = path; input.onchange(); }
        };
        const row = node('span');
        row.className = 'obs-row';
        input.style.cssText = 'min-width:0;flex:1';
        row.append(input,browse);
        label.append(row);
      }
      parent.append(label);
    }
  }
  add(output, properties);
  container.replaceChildren(output);
  if (focused) [...container.querySelectorAll('[data-property]')].find(control => control.dataset.property === focused)?.focus({ preventScroll: true });
}

export function obsSourceEditor(existing, resource) {
  const desktop = window.kadrDesktop;
  const wrapper = node('div');
  wrapper.className = 'field obs-source-editor';
  const note = node('p', kText('Подключите ZIP или DLL доверенного модуля. «Кадр» загружает его через встроенную среду плагинов.'));
  note.className = 'settings-note';
  const install = button(kText('Добавить плагин OBS…'));
  const plugin = node('select');
  const source = node('select');
  const diagnostic = node('p');
  diagnostic.className = 'settings-note';
  diagnostic.setAttribute('role', 'status');
  const properties = node('div');
  properties.className = 'field obs-properties';
  const saved = node('select');
  const importSettings = button(kText('Перенести настройки'));
  const fromObs = node('details');
  fromObs.className = 'transform-more';
  fromObs.hidden = true;
  fromObs.append(node('summary', kText('Настройки из коллекции OBS Studio')), field(kText('Сохранённый источник'), saved), importSettings);
  wrapper.append(note, install, field(kText('Пакет плагина'), plugin), field(kText('Тип видеоисточника'), source), fromObs, diagnostic, properties);
  let items = [], snapshots = [], sequence = 0, changes = 0;
  let descriptor;
  let values;
  let choices;
  let savedAtOpen;
  const edited = new Set();
  try { choices = JSON.parse(existing?.obsSettings ?? '{}'); }
  catch { choices = {}; }

  const connected = () => resource?.obsRequest && plugin.value === existing?.obsPlugin && source.value === existing?.obsSource;
  function show() {
    if (!descriptor) return;
    propertyForm(properties, descriptor.properties, values, (p, value, commit) => {
      values[p.name] = value;
      edited.add(p.name);
      const revision = ++changes;
      if (commit && connected()) {
        resource.obsRequest({ kind: 'draft', name: p.name, settings: JSON.stringify(values) }).then(result => {
          if (revision !== changes || !wrapper.isConnected) return;
          const descriptorsChanged = JSON.stringify(result.properties) !== JSON.stringify(descriptor.properties);
          const valuesChanged = JSON.stringify(result.values) !== JSON.stringify(values);
          descriptor = result;
          values = result.values;
          if (descriptorsChanged || valuesChanged) show();
        }).catch(error => { diagnostic.textContent = error.message; });
      }
    }, connected() ? async (p, control) => {
      control.disabled = true;
      try {
        const result = await resource.obsRequest({ kind: 'button', name: p.name });
        descriptor = result;
        show();
      } catch (error) { diagnostic.textContent = error.message; }
      finally { control.disabled = false; }
    } : null);
  }
  async function load(raw = {}) {
    const current = ++sequence;
    changes++;
    descriptor = undefined;
    values = undefined;
    edited.clear();
    savedAtOpen = existing?.obsSettings;
    properties.replaceChildren();
    fromObs.hidden = true;
    diagnostic.textContent = '';
    if (!plugin.value || !source.value) return;
    diagnostic.textContent = kText('Читаю свойства нативного источника…');
    try {
      const [metadata, backups] = await Promise.all([
        connected() ? resource.obsRequest({ kind: 'describe' }) : desktop.inspectObsSource(plugin.value, source.value),
        desktop.obsSavedSettings(source.value).catch(() => []),
      ]);
      if (sequence !== current) return;
      descriptor = metadata;
      values = { ...metadata.values, ...raw };
      snapshots = backups;
      saved.replaceChildren(...backups.map((backup, index) => new Option(backup.label, index)));
      fromObs.hidden = !backups.length;
      diagnostic.textContent = connected() ? '' : kText('Кнопки плагина активируются после добавления источника.');
      show();
    } catch (error) {
      if (sequence === current) diagnostic.textContent = error.message;
    }
  }
  importSettings.onclick = () => {
    const match = snapshots[Number(saved.value)];
    if (descriptor && match) {
      changes++;
      values = { ...descriptor.values, ...match.settings };
      for (const key of Object.keys(values)) edited.add(key);
      diagnostic.textContent = kText('Настройки перенесены в форму. Нажмите «OK», чтобы их сохранить.');
      show();
    }
  };

  function updateSources(current, raw) {
    const item = items.find(entry => entry.id === plugin.value);
    source.replaceChildren(...(item?.sources.map(entry => new Option(entry.label || entry.id, entry.id)) ?? [new Option(kText('Выберите пакет'), '')]));
    if ([...source.options].some(option => option.value === current)) source.value = current;
    return load(raw);
  }
  function updatePlugins(current, sourceId, raw) {
    plugin.replaceChildren(...items.map(item => new Option(item.title, item.id)));
    if (current && !items.some(item => item.id === current)) plugin.append(new Option(kText('Пакет отсутствует в этом профиле'), current));
    if (!plugin.length) plugin.append(new Option(kText('Нет подключённых пакетов'), ''));
    if (current) plugin.value = current;
    return updateSources(sourceId, raw);
  }
  plugin.onchange = () => void updateSources();
  source.onchange = () => void load();
  if (desktop) {
    install.disabled = true;
    desktop.obsSources().then(result => {
      items = result;
      return updatePlugins(existing?.obsPlugin, existing?.obsSource, choices);
    }).catch(error => { diagnostic.textContent = error.message; }).finally(() => { install.disabled = false; });
    install.onclick = async () => {
      install.disabled = true;
      diagnostic.textContent = kText('Проверяю модуль…');
      try {
        const item = await desktop.importObsSource();
        if (item) {
          items = await desktop.obsSources();
          if (!items.some(entry => entry.id === item.id)) {
            diagnostic.textContent = kText('Пакет добавлен. Доступные компоненты показаны в меню «Плагины».');
            return;
          }
        }
        const same = !item || item.id === plugin.value;
        await updatePlugins(item?.id ?? plugin.value, same ? source.value : undefined, same ? values : undefined);
      } catch (error) { diagnostic.textContent = error.message; }
      finally { install.disabled = false; }
    };
  } else {
    install.disabled = true;
    diagnostic.textContent = kText('Откройте «Кадр» для Windows, чтобы подключить модуль.');
  }
  return {
    element: wrapper,
    read() {
      if (!plugin.value || !source.value) throw Error(kText('Добавьте пакет и выберите видеоисточник.'));
      if (!values) throw Error(kText('Свойства видеоисточника ещё загружаются.'));
      if (connected() && savedAtOpen !== existing.obsSettings) {
        let live;
        try { live = JSON.parse(existing.obsSettings); }
        catch { live = {}; }
        for (const [key, value] of Object.entries(live)) if (!edited.has(key)) values[key] = value;
      }
      return { obsPlugin: plugin.value, obsSource: source.value, obsSettings: JSON.stringify(values) };
    },
  };
}

export function obsInteraction(resource) {
  const root = node('div');
  root.className = 'obs-interaction';
  const viewport = node('div');
  const canvas = node('canvas');
  canvas.tabIndex = 0;
  canvas.setAttribute('aria-label', kText('Интерактивный предпросмотр источника'));
  const actions = node('section');
  actions.className = 'field obs-properties';
  const status = node('p');
  status.className = 'settings-note';
  const title = node('h3', kText('Действия плагина'));
  const hint = node('p', kText('Нажимайте и перетаскивайте элементы в предпросмотре. Доступные действия определяет плагин.'));
  hint.className = 'settings-note';
  viewport.append(canvas, hint);
  const sidebar = node('div');
  sidebar.append(title, actions, status);
  root.append(viewport, sidebar);

  function draw() {
    if (!root.isConnected || !root.closest('dialog')?.open) {
      resource.obsInput({ kind: 'focus', focus: false });
      return;
    }
    const image = resource.element;
    if (image && image !== last) {
      last = image;
      canvas.width = image.naturalWidth;
      canvas.height = image.naturalHeight;
      canvas.getContext('2d').drawImage(image, 0, 0);
    }
    requestAnimationFrame(draw);
  }
  let last;
  requestAnimationFrame(draw);
  function flags(event) {
    return (event.shiftKey ? 2 : 0) | (event.ctrlKey ? 4 : 0) | (event.altKey ? 8 : 0) |
      (event.buttons & 1 ? 16 : 0) | (event.buttons & 4 ? 32 : 0) | (event.buttons & 2 ? 64 : 0) | (event.metaKey ? 128 : 0);
  }
  function pointer(event, kind, extra = {}) {
    const box = canvas.getBoundingClientRect();
    if (!box.width || !box.height) return;
    resource.obsInput({ kind, x: (event.clientX - box.left) / box.width, y: (event.clientY - box.top) / box.height,
      modifiers: flags(event), ...extra });
  }
  const buttons = [0, 1, 2];
  canvas.onpointerdown = event => {
    if (!buttons.includes(event.button)) return;
    event.preventDefault();
    canvas.focus({ preventScroll: true });
    canvas.setPointerCapture(event.pointerId);
    pointer(event, 'click', { button: event.button, count: event.detail || 1 });
  };
  canvas.onpointerup = event => pointer(event, 'click', { button: event.button, up: true, count: event.detail || 1 });
  canvas.onpointercancel = () => resource.obsInput({ kind: 'focus', focus: false });
  canvas.onpointermove = event => pointer(event, 'move');
  canvas.onpointerleave = event => { if (!canvas.hasPointerCapture(event.pointerId)) pointer(event, 'move', { leave: true }); };
  canvas.oncontextmenu = event => event.preventDefault();
  canvas.onwheel = event => { event.preventDefault(); pointer(event, 'wheel', { dx: Math.round(-event.deltaX), dy: Math.round(-event.deltaY) }); };
  canvas.onfocus = () => resource.obsInput({ kind: 'focus', focus: true });
  canvas.onblur = () => resource.obsInput({ kind: 'focus', focus: false });
  canvas.onkeydown = canvas.onkeyup = event => {
    if (event.key === 'Escape' || event.key === 'Tab') return;
    event.preventDefault();
    resource.obsInput({ kind: 'key', modifiers: flags(event), up: event.type === 'keyup', code: event.keyCode,
      text: event.key.length === 1 && !event.ctrlKey && !event.altKey ? event.key : '' });
  };

  function show(data) {
    propertyForm(actions, data.properties, data.values, null, async (property, control) => {
      control.disabled = true;
      try {
        status.textContent = '';
        show(await resource.obsRequest({ kind: 'button', name: property.name }));
      } catch (error) { status.textContent = error.message; }
      finally { control.disabled = false; }
    }, true);
  }
  resource.obsRequest({ kind: 'describe' }).then(show).catch(error => { status.textContent = error.message; });
  return root;
}
