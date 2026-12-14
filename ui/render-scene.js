const radians = degrees => (degrees || 0) * Math.PI / 180;

export function sourceContains(source, x, y, width, height) {
  const dx = (x - source.x - source.w / 2) * width;
  const dy = (y - source.y - source.h / 2) * height;
  const angle = radians(source.rotation);
  const localX = dx * Math.cos(angle) + dy * Math.sin(angle);
  const localY = dy * Math.cos(angle) - dx * Math.sin(angle);
  return Math.abs(localX) <= source.w * width / 2 && Math.abs(localY) <= source.h * height / 2;
}

const noCrop = { left: 0, top: 0, right: 0, bottom: 0 };

function mediaBounds(node, crop) {
  const isCanvas = node?.tagName === 'CANVAS';
  const width = node?.displayWidth || node?.videoWidth || node?.naturalWidth || (isCanvas ? node.width : 0);
  const height = node?.displayHeight || node?.videoHeight || node?.naturalHeight || (isCanvas ? node.height : 0);
  if (!width || !height) return null;
  return { x: crop.left * width, y: crop.top * height,
    width: width * (1 - crop.left - crop.right), height: height * (1 - crop.top - crop.bottom) };
}

export function mediaAspect(source, node) {
  const bounds = mediaBounds(node, source.crop ?? noCrop);
  return bounds ? bounds.width / bounds.height : undefined;
}

export function renderScene(context, scene, resources, background, chatOverlay, base) {
  const canvas = context.canvas;
  if (base) context.drawImage(base,0,0);
  else if (background) {
    context.fillStyle = background;
    context.fillRect(0, 0, canvas.width, canvas.height);
  } else context.clearRect(0, 0, canvas.width, canvas.height);
  for (let index = scene.sources.length - 1; index >= 0; index--) {
    const source = scene.sources[index];
    if (!source.visible || ['microphone', 'system', 'application'].includes(source.type)) continue;
    const [x, y, width, height] = [source.x * canvas.width, source.y * canvas.height, source.w * canvas.width, source.h * canvas.height];
    const raw = source.type === 'chat' ? chatOverlay : resources.get(source.id)?.element;
    const native = source.obsVideo?.some(item => item.enabled) && globalThis.window?.kadrDesktop?.openObsFilters;
    const node = !native ? raw : filteredFrame(source,raw,ctx => {
      const plain = {type:source.type, color:source.color, text:source.text,textAlign:source.textAlign,
        size:source.size/source.h, x:0,y:0,w:1,h:1,visible:true};
      renderScene(ctx,{sources:[plain]},resources);
    });
    const crop = source.crop ?? noCrop;
    context.save();
    context.globalAlpha = source.opacity ?? 1;
    if ((source.brightness ?? 1) !== 1 || (source.contrast ?? 1) !== 1 || (source.saturation ?? 1) !== 1 ||
        source.hue || source.blur || source.grayscale || source.sepia || source.invert) {
      context.filter = `brightness(${source.brightness ?? 1}) contrast(${source.contrast ?? 1}) saturate(${source.saturation ?? 1}) hue-rotate(${source.hue ?? 0}deg) blur(${source.blur ?? 0}px) grayscale(${source.grayscale ?? 0}) sepia(${source.sepia ?? 0}) invert(${source.invert ?? 0})`;
    }
    context.translate(x + width / 2, y + height / 2);
    if (source.rotation) context.rotate(radians(source.rotation));
    if (source.flipX || source.flipY) context.scale(source.flipX ? -1 : 1, source.flipY ? -1 : 1);
    context.translate(-width / 2, -height / 2);

    if (!native && (source.type === 'color' || source.type === 'text')) {
      context.beginPath();
      context.rect(width * crop.left, height * crop.top, width * (1 - crop.left - crop.right), height * (1 - crop.top - crop.bottom));
      context.clip();
      context.fillStyle = source.color;
      if (source.type === 'color') context.fillRect(0, 0, width, height);
      else {
        const size = source.size * canvas.height / 1080;
        const align = source.textAlign ?? 'left';
        const anchor = align === 'center' ? width / 2 : align === 'right' ? width - 8 : 8;
        context.font = `600 ${size}px "Segoe UI", sans-serif`;
        context.textBaseline = 'top';
        context.textAlign = align;
        source.text.split('\n').forEach((line, row) => context.fillText(line, anchor, 8 + size * 1.2 * row, Math.max(1, width - 16)));
      }
    } else {
      const bounds = mediaBounds(node, crop);
      if (bounds && (!(node instanceof HTMLVideoElement) || node.readyState >= 2)) {
        const scale = Math.min(width / bounds.width, height / bounds.height);
        const outWidth = source.stretch ? width : scale * bounds.width;
        const outHeight = source.stretch ? height : scale * bounds.height;
        context.drawImage(source.key ? applyColorKey(node, source) : (batch?.live?.get(node) ?? node), bounds.x, bounds.y, bounds.width, bounds.height,
          (width - outWidth) / 2, (height - outHeight) / 2, outWidth, outHeight);
      }
    }
    context.restore();
  }
}
import { applyColorKey } from './video-key.js';
import { filteredFrame } from './obs-filter-runtime.js';
import { batch } from './render-batch.js';

