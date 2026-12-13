import { kText } from './i18n.js';
import { clamp } from './source-config.js';

export const alignmentOptions = [
  ['canvas-center', kText('По центру холста')],
  ['left-center', kText('По центру левой половины')],
  ['right-center', kText('По центру правой половины')],
  ['left-edge', kText('К левому краю')],
  ['right-edge', kText('К правому краю')],
  ['top-edge', kText('К верхнему краю')],
  ['bottom-edge', kText('К нижнему краю')],
];

const SNAP_DISTANCE = 8;
const RELEASE_DISTANCE = 13;

function anchors(source, width, height) {
  const radians = (source.rotation ?? 0) * Math.PI / 180;
  const sine = Math.abs(Math.sin(radians));
  const cosine = Math.abs(Math.cos(radians));
  const x = source.x + source.w / 2;
  const y = source.y + source.h / 2;
  // Rotate in pixels first; normalized X and Y have different scales.
  const halfWidth = (source.w * cosine + source.h * height / width * sine) / 2;
  const halfHeight = (source.h * cosine + source.w * width / height * sine) / 2;
  return { x: [x - halfWidth, x, x + halfWidth], y: [y - halfHeight, y, y + halfHeight] };
}

const canvasGuides = {
  x: [
    { anchor: 0, target: 0, label: kText('Левый край') },
    { anchor: 1, target: 0.25, label: kText('Центр левой половины') },
    { anchor: 1, target: 0.5, label: kText('Центр холста') },
    { anchor: 1, target: 0.75, label: kText('Центр правой половины') },
    { anchor: 2, target: 1, label: kText('Правый край') },
  ],
  y: [
    { anchor: 0, target: 0, label: kText('Верхний край') },
    { anchor: 1, target: 0.5, label: kText('Центр холста') },
    { anchor: 2, target: 1, label: kText('Нижний край') },
  ],
};

export function alignmentGuides(neighbors, width, height) {
  const guides = { x: [...canvasGuides.x], y: [...canvasGuides.y] };
  for (const source of neighbors) {
    const bounds = anchors(source, width, height);
    for (const axis of ['x', 'y']) {
      for (const [index, target] of bounds[axis].entries()) {
        if (target < 0 || target > 1) continue;
        const allowed = index === 1 ? [1] : [0, 2];
        for (const anchor of allowed) guides[axis].push({ anchor, target, label: source.name });
      }
    }
  }
  return guides;
}

function closestGuide(guides, held, gapTo) {
  if (held && gapTo(held) <= RELEASE_DISTANCE) return held;
  let best;
  let distance = SNAP_DISTANCE;
  for (const guide of guides) {
    const gap = gapTo(guide);
    if (gap > distance || (gap === distance && best)) continue;
    best = guide;
    distance = gap;
  }
  return best;
}

function snapAxis(position, values, guides, pixels, held) {
  const offset = guide => guide.target - values[guide.anchor];
  const best = closestGuide(guides, held, guide => Math.abs(position + offset(guide)) <= 2 ? Math.abs(offset(guide)) * pixels : Infinity);
  return best ? { position: position + offset(best), guide: best } : { position, guide: null };
}

export function snapPosition(source, width, height, guides, held = {}) {
  const bounds = anchors(source, width, height);
  const x = snapAxis(source.x, bounds.x, guides.x, width, held.x);
  const y = snapAxis(source.y, bounds.y, guides.y, height, held.y);
  return { x: x.position, y: y.position, guides: { x: x.guide, y: y.guide } };
}

export function resizePosition(source, { handle, dx, dy, width, height, aspect, targets, held = {} }) {
  const horizontal = handle.includes('e') ? 1 : handle.includes('w') ? -1 : 0;
  const vertical = handle.includes('s') ? 1 : handle.includes('n') ? -1 : 0;
  const corner = horizontal !== 0 && vertical !== 0;
  const angle = (source.rotation ?? 0) * Math.PI / 180;
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  const across = { x: horizontal * cos, y: horizontal * sin };
  const down = { x: -vertical * sin, y: vertical * cos };
  const initialWidth = source.w * width;
  const initialHeight = source.h * height;
  // The opposite corner or the midpoint of the opposite edge stays fixed in canvas pixels.
  const fixed = {
    x: source.x * width + (initialWidth - across.x * initialWidth - down.x * initialHeight) / 2,
    y: source.y * height + (initialHeight - across.y * initialWidth - down.y * initialHeight) / 2,
  };
  const minWidth = width * 0.02;
  const minHeight = height * 0.02;
  const maxWidth = width * 3;
  const maxHeight = height * 3;
  const widthDelta = across.x * dx + across.y * dy;
  const heightDelta = down.x * dx + down.y * dy;
  const ratio = aspect ? clamp(aspect, minWidth / maxHeight, maxWidth / minHeight) : 0;
  const direction = { x: across.x * ratio + down.x, y: across.y * ratio + down.y };
  const travel = Math.hypot(direction.x, direction.y);
  let rawWidth = clamp(initialWidth + widthDelta, minWidth, maxWidth);
  let rawHeight = clamp(initialHeight + heightDelta, minHeight, maxHeight);
  if (ratio) {
    const scaledHeight = corner ? (ratio * (initialWidth + widthDelta) + initialHeight + heightDelta) / (1 + ratio * ratio)
      : horizontal ? (initialWidth + widthDelta) / ratio : initialHeight + heightDelta;
    rawHeight = clamp(scaledHeight, Math.max(minHeight, minWidth / ratio), Math.min(maxHeight, maxWidth / ratio));
    rawWidth = rawHeight * ratio;
  }
  const handlePoint = (w, h) => ({
    x: fixed.x + across.x * w + down.x * h,
    y: fixed.y + across.y * w + down.y * h,
  });
  const origin = (w, h) => ({
    x: (fixed.x + (across.x * w + down.x * h - w) / 2) / width,
    y: (fixed.y + (across.y * w + down.y * h - h) / 2) / height,
  });
  const valid = (w, h) => {
    if (w < minWidth - 1e-6 || w > maxWidth + 1e-6 || h < minHeight - 1e-6 || h > maxHeight + 1e-6) return false;
    const { x, y } = origin(w, h);
    return Math.abs(x) <= 2 && Math.abs(y) <= 2;
  };
  const rawPoint = handlePoint(rawWidth, rawHeight);
  function snapHandle(axis, pixels) {
    if (!targets) return null;
    const component = ratio ? direction[axis] : horizontal ? across[axis] : down[axis];
    if ((ratio || !corner) && Math.abs(component) < 1e-8) return null;
    const adjustment = guide => {
      const gap = guide.target * pixels - rawPoint[axis];
      if (ratio) return [gap / component * ratio, gap / component];
      if (corner) return [gap * across[axis], gap * down[axis]];
      return horizontal ? [gap / component, 0] : [0, gap / component];
    };
    const distance = guide => {
      const [dw, dh] = adjustment(guide);
      return valid(rawWidth + dw, rawHeight + dh) ? (ratio ? Math.abs(dh) * travel : Math.hypot(dw, dh)) : Infinity;
    };
    const guide = closestGuide(targets[axis].filter(guide => guide.anchor !== 1), held[axis], distance);
    if (!guide) return null;
    const [dw, dh] = adjustment(guide);
    return { guide, dw, dh, distance: distance(guide) };
  }

  const xSnap = snapHandle('x', width);
  const ySnap = snapHandle('y', height);
  let w = rawWidth;
  let h = rawHeight;
  if (corner && !ratio && xSnap && ySnap && valid(w + xSnap.dw + ySnap.dw, h + xSnap.dh + ySnap.dh)) {
    w += xSnap.dw + ySnap.dw;
    h += xSnap.dh + ySnap.dh;
  } else {
    const snap = xSnap && (!ySnap || xSnap.distance <= ySnap.distance) ? xSnap : ySnap;
    if (snap) {
      w += snap.dw;
      h += snap.dh;
    }
  }
  const point = handlePoint(w, h);
  const { x, y } = origin(w, h);
  const matched = (snap, coordinate, pixels) =>
    snap && Math.abs(coordinate - snap.guide.target * pixels) < 1e-6 ? snap.guide : null;
  return {
    x: clamp(x, -2, 2), y: clamp(y, -2, 2), w: w / width, h: h / height,
    guides: { x: matched(xSnap, point.x, width), y: matched(ySnap, point.y, height) },
  };
}

export function alignPosition(source, width, height, option) {
  const bounds = anchors(source, width, height);
  const centers = { 'canvas-center': 0.5, 'left-center': 0.25, 'right-center': 0.75 };
  let x = source.x;
  let y = source.y;
  if (Object.hasOwn(centers, option)) {
    x += centers[option] - bounds.x[1];
    y += 0.5 - bounds.y[1];
  } else if (option === 'left-edge') x -= bounds.x[0];
  else if (option === 'right-edge') x += 1 - bounds.x[2];
  else if (option === 'top-edge') y -= bounds.y[0];
  else if (option === 'bottom-edge') y += 1 - bounds.y[2];
  return { x: clamp(x, -2, 2), y: clamp(y, -2, 2) };
}
