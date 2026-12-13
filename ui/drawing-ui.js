import { kText, kFmt } from './i18n.js';
import { clamp } from './source-config.js';
import { drawingLifetime, paintDrawings, paintTemporary, temporaryAlive, trimTemporaryBrush } from './drawing.js';
import { bindReorder, place } from './reorder.js';

export function setupDrawing({ preview, owner, ready, save, repaint, onStrokeStart }) {
  const $ = id => document.getElementById(id);
  const toggle = $('drawing-toggle');
  const bar = $('drawing-bar');
  const panel = $('drawing-layers');
  const layerToggle = $('drawing-layers-toggle');
  const list = $('drawing-layer-list');
  const remove = $('drawing-delete');
  const undoButton = $('drawing-undo');
  const color = $('drawing-color');
  const flags = new WeakMap();
  const compositions = new WeakMap();
  const toolButtons = [...bar.querySelectorAll('[data-ink-tool]')];
  const colorButtons = [...bar.querySelectorAll('[data-ink-color]')];
  let tool = 'brush';
  let temporary = false;
  let enabled = false;
  let draft;
  let raf = 0;
  let transientUntil = 0;

  function state(target) {
    if (!flags.has(target)) flags.set(target, { activeId: null, marked: new Set(), history: [], transient: [] });
    return flags.get(target);
  }

  function liveMarks(target, now) {
    const current = flags.get(target);
    if (!current?.transient.length) return [];
    current.transient = current.transient.filter(drawing => temporaryAlive(drawing, now));
    return current.transient;
  }

  function activeLayer(target) {
    const layers = target.drawings ?? [];
    return layers.find(layer => layer.id === state(target).activeId) ?? layers.find(layer => layer.visible) ?? layers[0];
  }

  function redraw() {
    if (raf) return;
    raf = requestAnimationFrame(now => {
      raf = 0;
      repaint();
      const target = owner();
      if (now < transientUntil || (target && (liveMarks(target, now).length || (draft?.temporary && draft.owner === target && temporaryAlive(draft, now))))) redraw();
      else syncUndo();
    });
  }

  function syncUndo() {
    const target = owner();
    if (!target) return;
    const current = state(target);
    const now = performance.now();
    while (current.history.at(-1)?.transient && !temporaryAlive(current.history.at(-1).transient, now)) current.history.pop();
    undoButton.disabled = !draft && !current.history.length;
  }

  function refresh() {
    const target = owner();
    if (draft && draft.owner !== target) {
      const pointer = draft.pointer;
      draft = undefined;
      if (preview.hasPointerCapture(pointer)) preview.releasePointerCapture(pointer);
    }
    if (!target) return;
    const current = state(target);
    const layers = target.drawings ?? [];
    const active = activeLayer(target);
    current.activeId = active?.id;
    const focus = document.activeElement?.closest('.drawing-layer');
    const focusKey = focus && [focus.dataset.reorderId, document.activeElement.className];
    list.replaceChildren(...layers.map(layer => {
      const row = document.createElement('div');
      row.className = 'drawing-layer';
      row.dataset.reorderId = layer.id;
      const check = document.createElement('input');
      check.type = 'checkbox';
      check.className = 'drawing-mark';
      check.checked = current.marked.has(layer.id);
      check.setAttribute('aria-label', kFmt`Отметить «${layer.name}» для удаления`);
      check.onchange = () => {
        if (check.checked) current.marked.add(layer.id);
        else current.marked.delete(layer.id);
        remove.disabled = !current.marked.size;
      };
      const select = document.createElement('button');
      select.type = 'button';
      select.className = 'drawing-layer-name';
      select.dataset.reorderHandle = '';
      select.draggable = true;
      select.title = kFmt`${layer.name} · перетащите для изменения порядка или используйте Alt+↑/↓`;
      select.textContent = layer.name;
      select.setAttribute('aria-pressed', layer === active);
      select.onclick = () => { current.activeId = layer.id; refresh(); };
      const visibility = document.createElement('button');
      visibility.type = 'button';
      visibility.className = 'drawing-layer-eye';
      visibility.textContent = layer.visible ? '◉' : '○';
      visibility.setAttribute('aria-label', `${layer.visible ? kText('Скрыть') : kText('Показать')} «${layer.name}»`);
      visibility.title = visibility.getAttribute('aria-label');
      visibility.onclick = () => change(target, layers.map(other => other === layer ? { ...other, visible: !other.visible } : other));
      row.append(check, select, visibility);
      return row;
    }));
    if (!layers.length) {
      const hint = document.createElement('p');
      hint.textContent = kText('Первый постоянный штрих создаст слой.');
      list.append(hint);
    }
    if (focusKey) {
      const row = [...list.children].find(node => node.dataset.reorderId === focusKey[0]);
      [...(row?.children ?? [])].find(node => node.className === focusKey[1])?.focus({ preventScroll: true });
    }
    remove.disabled = !current.marked.size;
    layerToggle.title = active ? kFmt`Активный слой: ${active.name}` : kText('Слои рисунка');
    syncUndo();
  }

  function push(target, entry) {
    const { history } = state(target);
    history.push(entry);
    if (history.length > 60) history.shift();
  }

  function change(target, layers) {
    push(target, { layers: target.drawings ?? [] });
    target.drawings = layers;
    save();
    refresh();
    redraw();
  }

  function newLayer(target) {
    const names = new Set((target.drawings ?? []).map(layer => layer.name));
    let index = names.size + 1;
    while (names.has(kFmt`Слой ${index}`)) index++;
    return { id: crypto.randomUUID(), name: kFmt`Слой ${index}`, visible: true, strokes: [] };
  }

  function undo() {
    const target = owner();
    if (!target) return false;
    if (draft?.owner === target) {
      const pointer = draft.pointer;
      draft = undefined;
      if (preview.hasPointerCapture(pointer)) preview.releasePointerCapture(pointer);
    } else {
      syncUndo();
      const current = state(target);
      const entry = current.history.pop();
      if (!entry) return false;
      if (entry.transient) current.transient = current.transient.filter(mark => mark !== entry.transient);
      else {
        target.drawings = entry.layers;
        current.marked.clear();
        save();
      }
    }
    refresh();
    redraw();
    return true;
  }

  function showLayers(open) {
    panel.hidden = !open;
    layerToggle.setAttribute('aria-expanded', open);
  }

  toggle.onclick = () => {
    if (!ready()) return;
    enabled = !enabled;
    if (!enabled) {
      showLayers(false);
      if (draft) undo();
    }
    toggle.setAttribute('aria-pressed', enabled);
    bar.hidden = !enabled;
    preview.classList.toggle('drawing-active', enabled);
    refresh();
    redraw();
  };
  layerToggle.onclick = () => showLayers(panel.hidden);
  $('drawing-layers-close').onclick = () => { showLayers(false); layerToggle.focus(); };
  $('drawing-temporary').onclick = event => event.currentTarget.setAttribute('aria-pressed', temporary = !temporary);
  undoButton.onclick = undo;
  $('drawing-add').onclick = () => {
    const target = owner();
    const layer = newLayer(target);
    state(target).activeId = layer.id;
    change(target, [layer, ...(target.drawings ?? [])]);
  };
  remove.onclick = () => {
    const target = owner();
    const { marked } = state(target);
    const keep = target.drawings.filter(layer => !marked.has(layer.id));
    marked.clear();
    change(target, keep);
  };
  bindReorder(list, (from, to, after) => {
    const target = owner();
    const layers = [...target.drawings];
    if (place(layers, layers.find(layer => layer.id === from), layers.find(layer => layer.id === to), after)) change(target, layers);
  });
  for (const button of toolButtons) button.onclick = () => {
    tool = button.dataset.inkTool;
    for (const option of toolButtons) option.setAttribute('aria-pressed', option === button);
  };
  function syncColor() {
    for (const button of colorButtons) button.setAttribute('aria-pressed', button.dataset.inkColor === color.value);
  }
  for (const button of colorButtons) button.onclick = () => { color.value = button.dataset.inkColor; syncColor(); };
  color.oninput = syncColor;
  toolButtons[0].click();
  syncColor();

  function addPoint(event) {
    const { bounds, stroke, started } = draft;
    const unit = (value, origin, size) => Math.round(clamp((value - origin) / size, 0, 1) * 100000) / 100000;
    let x = unit(event.clientX, bounds.left, bounds.width);
    let y = unit(event.clientY, bounds.top, bounds.height);
    const t = Math.round(Math.max(0, event.timeStamp - started));
    if (draft.temporary && stroke.tool === 'brush' && stroke.points.length && t - stroke.points.at(-1)[3] >= drawingLifetime) {
      // A pause longer than the lifetime leaves no visible trail to connect to.
      const [previousX, previousY] = stroke.points.at(-1);
      if (event.type === 'pointerup' || (previousX === x && previousY === y)) return;
      stroke.points.length = 0;
    }
    const last = stroke.points.at(-1);
    if (stroke.tool === 'oval' && stroke.points.length && event.shiftKey) {
      const [x0, y0] = stroke.points[0];
      const { width, height } = preview;
      const dirX = Math.sign(x - x0) || 1;
      const dirY = Math.sign(y - y0) || 1;
      const diameter = Math.min(Math.max(Math.abs(x - x0) * width, Math.abs(y - y0) * height),
        (dirX > 0 ? 1 - x0 : x0) * width, (dirY > 0 ? 1 - y0 : y0) * height);
      x = x0 + dirX * diameter / width;
      y = y0 + dirY * diameter / height;
    }
    if (last?.[0] === x && last[1] === y) return;
    let pressure = last?.[2] ?? 0.62;
    if (stroke.tool === 'brush') {
      if (event.pointerType === 'pen' && event.pressure > 0) pressure = last ? pressure * 0.28 + event.pressure * 0.72 : event.pressure;
      else if (last && t > last[3]) {
        const speed = Math.hypot((x - last[0]) * bounds.width, (y - last[1]) * bounds.height) / (t - last[3]);
        pressure = pressure * 0.44 + clamp(0.94 - speed * 0.27, 0.22, 0.91) * 0.56;
      }
    }
    const point = [x, y, Math.round(pressure * 1000) / 1000, t];
    if (stroke.tool === 'brush' || stroke.points.length < 2) stroke.points.push(point);
    else stroke.points[1] = point;
    if (draft.temporary && stroke.tool === 'brush') trimTemporaryBrush(draft, started + t);
  }

  preview.addEventListener('pointerdown', event => {
    if (!enabled || draft || event.button !== 0 || !ready()) return;
    const bounds = preview.getBoundingClientRect();
    if (!bounds.width || !bounds.height) return;
    const target = owner();
    const layer = activeLayer(target);
    draft = {
      owner: target, layerId: layer?.visible ? layer.id : null, targetLayer: layer, pointer: event.pointerId, bounds,
      started: event.timeStamp, temporary,
      stroke: { tool, color: color.value, width: Number($('drawing-size').value), points: [] },
    };
    addPoint(event);
    onStrokeStart(target);
    preview.focus({ preventScroll: true });
    preview.setPointerCapture(event.pointerId);
    syncUndo();
    redraw();
    event.preventDefault();
  });
  preview.addEventListener('pointermove', event => {
    if (event.pointerId !== draft?.pointer) return;
    const samples = event.getCoalescedEvents?.();
    for (const sample of samples?.length ? samples : [event]) addPoint(sample);
    redraw();
  });
  for (const kind of ['pointerup', 'pointercancel', 'lostpointercapture']) preview.addEventListener(kind, event => {
    if (event.pointerId !== draft?.pointer) return;
    if (kind === 'pointerup') addPoint(event);
    const mark = draft;
    draft = undefined;
    if (kind !== 'pointerup') {
      syncUndo();
      redraw();
      return;
    }
    const target = mark.owner;
    if (mark.temporary) {
      if (temporaryAlive(mark, performance.now())) {
        const transient = { started: mark.started, stroke: mark.stroke, layerId: mark.layerId };
        state(target).transient.push(transient);
          transientUntil = performance.now() + drawingLifetime;
        push(target, { transient });
      }
      syncUndo();
      redraw();
    } else {
      const original = mark.targetLayer;
      const layer = original ?? newLayer(target);
      const stroke = { ...mark.stroke, points: mark.stroke.points.map(([x, y, pressure]) => [x, y, pressure]) };
      const updated = { ...layer, visible: true, strokes: [...layer.strokes, stroke] };
      state(target).activeId = layer.id;
      change(target, original ? target.drawings.map(item => item === original ? updated : item) : [updated, ...(target.drawings ?? [])]);
    }
  });

  function paintOwners(context, targets) {
    const activeDraft = targets.includes(draft?.owner) ? draft : null;
    let layers = targets[0]?.drawings;
    if (targets.length > 1) {
      const versions = targets.map(target => target.drawings);
      let composition = compositions.get(context);
      if (composition?.versions.length !== versions.length || versions.some((version, index) => version !== composition.versions[index])) {
        composition = { versions, layers: versions.slice().reverse().flatMap(version => version ?? []) };
        compositions.set(context, composition);
      }
      layers = composition.layers;
    }
    paintDrawings(context, layers, activeDraft);
    const now = performance.now();
    for (const target of targets) {
      paintTemporary(context, target.drawings, activeDraft?.owner === target ? activeDraft : null, liveMarks(target, now), now);
    }
  }
  return {
    get enabled() { return enabled; },
    get moving() { return Boolean(draft) || performance.now() < transientUntil; },
    refresh, undo, paintOwners,
  };
}
