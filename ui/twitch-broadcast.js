import { recordingApi } from './recording.js';

const classifications = [
  ['DebatedSocialIssuesAndPolitics', 'Политика и спорные социальные темы'],
  ['DrugsIntoxication', 'Наркотики и опьянение'],
  ['SexualThemes', 'Темы сексуального характера'],
  ['ViolentGraphic', 'Графическое насилие'],
  ['Gambling', 'Азартные игры'],
  ['ProfanityVulgarity', 'Ненормативная лексика'],
];

export function twitchBroadcastForm({ node, field, button }) {
  const form = node('section', 'twitch-broadcast');
  const status = node('p', 'settings-note', 'Загружаю сведения о канале Twitch…');
  status.setAttribute('role', 'status');
  const input = (maxLength, placeholder = '') => Object.assign(node('input'), { type: 'text', maxLength, placeholder });
  const title = input(140);
  const language = node('select');
  const languages = new Intl.DisplayNames(['ru'], { type: 'language' });
  for (const code of ['ru', 'en', 'uk', 'de', 'fr', 'es', 'pt', 'it', 'pl', 'tr', 'ja', 'ko', 'zh', 'other']) {
    language.add(new Option(code === 'other' ? 'Другой' : languages.of(code), code));
  }
  const tags = input(275, 'Игры, Русский, Кооператив');
  const query = input(80, 'Игра или категория');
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

  function pick(id, name) {
    clearTimeout(searchTimer);
    query.value = '';
    category = { id, name };
    display.textContent = name || 'Категория не выбрана';
    suggestions.replaceChildren();
    searchNumber++;
  }

  async function search() {
    clearTimeout(searchTimer);
    if (!form.isConnected || !form.closest('dialog[open]')) return;
    const value = query.value.trim();
    const latest = ++searchNumber;
    if (value.length < 2) { suggestions.replaceChildren(node('p', 'settings-note', 'Введите хотя бы два символа.')); return; }
    suggestions.replaceChildren(node('p', 'settings-note', 'Ищу категории…'));
    try {
      const results = await recordingApi('twitch/categories', { json: { query: value } });
      if (latest !== searchNumber || !form.isConnected) return;
      suggestions.replaceChildren(...results.map(({ id, name }) => button(name, () => { pick(id, name); query.value = ''; })));
      if (!results.length) suggestions.append(node('p', 'settings-note', 'Категории не найдены.'));
    } catch (error) {
      if (latest === searchNumber) suggestions.replaceChildren(node('p', 'settings-note', error.message));
    }
  }

  query.setAttribute('aria-label', 'Поиск категории Twitch');
  query.oninput = () => {
    clearTimeout(searchTimer);
    searchNumber++;
    suggestions.replaceChildren();
    if (query.value.trim().length >= 2) searchTimer = setTimeout(search, 320);
  };
  query.onkeydown = event => { if (event.key === 'Enter') { event.preventDefault(); void search(); } };
  searchRow.append(query, button('Найти', search));
  categoryInfo.append(display, button('Убрать', () => pick('', '')));
  const categorySection = node('div', 'twitch-category');
  categorySection.append(node('strong', '', 'Категория'), categoryInfo, searchRow, suggestions);
  const content = node('details', 'twitch-classifications');
  content.append(node('summary', '', 'Маркировки контента'));
  const flag = () => Object.assign(node('input'), { type: 'checkbox' });
  const branded = flag();
  const fields = classifications.map(([id, label]) => {
    const check = flag();
    content.append(field(label, check));
    return [id, check];
  });
  content.append(field('Брендированный контент', branded));
  const controls = node('fieldset', 'twitch-broadcast-fields');
  controls.disabled = true;
  controls.append(field('Название эфира', title), categorySection, field('Язык эфира', language),
    field('Теги через запятую', tags), content);
  form.append(status, controls);
  void recordingApi('twitch/channel').then(info => {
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
    status.textContent = 'Выберите категорию из результатов поиска. Изменения вступят в силу после сохранения.';
  }, error => { status.textContent = error.message; });

  function values() {
    return {
      title: title.value.trim(), categoryId: category.id, language: language.value.trim().toLowerCase(),
      tags: [...new Set(tags.value.split(',').map(value => value.trim()).filter(Boolean))],
      labels: fields.filter(([, check]) => check.checked).map(([id]) => id), branded: branded.checked,
    };
  }

  return {
    form,
    async save() {
      if (!loaded) throw Error(status.textContent);
      if (query.value.trim()) throw Error('Выберите категорию из списка или очистите строку поиска.');
      const current = values();
      const changes = Object.fromEntries(Object.entries(current).filter(([key, value]) => JSON.stringify(value) !== JSON.stringify(original[key])));
      if (!Object.keys(changes).length) throw Error('Вы пока ничего не изменили.');
      if ('title' in changes && !changes.title) throw Error('Введите название эфира.');
      await recordingApi('twitch/channel', { json: { ...changes, channelId } });
    },
  };
}
