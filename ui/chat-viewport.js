// The platform page is an independent native surface above the renderer.
// Prefer moving the menu slightly to avoid reflowing a live conversation.
export function menuLeft(left, top, width, height, chat, viewportWidth) {
  if (!chat || top >= chat.bottom || top + height <= chat.top ||
      left >= chat.right || left + width <= chat.left) return left;
  const options = [Math.floor(chat.left - width - 5), Math.ceil(chat.right + 5)]
    .filter(x => x >= 4 && x + width <= viewportWidth - 4)
    .sort((a,b) => Math.abs(left - a) - Math.abs(left - b));
  const nearest = options[0];
  if (nearest === undefined || (Math.abs(nearest - left) > 180 && chat.bottom - top - height > 140)) return left;
  return nearest;
}

export function chatViewport(rect, viewport, width, height, menu) {
  if (!rect || !viewport) return null;
  const x = Math.max(rect.left, viewport.left, 0);
  const y = Math.max(rect.top, viewport.top, 0);
  const right = Math.min(rect.right, viewport.right, width);
  const bottom = Math.min(rect.bottom, viewport.bottom, height);
  const w = right - x, h = bottom - y;
  if (w < 20 || h < 20) return null;
  if (!menu || menu.left >= right || menu.right <= x || menu.top >= bottom || menu.bottom <= y) {
    return { x, y, width: w, height: h };
  }
  // Keep the largest usable part live when a menu cannot fit alongside it.
  return [
    { x, y: menu.bottom + 2, width: w, height: bottom - menu.bottom - 2 },
    { x, y, width: w, height: menu.top - y - 2 },
    { x, y, width: menu.left - x - 2, height: h },
    { x: menu.right + 2, y, width: right - menu.right - 2, height: h },
  ].filter(box => box.width >= 20 && box.height >= 20)
    .sort((a,b) => b.width*b.height - a.width*a.height)[0] ?? null;
}
