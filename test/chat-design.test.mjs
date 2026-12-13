import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readAppearance, readLibrary, section, themes } from '../ui/chat-themes.js';
import { hideChatDock, placeDock, readDockLayout, restoreChatDock } from '../ui/dock-tree.js';
import { chatViewport, menuLeft } from '../ui/chat-viewport.js';

test('Opening unrelated menus leaves the native chat intact and overlap preserves the live area', () => {
  const chat = {left: 20, right: 400, top: 100, bottom: 700};
  const menu = {left: 50, top: 40, right: 325, bottom: 310};
  const full = {x: 20, y: 100, width: 380, height: 600};
  assert.deepEqual(chatViewport(chat,chat,1200,760),full);
  assert.deepEqual(chatViewport(chat,chat,1200,760,{...menu,left: 405, right: 680}),full);
  assert.equal(menuLeft(300,40,275,270,chat,1200),405);
  assert.equal(menuLeft(50,40,275,270,chat,1200),50);
  assert.deepEqual(chatViewport(chat,chat,1200,760,menu),{x:20, y:312, width:380, height:388});
  assert.equal(chatViewport(null,chat,1200,760,menu),null);
});

test('Appearance migrates legacy settings and restricts values to the editor controls', () => {
  const clean = readAppearance({ rounded: false, panelSize: 14, panelTheme: 'light', name: '#5d8Fea',
    text: 'url(file)', layout: '__proto__', panelFont: 'constructor', overlaySize: 123, overlayCount: 3.4, gap: -15 });
  assert.equal(clean.radius, 0);
  assert.equal(clean.panelSize, 14);
  assert.equal(clean.panelTheme, 'light');
  assert.equal(clean.name, '#5d8Fea');
  assert.equal(clean.text, readAppearance().text);
  assert.equal(clean.layout, 'feed');
  assert.equal(clean.panelFont, 'system');
  assert.equal(clean.overlaySize, 44);
  assert.equal(clean.overlayCount, 3);
  assert.equal(clean.gap, 0);
  assert.deepEqual(readAppearance(clean), clean);
});

test('Panel and overlay themes are distinct, valid and independent', () => {
  for (const view of ['panel','overlay']) {
    assert.equal(new Set(themes.map(theme => JSON.stringify(section(theme[view],view)))).size, 12);
    for (const theme of themes) assert.deepEqual(section(theme[view],view),theme[view]);
  }
  const both = { ...themes[3].panel, ...themes[6].overlay };
  const saved = readLibrary([null, {}, { label: '  Эфир ', view: 'panel', style: both },
    { label: 'Эфир', view: 'panel' }, { label: 'Эфир', view: 'overlay', style: both }]);
  assert.deepEqual(saved, [{ label: 'Эфир', view: 'panel', style: themes[3].panel },
    { label: 'Эфир', view: 'overlay', style: themes[6].overlay }]);
});

test('Hidden chat remembers a split or tab after reloading without rolling back newer dock positions', () => {
  for (const side of ['tabs','right','bottom']) {
    const initial = { tree: placeDock(readDockLayout().tree, 'chat', 'sources', side), locked: true };
    const hidden = readDockLayout(JSON.parse(JSON.stringify(hideChatDock(initial))));
    assert.equal(hidden.chatHidden,true);
    assert.deepEqual(restoreChatDock(hidden), initial);
    const changed = { ...hidden, tree: placeDock(hidden.tree, 'sources', 'controls', 'tabs') };
    assert.deepEqual(hideChatDock(restoreChatDock(changed)).tree, changed.tree);
  }
});
