const { ipcRenderer } = require('electron');
let revision;
ipcRenderer.on('kadr:pad-pin',(_,value)=>document.querySelector('#pin').setAttribute('aria-pressed',String(value)));
ipcRenderer.on('kadr:pad-view',(_,view)=>{
  revision=view.revision;
  document.title='КАДР · '+view.title;
  document.documentElement.lang=view.lang;
  document.documentElement.classList.toggle('light',view.light);
  document.querySelector('strong').textContent=view.scene;
  const pin = document.querySelector('#pin');
  pin.textContent=view.pin;
  pin.onclick=()=>ipcRenderer.send('kadr:pad-trigger',revision,'pin');
  for (const mode of ['on','off','solo']) {
    const button=document.getElementById(mode);
    button.textContent=view[mode];
    button.disabled=!view.modes.includes(mode);
    button.onclick=()=>ipcRenderer.send('kadr:pad-trigger',view.revision,mode);
    if(mode==='solo') button.title=view.soloHint;
  }
  const list=document.querySelector('main');
  const focused=Array.from(list.children).indexOf(document.activeElement);
  const items=view.rows.map(({source,label,enabled,state,note},i)=>{
    const button=document.createElement('button');
    const hint=document.createElement('small');
    hint.textContent=source;
    button.append(hint,document.createTextNode(label));
    if(note) {
      const feedback=document.createElement('small');
      feedback.textContent=note;
      button.append(feedback);
    }
    if(typeof state==='boolean') {
      button.setAttribute('aria-pressed',String(state));
      const badge=document.createElement('span');
      badge.textContent=state?view.on:view.off;
      button.append(badge);
    }
    button.disabled=!enabled;
    button.onclick=()=>ipcRenderer.send('kadr:pad-trigger',view.revision,i);
    return button;
  });
  list.replaceChildren(...items);
  if(!items.length)list.textContent=view.empty;
  items[focused]?.focus({preventScroll:true});
});
