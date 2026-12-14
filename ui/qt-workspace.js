import {kText} from './i18n.js';

// The Qt process owns the widget. Only geometry and visibility cross the bridge.
export function setupQtWorkspace(layout,manage,report) {
  const api=window.kadrDesktop;
  const panel=document.querySelector('[data-dock=qt]');
  const viewport=document.getElementById('qt-viewport');
  const bar=document.getElementById('qt-bar');
  const select=document.createElement('select');
  const embedded=new Map();
  const button=(label,title,action)=>{
    const b=Object.assign(document.createElement('button'),{type:'button',title,textContent:label,onclick:action});
    b.setAttribute('aria-label',title);
    return b;
  };
  let active='',last='',pending=false;
  const hide=id=>api.qtPosition(id,[0,0,0,0]);
  function sync() {
    pending=false;
    if(!active)return;
    const rect=viewport.getBoundingClientRect();
    const host=panel.closest('main').getBoundingClientRect();
    const blocked=document.hidden || panel.hidden || panel.classList.contains('is-mini') ||
      document.querySelector('dialog[open],#popup:not([hidden]),.dock-workspace.is-dragging,.dock-workspace.is-animating') ||
      rect.left<host.left-1 || rect.top<host.top-1 || rect.right>host.right+1 || rect.bottom>host.bottom+1;
    const coords=blocked?[0,0,0,0]:[rect.left,rect.top,rect.width,rect.height].map(n=>Math.max(0,Math.round(n*devicePixelRatio)));
    const key=active+coords.join(',');
    if(last!==key) {last=key;api.qtPosition(active,coords);}
  }
  function queue() {
    if(!active || pending) return;
    pending=true;
    requestAnimationFrame(sync);
  }
  function choose(id) {
    if(active && active!==id && embedded.has(active)) hide(active);
    active=id;
    select.value=id;
    last='';
    queue();
  }
  async function pop() {
    const id=active;
    if(!id) return;
    try {
      await api.qtPanel(id,'open');
      remove(id);
    } catch(e) { report(e.message,true); }
  }
  const detach=button('↗',kText('Открыть в отдельном окне'),pop);
  const close=button('×',kText('Закрыть панель'),()=>active?api.qtPanel(active,'close').catch(e=>report(e.message,true)):layout.commandPanel('qt',false));
  select.setAttribute('aria-label',kText('Панели Qt'));
  select.onchange=()=>choose(select.value);
  bar.append(button('＋',kText('Менеджер плагинов…'),manage),select,detach,close);
  function paint() {
    select.replaceChildren(...Array.from(embedded,([id,title])=>new Option(title,id)));
    if(!embedded.size) select.append(new Option(kText('Панели Qt'),''));
    select.disabled=detach.disabled=!embedded.size;
    viewport.replaceChildren();
    if(!embedded.size) viewport.append(button(kText('Менеджер плагинов…'),kText('Менеджер плагинов…'),manage));
  }
  function remove(id) {
    if(!embedded.delete(id))return;
    paint();
    choose(active===id?embedded.keys().next().value||'':active);
    if(!embedded.size && layout.hasPanel('qt')) layout.commandPanel('qt',false);
  }
  const observer=new MutationObserver(()=>{
    if(!active)return;
    if(document.querySelector('dialog[open],#popup:not([hidden])')) sync();
    else queue();
  });
  const watch=(el,attributeFilter)=>observer.observe(el,{attributes:true,attributeFilter});
  watch(panel,['hidden','class','style']);
  watch(panel.closest('.dock-workspace'),['class']);
  watch(document.getElementById('popup'),['hidden']);
  for(const dialog of document.querySelectorAll('dialog')) watch(dialog,['open']);
  new ResizeObserver(queue).observe(viewport);
  window.addEventListener('resize',queue);
  document.addEventListener('scroll',queue,true);
  document.addEventListener('visibilitychange',sync);
  paint();
  return {remove,attach(mod){
    embedded.set(mod.id,mod.docks.map(d=>d.label||d.id).join(' · '));
    paint();
    layout.commandPanel('qt',true);
    choose(mod.id);
  }};
}
