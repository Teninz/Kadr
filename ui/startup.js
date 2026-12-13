import { kText, language, languages, saveLanguage, selectLanguage, translateMarkup } from './i18n.js';
import { accepted, acceptTerms, allowNativeChat, legalButton, legalLinks, savePrivacy, updateChecks } from './privacy.js';

// Importing the studio starts device restoration, Twitch validation and updates.
// Keep even the initial /api/config request behind the local first-run screen.
async function welcome() {
  const dialog = document.createElement('dialog');
  dialog.id = 'welcome';
  dialog.setAttribute('aria-labelledby','welcome-title');
  const markup = `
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
  function draw() {
    dialog.innerHTML=markup;
    translateMarkup(dialog);
    const select=document.createElement('select');
    select.id='welcome-language';
    select.setAttribute('aria-label', kText('Язык интерфейса'));
    for (const [id,label] of Object.entries(languages)) select.add(new Option(label,id));
    select.value=language();
    dialog.querySelector('.welcome-brand').append(select);
    find('docs').append(legalLinks());
    select.onchange=()=>{
      const state=['devices','updates','chat'].map(id=>find(id).checked);
      selectLanguage(select.value);
      draw();
      ['devices','updates','chat'].forEach((id,i)=>{find(id).checked=state[i];});
      bind();
      find('language').focus();
    };
  }
  draw();
  find('devices').checked = localStorage.getItem('kadr-open-inputs-at-launch') !== 'no';
  find('updates').checked = updateChecks();
  find('auto').hidden = !window.kadrDesktop?.updates;
  find('chat').checked = allowNativeChat();
  document.body.append(dialog);
  dialog.showModal();
  let resolve;
  const done=new Promise(finish=>{resolve=finish;});
  function bind() {
    find('auto').hidden = !window.kadrDesktop?.updates;
    find('terms').onchange = () => { find('start').disabled = !find('terms').checked; };
    const exit = () => {
      if (window.kadrDesktop) window.close();
      dialog.replaceChildren(kText('Студия не запущена. Можно закрыть вкладку. '),legalButton(kText('Вернуться'), () => location.reload()));
      resolve(false);
    };
    dialog.oncancel = event => { event.preventDefault(); exit(); };
    find('decline').onclick = exit;
    find('start').onclick = () => {
      if (!find('terms').checked) return;
      try {
        saveLanguage(language());
        savePrivacy({updates:find('updates').checked,nativeChat:find('chat').checked});
        localStorage.setItem('kadr-open-inputs-at-launch',find('devices').checked ? 'yes' : 'no');
        acceptTerms();
      } catch {
        const error = dialog.querySelector('[role=alert]');
        error.hidden = false;
        error.textContent = kText('Не удалось сохранить выбор. Проверьте доступ к локальному хранилищу.');
        return;
      }
      dialog.close();
      dialog.remove();
      resolve(true);
    };
  }
  bind();
  return done;
}
try {
  if (accepted() || await welcome()) {
    translateMarkup(document.body);
    document.title=document.title.replace('Кадр',kText('Кадр'));
    document.getElementById('record').dataset.shortStop=kText('Стоп');
    document.getElementById('stream').dataset.shortStart=kText('Начать эфир');
    window.kadrDesktop?.setLanguage?.(language());
    await import('./app.js');
  }
} catch (error) {
  console.error(error);
  document.getElementById('status').textContent = kText('Не удалось запустить КАДР. Проверьте доступ к профилю и перезапустите программу.');
}
