import test from 'node:test';
import assert from 'node:assert/strict';
import {
  hasDock, hideBroadcastDock, hideChatDock, minimumDockSize, placeDock, projectDocks,
  readDockLayout, restoreBroadcastDock, restoreChatDock,
} from '../ui/dock-tree.js';

const reload = layout => readDockLayout(JSON.parse(JSON.stringify(layout)));
const count = (layout, id) => projectDocks(layout.tree,1600,900).leaves.flatMap(({node}) => node.panels)
  .filter(panel => panel === id).length;

test('broadcast starts in a separate column on wide screens and a source tab on narrow screens', () => {
  const original = readDockLayout();
  const wide = restoreBroadcastDock(original,1480);
  assert.equal(wide.tree.first.active,'broadcast');
  assert.deepEqual(wide.tree.second,original.tree);
  const compact = restoreBroadcastDock(original,960);
  const group = projectDocks(compact.tree,960,640).leaves.find(({node}) => node.active === 'broadcast');
  assert.deepEqual(group.node.panels,['sources','broadcast']);
  assert.ok(minimumDockSize(compact.tree)[0] <= 960);
  assert.deepEqual(restoreBroadcastDock(compact,1600),compact);
});

test('broadcast hide and reconnect preserve split positions, grouping and lock with or without chat', () => {
  for (const chat of [true,false]) for (const side of ['tabs','bottom','right']) {
    const base = chat ? restoreChatDock(readDockLayout()) : readDockLayout();
    const original = {locked:true,tree:placeDock(base.tree,'broadcast',chat ? 'chat' : 'mixer',side)};
    for (const explicit of [true,false]) {
      const hidden = reload(hideBroadcastDock(original,explicit));
      assert.equal(Boolean(hidden.broadcastHidden),explicit);
      assert.equal(hasDock(hidden.tree,'broadcast'),false);
      assert.deepEqual(restoreBroadcastDock(hidden,1536),original);
    }
  }
});

test('independent toggles never undo a new layout or resurrect another hidden panel', () => {
  let layout = restoreBroadcastDock(restoreChatDock(readDockLayout()),1440);
  layout = reload(hideChatDock(hideBroadcastDock(layout)));
  assert.equal(layout.broadcastHidden,true);
  assert.equal(layout.chatHidden,true);
  layout.tree = placeDock(layout.tree,'controls','scenes','tabs');
  const edited = structuredClone(layout.tree);
  layout = restoreBroadcastDock(layout,1440);
  assert.equal(layout.chatHidden,true);
  assert.equal(count(layout,'chat'),0);
  assert.deepEqual(hideBroadcastDock(layout).tree,edited);
  layout = restoreChatDock(reload(layout));
  assert.equal(count(layout,'broadcast'),1);
  assert.equal(count(layout,'chat'),1);
  assert.deepEqual(reload(layout),layout);
});
