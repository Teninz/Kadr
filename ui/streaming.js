import { kText } from './i18n.js';
import { prepareStream, recordingApi } from './recording.js';
import { GpuRecorder } from './gpu-recording.js';

const mimeType = 'video/webm;codecs=vp8,opus';

export class Streamer {
  phase = 'idle';
  stats = null;
  fps = 0;
  job = null;

  constructor(onChange, reportError) {
    this.onChange = onChange;
    this.reportError = reportError;
  }

  setPhase(phase) {
    this.phase = phase;
    this.onChange();
  }

  async start(settings, media, sources, render, attempt = 0, archiveSources, inputFrame, prime) {
    if (this.phase !== (attempt ? 'retrying' : 'idle')) return;
    this.retry = null;
    this.attempt = attempt;
    this.setPhase('connecting');
    const profile = settings.profile;
    const job = { render, nextFrame: 0, delay: profile.delay ?? 0, attempt, profile,
      restart: n => this.start(settings, media, sources, render, n, archiveSources,inputFrame,prime) };
    try {
      await media.audio();
      if (this.phase === 'stopping') return this.setPhase('idle');
      const canvas = document.createElement('canvas');
      canvas.width = profile.width;
      canvas.height = profile.height;
      job.context = canvas.getContext('2d', { alpha: false });
      render(job.context);
      if (profile.directAVC && MediaRecorder.isTypeSupported('audio/webm;codecs=opus')) {
        try {
          job.gpu=new GpuRecorder(profile,'cbr');
          await job.gpu.prepare([]);
          job.plan={canvas,inputFrame,render:()=>job.render(job.context)};
        } catch {
          job.gpu?.close();
          job.gpu=null;
        }
      }
      if (!job.gpu) {
        if (!MediaRecorder.isTypeSupported(mimeType)) throw Error(kText('Захват видео и звука для эфира недоступен в этой сборке.'));
        job.video = canvas.captureStream(0).getVideoTracks()[0];
      }
      // Reserve the live encoder first. Optional recording preparation
      // must not prevent a broadcast or consume the fallback's GPU slots.
      if (job.gpu && prime && this.phase!=='stopping') {
        try { await prime(); }
        catch (error) { console.warn('Recording preflight skipped:',error.message); }
      }
      if (this.phase==='stopping') throw Error(kText('Запуск отменён.'));
      job.mix = media.recordingMix(sources);
      job.mix.update();
      const recorder = job.gpu ?? new MediaRecorder(new MediaStream([job.video, job.mix.track]), { mimeType,
        videoBitsPerSecond: Math.min(35_000_000, Math.max(3_000_000, profile.bitrate * 1500)),
        audioBitsPerSecond: 192_000 });
      const { id } = await recordingApi('live/start', { json: {...settings,directAVC:Boolean(job.gpu)} });
      job.id = id;
      if (this.phase === 'stopping') throw Error(kText('Запуск отменён.'));
      job.capture = prepareStream(recorder, `live/${id}`, job.gpu?'h264':'vp8', error => {
        if (job === this.job && !job.stopping) void this.stop(error.message);
      }, {
        maxBuffered: job.delay ? 220 * 1024 * 1024 : 12 * 1024 * 1024, chunkSize: 2 * 1024 * 1024,
        delayMs: job.delay * 1000,
        backlogMessage: kText('Сеть или кодировщик не успевает принимать поток. Уменьшите параметры эфира.'),
      });
      if (job.gpu) {
        const audio = new MediaRecorder(new MediaStream([job.mix.track]), {
          mimeType:'audio/webm;codecs=opus', audioBitsPerSecond:192000,
        });
        job.audio=prepareStream(audio,'live/'+id+'/audio','opus',error=>{
          if(job===this.job && !job.stopping)void this.stop(error.message);
        },{delayMs:job.delay*1000});
        audio.start(320);
      }
      if (settings.provider === 'twitch' && settings.vod === true) {
        job.archive = media.recordingMix(archiveSources);
        job.archive.update();
        const audio = new MediaRecorder(new MediaStream([job.archive.track]), {
          mimeType: 'audio/webm;codecs=opus', audioBitsPerSecond: 192000,
        });
        job.secondary = prepareStream(audio, 'live/' + id + '/vod', 'opus', error => {
          if (job === this.job && !job.stopping) void this.stop(error.message);
        }, { delayMs: job.delay * 1000 });
        audio.start(320);
      }
      recorder.start(320);
      this.job = job;
      job.nextFrame=performance.now();
      this.fps = profile.fps;
      this.setPhase(job.delay ? 'buffering' : 'connecting');
      this.poll(job);
    } catch (error) {
      for (const stream of [job.capture, job.audio, job.secondary].filter(Boolean)) {
        stream.discard();
        if (stream.recorder.state !== 'inactive') stream.recorder.stop();
      }
      job.gpu?.close();
      job.archive?.dispose();
      if (job.id) await recordingApi(`live/${job.id}/stop`, { json: { abort: true } }).catch(() => {});
      job.video?.stop();
      job.mix?.dispose();
      const cancelled = this.phase === 'stopping';
      if (!cancelled && attempt && this.scheduleRetry(job, error.original || error.message)) return;
      this.setPhase('idle');
      if (!cancelled) this.reportError(error.message);
    }
  }

  scheduleRetry(job, reason) {
    if (!reason || job.cancelled || job.rejected || (!job.live && !job.attempt) || !(job.attempt < job.profile?.reconnect) ||
        /отклонил|(?:^|\s)ключ(?:а|ом)?(?:\s|[.,:]|$)|не поддерживает|недоступен в этой сборке/i.test(reason)) return false;
    const retry = this.retry = { attempt: job.attempt + 1, limit: job.profile.reconnect,
      reason: kText(reason), seconds: job.profile.retrySeconds };
    const until = performance.now() + retry.seconds * 1000;
    retry.timer = setInterval(() => {
      if (this.retry !== retry) return;
      retry.seconds = Math.ceil((until - performance.now()) / 1000);
      if (retry.seconds > 0) return this.onChange();
      clearInterval(retry.timer);
      void job.restart(retry.attempt);
    }, 250);
    this.setPhase('retrying');
    return true;
  }

  due(now) {
    return this.job && !this.job.stopping && now >= this.job.nextFrame - 1;
  }

  frame(now,input) {
    const job = this.job;
    const interval = 1000 / this.fps;
    job.nextFrame = job.nextFrame < now - interval ? now + interval : job.nextFrame + interval;
    if (job.gpu) job.gpu.capture(input ? {inputFrame:()=>input,canvas:job.context.canvas,
      render:()=>job.context.drawImage(input,0,0)} : job.plan,now);
    else job.render(job.context);
    job.mix.update();
    job.archive?.update();
    job.video?.requestFrame();
  }

  async poll(job) {
    try {
      const status = await recordingApi(`live/${job.id}`, { signal: AbortSignal.timeout(3000) });
      if (this.job !== job || job.stopping) return;
      job.missedPolls = 0;
      if (status.phase === 'failed' || status.phase === 'idle') {
        job.rejected = status.rejected;
        void this.stop(kText(status.error) || kText('Сервер закрыл трансляцию.'));
        return;
      }
      this.stats = status;
      if (status.phase === 'live') {
        job.live = true;
        // Brief, repeated drops must not reset the attempt budget.
        if (status.outMs >= 30000) job.attempt = this.attempt = 0;
      }
      this.setPhase(status.phase);
    } catch (error) {
      if (this.job !== job || job.stopping) return;
      // One missed local status report does not mean FFmpeg stopped publishing.
      // Encoder failures and failed data writes still take the immediate path.
      job.missedPolls = (job.missedPolls ?? 0) + 1;
      if (!job.live || job.missedPolls >= 3 || (error.status >= 400 && error.status < 500)) {
        void this.stop(error.message);
        return;
      }
      this.onChange();
    }
    job.timer = setTimeout(() => this.poll(job), 850);
  }

  async stop(failure = '', cancel = this.phase === 'buffering' || this.phase === 'connecting') {
    if (this.retry) {
      clearInterval(this.retry.timer);
      this.retry = null;
      this.attempt = 0;
      return this.setPhase('idle');
    }
    const job = this.job;
    if (!job && this.phase === 'connecting') return this.setPhase('stopping');
    if (job?.stopping && !failure) job.cancelled = true;
    if (!job || job.stopping) return;
    job.stopping = true;
    job.cancelled = !failure;
    job.draining = !failure && !cancel;
    clearTimeout(job.timer);
    this.setPhase('stopping');
    try {
      const streams = [job.capture, job.audio, job.secondary].filter(Boolean);
      for (const stream of streams) {
        if (failure || cancel) stream.discard();
        if (stream.recorder.state !== 'inactive') stream.recorder.stop();
      }
      if (!failure && !cancel) {
        let timer;
        const unfinished = await Promise.race([
          Promise.all(streams.map(stream => stream.done)).then(() => ''),
          new Promise(resolve => { timer = setTimeout(() => resolve(kText('Не удалось вовремя отправить последние кадры эфира.')), job.delay * 1000 + 3500); }),
        ]).finally(() => clearTimeout(timer));
        failure = streams.find(s => s.failure)?.failure.message || unfinished;
      }
      if (failure) for (const stream of streams) stream.discard();
      const result = await recordingApi(`live/${job.id}/stop`, { json: { abort: Boolean(failure) || cancel } });
      if (result.rejected) {
        job.rejected = true;
        if (failure && result.error) failure = kText(result.error);
      }
      if (!cancel) failure ||= result.error;
    } catch (error) { failure ||= error.message; }
    finally {
      job.video?.stop();
      job.mix.dispose();
      job.archive?.dispose();
      this.job = null;
      this.stats = null;
      this.fps = 0;
      if (!this.scheduleRetry(job, failure)) this.setPhase('idle');
    }
    if (failure && !this.retry) this.reportError(failure);
  }
}
