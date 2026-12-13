const twitchHosts = ['twitch.tv', 'www.twitch.tv', 'm.twitch.tv'];
const youtubeHosts = ['youtube.com', 'www.youtube.com', 'm.youtube.com', 'music.youtube.com', 'youtu.be'];
const kickHosts = ['kick.com', 'www.kick.com'];
const videoId = /^[A-Za-z0-9_-]{11}$/;

function publicUrl(value) {
  try {
    const address = new URL(value);
    return address.protocol === 'https:' && !address.username && !address.password && !address.port ? address : null;
  } catch { return null; }
}

function customUrl(value) {
  const https = publicUrl(value);
  if (https) return https;
  try {
    const url = new URL(value);
    if (url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) &&
        !url.username && !url.password) return url;
  } catch {}
  return null;
}

export function chatTarget(platform, value) {
  const text = typeof value === 'string' ? value.trim() : '';
  const input = /^(?:www\.)?(?:twitch\.tv|kick\.com|youtube\.com|youtu\.be)\//i.test(text) ? `https://${text}` : text;
  if (!input || input.length > 2000) return null;
  const url = publicUrl(input);
  const paths = url?.pathname.split('/').filter(Boolean) ?? [];
  if (platform === 'twitch' || platform === 'kick') {
    const allowed = platform === 'twitch' ? twitchHosts : kickHosts;
    if (url && !allowed.includes(url.hostname)) return null;
    const name = (url ? paths[paths[0] === 'popout' ? 1 : 0] : input.replace(/^@/, ''))?.toLowerCase();
    const valid = platform === 'twitch' ? /^[a-z0-9_]{1,40}$/ : /^[a-z0-9_][a-z0-9_-]{0,39}$/;
    if (!name || !valid.test(name)) return null;
    const host = platform === 'twitch' ? 'www.twitch.tv' : 'kick.com';
    return { type: 'channel', id: name, url: `https://${host}/popout/${name}/chat` };
  }
  if (platform === 'youtube') {
    if (url && !youtubeHosts.includes(url.hostname)) return null;
    const id = !url ? input : url.searchParams.get('v') ??
      (url.hostname === 'youtu.be' ? paths[0] : paths[0] === 'live' ? paths[1] : '');
    if (videoId.test(id ?? '')) return { type: 'video', id, url: `https://www.youtube.com/live_chat?v=${id}&is_popout=1` };
    const handle = (url && paths[0]?.startsWith('@') ? decode(paths[0]) : input).normalize();
    const channel = url && paths[0] === 'channel' ? paths[1] : input;
    if (/^@[\p{L}\p{N}_.-]{2,50}$/u.test(handle)) {
      return { type: 'youtube-channel', id: handle, url: `https://www.youtube.com/${encodeURI(handle)}/live` };
    }
    if (/^UC[\w-]{22}$/.test(channel ?? '')) {
      return { type: 'youtube-channel', id: channel, url: `https://www.youtube.com/channel/${channel}/live` };
    }
    return null;
  }
  const address = customUrl(input);
  return address ? { type: 'url', id: address.hostname, url: address.href } : null;
}

function decode(value) {
  try { return decodeURIComponent(value); } catch { return ''; }
}

export function readChatSettings(provider, raw) {
  const target = typeof raw?.target === 'string' && chatTarget(provider, raw.target) ? raw.target.trim() : '';
  return { target, auto: raw?.auto !== false, view: raw?.view === 'platform' ? 'platform' : 'native' };
}

export function chatPlatform(provider, address) {
  if (provider !== 'custom' || !address) return provider;
  try {
    const { hostname } = new URL(address);
    if (/(?:^|\.)(?:twitch\.tv|live-video\.net)$/.test(hostname)) return 'twitch';
    if (/(?:^|\.)youtube\.com$/.test(hostname)) return 'youtube';
    if (/(?:^|\.)(?:kick\.com|kickcdn\.com)$/.test(hostname)) return 'kick';
    if (/(?:^|\.)rutube\.ru$/.test(hostname)) return 'rutube';
  } catch {}
  return provider;
}

export function youtubeLiveVideo(finalUrl, html) {
  const actual = chatTarget('youtube', finalUrl);
  if (actual?.type === 'video') return actual;
  for (const tag of html.match(/<link\b[^>]*>/gi) ?? []) {
    if (!/\brel=["']canonical["']/i.test(tag)) continue;
    const source = /\bhref=["']([^"']+)["']/i.exec(tag)?.[1];
    const canonical = chatTarget('youtube', source);
    if (canonical?.type === 'video') return canonical;
  }
  return null;
}
