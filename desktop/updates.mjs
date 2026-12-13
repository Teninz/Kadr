import { kText } from '../ui/i18n.js';
import { app, ipcMain, shell, dialog, net } from 'electron';
import { readFile, mkdir, rename, writeFile, unlink, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { checkRelease, downloadRelease, loadUI, repo, validated, verifyFile } from './update-core.mjs';

// A CDN may negotiate TLS differently with Chromium and Node. Both transports
// verify certificates and pass through the same URL, size and signature checks.
export async function fetchUpdate(url, options) {
  try { return await fetch(url,options); }
  catch (error) {
    if (options.signal?.aborted || !(error instanceof TypeError)) throw error;
    return net.fetch(url, {...options, credentials:'omit'});
  }
}

export async function initializeUpdates(root, resources, trusted, getWindow) {
  const installed = app.getVersion();
  const dir = join(root, 'Updates');
  const key = await readFile(new URL('./update.pub', import.meta.url));
  const runtime = (await readFile(join(resources, 'update-runtime.txt'), 'utf8').catch(() => '')).trim();
  const active = join(dir, 'active.json');
  const pending = join(dir, 'pending.json');
  const trial = join(dir, 'trial.json');
  let testing = false;
  let ui;
  if (app.isPackaged && runtime) {
    // A previous trial that never reported a successful start is not loaded again.
    await unlink(trial).catch(() => {});
    try {
      await rename(pending, trial);
      ui = await loadUI(dir, installed, runtime, key, 'trial.json');
      testing = Boolean(ui);
    } catch { /* No pending interface. */ }
    ui ??= await loadUI(dir, installed, runtime, key);
  }
  const version = ui?.version ?? installed;
  let controller, plan, path, restarting = false, started = false;
  const remove = file => unlink(file).catch(() => {});
  async function ready() {
    if (testing) {
      await rename(trial, active);
      testing = false;
    }
    const names = await readdir(dir).catch(() => []);
    for (const name of names) {
      if (/^[\da-f-]{36}\.part$/.test(name) ||
          /^Kadr-Setup-\d+\.\d+\.\d+-x64\.exe$/.test(name) && name !== 'Kadr-Setup-' + plan?.version + '-x64.exe' ||
          /^ui-\d+\.\d+\.\d+\.gz$/.test(name) && name !== 'ui-' + version + '.gz' && name !== 'ui-' + plan?.version + '.gz')
        await remove(join(dir,name));
    }
  }

  ipcMain.handle('kadr:updates', async (event, action) => {
    if (!trusted(event) || restarting) return {error:kText('Обновление недоступно.')};
    if (action === 'ready') {
      if (!started) {
        started = true;
        await ready().catch(() => {});
      }
      return {version, auto:app.isPackaged};
    }
    if (action === 'cancel') { controller?.abort(); return {}; }
    if (action === 'page') {
      await shell.openExternal(repo + '/releases/latest');
      return {};
    }
    if (controller) return {error:kText('Дождитесь окончания операции.')};
    const current = controller = new AbortController();
    try {
      if (action === 'check') {
        plan = null;
        path = null;
        plan = await checkRelease(fetchUpdate, version, runtime, key, AbortSignal.any([current.signal, AbortSignal.timeout(18000)]));
        return plan ? {version, next:plan.version, mode:plan.mode, size:plan.size} : {version};
      }
      if (!plan || !app.isPackaged) return {error:kText('Повторите проверку в установленном приложении.')};
      if (action === 'download') {
        const signal = AbortSignal.any([current.signal, AbortSignal.timeout(15 * 60 * 1000)]);
        path = await downloadRelease(fetchUpdate, plan, dir, signal, percent => {
          if (!event.sender.isDestroyed() && !signal.aborted) event.sender.send('kadr:update-progress', percent);
        });
        return {ready:true};
      }
      if (action === 'install' && path) {
        const manifest = validated(plan.envelope, key);
        await verifyFile(path, manifest[plan.mode]);
        current.signal.throwIfAborted();
        const win = getWindow();
        if (!win || win.isDestroyed()) throw Error(kText('Закройте приложение и повторите проверку.'));
        restarting = true;
        // The normal beforeunload handler still has the last word if capture started.
        win.close();
        return {};
      }
      return {error:kText('Сначала скачайте обновление.')};
    } catch (error) {
      if (current.signal.aborted) return {cancelled:true};
      if (error.name === 'TimeoutError') return {error:kText('Истекло время ожидания GitHub. Повторите попытку позже.')};
      if (error.code === 'ENOSPC') return {error:kText('Недостаточно места для обновления.')};
      if (error instanceof TypeError || error.name === 'SyntaxError' || error.code)
        return {error:kText('Не удалось получить или проверить обновление. Проверьте соединение с GitHub и повторите попытку.')};
      return {error:error.message};
    } finally { controller = undefined; }
  });
  return {
    version, files:ui?.files,
    blocked() { restarting = false; },
    async finish() {
      controller?.abort();
      if (!restarting) return;
      try {
        const manifest = validated(plan.envelope, key);
        await verifyFile(path, manifest[plan.mode]);
        if (plan.mode === 'ui') {
          await mkdir(dir,{recursive:true});
          await writeFile(pending + '.new', JSON.stringify(plan.envelope));
          await rename(pending + '.new', pending);
          app.relaunch();
        } else {
          await new Promise((resolve, reject) => {
            const child = spawn(path, ['--updated', '/S', '--force-run'], {cwd:dir, detached:true, stdio:'ignore'});
            child.once('error', reject);
            child.once('spawn', () => { child.unref(); resolve(); });
          });
        }
      } catch {
        dialog.showErrorBox(kText('КАДР · Обновление'), kText('Не удалось применить обновление. Откройте КАДР и повторите проверку.'));
      }
    },
  };
}
