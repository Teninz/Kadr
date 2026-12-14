import { kText, kFmt } from './i18n.js';
import { dockGap, dockTabsHeight, minimumDockSize, placeDock, projectDocks, readDockLayout, hideChatDock, restoreChatDock } from './dock-tree.js';
import { hasDock, hideBroadcastDock, restoreBroadcastDock, toggleCommandDock } from './dock-tree.js';

export { readDockLayout };

const inset = 10;
const directions = { ArrowLeft: 'left', ArrowRight: 'right', ArrowUp: 'top', ArrowDown: 'bottom' };
const directionNames = { left: kText('Слева'), right: kText('Справа'), top: kText('Сверху'), bottom: kText('Снизу') };

function make(tag, className) {
  const node = document.createElement(tag);
  node.className = className;
  return node;
}

function setRect(node, { x, y, width, height }) {
  Object.assign(node.style, { left: `${x + inset}px`, top: `${y + inset}px`, width: `${width}px`, height: `${height}px` });
}

function nearestEdge(rect, x, y, depth) {
  const distances = [[x - rect.x, 'left'], [rect.x + rect.width - x, 'right'],
    [y - rect.y, 'top'], [rect.y + rect.height - y, 'bottom']];
  return distances.filter(([distance]) => distance <= depth).sort(([a], [b]) => a - b)[0]?.[1];
}

export function setupDockLayout(main, stage, read, write) {
  const panels = new Map([...main.querySelectorAll('[data-dock]')].map(panel => [panel.dataset.dock, panel]));
  const headings = new Map([...panels].map(([id, panel]) => [id, panel.querySelector('h2')]));
  const work = make('div', 'dock-workspace');
  const guide = make('div', 'dock-drop-preview');
  const ghost = make('div', 'dock-drag-label');
  const announce = make('div', 'sr-only');
  const dividers = new Map();
  const tabBars = new Map();
  let placement;
  let drag;
  let size;
  let finishAnimation;
  let skipClick = false;

  announce.setAttribute('role', 'status');
  guide.setAttribute('aria-hidden', 'true');
  ghost.setAttribute('aria-hidden', 'true');
  guide.hidden = ghost.hidden = true;
  main.classList.add('dock-host');
  work.append(...main.children, guide, ghost, announce);
  main.append(work);

  function dimensions(tree) {
    const [w, h] = minimumDockSize(tree, read().compact);
    return { width: Math.max(w, main.clientWidth - 2 * inset), height: Math.max(h, main.clientHeight - 2 * inset) };
  }

  function title(id) {
    return headings.get(id)?.textContent ?? kText('Холст');
  }

  function updateTabs(node, rect, present) {
    const key = node.panels.join('/');
    present.add(key);
    if (!tabBars.has(key)) {
      const bar = make('div', 'dock-tabs');
      bar.setAttribute('role', 'group');
      bar.setAttribute('aria-label', kText('Панели в этой группе'));
      for (const id of node.panels) {
        const tab = make('button', 'dock-tab');
        tab.type = 'button';
        tab.textContent = tab.title = title(id);
        tab.dataset.tab = id;
        tab.setAttribute('aria-controls', panels.get(id).id);
        tab.addEventListener('pointerdown', event => beginDrag(event, id));
        tab.addEventListener('click', () => activate(id));
        bar.append(tab);
      }
      work.append(bar);
      tabBars.set(key, bar);
    }
    const bar = tabBars.get(key);
    for (const button of bar.children) button.setAttribute('aria-pressed', button.dataset.tab === node.active);
    setRect(bar, { ...rect, y: rect.y + rect.height - dockTabsHeight + 2, height: dockTabsHeight - 2 });
  }

  function updateDivider(divider, present, locked) {
    const { key, node, rect, min, max, value } = divider;
    present.add(key);
    if (!dividers.has(key)) {
      const handle = make('div', 'dock-splitter');
      handle.dataset.splitter = key;
      handle.setAttribute('role', 'separator');
      handle.addEventListener('pointerdown', event => beginSize(event, key));
      handle.addEventListener('keydown', event => keyboardSize(event, key));
      work.append(handle);
      dividers.set(key, handle);
    }
    const handle = dividers.get(key);
    const horizontal = node.axis === 'y';
    handle.classList.toggle('horizontal', horizontal);
    handle.classList.toggle('vertical', !horizontal);
    handle.setAttribute('aria-orientation', horizontal ? 'horizontal' : 'vertical');
    handle.setAttribute('aria-label', horizontal ? kText('Высота панелей') : kText('Ширина панелей'));
    handle.setAttribute('aria-valuemin', min);
    handle.setAttribute('aria-valuemax', max);
    handle.setAttribute('aria-valuenow', value);
    handle.setAttribute('aria-valuetext', kFmt`${value} пикселей`);
    handle.hidden = locked || min === max;
    handle.tabIndex = handle.hidden ? -1 : 0;
    setRect(handle, rect);
  }

  function prune(elements, present) {
    for (const [key, element] of elements) {
      if (present.has(key)) continue;
      element.remove();
      elements.delete(key);
    }
  }

  function render(layout = read(), preview = false) {
    const { tree, locked } = layout;
    const { width, height } = dimensions(tree);
    work.style.width = `${width + 2 * inset}px`;
    work.style.height = `${height + 2 * inset}px`;
    work.classList.toggle('is-locked', locked);
    for (const heading of headings.values()) {
      heading.tabIndex = locked ? -1 : 0;
      heading.title = locked ? '' : kText('Перетащите панель к краю, между панелями или на другую панель. С клавиатуры — Alt и стрелки.');
    }
    const projection = { ...projectDocks(tree, width, height, layout.compact), width, height };
    if (!preview) placement = projection;
    const tabs = new Set();
    const handles = new Set();
    const visible = new Set();
    for (const { node, rect } of projection.leaves) {
      if (node.active === 'stage') {
        setRect(stage, rect);
        continue;
      }
      const grouped = node.panels.length > 1;
      const content = { ...rect, height: rect.height - (grouped ? dockTabsHeight : 0) };
      for (const id of node.panels) {
        const panel = panels.get(id);
        const compact = Boolean(layout.compact?.includes(id));
        panel.classList.toggle('is-mini',compact);
        const toggle = panel.querySelector('.dock-fold');
        toggle.setAttribute('aria-expanded',!compact);
        toggle.title = (compact ? kText('Развернуть') : kText('Свернуть')) + ' · ' + title(id);
        toggle.setAttribute('aria-label',toggle.title);
        visible.add(id);
        panel.hidden = id !== node.active;
        setRect(panel, content);
      }
      if (grouped) updateTabs(node, rect, tabs);
    }
    for (const [id, panel] of panels) if (!visible.has(id)) panel.hidden = true;
    for (const divider of projection.dividers) updateDivider(divider, handles, locked);
    prune(tabBars, tabs);
    prune(dividers, handles);
  }

  function animate() {
    clearTimeout(finishAnimation);
    work.classList.add('is-animating');
    finishAnimation = setTimeout(() => work.classList.remove('is-animating'), 230);
  }

  function commit(layout, animated = false) {
    write(layout);
    if (animated) animate();
    render();
  }

  function activate(id) {
    const layout = structuredClone(read());
    const group = projectDocks(layout.tree, placement.width, placement.height, layout.compact).leaves.find(({ node }) => node.panels.includes(id))?.node;
    if (!group || group.active === id) return;
    group.active = id;
    commit(layout);
  }

  function localPoint(event) {
    const rect = work.getBoundingClientRect();
    return { x: event.clientX - rect.left - inset, y: event.clientY - rect.top - inset };
  }

  function showPointerLabel({ x, y }, text) {
    ghost.hidden = false;
    if (ghost.textContent !== text) ghost.textContent = text;
    const left = Math.max(4, Math.min(x + inset + 12, work.clientWidth - ghost.offsetWidth - 4));
    const top = Math.max(4, Math.min(y + inset + 14, work.clientHeight - ghost.offsetHeight - 4));
    ghost.style.transform = `translate(${left}px, ${top}px)`;
  }

  function targetAt(moving, { x, y }) {
    const { width, height, leaves } = placement;
    const view = main.getBoundingClientRect();
    const workspace = work.getBoundingClientRect();
    const clientX = x + workspace.left + inset;
    const clientY = y + workspace.top + inset;
    if (clientX < view.left || clientX >= view.right || clientY < view.top || clientY >= view.bottom) return null;
    const edge = nearestEdge({ x: 0, y: 0, width, height }, x, y, 19);
    if (edge) return { target: null, side: edge };
    const slack = dockGap / 2;
    const hit = leaves.find(({ rect }) => x >= rect.x - slack && x <= rect.x + rect.width + slack &&
      y >= rect.y - slack && y <= rect.y + rect.height + slack);
    if (!hit) return null;
    const { node, rect } = hit;
    const target = node.active === moving ? node.panels.find(id => id !== moving) : node.active;
    if (!target) return null;
    const depth = Math.max(21, Math.min(68, Math.min(rect.width, rect.height) * .26));
    const side = nearestEdge(rect, x, y, depth) ?? 'tabs';
    if (side === 'tabs' && (target === 'stage' || node.panels.includes(moving))) return null;
    return { target, side };
  }

  function offer(point) {
    const target = targetAt(drag.id, point);
    if (drag.target?.side === target?.side && drag.target?.target === target?.target) return;
    drag.target = target;
    guide.hidden = !target;
    animate();
    if (!target) {
      render();
      return;
    }
    drag.plan = placeDock(read().tree, drag.id, target.target, target.side);
    const { width, height } = dimensions(drag.plan);
    const { rect } = projectDocks(drag.plan, width, height, read().compact).leaves.find(({ node }) => node.panels.includes(drag.id));
    render({ ...read(), tree: drag.plan }, true);
    setRect(guide, rect);
    guide.textContent = target.side === 'tabs' ? kFmt`Вкладка · ${title(target.target)}`
      : `${directionNames[target.side]} · ${target.target ? title(target.target) : kText('Рабочая область')}`;
  }

  function beginDrag(event, id) {
    if (read().locked || event.button !== 0 || drag || size) return;
    drag = { id, pointer: event.pointerId, x: event.clientX, y: event.clientY, started: false };
  }

  function dragMove(event) {
    if (drag?.pointer !== event.pointerId) return;
    if (!drag.started) {
      if (Math.hypot(event.clientX - drag.x, event.clientY - drag.y) < 5) return;
      drag.started = true;
      work.setPointerCapture(event.pointerId);
      work.classList.add('is-dragging');
      panels.get(drag.id).classList.add('is-moving');
    }
    const point = drag.point = localPoint(event);
    showPointerLabel(point, title(drag.id));
    offer(point);
  }

  function endDrag(event, drop) {
    if (!drag || (event && drag.pointer !== event.pointerId)) return;
    if (drop && drag.started) offer(localPoint(event));
    const { id, plan, pointer, target, started } = drag;
    drag = undefined;
    if (!started) return;
    work.classList.remove('is-dragging');
    panels.get(id).classList.remove('is-moving');
    guide.hidden = ghost.hidden = true;
    if (work.hasPointerCapture(pointer)) work.releasePointerCapture(pointer);
    skipClick = true;
    setTimeout(() => { skipClick = false; }, 0);
    if (drop && target && plan) {
      announce.textContent = `${title(id)}. ${guide.textContent}`;
      commit({ ...read(), tree: plan }, true);
    } else {
      animate();
      render();
    }
  }

  function setSize(divider, value) {
    const next = Math.min(divider.max, Math.max(divider.min, Math.round(value)));
    divider.node.ratio = next / divider.available;
    delete divider.node.pixels;
    return next;
  }

  function beginSize(event, key) {
    if (read().locked || event.button !== 0 || drag || size) return;
    const layout = structuredClone(read());
    const divider = projectDocks(layout.tree, placement.width, placement.height, layout.compact).dividers.find(item => item.key === key);
    const coordinate = divider.node.axis === 'x' ? 'clientX' : 'clientY';
    work.classList.remove('is-animating');
    size = { layout, divider, coordinate, pointer: event.pointerId, start: event[coordinate], changed: false };
    dividers.get(key).classList.add('sizing');
    work.setPointerCapture(event.pointerId);
    event.preventDefault();
  }

  function endSize(event, drop) {
    if (!size || (event && size.pointer !== event.pointerId)) return;
    const { layout, pointer, changed, divider } = size;
    size = undefined;
    dividers.get(divider.key)?.classList.remove('sizing');
    ghost.hidden = true;
    if (work.hasPointerCapture(pointer)) work.releasePointerCapture(pointer);
    if (drop && changed) commit(layout);
    else render();
  }

  function keyboardSize(event, key) {
    if (read().locked || drag || size) return;
    const layout = structuredClone(read());
    const divider = projectDocks(layout.tree, placement.width, placement.height, layout.compact).dividers.find(item => item.key === key);
    const keys = divider.node.axis === 'x' ? ['ArrowLeft', 'ArrowRight'] : ['ArrowUp', 'ArrowDown'];
    const step = keys.indexOf(event.key);
    if (step < 0 && !['Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    event.stopPropagation();
    const increment = event.ctrlKey ? 1 : event.shiftKey ? 36 : 12;
    const value = event.key === 'Home' ? divider.min : event.key === 'End' ? divider.max
      : divider.value + (step === 0 ? -1 : 1) * increment;
    if (setSize(divider, value) !== divider.value) commit(layout);
  }

  function keyboardMove(event, id) {
    const side = directions[event.key];
    if (!event.altKey || !side || read().locked || drag || size) return;
    event.preventDefault();
    event.stopPropagation();
    const origin = placement.leaves.find(({ node }) => node.panels.includes(id)).rect;
    const across = ['left', 'right'].includes(side);
    const axis = across ? 'x' : 'y';
    const cross = across ? 'y' : 'x';
    const breadth = across ? 'height' : 'width';
    const sign = ['left', 'top'].includes(side) ? -1 : 1;
    const adjacent = placement.leaves.filter(({ node, rect }) => !node.panels.includes(id) &&
      (rect[axis] - origin[axis]) * sign > 0 &&
      rect[cross] < origin[cross] + origin[breadth] && origin[cross] < rect[cross] + rect[breadth])
      .sort((a, b) => Math.abs(a.rect[axis] - origin[axis]) - Math.abs(b.rect[axis] - origin[axis]))[0];
    commit({ ...read(), tree: placeDock(read().tree, id, adjacent?.node.active ?? null, side) }, true);
    headings.get(id).focus({ preventScroll: true });
  }

  for (const [id, panel] of panels) {
    const heading = headings.get(id);
    panel.id ||= `dock-panel-${id}`;
    const fold = make('button','dock-fold');
    fold.type='button';
    fold.setAttribute('aria-controls',panel.id);
    fold.addEventListener('click',()=>{
      if (drag || size) return;
      const layout = {...read()};
      const ids = new Set(layout.compact);
      if (ids.has(id)) ids.delete(id); else ids.add(id);
      if (ids.size) layout.compact=[...ids]; else delete layout.compact;
      commit(layout,true);
      const body=panel.querySelector('.panel-content, .item-list');
      if (body && ids.has(id)) body.scrollTop=0;
    });
    panel.append(fold);
    heading.classList.add('dock-handle');
    heading.addEventListener('pointerdown', event => beginDrag(event, id));
    heading.addEventListener('keydown', event => keyboardMove(event, id));
  }
  work.addEventListener('click', event => {
    if (!skipClick) return;
    event.preventDefault();
    event.stopPropagation();
  }, true);
  window.addEventListener('pointermove', event => {
    dragMove(event);
    if (size?.pointer !== event.pointerId) return;
    const offset = event[size.coordinate] - size.start;
    const { layout, divider } = size;
    if (!offset && !size.changed) return;
    const value = setSize(divider, divider.value + offset);
    size.changed = value !== divider.value;
    render(layout);
    showPointerLabel(localPoint(event), kFmt`${divider.node.axis === 'x' ? kText('Ширина') : kText('Высота')} · ${value} / ${divider.available - value} пкс`);
  });
  window.addEventListener('pointerup', event => { endDrag(event, true); endSize(event, true); });
  window.addEventListener('pointercancel', event => { endDrag(event, false); endSize(event, false); });
  work.addEventListener('lostpointercapture', event => {
    if (work.hasPointerCapture(event.pointerId)) return;
    if (drag?.started) endDrag(event, false);
    endSize(event, false);
  });
  window.addEventListener('blur', () => { endDrag(); endSize(); });
  window.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || (!drag && !size)) return;
    event.preventDefault();
    event.stopPropagation();
    endDrag();
    endSize();
  }, true);

  new ResizeObserver(() => {
    render(size?.layout);
    if (drag?.target && drag.point) {
      drag.target = null;
      offer(drag.point);
    }
  }).observe(main);
  render();
  return {
    hasPanel(id) { return hasDock(read().tree,id); },
    commandPanel(id, show = true) {
      endDrag(); endSize();
      const current = read();
      const next = toggleCommandDock(current,id,show);
      if (next !== current) commit(next,true);
      if (show) activate(id);
    },
    hasBroadcast() { return hasDock(read().tree,'broadcast'); },
    hideBroadcast(remember = true) {
      if (!hasDock(read().tree,'broadcast')) return;
      endDrag(); endSize();
      commit(hideBroadcastDock(read(),remember),true);
    },
    showBroadcast(focus = false) {
      const layout = read();
      if (!focus && layout.broadcastHidden) return false;
      if (!hasDock(layout.tree,'broadcast')) {
        endDrag(); endSize();
        commit(restoreBroadcastDock(layout,main.clientWidth),true);
      }
      if (focus) activate('broadcast');
      return true;
    },
    hideChat() { commit(hideChatDock(read())); },
    showChat(requestFocus = true) {
      const layout = read();
      if (!requestFocus && layout.chatHidden) return;
      const exists = placement.leaves.some(({ node }) => node.panels.includes('chat'));
      if (!exists) {
        commit(restoreChatDock(layout));
      }
      if (requestFocus || !exists) activate('chat');
    },
    apply() { endDrag(); endSize(); render(); },
    reset() { commit({ ...readDockLayout(), locked: read().locked }, true); },
    toggleLock() { endDrag(); endSize(); commit({ ...read(), locked: !read().locked }); },
  };
}
