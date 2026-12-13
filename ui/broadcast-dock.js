import { kText } from './i18n.js';
import { recordingApi } from './recording.js';
import { twitchBroadcastForm } from './twitch-broadcast.js';

export function setupBroadcastDock(panel, { layout, provider, node, field, changed }) {
  let login = '';
  let editor;
  let revision = 0;
  const button = (label, run) => Object.assign(node('button','',label), { type:'button', onclick:run });
  const close = document.getElementById('broadcast-close');
  close.onclick = hide;

  function hide() {
    layout.hideBroadcast();
    changed();
  }

  function mount(focus) {
    const header = node('div','broadcast-account');
    const account = node('strong','', '@' + login);
    account.title = kText('Привязанный канал Twitch · @') + login;
    const refresh = button(kText('Обновить'), () => {
      if (current.dirty() && !window.confirm(kText('Загрузить данные канала заново? Несохранённые изменения в панели будут потеряны.'))) return;
      mount(false);
    });
    refresh.title = kText('Загрузить данные из Twitch');
    refresh.disabled = true;
    header.append(account,refresh);
    const footer = node('div','broadcast-save');
    const hint = node('div','broadcast-state');
    hint.setAttribute('role','status');
    function state(text, tone = '') {
      hint.textContent = text;
      hint.dataset.tone = tone;
    }
    function edited() {
      const dirty = current.dirty();
      save.disabled = !dirty || current.saving();
      state(dirty ? kText('Есть несохранённые изменения') : '', dirty ? 'draft' : '');
    }
    const current = twitchBroadcastForm({node,field,button,docked:true,onChange:edited});
    editor = current;
    const save = button(kText('Сохранить в Twitch'), async () => {
      save.disabled = refresh.disabled = true;
      state(kText('Сохраняю…'));
      try {
        await current.save();
        state(kText('Сохранено в Twitch'),'saved');
      } catch (error) {
        state(error.message,'error');
      } finally {
        refresh.disabled = false;
        save.disabled = !current.dirty();
      }
    });
    save.disabled = true;
    save.className = 'primary';
    save.title = kText('Сохранить изменения · Ctrl+Enter');
    footer.append(hint,save);
    current.form.onkeydown = event => {
      if (event.ctrlKey && event.key === 'Enter' && !event.defaultPrevented) {
        event.preventDefault();
        save.click();
      }
    };
    panel.replaceChildren(header,current.form,footer);
    void current.ready.then(ok => {
      if (editor !== current) return;
      refresh.disabled = false;
      if (!ok) refresh.textContent = kText('Повторить');
      else if (focus && !document.querySelector('dialog[open]')) current.focus();
    });
  }

  function display(account, focus = false) {
    const next = provider() === 'twitch' && account?.broadcastAccess ? account.login : '';
    if (login !== next) {
      editor = null;
      panel.replaceChildren();
      login = next;
    }
    if (!login) layout.hideBroadcast(false);
    else if (layout.showBroadcast(focus)) {
      if (!editor) mount(focus);
      else if (focus) editor.focus();
    }
    changed();
  }

  async function sync() {
    const check = ++revision;
    if (provider() !== 'twitch') return display(null);
    try {
      const account = await recordingApi('twitch/status');
      if (check === revision) display(account);
    } catch (error) {
      if (check !== revision || !layout.hasBroadcast() || editor) return;
      panel.replaceChildren(node('p','settings-note',error.message),button(kText('Повторить'),sync));
    }
  }

  return {
    sync, hide,
    open(account) { revision++; display(account,true); },
    available: () => Boolean(login && provider() === 'twitch'),
    dirty: () => Boolean(editor?.dirty() || editor?.saving()),
    refresh() {
      if (!editor || editor.dirty() || editor.saving()) return;
      if (layout.hasBroadcast()) mount(false);
      else editor = null;
    },
  };
}
