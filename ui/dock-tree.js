const corePanels = ['scenes', 'sources', 'controls', 'mixer', 'transitions'];
export const commandDocks = ['commands','pad1','pad2'];
const optionalPanels = ['chat', 'broadcast','qt', ...commandDocks];
export const dockPanels = [...corePanels, ...optionalPanels];
export const dockGap = 8;
export const dockTabsHeight = 28;
const miniHeight = { scenes:56, sources:56, controls:111, mixer:108, transitions:61, chat:142, broadcast:142,qt:100 };
const workspacePanels = [...dockPanels, 'stage'];
const minimums = {
  qt:[255,190],
  scenes: [120, 102], sources: [135, 112], controls: [150, 163],
  mixer: [154, 120], transitions: [160, 104], chat: [194, 212], broadcast: [218, 234], stage: [290, 242],
};
for (const id of commandDocks) {
  minimums[id] = [190, 160];
  miniHeight[id] = 116;
}
const limit = (value, min, max) => Math.min(max, Math.max(min, value));
const leaf = id => ({ panels: [id], active: id });
const split = (axis, first, second, ratio, pixels) => ({ axis, first, second, ratio, ...(pixels ? { pixels } : {}) });

function classicLayout(raw) {
  const positions = raw?.positions;
  const valid = positions && corePanels.every(id => corePanels.includes(positions[id])) &&
    new Set(corePanels.map(id => positions[id])).size === corePanels.length;
  const at = slot => leaf(valid ? corePanels.find(id => positions[id] === slot) : slot);
  const sizes = raw?.sizes;
  const value = (key, fallback) => Number.isFinite(sizes?.[key]) ? limit(Math.round(sizes[key]), 70, 480) : fallback;
  return split('x',
    split('y', at('scenes'), at('sources'), .27, value('top', 206)),
    split('x', split('y', leaf('stage'), at('transitions'), .86, -value('bottom', 102)),
      split('y', at('controls'), at('mixer'), .27, value('top', 206)), .72, -value('right', 0)),
    .18, value('left', 0));
}

export function readDockLayout(raw) {
  const seen = new Set();
  function parse(node, depth = 0) {
    if (!node || depth >= workspacePanels.length) return null;
    if (Array.isArray(node.panels)) {
      const { panels } = node;
      if (!panels.length || panels.length > dockPanels.length || (panels.includes('stage') && panels.length !== 1)) return null;
      for (const id of panels) {
        if (!workspacePanels.includes(id) || seen.has(id)) return null;
        seen.add(id);
      }
      return { panels: [...panels], active: panels.includes(node.active) ? node.active : panels[0] };
    }
    if (!['x', 'y'].includes(node.axis) || !Number.isFinite(node.ratio)) return null;
    const first = parse(node.first, depth + 1);
    const second = parse(node.second, depth + 1);
    const pixels = Number.isFinite(node.pixels) ? limit(Math.round(node.pixels), -480, 480) : 0;
    return first && second ? split(node.axis, first, second, limit(node.ratio, .02, .98), pixels) : null;
  }
  const tree = parse(raw?.tree);
  const layout = { tree: tree && [...corePanels, 'stage'].every(id => seen.has(id)) ? tree : classicLayout(raw), locked: raw?.locked === true };
  const compact = dockPanels.filter(id => Array.isArray(raw?.compact) && raw.compact.includes(id));
  if (compact.length) layout.compact = compact;
  for (const id of optionalPanels) {
    if (hasDock(layout.tree, id)) continue;
    if (raw?.[id + 'Hidden'] === true) layout[id + 'Hidden'] = true;
    if (!raw?.[id + 'Position']) continue;
    seen.clear();
    const previous = parse(raw[id + 'Position']);
    if (previous && [...corePanels,'stage',id].every(panel => seen.has(panel))) layout[id + 'Position'] = previous;
  }
  return layout;
}

export function minimumDockSize(node, compact = []) {
  if (node.panels) {
    const widths = node.panels.map(id => minimums[id][0]);
    const heights = compact.includes(node.active) ? [miniHeight[node.active]] : node.panels.map(id => minimums[id][1]);
    return [Math.max(...widths), Math.max(...heights) + (node.panels.length > 1 ? dockTabsHeight : 0)];
  }
  const [a, b] = minimumDockSize(node.first,compact);
  const [c, d] = minimumDockSize(node.second,compact);
  return node.axis === 'x' ? [a + c + dockGap, Math.max(b, d)] : [Math.max(a, c), b + d + dockGap];
}

export function projectDocks(tree, width, height, compact = []) {
  const leaves = [];
  const dividers = [];
  function folded(node) {
    return node.panels ? compact.includes(node.active) : folded(node.first) && folded(node.second);
  }
  function visit(node, rect, key = 'root') {
    if (folded(node)) {
      rect = {...rect,height:Math.min(rect.height,minimumDockSize(node,compact)[1])};
    }
    if (node.panels) {
      leaves.push({ node, rect });
      return;
    }
    const across = node.axis === 'x';
    const dimension = across ? 'width' : 'height';
    const offset = across ? 'x' : 'y';
    const index = across ? 0 : 1;
    const available = rect[dimension] - dockGap;
    let min = minimumDockSize(node.first,compact)[index];
    let max = available - minimumDockSize(node.second,compact)[index];
    // Project the compact sizes without changing any saved split ratios.
    const a = folded(node.first), b = folded(node.second);
    if (a !== b) {
      if (a) max = min = Math.min(max,across ? Math.max(min,192) : min);
      else min = max = Math.max(min,across ? Math.min(max,available-192) : max);
    }
    const preferred = node.pixels ? (node.pixels > 0 ? node.pixels : available + node.pixels) : available * node.ratio;
    const value = limit(Math.round(preferred), min, max);
    const divider = { ...rect, [offset]: rect[offset] + value, [dimension]: dockGap };
    dividers.push({ key, node, rect: divider, min, max, value, available });
    visit(node.first, { ...rect, [dimension]: value }, key + 'a');
    visit(node.second, { ...rect, [offset]: divider[offset] + dockGap, [dimension]: available - value }, key + 'b');
  }
  visit(tree, { x: 0, y: 0, width, height });
  return { leaves, dividers };
}

function without(node, id) {
  if (node.panels) {
    const panels = node.panels.filter(panel => panel !== id);
    return panels.length ? { panels, active: panels.includes(node.active) ? node.active : panels[0] } : null;
  }
  const first = without(node.first, id);
  const second = without(node.second, id);
  return first && second ? { ...node, first, second } : first ?? second;
}

export function hasDock(tree, id) {
  return tree.panels ? tree.panels.includes(id) : hasDock(tree.first,id) || hasDock(tree.second,id);
}

function hideOptional(layout, id, remember) {
  if (!hasDock(layout.tree,id)) return layout;
  const next = { ...layout, tree: without(layout.tree,id), [id + 'Position']:layout.tree };
  if (remember) next[id + 'Hidden'] = true;
  return next;
}

function restoreOptional(layout, id, fallback) {
  if (hasDock(layout.tree,id)) return layout;
  const previous = layout[id + 'Position'];
  const unchanged = previous && JSON.stringify(without(previous,id)) === JSON.stringify(layout.tree);
  const next = { ...layout, tree: unchanged ? previous : fallback() };
  delete next[id + 'Hidden'];
  delete next[id + 'Position'];
  return next;
}

export const hideChatDock = layout => hideOptional(layout,'chat',true);
export function toggleCommandDock(layout, id, show) {
  if (!commandDocks.includes(id) && id!=='qt') return layout;
  if (!show) return hideOptional(layout,id,true);
  if(id==='qt') return restoreOptional(layout,id,()=>placeDock(layout.tree,id,null,'right'));
  const target = {commands:'sources', pad1:'mixer', pad2:'transitions'}[id];
  return restoreOptional(layout,id,() => placeDock(layout.tree,id,target,'tabs'));
}
export const restoreChatDock = layout => restoreOptional(layout,'chat',() => placeDock(layout.tree,'chat','mixer','tabs'));
export const hideBroadcastDock = (layout, remember = true) => hideOptional(layout,'broadcast',remember);
export function restoreBroadcastDock(layout, width) {
  return restoreOptional(layout,'broadcast',() => {
    const wide = width >= Math.max(1120,minimumDockSize(layout.tree)[0] + 284);
    if (wide) return split('x',leaf('broadcast'),layout.tree,.21,Math.min(316,Math.round(width * .221)));
    return placeDock(layout.tree,'broadcast','sources','tabs');
  });
}

export function placeDock(tree, moving, target, side) {
  if (!dockPanels.includes(moving) || target === moving || !['left', 'right', 'top', 'bottom', 'tabs'].includes(side)) return tree;
  if (target !== null && !workspacePanels.includes(target)) return tree;
  if (side === 'tabs' && (!target || target === 'stage')) return tree;
  const reduced = without(tree, moving);
  const added = leaf(moving);
  function insert(node) {
    if (side === 'tabs') return { panels: [...node.panels, moving], active: moving };
    const first = side === 'left' || side === 'top';
    const axis = ['left', 'right'].includes(side) ? 'x' : 'y';
    return split(axis, first ? added : node, first ? node : added, first ? .36 : .64);
  }
  if (target === null) return insert(reduced);
  function change(node) {
    if (node.panels) return node.panels.includes(target) ? insert(node) : node;
    return { ...node, first: change(node.first), second: change(node.second) };
  }
  return change(reduced);
}
