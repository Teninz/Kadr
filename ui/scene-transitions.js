import { kText } from './i18n.js';
export const groups = [
  ['basic', kText('Основные')], ['move', kText('Движение')], ['effects', kText('Оптика')],
];

export const effects = Object.fromEntries([
  ['cut', kText('Склейка'), 'basic', 0],
  ['fade', kText('Затухание'), 'basic', 300],
  ['dip', kText('Через цвет'), 'basic', 600, { color: '#101219' }],
  ['slide', kText('Наплыв'), 'move', 480, { direction: 'left' }],
  ['soft', kText('Мягкое раскрытие'), 'move', 560, { direction: 'left', amount: 24 }],
  ['zoom', kText('Приближение'), 'effects', 500, { amount: 30 }],
  ['blur', kText('Размытие'), 'effects', 520, { amount: 30 }],
].map(([id, label, group, duration, values]) => [id, { label, group, duration, values: values ?? {} }]));

const replacements = { push: 'slide', uncover: 'slide', doors: 'soft', wipe: 'soft', sweep: 'soft',
  'zoom-out': 'zoom', spin: 'zoom', flash: 'dip' };
export const curves = { smooth: kText('Плавная'), linear: kText('Равномерная'), in: kText('Ускорение'), out: kText('Замедление') };
export const directions = { left: kText('Влево'), right: kText('Вправо'), up: kText('Вверх'), down: kText('Вниз') };

const bounded = (value, fallback, min, max) => Number.isFinite(value) ? Math.min(max, Math.max(min, Math.round(value))) : fallback;

export function readEffect(id, raw) {
  const effect = effects[id];
  const result = { duration: effect.duration ? bounded(raw?.duration, effect.duration, 50, 5000) : 0,
    curve: Object.hasOwn(curves, raw?.curve) ? raw.curve : 'smooth' };
  for (const [key, value] of Object.entries(effect.values)) {
    if (key === 'color') result.color = typeof raw?.color === 'string' && /^#[a-f\d]{6}$/i.test(raw.color) ? raw.color : value;
    else if (key === 'direction') result.direction = Object.hasOwn(directions, raw?.direction) ? raw.direction : value;
    else result[key] = bounded(raw?.[key], value, 0, 100);
  }
  return result;
}

export function readTransitionSettings(raw) {
  const previous = raw?.transition;
  const transition = Object.hasOwn(effects, previous) ? previous : Object.hasOwn(replacements, previous) ? replacements[previous] : 'fade';
  const transitionProfiles = {};
  for (const id of Object.keys(effects)) {
    if (Object.hasOwn(raw?.transitionProfiles ?? {}, id)) transitionProfiles[id] = readEffect(id, raw.transitionProfiles[id]);
  }
  if (previous && previous !== transition && Object.hasOwn(raw?.transitionProfiles ?? {}, previous)) {
    transitionProfiles[transition] = readEffect(transition, raw.transitionProfiles[previous]);
  }
  transitionProfiles[transition] ??= readEffect(transition, { duration: raw?.duration, curve: 'linear' });
  return { transition, transitionProfiles };
}

export function transitionProgress(progress, curve) {
  const p = Math.max(0, Math.min(1, progress));
  if (curve === 'smooth') return p * p * (3 - 2 * p);
  if (curve === 'in') return p * p;
  if (curve === 'out') return p * (2 - p);
  return p;
}
