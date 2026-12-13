import { kText } from './i18n.js';
import { recordingApi } from './recording.js';

const classifications = [
  ['DebatedSocialIssuesAndPolitics', kText('Политика и спорные социальные темы')],
  ['DrugsIntoxication', kText('Наркотики и опьянение')],
  ['SexualThemes', kText('Темы сексуального характера')],
  ['ViolentGraphic', kText('Графическое насилие')],
  ['Gambling', kText('Азартные игры')],
  ['ProfanityVulgarity', kText('Ненормативная лексика')],
];

export function twitchBroadcastForm({ node, field, button, docked = false, onChange = () => {} }) {
  const form = node('section', 'twitch-broadcast');
  const status = node('p', 'settings-note', kText('Загружаю сведения о канале Twitch…'));
  status.setAttribute('role', 'status');
  const input = (maxLength, placeholder = '') => Object.assign(node('input'), { type: 'text', maxLength, placeholder });
  const title = docked ? Object.assign(node('textarea'), { maxLength:140, rows:2, placeholder:kText('Название эфира') }) : input(140);
  const language = node('select');
  const languages = new Intl.DisplayNames(['ru'], { type: 'language' });
  for (const code of ['ru', 'en', 'uk', 'de', 'fr', 'es', 'pt', 'it', 'pl', 'tr', 'ja', 'ko', 'zh', 'other']) {
    language.add(new Option(code === 'other' ? kText('Другой') : languages.of(code), code));
  }
  const tags = input(275, kText('Игры, Русский, Кооператив'));
  const query = input(80, docked ? kText('Поиск…') : kText('Игра или категория'));
  const suggestions = node('div', 'twitch-category-results');
  const display = node('strong', 'twitch-current-category');
  const categoryInfo = node('div', 'stream-actions');
  const searchRow = node('div', 'chat-bar');
  let category = { id: '', name: '' };
  let loaded = false;
  let searchNumber = 0;
  let searchTimer;
  let original;
  let channelId;
  let saving = false;

  function pick(id, name) {
    clearTimeout(searchTimer);
    query.value = '';
    category = { id, name };
    display.textContent = name || kText('Категория не выбрана');
    suggestions.replaceChildren();
    searchNumber++;
    if (loaded) onChange();
  }

  async function search() {
    clearTimeout(searchTimer);
    if (!form.isConnected || (!docked && !form.closest('dialog[open]'))) return;
    const value = query.value.trim();
    const latest = ++searchNumber;
    if (value.length < 2) { suggestions.replaceChildren(node('p', 'settings-note', kText('Введите хотя бы два символа.'))); return; }
    suggestions.replaceChildren(node('p', 'settings-note', kText('Ищу категории…')));
    try {
      const results = await recordingApi('twitch/categories', { json: { query: value } });
      if (latest !== searchNumber || !form.isConnected) return;
      suggestions.replaceChildren(...results.map(({ id, name }) => button(name, () => { pick(id, name); query.value = ''; })));
      if (!results.length) suggestions.append(node('p', 'settings-note', kText('Категории не найдены.')));
    } catch (error) {
      if (latest === searchNumber) suggestions.replaceChildren(node('p', 'settings-note', error.message));
    }
  }

  query.setAttribute('aria-label', kText('Поиск категории Twitch'));
  query.oninput = () => {
    clearTimeout(searchTimer);
    searchNumber++;
    suggestions.replaceChildren();
    if (query.value.trim().length >= 2) searchTimer = setTimeout(search, 320);
  };
  query.onkeydown = event => { if (event.key === 'Enter' && !event.ctrlKey) { event.preventDefault(); void search(); } };
  searchRow.append(query, button(kText('Найти'), search));
  categoryInfo.append(display, button(kText('Убрать'), () => pick('', '')));
  const categorySection = node('div', 'twitch-category');
  categorySection.append(node('strong', '', kText('Категория')), categoryInfo, searchRow, suggestions);
  const content = node('details', 'twitch-classifications');
  content.append(node('summary', '', kText('Маркировки контента')));
  const flag = () => Object.assign(node('input'), { type: 'checkbox' });
  const branded = flag();
  const fields = classifications.map(([id, label]) => {
    const check = flag();
    content.append(field(label, check));
    return [id, check];
  });
  content.append(field(kText('Брендированный контент'), branded));
  const controls = node('fieldset', 'twitch-broadcast-fields');
  controls.disabled = true;
  controls.append(field(kText('Название эфира'), title), categorySection, field(kText('Язык эфира'), language),
    field(kText('Теги через запятую'), tags), content);
  form.append(status, controls);
  controls.addEventListener('input', onChange);
  controls.addEventListener('change', onChange);
  const ready = recordingApi('twitch/channel').then(info => {
    title.value = info.title;
    pick(info.categoryId, info.category);
    const code = info.language || 'other';
    if (![...language.options].some(option => option.value === code)) language.add(new Option(code, code));
    language.value = code;
    tags.value = info.tags.join(', ');
    branded.checked = info.branded;
    for (const [id, check] of fields) check.checked = info.labels.includes(id);
    controls.disabled = false;
    channelId = info.channelId;
    original = values();
    loaded = true;
    status.hidden = docked;
    status.textContent = docked ? '' : kText('Выберите категорию из результатов поиска. Изменения вступят в силу после сохранения.');
    return true;
  }, error => { status.textContent = error.message; return false; });

  function values() {
    return {
      title: title.value.trim(), categoryId: category.id, language: language.value.trim().toLowerCase(),
      tags: [...new Set(tags.value.split(',').map(value => value.trim()).filter(Boolean))],
      labels: fields.filter(([, check]) => check.checked).map(([id]) => id), branded: branded.checked,
    };
  }

  function diff(current) {
    return Object.fromEntries(Object.entries(current).filter(([key, value]) => JSON.stringify(value) !== JSON.stringify(original[key])));
  }
  return {
    form, ready,
    dirty: () => loaded && Boolean(query.value.trim() || Object.keys(diff(values())).length),
    saving: () => saving,
    focus: () => title.focus(),
    async save() {
      if (saving) throw Error(kText('Сохранение уже выполняется.'));
      if (!loaded) throw Error(status.textContent);
      if (query.value.trim()) throw Error(kText('Выберите категорию из списка или очистите строку поиска.'));
      const current = values();
      const changes = diff(current);
      if (!Object.keys(changes).length) throw Error(kText('Вы пока ничего не изменили.'));
      if ('title' in changes && !changes.title) throw Error(kText('Введите название эфира.'));
      saving = controls.disabled = true;
      try {
        await recordingApi('twitch/channel', { json: { ...changes, channelId } });
        original = current;
      } finally { saving = controls.disabled = false; }
    },
  };
}
