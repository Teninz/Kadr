import { kText, kFmt } from './i18n.js';
import { chatPlatform, readChatSettings } from './chat-routing.js';

export const streamEncoders = {
  auto: kText('Автоматически'),
  libx264: kText('x264 · процессор'),
  h264_nvenc: 'NVIDIA NVENC',
  h264_qsv: 'Intel Quick Sync',
  h264_amf: 'AMD AMF',
};
export const streamPresets = { fast: kText('Скорость'), balanced: kText('Баланс'), quality: kText('Качество') };
// Keep the catalog URL as the saved server ID so older profiles keep their region.
const twitchServer = (label, catalog, secure = `${catalog}.live-video.net`) => [
  label, `rtmps://${catalog}.live-video.net:443/app`, `rtmps://${secure}:443/app`,
];
export const streamPlatforms = {
  twitch: { label: 'Twitch', audio: 160, maxAudio: 160, maxHeight: 1080, cap: 6000, servers: [
    twitchServer(kText('Автовыбор Twitch'), 'ingest.global-contribute', 'live.twitch.tv'),
    twitchServer(kText('Франкфурт'), 'euc10.contribute', 'live-fra.twitch.tv'),
    twitchServer(kText('Стокгольм'), 'eun10.contribute', 'live-arn.twitch.tv'),
    twitchServer(kText('Париж'), 'euw30.contribute', 'live-cdg.twitch.tv'),
    twitchServer(kText('Ирландия'), 'euw10.contribute'),
    twitchServer(kText('Токио'), 'apn10.contribute', 'live-tyo.twitch.tv'),
    twitchServer(kText('Орегон'), 'usw20.contribute', 'live-pdx.twitch.tv'),
    twitchServer(kText('Вирджиния'), 'use10.contribute', 'live-iad.twitch.tv'),
  ] },
  youtube: { label: 'YouTube Live', audio: 128, maxHeight: 2160, cap: 51000, servers: [
    [kText('Основной · RTMPS'), 'rtmps://a.rtmps.youtube.com:443/live2'],
  ], manual: true },
  kick: { label: 'KICK', audio: 160, maxHeight: 1080, cap: 8000, servers: [], manual: true },
  rutube: { label: 'RUTUBE', audio: 160, maxHeight: 1080, cap: 10000, servers: [], manual: true },
  custom: { label: kText('Другой сервер RTMP(S)'), audio: 160, maxHeight: 2160, cap: 51000, servers: [], manual: true },
};
export const streamResolutions = [
  [426, 240], [640, 360], [768, 432], [854, 480], [960, 540], [1066, 600], [1152, 648],
  [1280, 720], [1366, 768], [1536, 864], [1600, 900], [1664, 936], [1920, 1080],
  [2048, 1152], [2304, 1296], [2560, 1440], [3200, 1800], [3840, 2160],
];
export const streamAudioRates = [96, 128, 160, 192, 256, 320];
export const streamFrameRates = [24, 25, 30, 50, 60];
export const validTwitchClientId = value => typeof value === 'string' && /^[a-zA-Z0-9]{15,80}$/.test(value);
const number = (value, fallback, min, max) => Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : fallback;

export function streamAddress(input) {
  if (typeof input !== 'string' || input.length > 500 || !/^rtmps?:\/\/[^\s]+$/i.test(input)) return '';
  try {
    const url = new URL(input);
    if (!url.hostname || url.username || url.password || url.search || url.hash || !/^\/[\w~.\/-]+$/.test(url.pathname)) return '';
    return `${url.protocol}//${url.host}${url.pathname.replace(/\/+$/, '')}`;
  } catch { return ''; }
}

export function readStreamProfile(provider, raw) {
  const platform = streamPlatforms[provider];
  const available = streamResolutions.filter(([, h]) => h <= platform.maxHeight);
  const resolution = available.find(([w, h]) => raw?.width === w && raw.height === h) ?? [1280, 720];
  const server = platform.servers.some(([, url]) => url === raw?.server) ? raw.server
    : platform.manual && raw?.server === 'manual' ? 'manual' : platform.servers[0]?.[1] ?? 'manual';
  return {
    server,
    address: platform.manual ? streamAddress(raw?.address) : '',
    encoder: Object.hasOwn(streamEncoders, raw?.encoder) ? raw.encoder : 'auto',
    directAVC: typeof raw?.directAVC==='boolean' ? raw.directAVC : !raw?.encoder || raw.encoder==='auto',
    preset: Object.hasOwn(streamPresets, raw?.preset) ? raw.preset : 'fast',
    width: resolution[0], height: resolution[1],
    fps: streamFrameRates.includes(raw?.fps) ? raw.fps : 30,
    bitrate: Math.round(number(raw?.bitrate, 4000, 500, platform.cap)),
    audioRate: streamAudioRates.includes(raw?.audioRate) && raw.audioRate <= (platform.maxAudio ?? 320) ? raw.audioRate : platform.audio,
    sampleRate: raw?.sampleRate === 44100 || (raw?.sampleRate === undefined && provider === 'youtube') ? 44100 : 48000,
    keyframe: [1, 2, 3, 4].includes(raw?.keyframe) && !['twitch', 'kick'].includes(provider) ? raw.keyframe : 2,
    upload: Math.round(number(raw?.upload, 0, 0, 10000) * 10) / 10,
    delay: Math.round(number(raw?.delay, 0, 0, 45)),
    reconnect: [0, 1, 3, 5, 10].includes(raw?.reconnect) ? raw.reconnect : 3,
    retrySeconds: [3, 5, 10, 15, 30].includes(raw?.retrySeconds) ? raw.retrySeconds : 5,
    chat: readChatSettings(chatPlatform(provider, raw?.address), raw?.chat),
    ...(provider === 'twitch' ? {
      transport: raw?.transport === 'rtmp' ? 'rtmp' : 'rtmps',
      auth: raw?.auth === 'account' ? 'account' : 'key',
      clientId: validTwitchClientId(raw?.clientId) ? raw.clientId : '',
    } : {}),
  };
}

export function readStreaming(raw) {
  const provider = Object.hasOwn(streamPlatforms, raw?.provider) ? raw.provider : 'twitch';
  return { provider, profiles: Object.fromEntries(Object.keys(streamPlatforms).map(id => [id, readStreamProfile(id, raw?.profiles?.[id])])) };
}

export function streamEndpoint(profile) {
  if (profile.transport) return twitchEndpoint(profile.server, profile.transport);
  return profile.server === 'manual' ? profile.address : profile.server;
}

export function canTestStreamNetwork(provider, profile) {
  if (provider === 'twitch') return true;
  const address = streamEndpoint(profile);
  return provider === 'custom' && streamAddress(address) &&
    ['127.0.0.1', '[::1]', 'localhost'].includes(new URL(address).hostname);
}

export function twitchEndpoint(server, transport) {
  const entry = streamPlatforms.twitch.servers.find(([, address]) => address === server);
  if (!entry) return '';
  if (transport === 'rtmps') return entry[2];
  const url = new URL(server);
  return `rtmp://${url.hostname}:1935${url.pathname}`;
}

export function audioSyncNotice(rate, suggested) {
  return rate === suggested ? '' : kFmt`Выбран AAC ${rate} кбит/с, ориентир — ${suggested} кбит/с. На длинной записи или эфире возможна рассинхронизация при перегрузке, потере кадров или сбое устройства. Проверьте синхронизацию в тестовом прогоне.`;
}

const recommendations = [
  { id: 'reserve', label: kText('Запас по сети'), description: kText('Меньше трафика и нагрузки на кодировщик.'),
    connection: .48, capacity: .48, fallback: 2100, limit: .57, detail: 1 },
  { id: 'balance', label: kText('Баланс'), description: kText('Средний битрейт с запасом на колебания сети.'),
    connection: .65, capacity: .63, fallback: 3800, limit: .79, detail: 1.13 },
  { id: 'quality', label: kText('Выше качество'), description: kText('Больше деталей или кадров в секунду.'),
    connection: .81, capacity: .76, fallback: 5100, limit: 1, detail: 1.28 },
];

export function recommendStreams(provider, profile, encoders, server) {
  const platform = streamPlatforms[provider];
  const usable = encoders.filter(entry => entry.available);
  const preferred = usable.find(entry => entry.id !== 'libx264' && entry.fps >= 45) ??
    [...usable].sort((a, b) => b.fps - a.fps)[0];
  const youtube = provider === 'youtube';
  const candidates = [
    [3840, 2160, 60, 50000], [3840, 2160, 30, 42000],
    [3200, 1800, 30, 31000], [2560, 1440, 60, 34000], [2560, 1440, 30, 21000],
    [1920, 1080, 60, youtube ? 12000 : 6000],
    [1920, 1080, 30, youtube ? 10000 : 4500],
    [1664, 936, 30, youtube ? 6800 : 4000],
    [1280, 720, 60, youtube ? 6000 : 4500],
    [1280, 720, 30, youtube ? 4000 : 3500],
    [960, 540, 30, 2100],
    [854, 480, 30, 1800],
    [640, 360, 30, 900],
    [426, 240, 24, 500],
  ];
  return recommendations.map(({ id, label, description, connection, capacity, fallback, limit, detail }) => {
    const budget = Math.min(Math.floor(platform.cap * limit / 100) * 100, profile.upload > 0
      ? Math.floor((profile.upload * connection * 1000 - platform.audio) / 100) * 100 : fallback);
    const candidate = candidates.find(([w, h, rate, kbps]) => h <= platform.maxHeight && kbps <= budget &&
      (preferred?.fps ?? 0) * 1280 * 720 * capacity >= rate * w * h);
    const [width, height, fps, minimum] = candidate ?? candidates.at(-1);
    const bitrate = candidate ? Math.min(budget, Math.round(minimum * detail / 100) * 100) : minimum;
    return { id, label, description, available: Boolean(candidate), profile: readStreamProfile(provider, {
      ...profile, server: server?.server ?? profile.server, transport: server?.transport ?? profile.transport,
      width, height, fps, bitrate, encoder: preferred?.id ?? 'auto', preset: 'fast',
      audioRate: platform.audio, sampleRate: youtube ? 44100 : 48000, keyframe: 2,
    }) };
  });
}
