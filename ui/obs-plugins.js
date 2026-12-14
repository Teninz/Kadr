import { kText } from './i18n.js';
import { propertyForm } from './obs-source-editor.js';
import { readObsStack } from './source-config.js';

const el = (tag, cls = '', text = '') => Object.assign(document.createElement(tag), {className:cls,textContent:text});
function button(label, click, title = label) {
  const b = Object.assign(el('button','',label),{type:'button',onclick:click,title});
  b.setAttribute('aria-label',title);
  return b;
}

export function acceptsFilter({flags},kind) {
  if (flags & 1024) return false;
  return kind === 'audio' ? !!(flags & 2) : !!(flags & 1) && !(flags & 4);
}

export function pluginManager(closeDialog,workspace) {
  const api = window.kadrDesktop;
  const root = el('div','obs-packages obs-manager');
  const list = el('div','obs-packages');
  const state = el('div','settings-note');
  const heading = el('div','obs-row');
  const install = button(kText('＋ Добавить ZIP или DLL'),()=>refresh(()=>api.importObsSource()));
  const tools=el('div','obs-tools');
  const search=Object.assign(el('input'),{type:'search',placeholder:kText('Поиск по модулям и компонентам')});
  const safeLabel=el('label','checkbox');
  const safe=Object.assign(el('input'),{type:'checkbox'});
  safeLabel.append(safe,document.createTextNode(kText('Запускать без сторонних плагинов')));
  const status=el('p','settings-note');
  tools.append(search,safeLabel);
  safe.onchange=()=>refresh(()=>api.maintainPlugin('safe',safe.checked));
  function filter() {
    for (const card of list.children) card.hidden=!card.textContent.toLowerCase().includes(search.value.trim().toLowerCase());
  }
  search.oninput=filter;
  heading.append(el('strong','',kText('Модули в этом профиле')),install);
  root.append(heading,tools,status,state,list,el('p','settings-note',kText('Для видео откройте «Фильтры изображения» у источника. Для звука выберите аудиофильтры в микшере. Отключение пакета действует при следующем подключении.')));
  async function refresh(action) {
    safe.disabled=install.disabled = list.inert = true;
    state.textContent = kText('Проверяю модули…');
    try {
      const updated = await action?.();
      const [modules,info] = await Promise.all([api.obsModules(),api.maintainPlugin('status')]);
      safe.checked=info.next;
      status.textContent=[info.safe?kText('Сейчас включён безопасный режим.'):'',
        info.safe!==info.next?kText('Режим изменится после перезапуска КАДР.'):''].filter(Boolean).join(' ');
      status.hidden=!status.textContent;
      install.dataset.safe=String(info.safe);
      list.replaceChildren();
      for (const mod of modules.sort((a,b)=>Number(a.id==='obs-filters')-Number(b.id==='obs-filters'))) {
        const card = el('section','obs-pack');
        const row = el('div','obs-row');
        const builtin = mod.id === 'obs-filters';
        row.append(el('strong','',mod.title || kText('Модуль OBS')),el('span','obs-state',builtin ? kText('Встроено') : mod.disabled ? kText('Отключён') : kText('Включён')));
        if(!builtin && !info.safe) row.append(button(mod.disabled?kText('Включить'):kText('Отключить'),()=>refresh(()=>api.enableObsModule(mod.id,mod.disabled))));
        card.append(row);
        if(mod.failure) card.append(el('div','settings-note obs-incident',
          (mod.failure.chain?kText('Сбой цепочки фильтров. Проверьте модули по одному.'):kText('Отключено после сбоя процесса.'))+' · '+new Date(mod.failure.time).toLocaleString()));
        if(!builtin) {
          const manage=el('div','obs-actions');
          const update=button(kText('Обновить из ZIP…'),()=>refresh(()=>api.importObsSource(mod.id)));
          const remove=button(kText('Удалить'),()=>refresh(()=>api.maintainPlugin('remove',mod.id)));
          update.disabled=info.safe || mod.active;
          remove.disabled=mod.active;
          manage.append(update,remove);
          if(mod.active) manage.append(el('span','settings-note',kText('Для замены или удаления отключите модуль и перезапустите КАДР.')));
          card.append(manage);
        }
        if (mod.docks?.length) {
          const actions=el('div','obs-row');
          const permission=el('label','checkbox');
          const check=Object.assign(el('input'),{type:'checkbox',disabled:mod.panelOpen || mod.disabled,checked:mod.panelControl});
          permission.append(check,document.createTextNode(kText('Разрешить запуск и остановку записи до закрытия панели')));
          const open=async mode=>{
            list.inert=install.disabled=true;
            try {
              await api.qtPanel(mod.id,mode,check.checked,document.documentElement.lang);
              if(root.isConnected) closeDialog();
              if(mode==='embed') workspace.attach(mod);
              else workspace.remove(mod.id);
            } catch(error) { state.textContent=error.message; }
            finally { list.inert=install.disabled=false; }
          };
          const launch=button(mod.panelOpen?kText('Открыть в отдельном окне'):kText('Открыть панель Qt'),()=>open('open'));
          const embed=button(kText('Встроить в КАДР'),()=>open('embed'));
          embed.disabled=launch.disabled=mod.disabled;
          actions.append(el('strong','',mod.docks.map(d=>d.label||d.id).join(' · ')),embed,launch);
          if(mod.panelOpen) actions.append(button(kText('Закрыть панель'),()=>refresh(()=>api.qtPanel(mod.id,'close'))));
          card.append(actions,permission);
        }
        const groups = [
          [kText('Видеоисточники'),mod.sources.filter(f=>f.flags===undefined || f.flags&1)],
          [kText('Видеофильтры'),mod.filters.filter(f=>acceptsFilter(f,'video'))],
          [kText('Аудиофильтры'),mod.filters.filter(f=>acceptsFilter(f,'audio'))],
          [kText('Без поддержки в КАДР'),[
            ...mod.sources.filter(f=>f.flags!==undefined && !(f.flags&1)),
            ...mod.filters.filter(f=>!(f.flags&1024) && !acceptsFilter(f,'audio') && !acceptsFilter(f,'video')),
            ...mod.transitions,...mod.encoders,...mod.services,...mod.outputs]]
        ];
        for (const [label,items] of groups) {
          if (!items.length) continue;
          const section = el('details','obs-catalog');
          section.open = builtin ? label === kText('Видеофильтры') : items.length<=4;
          section.append(el('summary','',label+' · '+items.length));
          const tags = el('div','obs-tags');
          for (const item of items) tags.append(Object.assign(el('span','',item.label || item.id),{title:item.id}));
          section.append(tags);
          card.append(section);
        }
        if (!mod.docks?.length && !groups.some(([,items])=>items.length))
          card.append(el('div','settings-note',kText('Плагин не зарегистрировал доступных компонентов. Возможно, он требует интерфейс OBS Studio.')));
        list.append(card);
      }
      for(const item of info.removed) {
        const row=el('div','obs-row');
        row.append(el('strong','',item.title),el('span','obs-state',kText('Удалено')),
          button(kText('Восстановить'),()=>refresh(()=>api.maintainPlugin('restore',item.id))));
        list.append(row);
      }
      filter();
      state.textContent = updated ? kText('Обновлено · ')+updated.title : kText('Плагины Windows x64. Панели Qt 6 можно встроить или открыть отдельно.');
    } catch (error) {state.textContent = error.message;}
    finally {install.disabled=install.dataset.safe==='true';safe.disabled=list.inert=false;}
  }
  root.addEventListener('qtclosed',()=>{if(!list.inert) void refresh();});
  void refresh();
  return root;
}

export function filterEditor(source,kind) {
  const api = window.kadrDesktop;
  const element = el('details','obs-stack');
  const entries = readObsStack(kind==='audio' ? source.obsAudio : source.obsVideo);
  const read = () => {
    const stack = readObsStack(entries);
    if(stack.length!==entries.length) throw Error(kText('Проверьте параметры фильтров. Максимальный размер настроек одного фильтра — 128 000 символов.'));
    return stack;
  };
  if (!api?.obsModules) {element.hidden=true;return {element,read};}
  const summary = el('summary');
  const row = el('div','obs-row');
  const select = el('select');
  select.setAttribute('aria-label',kText('Выберите фильтр OBS'));
  const status = el('div','settings-note');
  const list = el('div','obs-packages');
  const choices = [], descriptors = new Map();
  const add = button(kText('＋ Добавить'),()=>{
    const choice = choices[select.value];
    if (!choice || entries.length>=8) return;
    entries.push({...choice,controlId:crypto.randomUUID(),enabled:true,settings:'{}'});
    render(entries.at(-1));
  });
  row.append(select,add);
  element.append(summary,row,status,list);
  function count() {
    summary.textContent = kText('Фильтры OBS · ')+entries.filter(e=>e.enabled).length+kText(' из ')+entries.length;
    add.disabled = !choices.length || entries.length>=8;
  }
  function render(selected) {
    count();
    list.replaceChildren();
    entries.forEach((entry,index)=>{
      const card = el('div','obs-pack');
      const header = el('div','obs-row');
      const enabled = Object.assign(el('input'),{type:'checkbox',checked:entry.enabled});
      enabled.setAttribute('aria-label',kText('Включить ')+entry.label);
      enabled.onchange = ()=>{entry.enabled=enabled.checked;count();};
      const props = el('div','obs-options');
      const toggle = button(entry.label,()=>{props.hidden=!props.hidden;toggle.setAttribute('aria-expanded',!props.hidden);},kText('Настроить ')+entry.label);
      toggle.className='obs-toggle';
      props.hidden=selected!==entry;
      toggle.setAttribute('aria-expanded',!props.hidden);
      const move = offset => {
        entries.splice(index,1);
        entries.splice(index+offset,0,entry);
        render(entry);
      };
      const up=button('↑',()=>move(-1),kText('Выше')), down=button('↓',()=>move(1),kText('Ниже'));
      up.disabled=!index;
      down.disabled=index===entries.length-1;
      header.append(enabled,toggle,up,down,button('×',()=>{entries.splice(index,1);render();},kText('Удалить ')+entry.label));
      card.append(header,props);
      list.append(card);
      const key=entry.plugin+'/'+entry.id+'/'+entry.settings;
      if (!descriptors.has(key)) descriptors.set(key,api.inspectObsSource(entry.plugin,entry.id,entry.settings));
      props.textContent = kText('Загрузка настроек…');
      descriptors.get(key).then(d=>{
        const values = JSON.parse(entry.settings);
        propertyForm(props,d.properties,{...d.values,...values},(p,value,commit)=>{
          values[p.name]=value;
          entry.settings=JSON.stringify(values);
          if (commit !== false && [1,6,12].includes(p.kind)) render(entry);
        });
        if (!props.childElementCount) props.textContent=kText('У фильтра нет доступных параметров.');
      }).catch(e=>{props.hidden=false;props.textContent=e.message;});
    });
  }
  count();
  let initialized = false;
  element.ontoggle = async ()=>{
    if (!element.open || initialized) return;
    initialized = true;
    render(entries[0]);
    status.textContent = kText('Загрузка фильтров…');
    try {
      for (const mod of await api.obsModules()) {
        if (mod.disabled) continue;
        const group = Object.assign(el('optgroup'),{label:mod.title});
        for (const f of mod.filters) if (acceptsFilter(f,kind)) {
          const option = new Option(f.label || f.id,choices.length);
          option.dataset.id=f.id;
          group.append(option);
          choices.push({plugin:mod.id,id:f.id,label:f.label || f.id});
        }
        if(group.childElementCount) select.append(group);
      }
      status.textContent = kind==='audio' ? kText('Порядок сверху вниз. Обработка добавляет задержку звука. При сбое звук пойдёт без фильтров OBS.') : kText('Автоускорение GPU для цветокоррекции, резкости и ключей до 1920 × 1080 SDR. Если цвет или границы маски изменились, включите оригинальную обработку. Остальные цепочки используют libobs.');
      count();
    } catch (error) { initialized=false;status.textContent=error.message; }
  };
  element.open=entries.length>0;
  return {element,read};
}
