import { BrowserWindow, ipcMain, screen } from 'electron';
import { fileURLToPath } from 'node:url';

const file = path => fileURLToPath(new URL(path, import.meta.url));

// The pop-out can only request a row of its own current view. All plugin calls,
// resource handles and settings stay in the studio.
export function installPluginPanels(main, trusted) {
  const decks = new Map();
  function send(entry) {
    if (entry.ready && !entry.win.isDestroyed()) entry.win.webContents.send('kadr:pad-view',entry.view);
  }
  ipcMain.on('kadr:pad', (event,id,view,show,bounds) => {
    if (!trusted(event) || !['pad1','pad2'].includes(id) || !Number.isSafeInteger(view?.revision)
      || !Array.isArray(view.rows) || view.rows.length > 128) return;
    let entry = decks.get(id);
    if (entry) {
      entry.view = view;
      send(entry);
      if (show) { entry.win.show(); entry.win.focus(); }
      return;
    }
    if (!show) return;
    const valid = bounds && ['x','y','width','height'].every(k => Number.isSafeInteger(bounds[k])) &&
      bounds.width>=230 && bounds.height>=160 && bounds.width<=5000 && bounds.height<=5000 &&
      screen.getAllDisplays().some(({workArea:r}) => bounds.x < r.x+r.width-80 && bounds.x+80 > r.x &&
        bounds.y>=r.y && bounds.y < r.y+r.height-40);
    const win = new BrowserWindow({
      ...(valid ? {x:bounds.x,y:bounds.y,width:bounds.width,height:bounds.height} : {width:318,height:392}),
      minWidth:230,minHeight:160,show:false,backgroundColor:'#1e202b',icon:file('../Kadr.ico'),
      webPreferences:{preload:file('./plugin-panel-preload.cjs'),sandbox:true,contextIsolation:true,nodeIntegration:false}
    });
    win.setMenu(null);
    const web = win.webContents;
    entry = {win,view,ready:false};
    decks.set(id,entry);
    web.setWindowOpenHandler(()=>({action:'deny'}));
    web.on('will-navigate',event=>event.preventDefault());
    web.on('will-attach-webview',event=>event.preventDefault());
    web.on('did-finish-load',()=>{entry.ready=true;send(entry);win.show();});
    const rememberBounds=()=>{
      if (!main.isDestroyed()) main.webContents.send('kadr:pad-event',id,'bounds',win.getNormalBounds());
    };
    win.on('moved',rememberBounds);
    win.on('resized',rememberBounds);
    win.on('close',rememberBounds);
    win.once('closed',()=>{
      decks.delete(id);
      if (!main.isDestroyed()) main.webContents.send('kadr:pad-event',id,'closed');
    });
    win.loadFile(file('./plugin-panel.html')).catch(()=>{if(!win.isDestroyed())win.destroy();});
  });
  ipcMain.on('kadr:pad-trigger',(event,revision,index)=>{
    for (const [id,{win,view}] of decks) {
      if (event.sender!==win.webContents || event.senderFrame!==win.webContents.mainFrame || revision!==view.revision) continue;
      if (index==='pin') { win.setAlwaysOnTop(!win.isAlwaysOnTop()); event.sender.send('kadr:pad-pin',win.isAlwaysOnTop()); return; }
      if (Number.isInteger(index)) {
        if (index<0 || index>=view.rows.length || !view.rows[index].enabled) return;
      } else if (!['on','off','solo'].includes(index) || !view.modes.includes(index)) return;
      if (!main.isDestroyed()) main.webContents.send('kadr:pad-event',id,'trigger',revision,index);
    }
  });
  const close=()=>{ for(const {win} of decks.values()) if(!win.isDestroyed())win.destroy(); };
  main.webContents.on('did-start-loading',close);
  main.webContents.on('render-process-gone',close);
  main.once('closed',()=>{
    close();
    ipcMain.removeAllListeners('kadr:pad');
    ipcMain.removeAllListeners('kadr:pad-trigger');
  });
}
