import { TwitchError } from './twitch-auth.mjs';

const broadcastPermission = 'channel:manage:broadcast';
const readPermission = 'user:read:chat';
const eventSocket = 'wss://eventsub.wss.twitch.tv/ws?keepalive_timeout_seconds=30';
const channelName = /^[a-z0-9_]{1,40}$/i;
const emoteId = /^[a-z0-9_-]{1,90}$/i;
const classifications = ['DebatedSocialIssuesAndPolitics', 'DrugsIntoxication', 'SexualThemes',
  'ViolentGraphic', 'Gambling', 'ProfanityVulgarity'];

function accepted(result, failure) {
  if (!result.ok) throw new TwitchError(failure, [400, 401, 403, 404, 429].includes(result.status) ? result.status : 502);
  return result.data;
}

function metadata(data) {
  return { channelId: data.broadcaster_id, title: data.title ?? '', categoryId: data.game_id ?? '', category: data.game_name ?? '',
    language: data.broadcaster_language ?? '', tags: data.tags ?? [], labels: data.content_classification_labels ?? [],
    branded: data.is_branded_content === true };
}

function messageData(event, at) {
  if (!event?.message_id || !Array.isArray(event.message?.fragments)) return null;
  return { id: event.message_id, user: event.chatter_user_name, userId: event.chatter_user_id, at,
    color: /^#[0-9a-f]{6}$/i.test(event.color) ? event.color : '',
    fragments: event.message.fragments.map(part => ({
      text: part.text, ...(part.type === 'emote' && emoteId.test(part.emote?.id ?? '') ? { emote: part.emote.id } : {}),
    })) };
}

export function createTwitchLiveTools(auth, fetchJson = fetch, Socket = WebSocket) {
  let session;
  let phase = 'idle';
  let error = '';
  let generation = 0;
  let version = 0;
  let messages = [];
  const moderationTargets = new Map();
  let emotes = {};
  let emoteErrors = [];
  let socket;
  let replacement;
  let watchdog;
  let retry;

  function resetSocket() {
    clearTimeout(watchdog);
    clearTimeout(retry);
    const previous = socket;
    const migrating = replacement;
    socket = replacement = undefined;
    previous?.close();
    migrating?.close();
  }

  function disconnect() {
    generation++;
    resetSocket();
    session = undefined;
    phase = 'idle';
    error = '';
    messages = [];
    moderationTargets.clear();
    emotes = {};
    emoteErrors = [];
    version++;
    return snapshot();
  }

  function snapshot() {
    return { phase, error, version, channel: session?.login ?? '', messages, emotes, emoteErrors };
  }

  async function publicData(url) {
    const response = await fetchJson(url, { redirect: 'error', signal: AbortSignal.timeout(6500) });
    if (response.status === 404) return null;
    if (!response.ok) throw Error('Emote provider unavailable');
    return response.json();
  }

  async function loadEmotes(id, current) {
    const providers = [
      ['BTTV', async () => {
        const base = 'https://api.betterttv.net/3/cached';
        const [global, room] = await Promise.all([publicData(`${base}/emotes/global`), publicData(`${base}/users/twitch/${id}`)]);
        return [...(global ?? []), ...(room?.channelEmotes ?? []), ...(room?.sharedEmotes ?? [])]
          .filter(item => emoteId.test(item.id) && item.code).map(item => [item.code, item.id]);
      }],
      ['7TV', async () => {
        const base = 'https://7tv.io/v3';
        const [global, room] = await Promise.all([publicData(`${base}/emote-sets/global`), publicData(`${base}/users/twitch/${id}`)]);
        return [...(global?.emotes ?? []), ...(room?.emote_set?.emotes ?? [])]
          .filter(item => emoteId.test(item.id) && item.name).map(item => [item.name, item.id]);
      }],
    ];
    await Promise.all(providers.map(async ([provider, read]) => {
      try {
        const entries = await read();
        if (current === generation) { emotes[provider] = Object.fromEntries(entries); version++; }
      } catch {
        if (current === generation) { emoteErrors.push(provider); version++; }
      }
    }));
  }

  function connectSocket(url, current, migrating = false) {
    const connection = new Socket(url);
    if (migrating) replacement = connection;
    else socket = connection;
    const active = () => current === generation && (socket === connection || replacement === connection);
    function offline(reason, reconnect = true) {
      if (!active()) return;
      resetSocket();
      phase = reconnect ? 'reconnecting' : 'error';
      error = reason;
      if (reconnect && session) retry = setTimeout(() => connectSocket(eventSocket, current), 3000).unref();
    }
    const armTimeout = ms => {
      clearTimeout(watchdog);
      watchdog = setTimeout(() => offline('Нет ответа от чата Twitch.'), ms).unref();
    };
    armTimeout(12000);
    connection.addEventListener('close', () => offline('Соединение с чатом Twitch потеряно.'));
    connection.addEventListener('error', () => offline('Не удалось подключиться к чату Twitch.'));
    connection.addEventListener('message', async incoming => {
      if (!active()) return;
      try {
        const { metadata, payload } = JSON.parse(incoming.data);
        const type = metadata?.message_type;
        if (type === 'session_welcome') {
          armTimeout(((payload.session.keepalive_timeout_seconds ?? 30) + 5) * 1000);
          if (replacement === connection) {
            const previous = socket;
            socket = connection;
            replacement = undefined;
            previous?.close();
          } else {
            const result = await auth.helix('eventsub/subscriptions', { permission: readPermission, method: 'POST', body: {
              type: 'channel.chat.message', version: '1',
              condition: { broadcaster_user_id: session.id, user_id: session.viewer },
              transport: { method: 'websocket', session_id: payload.session.id },
            } });
            if (!active()) return;
            accepted(result, 'Twitch не подключил чат этого канала.');
          }
          phase = 'live';
          error = '';
        } else if (type === 'session_reconnect' && replacement !== connection) {
          const target = new URL(payload.session.reconnect_url);
          if (target.protocol === 'wss:' && target.host === 'eventsub.wss.twitch.tv' && !replacement) {
            connectSocket(target.href, current, true);
          }
        } else if (type === 'revocation') {
          offline('Twitch отозвал подписку на чат. Проверьте разрешения аккаунта.', false);
        } else {
          if (!replacement) armTimeout(35000);
          const message = type === 'notification' && messageData(payload.event, metadata.message_timestamp);
          if (message && !messages.some(item => item.id === message.id)) {
            messages = [...messages.slice(-119), message];
            moderationTargets.set(message.id, message);
            if (moderationTargets.size > 160) moderationTargets.delete(moderationTargets.keys().next().value);
            version++;
          }
        }
      } catch (failure) {
        offline(failure instanceof TwitchError ? failure.message : 'Twitch прислал некорректный ответ чата.', false);
      }
    });
  }

  return {
    async channel() {
      const result = accepted(await auth.helix(id => `channels?broadcaster_id=${id}`, { permission: broadcastPermission }),
        'Не удалось прочитать параметры канала Twitch.');
      if (!result.data?.[0]) throw new TwitchError('Канал Twitch не найден.', 404);
      return metadata(result.data[0]);
    },
    async categories(query) {
      const search = typeof query === 'string' ? query.trim() : '';
      if (search.length < 2 || search.length > 80) throw new TwitchError('Для поиска категории введите от 2 до 80 символов.');
      const result = accepted(await auth.helix(`search/categories?${new URLSearchParams({ query: search, first: '12' })}`,
        { permission: broadcastPermission }), 'Twitch не смог найти категории.');
      return (result.data ?? []).map(({ id, name }) => ({ id, name }));
    },
    async updateChannel(data) {
      const { title, categoryId, language, tags, labels, branded, channelId } = data ?? {};
      const body = {};
      if (title !== undefined) {
        if (typeof title !== 'string' || !title.trim() || title.trim().length > 140) throw new TwitchError('Введите название до 140 символов.');
        body.title = title.trim();
      }
      if (categoryId !== undefined) {
        if (typeof categoryId !== 'string' || !/^\d{0,24}$/.test(categoryId)) throw new TwitchError('Выберите категорию Twitch.');
        body.game_id = categoryId;
      }
      if (language !== undefined) {
        if (typeof language !== 'string' || !/^(?:[a-z]{2}|other)$/.test(language)) throw new TwitchError('Выберите язык эфира.');
        body.broadcaster_language = language;
      }
      if (tags !== undefined) {
        if (!Array.isArray(tags) || tags.length > 10 || tags.some(tag => typeof tag !== 'string' || !/^[\p{L}\p{N}]{1,25}$/u.test(tag))) {
          throw new TwitchError('Можно указать до 10 тегов. Каждый тег содержит до 25 букв или цифр без пробелов.');
        }
        body.tags = tags;
      }
      if (labels !== undefined) {
        if (!Array.isArray(labels) || labels.some(label => !classifications.includes(label))) throw new TwitchError('Проверьте маркировки контента.');
        body.content_classification_labels = classifications.map(id => ({ id, is_enabled: labels.includes(id) }));
      }
      if (branded !== undefined) {
        if (typeof branded !== 'boolean') throw new TwitchError('Проверьте маркировку рекламы.');
        body.is_branded_content = branded;
      }
      if (!Object.keys(body).length) throw new TwitchError('Нет изменений для сохранения.');
      accepted(await auth.helix(id => {
        if (channelId !== undefined && channelId !== id) throw new TwitchError('Аккаунт изменился. Откройте данные эфира заново.');
        return `channels?broadcaster_id=${id}`;
      }, { permission: broadcastPermission, method: 'PATCH', body }),
      'Twitch отклонил изменения. Проверьте поля и доступ к редактированию канала.');
      return { saved: true };
    },
    async connect(input) {
      const desired = typeof input === 'string' ? input.trim().replace(/^@/, '').toLowerCase() : '';
      if (desired && !channelName.test(desired)) throw new TwitchError('Введите логин канала Twitch.');
      disconnect();
      const current = generation;
      phase = 'connecting';
      try {
        const user = await auth.identity(readPermission);
        let room = { id: user.userId, login: user.login };
        if (desired && desired !== user.login.toLowerCase()) {
          const result = accepted(await auth.helix(`users?login=${desired}`, { permission: readPermission }), 'Twitch не смог найти канал.');
          room = result.data?.[0];
          if (!room) throw new TwitchError('Канал Twitch не найден.', 404);
        }
        if (current === generation) {
          session = { id: room.id, login: room.login, viewer: user.userId };
          connectSocket(eventSocket, current);
          void loadEmotes(room.id, current);
        }
        return snapshot();
      } catch (failure) {
        if (current === generation) { phase = 'error'; error = failure.message; }
        throw failure;
      }
    },
    async send(input) {
      const message = typeof input === 'string' ? input.trim() : '';
      const room = session;
      if (!room || phase !== 'live') throw new TwitchError('Сначала подключитесь к чату.');
      if (!message || [...message].length > 500 || /[\r\n]/.test(message)) throw new TwitchError('Сообщение должно содержать от 1 до 500 символов.');
      const result = accepted(await auth.helix('chat/messages', { permission: 'user:write:chat', method: 'POST', body: {
        broadcaster_id: room.id, sender_id: room.viewer, message,
      } }), 'Twitch не отправил сообщение.');
      if (!result.data?.[0]?.is_sent) throw new TwitchError('Twitch отклонил сообщение. Проверьте ограничения чата.');
      return { sent: true };
    },
    async moderate(input) {
      const room = session;
      const { action, id } = input ?? {};
      const message = moderationTargets.get(id);
      if (!room || phase !== 'live' || !message || !/^\d+$/.test(message.userId ?? '')) {
        throw new TwitchError('Сообщение или пользователь уже недоступны.');
      }
      const query = new URLSearchParams({ broadcaster_id: room.id, moderator_id: room.viewer });
      if (action === 'delete') {
        query.set('message_id', message.id);
        accepted(await auth.helix(`moderation/chat?${query}`, { method: 'DELETE', permission: 'moderator:manage:chat_messages' }),
          'Twitch не удалил сообщение. Проверьте роль модератора в этом канале.');
      } else if (['timeout', 'ban', 'unban'].includes(action)) {
        const remove = action === 'unban';
        if (remove) query.set('user_id', message.userId);
        accepted(await auth.helix(`moderation/bans?${query}`, { method: remove ? 'DELETE' : 'POST',
          permission: 'moderator:manage:banned_users',
          ...(!remove ? { body: { data: { user_id: message.userId, ...(action === 'timeout' ? { duration: 600 } : {}) } } } : {}),
        }), 'Twitch отклонил действие. Проверьте роль модератора и статус пользователя.');
      } else throw new TwitchError('Неизвестное действие модерации.');
      if (session === room && action !== 'unban') {
        messages = messages.filter(item => action === 'delete' ? item !== message : item.userId !== message.userId);
        version++;
      }
      return { ok: true };
    },
    snapshot, disconnect,
  };
}
