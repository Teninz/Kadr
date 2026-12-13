import { kText } from './i18n.js';
import { recordingApi } from './recording.js';

const key = 'kadr-audio-devices-v1';
const kinds = ['desktop', 'microphone'];

export function readDevices() {
  if (!window.kadrDesktop) return {};
  try {
    const saved = JSON.parse(localStorage.getItem(key));
    if (kinds.every(kind => typeof saved?.[kind]?.id === 'string' && typeof saved[kind].name === 'string')) return saved;
  } catch { /* Ask again if the machine-specific device choices are damaged. */ }
  return null;
}

export function saveDevices(choices) {
  const saved = Object.fromEntries(kinds.map(kind => [kind, choices[kind] ?? { id: '', name: '' }]));
  localStorage.setItem(key, JSON.stringify(saved));
  return saved;
}

export function devicePicker(sources, choices, firstRun = false) {
  const block = document.createElement('div');
  block.className = 'device-picker';
  const controls = new Map();
  const info = document.createElement('p');
  info.className = 'settings-note';
  const refresh = document.createElement('button');
  refresh.type = 'button';
  refresh.textContent = kText('Обновить список');
  let devices = [];
  function populate() {
    const missing = [];
    for (const [source, select] of controls) {
      const current = choices[source.kind];
      const entries = devices.filter(item => item.kind === source.kind);
      const preferred = entries.find(item => item.preferred);
      const follow = kText('Как в Windows') + (preferred ? ' · ' + preferred.name : '');
      const prompt = source.kind === 'desktop' ? kText('Выберите устройство воспроизведения') : kText('Выберите микрофон');
      select.replaceChildren();
      if (firstRun && !current && source.visible) {
        const placeholder = new Option(prompt, '');
        placeholder.disabled = true;
        select.add(placeholder);
      }
      select.add(new Option(follow, 'default'));
      for (const entry of entries) select.add(new Option(entry.name, entry.id));
      if (current?.id && !entries.some(entry => entry.id === current.id)) {
        select.add(new Option(current.name + kText(' · недоступно'), current.id));
        if (source.visible) missing.push(current.name);
      }
      select.add(new Option(kText('Отключено'), 'off'));
      select.value = !source.visible ? 'off' : current?.id || (firstRun && !current ? '' : 'default');
      select.title = select.selectedOptions[0]?.text ?? '';
    }
    info.textContent = missing.length ? kText('Недоступно · ') + missing.join(', ') + kText('. КАДР сохранит выбор и не подменит устройство.')
      : kText('«Как в Windows» следует за системным выбором. Выберите устройство по имени, чтобы закрепить его за каналом.');
  }
  for (const source of sources) {
    const label = document.createElement('label');
    label.className = 'field';
    const select = document.createElement('select');
    select.dataset.deviceKind = source.kind;
    select.required = firstRun;
    select.onchange = () => {
      source.visible = select.value !== 'off';
      const found = devices.find(item => item.kind === source.kind && item.id === select.value);
      if (found) choices[source.kind] = { id: found.id, name: found.name };
      else if (select.value === 'default' || select.value === 'off') choices[source.kind] = { id: '', name: '' };
      populate();
    };
    controls.set(source, select);
    label.append(source.name, select);
    block.append(label);
  }
  async function load() {
    refresh.disabled = true;
    try {
      devices = await recordingApi('audio/devices');
      populate();
    } catch {
      info.textContent = kText('Не удалось получить список устройств. Обновите список или используйте выбор Windows.');
    } finally { refresh.disabled = false; }
  }
  block.append(info, refresh);
  refresh.onclick = load;
  populate();
  void load();
  return block;
}
