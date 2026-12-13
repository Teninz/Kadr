import { validTwitchClientId } from './ui/stream-config.js';

const requiredScope = 'channel:read:stream_key';
const scopes = [requiredScope, 'channel:manage:broadcast', 'user:read:chat', 'user:write:chat',
  'moderator:manage:chat_messages', 'moderator:manage:banned_users'];
const storageId = 'oauth:twitch:v1';
const identity = 'https://id.twitch.tv/oauth2';
const hourly = 60 * 60 * 1000;

export class TwitchError extends Error {
  constructor(message, code = 400) {
    super(message);
    this.code = code;
  }
}

export function createTwitchAuth(vault, request = fetch, defaultClientId = process.env.KADR_TWITCH_CLIENT_ID) {
  const configured = validTwitchClientId(defaultClientId);
  let linked;
  let pending;
  let tail = Promise.resolve();
  let checkedAt = 0;
  let heartbeat;
  let loaded = false;

  function serialize(action) {
    const task = tail.then(action);
    tail = task.catch(() => {});
    return task;
  }

  async function load() {
    if (loaded) return;
    if (vault?.persistent()) {
      const stored = await vault.get(storageId);
      if (stored) linked = JSON.parse(stored);
    }
    loaded = true;
  }

  async function store(account) {
    if (vault?.persistent()) await vault.set(storageId, account ? JSON.stringify(account) : null);
    linked = account;
  }

  async function http(url, options = {}) {
    try {
      const response = await request(url, { ...options, redirect: 'error', signal: AbortSignal.timeout(7000) });
      return { ok: response.ok, status: response.status, data: await response.json().catch(() => ({})) };
    } catch { throw new TwitchError('Не удалось связаться с Twitch. Проверьте доступность сайта Twitch.', 502); }
  }

  function form(path, fields) {
    return http(`${identity}/${path}`, { method: 'POST', body: new URLSearchParams(fields) });
  }

  function accountFromTokens(raw, clientId, previous = {}) {
    if (typeof raw.access_token !== 'string' || typeof raw.refresh_token !== 'string') {
      throw new TwitchError('Twitch не вернул полный сеанс авторизации.', 502);
    }
    return { ...previous, clientId, access: raw.access_token, refresh: raw.refresh_token };
  }

  async function validate(account) {
    const response = await http(`${identity}/validate`, { headers: { Authorization: `OAuth ${account.access}` } });
    if (response.status === 401) return null;
    if (!response.ok) throw new TwitchError('Twitch не смог проверить вход. Повторите попытку позже.', 502);
    const info = response.data;
    if (info.client_id !== account.clientId || !info.scopes?.includes(requiredScope) || !/^\d+$/.test(info.user_id) ||
        !/^[a-z0-9_]{1,40}$/i.test(info.login) || (account.userId && account.userId !== info.user_id)) return null;
    checkedAt = Date.now();
    return { ...account, userId: info.user_id, login: info.login, scopes: info.scopes };
  }

  async function ensure(forceRefresh = false) {
    await load();
    if (!linked) return null;
    if (!forceRefresh && Date.now() - checkedAt < hourly) return linked;
    if (!forceRefresh) {
      const valid = await validate(linked);
      if (valid) { linked = valid; return linked; }
    }
    const refreshed = await form('token', { client_id: linked.clientId, grant_type: 'refresh_token', refresh_token: linked.refresh });
    if ([400, 401].includes(refreshed.status)) {
      await store(null);
      return null;
    }
    if (!refreshed.ok) throw new TwitchError('Не удалось обновить сеанс Twitch. Повторите попытку позже.', 502);
    const updated = accountFromTokens(refreshed.data, linked.clientId, linked);
    // Public-client refresh tokens rotate on use. Persist the replacement before making another request.
    await store(updated);
    const valid = await validate(updated);
    if (!valid) await store(null);
    else linked = valid;
    return linked;
  }

  function view() {
    if (pending && Date.now() >= pending.expiresAt) pending = undefined;
    return { login: linked?.login ?? '', configured, clientId: linked?.clientId ?? '',
      broadcastAccess: linked?.scopes?.includes('channel:manage:broadcast') === true,
      chatAccess: linked?.scopes?.includes('user:read:chat') === true,
      needsPermissions: Boolean(linked && !scopes.every(scope => linked.scopes?.includes(scope))), pending: pending ? {
      code: pending.code, expiresAt: pending.expiresAt, nextAt: pending.nextAt,
    } : null };
  }

  async function use(permission, action) {
    let account = await ensure();
    const check = () => {
      if (!account) throw new TwitchError('Привяжите аккаунт Twitch в настройках трансляции.', 401);
      if (permission && !account.scopes?.includes(permission)) {
        throw new TwitchError('Обновите разрешения Twitch в настройках трансляции.', 403);
      }
    };
    check();
    let result = await action(account);
    if (result.status === 401) {
      account = await ensure(true);
      check();
      result = await action(account);
    }
    return result;
  }

  return {
    boot() {
      if (heartbeat) return;
      void serialize(() => ensure()).catch(() => {});
      heartbeat = setInterval(() => { void serialize(() => ensure()).catch(() => {}); }, hourly);
      heartbeat.unref();
    },
    status: () => serialize(async () => { await load(); return view(); }),
    begin: clientId => serialize(async () => {
      await load();
      const id = configured ? defaultClientId : clientId || linked?.clientId;
      if (!validTwitchClientId(id)) throw new TwitchError('Укажите Client ID публичного приложения в консоли Twitch.');
      const result = await form('device', { client_id: id, scopes: scopes.join(' ') });
      if (!result.ok) throw new TwitchError('Twitch отклонил Client ID. Проверьте регистрацию и тип Public.');
      const { device_code: device, user_code: code, expires_in: expires, interval } = result.data;
      if (typeof device !== 'string' || !/^[a-z0-9-]{4,24}$/i.test(code) || !Number.isFinite(expires) || expires < 5) {
        throw new TwitchError('Twitch вернул неполный код подтверждения.', 502);
      }
      const now = Date.now();
      const delay = Math.max(5, Number(interval) || 5) * 1000;
      pending = { id, device, code, expiresAt: now + expires * 1000, nextAt: now + delay, delay };
      return view();
    }),
    poll: () => serialize(async () => {
      if (!view().pending || Date.now() < pending.nextAt) return view();
      pending.nextAt = Date.now() + pending.delay;
      const result = await form('token', { client_id: pending.id, scopes: scopes.join(' '), device_code: pending.device,
        grant_type: 'urn:ietf:params:oauth:grant-type:device_code' });
      if (result.data.message === 'authorization_pending') return view();
      if (result.data.message === 'slow_down' || result.status === 429) {
        pending.delay += 5000;
        pending.nextAt = Date.now() + pending.delay;
        return view();
      }
      const id = pending.id;
      pending = undefined;
      if (!result.ok) throw new TwitchError('Код Twitch истёк или вход был отменён. Запросите новый код.');
      const valid = await validate(accountFromTokens(result.data, id));
      if (!valid) throw new TwitchError('Twitch не подтвердил право читать ключ трансляции.');
      await store(valid);
      return view();
    }),
    cancel: () => serialize(() => { pending = undefined; return view(); }),
    unlink: () => serialize(async () => {
      await load();
      const previous = linked;
      pending = undefined;
      await store(null);
      checkedAt = 0;
      const revoked = previous ? await form('revoke', { client_id: previous.clientId, token: previous.access })
        .then(result => result.ok, () => false) : true;
      return { ...view(), revoked };
    }),
    helix: (path, { permission, method = 'GET', body } = {}) => serialize(() => use(permission, account => {
      const resource = typeof path === 'function' ? path(account.userId) : path;
      return http(`https://api.twitch.tv/helix/${resource}`, { method, headers: {
        'Client-Id': account.clientId, Authorization: `Bearer ${account.access}`, 'Content-Type': 'application/json',
      }, ...(body ? { body: JSON.stringify(body) } : {}) });
    })),
    identity: permission => serialize(() => use(permission, account => ({ login: account.login, userId: account.userId }))),
    key: () => serialize(async () => {
      const result = await use(requiredScope, account => http(`https://api.twitch.tv/helix/streams/key?broadcaster_id=${account.userId}`, { headers: {
        'Client-Id': account.clientId, Authorization: `Bearer ${account.access}`,
      } }));
      const key = result.data.data?.[0]?.stream_key;
      if (!result.ok || typeof key !== 'string') throw new TwitchError('Twitch не выдал ключ. Проверьте доступ к трансляциям в кабинете.');
      return key;
    }),
    close() { clearInterval(heartbeat); },
  };
}
