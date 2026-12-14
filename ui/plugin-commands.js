import { kText, kFmt } from './i18n.js';
import { commandDocks } from './dock-tree.js';

const pads = commandDocks.slice(1);
const title = id => ({ commands:kText('Команды плагинов'), pad1:kText('Пульт 1'), pad2:kText('Пульт 2') })[id];
const maxItems = 128;
const soloHint = () => kText('Включить слои и фильтры этого пульта и отключить остальные на другом пульте');

export function readLabels(raw) {
  return Object.fromEntries(Object.entries(raw ?? {}).filter(([key,value]) =>
    key.length <= 384 && key.includes(':') && typeof value === 'string' && value.trim())
    .map(([key,value])=>[key,value.trim().slice(0,64)]));
}

// Shared switches stay on. Commands and connection state never participate.
export function switchPlan(boards, id, controls, mode) {
  if (!pads.includes(id) || !['on','off','solo'].includes(mode)) return [];
  const active = new Set(boards[id]);
  if (!boards[id].some(key=>controls.get(key)?.set)) return [];
  const keys = mode==='solo' ? new Set(pads.flatMap(pad=>boards[pad])) : active;
  const changes = [];
  for (const key of keys) {
    const item = controls.get(key);
    const enabled = mode!=='off' && active.has(key);
    if (item?.set && item.state!==enabled) changes.push({item,enabled});
  }
  return changes;
}

export function readBoards(raw) {
  return Object.fromEntries(pads.map(id => [id, [...new Set((Array.isArray(raw?.[id]) ? raw[id] : [])
    .filter(key => typeof key === 'string' && key.length <= 384))].slice(0,maxItems)]));
}

export function readGroups(raw) {
  const clean=value=>typeof value==='string'?value.trim().slice(0,64):'';
  const name=clean(raw?.name) || kText('Основная');
  const names=new Set([name]);
  const saved=[];
  if(Array.isArray(raw?.saved)) for(const item of raw.saved) {
    const label=clean(item?.name);
    if(!label || names.has(label))continue;
    names.add(label);
    saved.push({name:label,boards:readBoards(item.boards)});
  }
  return {name,saved};
}

// Each group stores both decks. Changing groups only changes the controls on
// screen; it must never replay a command or change the state of a source.
export function changeGroup(scene,action,name) {
  const groups=scene.pluginGroups ??= readGroups();
  const current={name:groups.name,boards:scene.pluginBoards ?? readBoards()};
  const index=groups.saved.findIndex(group=>group.name===name);
  if(action==='select' || action==='delete') {
    const target=action==='select'?index:0;
    if(!groups.saved[target])return false;
    const next=groups.saved[target];
    if(action==='select')groups.saved[target]=current;
    else groups.saved.shift();
    groups.name=next.name;
    scene.pluginBoards=next.boards;
  } else {
    if(!['new','duplicate','rename'].includes(action) || !name || name===current.name || index!==-1) return false;
    if(action!=='rename') {
      groups.saved.push(current);
      scene.pluginBoards=readBoards(action==='duplicate'?current.boards:undefined);
    }
    groups.name=name;
  }
  return true;
}

// Store references to controls, never a copy of plugin settings or button arguments.
export function arrange(boards, key, from, to, before, copy = false) {
  if (!pads.includes(to) || !commandDocks.includes(from) || (from === to && key === before)) return false;
  const target = boards[to];
  if (!target.includes(key) && target.length >= maxItems) return false;
  const next = target.filter(item => item !== key);
  const index = next.indexOf(before);
  next.splice(index < 0 ? next.length : index, 0, key);
  boards[to] = next;
  if (!copy && from !== to && pads.includes(from)) boards[from] = boards[from].filter(id => id !== key);
  return true;
}

export function sourceCommands({properties, values, hotkeys}) {
  const commands = [];
  const seen = new Set();
  function add(kind, p, enabled, group) {
    if (!p.name || typeof p.name !== 'string' || seen.has(kind + ':' + p.name) || p.name.length > 255) return;
    seen.add(kind + ':' + p.name);
    commands.push({ kind, name:p.name, label:p.label || p.name, enabled, group });
  }
  function visit(fields, enabled, group) {
    for (const p of fields ?? []) {
      if (!p.visible) continue;
      const available = !!(enabled && p.enabled);
      if (p.kind === 12) visit(p.children, available && (p.style !== 2 || !!values?.[p.name]), p.label || group);
      // URL buttons are not native actions.
      if (p.kind === 8 && p.style !== 1) add('button', p, available, group);
    }
  }
  visit(properties, true, '');
  for (const key of hotkeys ?? []) add('hotkey', key, true, kText('Горячие клавиши'));
  return commands;
}

export function pluginActions(source, resource) {
  return (resource?.obsCommands ?? []).map(command => {
    const {name,kind} = command;
    const id = (kind === 'hotkey' ? 'plugin:' : 'plugin-button:') + source.id + ':' + name;
    return { ...command, source, id, async run() {
      const current = resource.obsCommands.find(item => item.kind === kind && item.name === name);
      if (!current?.enabled || resource.commandBusy) return;
      resource.commandBusy = true;
      try {
        let response;
        if (kind === 'hotkey') {
          resource.obsInput({kind,name});
          response = await resource.obsRequest({kind:'describe'});
        } else response = await resource.obsRequest({kind,name});
        const note = actionResult(response?.properties,name);
        resource.lastAction = {id,note};
        return note;
      } finally { resource.commandBusy = false; }
    }};
  });
}

// Some plugins publish the outcome of an action as an info label in its group.
// Never copy editable settings to another window.
export function actionResult(properties, name) {
  for (const field of properties ?? []) {
    if (!field.visible || field.kind !== 12) continue;
    const text = actionResult(field.children,name);
    if (text) return text;
  }
  if (!properties?.some(item=>item.kind===8 && item.name===name)) return '';
  return properties.find(item=>item.visible && item.kind===4 && item.style===3 &&
    /(_result|_status)$/.test(item.name))?.label?.slice(0,320) ?? '';
}

export function controlsFor(sources, resources, pending = new Set()) {
  const controls = [];
  for (const source of sources) {
    const resource = resources.get(source.id);
    if (source.type === 'obs-plugin') {
      controls.push({ source, id:'connect:'+source.id, kind:'connect', label:kText('Подключение источника'),
        state:!!resource?.obsRequest, enabled:!pending.has(source) });
      controls.push({ source, id:'source:'+source.id, kind:'source', label:kText('Видимость слоя'),
        state:source.visible, enabled:true, set:value => { source.visible = value; } });
      for (const item of pluginActions(source,resource)) {
        if (resource.lastAction?.id===item.id) item.note=resource.lastAction.note;
        controls.push(item);
      }
    }
    for (const field of ['obsVideo','obsAudio']) {
      const filters = source[field] ?? [];
      const seen = new Set();
      for (const [i,filter] of filters.entries()) {
        // Old projects predate control IDs. Keep duplicates distinct after reordering.
        if (!filter.controlId || seen.has(filter.controlId)) filter.controlId = crypto.randomUUID();
        seen.add(filter.controlId);
        const kind = field === 'obsVideo' ? 'video' : 'audio';
        controls.push({ source, id:kind+':'+source.id+':'+filter.controlId, kind,
          label:(i+1)+' · '+filter.label, group:kind === 'video' ? kText('Видеофильтры') : kText('Аудиофильтры'),
          state:filter.enabled, enabled:true, set:value => {
            // A new array invalidates the video renderer's cached chain. Resolve by
            // control ID so duplicate effects still target the right instance.
            source[field] = source[field].map(entry=>entry.controlId===filter.controlId ? {...entry,enabled:value} : entry);
          } });
      }
    }
  }
  return controls;
}

const node = (tag, cls, text = '') => Object.assign(document.createElement(tag), {className:cls,textContent:text});
function button(label, hint, run) {
  const b = node('button','',label);
  b.type = 'button';
  b.title = hint;
  b.setAttribute('aria-label',hint);
  b.onclick = run;
  return b;
}

export function setupCommandPanels({layout, scene, audio, resources, pending, connect, keys, save, apply, popup, report, interact, add, rename,editGroup}) {
  const panels = new Map();
  const desktop = window.kadrDesktop;
  const floating = new Map();
  let revision = 0;
  function popOut(id, rows, modes, show = false) {
    const view = {
      title:title(id), scene:scene().name+' · '+(scene().pluginGroups?.name||kText('Основная')), light:document.documentElement.dataset.theme==='light',
      lang:document.documentElement.lang, pin:kText('Поверх окон'), on:kText('Вкл'), off:kText('Выкл'),
      empty:kText('Добавьте команды на пульт в основном окне КАДР.'), modes, solo:kText('Соло'), soloHint:soloHint(),
      rows:rows.map(item=>({source:item.source?.name ?? kText('Нет подключения'),
        label:item.label, enabled:item.enabled, state:item.state, note:item.note}))
    };
    const signature = JSON.stringify([scene().id, rows.map(item=>item.id), view]);
    if (!show && floating.get(id)?.signature===signature) return;
    view.revision = ++revision;
    floating.set(id,{signature,revision,keys:rows.map(item=>item.id),scene:scene()});
    let bounds;
    if (show) try { bounds=JSON.parse(localStorage.getItem('kadr-window-'+id)); } catch {}
    desktop.pluginPanel(id,view,show,bounds);
  }
  desktop?.onPluginPanel?.((id,action,value,index)=>{
    if (!pads.includes(id)) return;
    if (action==='bounds') { localStorage.setItem('kadr-window-'+id,JSON.stringify(value)); return; }
    if (action==='closed') { floating.delete(id); return; }
    const panel=floating.get(id);
    if (!panel || panel.scene!==scene() || panel.revision!==value || document.querySelector('dialog[open]')) return;
    if (['on','off','solo'].includes(index)) {
      const changes=switchPlan(boards(),id,controlMap(),index);
      if (changes.length) apply(changes);
      return;
    }
    const key=panel.keys[index];
    if (!key || boards()[id][index]!==key) return;
    const item=controlMap().get(key);
    if (item?.enabled) run(item);
  });
  let dragged, queued = false, deferred = false;
  const boards = () => scene().pluginBoards ??= readBoards();
  const controlMap = () => new Map(controlsFor([...scene().sources,...audio()],resources,pending()).map(item=>{
    const alias=scene().pluginLabels?.[item.id];
    return [item.id,alias ? {...item,label:alias,original:item.label} : item];
  }));
  const show = id => { layout.commandPanel(id,true); refresh(); };
  function move(key, from, to, before, copy) {
    if (!arrange(boards(),key,from,to,before,copy)) return;
    save();
    show(to);
  }
  function menu(id, item, anchor, event) {
    event?.preventDefault();
    event?.stopPropagation();
    const current = scene();
    const key = item.id;
    const options = [];
    for (const dest of pads) {
      if (dest === id) continue;
      const label = title(dest);
      options.push([kFmt`Добавить на «${label}»`, () => move(key,id,dest,null,true), boards()[dest].includes(key)]);
      if (id !== 'commands') options.push([kFmt`Перенести на «${label}»`, () => move(key,id,dest)]);
    }
    if (id !== 'commands') {
      const list = boards()[id];
      const i = list.indexOf(key);
      options.push(null,[kText('Выше'),()=>move(key,id,id,list[i-1]),!i],
        [kText('Ниже'),()=>move(key,id,id,list[i+2]),i===list.length-1],
        [kText('Убрать с пульта'),()=>{boards()[id]=list.filter(k=>k!==key);save();refresh();}]);
    }
    if (item.source) options.push(null,[kText('Подпись кнопки'),()=>rename(item)]);
    if (item.source?.type === 'obs-plugin') options.push([kText('Взаимодействовать…'),()=>interact(item.source)]);
    popup(options.map(row => row && [row[0],()=>{if(current===scene())return row[1]();},row[2]]),anchor,event);
  }

  function run(item) {
    if (item.kind === 'connect') {
      void connect(item.source).catch(e=>report(e.message,true)).finally(refresh);
      return;
    }
    if (item.set) { apply([{item,enabled:!item.state}]); return; }
    if (!item.enabled || resources.get(item.source.id)?.commandBusy) return;
    void item.run().then(note=>report(item.source.name+' · '+(note || item.label)),e=>report(e.message,true)).finally(refresh);
  }
  function draw(id, panel, controls) {
    const { list, search, enable, disable, count } = panel;
    const query = search?.value.trim().toLowerCase() || '';
    const master = id === 'commands';
    const rows = master ? [...controls.values()].filter(item =>
      [item.source.name,item.group,item.label,item.original].join(' ').toLowerCase().includes(query))
      : boards()[id].map(key => controls.get(key) ?? {id:key,label:scene().pluginLabels?.[key] || kText('Команда недоступна'),enabled:false});
    if (!master) {
      const groups=scene().pluginGroups ??= readGroups();
      panel.group.textContent=groups.name+' ▾';
      panel.group.title=kText('Группы пультов')+' · '+groups.name;
      const modes = [];
      for (const [mode,button] of Object.entries({on:enable,off:disable,solo:panel.solo})) {
        const changes = switchPlan(boards(),id,controls,mode);
        button.disabled = !changes.length;
        if (changes.length) modes.push(mode);
        button.onclick = ()=>apply(changes);
      }
      if (panel.detach) panel.detach.onclick=()=>popOut(id,rows,modes,true);
      if (floating.has(id)) popOut(id,rows,modes);
    }
    count.textContent = rows.length;
    // Saving unrelated scene edits or moving the mixer must not recreate every
    // button. Refresh listeners when a resource or source object is replaced.
    const signature = JSON.stringify([query,rows.map(item=>[item.id,item.label,item.original,item.source?.name,
      item.group,item.enabled,item.state,item.note,keys()[item.id]])]);
    const refs = rows.flatMap(item=>[item.source,resources.get(item.source?.id)]);
    if (signature===panel.signature && refs.every((ref,i)=>panel.refs[i]===ref)) return;
    panel.signature=signature;
    panel.refs=refs;
    const focused = document.activeElement?.closest('.command-row');
    const focusIndex = focused && [...focused.children].indexOf(document.activeElement);
    const top = list.scrollTop;
    const items = rows.map(item => {
      const row = node('div','command-row');
      row.dataset.key = item.id;
      row.draggable = true;
      row.ondragstart = event => {
        dragged = { key:item.id, from:id, scene:scene() };
        event.dataTransfer.effectAllowed='copyMove';
        event.dataTransfer.setData('application/x-kadr-control',item.id);
      };
      row.ondragend = clear;
      const label = item.source?.name ?? kText('Нет подключения');
      const hint = [label,item.group,item.label,item.original,keys()[item.id]].filter(Boolean).join(' · ');
      const trigger = button('',hint,()=>run(item));
      trigger.className = 'command-trigger';
      trigger.disabled = !item.enabled;
      const copy = node('span','command-text');
      copy.append(node('small','',label),node('span','',item.label));
      if (item.note) copy.append(node('span','command-note',item.note));
      trigger.append(copy);
      if (item.set || item.kind==='connect') {
        trigger.setAttribute('aria-pressed',String(item.state));
        trigger.append(node('span','command-state',item.state?kText('Вкл'):kText('Выкл')));
      } else if (keys()[item.id]) trigger.append(node('kbd','',keys()[item.id].replace(/Key|Digit/g,'')));
      const more = button('⋯',kText('Настроить')+' · '+item.label,event=>{
        event.stopPropagation();
        menu(id,item,more);
      });
      more.className = 'command-more';
      row.oncontextmenu = event => menu(id,item,more,event);
      row.append(trigger,more);
      return row;
    });
    if (!items.length) {
      items.push(node('p','settings-note',master ? (query ? kText('Совпадений нет') :
        kText('Добавьте источник плагина или фильтр OBS.')) :
        kText('Перетащите сюда команду или добавьте её через меню «⋯».')));
      items.push(master ? button(kText('Добавить источник OBS…'),kText('Добавить источник OBS…'),add)
        : button(title('commands'),title('commands'),()=>show('commands')));
    }
    list.replaceChildren(...items);
    list.scrollTop = top;
    if (focused?.dataset.key && !focused.isConnected) items.find(row=>row.dataset.key===focused.dataset.key)?.children[focusIndex]?.focus({preventScroll:true});
  }
  function clear() {
    dragged = null;
    if (deferred) { deferred=false; refresh(); }
    for (const {list} of panels.values()) {
      list.classList.remove('is-target');
      list.querySelector('.insert-before')?.classList.remove('insert-before');
    }
  }
  function refresh() {
    if (queued) return;
    queued=true;
    queueMicrotask(()=>{
      queued=false;
      if (dragged) { deferred=true; return; }
      let controls;
      for (const [id,panel] of panels) {
        if(layout.hasPanel(id) || floating.has(id)) draw(id,panel,controls ??= controlMap());
        else if (panel.signature) {
          panel.list.replaceChildren();
          panel.refs=panel.signature=null;
          for (const button of [panel.enable,panel.disable,panel.solo,panel.detach]) if (button) button.onclick=null;
        }
      }
    });
  }
  for (const id of commandDocks) {
    const root = document.querySelector('[data-dock='+id+']');
    const list = node('div','command-list');
    const bar = node('div','command-bar');
    const count = node('span','command-count');
    const panel = {list,count};
    if (id === 'commands') {
      const search = panel.search = node('input','');
      search.type = 'search';
      search.placeholder = kText('Найти команду или источник');
      search.setAttribute('aria-label',search.placeholder);
      search.oninput = refresh;
      bar.append(search);
    } else {
      panel.enable = button(kText('Вкл'),kText('Показать слои и включить фильтры пульта'),null);
      panel.disable = button(kText('Выкл'),kText('Скрыть слои и выключить фильтры пульта'),null);
      panel.solo = button(kText('Соло'),soloHint(),null);
      panel.solo.className='command-solo';
      bar.append(button('＋',title('commands'),()=>show('commands')),panel.enable,panel.disable,panel.solo);
      if (desktop?.pluginPanel) {
        panel.detach=button('↗',kText('Открыть пульт в отдельном окне'),null);
        panel.detach.className='command-detach';
        bar.append(panel.detach);
      }
      list.ondragover = event => {
        if (!dragged || dragged.scene !== scene()) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = event.ctrlKey || dragged.from==='commands' ? 'copy' : 'move';
        list.classList.add('is-target');
        list.querySelector('.insert-before')?.classList.remove('insert-before');
        event.target.closest('.command-row')?.classList.add('insert-before');
      };
      list.ondragleave = event => {
        if (list.contains(event.relatedTarget)) return;
        list.classList.remove('is-target');
        list.querySelector('.insert-before')?.classList.remove('insert-before');
      };
      list.ondrop = event => {
        if (!dragged || dragged.scene !== scene()) return;
        event.preventDefault();
        event.stopPropagation();
        const {key,from} = dragged;
        clear();
        move(key,from,id,event.target.closest('.command-row')?.dataset.key,event.ctrlKey);
      };
    }
    bar.append(count,button('×',kText('Скрыть панель'),()=>layout.commandPanel(id,false)));
    if(id!=='commands') {
      const group=panel.group=button('',kText('Группы пультов'),event=>{
        event.stopPropagation();
        const owner=scene();
        const {name,saved}=owner.pluginGroups;
        const edit=action=>()=>{if(scene()===owner)editGroup(owner,action);};
        popup([['✓ '+name,()=>{},true],...saved.map(({name})=>[name,()=>{
          if(scene()===owner && changeGroup(owner,'select',name)) save();
        }]),null,[kText('Новая группа пультов'),edit('new')],[kText('Дублировать группу'),edit('duplicate')],
        [kText('Переименовать группу'),edit('rename')],[kText('Удалить группу пультов'),edit('delete'),!saved.length]],group);
      });
      group.className='command-group';
      root.append(group);
    }
    root.append(bar,list);
    panels.set(id,panel);
  }
  return { refresh, show };
}
