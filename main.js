'use strict';
const { app, BrowserWindow, ipcMain, dialog, shell, session } = require('electron');
const fs = require('fs');
const fsp = require('fs/promises');
const path = require('path');
const core = require('./core');

const ALLOWED_EXTERNAL = new Set([
  'https://github.com/ARJ-CODEX',
  'https://arj-apps.pages.dev',
  'https://arj-donate.pages.dev',
]);
let win = null;
let quitting = false;
let activeRun = null; // { cancelled: boolean }

if (!app.requestSingleInstanceLock()) app.quit();
app.on('second-instance', () => {
  if (win) { if (win.isMinimized()) win.restore(); win.focus(); }
});

/* ---------- persistent state (settings, custom presets, history) ---------- */
function stateFile() { return path.join(app.getPath('userData'), 'state.json'); }
let state = { settings: core.normalizeSettings(null), presets: [], history: [] };
async function loadState() {
  try {
    const raw = await fsp.readFile(stateFile(), 'utf8');
    const parsed = JSON.parse(raw);
    state = {
      settings: core.normalizeSettings(parsed.settings),
      presets: Array.isArray(parsed.presets) ? parsed.presets.filter(p => p && !p.builtin) : [],
      history: core.normalizeHistory(parsed.history),
    };
  } catch (e) {
    if (e && e.code !== 'ENOENT') {
      // Corrupt state must never crash the app; keep a copy and start clean.
      try { await fsp.rename(stateFile(), stateFile() + '.corrupt-' + Date.now()); } catch {}
    }
    state = { settings: core.normalizeSettings(null), presets: [], history: [] };
  }
}
let saveChain = Promise.resolve();
function saveState() {
  const job = saveChain.then(async () => {
    const file = stateFile();
    await fsp.mkdir(path.dirname(file), { recursive: true });
    const tmp = file + '.tmp-' + process.pid;
    await fsp.writeFile(tmp, JSON.stringify(state, null, 2), 'utf8');
    await fsp.rename(tmp, file);
  });
  // Keep the chain usable after a failure, but report this save's failure
  // to its caller instead of claiming success.
  saveChain = job.catch(() => {});
  return job;
}
function publicState() {
  return {
    settings: state.settings,
    presets: core.normalizePresets(state.presets),
    history: state.history,
    formats: { targets: core.TARGETS, all: core.ALL_FORMATS },
  };
}

/* ---------- path safety ---------- */
function isForbiddenSystemPath(p) {
  return /^\/(proc|sys|dev)(\/|$)/.test(p);
}
async function resolveInputFile(p) {
  if (typeof p !== 'string' || !path.isAbsolute(p)) throw new Error('Choose a file first.');
  let real;
  try { real = await fsp.realpath(p); } catch { throw new Error('That file could not be read.'); }
  if (isForbiddenSystemPath(real)) throw new Error('Files under /proc, /sys and /dev cannot be used here.');
  const st = await fsp.stat(real).catch(() => null);
  if (!st || !st.isFile()) throw new Error('That path is not a regular file.');
  if (st.size === 0) throw new Error('That file is empty.');
  if (st.size > core.CAPS.maxFileBytes) throw new Error('That file is too large (limit 100 MB).');
  const ext = core.normalizeExt(real);
  if (!core.isSupported(ext)) throw new Error(`Unsupported format: .${ext || '(none)'}.`);
  return { path: real, name: path.basename(real), size: st.size, ext };
}
async function resolveOutputDir(dir, fallbackDir) {
  const chosen = dir || fallbackDir;
  if (typeof chosen !== 'string' || !path.isAbsolute(chosen)) throw new Error('Choose an output folder first.');
  let real;
  try { real = await fsp.realpath(chosen); } catch { throw new Error('Output folder could not be found.'); }
  if (isForbiddenSystemPath(real)) throw new Error('That output folder cannot be used.');
  const st = await fsp.stat(real).catch(() => null);
  if (!st || !st.isDirectory()) throw new Error('Output folder is not a folder.');
  return real;
}
function sendProgress(data) {
  if (win && !win.isDestroyed()) win.webContents.send('convert:progress', data);
}
async function recordHistory(entry) {
  state.history = core.normalizeHistory([entry, ...state.history]);
  await saveState().catch(() => {});
}

/* ---------- conversion run ---------- */
async function convertOne(item, options, protectedPaths) {
  const input = await resolveInputFile(item.path);
  const target = item.target === 'extract' ? 'extract' : core.normalizeExt(item.target);
  core.assertConversion(input.ext, target);
  const outDir = await resolveOutputDir(options.outputDir, path.dirname(input.path));
  const buf = await fsp.readFile(input.path);
  if (target === 'extract') {
    const stem = core.sanitizeBaseName(input.name.replace(/\.[^.]+$/, ''));
    const plan = await core.planOutput(outDir, stem, options.overwrite, protectedPaths);
    if (plan.skipped) return { skipped: true, output: plan.path, bytesIn: input.size, bytesOut: 0 };
    core.inspectZip(buf); // corrupt archives must not leave a folder behind
    const existedBefore = plan.existed;
    if (existedBefore) {
      const st = await fsp.lstat(plan.path).catch(() => null);
      if (!st || st.isSymbolicLink() || !st.isDirectory()) {
        throw new Error('A file or link with the extraction folder name already exists.');
      }
    }
    // Non-recursive: if the folder appeared since planning, fail instead
    // of extracting into (or later deleting) someone else's folder.
    if (!existedBefore) await fsp.mkdir(plan.path);
    let written;
    try {
      written = await core.extractZip(buf, plan.path, {
        overwrite: options.overwrite === 'overwrite', protectedPaths });
    } catch (e) {
      if (!existedBefore) await fsp.rm(plan.path, { recursive: true, force: true }).catch(() => {});
      throw e;
    }
    let bytesOut = 0;
    for (const rel of written) {
      const st = await fsp.stat(path.join(plan.path, rel)).catch(() => null);
      if (st) bytesOut += st.size;
    }
    return { skipped: false, output: plan.path, bytesIn: input.size, bytesOut,
      written: written.map(rel => path.join(plan.path, rel)),
      message: `Extracted ${written.length} file${written.length === 1 ? '' : 's'}.` +
        (plan.protectedRename ? ' Saved in a new folder so no queued file was overwritten.' : '') };
  }
  const wanted = core.outputFileName(input.name, target);
  const plan = await core.planOutput(outDir, wanted, options.overwrite, protectedPaths);
  if (plan.skipped) return { skipped: true, output: plan.path, bytesIn: input.size, bytesOut: 0 };
  const data = await core.convertBuffer(buf, input.name, target, options);
  await core.writeAtomic(plan.path, data,
    { overwriteExisting: options.overwrite === 'overwrite' && plan.existed });
  // Read-back verification: the written file must exist with the right size.
  const st = await fsp.stat(plan.path);
  if (st.size !== data.length) throw new Error('Written output could not be verified.');
  return { skipped: false, output: plan.path, bytesIn: input.size, bytesOut: data.length,
    message: plan.protectedRename
      ? 'Done. Saved under a new name so no queued file was overwritten.' : undefined };
}

function registerIpc() {
  ipcMain.handle('state:get', () => publicState());
  ipcMain.handle('settings:save', async (_e, settings) => {
    state.settings = core.normalizeSettings(settings);
    await saveState();
    return publicState();
  });
  ipcMain.handle('presets:save', async (_e, presets) => {
    const normalized = core.normalizePresets(Array.isArray(presets) ? presets : []);
    state.presets = normalized.filter(p => !p.builtin);
    await saveState();
    return publicState();
  });
  ipcMain.handle('history:clear', async () => {
    state.history = [];
    await saveState();
    return publicState();
  });
  ipcMain.handle('files:pick', async () => {
    const result = await dialog.showOpenDialog(win, {
      title: 'Add files to convert',
      properties: ['openFile', 'multiSelections'],
      filters: [
        { name: 'Supported files', extensions: ['png', 'jpg', 'jpeg', 'webp', 'md', 'markdown', 'txt', 'html', 'htm', 'json', 'csv', 'zip'] },
        { name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'webp'] },
        { name: 'Text and data', extensions: ['md', 'markdown', 'txt', 'html', 'htm', 'json', 'csv'] },
        { name: 'Archives', extensions: ['zip'] },
      ],
    });
    if (result.canceled) return [];
    const out = [];
    if (result.filePaths.length > core.CAPS.maxQueueItems) {
      out.push({ path: '', name: 'Queue limit',
        error: `Only the first ${core.CAPS.maxQueueItems} files were added.` });
    }
    for (const p of result.filePaths.slice(0, core.CAPS.maxQueueItems)) {
      try { out.push(await resolveInputFile(p)); }
      catch (e) { out.push({ path: p, name: path.basename(p), error: e.message }); }
    }
    return out;
  });
  ipcMain.handle('files:stat', async (_e, paths) => {
    if (!Array.isArray(paths)) throw new Error('No files were provided.');
    const out = [];
    if (paths.length > core.CAPS.maxQueueItems) {
      out.push({ path: '', name: 'Queue limit',
        error: `Only the first ${core.CAPS.maxQueueItems} files were added.` });
    }
    for (const p of paths.slice(0, core.CAPS.maxQueueItems)) {
      try { out.push(await resolveInputFile(p)); }
      catch (e) { out.push({ path: String(p), name: path.basename(String(p)), error: e.message }); }
    }
    return out;
  });
  ipcMain.handle('dir:pick', async () => {
    const result = await dialog.showOpenDialog(win, {
      title: 'Choose output folder', properties: ['openDirectory', 'createDirectory'],
    });
    return result.canceled ? '' : result.filePaths[0];
  });
  ipcMain.handle('convert:cancel', () => {
    if (activeRun) activeRun.cancelled = true;
    return { cancelling: !!activeRun };
  });
  ipcMain.handle('convert:run', async (_e, payload) => {
    if (activeRun) throw new Error('A conversion is already running.');
    const items = payload && Array.isArray(payload.items) ? payload.items : [];
    if (!items.length) throw new Error('Add at least one file first.');
    if (items.length > core.CAPS.maxQueueItems) throw new Error(`Queue is limited to ${core.CAPS.maxQueueItems} files.`);
    // Only normalized settings reach the converters; raw payload fields
    // (overwrite policy, delimiter, output folder) are never trusted.
    const options = core.normalizeSettings(payload.options || state.settings);
    const run = { cancelled: false };
    activeRun = run;
    const results = [];
    // Every queued source is protected for the whole run: an earlier
    // item's output must never destroy a later item's input, under any
    // overwrite policy. Outputs produced by this run join the set, so a
    // later item cannot destroy an earlier item's result either.
    const protectedPaths = new Set();
    for (const item of items) {
      if (item && typeof item.path === 'string' && item.path) {
        protectedPaths.add(path.resolve(item.path));
        const real = await fsp.realpath(item.path).catch(() => null);
        if (real) protectedPaths.add(real);
      }
    }
    try {
      for (let i = 0; i < items.length; i++) {
        const item = items[i];
        if (run.cancelled) {
          sendProgress({ index: i, status: 'cancelled', message: 'Cancelled.' });
          results.push({ index: i, status: 'cancelled' });
          continue;
        }
        sendProgress({ index: i, status: 'running', message: 'Converting…' });
        try {
          if (!item || typeof item.path !== 'string') throw new Error('That queue item is invalid.');
          const r = await convertOne(item, options, protectedPaths);
          if (!r.skipped) {
            protectedPaths.add(r.output);
            for (const writtenPath of r.written || []) protectedPaths.add(writtenPath);
          }
          const status = r.skipped ? 'skipped' : 'done';
          const message = r.skipped ? 'Skipped: output already exists.' : (r.message || 'Done.');
          sendProgress({ index: i, status, message, output: r.output });
          results.push({ index: i, status, output: r.output });
          await recordHistory({
            name: path.basename(String(item.path || '')), from: core.normalizeExt(item.path),
            to: item.target, ok: !r.skipped, message, output: r.output,
            at: Date.now(), bytesIn: r.bytesIn, bytesOut: r.bytesOut,
          });
        } catch (e) {
          const message = e && e.message ? e.message : 'Conversion failed.';
          sendProgress({ index: i, status: 'failed', message });
          results.push({ index: i, status: 'failed', message });
          await recordHistory({
            name: path.basename(String((item && item.path) || '')), from: core.normalizeExt(item && item.path),
            to: item && item.target, ok: false, message, output: '',
            at: Date.now(), bytesIn: 0, bytesOut: 0,
          }).catch(() => {});
        }
      }
    } finally {
      if (activeRun === run) activeRun = null;
    }
    return { results, history: state.history };
  });
  ipcMain.handle('convert:zipAll', async (_e, payload) => {
    if (activeRun) throw new Error('A conversion is already running.');
    const paths = payload && Array.isArray(payload.paths) ? payload.paths : [];
    if (!paths.length) throw new Error('Add at least one file first.');
    if (paths.length > core.CAPS.maxQueueItems) throw new Error(`Queue is limited to ${core.CAPS.maxQueueItems} files.`);
    const options = core.normalizeSettings(payload.options || state.settings);
    const run = { cancelled: false };
    activeRun = run;
    try {
      const inputs = [];
      let bytesIn = 0;
      for (const p of paths) {
        if (run.cancelled) throw new Error('Cancelled.');
        const input = await resolveInputFile(p);
        bytesIn += input.size;
        if (bytesIn > core.CAPS.maxZipUncompressedBytes) {
          throw new Error('Archive content is too large.');
        }
        inputs.push(input);
      }
      const entries = [];
      for (const input of inputs) {
        if (run.cancelled) throw new Error('Cancelled.');
        entries.push({ name: input.name, data: await fsp.readFile(input.path) });
      }
      const outDir = await resolveOutputDir(options.outputDir, path.dirname(entries.length ? await fsp.realpath(paths[0]) : app.getPath('home')));
      const wanted = core.sanitizeBaseName(payload.name || 'arjo-convert-archive') + '.zip';
      const plan = await core.planOutput(outDir, wanted, options.overwrite,
        inputs.map(input => input.path));
      if (plan.skipped) return { skipped: true, output: plan.path };
      const data = core.createZipBuffer(entries);
      await core.writeAtomic(plan.path, data,
    { overwriteExisting: options.overwrite === 'overwrite' && plan.existed });
      await recordHistory({ name: wanted, from: 'zip', to: 'zip', ok: true,
        message: `Archived ${entries.length} files into one ZIP.`, output: plan.path,
        at: Date.now(), bytesIn, bytesOut: data.length });
      return { skipped: false, output: plan.path, count: entries.length };
    } finally {
      if (activeRun === run) activeRun = null;
    }
  });
  ipcMain.handle('shell:openExternal', async (_e, url) => {
    if (!ALLOWED_EXTERNAL.has(url)) throw new Error('That link cannot be opened.');
    await shell.openExternal(url);
    return true;
  });
}

/* ---------- window ---------- */
function createWindow() {
  win = new BrowserWindow({
    width: 1120, height: 760, minWidth: 640, minHeight: 520,
    backgroundColor: '#0b0b0f',
    title: 'ARJO Convert',
    icon: path.join(__dirname, 'icon-512.png'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true, nodeIntegration: false, sandbox: true,
    },
  });
  win.removeMenu();
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (ALLOWED_EXTERNAL.has(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  const ownPage = require('url').pathToFileURL(path.join(__dirname, 'index.html')).href;
  win.webContents.on('will-navigate', (e, url) => {
    if (url !== ownPage) e.preventDefault();
  });
  win.on('close', async (e) => {
    if (quitting || process.env.ARJO_CONVERT_SMOKE === '1') return;
    e.preventDefault();
    const detail = activeRun
      ? 'A conversion is running. Exit anyway? Finished files stay saved; the current file may not complete.'
      : 'Exit ARJO Convert?';
    const { response } = await dialog.showMessageBox(win, {
      type: 'question', buttons: ['Stay', 'Exit'], defaultId: 0, cancelId: 0,
      title: 'ARJO Convert', message: detail,
    });
    if (response === 1) {
      quitting = true;
      if (activeRun) activeRun.cancelled = true;
      win.close();
    }
  });
  win.on('closed', () => { win = null; });
  win.loadFile(path.join(__dirname, 'index.html'));
  return win;
}

app.whenReady().then(async () => {
  session.defaultSession.setPermissionRequestHandler((_wc, _perm, cb) => cb(false));
  session.defaultSession.webRequest.onHeadersReceived((details, cb) => {
    cb({ responseHeaders: { ...details.responseHeaders,
      'Content-Security-Policy': ["default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'"] } });
  });
  await loadState();
  registerIpc();
  createWindow();
  if (process.env.ARJO_CONVERT_SMOKE === '1') runSmoke();
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });

/* Headless smoke + overflow audit, only when explicitly requested. */
async function runSmoke() {
  const delay = ms => new Promise(r => setTimeout(r, ms));
  try {
    await new Promise(r => win.webContents.once('did-finish-load', r));
    await delay(400);
    // End-to-end: real IPC conversion of text, data and image fixtures.
    const e2eDir = await fsp.mkdtemp(path.join(require('os').tmpdir(), 'arjo-convert-e2e-'));
    const sharp = require('sharp');
    const png = await sharp({ create: { width: 32, height: 24, channels: 4,
      background: { r: 200, g: 30, b: 60, alpha: 1 } } }).png().toBuffer();
    await fsp.writeFile(path.join(e2eDir, 'notes.md'), '# Title\n\n**Bold** text.\n');
    await fsp.writeFile(path.join(e2eDir, 'data.csv'), 'a,b\n1,"x,y"\n');
    await fsp.writeFile(path.join(e2eDir, 'pic.png'), png);
    await fsp.writeFile(path.join(e2eDir, 'bad.json'), '{broken');
    const e2e = await win.webContents.executeJavaScript(`window.arjoConvert.run({
      items: [
        { path: ${JSON.stringify(path.join(e2eDir, 'notes.md'))}, target: 'html' },
        { path: ${JSON.stringify(path.join(e2eDir, 'data.csv'))}, target: 'json' },
        { path: ${JSON.stringify(path.join(e2eDir, 'pic.png'))}, target: 'webp' },
        { path: ${JSON.stringify(path.join(e2eDir, 'bad.json'))}, target: 'csv' },
      ],
      options: { quality: 80, width: 0, height: 0, overwrite: 'rename',
        delimiter: 'auto', inferTypes: false, outputDir: ${JSON.stringify(e2eDir)} },
    }).then(r => r.results.map(x => x.status))`);
    const e2eFiles = await fsp.readdir(e2eDir);
    const e2eOk = JSON.stringify(e2e) === JSON.stringify(['done', 'done', 'done', 'failed']) &&
      e2eFiles.includes('notes.html') && e2eFiles.includes('data.json') &&
      e2eFiles.includes('pic.webp') && !e2eFiles.includes('bad.csv');
    console.log('E2E_JSON ' + JSON.stringify({ statuses: e2e, files: e2eFiles.sort(), ok: e2eOk }));
    if (!e2eOk) { app.exit(4); return; }
    // Queued-source protection: chain.txt -> md would land on the queued
    // chain.md; with overwrite it must rename instead of destroying it,
    // and chain.md must then convert from its original content. The
    // whole-queue ZIP must likewise not overwrite a queued bundle.zip.
    await fsp.writeFile(path.join(e2eDir, 'chain.txt'), 'From text file.\n');
    await fsp.writeFile(path.join(e2eDir, 'chain.md'), '# Original MD\n');
    const bundleBefore = core.createZipBuffer([{ name: 'inside.txt', data: Buffer.from('inside') }]);
    await fsp.writeFile(path.join(e2eDir, 'bundle.zip'), bundleBefore);
    const chain = await win.webContents.executeJavaScript(`window.arjoConvert.run({
      items: [
        { path: ${JSON.stringify(path.join(e2eDir, 'chain.txt'))}, target: 'md' },
        { path: ${JSON.stringify(path.join(e2eDir, 'chain.md'))}, target: 'html' },
      ],
      options: { quality: 80, width: 0, height: 0, overwrite: 'overwrite',
        delimiter: 'auto', inferTypes: false, outputDir: ${JSON.stringify(e2eDir)} },
    }).then(r => r.results.map(x => x.status))`);
    const zipAll = await win.webContents.executeJavaScript(`window.arjoConvert.zipAll({
      paths: [${JSON.stringify(path.join(e2eDir, 'bundle.zip'))},
        ${JSON.stringify(path.join(e2eDir, 'notes.md'))}],
      name: 'bundle',
      options: { quality: 80, width: 0, height: 0, overwrite: 'overwrite',
        delimiter: 'auto', inferTypes: false, outputDir: ${JSON.stringify(e2eDir)} },
    })`);
    const chainMd = await fsp.readFile(path.join(e2eDir, 'chain.md'), 'utf8');
    const chainHtml = await fsp.readFile(path.join(e2eDir, 'chain.html'), 'utf8').catch(() => '');
    const bundleAfter = await fsp.readFile(path.join(e2eDir, 'bundle.zip'));
    const chainOk = JSON.stringify(chain) === JSON.stringify(['done', 'done']) &&
      chainMd === '# Original MD\n' && chainHtml.includes('Original MD') &&
      (await fsp.readdir(e2eDir)).includes('chain (2).md') &&
      zipAll.output === path.join(e2eDir, 'bundle (2).zip') &&
      bundleAfter.equals(bundleBefore);
    console.log('CHAIN_JSON ' + JSON.stringify({ statuses: chain, zipAllOutput: zipAll.output, ok: chainOk }));
    if (!chainOk) { app.exit(5); return; }
    const sizes = [[1120, 760], [900, 640], [640, 520]];
    const reports = [];
    for (const [w, h] of sizes) {
      win.setSize(w, h);
      await delay(250);
      const report = await win.webContents.executeJavaScript(`(() => {
        const overflow = [];
        document.querySelectorAll('*').forEach(el => {
          const r = el.getBoundingClientRect();
          if (r.width > 0 && (r.right > innerWidth + 1 || r.left < -1)) {
            overflow.push(el.tagName + '.' + (el.className || '') + ' right=' + Math.round(r.right) + ' vw=' + innerWidth);
          }
        });
        const footer = document.querySelector('.app-footer');
        const fr = footer ? footer.getBoundingClientRect() : null;
        return {
          title: document.title,
          h1: (document.querySelector('h1') || {}).textContent || '',
          queueEmpty: !!document.querySelector('.empty-state'),
          footerText: footer ? footer.textContent.replace(/\\s+/g, ' ').trim() : '',
          footerBottomGap: fr ? Math.round(innerHeight - fr.bottom) : -1,
          footerLinks: footer ? footer.querySelectorAll('a').length : 0,
          menuLinks: document.querySelectorAll('.drawer .arj-links a').length,
          hasByText: /By A\\.R\\.J/.test(document.body.textContent),
          inlineStyles: document.querySelectorAll('[style]').length,
          overflow: overflow.slice(0, 10),
          scrollWidthOk: document.documentElement.scrollWidth <= innerWidth + 1,
        };
      })()`);
      reports.push({ size: [w, h], ...report });
    }
    if (process.env.ARJO_CONVERT_SHOT) {
      win.setSize(1120, 760);
      await delay(300);
      const image = await win.webContents.capturePage();
      await fsp.writeFile(process.env.ARJO_CONVERT_SHOT, image.toPNG());
    }
    console.log('SMOKE_JSON ' + JSON.stringify(reports));
    const ok = reports.every(r => r.overflow.length === 0 && r.scrollWidthOk &&
      r.footerLinks === 3 && r.menuLinks === 3 && !r.hasByText && r.inlineStyles === 0 &&
      r.footerBottomGap === 0 && r.h1.includes('ARJO Convert'));
    app.exit(ok ? 0 : 2);
  } catch (e) {
    console.error('SMOKE_FAILED ' + (e && e.stack || e));
    app.exit(3);
  }
}
