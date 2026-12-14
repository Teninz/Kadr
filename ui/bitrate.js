import { kText, kFmt } from './i18n.js';
import { captureFps, enabledOutputs, MAX_VIDEO_RATE } from './recording-config.js';
import { audioSyncNotice } from './stream-config.js';

const roundTo = (value, interval) => Math.round(value / interval) * interval;

export const bitrateProfiles = {
  detail: { title: kText('Повышенная чёткость'), description: kText('Мелкий текст, быстрые движения и сложные сцены.'), multiplier: 1.42 },
  balance: { title: kText('Баланс'), description: kText('Повседневная запись с читаемыми деталями.'), multiplier: 1 },
  compact: { title: kText('Меньший файл'), description: kText('Интерфейс, презентации и сцены с умеренным движением.'), multiplier: 0.77 },
};

export function bitratePlan(video, recording, trackCounts, canvases) {
  const pixels = (video.outputWidth || video.width) * (video.outputHeight || video.height);
  const counts = trackCounts ?? enabledOutputs(recording).map(output =>
    output.audioMode === 'tracks' ? output.tracks.length : Number(output.audioMode !== 'off'));
  const limit = captureFps(video, counts.length, canvases ?? (trackCounts ? [] : enabledOutputs(recording)),recording);
  const pixelsPerSecond = pixels * limit;
  const cadence = limit <= 60 ? Math.max(0.64, limit / 30) : 2 * (limit / 60) ** 0.57;
  const baseline = Math.max(1000, pixels * 30 * cadence * 0.116 / 1000);
  const recommendations = Object.fromEntries(Object.entries(bitrateProfiles).map(([key, { multiplier }]) => [
    key, Math.min(MAX_VIDEO_RATE, roundTo(baseline * multiplier, baseline < 3000 ? 100 : 500)),
  ]));
  const suggestedVideo = recommendations[video.rateProfile] ?? recommendations.balance;
  const suggestedAudio = recording.channels === 1 ? 96 : 160;
  const videoRate = video.rateMode === 'manual' ? video.bitrate : suggestedVideo;
  const audioRate = recording.audioRateMode === 'manual' ? recording.audioRate : suggestedAudio;
  const totalTracks = counts.reduce((total, count) => total + count, 0);
  const total = videoRate * counts.length + audioRate * totalTracks;
  const notices = [];
  if (recording.audioRateMode === 'manual' && audioRate !== suggestedAudio) {
    notices.push({ level: 'load', text: audioSyncNotice(audioRate, suggestedAudio) });
  }
  if (recording.priority==='game' && limit===30 && video.fps>30) {
    notices.push({level:'info',text:kText('Игра · запись до 30 FPS')});
  } else if (limit < video.fps) {
    notices.push({ level: 'load', text: kFmt`Цель ${video.fps} FPS. При этом разрешении и числе файлов захват ограничен до ${limit} FPS. Рекомендации рассчитаны для ${limit} FPS.` });
  }
  if (video.rateMode === 'manual' && videoRate < recommendations.compact) {
    notices.push({ level: 'quality', text: kText('Для этого разрешения и FPS низкий битрейт может размывать текст и детали в движении.') });
  }
  if (totalTracks > 0 && recording.audioRateMode === 'manual' && audioRate < suggestedAudio * 0.8) {
    notices.push({ level: 'quality', text: kText('Низкий битрейт AAC на стереодорожку может ухудшать речь и музыку.') });
  }
  if (video.rateMode === 'manual' && videoRate > suggestedVideo * 1.75) {
    notices.push({ level: 'load', text: kText('Ручной битрейт значительно выше ориентира. Если система не успевает кодировать и писать данные, видео может пропускать кадры.') });
  }
  if (video.fps > 120) {
    notices.push({ level: 'info', text: kFmt`${video.fps} FPS — цель. Фактическая частота записи зависит от частоты источника, браузера, кодировщика и нагрузки.` });
  }
  if (total >= 65000 || (counts.length >= 4 && pixelsPerSecond >= 100_000_000)) {
    notices.push({ level: 'load', text: kText('Одновременные выходы создают высокую нагрузку. На длинной записи следите за фактическим FPS и предупреждениями.') });
  }
  return { recommendations, suggestedVideo, suggestedAudio, videoRate, audioRate, total, notices, limit };
}

