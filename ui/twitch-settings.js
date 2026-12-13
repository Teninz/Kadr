import { recordingApi } from './recording.js';

const urls = { activate: 'https://www.twitch.tv/activate', console: 'https://dev.twitch.tv/console/apps' };

export function twitchSettings(profile, { node, field, control, button, note, onEdit, onLinked }) {
  const panel = node('div', 'twitch-account');
  const feedback = node('p', 'settings-note');
  feedback.setAttribute('role', 'status');
  let timer;
  let revision = 0;
  let expanded = false;

  async function openPage(page, code) {
    try {
      if (window.kadrDesktop) await window.kadrDesktop.openTwitchPage(page, code);
      else window.open(urls[page] + (code ? '?public=true&device-code=' + encodeURIComponent(code) : ''), '_blank', 'noopener,noreferrer');
    } catch { feedback.textContent = 'Не удалось открыть браузер.'; }
  }

  function draw(state) {
    if (state.pending) {
      const { code, nextAt, expiresAt } = state.pending;
      const actions = node('div', 'stream-key-actions');
      actions.append(button('Открыть Twitch', () => void openPage('activate', code)), button('Отменить привязку', () => void command('cancel')));
      panel.replaceChildren(note('Подтвердите доступ в браузере. Если Twitch запросит код, введите его на twitch.tv/activate.'), node('kbd', 'twitch-code', code), actions, feedback);
      feedback.textContent = 'Ожидаю подтверждения в браузере…';
      timer = setTimeout(() => {
        if (panel.isConnected && !panel.hidden) void command('poll');
      }, Math.max(350, Math.min(nextAt, expiresAt) - Date.now() + 100));
      return;
    }
    if (state.login) {
      const permissions = state.needsPermissions ? [button('Обновить разрешения Twitch',
        () => void command('device', { clientId: state.clientId }))] : [];
      const actions = node('div', 'stream-actions');
      if (state.broadcastAccess !== false && onEdit) actions.append(button('Название и категория', onEdit));
      actions.append(...permissions, button('Отвязать аккаунт', () => void command('unlink')));
      panel.replaceChildren(node('strong', '', `Twitch · @${state.login}`), actions, feedback);
      feedback.textContent = state.needsPermissions ? 'Подтвердите доступ к параметрам эфира и чату.'
        : 'Доступны управление эфиром, чат и автоматическое получение ключа.';
      return;
    }
    if (!expanded) {
      const link = button('Привязать учётную запись Twitch', () => {
        expanded = true;
        if (state.configured || profile.clientId) void command('device', { clientId: profile.clientId });
        else draw(state);
      });
      link.className = 'twitch-link';
      panel.replaceChildren(link, feedback);
      feedback.textContent = 'Для изменения названия, категории и тегов. Сохранённый ключ останется доступен.';
      return;
    }
    const controls = node('div', 'stream-actions');
    controls.append(button('Получить код Twitch', () => void command('device', { clientId: profile.clientId })));
    const fields = [];
    if (!state.configured) {
      const id = control('text', profile.clientId, value => { profile.clientId = value.trim(); });
      id.maxLength = 80;
      id.spellcheck = false;
      id.placeholder = 'Client ID';
      id.autocomplete = 'off';
      id.onkeydown = event => {
        if (event.key === 'Enter') { event.preventDefault(); void command('device', { clientId: profile.clientId }); }
      };
      fields.push(field('Client ID приложения Twitch', id),
        note('В консоли Twitch зарегистрируйте приложение типа Public и укажите его Client ID. Секрет приложения и ключ трансляции сюда вводить не нужно.'));
      controls.append(button('Консоль Twitch', () => void openPage('console')));
    }
    panel.replaceChildren(...fields, controls, feedback);
    feedback.textContent = state.revoked === false ? 'Привязка удалена на этом компьютере. Разрешение в Twitch можно отозвать в настройках аккаунта.'
      : 'Twitch запросит доступ к ключу, данным эфира, чату и модерации канала.';
  }

  async function command(action = 'status', json = {}) {
    clearTimeout(timer);
    const check = ++revision;
    if (action !== 'poll') {
      panel.querySelectorAll('button').forEach(item => { item.disabled = true; });
      feedback.textContent = 'Подключаюсь к Twitch…';
    }
    try {
      const result = await recordingApi(`twitch/${action}`, action === 'status' ? {} : { json });
      if (check === revision && panel.isConnected && !panel.hidden) {
        draw(result);
        if (action === 'poll' && result.login && !result.pending) onLinked?.(result);
      }
      if (action === 'unlink' || (action === 'poll' && result.login && !result.pending)) {
        window.dispatchEvent(new Event('kadr:stream-link-changed'));
      }
    } catch (error) {
      if (check !== revision) return;
      panel.querySelectorAll('button').forEach(item => { item.disabled = false; });
      if (action === 'poll' || action === 'status') {
        const retry = button('Проверить привязку', () => void command('status'));
        panel.replaceChildren(retry, feedback);
      }
      feedback.textContent = error.message;
    }
  }

  return {
    panel,
    show(visible) {
      expanded = visible;
      clearTimeout(timer);
      panel.replaceChildren(feedback);
      void command();
    },
  };
}
