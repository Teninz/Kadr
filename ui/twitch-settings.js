import { kText } from './i18n.js';
import { recordingApi } from './recording.js';
import { validTwitchClientId } from './stream-config.js';
import { legalButton, readDocument } from './privacy.js';

// Public Device Code client. The server still honors KADR_TWITCH_CLIENT_ID.
export const kadrClientId = 'cy3d21wbb2wexqi1k7lzg414kk28ip';
export function twitchClientId(custom) {
  const value = custom?.trim() || kadrClientId;
  return validTwitchClientId(value) ? value : null;
}

const urls = { activate: 'https://www.twitch.tv/activate', console: 'https://dev.twitch.tv/console/apps' };

export function twitchSettings(profile, { node, field, control, button, note, onEdit, onLinked }) {
  const panel = node('div', 'twitch-account');
  const feedback = node('p', 'settings-note');
  feedback.setAttribute('role', 'status');
  let timer;
  let revision = 0;

  async function openPage(page, code) {
    try {
      if (window.kadrDesktop) await window.kadrDesktop.openTwitchPage(page, code);
      else window.open(urls[page] + (code ? '?public=true&device-code=' + encodeURIComponent(code) : ''), '_blank', 'noopener,noreferrer');
    } catch { feedback.textContent = kText('Не удалось открыть браузер.'); }
  }

  function permissionsNotice() {
    const notice = note(kText('Twitch запросит доступ к ключу эфира, изменению данных канала, чтению и отправке сообщений, удалению сообщений и управлению блокировками. '));
    notice.append(legalButton(kText('Как используются данные'), () => readDocument()));
    return notice;
  }

  function draw(state) {
    if (state.pending) {
      const { code, nextAt, expiresAt } = state.pending;
      const actions = node('div', 'stream-key-actions');
      actions.append(button(kText('Открыть Twitch'), () => void openPage('activate', code)), button(kText('Отменить привязку'), () => void command('cancel')));
      panel.replaceChildren(note(kText('Подтвердите доступ в браузере. Если Twitch запросит код, введите его на twitch.tv/activate.')), node('kbd', 'twitch-code', code), actions, feedback);
      feedback.textContent = kText('Ожидаю подтверждения в браузере…');
      timer = setTimeout(() => {
        if (panel.isConnected && !panel.hidden) void command('poll');
      }, Math.max(350, Math.min(nextAt, expiresAt) - Date.now() + 100));
      return;
    }
    if (state.login) {
      const permissions = state.needsPermissions ? [button(kText('Обновить разрешения Twitch'),
        () => void command('device', { clientId: state.clientId }))] : [];
      const actions = node('div', 'stream-actions');
      if (state.broadcastAccess !== false && onEdit) actions.append(button(kText('Название и категория'), onEdit));
      actions.append(...permissions, button(kText('Отвязать аккаунт'), () => void command('unlink')));
      panel.replaceChildren(node('strong', '', `Twitch · @${state.login}`), ...(permissions.length ? [permissionsNotice()] : []), actions, feedback);
      feedback.textContent = state.needsPermissions ? kText('Подтвердите доступ к параметрам эфира и чату.')
        : kText('Доступны управление эфиром, чат и автоматическое получение ключа.');
      return;
    }
    const begin = () => {
      const clientId = state.configured ? '' : twitchClientId(profile.clientId);
      if (clientId === null) {
        feedback.textContent = kText('Проверьте Client ID или очистите поле для входа через KADR Studio.');
        return;
      }
      void command('device', { clientId });
    };
    const link = button(kText('Привязать учётную запись Twitch'), begin);
    link.className = 'twitch-link';
    const fields = [];
    if (!state.configured) {
      const custom = node('details','twitch-advanced');
      const current = profile.clientId === kadrClientId ? '' : profile.clientId || '';
      custom.open = Boolean(current);
      const id = control('text', current, value => { profile.clientId = value.trim(); });
      id.maxLength = 80;
      id.spellcheck = false;
      id.placeholder = kText('KADR Studio · по умолчанию');
      id.autocomplete = 'off';
      id.onkeydown = event => {
        if (event.key === 'Enter') { event.preventDefault(); if (!link.disabled) begin(); }
      };
      custom.append(node('summary','',kText('Свой Client ID')), field(kText('Client ID публичного приложения Twitch'), id),
        note(kText('Оставьте поле пустым для KADR Studio. Не вводите секрет или ключ эфира.')),
        button(kText('Консоль Twitch'), () => void openPage('console')));
      fields.push(custom);
    }
    panel.replaceChildren(permissionsNotice(), link, ...fields, feedback);
    feedback.textContent = state.revoked === false ? kText('Привязка удалена на этом компьютере. Разрешение в Twitch можно отозвать в настройках аккаунта.')
      : state.configured ? kText('Используется Client ID из окружения приложения.') : kText('Вход подтверждается на сайте Twitch. Сохранённый ключ останется доступен.');
  }

  async function command(action = 'status', json = {}) {
    clearTimeout(timer);
    const check = ++revision;
    if (action !== 'poll') {
      panel.querySelectorAll('button,input').forEach(item => { item.disabled = true; });
      feedback.textContent = kText('Подключаюсь к Twitch…');
    }
    try {
      const result = await recordingApi(`twitch/${action}`, action === 'status' ? {} : { json });
      if (check === revision && panel.isConnected && !panel.hidden) {
        draw(result);
        if (action === 'device' && result.pending && window.kadrDesktop) void openPage('activate', result.pending.code);
        if (action === 'poll' && result.login && !result.pending) onLinked?.(result);
      }
      if (action === 'unlink' || (action === 'poll' && result.login && !result.pending)) {
        window.dispatchEvent(new Event('kadr:stream-link-changed'));
      }
    } catch (error) {
      if (check !== revision) return;
      panel.querySelectorAll('button,input').forEach(item => { item.disabled = false; });
      if (action === 'poll' || action === 'status') {
        const retry = button(kText('Проверить привязку'), () => void command('status'));
        panel.replaceChildren(retry, feedback);
      }
      feedback.textContent = error.message;
    }
  }

  return {
    panel,
    show() {
      clearTimeout(timer);
      panel.replaceChildren(feedback);
      void command();
    },
  };
}
