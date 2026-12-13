import { kText } from './i18n.js';
export const fonts = { system: 'Segoe UI', modern: 'Trebuchet MS', classic: 'Georgia', mono: 'Consolas', clean: 'Arial' };
export const layouts = { feed: kText('Лента'), bar: kText('Акцент слева'), card: kText('Контур'), bubble: kText('Реплики'), plain: kText('Без фона') };
const panel = {
  panelSize: 13, spacing: 5, times: true, originalNames: true, panelTheme: 'system', zoom: 100,
  panelFont: 'system', panelLayout: 'feed', panelStack: false, panelRadius: 6, panelGap: 0,
  panelText: '#f9f7ff', panelName: '#d7c4ff', panelBackground: '#171924', panelAccent: '#ac99fc', panelCustom: false,
};
const overlay = {
  overlaySize: 26, overlayOpacity: 85, overlayCount: 12, names: true,
  text: '#f9f7ff', name: '#d7c4ff', background: '#171924', accent: '#ac99fc',
  layout: 'feed', font: 'system', radius: 9, padding: 3, gap: 5, stack: false, bold: false, shadow: false,
};
export const defaults = { panel, overlay };

const hex = (value, fallback) => typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value) ? value : fallback;
const ranges = {
  panelSize: [11,20], spacing: [0,12], zoom: [65,150], panelRadius: [0,20], panelGap: [0,16],
  overlaySize: [16,44], overlayOpacity: [0,100], overlayCount: [2,20], radius: [0,32], padding: [0,24], gap: [0,28],
};
export { ranges };

export function readAppearance(raw) {
  const style = { ...panel, ...overlay };
  if (raw?.rounded === false) style.radius = 0;
  for (const [key, fallback] of Object.entries(style)) {
    const value = raw?.[key];
    if (typeof value !== typeof fallback) continue;
    if (typeof fallback === 'boolean') style[key] = value;
    else if (typeof fallback === 'number' && Number.isFinite(value)) {
      const [min, max] = ranges[key];
      style[key] = Math.min(max, Math.max(min, Math.round(value)));
    } else if (typeof fallback === 'string') {
      if (fallback.startsWith('#')) style[key] = hex(value, fallback);
      else if (key === 'panelTheme') style[key] = ['dark', 'light'].includes(value) ? value : fallback;
      else if (Object.hasOwn(fallback === 'system' ? fonts : layouts, value)) style[key] = value;
    }
  }
  return style;
}

export function section(style, view) {
  const clean = readAppearance(style);
  return Object.fromEntries(Object.keys(defaults[view]).map(key => [key, clean[key]]));
}

function theme(label, background, text, name, accent, layout, font, extra = {}) {
  const style = { ...overlay, background, text, name, accent, layout, font, ...extra };
  return {
    label, overlay: style,
    panel: { ...panel, panelCustom: true, panelBackground: background, panelText: text, panelName: name,
      panelAccent: accent, panelLayout: layout, panelFont: font, originalNames: false, panelStack: style.stack,
      panelSize: Math.min(17, Math.floor(style.overlaySize / 2)), panelRadius: Math.round(style.radius / 2),
      panelGap: Math.round(style.gap / 2), spacing: Math.max(3, Math.round(style.padding / 2)) },
  };
}

export const themes = [
  { label: kText('Стандарт'), panel, overlay },
  { label: kText('Компактный'), panel: { ...panel, panelSize: 12, spacing: 2, times: false },
    overlay: { ...overlay, overlaySize: 22, overlayOpacity: 72, overlayCount: 14, gap: 2 } },
  theme(kText('Контраст'), '#101019', '#ffffff', '#ffdf87', '#ffc854', 'bar', 'clean', { overlaySize: 31, overlayOpacity: 94, overlayCount: 8, bold: true, radius: 0 }),
  theme(kText('Север'), '#112337', '#eef8ff', '#85e3ff', '#5bcaff', 'bar', 'system', { padding: 9, gap: 9, stack: true }),
  theme(kText('Лаванда'), '#261c40', '#faf3ff', '#e3b5ff', '#ad85ed', 'bubble', 'modern', { radius: 23, padding: 10, gap: 10 }),
  theme(kText('Неон'), '#11132c', '#f0efff', '#72f3e0', '#a28aff', 'card', 'modern', { radius: 14, padding: 7, gap: 10, stack: true }),
  theme(kText('Бумага'), '#fff6e6', '#30261f', '#924125', '#c87342', 'bar', 'classic', { radius: 0, padding: 10, gap: 4, overlayOpacity: 98 }),
  theme(kText('Терминал'), '#0d201e', '#e2fff7', '#70ffb3', '#3cba95', 'feed', 'mono', { radius: 0, gap: 1, overlaySize: 24 }),
  theme(kText('Сакура'), '#fff0f4', '#452339', '#9c2b64', '#dc75a4', 'bubble', 'system', { radius: 26, gap: 12, padding: 9, overlayOpacity: 97 }),
  theme(kText('Пульс'), '#301526', '#fff0ea', '#ffbc8f', '#ff656e', 'card', 'clean', { bold: true, radius: 3, gap: 8, padding: 9 }),
  theme(kText('Субтитры'), '#171924', '#ffffff', '#ffdf74', '#ffdf74', 'plain', 'clean', { bold: true, shadow: true, overlaySize: 30, gap: 7 }),
  theme(kText('Лёд'), '#f0f7ff', '#122640', '#2454a0', '#83afdd', 'card', 'system', { padding: 8, radius: 12, gap: 9, overlayOpacity: 97 }),
];

export function readLibrary(raw) {
  const saved = [];
  if (Array.isArray(raw)) for (const item of raw) {
    if (!['panel','overlay'].includes(item?.view) || typeof item.label !== 'string') continue;
    const label = item.label.trim().slice(0, 40);
    if (!label || saved.some(entry => entry.view === item.view && entry.label === label)) continue;
    saved.push({ label, view: item.view, style: section(item.style, item.view) });
    if (saved.length === 100) break;
  }
  return saved;
}
