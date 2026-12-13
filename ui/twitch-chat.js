import { kText, kFmt } from './i18n.js';
import { recordingApi } from './recording.js';
import { allowNativeChat, savePrivacy, updateChecks } from './privacy.js';
import { clockLabel, loadAppearance, paintOverlay, readAppearance, stylePanel } from './chat-appearance.js';

const prefsKey = 'kadr-twitch-chat';
const providers = ['BTTV', '7TV'];
const validId = /^[a-z0-9_-]{1,90}$/i;
const make = (tag, text = '') => Object.assign(document.createElement(tag), { textContent: text });
const imageUrl = (provider, id) => {
  if (!validId.test(id)) return '';
  if (provider === 'BTTV') return `https://cdn.betterttv.net/emote/${id}/2x`;
  if (provider === '7TV') return `https://cdn.7tv.app/emote/${id}/2x.webp`;
  return `https://static-cdn.jtvnw.net/emoticons/v2/${id}/default/dark/2.0`;
};

export function setupTwitchChat(panel) {
  let saved;
  try { saved = JSON.parse(localStorage.getItem(prefsKey)); } catch {}
  const preferences = { channel: typeof saved?.channel === 'string' ? saved.channel : '',
    BTTV: saved?.BTTV !== false, '7TV': saved?.['7TV'] !== false };
  let state = { phase: 'idle', messages: [], emotes: {}, emoteErrors: [] };
  let busy = false;
  let timer;
  let revision = 0;
  let appearance = loadAppearance();
  const cache = new Map();
  const canvas = make('canvas');
  Object.assign(canvas, { width: 450, height: 630 });
  const room = make('input');
  Object.assign(room, { value: preferences.channel, maxLength: 41, placeholder: kText('Мой канал') });
  room.setAttribute('aria-label', kText('Логин канала Twitch'));
  const connect = make('button', kText('Подключить'));
  connect.type = 'button';
  const roomBar = make('div');
  roomBar.className = 'chat-bar';
  roomBar.append(room, connect);
  const options = make('div');
  options.className = 'chat-emotes';
  for (const provider of providers) {
    const label = make('label');
    const input = make('input');
    Object.assign(input, { type: 'checkbox', checked: preferences[provider] });
    input.onchange = () => { preferences[provider] = input.checked; save(); showMessages(); };
    label.append(input, provider);
    options.append(label);
  }
  const status = make('p', kText('Подключите свой канал или укажите другой.'));
  status.className = 'chat-status';
  status.setAttribute('role', 'status');
  const log = make('div');
  log.className = 'chat-log';
  log.setAttribute('aria-label', kText('Сообщения Twitch'));
  log.setAttribute('role', 'log');
  const modBar = make('div');
  modBar.className = 'chat-moderation';
  modBar.hidden = true;
  const sendBar = make('form');
  sendBar.className = 'chat-bar';
  const input = make('input');
  Object.assign(input, { placeholder: kText('Сообщение в чат'), maxLength: 500 });
  input.setAttribute('aria-label', kText('Сообщение в чат'));
  const send = make('button', '↑');
  send.setAttribute('aria-label', kText('Отправить сообщение'));
  send.title = kText('Отправить сообщение');
  sendBar.append(input, send);
  panel.append(roomBar, options, status, log, modBar, sendBar);

  function moderation(message) {
    modBar.hidden = false;
    const close = make('button', '×');
    close.setAttribute('aria-label', kText('Закрыть действия модерации'));
    close.onclick = () => { modBar.hidden = true; };
    const actions = [['delete', kText('Удалить')], ['timeout', kText('Тайм-аут 10 мин')], ['ban', kText('Бан')], ['unban', kText('Разбан')]];
    modBar.replaceChildren(make('strong', message.user), close);
    for (const [action, label] of actions) {
      const button = make('button', label);
      button.onclick = async () => {
        if (action === 'ban' && !window.confirm(kFmt`Заблокировать ${message.user} в чате?`)) return;
        try {
          await recordingApi('twitch/chat-moderate', { json: { action, id: message.id } });
          button.textContent = kText('Готово');
          setTimeout(() => { if (button.isConnected) button.textContent = label; }, 1200);
          if (action === 'delete') modBar.hidden = true;
        } catch (error) {
          modBar.querySelector('.mod-error')?.remove();
          const feedback = make('p', error.message);
          feedback.className = 'mod-error';
          modBar.append(feedback);
        }
      };
      modBar.append(button);
    }
  }

  function save() {
    localStorage.setItem(prefsKey, JSON.stringify(preferences));
  }

  function tokens(message) {
    return message.fragments.flatMap(part => part.emote ? [{ text: part.text, src: imageUrl('Twitch', part.emote) }]
      : part.text.split(/(\s+)/u).filter(Boolean).map(text => {
        for (const provider of providers) {
          if (preferences[provider] && Object.hasOwn(state.emotes[provider] ?? {}, text)) {
            return { text, src: imageUrl(provider, state.emotes[provider][text]) };
          }
        }
        return { text };
      }));
  }

  function drawOverlay() {
    paintOverlay(canvas, state.messages, appearance, message => tokens(message).map(run => {
        let asset = run.src && cache.get(run.src);
        if (run.src && !asset) {
          asset = new Image();
          asset.crossOrigin = 'anonymous';
          asset.onload = drawOverlay;
          asset.src = run.src;
          if (cache.size > 200) cache.delete(cache.keys().next().value);
          cache.set(run.src, asset);
        }
        return { text: run.text, image: asset?.complete && asset.naturalWidth ? asset : null };
    }));
  }

  function showMessages(appendOnly = false) {
    const atBottom = log.scrollHeight - log.scrollTop - log.clientHeight < 30;
    const existing = new Map([...log.children].map(node => [node.dataset.message, node]));
    const elements = state.messages.map(message => {
      if (appendOnly && existing.has(message.id)) return existing.get(message.id);
      const line = make('p');
      line.dataset.message = message.id;
      const time = clockLabel(message.at);
      if (time) line.append(Object.assign(make('time', time), { className: 'chat-time' }));
      let user;
      if (/^\d+$/.test(message.userId ?? '')) {
        user = make('button', message.user + (appearance.panelStack ? '' : ':'));
        user.className = 'chat-user';
        user.title = kText('Модерация пользователя');
        user.onclick = () => moderation(message);
      } else user = make('strong', message.user + (appearance.panelStack ? '' : ':'));
      if (appearance.originalNames && /^#[0-9a-f]{6}$/i.test(message.color ?? '')) user.style.color = message.color;
      line.append(user, ' ');
      for (const part of tokens(message)) {
        if (!part.src) { line.append(part.text); continue; }
        const img = make('img');
        img.alt = img.title = part.text;
        img.onerror = () => img.replaceWith(part.text);
        img.src = part.src;
        line.append(img);
      }
      return line;
    });
    if (appendOnly) {
      const recent = new Set(elements);
      for (const node of existing.values()) if (!recent.has(node)) node.remove();
      for (const node of elements) if (!node.isConnected) log.append(node);
    } else log.replaceChildren(...elements);
    if (atBottom) log.scrollTop = log.scrollHeight;
    drawOverlay();
  }

  function show(next) {
    const changed = next.version !== state.version;
    const appendOnly = next.channel === state.channel && JSON.stringify(next.emotes) === JSON.stringify(state.emotes);
    state = next;
    if (next.phase === 'idle') modBar.hidden = true;
    const connected = ['connecting', 'reconnecting', 'live'].includes(next.phase);
    connect.textContent = connected ? kText('Отключить') : kText('Подключить');
    room.disabled = connected;
    connect.disabled = busy;
    send.disabled = input.disabled = next.phase !== 'live';
    status.textContent = next.error || (next.phase === 'live' ? `@${next.channel}${next.emoteErrors.length
      ? kFmt` · Не загрузились эмоции ${next.emoteErrors.join(', ')}` : ''}`
      : connected ? kText('Подключение…') : kText('Подключите свой канал или укажите другой.'));
    if (changed) showMessages(appendOnly);
  }

  async function poll(check) {
    try {
      const next = await recordingApi('twitch/chat');
      if (revision === check && !busy) show(next);
    } catch (error) { if (revision === check) status.textContent = error.message; }
    if (revision === check && ['connecting', 'reconnecting', 'live'].includes(state.phase)) {
      timer = setTimeout(() => void poll(check), 1250);
    }
  }

  const isConnected = () => ['connecting', 'reconnecting', 'live'].includes(state.phase);
  async function changeConnection(channel, disconnect) {
    if (!disconnect && !allowNativeChat()) {
      status.textContent = kText('Для встроенного чата нужно разрешить запросы BetterTTV и 7TV. Нажмите «Подключить» или откройте «Конфиденциальность».');
      return;
    }
    clearTimeout(timer);
    const check = ++revision;
    busy = connect.disabled = true;
    status.textContent = disconnect ? kText('Отключаю чат…') : kText('Подключаю чат…');
    try {
      if (!disconnect) { preferences.channel = room.value = channel.trim(); save(); }
      const next = await recordingApi(`twitch/chat-${disconnect ? 'disconnect' : 'connect'}`, { json: { channel: preferences.channel } });
      if (revision === check) {
        show(next);
        if (!disconnect) timer = setTimeout(() => void poll(check), 1250);
      }
    } catch (error) { if (revision === check) status.textContent = error.message; }
    finally { if (revision === check) busy = connect.disabled = false; }
  }
  connect.onclick = () => {
    if (!isConnected() && !allowNativeChat()) {
      if (!window.confirm(kText('Встроенный чат передаёт идентификатор канала в BetterTTV и 7TV для загрузки эмоций. Разрешить это на данном компьютере? Изменить выбор можно в настройках конфиденциальности.'))) return;
      savePrivacy({updates:updateChecks(),nativeChat:true});
    }
    return changeConnection(room.value, isConnected());
  };
  window.addEventListener('kadr:chat-permission', () => {
    if (!allowNativeChat()) void changeConnection('',true);
  });

  sendBar.onsubmit = async event => {
    event.preventDefault();
    const text = input.value.trim();
    if (!text || send.disabled) return;
    send.disabled = true;
    try {
      await recordingApi('twitch/chat-send', { json: { message: text } });
      if (input.value.trim() === text) input.value = '';
    } catch (error) { status.textContent = error.message; }
    finally { send.disabled = state.phase !== 'live'; }
  };
  show(state);
  stylePanel(log, appearance);
  return {
    canvas,
    connectTo(channel) {
      if (busy) return;
      if (isConnected() && state.channel?.toLowerCase() === channel.toLowerCase()) return;
      return changeConnection(channel, false);
    },
    room: () => room.value,
    applyStyle(style) {
      appearance = readAppearance(style);
      stylePanel(log, appearance);
      showMessages();
    },
  };
}
