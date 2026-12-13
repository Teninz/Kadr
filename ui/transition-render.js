import { transitionProgress } from './scene-transitions.js';

const directions = { left: [-1, 0], right: [1, 0], up: [0, -1], down: [0, 1] };
const masks = new WeakMap();

function reveal(context, after, progress, [dx, dy], softness) {
  const { width, height } = context.canvas;
  const horizontal = dx !== 0;
  const reverse = dx < 0 || dy < 0;
  const extent = horizontal ? width : height;
  const band = extent * softness / 2;
  if (!band) {
    context.beginPath();
    if (horizontal) context.rect(reverse ? width * (1 - progress) : 0, 0, width * progress, height);
    else context.rect(0, reverse ? height * (1 - progress) : 0, width, height * progress);
    context.clip();
    context.drawImage(after, 0, 0, width, height);
    return;
  }
  if (!masks.has(context)) masks.set(context, document.createElement('canvas'));
  const canvas = masks.get(context);
  if (canvas.width !== width) canvas.width = width;
  if (canvas.height !== height) canvas.height = height;
  const mask = canvas.getContext('2d');
  const center = reverse ? (extent + band) * (1 - progress) - band * progress : (extent + band) * progress - band * (1 - progress);
  const start = center - band, end = center + band;
  const ramp = horizontal ? mask.createLinearGradient(start, 0, end, 0) : mask.createLinearGradient(0, start, 0, end);
  ramp.addColorStop(0, reverse ? 'transparent' : '#000');
  ramp.addColorStop(1, reverse ? '#000' : 'transparent');
  mask.save();
  mask.drawImage(after, 0, 0, width, height);
  mask.globalCompositeOperation = 'destination-in';
  mask.fillStyle = ramp;
  mask.fillRect(0, 0, width, height);
  mask.restore();
  context.drawImage(canvas, 0, 0);
  mask.clearRect(0, 0, width, height);
}

export function paintTransition(ctx, before, after, id, options, elapsed) {
  const { width, height } = ctx.canvas;
  const draw = (frame, x = 0, y = 0) => ctx.drawImage(frame, x, y, width, height);
  if (id === 'cut' || elapsed >= 1) { draw(after); return; }
  if (elapsed <= 0) { draw(before); return; }
  const p = transitionProgress(elapsed, options.curve);
  const amount = (options.amount ?? 30) / 100;
  const direction = directions[options.direction] ?? directions.left;
  const scale = (frame, factor) => {
    const w = width * factor, h = height * factor;
    ctx.drawImage(frame, (width - w) / 2, (height - h) / 2, w, h);
  };
  ctx.save();
  switch (id) {
    case 'dip':
      draw(p < .5 ? before : after);
      ctx.globalAlpha = 1 - Math.abs(p * 2 - 1);
      ctx.fillStyle = options.color;
      ctx.fillRect(0, 0, width, height);
      break;
    case 'slide':
      draw(before);
      draw(after, -direction[0] * (1 - p) * width, -direction[1] * (1 - p) * height);
      break;
    case 'soft':
      draw(before);
      reveal(ctx, after, p, direction, amount);
      break;
    case 'zoom':
      draw(before);
      ctx.globalAlpha = p;
      scale(after, 1 + (1 - p) * amount * .35);
      break;
    case 'blur': {
      const bell = Math.sin(Math.PI * p);
      draw(before);
      ctx.filter = `blur(${Math.round(bell * amount * Math.min(width, height) / 40)}px)`;
      scale(before, 1 + bell * .06);
      ctx.globalAlpha = p;
      scale(after, 1 + bell * .06);
      break;
    }
    default:
      draw(before);
      ctx.globalAlpha = p;
      draw(after);
  }
  ctx.restore();
}
