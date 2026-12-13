const node = (tag, cls, text = '') => Object.assign(document.createElement(tag), { className: cls, textContent: text });
const sizeText = size => size < 1048576 ? Math.ceil(size / 1024) + ' КБ' :
  (size / 1048576).toLocaleString('ru-RU', {maximumFractionDigits:1}) + ' МБ';
const pref = 'kadr-check-updates';
const automatic = () => localStorage.getItem(pref) !== 'off';

export function setupUpdates({ openDialog, closeDialog, busy, beforeRestart }) {
  const desktop = window.kadrDesktop;
  if (!desktop?.updates) return null;
  let state = 'idle', info = {}, failure = '', pending = false, panel, progress = 0;
  let timer, revision = 0;
  const dialog = document.getElementById('dialog');
  const ok = document.getElementById('dialog-submit');
  const cancel = dialog.querySelector('[data-action=cancel]');
  const closer = document.getElementById('dialog-close');
  const shown = () => panel?.isConnected && dialog.open;
  const button = (text, run, cls = '') => Object.assign(node('button', cls, text), { type: 'button', onclick: run });
  const call = async action => {
    try { return await desktop.updates(action); }
    catch { return {error:'Нет связи со службой обновлений. Перезапустите КАДР.'}; }
  };
  desktop.onUpdateProgress(value => {
    if (state !== 'loading') return;
    progress = value;
    if (shown()) {
      panel.querySelector('progress').value = value;
      panel.querySelector('output').textContent = value + '%';
    }
  });

  function render() {
    if (!shown()) return;
    const small = info.mode === 'ui';
    const installing = state === 'installing';
    const loading = state === 'loading';
    const blocked = busy();
    const titles = {
      checking: 'Проверяем GitHub…', latest: 'Установлена последняя версия',
      offer: 'Доступен КАДР ' + info.next, loading: 'Загрузка обновления',
      ready: 'Обновление готово', installing: 'Подготовка к перезапуску…', error: 'Обновление недоступно',
    };
    const title = node('strong','update-title',titles[state]);
    title.setAttribute('role','status');
    const text = node('p','settings-note');
    const auto = node('label','checkbox');
    const toggle = Object.assign(node('input',''), {type:'checkbox', checked:automatic()});
    toggle.onchange = () => localStorage.setItem(pref, toggle.checked ? 'on' : 'off');
    auto.append(toggle, 'Проверять обновления при запуске');
    const link = button('Страница выпуска ↗', () => void call('page'), 'update-link');
    const controls = node('div','update-options');
    controls.append(auto, link);
    panel.replaceChildren(title);
    if (info.next && state !== 'error') {
      const row = node('div','update-build');
      row.append(node('b','', info.version + '  →  ' + info.next),
        node('span','',small ? 'Интерфейс' : 'Полная версия'), node('span','',sizeText(info.size)));
      panel.append(row);
    }
    text.textContent = state === 'error' ? failure : state === 'latest' ? 'КАДР ' + info.version + ' · Windows x64' :
      state === 'checking' ? 'Ищем последнюю стабильную версию в Teninz/Kadr.' :
      small ? 'Изменился только интерфейс. Пакет применится после перезапуска КАДР без переустановки.' :
      'Обновление затрагивает компоненты приложения. Установщик заменит текущую версию и снова откроет КАДР. Профиль и сцены сохранятся.';
    panel.append(text);
    if (loading) {
      const row = node('div','update-progress');
      const bar = Object.assign(node('progress',''), { max:100, value:progress });
      bar.setAttribute('aria-label','Загрузка обновления');
      row.append(bar, node('output','',progress + '%'));
      panel.append(row);
    }
    if (blocked && ['offer','ready'].includes(state))
      panel.append(node('p','take-warning','Сначала завершите запись, эфир, буфер повтора и активные выходы. Дождитесь сохранения файлов.'));
    if (state === 'ready') panel.append(node('span','settings-note','Подпись и контрольная сумма проверены.'));
    panel.append(controls);
    const action = { offer:'Скачать', ready:small ? 'Перезапустить КАДР' : 'Установить и перезапустить',
      error:'Повторить', latest:'Готово' }[state];
    ok.hidden = !action;
    ok.disabled = !action || (blocked && ['offer','ready'].includes(state));
    ok.textContent = action ?? '';
    cancel.hidden = state === 'latest' || installing;
    cancel.textContent = loading ? 'Отменить загрузку' : state === 'offer' || state === 'ready' ? 'Позже' : 'Закрыть';
    closer.disabled = cancel.disabled = installing;
  }

  function show() {
    clearTimeout(timer);
    pending = false;
    if (shown()) return render();
    panel = node('section','update-panel');
    openDialog('Обновления', [panel], () => {}, 'Готово', false, () => {
      if (state === 'loading' || state === 'checking') {
        revision++;
        state = 'idle';
        void call('cancel');
      }
      dialog.querySelector('form').removeEventListener('submit', submit, true);
      ok.hidden = cancel.hidden = false;
      ok.disabled = cancel.disabled = closer.disabled = false;
      cancel.textContent = 'Отмена';
      panel = undefined;
    });
    dialog.querySelector('form').addEventListener('submit', submit, true);
    render();
  }

  async function submit(event) {
    event.preventDefault();
    event.stopImmediatePropagation();
    if (ok.disabled) return;
    if (state === 'latest') return closeDialog();
    if (state === 'error') return check(false);
    if (busy()) return render();
    const install = state === 'ready';
    if (state !== 'offer' && !install) return;
    if (install) {
      try { beforeRestart(); }
      catch {
        state = 'error';
        failure = 'Не удалось сохранить коллекцию. Перезапуск отменён.';
        return render();
      }
    }
    progress = 0;
    state = install ? 'installing' : 'loading';
    render();
    const request = ++revision;
    const result = await call(install ? 'install' : 'download');
    if (revision !== request) return;
    if (result.cancelled) state = 'idle';
    else if (result.error) { state = 'error'; failure = result.error; }
    else if (!install) state = 'ready';
    render();
  }

  function prompt() {
    if (!pending || state !== 'offer') return;
    if (busy() || document.hidden || !document.hasFocus() || document.querySelector('dialog[open], #popup:not([hidden])')) {
      timer = setTimeout(prompt, 1500);
      return;
    }
    show();
  }

  async function check(background) {
    if (['checking','loading','installing','ready'].includes(state)) {
      if (!background) show();
      return;
    }
    pending = false;
    state = 'checking';
    if (!background) show();
    const request = ++revision;
    const result = await call('check');
    if (revision !== request) return;
    if (result.cancelled) { state = 'idle'; return; }
    if (result.error) { state = 'error'; failure = result.error; }
    else { info = result; state = info.next ? 'offer' : 'latest'; }
    if (shown()) render();
    else if (background && state === 'offer') { pending = true; prompt(); }
  }

  void call('ready').then(result => {
    if (result.auto && automatic()) setTimeout(() => {
      if (state === 'idle' && automatic()) void check(true);
    }, 3000);
  });
  return () => check(false);
}
