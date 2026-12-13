import { kText } from './i18n.js';
import { chatPlatform, chatTarget, readChatSettings } from './chat-routing.js';
import { loadAppearance } from './chat-appearance.js';
import { recordingApi } from './recording.js';
import { streamPlatforms, streamEndpoint } from './stream-config.js';
import { setupTwitchChat } from './twitch-chat.js';
import { chatViewport } from './chat-viewport.js';

const make = (tag, text = '') => Object.assign(document.createElement(tag), { textContent: text });
const button = (label, action) => Object.assign(make('button', label), { type: 'button', onclick: action });

export function setupStreamChat(panel, { profile, reveal, editConnection, editStyle }) {
  const native = make('section');
  native.className = 'chat-native';
  const twitch = setupTwitchChat(native);
  const toolbar = make('div');
  toolbar.className = 'chat-toolbar';
  const service = make('strong', kText('Чат'));
  const change = button(kText('Подключение'), editConnection);
  const style = button(kText('Вид'), editStyle);
  style.title = kText('Редактор оформления чата');
  toolbar.append(service, change, style);
  const browser = make('div');
  browser.className = 'chat-web';
  const feedback = make('p', kText('Настройте трансляцию, чтобы открыть чат.'));
  feedback.className = 'chat-empty';
  feedback.setAttribute('role', 'status');
  const footer = make('div');
  footer.className = 'chat-toolbar chat-web-footer';
  const refresh = button(kText('Обновить'), () => void sync({ manual: true, refresh: true }));
  const external = button(kText('В браузере'), () => { void window.kadrDesktop?.chatExternal(); });
  footer.append(refresh, external);
  panel.append(toolbar, native, feedback, browser, footer);

  let appearance = loadAppearance();
  let revision = 0;
  let fingerprint;
  let manualTarget;
  let retry;
  let pageReady = false;
  let location = '';
  let frame;
  let visibleEditor = true;

  function position() {
    const parent = panel.closest('[data-dock=chat]');
    const workspace = panel.closest('.dock-workspace');
    const covered = document.querySelector('dialog[open], .dock-drop-preview:not([hidden])');
    const rect = visibleEditor && pageReady && !parent?.hidden && !covered && browser.checkVisibility() ? browser.getBoundingClientRect() : null;
    const viewport = workspace?.parentElement.getBoundingClientRect();
    const menu = document.getElementById('popup');
    const visible = chatViewport(rect, viewport, innerWidth, innerHeight,
      rect && !menu.hidden ? menu.getBoundingClientRect() : null);
    const scale = appearance.zoom / 100;
    const next = JSON.stringify([visible, scale]);
    if (next === location) return;
    location = next;
    window.kadrDesktop?.chatPosition(visible, scale);
  }

  function watchFrame() {
    if (!visibleEditor || frame || !pageReady || !window.kadrDesktop) return;
    const update = () => {
      frame = undefined;
      position();
      if (visibleEditor && pageReady) frame = requestAnimationFrame(update);
    };
    frame = requestAnimationFrame(update);
  }

  function display(mode, text, { hasLink = false } = {}) {
    native.hidden = mode !== 'native';
    browser.hidden = mode !== 'browser';
    feedback.hidden = mode !== 'note';
    footer.hidden = !hasLink;
    external.hidden = !window.kadrDesktop;
    if (text) feedback.textContent = text;
    pageReady = mode === 'browser';
    position();
    watchFrame();
  }

  async function sync({ manual = false, refresh: force = false } = {}) {
    const { provider, settings } = profile();
    const selected = chatPlatform(provider, streamEndpoint(settings));
    const config = readChatSettings(selected, settings.chat);
    const key = JSON.stringify([provider, selected, settings.server, settings.address, settings.auth, config]);
    if (manual) {
      manualTarget = key;
      reveal(true);
      if (!force && pageReady && fingerprint === key) return;
    }
    if (!force && !manual && fingerprint === key) return;
    if (fingerprint !== key && pageReady) display('note', kText('Открываю чат новой площадки…'));
    fingerprint = key;
    const check = ++revision;
    clearTimeout(retry);
    service.textContent = selected === 'custom' ? kText('Чат') : streamPlatforms[selected].label;
    const status = selected === 'twitch'
      ? recordingApi('twitch/status').catch(() => null) : Promise.resolve(null);
    const credentials = recordingApi('live/credentials', { json: { provider, profile: settings } }).catch(() => null);
    const [account, saved] = await Promise.all([status, credentials]);
    if (check !== revision) return;
    const auto = config.auto && (saved?.saved || account?.login || config.target);
    const target = config.target || (selected === 'twitch' ? account?.login || twitch.room() : '');
    const destination = chatTarget(selected, target);
    if (auto && destination) reveal(false);
    if (manualTarget !== key && !auto) {
      display('note', kText('Настройте трансляцию или укажите канал.'));
      void window.kadrDesktop?.chatDock(null);
      return;
    }
    if (selected === 'twitch' && config.view === 'native' && (account?.chatAccess || !destination)) {
      display('native');
      void window.kadrDesktop?.chatDock(null);
      if (account?.chatAccess && (manual || auto)) void twitch.connectTo(destination?.id ?? '');
      return;
    }
    if (!destination) {
      display('note', selected === 'youtube' ? kText('Укажите адрес эфира или канал YouTube один раз.')
        : selected === 'kick' ? kText('Укажите логин или ссылку на канал Kick один раз.')
          : selected === 'twitch' ? kText('Привяжите аккаунт Twitch или укажите канал.')
            : kText('Укажите ссылку на отдельную страницу чата.'));
      void window.kadrDesktop?.chatDock(null);
      return;
    }
    if (!window.kadrDesktop) {
      display('note', kText('Панель страницы площадки доступна в приложении Windows.'));
      return;
    }
    display('note', kText('Открываю чат площадки…'));
    try {
      const dark = appearance.panelTheme === 'dark' || (appearance.panelTheme === 'system' && document.documentElement.dataset.theme !== 'light');
      const result = await window.kadrDesktop.chatDock({ provider: selected, target, dark });
      if (check !== revision || !result) return;
      if (result.waiting) {
        display('note', kText('Ожидаю активный эфир YouTube. Проверка повторится автоматически.'), { hasLink: true });
        retry = setTimeout(() => void sync({ refresh: true }), 25000);
      } else display('browser', '', { hasLink: true });
    } catch (error) {
      if (check === revision) {
        display('note', String(error.message).replace(/^Error invoking remote method '[^']+': Error: /, ''), { hasLink: true });
        if (destination.type === 'youtube-channel') retry = setTimeout(() => void sync({ refresh: true }), 25000);
      }
    }
  }

  display('note');
  return {
    overlay: twitch.canvas,
    setVisible(value) {
      visibleEditor = value;
      position();
      watchFrame();
    },
    bounds: () => pageReady && browser.checkVisibility() ? browser.getBoundingClientRect() : null,
    position,
    sync,
    applyAppearance(next) {
      const themeChanged = next.panelTheme !== appearance.panelTheme;
      appearance = next;
      twitch.applyStyle(next);
      position();
      if (pageReady && themeChanged) void sync({ refresh: true });
    },
  };
}
