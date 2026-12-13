import { accepted, acceptTerms, allowNativeChat, legalButton, legalLinks, savePrivacy, updateChecks } from './privacy.js';

// Importing the studio starts device restoration, Twitch validation and updates.
// Keep even the initial /api/config request behind the local first-run screen.
async function welcome() {
  const dialog = document.createElement('dialog');
  dialog.id = 'welcome';
  dialog.setAttribute('aria-labelledby','welcome-title');
  dialog.innerHTML = `
    <div class="welcome-brand"><img src="/assets/kadr.png" width="32" height="32" alt="">КАДР <span>Первый запуск</span></div>
    <div class="welcome-content">
      <h1 id="welcome-title">Перед началом работы</h1>
      <p>Сцены и записи хранятся на вашем компьютере. КАДР не отправляет их разработчику. Эфир, чаты и виджеты подключаются к выбранным сервисам.</p>
      <div id="welcome-docs"></div>
      <p>После запуска могут подключиться сохранённые устройства, аккаунт Twitch, веб-чаты, виджеты и плагины.</p>
      <label class="checkbox"><input type="checkbox" id="welcome-devices">Подключать устройства звука и камеры при запуске</label>
      <label class="checkbox" id="welcome-auto"><input type="checkbox" id="welcome-updates">Проверять обновления через GitHub при запуске</label>
      <label class="checkbox"><input type="checkbox" id="welcome-chat">Разрешить встроенный чат Twitch. Для загрузки эмоций BetterTTV и 7TV получат идентификатор канала.</label>
      <div class="welcome-accept"><label class="checkbox"><input id="welcome-terms" type="checkbox">Принимаю пользовательское соглашение КАДР</label></div>
      <div role="alert" hidden></div>
    </div>
    <div class="welcome-actions"><button type="button" id="welcome-decline">Выйти</button><button type="button" id="welcome-start" disabled>Продолжить</button></div>`;
  const find = id => dialog.querySelector('#welcome-' + id);
  find('docs').append(legalLinks());
  find('devices').checked = localStorage.getItem('kadr-open-inputs-at-launch') !== 'no';
  find('updates').checked = updateChecks();
  find('auto').hidden = !window.kadrDesktop?.updates;
  find('chat').checked = allowNativeChat();
  find('terms').onchange = () => { find('start').disabled = !find('terms').checked; };
  document.body.append(dialog);
  dialog.showModal();
  return new Promise(resolve => {
    const exit = () => {
      if (window.kadrDesktop) window.close();
      dialog.replaceChildren('Студия не запущена. Можно закрыть вкладку. ',legalButton('Вернуться', () => location.reload()));
      resolve(false);
    };
    dialog.oncancel = event => { event.preventDefault(); exit(); };
    find('decline').onclick = exit;
    find('start').onclick = () => {
      if (!find('terms').checked) return;
      try {
        savePrivacy({updates:find('updates').checked,nativeChat:find('chat').checked});
        localStorage.setItem('kadr-open-inputs-at-launch',find('devices').checked ? 'yes' : 'no');
        acceptTerms();
      } catch {
        const error = dialog.querySelector('[role=alert]');
        error.hidden = false;
        error.textContent = 'Не удалось сохранить выбор. Проверьте доступ к локальному хранилищу.';
        return;
      }
      dialog.close();
      dialog.remove();
      resolve(true);
    };
  });
}
try {
  if (accepted() || await welcome()) await import('./app.js');
} catch (error) {
  console.error(error);
  document.getElementById('status').textContent = 'Не удалось запустить КАДР. Проверьте доступ к профилю и перезапустите программу.';
}
