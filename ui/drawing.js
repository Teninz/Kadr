import { kText, kFmt } from './i18n.js';
import { clamp } from './source-config.js';

export const drawingLifetime = 5000;
const fadeStart = 3000;
const drawingTools = ['brush', 'arrow', 'oval'];

export function temporaryAlive(mark, now) {
  const lastPoint = mark.stroke.tool === 'brush' ? mark.stroke.points.at(-1)?.[3] ?? 0 : 0;
  return now - mark.started - lastPoint < drawingLifetime;
}

export function trimTemporaryBrush(mark, now) {
  const points = mark.stroke.points;
  const cutoff = now - mark.started - drawingLifetime;
  let expired = 0;
  // Keep the last two knots before the visible part to preserve the curve at its fading end.
  while (expired + 2 < points.length && points[expired + 2][3] <= cutoff) expired++;
  if (expired) points.splice(0, expired);
}

export function readDrawingLayers(raw) {
  if (!Array.isArray(raw)) return [];
  const ids = new Set();
  return raw.filter(layer => layer && Array.isArray(layer.strokes)).map((layer, index) => {
    const id = typeof layer.id === 'string' && /^[\w-]{1,80}$/.test(layer.id) && !ids.has(layer.id) ? layer.id : crypto.randomUUID();
    ids.add(id);
    const strokes = [];
    for (const stroke of layer.strokes) {
      if (!drawingTools.includes(stroke?.tool) || typeof stroke.color !== 'string' || !/^#[0-9a-f]{6}$/i.test(stroke.color) || !Array.isArray(stroke.points)) continue;
      const points = stroke.points.filter(point => Array.isArray(point) && Number.isFinite(point[0]) && Number.isFinite(point[1]))
        .map(([x, y, pressure]) => [clamp(x, 0, 1), clamp(y, 0, 1), Number.isFinite(pressure) ? clamp(pressure, 0, 1) : 0.62]);
      if (points.length) strokes.push({ tool: stroke.tool, color: stroke.color,
        width: Number.isFinite(stroke.width) ? clamp(stroke.width, 1, 48) : 6, points });
    }
    return { id, name: typeof layer.name === 'string' ? layer.name.trim().slice(0, 80) || kFmt`Слой ${index + 1}` : kFmt`Слой ${index + 1}`,
      visible: layer.visible !== false, strokes };
  });
}

function brushPoint(a, b, weight) {
  return a.map((value, index) => value + (b[index] - value) * weight);
}

function traceEdge(context, edge) {
  for (let index = 1; index < edge.length - 1; index++) {
    const [x, y] = edge[index];
    const [nextX, nextY] = edge[index + 1];
    context.quadraticCurveTo(x, y, (x + nextX) / 2, (y + nextY) / 2);
  }
  context.lineTo(...edge.at(-1));
}

function roundBrushEnd(context, from, to) {
  const offsetX = (from[1] - to[1]) * 2 / 3;
  const offsetY = (to[0] - from[0]) * 2 / 3;
  context.bezierCurveTo(from[0] + offsetX, from[1] + offsetY, to[0] + offsetX, to[1] + offsetY, ...to);
}

function paintRibbon(context, near, far, leadingCap = true) {
  context.beginPath();
  context.moveTo(...near[0]);
  traceEdge(context, near);
  roundBrushEnd(context, near.at(-1), far.at(-1));
  traceEdge(context, far.slice().reverse());
  if (leadingCap) roundBrushEnd(context, far[0], near[0]);
  context.closePath();
  context.fill();
}

const pointOpacity = age => clamp((drawingLifetime - age) / (drawingLifetime - fadeStart), 0, 1);

function paintFadingRibbon(context, path, near, far, age, color) {
  const expires = age - drawingLifetime;
  const solid = age - fadeStart;
  const alphaColor = t => color + Math.round(pointOpacity(age - t) * 255).toString(16).padStart(2, '0');
  const cap = (index, from, to) => {
    context.fillStyle = alphaColor(path[index][3]);
    context.beginPath();
    context.moveTo(...from);
    roundBrushEnd(context, from, to);
    context.fill();
  };

  if (path[0][3] > expires) cap(0, far[0], near[0]);
  for (let index = 1; index < path.length; index++) {
    const start = path[index - 1];
    const end = path[index];
    const t0 = start[3], t1 = end[3];
    if (t1 <= expires) continue;
    if (t0 >= solid) {
      context.fillStyle = color;
      paintRibbon(context, near.slice(index - 1), far.slice(index - 1), false);
      return;
    }

    const cut = t1 === t0 ? 0 : clamp((expires - t0) / (t1 - t0), 0, 1);
    const left = brushPoint(near[index - 1], near[index], cut);
    const right = brushPoint(far[index - 1], far[index], cut);
    const [x, y] = brushPoint(start, end, cut);
    if (x === end[0] && y === end[1]) continue;
    const gradient = context.createLinearGradient(x, y, end[0], end[1]);
    gradient.addColorStop(0, alphaColor(Math.max(expires, t0)));
    if (t1 > solid) gradient.addColorStop((solid - Math.max(expires, t0)) / (t1 - Math.max(expires, t0)), color);
    gradient.addColorStop(1, alphaColor(t1));
    context.fillStyle = gradient;
    context.beginPath();
    context.moveTo(...left);
    context.lineTo(...near[index]);
    context.lineTo(...far[index]);
    context.lineTo(...right);
    context.closePath();
    context.fill();
  }
  cap(path.length - 1, near.at(-1), far.at(-1));
}

function paintBrush(context, stroke, age) {
  const { width, height } = context.canvas;
  const radius = context.lineWidth / 2;
  const knots = stroke.points.map(([x, y, pressure = 0.62, t = 0]) => [x * width, y * height, radius * (0.4 + pressure * 0.9), t]);
  const path = [knots[0]];
  let start = knots[0];
  for (let index = 1; index < knots.length; index++) {
    const control = knots[index];
    const end = index === knots.length - 1 ? control : brushPoint(control, knots[index + 1], 0.5);
    const length = Math.hypot(end[0] - start[0], end[1] - start[1]);
    const steps = Math.max(1, Math.min(64, Math.ceil(length / Math.max(2, radius / 2))));
    for (let step = 1; step <= steps; step++) {
      const t = step / steps;
      path.push(brushPoint(brushPoint(start, control, t), brushPoint(control, end, t), t));
    }
    start = end;
  }
  const lengths = [0];
  for (let index = 1; index < path.length; index++) {
    const [x, y] = path[index], [lastX, lastY] = path[index - 1];
    lengths.push(lengths[index - 1] + Math.hypot(x - lastX, y - lastY));
  }
  const total = lengths.at(-1);
  context.beginPath();
  if (!total) {
    const [x, y, r, t] = path.at(-1);
    if (age !== undefined) context.globalAlpha *= pointOpacity(age - t);
    context.arc(x, y, r, 0, Math.PI * 2);
    context.fill();
    return;
  }
  const edge = Math.min(total / 3, radius * 5);
  const near = [], far = [];
  for (const [index, [x, y, r]] of path.entries()) {
    const before = path[Math.max(0, index - 1)];
    const after = path[Math.min(path.length - 1, index + 1)];
    const dx = after[0] - before[0], dy = after[1] - before[1];
    const fromStart = knots[0][3] > 0 ? 1 : clamp(lengths[index] / edge, 0, 1);
    const fromEnd = clamp((total - lengths[index]) / edge, 0, 1);
    const thickness = r * Math.min(0.62 + 0.38 * fromStart, 0.38 + 0.62 * fromEnd);
    const scale = thickness / (Math.hypot(dx, dy) || 1);
    near.push([x - dy * scale, y + dx * scale]);
    far.push([x + dy * scale, y - dx * scale]);
  }
  if (age !== undefined && age - path[0][3] > fadeStart) paintFadingRibbon(context, path, near, far, age, stroke.color);
  else paintRibbon(context, near, far);
}

function paintArrow(context, x, y, endX, endY) {
  const length = Math.hypot(endX - x, endY - y);
  const radius = Math.min(context.lineWidth * 0.5, length * 0.11);
  const head = Math.min(length * 0.48, Math.max(5.4 * radius, length * 0.21));
  const neck = length - head;
  const wing = Math.min(head * 0.59, radius * 3.25);
  const tip = Math.min(radius * 0.55, head * 0.12);
  const tail = radius * 0.29;
  context.translate(x, y);
  context.rotate(Math.atan2(endY - y, endX - x));
  context.beginPath();
  context.moveTo(0, -tail);
  context.bezierCurveTo(neck * 0.32, -tail, neck * 0.75, -radius * 0.7, neck, -radius * 1.12);
  context.lineTo(neck, -wing * 0.83);
  context.quadraticCurveTo(neck, -wing, neck + tip, -wing * 0.92);
  context.lineTo(length - tip, -tip * 0.6);
  context.quadraticCurveTo(length + tip * 0.19, 0, length - tip, tip * 0.6);
  context.lineTo(neck + tip, wing * 0.92);
  context.quadraticCurveTo(neck, wing, neck, wing * 0.83);
  context.lineTo(neck, radius * 1.12);
  context.bezierCurveTo(neck * 0.75, radius * 0.7, neck * 0.32, tail, 0, tail);
  context.bezierCurveTo(-tail * 1.3, tail, -tail * 1.3, -tail, 0, -tail);
  context.closePath();
  context.fill();
}

function paintShape(context, stroke) {
  const { points } = stroke;
  const { width, height } = context.canvas;
  const [sx, sy] = points[0];
  const [ex, ey] = points.at(-1);
  const x = sx * width, y = sy * height, endX = ex * width, endY = ey * height;
  context.beginPath();
  if (points.length === 1 || (x === endX && y === endY)) {
    context.arc(x, y, context.lineWidth / 2, 0, 2 * Math.PI);
    context.fill();
    return;
  }
  if (stroke.tool === 'arrow') return paintArrow(context, x, y, endX, endY);
  context.ellipse((x + endX) / 2, (y + endY) / 2, Math.abs(endX - x) / 2, Math.abs(endY - y) / 2, 0, 0, Math.PI * 2);
  context.stroke();
}

function paintStroke(context, stroke, age) {
  context.save();
  context.lineWidth = stroke.width * context.canvas.height / 1080;
  context.lineJoin = context.lineCap = 'round';
  context.strokeStyle = context.fillStyle = stroke.color;
  if (stroke.tool === 'brush') paintBrush(context, stroke, age);
  else {
    if (age !== undefined) context.globalAlpha *= pointOpacity(age);
    paintShape(context, stroke);
  }
  context.restore();
}

const drawingCache = new WeakMap();

export function paintDrawings(context, layers, draft) {
  const hasMarks = layers?.some(layer => layer.visible && layer.strokes.length);
  if (draft && !draft.temporary) {
    for (const layer of (layers ?? []).slice().reverse()) {
      if (!layer.visible) continue;
      for (const stroke of layer.strokes) paintStroke(context, stroke);
      if (draft.layerId === layer.id) paintStroke(context, draft.stroke);
    }
    if (!draft.layerId) paintStroke(context, draft.stroke);
  } else if (hasMarks) {
    const { width, height } = context.canvas;
    let cached = drawingCache.get(context);
    if (cached?.layers !== layers || cached.bitmap.width !== width || cached.bitmap.height !== height) {
      const bitmap = cached?.bitmap ?? new OffscreenCanvas(width, height);
      bitmap.width = width;
      bitmap.height = height;
      const sample = width <= 1280 && height <= 720 ? new OffscreenCanvas(width * 2, height * 2) : bitmap;
      const target = sample.getContext('2d');
      for (const layer of layers.slice().reverse()) {
        if (layer.visible) for (const stroke of layer.strokes) paintStroke(target, stroke);
      }
      if (sample !== bitmap) {
        const downsample = bitmap.getContext('2d');
        downsample.imageSmoothingQuality = 'high';
        downsample.drawImage(sample, 0, 0, width, height);
      }
      cached = { layers, bitmap };
      drawingCache.set(context, cached);
    }
    context.drawImage(cached.bitmap, 0, 0);
  } else drawingCache.delete(context);
}

export function paintTemporary(context, layers, draft, temporary, now) {
  for (const mark of temporary ?? []) {
    if (!mark.layerId || layers?.some(layer => layer.id === mark.layerId && layer.visible)) {
      paintStroke(context, mark.stroke, now - mark.started);
    }
  }
  if (draft?.temporary && temporaryAlive(draft, now)) paintStroke(context, draft.stroke, now - draft.started);
}
