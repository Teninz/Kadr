import { recordingApi } from './recording.js';
import { chatPlatform } from './chat-routing.js';
import { twitchSettings } from './twitch-settings.js';
import { audioSyncNotice, canTestStreamNetwork, streamAddress, streamAudioRates, streamEncoders, streamEndpoint, streamFrameRates,
  streamPlatforms, streamPresets, streamResolutions } from './stream-config.js';

export function streamSettings(draft, render, { node, field, choose, control, button, note, columns, withHelp, editBroadcast }, checks) {
  const provider = draft.provider;
  const platform = streamPlatforms[provider];
  const profile = draft.profiles[provider];
  const root = node('section', 'stream-settings');
  const line = node('div', 'stream-settings-note');
  line.setAttribute('role', 'status');
  const warning = node('p', 'rate-notice load');
  const bandwidth = node('p', 'rate-notice load');
  const report = node('div', 'stream-scan-result');
  const testReport = node('div', 'stream-test-result');
  testReport.setAttribute('role', 'status');
  report.hidden = testReport.hidden = warning.hidden = bandwidth.hidden = true;
  const state = checks[provider] ??= {};
  let revision = 0;

  const display = choose(Object.entries(streamPlatforms).map(([id, info]) => [id, info.label]), provider, value => {
    draft.provider = value;
    render(true);
  });
  display.id = 'stream-platform';
  const serverList = platform.servers.map(([label, address]) => [address, label]);
  if (platform.manual) serverList.push(['manual', 'Адрес из кабинета']);
  const server = choose(serverList, profile.server, value => { profile.server = value; clearScan(); updateServer(); });
  server.id = 'stream-server';
  const custom = control('text', profile.address, value => { profile.address = value.trim(); clearScan(); updateTestActions(); chatFields(); });
  custom.id = 'stream-address';
  custom.placeholder = 'rtmps://сервер:443/app';
  custom.maxLength = 500;
  custom.spellcheck = false;
  custom.addEventListener('change', () => { void loadKey(); });
  const customField = field('Адрес сервера', custom);
  const key = control('password', '', () => {});
  key.id = 'stream-key';
  key.autocomplete = 'off';
  key.spellcheck = false;
  key.maxLength = 512;
  const keyActions = node('div', 'stream-key-actions');
  const manualKey = columns(field('Ключ трансляции', key), keyActions);
  const twitch = provider === 'twitch' ? twitchSettings(profile, { node, field, control, button, note,
    onEdit: editBroadcast, onLinked: () => {
      if (!key.value && !keySaved) {
        profile.auth = authSelect.value = 'account';
        manualKey.hidden = line.hidden = true;
      }
    } }) : null;
  let keySaved = false;
  function payload() { return { provider, profile }; }

  async function loadKey(change = {}) {
    const check = ++revision;
    const address = streamEndpoint(profile);
    if (!streamAddress(address)) {
      line.textContent = 'Введите адрес сервера из кабинета площадки.';
      return;
    }
    try {
      const status = await recordingApi('live/credentials', { json: { ...payload(), ...change } });
      if (check !== revision) return;
      keySaved = status.saved;
      key.placeholder = status.saved ? 'Ключ сохранён' : 'Ключ из кабинета площадки';
      line.textContent = status.saved ? status.stored ? 'Ключ сохранён в защищённом хранилище Windows.' : 'Ключ действует до закрытия программы.'
        : 'Ключ потребуется перед первым эфиром на этом сервере.';
      if (Object.hasOwn(change, 'key')) {
        key.value = '';
        window.dispatchEvent(new Event('kadr:stream-link-changed'));
      }
    } catch (error) { if (check === revision) line.textContent = error.message; }
  }

  function updateServer() {
    customField.hidden = profile.server !== 'manual';
    updateTestActions();
    updateAuth();
  }

  function clearScan() {
    delete state.scan;
    delete state.scanError;
    report.hidden = true;
  }

  function updateAuth() {
    const account = profile.auth === 'account';
    manualKey.hidden = line.hidden = account;
    key.value = '';
    twitch?.show(account);
    if (!account) void loadKey();
  }

  function refreshWarnings() {
    warning.textContent = audioSyncNotice(profile.audioRate, platform.audio);
    warning.hidden = !warning.textContent;
    const total = (profile.bitrate + profile.audioRate) / 1000;
    bandwidth.hidden = !profile.upload || total <= profile.upload * .8;
    bandwidth.textContent = `Поток требует около ${total.toFixed(1)} Мбит/с. Оставьте запас исходящего канала для колебаний скорости.`;
  }

  const numeric = (value, min, max, step, update) => {
    const input = control('number', value, number => { update(Number.isFinite(number) ? number : 0); refreshWarnings(); });
    Object.assign(input, { min, max, step });
    return input;
  };
  const rates = streamAudioRates.filter(value => value <= (platform.maxAudio ?? 320));
  const format = streamResolutions.filter(([, height]) => height <= platform.maxHeight);
  const size = choose(format.map(([w, h]) => [`${w}x${h}`, `${w} × ${h}`]), `${profile.width}x${profile.height}`, value => {
    [profile.width, profile.height] = value.split('x').map(Number);
  });
  const keyframe = choose([1, 2, 3, 4].map(value => [value, `${value} с`]), profile.keyframe, value => { profile.keyframe = Number(value); });
  keyframe.disabled = ['twitch', 'kick'].includes(provider);
  function validBitrate(settings) {
    return Number.isInteger(settings.bitrate) && settings.bitrate >= 500 && settings.bitrate <= platform.cap;
  }
  const details = settings => `${settings.width} × ${settings.height} · ${settings.fps} FPS`;
  const target = settings => `${settings.bitrate.toLocaleString('ru-RU')} кбит/с видео · AAC ${settings.audioRate} кбит/с`;
  const testLocal = button('Тест кодирования', () => runTest('local'));
  testLocal.id = 'stream-test-local';
  const testNetwork = button(provider === 'twitch' ? 'Тест отправки Twitch' : 'Тест отправки RTMP', () => runTest('network'));
  testNetwork.id = 'stream-test-network';
  const testHint = note('');

  function updateTestActions() {
    const network = canTestStreamNetwork(provider, profile);
    testNetwork.hidden = !network;
    testHint.textContent = provider === 'twitch'
      ? 'Тест отправки передаёт в Twitch Inspector синтетическое видео и звук. Нужен сохранённый ключ или привязанный аккаунт.'
      : network ? 'Тест отправки передаёт синтетический поток на указанный локальный сервер.'
        : 'Тест кодирования измеряет битрейт и скорость обработки на этом компьютере.';
    testLocal.disabled = testNetwork.disabled = Boolean(state.pending);
    scan.disabled = Boolean(state.pending);
  }

  function showTest() {
    testReport.hidden = !state.test && state.pending !== 'test';
    if (state.pending === 'test') {
      delete testReport.dataset.status;
      testReport.replaceChildren(node('progress'), note('Измеряю битрейт на 10 секундах тестового видео и звука…'));
      return;
    }
    if (!state.test) return;
    const { result, settings, mode, error, label } = state.test;
    testReport.dataset.status = error ? 'error' : 'ready';
    const heading = label ?? (mode === 'network' ? 'Тест отправки' : 'Тест кодирования');
    testReport.replaceChildren(node('strong', '', heading), note(`${details(settings)} · Цель — ${target(settings)}`));
    if (error) { testReport.append(note(error)); return; }
    const metrics = node('div', 'stream-test-metrics');
    const measure = (name, value) => {
      const item = node('div');
      item.append(node('span', '', name), node('strong', '', value));
      return item;
    };
    const kbps = value => `${value.toLocaleString('ru-RU')} кбит/с`;
    metrics.append(measure('Измеренный битрейт потока', kbps(result.kbps)));
    if (result.sentKbps !== null) metrics.append(measure('Средняя скорость отправки', kbps(result.sentKbps)));
    if (result.speed !== null) metrics.append(measure('Относительно реального времени', `×${result.speed.toLocaleString('ru-RU')}`));
    testReport.append(metrics, note(`${streamEncoders[result.encoder]} · ${result.seconds} с · Видео, звук и контейнер FLV`));
    if (provider === 'twitch' && mode === 'network') {
      const inspector = button('Открыть Twitch Inspector', async () => {
        try {
          if (window.kadrDesktop) await window.kadrDesktop.openTwitchPage('inspector');
          else window.open('https://inspector.twitch.tv/', '_blank', 'noopener,noreferrer');
        } catch { testReport.append(note('Не удалось открыть браузер.')); }
      });
      inspector.classList.add('stream-inspector');
      testReport.append(inspector);
    }
  }

  async function runTest(mode, settings = profile, label) {
    if (state.pending) return;
    const selected = { ...settings };
    if (!validBitrate(selected)) {
      state.test = { settings: selected, error: `Введите битрейт видео от 500 до ${platform.cap} кбит/с.`, mode, label };
      showTest();
      testReport.scrollIntoView({ block: 'nearest' });
      return;
    }
    state.pending = 'test';
    updateTestActions();
    showTest();
    testReport.scrollIntoView({ block: 'nearest' });
    try {
      const result = await recordingApi('live/test', { json: { provider, profile: selected, mode } });
      state.test = { result, settings: selected, mode, label };
    } catch (error) {
      state.test = { settings: selected, error: error.message, mode, label };
    } finally {
      delete state.pending;
      state.refresh();
      if (testReport.isConnected) testReport.scrollIntoView({ block: 'nearest' });
    }
  }

  const scan = button('Сканировать систему и серверы', async () => {
    if (profile.server === 'manual' && profile.address && !streamAddress(profile.address)) {
      report.hidden = false;
      report.textContent = 'Исправьте адрес RTMP или RTMPS.';
      return;
    }
    if (state.pending) return;
    state.pending = 'scan';
    clearScan();
    updateTestActions();
    report.hidden = false;
    report.textContent = 'Проверяю кодировщики и доступность серверов…';
    try {
      const checked = JSON.stringify(profile);
      const result = await recordingApi('live/scan', { json: payload() });
      if (checked !== JSON.stringify(profile)) {
        state.scanError = 'Параметры изменились во время проверки. Запустите сканирование снова.';
        return;
      }
      state.scan = result;
    } catch (error) { state.scanError = error.message; }
    finally {
      delete state.pending;
      state.refresh();
      if (report.isConnected) report.scrollIntoView({ block: 'nearest' });
    }
  });
  scan.id = 'stream-scan';

  function showScan(result) {
      report.hidden = false;
      const items = node('ul', 'stream-server-results');
      for (const { label, routes } of result.servers) {
        const row = node('li');
        const protocols = node('div', 'stream-server-routes');
        for (const route of routes) {
          const protocol = route.transport.toUpperCase();
          const recommended = route.address === result.best?.address;
          const status = node('span', recommended ? 'recommended' : '', route.latency === null
            ? `${protocol} · ${route.error}`
            : `${protocol} · ${route.latency} мс · ${route.count}/3 ответов`);
          status.title = [new URL(route.address).host, route.spread === null ? '' : `Разброс времени ответа — ${route.spread} мс`,
            route.error, recommended ? 'Рекомендованный маршрут' : ''].filter(Boolean).join('\n');
          protocols.append(status);
        }
        row.append(node('strong', '', label), protocols);
        items.append(row);
      }
      const hardware = result.encoders.filter(entry => entry.available).map(entry => `${streamEncoders[entry.id]} ${entry.fps} кадр/с`).join(' · ');
      const cards = node('div', 'stream-presets');
      for (const preset of result.recommendations) {
        const rec = preset.profile;
        const card = node('article', 'stream-preset');
        card.dataset.tone = preset.id;
        const actions = node('div', 'stream-actions');
        const apply = button('Применить', () => {
          draft.profiles[provider] = { ...rec, auth: profile.auth, clientId: profile.clientId, chat: profile.chat };
          render();
        });
        apply.setAttribute('aria-label', `Применить «${preset.label}»`);
        const verify = button('Тест', () => runTest('local', rec, `Тест · ${preset.label}`));
        verify.setAttribute('aria-label', `Тест кодирования «${preset.label}»`);
        apply.disabled = verify.disabled = !preset.available;
        actions.append(apply, verify);
        card.append(node('h5', '', preset.label), note(preset.description), node('strong', '', details(rec)), note(target(rec)),
          note(preset.available ? streamEncoders[rec.encoder] : 'Мало запаса по сети или кодированию'), actions);
        cards.append(card);
      }
      const routes = node('details', 'stream-route-details');
      routes.open = true;
      routes.append(node('summary', '', 'Отклик серверов'), items);
      report.replaceChildren(node('h4', '', 'Результаты проверки'),
        note(`${result.cpu} · ${result.threads} потоков · ${result.memory} ГБ ОЗУ`),
        note(hardware ? `Тест кодирования 720p · ${hardware}` : 'Рабочий кодировщик H.264 не найден.'),
        note(result.best ? `Рекомендованный сервер — ${result.best.label} (${result.best.transport.toUpperCase()}).`
          : 'Для рекомендаций использованы доступные данные о кодировщиках.'),
        cards, ...(result.servers.length ? [routes] : []));
  }

  const authSelect = twitch && choose([['key', 'Ключ вручную'], ['account', 'Из аккаунта Twitch']], profile.auth,
    value => { profile.auth = value; updateAuth(); });
  const twitchFields = twitch ? [columns(
    field('Протокол передачи', choose([['rtmps', 'RTMPS · с шифрованием'], ['rtmp', 'RTMP · без шифрования']], profile.transport,
      value => { profile.transport = value; updateServer(); })),
    field('Источник ключа', authSelect),
  )] : [];

  function section(tone, title, ...content) {
    const block = node('section', 'settings-section');
    block.dataset.tone = tone;
    block.append(node('h4', '', title), ...content);
    return block;
  }
  const actions = node('div', 'stream-actions');
  actions.append(testLocal, testNetwork);
  const chatDestination = control('text', profile.chat.target, value => { profile.chat.target = value; });
  chatDestination.spellcheck = false;
  chatDestination.maxLength = 2000;
  const automatic = node('input');
  automatic.type = 'checkbox';
  automatic.checked = profile.chat.auto;
  automatic.onchange = () => { profile.chat.auto = automatic.checked; };
  const autoLabel = node('label', 'checkbox');
  autoLabel.append(automatic, node('span', '', 'Открывать автоматически'));
  const chatMode = field('Режим Twitch', choose([['native', 'Чат «Кадра»'], ['platform', 'Страница Twitch']],
    profile.chat.view, value => { profile.chat.view = value; }));
  const chatNote = note('');
  function chatFields() {
    const selected = chatPlatform(provider, profile.address);
    chatDestination.placeholder = { twitch: '@канал', kick: 'https://kick.com/канал',
      youtube: '@канал или ссылка на эфир' }[selected] ?? 'https://…';
    chatMode.hidden = selected !== 'twitch';
    chatNote.textContent = selected === 'twitch' ? 'У привязанного аккаунта канал можно определить автоматически.'
      : selected === 'youtube' ? 'Сохраните @канал для поиска текущего эфира или вставьте ссылку на конкретную трансляцию.'
        : selected === 'kick' ? 'Сохраните логин канала или ссылку на его страницу.' : 'Сохраните ссылку на отдельную страницу чата.';
  }
  const broadcastPanel = node('div', 'stream-section-stack');
  const diagnosticsPanel = node('div', 'stream-section-stack');
  const chatPanel = node('div', 'stream-section-stack');
  const modes = node('div', 'settings-subtabs');
  const sections = [['broadcast', 'Эфир', broadcastPanel], ['chat', 'Чат', chatPanel], ['diagnostics', 'Диагностика', diagnosticsPanel]];
  const tabs = sections.map(([id, label]) => button(label, () => selectSection(id)));
  function selectSection(selected) {
    state.section = selected;
    sections.forEach(([id, , panel], index) => {
      panel.hidden = id !== selected;
      tabs[index].setAttribute('aria-pressed', id === selected);
    });
  }
  modes.append(...tabs);
  broadcastPanel.append(
    section('network', 'Подключение', columns(field('Площадка', display), field('Сервер', server)), customField, ...twitchFields, manualKey, line, ...(twitch ? [twitch.panel] : [])),
    section('video', 'Кодирование',
    columns(field('Метод обработки', choose(Object.entries(streamEncoders), profile.encoder, value => { profile.encoder = value; })),
      field('Скорость кодирования', choose(Object.entries(streamPresets), profile.preset, value => { profile.preset = value; }))),
    columns(field('Разрешение эфира', size),
      field('Частота кадров', choose(streamFrameRates.map(fps => [fps, `${fps} FPS`]), profile.fps, value => { profile.fps = Number(value); }))),
    columns(field('Битрейт видео CBR, кбит/с', numeric(profile.bitrate, 500, platform.cap, 100, value => { profile.bitrate = value; })),
      field('Интервал ключевого кадра', keyframe)),
    columns(field('Битрейт звука AAC', choose(rates.map(rate => [rate, `${rate} кбит/с`]), profile.audioRate, value => {
      profile.audioRate = Number(value);
      refreshWarnings();
    })), field('Частота дискретизации звука', choose([[44100, '44,1 кГц'], [48000, '48 кГц']], profile.sampleRate, value => { profile.sampleRate = Number(value); }))),
    withHelp(field('Задержка эфира, с', numeric(profile.delay, 0, 45, 1, value => { profile.delay = value; })),
      'Задержка эфира', 'Кадр удерживает видео и звук перед отправкой. При обычном завершении сначала передаётся остаток буфера. Ноль отключает задержку.'),
    warning, bandwidth),
    section('network', 'При обрыве эфира', columns(
      field('Повторные подключения', choose([[0, 'Выключены'], [1, '1 попытка'], [3, '3 попытки'], [5, '5 попыток'], [10, '10 попыток']],
        profile.reconnect, value => { profile.reconnect = Number(value); })),
      field('Интервал', choose([3, 5, 10, 15, 30].map(n => [n, n + ' с']), profile.retrySeconds, value => { profile.retrySeconds = Number(value); }))),
      note('КАДР повторит подключение после обрыва начавшегося эфира. Буфер задержки заполнится заново. Локальная запись продолжится.')));
  diagnosticsPanel.append(
    section('scan', 'Подбор параметров и сервера',
      columns(withHelp(field('Исходящая скорость, Мбит/с', numeric(profile.upload, 0, 10000, .1, value => {
        profile.upload = value;
        clearScan();
      })), 'Исходящая скорость', 'Введите скорость отдачи по результатам сетевого теста. При нуле используются осторожные значения.'), scan),
      report),
    section('audio', 'Тест выбранных параметров', actions, testHint, testReport));
  chatPanel.append(section('network', 'Панель чата', field('Канал или ссылка', chatDestination), chatMode, autoLabel, chatNote));
  root.append(node('h3', '', 'Трансляция'), modes, broadcastPanel, chatPanel, diagnosticsPanel);
  selectSection(state.section ?? 'broadcast');
  chatFields();
  keyActions.append(
    button('Сохранить ключ', () => {
      if (!key.value.trim()) { line.textContent = 'Вставьте ключ трансляции.'; return; }
      void loadKey({ key: key.value.trim() });
    }),
    button('Удалить ключ', () => { void loadKey({ key: null }); }),
  );
  state.refresh = () => {
    updateTestActions();
    if (state.pending === 'scan' || state.scanError) {
      report.hidden = false;
      report.textContent = state.scanError ?? 'Проверяю кодировщики и доступность серверов…';
    } else if (state.scan) showScan(state.scan);
    showTest();
  };
  updateServer();
  refreshWarnings();
  state.refresh();
  return root;
}
