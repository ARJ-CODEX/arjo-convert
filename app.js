'use strict';
const api = window.arjoConvert;
const $ = id => document.getElementById(id);
const els = {};
['menuBtn','drawer','drawerClose','scrim','runBadge','dropZone','presetSelect',
 'applyPresetBtn','zipAllBtn','outputDir','pickDirBtn','clearDirBtn','queue',
 'queueEmpty','queueCount','clearDoneBtn','clearAllBtn','statusLine','cancelBtn',
 'convertBtn','formatsList','presetList','newPresetName','newPresetTarget',
 'newPresetQuality','newPresetWidth','newPresetHeight','addPresetBtn','presetStatus',
 'historyList','historyEmpty','clearHistoryBtn','setQuality','setWidth','setHeight',
 'setOverwrite','setDelimiter','setInfer','saveSettingsBtn','settingsStatus','guideBody',
].forEach(id => { els[id] = $(id); });

let settings = { quality: 85, width: 0, height: 0, overwrite: 'rename', delimiter: 'auto', inferTypes: false, outputDir: '' };
let presets = [];
let history = [];
let targets = {};
let queue = []; // {path,name,size,ext,target,status,message,output}
let running = false;

const LABELS = { png: 'PNG', jpg: 'JPG', webp: 'WebP', md: 'Markdown', txt: 'Text',
  html: 'HTML', json: 'JSON', csv: 'CSV', zip: 'ZIP', extract: 'Extract ZIP' };
const label = f => LABELS[f] || String(f).toUpperCase();
function fmtBytes(n) {
  if (!Number.isFinite(n) || n <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  let v = n; let u = 0;
  while (v >= 1024 && u < units.length - 1) { v /= 1024; u++; }
  return `${v >= 100 ? Math.round(v) : v.toFixed(1)} ${units[u]}`;
}
function setStatus(msg) { els.statusLine.textContent = msg || ''; }

/* ---------- views and drawer ---------- */
function showView(name) {
  for (const v of ['convert', 'presets', 'history', 'settings', 'guide']) {
    $('view-' + v).hidden = v !== name;
  }
  document.querySelectorAll('.nav-item').forEach(b =>
    b.classList.toggle('is-active', b.dataset.view === name));
  closeDrawer();
}
function openDrawer() {
  els.drawer.hidden = false; els.scrim.hidden = false;
  els.menuBtn.setAttribute('aria-expanded', 'true');
  els.drawerClose.focus();
}
function closeDrawer() {
  if (els.drawer.hidden) return;
  els.drawer.hidden = true; els.scrim.hidden = true;
  els.menuBtn.setAttribute('aria-expanded', 'false');
}
els.menuBtn.addEventListener('click', openDrawer);
els.drawerClose.addEventListener('click', () => { closeDrawer(); els.menuBtn.focus(); });
els.scrim.addEventListener('click', closeDrawer);
document.querySelectorAll('.nav-item').forEach(b =>
  b.addEventListener('click', () => showView(b.dataset.view)));
document.addEventListener('keydown', e => {
  if (e.key === 'Escape' && !els.drawer.hidden) { closeDrawer(); els.menuBtn.focus(); }
});
document.querySelectorAll('[data-external]').forEach(a => {
  a.addEventListener('click', e => {
    e.preventDefault();
    api.openExternal(a.dataset.external).catch(() => setStatus('That link could not be opened.'));
  });
});

/* ---------- queue ---------- */
function defaultTarget(ext, preferred) {
  const list = targets[ext] || [];
  return list.includes(preferred) ? preferred : (list[0] || '');
}
function addFiles(files) {
  let added = 0; const problems = [];
  for (const f of files || []) {
    if (f.error) { problems.push(`${f.name}: ${f.error}`); continue; }
    if (queue.some(q => q.path === f.path)) { problems.push(`${f.name}: already in the queue.`); continue; }
    if (queue.length >= 200) { problems.push('Queue limit of 200 files reached.'); break; }
    queue.push({ ...f, target: defaultTarget(f.ext), status: 'queued', message: '', output: '' });
    added++;
  }
  renderQueue();
  if (problems.length) setStatus(problems.slice(0, 3).join(' '));
  else if (added) setStatus(`${added} file${added === 1 ? '' : 's'} added to the queue.`);
}
function renderQueue() {
  els.queue.textContent = '';
  els.queueEmpty.hidden = queue.length > 0;
  els.queueCount.textContent = queue.length ? `(${queue.length} file${queue.length === 1 ? '' : 's'})` : '';
  els.convertBtn.disabled = running || queue.length === 0;
  els.zipAllBtn.disabled = running || queue.length === 0;
  queue.forEach((item, index) => {
    const row = document.createElement('div');
    row.className = 'queue-item'; row.dataset.status = item.status;
    const main = document.createElement('div'); main.className = 'qi-main';
    const name = document.createElement('div'); name.className = 'qi-name'; name.textContent = item.name;
    const meta = document.createElement('div'); meta.className = 'qi-meta';
    meta.textContent = `${label(item.ext)} · ${fmtBytes(item.size)} · ${item.path}`;
    main.append(name, meta);
    if (item.message) {
      const msg = document.createElement('div');
      msg.className = 'qi-msg ' + (item.status === 'done' ? 'ok' : item.status === 'failed' ? 'bad' : '');
      msg.textContent = item.output && item.status === 'done' ? `${item.message} ${item.output}` : item.message;
      main.append(msg);
    }
    const select = document.createElement('select');
    select.className = 'qi-target';
    select.setAttribute('aria-label', `Target format for ${item.name}`);
    for (const t of targets[item.ext] || []) {
      const opt = document.createElement('option');
      opt.value = t; opt.textContent = '→ ' + label(t);
      select.append(opt);
    }
    select.value = item.target;
    select.disabled = running;
    select.addEventListener('change', () => {
      item.target = select.value;
      if (item.status !== 'queued') { item.status = 'queued'; item.message = ''; item.output = ''; renderQueue(); }
    });
    const remove = document.createElement('button');
    remove.className = 'btn btn-ghost btn-small qi-remove';
    remove.textContent = 'Remove';
    remove.disabled = running;
    remove.setAttribute('aria-label', `Remove ${item.name} from the queue`);
    remove.addEventListener('click', () => { queue.splice(index, 1); renderQueue(); });
    row.append(main, select, remove);
    els.queue.append(row);
  });
}
els.dropZone.addEventListener('click', async () => {
  try { addFiles(await api.pickFiles()); }
  catch (e) { setStatus(e.message || 'Files could not be added.'); }
});
els.dropZone.addEventListener('keydown', e => {
  if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); els.dropZone.click(); }
});
for (const ev of ['dragenter', 'dragover']) {
  document.addEventListener(ev, e => { e.preventDefault(); els.dropZone.classList.add('is-over'); });
}
for (const ev of ['dragleave', 'drop']) {
  document.addEventListener(ev, e => { e.preventDefault(); els.dropZone.classList.remove('is-over'); });
}
document.addEventListener('drop', async e => {
  const paths = [...(e.dataTransfer ? e.dataTransfer.files : [])]
    .map(f => api.pathForFile(f)).filter(Boolean);
  if (!paths.length) { setStatus('Those dropped items could not be read as files.'); return; }
  try { addFiles(await api.statFiles(paths)); }
  catch (err) { setStatus(err.message || 'Files could not be added.'); }
});
els.clearDoneBtn.addEventListener('click', () => {
  if (running) { setStatus('Wait for the current conversion to finish before clearing the queue.'); return; }
  queue = queue.filter(q => !['done', 'skipped'].includes(q.status));
  renderQueue();
});
els.clearAllBtn.addEventListener('click', () => { if (!running) { queue = []; renderQueue(); setStatus(''); } });
els.pickDirBtn.addEventListener('click', async () => {
  const dir = await api.pickDir();
  if (dir) { settings.outputDir = dir; els.outputDir.value = dir; await persistSettings(); }
});
els.clearDirBtn.addEventListener('click', async () => {
  settings.outputDir = ''; els.outputDir.value = ''; await persistSettings();
});

/* ---------- conversion ---------- */
let submitted = [];
api.onProgress(data => {
  const item = submitted[data.index];
  if (!item) return;
  item.status = data.status;
  item.message = data.message || '';
  if (data.output) item.output = data.output;
  renderQueue();
});
function setRunning(on) {
  running = on;
  els.runBadge.hidden = !on;
  els.cancelBtn.hidden = !on;
  renderQueue();
}
els.convertBtn.addEventListener('click', async () => {
  if (running || !queue.length) return;
  submitted = queue.filter(q => q.status !== 'done');
  if (!submitted.length) submitted = [...queue];
  submitted.forEach(q => { q.status = 'queued'; q.message = ''; q.output = ''; });
  setRunning(true);
  setStatus(`Converting ${submitted.length} file${submitted.length === 1 ? '' : 's'}…`);
  try {
    const { results, history: newHistory } = await api.run({
      items: submitted.map(q => ({ path: q.path, target: q.target })),
      options: settings,
    });
    history = newHistory || history;
    renderHistory();
    const count = s => results.filter(r => r.status === s).length;
    setStatus(`Finished: ${count('done')} converted, ${count('failed')} failed, ` +
      `${count('skipped')} skipped, ${count('cancelled')} cancelled.`);
  } catch (e) {
    setStatus(e.message || 'Conversion failed.');
  } finally {
    setRunning(false);
  }
});
els.zipAllBtn.addEventListener('click', async () => {
  if (running || !queue.length) return;
  setRunning(true);
  setStatus('Creating one ZIP archive…');
  try {
    const r = await api.zipAll({ paths: queue.map(q => q.path), options: settings, name: 'arjo-convert-archive' });
    setStatus(r.skipped ? `Skipped: ${r.output} already exists.`
      : `Archived ${r.count} files into ${r.output}.`);
    const state = await api.getState();
    history = state.history; renderHistory();
  } catch (e) {
    setStatus(e.message || 'Archive creation failed.');
  } finally {
    setRunning(false);
  }
});
els.cancelBtn.addEventListener('click', async () => {
  await api.cancel();
  setStatus('Cancelling after the current file…');
});

/* ---------- presets ---------- */
function renderPresets() {
  els.presetSelect.textContent = '';
  for (const p of presets) {
    const opt = document.createElement('option');
    opt.value = p.id; opt.textContent = p.name;
    els.presetSelect.append(opt);
  }
  els.presetList.textContent = '';
  for (const p of presets) {
    const card = document.createElement('div'); card.className = 'card';
    const main = document.createElement('div'); main.className = 'card-main';
    const title = document.createElement('div'); title.className = 'card-title'; title.textContent = p.name;
    const meta = document.createElement('div'); meta.className = 'card-meta';
    meta.textContent = `Target ${label(p.target)} · quality ${p.quality}` +
      (p.width ? ` · max width ${p.width}px` : '') + (p.height ? ` · max height ${p.height}px` : '');
    main.append(title, meta);
    const pill = document.createElement('span'); pill.className = 'pill';
    pill.textContent = p.builtin ? 'BUILT-IN' : 'CUSTOM';
    const apply = document.createElement('button');
    apply.className = 'btn btn-ghost btn-small'; apply.textContent = 'Apply';
    apply.addEventListener('click', () => { els.presetSelect.value = p.id; applyPreset(p); showView('convert'); });
    card.append(main, pill, apply);
    if (!p.builtin) {
      const del = document.createElement('button');
      del.className = 'btn btn-ghost btn-small'; del.textContent = 'Delete';
      del.setAttribute('aria-label', `Delete preset ${p.name}`);
      del.addEventListener('click', async () => {
        try {
          const state = await api.savePresets(presets.filter(x => x.id !== p.id && !x.builtin));
          presets = state.presets; renderPresets();
          els.presetStatus.textContent = `Preset “${p.name}” deleted.`;
        } catch (e) {
          els.presetStatus.textContent = e.message || 'Preset could not be deleted.';
        }
      });
      card.append(del);
    }
    els.presetList.append(card);
  }
}
async function applyPreset(preset) {
  const p = preset || presets.find(x => x.id === els.presetSelect.value);
  if (!p) { setStatus('Choose a preset first.'); return; }
  let applied = 0; let kept = 0;
  for (const item of queue) {
    if (running && submitted.includes(item)) { kept++; continue; }
    if ((targets[item.ext] || []).includes(p.target)) {
      item.target = p.target;
      if (item.status !== 'queued') { item.status = 'queued'; item.message = ''; item.output = ''; }
      applied++;
    } else kept++;
  }
  settings = { ...settings, quality: p.quality, width: p.width, height: p.height };
  fillSettings();
  await persistSettings();
  renderQueue();
  setStatus(queue.length
    ? `Preset “${p.name}” applied to ${applied} file${applied === 1 ? '' : 's'}` +
      (kept ? `; ${kept} file${kept === 1 ? '' : 's'} kept their target (preset target not supported).` : '.')
    : `Preset “${p.name}” selected. Add files, then apply it again to set their targets.`);
}
els.applyPresetBtn.addEventListener('click', () => applyPreset());
els.addPresetBtn.addEventListener('click', async () => {
  const name = els.newPresetName.value.trim();
  if (!name) { els.presetStatus.textContent = 'Give the preset a name first.'; return; }
  const custom = presets.filter(p => !p.builtin);
  const newId = 'preset-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 6);
  custom.push({
    id: newId, name,
    target: els.newPresetTarget.value,
    quality: Number(els.newPresetQuality.value) || 85,
    width: Number(els.newPresetWidth.value) || 0,
    height: Number(els.newPresetHeight.value) || 0,
  });
  try {
    const state = await api.savePresets(custom);
    presets = state.presets; renderPresets();
    if (!presets.some(p => p.id === newId)) {
      els.presetStatus.textContent = 'Preset limit reached; delete a custom preset first.';
      return;
    }
    els.newPresetName.value = '';
    els.presetStatus.textContent = `Preset “${name}” saved.`;
  } catch (e) {
    els.presetStatus.textContent = e.message || 'Preset could not be saved.';
  }
});

/* ---------- history ---------- */
function renderHistory() {
  els.historyList.textContent = '';
  els.historyEmpty.hidden = history.length > 0;
  for (const h of history) {
    const card = document.createElement('div'); card.className = 'card';
    const main = document.createElement('div'); main.className = 'card-main';
    const title = document.createElement('div'); title.className = 'card-title';
    title.textContent = `${h.name} — ${label(h.from)} → ${label(h.to)}`;
    const meta = document.createElement('div'); meta.className = 'card-meta';
    const when = h.at ? new Date(h.at).toLocaleString('en-GB') : '';
    meta.textContent = [when, h.message, h.output,
      h.bytesIn || h.bytesOut ? `${fmtBytes(h.bytesIn)} → ${fmtBytes(h.bytesOut)}` : '']
      .filter(Boolean).join(' · ');
    main.append(title, meta);
    const pill = document.createElement('span');
    pill.className = 'pill ' + (h.ok ? 'ok' : 'bad');
    pill.textContent = h.ok ? 'DONE' : 'FAILED';
    card.append(main, pill);
    els.historyList.append(card);
  }
}
els.clearHistoryBtn.addEventListener('click', async () => {
  const state = await api.clearHistory();
  history = state.history; renderHistory();
});

/* ---------- settings ---------- */
function fillSettings() {
  els.setQuality.value = settings.quality;
  els.setWidth.value = settings.width;
  els.setHeight.value = settings.height;
  els.setOverwrite.value = settings.overwrite;
  els.setDelimiter.value = settings.delimiter;
  els.setInfer.checked = !!settings.inferTypes;
  els.outputDir.value = settings.outputDir || '';
}
async function persistSettings() {
  try {
    const state = await api.saveSettings(settings);
    settings = state.settings;
    return true;
  } catch (e) {
    setStatus('Settings could not be saved: ' + (e.message || e));
    return false;
  }
}
els.saveSettingsBtn.addEventListener('click', async () => {
  settings = {
    ...settings,
    quality: Number(els.setQuality.value) || 85,
    width: Number(els.setWidth.value) || 0,
    height: Number(els.setHeight.value) || 0,
    overwrite: els.setOverwrite.value,
    delimiter: els.setDelimiter.value,
    inferTypes: els.setInfer.checked,
  };
  const saved = await persistSettings();
  fillSettings();
  els.settingsStatus.textContent = saved ? 'Settings saved.' : 'Settings could not be saved.';
});

/* ---------- init ---------- */
(async () => {
  els.guideBody.innerHTML = window.ARJO_GUIDE_HTML || '';
  try {
    const state = await api.getState();
    settings = state.settings;
    presets = state.presets;
    history = state.history;
    targets = state.formats.targets;
    els.formatsList.textContent = '';
    for (const [from, list] of Object.entries(targets)) {
      const li = document.createElement('li');
      li.textContent = `${label(from)} → ${list.map(label).join(', ')}`;
      els.formatsList.append(li);
    }
    els.newPresetTarget.textContent = '';
    for (const f of state.formats.all) {
      const opt = document.createElement('option');
      opt.value = f; opt.textContent = label(f);
      els.newPresetTarget.append(opt);
    }
  } catch (e) {
    setStatus('App state could not be loaded: ' + (e.message || e));
  }
  fillSettings();
  renderPresets();
  renderHistory();
  renderQueue();
})();
