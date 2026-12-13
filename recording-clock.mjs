import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { devNull } from 'node:os';

const run = promisify(execFile);
const MINIMUM_TAKE_MS = 15_000;

async function measure(ffmpeg, stream, selector) {
  const { stdout } = await run(ffmpeg, [
    '-hide_banner', '-nostdin', '-loglevel', 'error', '-protocol_whitelist', 'file,pipe',
    '-i', stream.path, '-map', selector, '-c', 'copy', '-stats_period', '5', '-progress', 'pipe:1',
    '-f', 'null', devNull,
  ], { windowsHide: true, maxBuffer: 2 * 1024 * 1024 });
  const rows = [...stdout.matchAll(/^out_time_us=(\d+)\r?$/gm)];
  const micros = Number(rows.at(-1)?.[1]);
  return Number.isFinite(micros) && micros > 0 ? micros / 1000 : null;
}

export async function verifyRecordingClock(ffmpeg, video, audio, activeMs, fps, probe = measure) {
  const result = { corrected: [], warnings: [], tempos: audio.map(() => 1), tracks: [] };
  if (!Number.isFinite(activeMs) || activeMs < 1500) return result;
  // Completed fixed-rate encoders know their end timestamp. Avoid a second
  // sequential read of multi-GB video files just to find the last packet.
  const videoMs = video.durationMs ?? await probe(ffmpeg, video, '0:v:0').catch(() => null);
  if (!videoMs) {
    result.warnings.push('Не удалось измерить длительность видеопотока.');
    return result;
  }
  const videoDelta = videoMs + (video.offset ?? 0) - activeMs;
  result.videoDeltaMs = Math.round(videoDelta);
  // A short final GOP or a stalled renderer is not audio clock drift.
  // The allowable gap depends on frame cadence, never on session length.
  if (Math.abs(videoDelta) > Math.max(180, 3000 / fps)) {
    result.warnings.push('Длительность видео заметно отличается от времени записи. Проверьте конец файла.');
    return result;
  }
  if (activeMs < MINIMUM_TAKE_MS) return result;
  const tolerance = Math.max(70, 2000 / fps);
  for (const [index, stream] of audio.entries()) {
    const audioMs = await probe(ffmpeg, stream, '0:a:0').catch(() => null);
    if (!audioMs) {
      result.warnings.push(`Не удалось измерить длину аудиодорожки ${index + 1}.`);
      continue;
    }
    // All tracks share the same monotonic boundary, with pauses removed.
    // An early last video packet must not shorten every healthy audio track.
    const expected = activeMs - (stream.offset ?? 0);
    const delta = audioMs - expected;
    const tempo = audioMs / expected;
    result.tracks.push({ track: index + 1, driftMs: Math.round(delta) });
    if (Math.abs(delta) <= tolerance) continue;
    // Endpoints alone cannot distinguish a missing tail from continuous drift.
    // Never stretch several seconds of missing audio across a long take.
    const limit = Math.min(2500, Math.max(260, activeMs * 0.003));
    if (expected <= 0 || Math.abs(tempo - 1) > 0.005 || Math.abs(delta) > limit) {
      result.warnings.push(`Дорожка ${index + 1} расходится с видео на ${Math.round(Math.abs(delta))} мс. Проверьте этот файл.`);
      continue;
    }
    result.tempos[index] = tempo;
    result.corrected.push({ track: index + 1, driftMs: Math.round(delta) });
  }
  return result;
}
