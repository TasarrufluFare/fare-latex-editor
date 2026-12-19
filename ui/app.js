'use strict';
/* Fare LaTeX Editor — arayüz mantığı */

const TAURI = window.__TAURI__;
const invoke = TAURI.core.invoke;
const listen = TAURI.event.listen;

const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => Array.from(el.querySelectorAll(s));
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const debounce = (fn, ms) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; };

function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'html') el.innerHTML = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat()) {
    if (c === null || c === undefined || c === false) continue;
    el.appendChild(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return el;
}

const app = {
  settings: null,
  engine: null,
  project: null,
  tree: [],
  expanded: new Set(),
  docs: new Map(),
  current: null,
  selectedDir: '',
  compiling: false,
  pendingCompile: false,
  lastResult: null,
  outputLog: '',
  issuesByFile: new Map(),
  labels: new Map(),
  citeKeys: new Map(),
  cm: null,
};

const TEXT_EXT = ['tex', 'bib', 'sty', 'cls', 'bst', 'txt', 'md', 'cfg', 'def', 'clo', 'ltx', 'dtx', 'ins', 'bbx', 'cbx', 'csv', 'dat', 'json', 'xml', 'yaml', 'yml', 'lua', 'py', 'r', 'm', 'tikz', 'pgf', 'ist', 'gitignore', 'latexmkrc', 'log', 'svg'];
const IMG_EXT = ['png', 'jpg', 'jpeg', 'gif', 'bmp', 'webp', 'svg'];
const ext = (p) => { const n = p.split('/').pop(); const i = n.lastIndexOf('.'); return i > 0 ? n.slice(i + 1).toLowerCase() : n.toLowerCase(); };
const baseName = (p) => p.split('/').pop();
const dirName = (p) => { const i = p.lastIndexOf('/'); return i >= 0 ? p.slice(0, i) : ''; };
const joinPath = (d, n) => (d ? `${d}/${n}` : n);

// ====================================================================== Bildirim & modallar

function toast(msg, kind = 'info', ms = 2800) {
  const el = h('div', { class: `toast ${kind}` }, msg);
  $('#toasts').appendChild(el);
  setTimeout(() => el.remove(), ms);
}

function openModal({ title, body, buttons = [], wide = false, onClose, closable = true }) {
  const backdrop = h('div', { class: 'modal-backdrop' });
  const bodyEl = h('div', { class: 'modal-body' });
  if (typeof body === 'string') bodyEl.innerHTML = body; else if (body) bodyEl.appendChild(body);
  const foot = h('div', { class: 'modal-foot' });
  const modal = h('div', { class: 'modal' + (wide ? ' wide' : '') },
    h('div', { class: 'modal-head' }, h('h3', {}, title), closable ? h('button', { class: 'icon-btn', title: 'Kapat (Esc)', onclick: () => close() }, 'Kapat') : null),
    bodyEl, foot);
  backdrop.appendChild(modal);
  let closed = false;
  const close = (val) => {
    if (closed) return; closed = true;
    backdrop.remove();
    document.removeEventListener('keydown', onKey, true);
    onClose && onClose(val);
  };
  const onKey = (e) => {
    if (e.key === 'Escape' && closable) { e.preventDefault(); e.stopPropagation(); close(); }
  };
  document.addEventListener('keydown', onKey, true);
  const btnEls = buttons.map((b) => {
    const el = h('button', { class: 'btn ' + (b.primary ? 'primary' : b.danger ? 'danger' : '') }, b.label);
    el.addEventListener('click', async () => {
      if (b.action) {
        const r = await b.action(el);
        if (r === false) return;
      }
      close(b.value);
    });
    foot.appendChild(el);
    return el;
  });
  if (!buttons.length) foot.remove();
  backdrop.addEventListener('mousedown', (e) => { if (e.target === backdrop && closable) close(); });
  $('#modalRoot').appendChild(backdrop);
  setTimeout(() => { const f = bodyEl.querySelector('input:not([type=checkbox]):not([type=radio]), select, textarea'); if (f) { f.focus(); f.select && f.select(); } }, 30);
  return { el: modal, body: bodyEl, close, buttons: btnEls };
}

function confirmDialog(title, message, okLabel = 'Tamam', danger = false) {
  return new Promise((resolve) => {
    openModal({
      title, body: `<p style="margin:0">${message}</p>`,
      buttons: [{ label: 'Vazgeç', value: false }, { label: okLabel, primary: !danger, danger, value: true }],
      onClose: (v) => resolve(!!v),
    });
  });
}

function promptDialog(title, label, value = '', placeholder = '') {
  return new Promise((resolve) => {
    const input = h('input', { class: 'input', value, placeholder });
    const body = h('div', { class: 'form-row' }, h('label', {}, label), input);
    let result = null;
    const m = openModal({
      title, body,
      buttons: [{ label: 'Vazgeç' }, { label: 'Tamam', primary: true, action: () => { result = input.value.trim(); if (!result) return false; } }],
      onClose: () => resolve(result),
    });
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); m.buttons[1].click(); } });
    // Uzantıdan önceki kısmı seç
    setTimeout(() => { const dot = value.lastIndexOf('.'); input.focus(); input.setSelectionRange(0, dot > 0 ? dot : value.length); }, 40);
  });
}

async function call(cmd, args, errPrefix) {
  try {
    return await invoke(cmd, args);
  } catch (e) {
    toast((errPrefix ? errPrefix + ': ' : '') + (e?.message || e), 'error', 5000);
    throw e;
  }
}

// ====================================================================== Başlatma

window.addEventListener('DOMContentLoaded', init);

async function init() {
  app.settings = await invoke('get_settings');
  applyTheme();
  setupHome();
  setupEditor();
  setupPdf();
  setupMenus();
  setupSplitters();
  setupShortcuts();
  setupDragDrop();
  listen('compile-output', (e) => onCompileOutput(e.payload));
  listen('app-close-requested', async () => {
    try { await saveAll(); } catch (_) { /* yine de kapat */ }
    invoke('quit_app');
  });
  window.addEventListener('blur', () => saveAll());
  await refreshEngine(false);
  renderRecent();
  setTimeout(checkForUpdate, 1500);
}

// ---------------------------------------------------------------- Güncelleme

async function checkForUpdate() {
  let u;
  try { u = await invoke('check_update'); } catch (_) { return; } // çevrimdışı vb.: sessizce geç
  if (!u || localStorage.getItem('skipVersion') === u.version) return;
  const prog = h('div', { class: 'progress' }, h('div'));
  const msg = h('div', { class: 'progress-msg' }, '');
  const progWrap = h('div', { class: 'hidden' }, prog, msg);
  const mb = (n) => (n / 1048576).toFixed(1);
  let busy = false;
  const m = openModal({
    title: 'Yeni sürüm var',
    body: h('div', {},
      h('p', { html: `Fare LaTeX Editor <b>${esc(u.version)}</b> yayımlandı (sizdeki: ${esc(u.current)}).` }),
      u.notes ? h('pre', { class: 'update-notes' }, u.notes) : null,
      h('p', { class: 'muted' }, `Yükle'ye basınca kurulum dosyası indirilir (${mb(u.size)} MB), program kapanır, güncellenir ve yeniden açılır. Açık dosyalarınız kaydedilir.`),
      progWrap),
    closable: true,
    buttons: [
      { label: 'Bu sürümü atla', action: () => { if (busy) return false; localStorage.setItem('skipVersion', u.version); } },
      { label: 'Daha sonra', action: () => (busy ? false : undefined) },
      {
        label: 'Yükle', primary: true, action: async (btn) => {
          if (busy) return false;
          busy = true;
          m.buttons.forEach((b) => { b.disabled = true; });
          progWrap.classList.remove('hidden');
          const un = await listen('update-progress', (e) => {
            const [done, total] = e.payload;
            if (total) prog.firstChild.style.width = Math.round((done / total) * 100) + '%';
            msg.textContent = `İndiriliyor: ${mb(done)} / ${mb(total || u.size)} MB`;
          });
          try {
            await saveAll();
            await invoke('install_update', { url: u.url });
            msg.textContent = 'Kuruluyor; program birazdan yeniden açılacak…';
          } catch (e) {
            un();
            busy = false;
            m.buttons.forEach((b) => { b.disabled = false; });
            msg.textContent = 'Hata: ' + e;
          }
          return false;
        },
      },
    ],
  });
}

// ---------------------------------------------------------------- Renk temaları

const PALETTES = {
  western: { name: 'Batı (varsayılan)', colors: { accent: '#9e1b1b', soot: '#16120f', paper: '#e6dbc4', panel: '#d3c4a3', text: '#261d16', pdf: '#3a2c22' } },
  'western-night': { name: 'Batı gecesi', colors: { accent: '#9e1b1b', soot: '#16120f', paper: '#1e1814', panel: '#241c17', text: '#ddd1b8', pdf: '#110d0a' } },
  forest: { name: 'Orman', colors: { accent: '#3f6b3f', soot: '#18231c', paper: '#eceee3', panel: '#d9dfcd', text: '#1d251e', pdf: '#2b382e' } },
  'neutral-light': { name: 'Nötr açık', colors: { accent: '#2f6fb0', soot: '#2b3038', paper: '#ffffff', panel: '#eef0f3', text: '#1f2328', pdf: '#6b7280' } },
  'neutral-dark': { name: 'Nötr koyu', colors: { accent: '#4a8fd8', soot: '#0f1216', paper: '#1d2126', panel: '#171a1f', text: '#d6dbe1', pdf: '#0b0d10' } },
};
const COLOR_FIELDS = [
  ['accent', 'Vurgu (Derle düğmesi, seçim, hatalar)', '--oxblood'],
  ['soot', 'Üst ve alt çubuklar', '--soot'],
  ['paper', 'Editör zemini', '--paper'],
  ['panel', 'Dosya paneli', '--panel'],
  ['text', 'Yazı', '--text'],
  ['pdf', 'PDF zemini', '--pdf-bg'],
];

const paletteId = (s) => (PALETTES[s.palette] ? s.palette : s.theme === 'dark' ? 'western-night' : 'western');
const effectiveColors = (s) => ({ ...PALETTES[paletteId(s)].colors, ...(s.colors || {}) });

function hexToRgb(hex) {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex || '');
  const n = m ? parseInt(m[1], 16) : 0;
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
function luminance(hex) {
  const [r, g, b] = hexToRgb(hex).map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
function mixHex(a, b, t) {
  const x = hexToRgb(a); const y = hexToRgb(b);
  return '#' + x.map((v, i) => Math.round(v * t + y[i] * (1 - t)).toString(16).padStart(2, '0')).join('');
}

// Renkleri CSS değişkenlerine uygular; çubuk ve vurgu üzerindeki yazıyı kontrasta göre seçer.
function applyColors(c) {
  const b = document.body;
  const dark = luminance(c.paper) < 0.3;
  b.classList.toggle('theme-dark', dark);
  b.classList.toggle('theme-light', !dark);
  for (const [key, , cssVar] of COLOR_FIELDS) b.style.setProperty(cssVar, c[key]);
  const darkChrome = luminance(c.soot) < 0.35;
  const chromeText = darkChrome ? mixHex('#f1e8d6', c.soot, 0.86) : mixHex('#15120f', c.soot, 0.86);
  b.style.setProperty('--chrome-text', chromeText);
  b.style.setProperty('--chrome-muted', mixHex(chromeText, c.soot, 0.62));
  b.style.setProperty('--chrome-strong', darkChrome ? '#f6efe2' : '#0f0d0b');
  b.style.setProperty('--on-accent', luminance(c.accent) < 0.4 ? '#f6efe2' : '#14110e');
}

function applyTheme() {
  applyColors(effectiveColors(app.settings));
  const fs = $('#fontSize');
  if (fs) fs.textContent = String(app.settings.font_size);
  if (app.cm) {
    app.cm.getWrapperElement().style.fontSize = app.settings.font_size + 'px';
    app.cm.setOption('lineWrapping', !!app.settings.line_wrap);
    app.cm.refresh();
  }
}

async function updateSettings(patch) {
  app.settings = await invoke('update_settings', { patch });
  applyTheme();
}

// ====================================================================== Motor

async function refreshEngine(refresh) {
  app.engine = await invoke('engine_info', { refresh });
  renderEngineCard();
  updateEngineStatus();
}

function engineSummary() {
  const e = app.engine || {};
  const parts = [];
  if (e.tectonic) parts.push(`Tectonic${e.tectonic_version ? ' ' + e.tectonic_version.replace(/^tectonic\s*/i, '') : ''}`);
  if (e.system) parts.push(`${e.system.dist} (${e.system.engines.map(prettyEngine).join(', ')})`);
  return parts;
}
const prettyEngine = (x) => ({ pdflatex: 'pdfLaTeX', xelatex: 'XeLaTeX', lualatex: 'LuaLaTeX' }[x] || x);
const engineReady = () => !!(app.engine && (app.engine.tectonic || (app.engine.system && app.engine.system.engines.length)));

function renderEngineCard() {
  const line = $('#engineCard');
  line.innerHTML = '';
  if (engineReady()) {
    line.append(`Derleme motoru: ${engineSummary().join(', ')}. `,
      app.engine.tectonic && !app.engine.system ? 'Eksik paketler ilk derlemede kendiliğinden iner. ' : '',
      h('button', { class: 'link', onclick: () => openPackages() }, 'Paketleri yönet'));
  } else {
    line.append(h('span', { class: 'warn-text' }, 'Derleme motoru kurulu değil. '),
      'PDF üretmek için Tectonic gerekiyor (yaklaşık 22 MB). ',
      h('button', { class: 'link', onclick: () => installEngineDialog() }, 'Tectonic\'i kur'));
  }
}

function updateEngineStatus() {
  const s = engineSummary();
  $('#sbEngine').textContent = s.length ? s.join(', ') : 'Derleme motoru yok';
}

function installEngineDialog() {
  return new Promise((resolve) => {
    const prog = h('div', { class: 'progress' }, h('div'));
    const msg = h('div', { class: 'progress-msg' }, '');
    const progWrap = h('div', { class: 'hidden' }, prog, msg);
    const body = h('div', {},
      h('p', { html: 'Fare LaTeX Editor belgeleri derlemek için bir TeX motoruna ihtiyaç duyar. Önerilen seçenek <b>Tectonic</b>\'tir:' }),
      h('ul', { html: '<li>Tek dosya, kurulum gerektirmez (yaklaşık 22 MB)</li><li>Eksik paketleri derleme sırasında <b>otomatik indirir</b> (tam TeX Live paket deposu)</li><li>Kaynakça (BibTeX) ve çapraz başvurular için gereken tekrar derlemeleri kendisi yapar</li>' }),
      h('div', { class: 'callout', html: 'pdfLaTeX çıktısını birebir isterseniz <a href="#" id="miktexLink">MiKTeX</a> de kurabilirsiniz; Fare LaTeX Editor onu otomatik algılar. İkisi birlikte de kullanılabilir.' }),
      progWrap,
    );
    let busy = false;
    const m = openModal({
      title: 'LaTeX derleme motorunu kur', body,
      buttons: [
        { label: 'Şimdi değil' },
        {
          label: 'Tectonic\'i kur', primary: true, action: async (btn) => {
            if (busy) return false;
            busy = true; btn.disabled = true; m.buttons[0].disabled = true;
            progWrap.classList.remove('hidden');
            prog.classList.add('indeterminate');
            const un = await listen('tectonic-progress', (e) => {
              const p = e.payload;
              if (p.stage === 'download' && p.total) {
                prog.classList.remove('indeterminate');
                prog.firstChild.style.width = Math.round((p.downloaded / p.total) * 100) + '%';
                msg.textContent = `${p.message} ${(p.downloaded / 1048576).toFixed(1)} / ${(p.total / 1048576).toFixed(1)} MB`;
              } else if (p.stage === 'warmup') {
                prog.classList.add('indeterminate');
                msg.textContent = 'Temel LaTeX dosyaları hazırlanıyor (yalnızca ilk sefer): ' + p.message;
              } else {
                msg.textContent = p.message;
              }
            });
            try {
              const v = await invoke('install_tectonic');
              un();
              await refreshEngine(true);
              toast(`${v} kuruldu. Artık derleyebilirsiniz!`, 'ok', 4000);
              resolve(true);
              return true;
            } catch (e) {
              un();
              busy = false; btn.disabled = false; m.buttons[0].disabled = false;
              prog.classList.remove('indeterminate');
              msg.textContent = 'Hata: ' + e;
              toast('Kurulum başarısız: ' + e, 'error', 6000);
              return false;
            }
          },
        },
      ],
      onClose: () => resolve(engineReady()),
    });
    $('#miktexLink', m.body).addEventListener('click', (e) => { e.preventDefault(); invoke('open_url', { url: 'https://miktex.org/download' }); });
  });
}

// ====================================================================== Ana sayfa

function setupHome() {
  $('#btnNewProject').onclick = newProjectDialog;
  $('#btnImportZip').onclick = importZipFlow;
  $('#btnClone').onclick = cloneDialog;
  $('#btnOpenFolder').onclick = async () => {
    const p = await invoke('pick_folder', { title: 'LaTeX proje klasörünü seçin' });
    if (p) openProject(p);
  };
  $('#homeSettings').onclick = settingsDialog;
  $('#recentFilter').oninput = renderRecent;
}

async function renderRecent() {
  const ul = $('#recentList');
  const q = ($('#recentFilter').value || '').toLowerCase();
  ul.innerHTML = '';
  const items = (app.settings.recent || []).filter((r) => !q || r.name.toLowerCase().includes(q) || r.path.toLowerCase().includes(q));
  if (!items.length) {
    ul.appendChild(h('li', { class: 'empty' }, q ? 'Eşleşen proje yok.' : 'Henüz proje yok. Yeni bir proje oluşturun ya da bir zip içe aktarın.'));
    return;
  }
  for (const r of items) {
    const date = r.opened_at ? new Date(r.opened_at * 1000).toLocaleString('tr-TR', { dateStyle: 'medium', timeStyle: 'short' }) : '';
    const missing = h('span', { class: 'r-missing hidden' }, 'Klasör bulunamadı');
    const li = h('li', { onclick: () => openProject(r.path) },
      h('div', { class: 'r-info' }, h('span', { class: 'r-name' }, r.name), h('span', { class: 'r-path' }, r.path), missing),
      h('span', { class: 'r-date' }, date),
      h('button', {
        class: 'icon-btn', title: 'Listeden kaldır (dosyalar silinmez)', onclick: async (e) => {
          e.stopPropagation();
          app.settings = await invoke('remove_recent', { path: r.path });
          renderRecent();
        },
      }, 'Kaldır'),
    );
    ul.appendChild(li);
    invoke('path_exists', { path: r.path }).then((ok) => { if (!ok) missing.classList.remove('hidden'); });
  }
}

async function newProjectDialog() {
  const templates = await invoke('templates');
  const name = h('input', { class: 'input', value: 'Yeni Proje', placeholder: 'Proje adı' });
  const grid = h('div', { class: 'template-grid' }, templates.map(([id, label], i) =>
    h('label', {}, h('input', { type: 'radio', name: 'tpl', value: id, checked: i === 0 }), label)));
  const loc = h('input', { class: 'input', value: app.settings.projects_dir });
  const body = h('div', {},
    h('div', { class: 'form-row' }, h('label', {}, 'Proje adı'), name),
    h('div', { class: 'form-row' }, h('label', {}, 'Şablon'), grid),
    h('div', { class: 'form-row' }, h('label', {}, 'Konum'),
      h('div', { class: 'inline' }, loc, h('button', {
        class: 'btn', onclick: async () => {
          const p = await invoke('pick_folder', { title: 'Projelerin kaydedileceği klasör' });
          if (p) loc.value = p;
        },
      }, 'Değiştir…')),
      h('span', { class: 'desc' }, 'Proje bu klasörün içinde yeni bir alt klasör olarak oluşturulur.')),
  );
  const m = openModal({
    title: 'Yeni proje', body,
    buttons: [{ label: 'Vazgeç' }, {
      label: 'Oluştur', primary: true, action: async () => {
        const n = name.value.trim();
        if (!n) { name.focus(); return false; }
        const tpl = $('input[name=tpl]:checked', grid).value;
        try {
          const path = await call('create_project', { name: n, template: tpl, parent: loc.value.trim() || null }, 'Proje oluşturulamadı');
          if (loc.value.trim() && loc.value.trim() !== app.settings.projects_dir) await updateSettings({ projects_dir: loc.value.trim() });
          setTimeout(() => openProject(path), 10);
        } catch (_) { return false; }
      },
    }],
  });
  name.addEventListener('keydown', (e) => { if (e.key === 'Enter') m.buttons[1].click(); });
}

async function importZipFlow(zipPath) {
  if (typeof zipPath !== 'string') {
    const files = await invoke('pick_files', { title: 'İçe aktarılacak zip dosyasını seçin', filterName: 'Zip arşivi', extensions: ['zip'], multiple: false });
    if (!files.length) return;
    zipPath = files[0];
  }
  try {
    const path = await call('import_zip', { zipPath }, 'İçe aktarılamadı');
    toast('Proje içe aktarıldı.', 'ok');
    openProject(path);
  } catch (_) { /* toast gösterildi */ }
}

// ====================================================================== Proje

async function openProject(path) {
  await saveAll();
  let info;
  try { info = await call('open_project', { path }, 'Proje açılamadı'); } catch (_) { return; }
  app.project = info;
  app.docs.clear();
  app.current = null;
  app.issuesByFile.clear();
  app.labels.clear(); app.citeKeys.clear();
  app.expanded = new Set(JSON.parse(localStorage.getItem('expanded:' + info.root) || '[]'));
  app.lastResult = null;
  app.outputLog = '';
  resetPdf();
  setStatusChip('idle');
  $('#logsPanel').classList.add('hidden');
  $('#home').classList.add('hidden');
  $('#editor').classList.remove('hidden');
  $('#projectName').textContent = info.name;
  $('#projectName').title = info.root;
  document.title = `${info.name} — Fare LaTeX Editor`;
  $('#compilerSelect').value = info.settings.compiler || 'auto';
  $('#optShellEscape').checked = !!info.settings.shell_escape;
  $('#optAutoCompile').checked = !!app.settings.auto_compile;
  renderMainSelect();
  await refreshTree();
  const ps = info.settings;
  const first = [ps.last_file, ps.main_file].find((f) => f && findNode(f)) || firstTexFile();
  if (first) await openFile(first); else showNoFile();
  app.cm.refresh();
  buildIndex();
  gitState.msg = '';
  refreshGit();
  if (!engineReady()) {
    const ok = await installEngineDialog();
    if (!ok) return;
  }
  if (app.project && app.project.settings.main_file) compile();
}

function renderMainSelect() {
  const sel = $('#mainSelect');
  sel.innerHTML = '';
  const c = app.project.candidates.slice();
  const main = app.project.settings.main_file;
  if (main && !c.includes(main)) c.unshift(main);
  if (!c.length) sel.appendChild(h('option', { value: '' }, '(.tex dosyası yok)'));
  for (const f of c) sel.appendChild(h('option', { value: f, selected: f === main }, f));
}

async function saveProjectSettings() {
  if (!app.project) return;
  await invoke('set_project_settings', { root: app.project.root, ps: app.project.settings });
}

async function setMainFile(path) {
  app.project.settings.main_file = path;
  if (!app.project.candidates.includes(path)) app.project.candidates.unshift(path);
  renderMainSelect();
  renderTree();
  await saveProjectSettings();
  resetPdf();
  compile();
}

async function goHome() {
  await saveAll();
  app.project = null;
  app.current = null;
  $('#editor').classList.add('hidden');
  $('#home').classList.remove('hidden');
  document.title = 'Fare LaTeX Editor';
  app.settings = await invoke('get_settings');
  renderRecent();
  refreshEngine(false);
}

// ====================================================================== Dosya ağacı

async function refreshTree() {
  if (!app.project) return;
  try {
    app.tree = await invoke('list_tree', { root: app.project.root });
  } catch (e) {
    toast('Dosyalar okunamadı: ' + e, 'error');
    app.tree = [];
  }
  renderTree();
}

function findNode(path, nodes = app.tree) {
  for (const n of nodes) {
    if (n.path === path) return n;
    if (n.is_dir) { const r = findNode(path, n.children); if (r) return r; }
  }
  return null;
}

function firstTexFile(nodes = app.tree) {
  for (const n of nodes) if (!n.is_dir && ext(n.path) === 'tex') return n.path;
  for (const n of nodes) if (n.is_dir) { const r = firstTexFile(n.children); if (r) return r; }
  return null;
}

function allFiles(nodes = app.tree, out = []) {
  for (const n of nodes) { if (n.is_dir) allFiles(n.children, out); else out.push(n.path); }
  return out;
}

function fileLabel(name) {
  const i = name.lastIndexOf('.');
  if (i <= 0) return [name];
  return [name.slice(0, i), h('span', { class: 'ext' }, name.slice(i))];
}

function renderTree() {
  const host = $('#fileTree');
  host.innerHTML = '';
  if (!app.project) return;
  const main = app.project.settings.main_file;
  const walk = (nodes, depth) => {
    for (const n of nodes) {
      const open = app.expanded.has(n.path);
      const errs = !n.is_dir ? (app.issuesByFile.get(n.path) || []).filter((x) => x.level === 'error').length : 0;
      const row = h('div', {
        class: 'tree-row' + (n.is_dir ? ' dir' : '') + (n.path === app.current ? ' active' : ''),
        style: `padding-left:${8 + depth * 14}px`,
        title: n.path,
        'data-path': n.path,
      },
      h('span', { class: 'twisty' }, n.is_dir ? (open ? '▾' : '▸') : ''),
      h('span', { class: 'fname' }, n.is_dir ? n.name : fileLabel(n.name)),
      n.path === main ? h('span', { class: 'main-badge', title: 'Derlenen ana dosya' }, 'ana') : null,
      errs ? h('span', { class: 'err-badge', title: `${errs} hata` }, errs) : null);
      row.addEventListener('click', () => {
        if (n.is_dir) {
          if (open) app.expanded.delete(n.path); else app.expanded.add(n.path);
          app.selectedDir = n.path;
          localStorage.setItem('expanded:' + app.project.root, JSON.stringify([...app.expanded]));
          renderTree();
        } else {
          app.selectedDir = dirName(n.path);
          openFile(n.path);
        }
      });
      row.addEventListener('contextmenu', (e) => { e.preventDefault(); e.stopPropagation(); treeContextMenu(e, n); });
      host.appendChild(row);
      if (n.is_dir && open) walk(n.children, depth + 1);
    }
  };
  walk(app.tree, 0);
  if (!app.tree.length) host.appendChild(h('div', { class: 'ol-empty' }, 'Klasör boş.'));
}

function showContextMenu(e, items) {
  const menu = $('#contextMenu');
  menu.innerHTML = '';
  for (const it of items) {
    if (it === '-') { menu.appendChild(h('div', { class: 'menu-sep' })); continue; }
    menu.appendChild(h('button', { class: 'menu-item' + (it.danger ? ' danger' : ''), onclick: () => { hideMenus(); it.action(); } }, it.label));
  }
  menu.classList.remove('hidden');
  const r = menu.getBoundingClientRect();
  menu.style.left = Math.min(e.clientX, window.innerWidth - r.width - 8) + 'px';
  menu.style.top = Math.min(e.clientY, window.innerHeight - r.height - 8) + 'px';
}

function treeContextMenu(e, n) {
  const items = [];
  if (n && !n.is_dir) {
    items.push({ label: 'Aç', action: () => openFile(n.path) });
    if (ext(n.path) === 'tex' && n.path !== app.project.settings.main_file) items.push({ label: 'Ana dosya yap', action: () => setMainFile(n.path) });
  }
  const dir = n ? (n.is_dir ? n.path : dirName(n.path)) : '';
  items.push({ label: 'Yeni dosya…', action: () => newEntry(false, dir) });
  items.push({ label: 'Yeni klasör…', action: () => newEntry(true, dir) });
  items.push({ label: 'Bilgisayardan dosya ekle…', action: () => uploadFiles(dir) });
  if (n) {
    items.push('-');
    items.push({ label: 'Yeniden adlandır…', action: () => renameEntry(n) });
    items.push({ label: 'Klasörde göster', action: () => invoke('reveal_path', { path: app.project.root + '\\' + n.path.replace(/\//g, '\\') }) });
    items.push('-');
    items.push({ label: 'Sil', danger: true, action: () => deleteEntry(n) });
  }
  showContextMenu(e, items);
}

async function newEntry(isDir, dir = app.selectedDir) {
  const name = await promptDialog(isDir ? 'Yeni klasör' : 'Yeni dosya', isDir ? 'Klasör adı' : 'Dosya adı (ör. bolum1.tex, kaynaklar.bib)', isDir ? '' : 'yeni.tex');
  if (!name) return;
  if (/[<>:"\\|?*]/.test(name) || name.includes('..')) { toast('Geçersiz ad.', 'error'); return; }
  const path = joinPath(dir, name);
  try { await call('create_entry', { root: app.project.root, path, isDir }); } catch (_) { return; }
  if (dir) app.expanded.add(dir);
  await refreshTree();
  if (!isDir) {
    openFile(path);
    if (ext(path) === 'tex') { app.project.candidates = await invoke('main_candidates', { root: app.project.root }); renderMainSelect(); }
  } else {
    app.expanded.add(path); app.selectedDir = path; renderTree();
  }
}

async function uploadFiles(dir = app.selectedDir) {
  const paths = await invoke('pick_files', { title: 'Projeye eklenecek dosyaları seçin', filterName: null, extensions: null, multiple: true });
  if (!paths.length) return;
  await importPaths(paths, dir);
}

async function importPaths(paths, dir = app.selectedDir) {
  const existing = paths.map((p) => joinPath(dir, p.split(/[\\/]/).pop())).filter((p) => findNode(p));
  if (existing.length && !(await confirmDialog('Dosyaların üzerine yazılsın mı?', `Şu dosyalar zaten var ve değiştirilecek:<br><b>${existing.map(esc).join('<br>')}</b>`, 'Üzerine yaz', true))) return;
  try {
    const added = await call('import_into', { root: app.project.root, target: dir, paths }, 'Dosyalar eklenemedi');
    if (dir) app.expanded.add(dir);
    for (const p of added) {
      const d = app.docs.get(p);
      if (d) { app.docs.delete(p); if (app.current === p) { app.current = null; openFile(p); } }
    }
    await refreshTree();
    app.project.candidates = await invoke('main_candidates', { root: app.project.root });
    renderMainSelect();
    toast(`${added.length} öğe eklendi.`, 'ok');
    buildIndex();
  } catch (_) { /* */ }
}

async function renameEntry(n) {
  const name = await promptDialog('Yeniden adlandır', 'Yeni ad', n.name);
  if (!name || name === n.name) return;
  if (/[<>:"\\|?*/]/.test(name)) { toast('Geçersiz ad.', 'error'); return; }
  const to = joinPath(dirName(n.path), name);
  await saveAll();
  try { await call('rename_entry', { root: app.project.root, from: n.path, to }); } catch (_) { return; }
  // Açık belgelerin yollarını güncelle
  const moved = [];
  for (const [p, d] of app.docs) {
    if (p === n.path || p.startsWith(n.path + '/')) moved.push([p, to + p.slice(n.path.length), d]);
  }
  for (const [o, nw, d] of moved) { app.docs.delete(o); app.docs.set(nw, d); if (app.current === o) app.current = nw; }
  const ms = app.project.settings.main_file;
  if (ms === n.path || ms.startsWith(n.path + '/')) { app.project.settings.main_file = to + ms.slice(n.path.length); await saveProjectSettings(); }
  await refreshTree();
  app.project.candidates = await invoke('main_candidates', { root: app.project.root });
  renderMainSelect();
  updateEditorHeader();
}

async function deleteEntry(n) {
  const ok = await confirmDialog('Silinsin mi?', `<b>${esc(n.path)}</b> ${n.is_dir ? 'klasörü ve içindekiler' : 'dosyası'} Geri Dönüşüm Kutusu'na taşınacak.`, 'Sil', true);
  if (!ok) return;
  try { await call('delete_entry', { root: app.project.root, path: n.path }); } catch (_) { return; }
  for (const p of [...app.docs.keys()]) if (p === n.path || p.startsWith(n.path + '/')) app.docs.delete(p);
  const wasCurrent = app.current && (app.current === n.path || app.current.startsWith(n.path + '/'));
  await refreshTree();
  app.project.candidates = await invoke('main_candidates', { root: app.project.root });
  if (!findNode(app.project.settings.main_file)) { app.project.settings.main_file = app.project.candidates[0] || ''; await saveProjectSettings(); }
  renderMainSelect();
  if (wasCurrent) {
    app.current = null;
    const f = app.project.settings.main_file || firstTexFile();
    if (f) openFile(f); else showNoFile();
  }
  toast('Geri Dönüşüm Kutusu\'na taşındı.');
}

// ====================================================================== Editör

function setupEditor() {
  CodeMirror.commands.save = () => compile();
  app.cm = CodeMirror($('#cmHost'), {
    value: '',
    mode: 'stex',
    lineNumbers: true,
    lineWrapping: true,
    matchBrackets: true,
    autoCloseBrackets: { pairs: '()[]{}', explode: '[]{}' },
    styleActiveLine: true,
    indentUnit: 4,
    tabSize: 4,
    indentWithTabs: false,
    inputStyle: 'contenteditable',
    spellcheck: false,
    phrases: {
      'Search:': 'Ara:', '(Use /re/ syntax for regexp search)': '(Düzenli ifade için /ifade/ yazın)', 'Replace:': 'Değiştir:',
      'Replace all:': 'Tümünü değiştir:', 'Replace with:': 'Yerine:', 'With:': 'Yerine:', 'Replace?': 'Değiştirilsin mi?',
      'Yes': 'Evet', 'No': 'Hayır', 'All': 'Tümü', 'Stop': 'Dur', 'Jump to line:': 'Satıra git:',
      '(Use line:column or scroll% syntax)': '(satır:sütun biçiminde)',
    },
    gutters: ['gutter-markers', 'CodeMirror-linenumbers'],
    highlightSelectionMatches: { minChars: 3, showToken: false, annotateScrollbar: true },
    extraKeys: {
      'Ctrl-Space': (cm) => showLatexHint(cm, true),
      'Ctrl-/': 'toggleComment',
      'Ctrl-B': () => formatAction('bold'),
      'Ctrl-I': () => formatAction('italic'),
      'Ctrl-G': 'jumpToLine',
      'F3': () => edFindStep(1),
      'Shift-F3': () => edFindStep(-1),
      'Tab': (cm) => { if (cm.somethingSelected()) cm.indentSelection('add'); else cm.replaceSelection('    ', 'end'); },
      'Shift-Tab': (cm) => cm.indentSelection('subtract'),
      'Ctrl-D': (cm) => { const c = cm.getCursor(); cm.replaceRange(cm.getLine(c.line) + '\n', { line: c.line, ch: 0 }); },
    },
  });
  applyTheme();
  app.cm.on('cursorActivity', updateCursorStatus);
  app.cm.on('inputRead', (cm, change) => {
    if (change.origin !== '+input') return;
    const ch = change.text.join('');
    const cur = cm.getCursor();
    const before = cm.getLine(cur.line).slice(0, cur.ch);
    if (ch === '\\' || /\\[A-Za-z]{1,}$/.test(before) && /[A-Za-z]/.test(ch) ||
      /\\(ref|eqref|autoref|cref|Cref|pageref|cite[tp]?|parencite|textcite|autocite|begin|usepackage|input|include|includegraphics|bibliography|addbibresource)(\[[^\]]*\])*\{[^}]*$/.test(before)) {
      showLatexHint(cm, false);
    }
  });
  setupEditorFind();
  $$('[data-insert]').forEach((b) => b.addEventListener('click', () => { hideMenus(); formatAction(b.dataset.insert); }));
  $('#btnNewFile').onclick = () => newEntry(false);
  $('#btnNewFolder').onclick = () => newEntry(true);
  $('#btnUpload').onclick = () => uploadFiles();
  $('#btnRefresh').onclick = async () => {
    await refreshTree();
    app.project.candidates = await invoke('main_candidates', { root: app.project.root });
    renderMainSelect();
    // Dışarıda değişen (kaydedilmemiş değişikliği olmayan) açık dosyaları yeniden yükle
    for (const [p, d] of [...app.docs]) {
      if (!d.dirty && findNode(p)) {
        try {
          const fc = await invoke('read_file', { root: app.project.root, path: p });
          if (!fc.binary && fc.content !== d.doc.getValue()) {
            const c = d.doc.getCursor();
            d.doc.setValue(fc.content); d.doc.setCursor(c); d.savedGen = d.doc.changeGeneration(); d.dirty = false;
          }
        } catch (_) { /* */ }
      } else if (!findNode(p)) app.docs.delete(p);
    }
    buildIndex();
    toast('Yenilendi.');
  };
  $('#fileTree').addEventListener('contextmenu', (e) => { e.preventDefault(); treeContextMenu(e, null); });
  $('#mainSelect').onchange = (e) => setMainFile(e.target.value);
  $('#compilerSelect').onchange = async (e) => {
    app.project.settings.compiler = e.target.value;
    await saveProjectSettings();
    compile();
  };
}

function modeFor(path) {
  const e = ext(path);
  if (['tex', 'sty', 'cls', 'bib', 'ltx', 'dtx', 'ins', 'clo', 'cfg', 'def', 'bbx', 'cbx', 'tikz', 'bst'].includes(e)) return 'stex';
  return null;
}

async function openFile(path) {
  if (!app.project) return;
  const node = findNode(path);
  if (!node) return;
  const e = ext(path);
  app.current = path;
  app.project.settings.last_file = path;
  saveProjectSettings();
  renderTree();
  if (IMG_EXT.includes(e) || ['pdf', 'eps', 'zip', 'gz', 'docx', 'xlsx'].includes(e)) {
    showBinary(path);
    return;
  }
  let d = app.docs.get(path);
  if (!d) {
    let fc;
    try { fc = await invoke('read_file', { root: app.project.root, path }); } catch (err) { toast('Dosya açılamadı: ' + err, 'error'); return; }
    if (fc.binary) { showBinary(path); return; }
    const doc = CodeMirror.Doc(fc.content, modeFor(path));
    d = { doc, encoding: fc.encoding, eol: fc.eol, savedGen: doc.changeGeneration(), dirty: false, timer: null };
    doc.on('change', () => onDocChange(path));
    app.docs.set(path, d);
  }
  if (app.current !== path) return; // bu arada başka dosya seçildi
  $('#imagePreview').classList.add('hidden');
  $('#noFile').classList.add('hidden');
  $('#cmHost').classList.remove('hidden');
  if (app.cm.getDoc() !== d.doc) app.cm.swapDoc(d.doc);
  app.cm.refresh();
  applyMarkers();
  if (edFind.open) edFindRefresh(false, false);
  updateEditorHeader();
  updateOutline();
  updateCursorStatus();
  app.cm.focus();
}

async function showBinary(path) {
  $('#cmHost').classList.add('hidden');
  $('#noFile').classList.add('hidden');
  const box = $('#imagePreview');
  box.classList.remove('hidden');
  box.innerHTML = '';
  const e = ext(path);
  const full = app.project.root + '\\' + path.replace(/\//g, '\\');
  if (IMG_EXT.includes(e)) {
    try {
      const url = await invoke('read_image', { root: app.project.root, path });
      box.appendChild(h('img', { src: url, alt: path }));
    } catch (_) { box.appendChild(h('div', { class: 'muted' }, 'Önizleme yüklenemedi.')); }
  } else {
    box.appendChild(h('div', { class: 'muted' }, 'Bu dosya metin olarak düzenlenemez.'));
  }
  box.appendChild(h('div', {}, h('button', { class: 'btn small', onclick: () => invoke('open_path', { path: full }) }, 'Varsayılan uygulamada aç'),
    ' ', h('button', { class: 'btn small', onclick: () => navigator.clipboard.writeText(path).then(() => toast('Yol kopyalandı: ' + path)) }, 'Yolu kopyala')));
  updateEditorHeader();
  updateOutline();
}

function showNoFile() {
  $('#cmHost').classList.add('hidden');
  $('#imagePreview').classList.add('hidden');
  $('#noFile').classList.remove('hidden');
  $('#currentFile').textContent = '';
  $('#saveState').textContent = '';
}

function updateEditorHeader() {
  $('#currentFile').textContent = app.current || '';
  const d = app.current && app.docs.get(app.current);
  const st = $('#saveState');
  if (!d) { st.textContent = ''; $('#sbEncoding').textContent = ''; return; }
  st.textContent = d.saving ? 'Kaydediliyor…' : d.dirty ? 'Kaydedilmedi' : 'Kaydedildi';
  st.classList.toggle('dirty', d.dirty);
  $('#sbEncoding').textContent = `${d.encoding === 'windows-1254' ? 'Windows-1254' : 'UTF-8'}${d.encoding === 'utf-8-bom' ? ' (BOM)' : ''}, ${d.eol.toUpperCase()}`;
}

function updateCursorStatus() {
  if (!app.current || !app.docs.get(app.current)) { $('#sbCursor').textContent = ''; return; }
  const c = app.cm.getCursor();
  $('#sbCursor').textContent = `Satır ${c.line + 1}, Sütun ${c.ch + 1}`;
}

function onDocChange(path) {
  const d = app.docs.get(path);
  if (!d) return;
  d.dirty = !d.doc.isClean(d.savedGen);
  if (path === app.current) { updateEditorHeader(); scheduleOutline(); if (edFind.open) scheduleEdFind(); }
  clearTimeout(d.timer);
  d.timer = setTimeout(() => saveDoc(path).then(() => {
    if (app.settings.auto_compile && !app.compiling) scheduleAutoCompile();
  }), 700);
}

const scheduleAutoCompile = debounce(() => { if (app.project) compile(); }, 1200);

async function saveDoc(path) {
  const d = app.docs.get(path);
  if (!d || !app.project) return;
  clearTimeout(d.timer);
  if (d.doc.isClean(d.savedGen)) { d.dirty = false; return; }
  const gen = d.doc.changeGeneration();
  d.saving = true;
  if (path === app.current) updateEditorHeader();
  try {
    await invoke('write_file', { root: app.project.root, path, content: d.doc.getValue(), encoding: d.encoding, eol: d.eol });
    d.savedGen = gen;
    d.dirty = !d.doc.isClean(gen);
    indexFile(path, d.doc.getValue());
    if (isGitView()) scheduleGitRefresh();
  } catch (e) {
    toast('Kaydedilemedi: ' + e, 'error', 6000);
  } finally {
    d.saving = false;
    if (path === app.current) updateEditorHeader();
  }
}

async function saveAll() {
  if (!app.project) return;
  for (const p of [...app.docs.keys()]) await saveDoc(p);
}

// ---------------------------------------------------------------- Bul / Değiştir kutusu

const edFind = {
  open: false, matches: [], idx: -1, marks: [], current: null, ann: null, error: false,
  opts: JSON.parse(localStorage.getItem('edFindOpts') || '{"case":false,"word":false,"regex":false}'),
};
const WORD_CHAR = /[\p{L}\p{N}_]/u;
const MAX_MARKS = 3000;

function setupEditorFind() {
  const fi = $('#efFind');
  const ri = $('#efReplace');
  const opt = (id, key) => {
    const b = $(id);
    b.classList.toggle('on', !!edFind.opts[key]);
    b.addEventListener('mousedown', (e) => e.preventDefault()); // odak kutuda kalsın
    b.addEventListener('click', () => toggleEdOpt(key));
  };
  opt('#efCase', 'case'); opt('#efWord', 'word'); opt('#efRegex', 'regex');
  fi.addEventListener('input', () => edFindRefresh(false));
  const keys = (e, isReplace) => {
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeEditorFind(); }
    else if (e.key === 'Enter' && e.ctrlKey && e.altKey) { e.preventDefault(); edReplaceAll(); }
    else if (e.key === 'Enter' && isReplace && !e.shiftKey) { e.preventDefault(); edReplaceOne(); }
    else if (e.key === 'Enter' || e.key === 'F3') { e.preventDefault(); edFindStep(e.shiftKey ? -1 : 1); }
    else if (e.altKey && ['c', 'w', 'r'].includes(e.key.toLowerCase())) {
      e.preventDefault();
      toggleEdOpt({ c: 'case', w: 'word', r: 'regex' }[e.key.toLowerCase()]);
    }
  };
  fi.addEventListener('keydown', (e) => keys(e, false));
  ri.addEventListener('keydown', (e) => keys(e, true));
  $('#efPrev').onclick = () => edFindStep(-1);
  $('#efNext').onclick = () => edFindStep(1);
  $('#efClose').onclick = () => closeEditorFind();
  $('#efToggle').onclick = () => setReplaceVisible($('#efReplaceRow').classList.contains('hidden'));
  $('#efReplaceOne').onclick = () => edReplaceOne();
  $('#efReplaceAll').onclick = () => edReplaceAll();
}

function toggleEdOpt(key) {
  edFind.opts[key] = !edFind.opts[key];
  localStorage.setItem('edFindOpts', JSON.stringify(edFind.opts));
  $({ case: '#efCase', word: '#efWord', regex: '#efRegex' }[key]).classList.toggle('on', edFind.opts[key]);
  edFindRefresh(false);
}

function setReplaceVisible(show) {
  $('#efReplaceRow').classList.toggle('hidden', !show);
  $('#efToggle').textContent = show ? '▾' : '▸';
  $('#edFind').classList.toggle('with-replace', show);
}

function openEditorFind(replace) {
  if (!app.current || !app.docs.get(app.current)) return;
  const box = $('#edFind');
  const fi = $('#efFind');
  const wasOpen = edFind.open;
  box.classList.remove('hidden');
  edFind.open = true;
  const sel = app.cm.getSelection();
  if (sel && !sel.includes('\n') && sel.length < 200) fi.value = sel;
  if (replace) setReplaceVisible(true);
  else if (!wasOpen) setReplaceVisible(false);
  const target = replace && fi.value ? $('#efReplace') : fi;
  target.focus(); target.select();
  edFindRefresh(true);
}

function closeEditorFind() {
  edFind.open = false;
  $('#edFind').classList.add('hidden');
  clearEdFindMarks();
  edFind.matches = []; edFind.idx = -1;
  app.cm.focus();
}

function clearEdFindMarks() {
  for (const m of edFind.marks) m.clear();
  edFind.marks = [];
  if (edFind.current) { edFind.current.clear(); edFind.current = null; }
  if (edFind.ann) { edFind.ann.clear(); edFind.ann = null; }
}

function edFindRegex() {
  const q = $('#efFind').value;
  if (!q) return null;
  const src = edFind.opts.regex ? q : q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  try { return new RegExp(src, 'gu' + (edFind.opts.case ? '' : 'i')); } catch (_) { return 'invalid'; }
}

// Eşleşmeleri yeniden hesaplar. near=true ise imlecin bulunduğu yerden sonraki eşleşmeyi seçer.
function edFindRefresh(near, select = true) {
  const cm = app.cm;
  const doc = cm.getDoc();
  clearEdFindMarks();
  edFind.matches = [];
  edFind.error = false;
  const re = edFindRegex();
  if (re === 'invalid') { edFind.error = true; edFind.idx = -1; updateEdFindCount(); return; }
  if (re) {
    doc.eachLine((lh) => {
      if (edFind.matches.length >= 20000) return;
      const text = lh.text;
      const line = doc.getLineNumber(lh);
      re.lastIndex = 0;
      let m;
      while ((m = re.exec(text))) {
        if (!m[0].length) { re.lastIndex++; continue; }
        const a = m.index; const b = a + m[0].length;
        if (edFind.opts.word && ((a > 0 && WORD_CHAR.test(text[a - 1])) || (b < text.length && WORD_CHAR.test(text[b])))) continue;
        edFind.matches.push({ from: { line, ch: a }, to: { line, ch: b } });
      }
    });
  }
  cm.operation(() => {
    for (const m of edFind.matches.slice(0, MAX_MARKS)) edFind.marks.push(doc.markText(m.from, m.to, { className: 'cm-find-hl' }));
  });
  if (edFind.matches.length && cm.annotateScrollbar) {
    edFind.ann = cm.annotateScrollbar({ className: 'ef-scroll-mark' });
    edFind.ann.update(edFind.matches.slice(0, MAX_MARKS));
  }
  // Seçili eşleşme: imlece en yakın sonraki
  const cur = doc.getCursor('from');
  if (!edFind.matches.length) edFind.idx = -1;
  else {
    const i = edFind.matches.findIndex((m) => CodeMirror.cmpPos(m.from, cur) >= 0);
    edFind.idx = i < 0 ? 0 : i;
  }
  updateEdFindCount();
  if (edFind.idx >= 0 && select) selectEdMatch(near);
}
const scheduleEdFind = debounce(() => { if (edFind.open) edFindRefresh(false, false); }, 250);

function updateEdFindCount() {
  const el = $('#efCount');
  const n = edFind.matches.length;
  const q = $('#efFind').value;
  el.classList.toggle('none', !!q && (!n || edFind.error));
  el.textContent = edFind.error ? 'Geçersiz ifade' : !q ? '' : n ? `${edFind.idx + 1} / ${n}` : 'Sonuç yok';
  $('#efReplaceOne').disabled = !n;
  $('#efReplaceAll').disabled = !n;
}

function selectEdMatch(scroll = true) {
  const m = edFind.matches[edFind.idx];
  if (!m) return;
  const cm = app.cm;
  if (edFind.current) edFind.current.clear();
  edFind.current = cm.getDoc().markText(m.from, m.to, { className: 'cm-find-current' });
  cm.getDoc().setSelection(m.from, m.to, { scroll: false });
  if (scroll) cm.scrollIntoView({ from: m.from, to: m.to }, cm.getScrollInfo().clientHeight / 3);
}

function edFindStep(dir) {
  if (!edFind.open) { openEditorFind(false); return; }
  const n = edFind.matches.length;
  if (!n) return;
  edFind.idx = (edFind.idx + dir + n) % n;
  updateEdFindCount();
  selectEdMatch(true);
}

function edReplacementFor(text) {
  const rep = $('#efReplace').value;
  if (!edFind.opts.regex) return rep;
  const re = edFindRegex();
  if (!re || re === 'invalid') return rep;
  return text.replace(new RegExp(re.source, re.flags.replace('g', '')), rep);
}

function edReplaceOne() {
  const m = edFind.matches[edFind.idx];
  if (!m) return;
  const doc = app.cm.getDoc();
  const text = doc.getRange(m.from, m.to);
  const r = edReplacementFor(text);
  doc.replaceRange(r, m.from, m.to, '+replace');
  const after = { line: m.from.line, ch: m.from.ch + r.length };
  doc.setCursor(after);
  edFindRefresh(false);
  if (edFind.matches.length) {
    const i = edFind.matches.findIndex((x) => CodeMirror.cmpPos(x.from, after) >= 0);
    edFind.idx = i < 0 ? 0 : i;
    updateEdFindCount();
    selectEdMatch(true);
  }
}

function edReplaceAll() {
  const n = edFind.matches.length;
  if (!n) return;
  const doc = app.cm.getDoc();
  const cursor = doc.getCursor();
  const reps = edFind.matches.map((m) => edReplacementFor(doc.getRange(m.from, m.to)));
  // Tek seferde değiştir: tek Ctrl+Z ile geri alınabilir
  doc.setSelections(edFind.matches.map((m) => ({ anchor: m.from, head: m.to })), 0, { scroll: false });
  doc.replaceSelections(reps, 'around', '+replaceall');
  doc.setCursor(cursor);
  edFindRefresh(false);
  toast(`${n} eşleşme değiştirildi.`, 'ok');
}

// ---------------------------------------------------------------- Biçimlendirme

function wrapSelection(before, after, placeholder = '') {
  const cm = app.cm;
  const sel = cm.getSelection();
  if (sel) {
    cm.replaceSelection(before + sel + after, 'around');
  } else {
    const c = cm.getCursor();
    cm.replaceRange(before + placeholder + after, c);
    cm.setSelection({ line: c.line, ch: c.ch + before.length }, { line: c.line, ch: c.ch + before.length + placeholder.length });
  }
  cm.focus();
}

function insertSnippet(text) {
  // '|' imleç konumu; satır girintisi korunur
  const cm = app.cm;
  const c = cm.getCursor();
  const indent = (cm.getLine(c.line).match(/^\s*/) || [''])[0];
  const lines = text.split('\n').map((l, i) => (i === 0 ? l : indent + l));
  const full = lines.join('\n');
  const idx = full.indexOf('|');
  const clean = full.replace('|', '');
  const startIdx = cm.indexFromPos(c);
  cm.replaceSelection(clean);
  cm.setCursor(cm.posFromIndex(startIdx + (idx >= 0 ? idx : clean.length)));
  cm.focus();
}

async function formatAction(kind) {
  if (!app.current || !app.docs.get(app.current)) return;
  const cm = app.cm;
  const sel = cm.getSelection();
  switch (kind) {
    case 'bold': return wrapSelection('\\textbf{', '}');
    case 'italic': return wrapSelection('\\textit{', '}');
    case 'math': return wrapSelection('$', '$');
    case 'section': return wrapSelection('\\section{', '}', sel ? '' : 'Başlık');
    case 'itemize': return insertSnippet(`\\begin{itemize}\n    \\item ${sel || '|'}\n\\end{itemize}`);
    case 'enumerate': return insertSnippet(`\\begin{enumerate}\n    \\item ${sel || '|'}\n\\end{enumerate}`);
    case 'equation': return insertSnippet(`\\begin{equation}\n    ${sel || '|'}\n    \\label{eq:}\n\\end{equation}`);
    case 'table': return insertSnippet('\\begin{table}[htbp]\n    \\centering\n    \\caption{|}\n    \\label{tab:}\n    \\begin{tabular}{|l|c|r|}\n        \\hline\n        Başlık 1 & Başlık 2 & Başlık 3 \\\\\n        \\hline\n        a & b & c \\\\\n        \\hline\n    \\end{tabular}\n\\end{table}');
    case 'figure': return figureDialog();
    case 'cite': insertSnippet('\\cite{|}'); return showLatexHint(cm, true);
    case 'ref': insertSnippet('\\ref{|}'); return showLatexHint(cm, true);
    case 'comment': cm.toggleComment(); return cm.focus();
    case 'find': return openEditorFind(false);
  }
}

function figureDialog() {
  const images = allFiles().filter((p) => [...IMG_EXT, 'pdf', 'eps'].includes(ext(p)));
  if (!images.length) {
    insertSnippet('\\begin{figure}[htbp]\n    \\centering\n    \\includegraphics[width=0.8\\linewidth]{|}\n    \\caption{}\n    \\label{fig:}\n\\end{figure}');
    toast('Projede resim yok. Resim eklemek için dosya panelindeki Ekle düğmesini kullanın.');
    return;
  }
  const sel = h('select', {}, images.map((p) => h('option', { value: p }, p)));
  const width = h('select', {}, [['0.5', '%50'], ['0.8', '%80'], ['1', '%100']].map(([v, l]) => h('option', { value: v, selected: v === '0.8' }, l)));
  const caption = h('input', { class: 'input', placeholder: 'Şekil açıklaması' });
  openModal({
    title: 'Şekil ekle',
    body: h('div', {}, h('div', { class: 'form-row' }, h('label', {}, 'Resim'), sel), h('div', { class: 'form-row' }, h('label', {}, 'Genişlik'), width),
      h('div', { class: 'form-row' }, h('label', {}, 'Açıklama'), caption)),
    buttons: [{ label: 'Vazgeç' }, {
      label: 'Ekle', primary: true, action: () => {
        const p = sel.value;
        const stem = baseName(p).replace(/\.[^.]+$/, '');
        const w = width.value === '1' ? '\\linewidth' : `${width.value}\\linewidth`;
        insertSnippet(`\\begin{figure}[htbp]\n    \\centering\n    \\includegraphics[width=${w}]{${p}}\n    \\caption{${caption.value.replace(/[{}]/g, '') || '|'}}\n    \\label{fig:${stem.replace(/[^A-Za-z0-9_-]/g, '')}}\n\\end{figure}`);
      },
    }],
  });
}

// ---------------------------------------------------------------- Otomatik tamamlama

function showLatexHint(cm, explicit) {
  cm.showHint({ hint: latexHint, completeSingle: false, closeCharacters: /[\s()\[\]{};>,]/ });
}

function makeItem(text, display, detail, apply) {
  return {
    text, displayText: display,
    render: (el) => { el.appendChild(document.createTextNode(display)); if (detail) el.appendChild(h('span', { class: 'hint-detail' }, detail)); },
    hint: apply,
  };
}

function latexHint(cm) {
  const cur = cm.getCursor();
  const line = cm.getLine(cur.line);
  const before = line.slice(0, cur.ch);
  const after = line.slice(cur.ch);
  let m;
  const argItems = (prefix, list, detailFn) => {
    const from = { line: cur.line, ch: cur.ch - prefix.length };
    const p = prefix.toLowerCase();
    const items = list.filter((x) => x.toLowerCase().includes(p)).sort((a, b) => (a.toLowerCase().startsWith(p) ? 0 : 1) - (b.toLowerCase().startsWith(p) ? 0 : 1)).slice(0, 80)
      .map((x) => makeItem(x, x, detailFn ? detailFn(x) : '', (cm2) => {
        const closing = after.startsWith('}') ? '' : '}';
        cm2.replaceRange(x + closing, from, cur);
        cm2.setCursor({ line: cur.line, ch: from.ch + x.length + 1 });
      }));
    return items.length ? { list: items, from, to: cur } : null;
  };
  if ((m = before.match(/\\(?:ref|eqref|autoref|cref|Cref|pageref|nameref|vref)\{([^}]*)$/))) {
    return argItems(m[1], [...new Set([...app.labels.values()].flat())], () => 'etiket');
  }
  if ((m = before.match(/\\(?:cite[tp]?|parencite|textcite|autocite|footcite|nocite|citeauthor|citeyear)(?:\[[^\]]*\])*\{(?:[^}]*,\s*)?([^,}]*)$/))) {
    return argItems(m[1], [...new Set([...app.citeKeys.values()].flat())], () => 'kaynak');
  }
  if ((m = before.match(/\\usepackage(?:\[[^\]]*\])?\{(?:[^}]*,\s*)?([^,}]*)$/))) {
    return argItems(m[1], window.LATEX_PACKAGES, () => 'paket');
  }
  if ((m = before.match(/\\(input|include|includegraphics|bibliography|addbibresource)(?:\[[^\]]*\])?\{([^}]*)$/))) {
    const kind = m[1];
    const files = allFiles().filter((p) => {
      const e = ext(p);
      if (kind === 'includegraphics') return [...IMG_EXT, 'pdf', 'eps'].includes(e);
      if (kind === 'bibliography' || kind === 'addbibresource') return e === 'bib';
      return e === 'tex';
    }).map((p) => (kind === 'input' || kind === 'include' || kind === 'bibliography') ? p.replace(/\.(tex|bib)$/, '') : p);
    return argItems(m[2], files, () => 'dosya');
  }
  if ((m = before.match(/\\(begin|end)\{([^}]*)$/))) {
    const isBegin = m[1] === 'begin';
    const prefix = m[2];
    const from = { line: cur.line, ch: cur.ch - prefix.length };
    const p = prefix.toLowerCase();
    const items = window.LATEX_ENVIRONMENTS.filter(([env]) => env.toLowerCase().startsWith(p)).map(([env, desc, body]) => makeItem(env, env, desc, (cm2) => {
      const to = after.startsWith('}') ? { line: cur.line, ch: cur.ch + 1 } : cur;
      if (!isBegin) { cm2.replaceRange(env + '}', from, to); return; }
      const indent = (line.match(/^\s*/) || [''])[0];
      const inner = (body || '').split('\n').map((l) => indent + '    ' + l).join('\n');
      const text = `${env}}\n${inner}\n${indent}\\end{${env}}`;
      cm2.replaceRange(text, from, to);
      const firstLine = (body || '').split('\n')[0];
      cm2.setCursor({ line: cur.line + 1, ch: indent.length + 4 + firstLine.length });
    }));
    return items.length ? { list: items, from, to: cur } : null;
  }
  if ((m = before.match(/\\([A-Za-z]*\*?)$/))) {
    const prefix = '\\' + m[1];
    const from = { line: cur.line, ch: cur.ch - prefix.length };
    const p = prefix.toLowerCase();
    const items = window.LATEX_COMMANDS.filter(([c]) => c.toLowerCase().startsWith(p) && c !== prefix).slice(0, 60).map(([c, ins, desc]) => makeItem(c, c, desc, (cm2) => {
      const idx = ins.indexOf('|');
      const clean = ins.replace('|', '');
      cm2.replaceRange(clean, from, cur);
      const pos = cm2.posFromIndex(cm2.indexFromPos(from) + (idx >= 0 ? idx : clean.length));
      cm2.setCursor(pos);
      if (/\\(ref|eqref|cite|autoref|cref|pageref|usepackage|input|include|begin|includegraphics)/.test(c)) setTimeout(() => showLatexHint(cm2, true), 10);
    }));
    return items.length ? { list: items, from, to: cur } : null;
  }
  return null;
}

// ---------------------------------------------------------------- Etiket / kaynak dizini

function indexFile(path, text) {
  const e = ext(path);
  if (e === 'tex') {
    const labels = [];
    const re = /\\label\{([^}]+)\}/g; let m;
    const clean = text.split('\n').map((l) => l.replace(/(^|[^\\])%.*$/, '$1')).join('\n');
    while ((m = re.exec(clean))) labels.push(m[1]);
    app.labels.set(path, labels);
    const items = [];
    const re2 = /\\bibitem(?:\[[^\]]*\])?\{([^}]+)\}/g;
    while ((m = re2.exec(clean))) items.push(m[1]);
    app.citeKeys.set(path, items);
  } else if (e === 'bib') {
    const keys = [];
    const re = /@\s*(\w+)\s*[{(]\s*([^,\s]+)\s*,/g; let m;
    while ((m = re.exec(text))) if (!['comment', 'string', 'preamble'].includes(m[1].toLowerCase())) keys.push(m[2]);
    app.citeKeys.set(path, keys);
  }
}

async function buildIndex() {
  if (!app.project) return;
  const root = app.project.root;
  const files = allFiles().filter((p) => ['tex', 'bib'].includes(ext(p))).slice(0, 300);
  for (const p of files) {
    if (!app.project || app.project.root !== root) return;
    const d = app.docs.get(p);
    if (d) { indexFile(p, d.doc.getValue()); continue; }
    const n = findNode(p);
    if (n && n.size > 3_000_000) continue;
    try { const fc = await invoke('read_file', { root, path: p }); if (!fc.binary) indexFile(p, fc.content); } catch (_) { /* */ }
  }
}

// ---------------------------------------------------------------- Ana hat (outline)

function updateOutline() {
  const host = $('#outline');
  host.innerHTML = '';
  const d = app.current && app.docs.get(app.current);
  if (!d || ext(app.current) !== 'tex') { host.appendChild(h('div', { class: 'ol-empty' }, '—')); return; }
  const levels = { part: 0, chapter: 0, section: 1, subsection: 2, subsubsection: 3, paragraph: 4, frametitle: 2 };
  const re = /^[^%]*?\\(part|chapter|section|subsection|subsubsection|paragraph|frametitle)\*?(?:\[[^\]]*\])?\{(.*)$/;
  const items = [];
  d.doc.eachLine((lh) => {
    const m = lh.text.match(re);
    if (m) {
      let title = m[2]; let depth = 1; let out = '';
      for (const ch of title) { if (ch === '{') depth++; if (ch === '}') { depth--; if (depth === 0) break; } out += ch; }
      items.push({ line: d.doc.getLineNumber(lh), level: levels[m[1]], title: out.replace(/\\[a-zA-Z]+\s*/g, '').replace(/[{}~]/g, ' ').trim() || m[1] });
    }
  });
  if (!items.length) { host.appendChild(h('div', { class: 'ol-empty' }, 'Bu dosyada bölüm yok.')); return; }
  const minLevel = Math.min(...items.map((i) => i.level));
  for (const it of items) {
    host.appendChild(h('div', {
      class: 'ol-item l' + (it.level - minLevel), style: `padding-left:${12 + (it.level - minLevel) * 12}px`, title: it.title,
      onclick: () => gotoLine(app.current, it.line + 1),
    }, it.title));
  }
}
const scheduleOutline = debounce(updateOutline, 600);

async function gotoLine(path, line, flash = true) {
  if (!path) return;
  if (app.current !== path || !app.docs.get(path)) await openFile(path);
  if (app.current !== path) return;
  const cm = app.cm;
  const l = Math.max(0, Math.min(cm.lineCount() - 1, (line || 1) - 1));
  cm.setCursor({ line: l, ch: 0 });
  const top = cm.charCoords({ line: l, ch: 0 }, 'local').top;
  cm.scrollTo(null, top - cm.getScrollInfo().clientHeight / 3);
  if (flash) {
    const lh = cm.addLineClass(l, 'background', 'cm-flash-line');
    setTimeout(() => cm.removeLineClass(lh, 'background', 'cm-flash-line'), 1500);
  }
  cm.focus();
}

// ---------------------------------------------------------------- Hata işaretleri

let markedLines = [];
function applyMarkers() {
  const cm = app.cm;
  cm.clearGutter('gutter-markers');
  for (const lh of markedLines) { cm.removeLineClass(lh, 'background', 'cm-error-line'); cm.removeLineClass(lh, 'background', 'cm-warn-line'); }
  markedLines = [];
  const issues = (app.issuesByFile.get(app.current) || []).filter((x) => x.line && x.level !== 'typesetting');
  const byLine = new Map();
  for (const it of issues) {
    const arr = byLine.get(it.line) || [];
    arr.push(it); byLine.set(it.line, arr);
  }
  for (const [line, arr] of byLine) {
    const l = line - 1;
    if (l < 0 || l >= cm.lineCount()) continue;
    const isErr = arr.some((x) => x.level === 'error');
    const mk = h('div', { class: 'gm ' + (isErr ? 'error' : 'warning'), title: arr.map((x) => x.message).join('\n') }, isErr ? '●' : '▲');
    cm.setGutterMarker(l, 'gutter-markers', mk);
    const lh = cm.addLineClass(l, 'background', isErr ? 'cm-error-line' : 'cm-warn-line');
    markedLines.push(lh);
  }
}

// ====================================================================== Derleme

function setStatusChip(kind, text) {
  const chip = $('#statusChip');
  chip.className = 'status-chip ' + ({ ok: 'ok', err: 'err', warn: 'warn', busy: 'busy' }[kind] || '');
  chip.textContent = text || 'Derlenmedi';
}

function onCompileOutput(text) {
  app.outputLog += text;
  const live = $('#liveOutput');
  const lines = text.split('\n').filter((l) => l.trim());
  for (const l of lines) live.prepend(h('div', l.startsWith('!') ? { class: 'err' } : {}, l));
  while (live.childNodes.length > 8) live.lastChild.remove();
  const out = $('#tab-output');
  if (!out.classList.contains('hidden')) { out.textContent = app.outputLog; }
}

async function compile(clean = false) {
  if (!app.project) return;
  if (app.compiling) { app.pendingCompile = true; return; }
  const main = app.project.settings.main_file;
  if (!main) { toast('Derlenecek ana .tex dosyası yok. Bir .tex dosyasına sağ tıklayıp "Ana dosya yap" seçin.', 'error', 5000); return; }
  if (!engineReady()) {
    const ok = await installEngineDialog();
    if (!ok) return;
  }
  await saveAll();
  app.compiling = true;
  app.pendingCompile = false;
  app.outputLog = '';
  $('#liveOutput').innerHTML = '';
  const btn = $('#btnCompile');
  btn.classList.add('running'); $('.lbl', btn).textContent = 'Derleniyor';
  setStatusChip('busy', 'Derleniyor…');
  $('#progressBar').classList.remove('hidden');
  const overlayTimer = setTimeout(() => $('#compileOverlay').classList.remove('hidden'), 700);
  let res;
  try {
    res = await invoke('compile', {
      req: { root: app.project.root, main_file: main, compiler: app.project.settings.compiler || 'auto', clean, shell_escape: !!app.project.settings.shell_escape },
    });
  } catch (e) {
    res = { status: 'failure', entries: [{ level: 'error', message: String(e), context: '' }], log: '', output: app.outputLog, notes: [], engine: '', duration_ms: 0 };
  }
  clearTimeout(overlayTimer);
  $('#compileOverlay').classList.add('hidden');
  $('#progressBar').classList.add('hidden');
  btn.classList.remove('running'); $('.lbl', btn).textContent = 'Derle';
  app.compiling = false;
  if (!app.project) return;

  if (res.entries.length === 1 && res.entries[0].message === 'NO_ENGINE') {
    setStatusChip('err', 'Motor yok');
    await refreshEngine(true);
    if (await installEngineDialog()) compile(clean);
    return;
  }
  app.lastResult = res;
  if (!app.outputLog) app.outputLog = res.output || '';
  if (res.engine) $('#sbEngine').textContent = `${res.engine}, ${(res.duration_ms / 1000).toFixed(1).replace('.', ',')} sn`;

  app.issuesByFile.clear();
  for (const e of res.entries) {
    if (!e.file) continue;
    const arr = app.issuesByFile.get(e.file) || [];
    arr.push(e); app.issuesByFile.set(e.file, arr);
  }
  const errs = res.entries.filter((e) => e.level === 'error').length;
  const warns = res.entries.filter((e) => e.level === 'warning').length;
  if (res.status === 'cancelled') setStatusChip('warn', 'Durduruldu');
  else if (res.status === 'failure') setStatusChip('err', `PDF üretilemedi${errs ? `, ${errs} hata` : ''}`);
  else if (errs) setStatusChip('err', `${errs} hata${warns ? `, ${warns} uyarı` : ''}`);
  else if (warns) setStatusChip('warn', `Derlendi, ${warns} uyarı`);
  else setStatusChip('ok', 'Derlendi');

  renderIssues();
  renderTree();
  if (app.current) applyMarkers();

  if (res.pdf && (res.pdf_fresh || !app.pdf.doc)) {
    await loadPdf(res.pdf);
  }
  if (res.status === 'failure' && res.status !== 'cancelled') showLogs('issues');
  if (app.pendingCompile) { app.pendingCompile = false; compile(); }
}

const ERROR_HINTS = [
  [/Undefined control sequence/i, 'Tanımsız komut. Komut adında yazım hatası olabilir ya da komutu tanımlayan paket <code>\\usepackage{…}</code> ile yüklenmemiş.'],
  [/Missing \$ inserted/i, 'Matematik kipi dışında matematik ifadesi kullanılmış (ör. <code>_</code>, <code>^</code>, <code>\\alpha</code>). İfadeyi <code>$…$</code> içine alın; metinde alt çizgi için <code>\\_</code> yazın.'],
  [/File `?([^']+)'? not found/i, 'Dosya bulunamadı. Bir paket eksikse aşağıdaki düğmeyle kurabilirsiniz; proje dosyasıysa adını ve klasörünü kontrol edin.'],
  [/Environment (\S+) undefined/i, 'Bu ortam tanımlı değil. Ortamı sağlayan paketi yüklediğinizden emin olun.'],
  [/Missing \} inserted|Extra \}|Too many \}'s|Missing \{ inserted|Runaway argument|File ended while scanning/i, 'Süslü parantezler dengesiz. Açılan her <code>{</code> için bir <code>}</code> olmalı.'],
  [/Misplaced alignment tab character &/i, '<code>&amp;</code> yalnızca tablo ve hizalama ortamlarında kullanılabilir. Metinde <code>\\&amp;</code> yazın.'],
  [/\\begin\{([^}]+)\} on input line \d+ ended by \\end\{([^}]+)\}/i, '<code>\\begin</code> ve <code>\\end</code> eşleşmiyor; ortamlar doğru sırayla kapatılmalı.'],
  [/Missing \\begin\{document\}/i, '<code>\\begin{document}</code> eksik ya da önsözde (preamble) metin var.'],
  [/Citation .* undefined/i, 'Kaynak bulunamadı. Anahtarın .bib dosyasında olduğundan ve <code>\\bibliography{…}</code> komutunun doğru olduğundan emin olun.'],
  [/Reference .* undefined/i, 'Bu etikete (<code>\\label</code>) sahip bir öğe yok. Etiket adını kontrol edin.'],
  [/There were undefined references/i, 'Bazı atıflar çözülemedi. Etiket/kaynak adlarını kontrol edin.'],
  [/Fontta karakter yok|Missing character/i, 'Kullanılan yazı tipinde bu karakter yok. XeLaTeX/Tectonic ile <code>\\usepackage{fontspec}</code> kullanın ya da pdfLaTeX\'te <code>\\usepackage[T1]{fontenc}</code> ekleyin.'],
  [/Overfull \\hbox/i, 'Satır kenar boşluğuna taşıyor. Genellikle bölünemeyen uzun bir kelime veya URL\'den kaynaklanır; görünümü bozmuyorsa yok sayılabilir.'],
  [/Underfull \\hbox/i, 'Satır yeterince dolu değil (genellikle zararsızdır).'],
  [/Label .* multiply defined/i, 'Aynı etiket birden fazla kez tanımlanmış.'],
  [/Unicode character .* not set up for use with LaTeX/i, 'Bu Unicode karakter pdfLaTeX\'te tanımlı değil. Derleyiciyi XeLaTeX/Tectonic yapın veya karakteri LaTeX komutuyla yazın.'],
  [/Paragraph ended before/i, 'Bir komutun argümanı içinde boş satır var ya da parantez kapanmamış.'],
  [/Double subscript|Double superscript/i, 'Ardışık alt/üst simge kullanımı: <code>x_{a_b}</code> gibi gruplayın.'],
  [/Illegal unit of measure/i, 'Uzunluk biriminde hata (ör. <code>cm</code>, <code>pt</code>, <code>\\linewidth</code>).'],
  [/Option clash for package/i, 'Bir paket farklı seçeneklerle iki kez yüklenmiş.'],
  [/Package keyval Error|Missing \\endcsname/i, 'Türkçe <code>babel</code> kullanıyorsanız <code>=</code> karakteri kısaltma olarak etkin olabilir ve biblatex/TikZ gibi paketleri bozar. <code>\\usepackage[turkish,shorthands=:!]{babel}</code> yazın.'],
  [/run Biber|Biber|\.bcf/i, 'Belge biblatex\'i Biber ile kullanıyor. Tectonic Biber çalıştıramaz: <code>\\usepackage[backend=bibtex]{biblatex}</code> yazın ya da MiKTeX/TeX Live kurup derleyiciyi pdfLaTeX yapın.'],
];

function hintFor(msg) {
  for (const [re, hint] of ERROR_HINTS) if (re.test(msg)) return hint;
  return null;
}

function renderIssues() {
  const host = $('#tab-issues');
  host.innerHTML = '';
  const res = app.lastResult;
  $('#tab-rawlog').textContent = res ? (res.log || '(Günlük dosyası yok)') : '';
  $('#tab-output').textContent = app.outputLog;
  if (!res) return;
  const showBad = $('#showBadBoxes').checked;
  const errs = res.entries.filter((e) => e.level === 'error');
  const warns = res.entries.filter((e) => e.level === 'warning');
  const boxes = res.entries.filter((e) => e.level === 'typesetting');
  host.appendChild(h('div', { class: 'issues-summary' },
    h('span', { class: errs.length ? 'n-err' : '' }, h('b', {}, errs.length), ' hata'),
    h('span', {}, h('b', {}, warns.length), ' uyarı'),
    h('span', {}, h('b', {}, boxes.length), ' kutu uyarısı'),
    h('span', { class: 'spacer' }),
    h('span', {}, `${res.engine || ''}, ${(res.duration_ms / 1000).toFixed(1).replace('.', ',')} sn`),
    h('button', { class: 'btn small', onclick: () => compile(true), title: 'Ara dosyaları silip baştan derler' }, 'Temizleyip yeniden derle')));
  for (const n of res.notes || []) host.appendChild(h('div', { class: 'notes' }, n));
  const list = [...errs, ...warns, ...(showBad ? boxes : [])];
  if (!list.length) {
    host.appendChild(h('div', { class: 'ok-box' }, res.status === 'success' ? 'Hata veya uyarı yok.' : 'Gösterilecek sorun yok.'));
    return;
  }
  for (const e of list) host.appendChild(issueCard(e));
}

function issueCard(e) {
  const kindLabel = { error: 'Hata', warning: 'Uyarı', typesetting: 'Kutu' }[e.level] || e.level;
  const loc = e.file ? `${e.file}${e.line ? ':' + e.line : ''}` : (e.source ? `${e.source}${e.line ? ':' + e.line : ''}` : '');
  const body = h('div', { class: 'issue-body hidden' });
  const hint = hintFor(e.message);
  if (hint) body.appendChild(h('div', { class: 'issue-hint', html: hint }));
  if (e.missing && /\.(sty|cls)$/i.test(e.missing)) {
    const pkg = e.missing.replace(/\.(sty|cls)$/i, '');
    body.appendChild(h('div', { style: 'margin:6px 0' }, h('button', { class: 'btn small primary', onclick: (ev) => { ev.stopPropagation(); openPackages(pkg, true); } }, `${pkg} paketini kur`)));
  }
  if (e.context) body.appendChild(h('pre', {}, e.context));
  const card = h('div', { class: 'issue ' + e.level },
    h('div', {
      class: 'issue-head', onclick: () => {
        if (e.file && e.line) gotoLine(e.file, e.line);
        else if (e.file) openFile(e.file);
        body.classList.toggle('hidden');
      },
    },
    h('span', { class: 'issue-kind' }, kindLabel),
    h('span', { class: 'issue-msg' }, e.message),
    loc ? h('span', { class: 'issue-loc' + (e.file ? ' link' : '') }, loc) : null),
    body);
  if (e.level === 'error' && (hint || e.missing)) body.classList.remove('hidden');
  return card;
}

function showLogs(tab) {
  $('#logsPanel').classList.remove('hidden');
  $$('.tab').forEach((t) => t.classList.toggle('active', t.dataset.tab === tab));
  $$('.tab-page').forEach((p) => p.classList.toggle('hidden', p.id !== 'tab-' + tab));
  if (tab === 'output') $('#tab-output').textContent = app.outputLog;
}

// ====================================================================== PDF görüntüleyici

app.pdf = { doc: null, path: null, scale: 1, pages: [], gen: 0, observer: null, zoom: localStorage.getItem('pdfZoom') || 'page-width' };

function setupPdf() {
  pdfjsLib.GlobalWorkerOptions.workerSrc = 'vendor/pdfjs/pdf.worker.min.js';
  const container = $('#pdfContainer');
  $('#zoomSelect').value = app.pdf.zoom;
  $('#zoomSelect').onchange = (e) => setZoom(e.target.value);
  $('#btnZoomIn').onclick = () => stepZoom(1.15);
  $('#btnZoomOut').onclick = () => stepZoom(1 / 1.15);
  container.addEventListener('wheel', (e) => {
    if (!e.ctrlKey) return; // normal tekerlek / iki parmak kaydırma: tarayıcı kendisi kaydırır
    e.preventDefault();
    // Touchpad sıkıştırması küçük, fare tekerleği büyük deltaY üretir; ikisi de orantılı yakınlaşır
    const dy = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY;
    zoomAt(Math.exp(-Math.max(-60, Math.min(60, dy)) * 0.0045), e.clientX, e.clientY);
  }, { passive: false });
  container.addEventListener('pointerdown', () => { app.lastArea = 'pdf'; });
  $('#btnPdfFind').onclick = () => openPdfSearch();
  const fi = $('#pdfFindInput');
  fi.addEventListener('input', debounce(() => runPdfSearch(fi.value), 180));
  fi.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === 'F3') { e.preventDefault(); stepPdfMatch(e.shiftKey ? -1 : 1); }
    else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closePdfSearch(); }
  });
  $('#pdfFindPrev').onclick = () => stepPdfMatch(-1);
  $('#pdfFindNext').onclick = () => stepPdfMatch(1);
  $('#pdfFindClose').onclick = () => closePdfSearch();
  container.addEventListener('scroll', debounce(updatePageIndicator, 60));
  $('#pageInput').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { const n = parseInt(e.target.value, 10); if (n) scrollToPage(n); e.target.blur(); }
  });
  new ResizeObserver(debounce(() => {
    if (app.pdf.doc && (app.pdf.zoom === 'page-width' || app.pdf.zoom === 'page-fit')) relayout();
  }, 150)).observe(container);
  $('#statusChip').onclick = () => {
    if ($('#logsPanel').classList.contains('hidden')) showLogs('issues'); else $('#logsPanel').classList.add('hidden');
  };
  $('#btnCloseLogs').onclick = () => $('#logsPanel').classList.add('hidden');
  $$('.tab').forEach((t) => (t.onclick = () => showLogs(t.dataset.tab)));
  $('#showBadBoxes').onchange = renderIssues;
  $('#btnSyncToPdf').onclick = syncToPdf;
  $('#btnDownloadPdf').onclick = exportPdf;
  $('#btnOpenPdfExternal').onclick = () => { if (app.pdf.path) invoke('open_path', { path: app.pdf.path }); else toast('Önce derleyin.'); };
}

function resetPdf() {
  app.pdf.gen++;
  if (app.pdf.doc) { try { app.pdf.doc.destroy(); } catch (_) { /* */ } }
  app.pdf.doc = null; app.pdf.path = null; app.pdf.pages = [];
  $('#pdfViewer').innerHTML = '';
  $('#pdfEmpty').classList.remove('hidden');
  $('#pageCount').textContent = '0'; $('#pageInput').value = '0';
}

function computeScale(baseViewport) {
  const z = app.pdf.zoom;
  const container = $('#pdfContainer');
  const availW = container.clientWidth - 24 - 12;
  if (z === 'page-width') return Math.max(0.2, availW / baseViewport.width);
  if (z === 'page-fit') return Math.max(0.2, Math.min(availW / baseViewport.width, (container.clientHeight - 28) / baseViewport.height));
  return parseFloat(z) || 1;
}

function currentPosition() {
  const c = $('#pdfContainer');
  const pages = app.pdf.pages;
  if (!pages.length) return null;
  const top = c.scrollTop;
  for (let i = 0; i < pages.length; i++) {
    const el = pages[i].el;
    if (el.offsetTop + el.offsetHeight > top) {
      return { page: i, ratio: Math.max(0, (top - el.offsetTop) / el.offsetHeight), left: c.scrollWidth > c.clientWidth ? c.scrollLeft / c.scrollWidth : 0 };
    }
  }
  return { page: pages.length - 1, ratio: 0, left: 0 };
}

function restorePosition(pos) {
  const c = $('#pdfContainer');
  if (!pos || !app.pdf.pages.length) { c.scrollTop = 0; return; }
  const p = app.pdf.pages[Math.min(pos.page, app.pdf.pages.length - 1)];
  c.scrollTop = p.el.offsetTop + pos.ratio * p.el.offsetHeight;
  c.scrollLeft = pos.left * c.scrollWidth;
}

async function loadPdf(path) {
  let buf;
  try { buf = await invoke('read_pdf', { path }); } catch (e) { toast('PDF açılamadı: ' + e, 'error'); return; }
  const gen = ++app.pdf.gen;
  let doc;
  try {
    doc = await pdfjsLib.getDocument({ data: new Uint8Array(buf), isEvalSupported: false }).promise;
  } catch (e) { toast('PDF okunamadı: ' + e, 'error'); return; }
  if (gen !== app.pdf.gen) { doc.destroy(); return; }
  const pos = currentPosition();
  const old = app.pdf.doc;
  app.pdf.doc = doc;
  app.pdf.path = path;
  app.pdf.textCache = [];
  await layoutPages(pos, gen);
  if (old) { try { old.destroy(); } catch (_) { /* */ } }
  if (!$('#pdfFind').classList.contains('hidden') && $('#pdfFindInput').value) runPdfSearch($('#pdfFindInput').value, true);
}

async function layoutPages(pos, gen = app.pdf.gen, anchor = null) {
  const doc = app.pdf.doc;
  if (!doc) return;
  const pages = [];
  for (let i = 1; i <= doc.numPages; i++) {
    const page = await doc.getPage(i);
    if (gen !== app.pdf.gen) return;
    pages.push({ page, base: page.getViewport({ scale: 1 }) });
  }
  const scale = computeScale(pages[0].base);
  app.pdf.scale = scale;
  const viewer = h('div', { id: 'pdfViewer' });
  for (let i = 0; i < pages.length; i++) {
    const p = pages[i];
    const vp = p.page.getViewport({ scale });
    p.viewport = vp;
    p.index = i;
    p.rendered = false;
    p.el = h('div', { class: 'pdf-page', 'data-index': i, style: `width:${Math.floor(vp.width)}px;height:${Math.floor(vp.height)}px` });
    p.el.addEventListener('dblclick', (e) => syncFromPdf(e, p));
    viewer.appendChild(p.el);
  }
  // Görünür sayfaları önceden çiz (titreşimi önlemek için)
  const startIdx = pos ? Math.min(pos.page, pages.length - 1) : 0;
  const pre = [startIdx, startIdx + 1].filter((i) => i < pages.length);
  await Promise.all(pre.map((i) => renderPage(pages[i], gen)));
  if (gen !== app.pdf.gen) return;
  app.pdf.pages = pages;
  $('#pdfViewer').replaceWith(viewer);
  $('#pdfEmpty').classList.add('hidden');
  $('#pageCount').textContent = String(pages.length);
  restorePosition(pos);
  if (anchor && pages[anchor.page]) {
    const c = $('#pdfContainer');
    const ap = pages[anchor.page];
    c.scrollTop = ap.el.offsetTop + anchor.relY * scale - anchor.cy;
    c.scrollLeft = ap.el.offsetLeft + anchor.relX * scale - anchor.cx;
  }
  updatePageIndicator();
  if (app.pdf.observer) app.pdf.observer.disconnect();
  app.pdf.observer = new IntersectionObserver((entries) => {
    for (const en of entries) {
      if (en.isIntersecting) {
        const p = app.pdf.pages[+en.target.dataset.index];
        if (p && !p.rendered) renderPage(p, app.pdf.gen);
      }
    }
  }, { root: $('#pdfContainer'), rootMargin: '800px 0px' });
  for (const p of pages) app.pdf.observer.observe(p.el);
}

async function renderPage(p, gen) {
  if (p.rendered || p.rendering) return;
  p.rendering = true;
  try {
    const vp = p.viewport;
    const dpr = window.devicePixelRatio || 1;
    const canvas = document.createElement('canvas');
    canvas.width = Math.floor(vp.width * dpr);
    canvas.height = Math.floor(vp.height * dpr);
    canvas.style.width = Math.floor(vp.width) + 'px';
    canvas.style.height = Math.floor(vp.height) + 'px';
    const ctx = canvas.getContext('2d');
    await p.page.render({ canvasContext: ctx, viewport: vp, transform: dpr !== 1 ? [dpr, 0, 0, dpr, 0, 0] : null }).promise;
    if (gen !== app.pdf.gen) return;
    for (const ch of [...p.el.children]) if (!ch.classList.contains('sync-highlight')) ch.remove();
    p.el.prepend(canvas);
    p.rendered = true;
    // Metin katmanı (seçim / kopyalama için)
    try {
      const textDiv = h('div', { class: 'textLayer' });
      textDiv.style.setProperty('--scale-factor', vp.scale);
      p.el.appendChild(textDiv);
      const tc = await p.page.getTextContent();
      const textDivs = [];
      await pdfjsLib.renderTextLayer({ textContentSource: tc, container: textDiv, viewport: vp, textDivs }).promise;
      textDiv.appendChild(h('div', { class: 'endOfContent' }));
      p.textDivs = textDivs;
      highlightPage(p);
    } catch (_) { /* metin katmanı isteğe bağlı */ }
    // Bağlantı katmanı (içindekiler, atıflar, URL'ler)
    try {
      const annots = await p.page.getAnnotations();
      const links = annots.filter((a) => a.subtype === 'Link');
      if (links.length) {
        const layer = h('div', { class: 'linkLayer' });
        for (const a of links) {
          const r = vp.convertToViewportRectangle(a.rect);
          const x = Math.min(r[0], r[2]); const y = Math.min(r[1], r[3]);
          const el = h('a', { style: `left:${x}px;top:${y}px;width:${Math.abs(r[2] - r[0])}px;height:${Math.abs(r[3] - r[1])}px`, title: a.url || a.unsafeUrl || '' });
          el.addEventListener('click', (ev) => { ev.preventDefault(); followLink(a); });
          layer.appendChild(el);
        }
        p.el.appendChild(layer);
      }
    } catch (_) { /* */ }
  } catch (e) {
    if (e && e.name !== 'RenderingCancelledException') console.warn('render', e);
  } finally {
    p.rendering = false;
  }
}

async function followLink(a) {
  const url = a.url || a.unsafeUrl;
  if (url) { if (/^https?:/i.test(url)) invoke('open_url', { url }); return; }
  const doc = app.pdf.doc;
  let dest = a.dest;
  if (!dest) return;
  try {
    if (typeof dest === 'string') dest = await doc.getDestination(dest);
    if (!Array.isArray(dest)) return;
    const idx = typeof dest[0] === 'object' ? await doc.getPageIndex(dest[0]) : dest[0];
    const p = app.pdf.pages[idx];
    if (!p) return;
    let y = 0;
    if (dest[1] && dest[1].name === 'XYZ' && dest[3] != null) y = p.viewport.convertToViewportPoint(0, dest[3])[1];
    else if (dest[1] && dest[1].name === 'FitH' && dest[2] != null) y = p.viewport.convertToViewportPoint(0, dest[2])[1];
    $('#pdfContainer').scrollTop = p.el.offsetTop + y - 10;
  } catch (_) { /* */ }
}

function updatePageIndicator() {
  const pos = currentPosition();
  if (!pos) return;
  const c = $('#pdfContainer');
  // Görünümün ortasındaki sayfa
  const mid = c.scrollTop + c.clientHeight * 0.35;
  let idx = pos.page;
  for (let i = 0; i < app.pdf.pages.length; i++) {
    const el = app.pdf.pages[i].el;
    if (el.offsetTop <= mid && el.offsetTop + el.offsetHeight >= mid) { idx = i; break; }
  }
  if (document.activeElement !== $('#pageInput')) $('#pageInput').value = String(idx + 1);
}

function scrollToPage(n) {
  const p = app.pdf.pages[Math.max(0, Math.min(app.pdf.pages.length - 1, n - 1))];
  if (p) $('#pdfContainer').scrollTop = p.el.offsetTop - 10;
}

async function relayout() {
  if (!app.pdf.doc) return;
  const pos = currentPosition();
  const gen = ++app.pdf.gen;
  await layoutPages(pos, gen);
}

function setZoom(z) {
  app.pdf.zoom = z;
  localStorage.setItem('pdfZoom', z);
  const sel = $('#zoomSelect');
  if (![...sel.options].some((o) => o.value === z)) {
    let opt = sel.querySelector('option[data-custom]');
    if (!opt) { opt = h('option', { 'data-custom': '1' }); sel.appendChild(opt); }
    opt.value = z; opt.textContent = '%' + Math.round(parseFloat(z) * 100);
  }
  sel.value = z;
  relayout();
}

function stepZoom(f) {
  const s = Math.max(0.25, Math.min(5, app.pdf.scale * f));
  setZoom(String(Math.round(s * 100) / 100));
}

// ---------------------------------------------------------------- Akıcı yakınlaştırma

const zoomGesture = { active: false, base: 1, target: 1, anchor: null, timer: null, committing: false, lastX: 0, lastY: 0 };

function pdfAnchorAt(clientX, clientY) {
  const c = $('#pdfContainer');
  const r = c.getBoundingClientRect();
  const cx = clientX - r.left; const cy = clientY - r.top;
  const x = c.scrollLeft + cx; const y = c.scrollTop + cy;
  let idx = 0;
  app.pdf.pages.forEach((p, i) => { if (p.el.offsetTop <= y) idx = i; });
  const p = app.pdf.pages[idx];
  return { page: idx, relX: (x - p.el.offsetLeft) / app.pdf.scale, relY: (y - p.el.offsetTop) / app.pdf.scale, cx, cy, ox: x, oy: y };
}

function zoomAt(factor, clientX, clientY) {
  if (!app.pdf.doc || !app.pdf.pages.length) return;
  const g = zoomGesture;
  g.lastX = clientX; g.lastY = clientY;
  if (!g.active) {
    g.active = true;
    g.base = app.pdf.scale;
    g.target = app.pdf.scale;
    g.anchor = pdfAnchorAt(clientX, clientY);
  }
  g.target = Math.max(0.25, Math.min(5, g.target * factor));
  if (g.committing) return; // yeniden çizim bitince kalan fark uygulanır
  // Hareket sürerken anında geri bildirim: mevcut sayfaları CSS ile ölçekle
  const v = $('#pdfViewer');
  v.style.transformOrigin = `${g.anchor.ox}px ${g.anchor.oy}px`;
  v.style.transform = `scale(${g.target / g.base})`;
  clearTimeout(g.timer);
  g.timer = setTimeout(commitZoom, 170);
}

async function commitZoom() {
  const g = zoomGesture;
  g.committing = true;
  const target = Math.round(g.target * 1000) / 1000;
  app.pdf.zoom = String(target);
  localStorage.setItem('pdfZoom', app.pdf.zoom);
  const sel = $('#zoomSelect');
  let opt = sel.querySelector('option[data-custom]');
  if (!opt) { opt = h('option', { 'data-custom': '1' }); sel.appendChild(opt); }
  opt.value = app.pdf.zoom; opt.textContent = '%' + Math.round(target * 100);
  sel.value = app.pdf.zoom;
  const gen = ++app.pdf.gen;
  await layoutPages(null, gen, g.anchor);
  g.committing = false;
  g.active = false;
  if (Math.abs(g.target - target) > 0.005) zoomAt(g.target / target, g.lastX, g.lastY);
}

// ---------------------------------------------------------------- PDF içinde arama

app.pdf.textCache = [];
const pdfSearch = { query: '', matches: [], idx: -1 };

// Büyük/küçük harf ve Türkçe I/İ/ı/i farkını yok sayan, uzunluğu koruyan dönüşüm
function foldText(str) {
  let out = '';
  for (let i = 0; i < str.length; i++) {
    const c = str[i];
    if ('İIıi'.includes(c)) { out += 'i'; continue; }
    const l = c.toLowerCase();
    out += l.length === 1 ? l : c;
  }
  return out;
}

async function pageText(i) {
  if (app.pdf.textCache[i]) return app.pdf.textCache[i];
  const page = await app.pdf.doc.getPage(i + 1);
  const tc = await page.getTextContent();
  let text = '';
  const items = [];
  for (const it of tc.items) {
    if (it.str === undefined) continue;
    items.push({ start: text.length, end: text.length + it.str.length });
    text += it.str;
    if (it.hasEOL) text += ' ';
  }
  const entry = { folded: foldText(text), items };
  app.pdf.textCache[i] = entry;
  return entry;
}

function openPdfSearch() {
  if (!app.pdf.doc) { toast('Önce belgeyi derleyin.'); return; }
  const bar = $('#pdfFind');
  bar.classList.remove('hidden');
  const inp = $('#pdfFindInput');
  const sel = window.getSelection && String(window.getSelection()).trim();
  if (sel && sel.length < 80 && $('#pdfContainer').contains(window.getSelection().anchorNode)) inp.value = sel;
  inp.focus(); inp.select();
  if (inp.value) runPdfSearch(inp.value);
}

function closePdfSearch() {
  $('#pdfFind').classList.add('hidden');
  pdfSearch.matches = []; pdfSearch.idx = -1; pdfSearch.query = '';
  for (const p of app.pdf.pages) highlightPage(p);
  $('#pdfContainer').focus();
}

async function runPdfSearch(q, keepIndex = false) {
  const query = foldText(q.trim().replace(/\s+/g, ' '));
  const gen = app.pdf.gen;
  pdfSearch.query = query;
  const matches = [];
  if (query && app.pdf.doc) {
    for (let i = 0; i < app.pdf.doc.numPages; i++) {
      const t = await pageText(i);
      if (gen !== app.pdf.gen && !app.pdf.textCache.length) return;
      if (pdfSearch.query !== query) return; // yeni bir arama başladı
      let from = 0; let k;
      while ((k = t.folded.indexOf(query, from)) !== -1) { matches.push({ page: i, start: k, end: k + query.length }); from = k + Math.max(1, query.length); }
    }
  }
  const prev = pdfSearch.idx;
  pdfSearch.matches = matches;
  if (!matches.length) pdfSearch.idx = -1;
  else if (keepIndex && prev >= 0) pdfSearch.idx = Math.min(prev, matches.length - 1);
  else {
    // İlk olarak görünen sayfadan sonraki eşleşmeye git
    const cur = currentPosition();
    const startPage = cur ? cur.page : 0;
    pdfSearch.idx = Math.max(0, matches.findIndex((m) => m.page >= startPage));
  }
  updatePdfFindCount();
  for (const p of app.pdf.pages) highlightPage(p);
  if (pdfSearch.idx >= 0 && !keepIndex) revealPdfMatch();
}

function updatePdfFindCount() {
  const el = $('#pdfFindCount');
  const n = pdfSearch.matches.length;
  el.textContent = !pdfSearch.query ? '' : n ? `${pdfSearch.idx + 1} / ${n}` : 'Bulunamadı';
  el.classList.toggle('none', !!pdfSearch.query && !n);
}

function stepPdfMatch(dir) {
  const n = pdfSearch.matches.length;
  if (!n) return;
  pdfSearch.idx = (pdfSearch.idx + dir + n) % n;
  updatePdfFindCount();
  for (const p of app.pdf.pages) highlightPage(p);
  revealPdfMatch();
}

// Bir sayfadaki eşleşmeleri metin katmanı üzerinden vurgular
function highlightPage(p) {
  if (!p || !p.el) return;
  p.el.querySelectorAll('.find-layer').forEach((x) => x.remove());
  const t = app.pdf.textCache[p.index];
  const list = pdfSearch.matches.map((m, i) => ({ m, i })).filter((x) => x.m.page === p.index);
  if (!list.length || !p.textDivs || !t) return;
  const layer = h('div', { class: 'find-layer' });
  const base = p.el.getBoundingClientRect();
  const sx = p.el.offsetWidth / base.width || 1; // yakınlaştırma sırasında CSS ölçeğini düzelt
  const sy = p.el.offsetHeight / base.height || 1;
  const range = document.createRange();
  for (const { m, i } of list) {
    for (let k = 0; k < t.items.length; k++) {
      const it = t.items[k];
      if (it.end <= m.start || it.start >= m.end) continue;
      const span = p.textDivs[k];
      const node = span && span.firstChild;
      if (!node || node.nodeType !== 3) continue;
      const a = Math.max(0, m.start - it.start);
      const b = Math.min(node.length, m.end - it.start);
      if (b <= a) continue;
      range.setStart(node, a); range.setEnd(node, b);
      for (const r of range.getClientRects()) {
        layer.appendChild(h('div', {
          class: 'find-hl' + (i === pdfSearch.idx ? ' current' : ''),
          style: `left:${(r.left - base.left) * sx - 1}px;top:${(r.top - base.top) * sy - 1}px;width:${r.width * sx + 2}px;height:${r.height * sy + 2}px`,
        }));
      }
    }
  }
  p.el.appendChild(layer);
}

async function revealPdfMatch() {
  const m = pdfSearch.matches[pdfSearch.idx];
  if (!m) return;
  const p = app.pdf.pages[m.page];
  if (!p) return;
  const c = $('#pdfContainer');
  c.scrollTop = p.el.offsetTop - 20;
  if (!p.rendered) await renderPage(p, app.pdf.gen);
  highlightPage(p);
  const cur = p.el.querySelector('.find-hl.current');
  if (cur) {
    c.scrollTop = p.el.offsetTop + cur.offsetTop - c.clientHeight / 3;
    const left = p.el.offsetLeft + cur.offsetLeft;
    if (left < c.scrollLeft || left > c.scrollLeft + c.clientWidth - 40) c.scrollLeft = left - c.clientWidth / 3;
  }
}

// ---------------------------------------------------------------- SyncTeX

async function syncFromPdf(e, p) {
  if (!app.project) return;
  const rect = p.el.getBoundingClientRect();
  const x = (e.clientX - rect.left) / app.pdf.scale;
  const y = (e.clientY - rect.top) / app.pdf.scale;
  const r = await invoke('synctex_inverse', { root: app.project.root, main: app.project.settings.main_file, page: p.index + 1, x, y });
  if (r && r.file) {
    const node = findNode(r.file);
    if (node) gotoLine(r.file, r.line);
    else toast(`Kaynak: ${r.file}:${r.line} (proje dışında)`);
  } else {
    toast('Bu konum için kaynak bulunamadı. Belgeyi yeniden derleyin.');
  }
}

async function syncToPdf() {
  if (!app.project || !app.current || !app.pdf.doc) { toast('Önce belgeyi derleyin.'); return; }
  const line = app.cm.getCursor().line + 1;
  const r = await invoke('synctex_forward', { root: app.project.root, main: app.project.settings.main_file, file: app.current, line });
  if (!r) { toast('Bu satırın PDF\'teki yeri bulunamadı.'); return; }
  const p = app.pdf.pages[r.page - 1];
  if (!p) return;
  $('#logsPanel').classList.add('hidden');
  const s = app.pdf.scale;
  const c = $('#pdfContainer');
  c.scrollTop = p.el.offsetTop + r.y * s - c.clientHeight / 3;
  const hl = h('div', { class: 'sync-highlight', style: `left:${r.x * s - 2}px;top:${r.y * s - 2}px;width:${r.w * s + 4}px;height:${Math.max(r.h * s, 12) + 4}px` });
  p.el.appendChild(hl);
  setTimeout(() => hl.remove(), 2300);
}

// ====================================================================== Menüler, dışa aktarma

function hideMenus() {
  $$('.menu').forEach((m) => m.classList.add('hidden'));
}

function setupMenus() {
  const toggle = (btn, menu) => {
    $(btn).addEventListener('click', (e) => {
      e.stopPropagation();
      const m = $(menu);
      const wasHidden = m.classList.contains('hidden');
      hideMenus();
      if (wasHidden) m.classList.remove('hidden');
    });
  };
  toggle('#btnCompileMenu', '#compileMenu');
  toggle('#btnMore', '#moreMenu');
  document.addEventListener('click', (e) => { if (!e.target.closest('.menu')) hideMenus(); });
  document.addEventListener('contextmenu', (e) => { if (!e.target.closest('#fileTree') && !e.target.closest('.CodeMirror') && !e.target.closest('input,textarea,.textLayer,pre')) e.preventDefault(); });
  $('#btnCompile').onclick = () => compile();
  $('#btnCleanCompile').onclick = () => { hideMenus(); compile(true); };
  $('#btnStopCompile').onclick = () => { hideMenus(); invoke('cancel_compile'); };
  $('#optAutoCompile').onchange = (e) => updateSettings({ auto_compile: e.target.checked });
  $('#optShellEscape').onchange = async (e) => {
    app.project.settings.shell_escape = e.target.checked;
    await saveProjectSettings();
  };
  $('#btnHome').onclick = goHome;
  $('#btnPackages').onclick = () => openPackages();
  $('#btnSettings').onclick = () => { hideMenus(); settingsDialog(); };
  $('#btnShortcuts').onclick = () => { hideMenus(); shortcutsDialog(); };
  $('#btnExportPdf').onclick = () => { hideMenus(); exportPdf(); };
  $('#btnExportZip').onclick = async () => {
    hideMenus();
    const dest = await invoke('pick_save', { title: 'Projeyi zip olarak kaydet', defaultName: app.project.name + '.zip', filterName: 'Zip arşivi', extension: 'zip' });
    if (!dest) return;
    await saveAll();
    try { await call('export_zip', { root: app.project.root, dest }, 'Dışa aktarılamadı'); toast('Zip oluşturuldu.', 'ok'); } catch (_) { /* */ }
  };
  $('#btnRevealProject').onclick = () => { hideMenus(); invoke('open_path', { path: app.project.root }); };
}

async function exportPdf() {
  if (!app.pdf.path) { toast('Önce belgeyi derleyin.'); return; }
  const stem = baseName(app.project.settings.main_file).replace(/\.tex$/i, '');
  const dest = await invoke('pick_save', { title: 'PDF\'i kaydet', defaultName: stem + '.pdf', filterName: 'PDF', extension: 'pdf' });
  if (!dest) return;
  try { await call('copy_file', { src: app.pdf.path, dest }, 'Kaydedilemedi'); toast('PDF kaydedildi.', 'ok'); } catch (_) { /* */ }
}

function shortcutsDialog() {
  const rows = [
    ['Ctrl + S', 'Kaydet ve derle'], ['Ctrl + Enter', 'Derle'], ['Ctrl + .', 'İmlecin yerini PDF\'te göster'],
    ['PDF\'te çift tıklama', 'İlgili kaynak satırına git'], ['Ctrl + Space', 'Otomatik tamamlama'], ['Ctrl + Shift + E', 'Dosya panelini gizle / göster'], ['Ctrl + B / Ctrl + I', 'Kalın / İtalik'],
    ['Ctrl + /', 'Yorum satırı yap / kaldır'], ['Ctrl + F', 'Bul'], ['Ctrl + H', 'Bul ve değiştir'], ['Ctrl + G', 'Satıra git'],
    ['Ctrl + D', 'Satırı çoğalt'], ['Ctrl + Z / Ctrl + Y', 'Geri al / Yinele'], ['Ctrl + fare tekerleği (PDF)', 'Yakınlaştır / uzaklaştır'],
  ];
  openModal({
    title: 'Klavye kısayolları',
    body: `<table class="shortcut-table">${rows.map(([k, v]) => `<tr><td>${k.split(' ').map((x) => (x === '+' || x === '/' ? x : x.length > 12 ? esc(x) : `<kbd>${esc(x)}</kbd>`)).join(' ')}</td><td>${esc(v)}</td></tr>`).join('')}</table>`,
    buttons: [{ label: 'Kapat', primary: true }],
  });
}

// ====================================================================== Paketler

async function openPackages(prefill = '', autoInstall = false) {
  hideMenus();
  const e = app.engine || {};
  let modeText;
  if (e.system && e.system.dist === 'MiKTeX') modeText = '<b>MiKTeX</b> algılandı: paketler MiKTeX paket yöneticisiyle kurulur. Ayrıca derleme sırasında eksik paketler otomatik kurulur.';
  else if (e.system && e.system.dist === 'TeX Live') modeText = '<b>TeX Live</b> algılandı: paketler <code>tlmgr</code> ile kurulur (yönetici izni gerekebilir; olmazsa CTAN\'dan yerel kurulum yapılır).';
  else if (e.tectonic) modeText = '<b>Tectonic</b> kullanılıyor: <code>\\usepackage{…}</code> ile yazdığınız paketler ilk derlemede <b>otomatik indirilir</b>. Buradan önceden indirebilir ya da CTAN\'dan doğrudan kurabilirsiniz.';
  else modeText = 'Henüz bir derleme motoru kurulu değil. Paketleri CTAN\'dan yerel olarak kurabilirsiniz.';

  const nameInput = h('input', { class: 'input', placeholder: 'Paket adı (ör. siunitx, tikz, biblatex)', value: prefill });
  const results = h('div', { class: 'pkg-results hidden' });
  const logBox = h('div', { class: 'pkg-log hidden' });
  const localList = h('div', {});
  const searchBtn = h('button', { class: 'btn' }, 'CTAN\'da ara');
  const installBtn = h('button', { class: 'btn primary' }, 'Kur');

  const appendLog = (t) => { logBox.classList.remove('hidden'); logBox.textContent += t + '\n'; logBox.scrollTop = logBox.scrollHeight; };
  let busy = false;
  const install = async (name, method = 'auto') => {
    if (busy) return;
    name = (name || '').trim();
    if (!name) { nameInput.focus(); return; }
    busy = true;
    $$('button', body).forEach((b) => (b.disabled = true));
    logBox.textContent = '';
    appendLog(`${name} kuruluyor…`);
    try {
      const msg = await invoke('install_package', { name, method });
      appendLog(msg);
      toast(msg, 'ok', 5000);
      renderLocal();
    } catch (err) {
      appendLog('Hata: ' + err);
      toast('Kurulamadı: ' + err, 'error', 6000);
    } finally {
      busy = false;
      $$('button', body).forEach((b) => (b.disabled = false));
    }
  };
  const search = async () => {
    const q = nameInput.value.trim();
    if (!q) return;
    results.classList.remove('hidden');
    results.innerHTML = '<div class="pkg-row muted">Aranıyor…</div>';
    try {
      const list = await invoke('ctan_search', { query: q });
      results.innerHTML = '';
      if (!list.length) { results.innerHTML = '<div class="pkg-row muted">Sonuç yok.</div>'; return; }
      for (const p of list) {
        results.appendChild(h('div', { class: 'pkg-row' },
          h('span', { class: 'pkg-name' }, p.key),
          h('span', { class: 'pkg-cap', title: p.caption }, p.caption),
          h('button', { class: 'btn small', title: 'CTAN sayfasını aç', onclick: () => invoke('open_url', { url: `https://ctan.org/pkg/${encodeURIComponent(p.key)}` }) }, 'Bilgi'),
          h('button', { class: 'btn small primary', onclick: () => install(p.key) }, 'Kur')));
      }
    } catch (err) { results.innerHTML = `<div class="pkg-row muted">${esc(err)}</div>`; }
  };
  searchBtn.onclick = search;
  installBtn.onclick = () => install(nameInput.value);
  nameInput.addEventListener('keydown', (ev) => { if (ev.key === 'Enter') search(); });

  const renderLocal = async () => {
    const pkgs = await invoke('local_packages');
    localList.innerHTML = '';
    if (!pkgs.length) { localList.appendChild(h('div', { class: 'muted', style: 'font-size:13px' }, 'Yerel olarak kurulmuş paket yok.')); return; }
    const box = h('div', { class: 'pkg-results' });
    for (const p of pkgs) {
      box.appendChild(h('div', { class: 'pkg-row' },
        h('span', { class: 'pkg-name' }, p.name === '_kendi-dosyalarim' ? 'Kendi dosyalarım' : p.name),
        h('span', { class: 'pkg-cap', title: p.files.join(', ') }, p.files.join(', ')),
        h('button', {
          class: 'btn small', onclick: async () => {
            if (!(await confirmDialog('Paket kaldırılsın mı?', `<b>${esc(p.name)}</b> yerel paket klasörü silinecek.`, 'Kaldır', true))) return;
            try { await call('remove_local_package', { name: p.name }); renderLocal(); } catch (_) { /* */ }
          },
        }, 'Kaldır')));
    }
    localList.appendChild(box);
  };

  const body = h('div', {},
    h('div', { class: 'callout', html: modeText }),
    h('div', { class: 'section-title' }, 'Paket kur / ara'),
    h('div', { class: 'inline' }, nameInput, searchBtn, installBtn),
    h('div', { class: 'desc muted', style: 'font-size:12px;margin-top:4px', html: 'Paket adını yazıp <b>Kur</b>\'a basın ya da CTAN\'da arayın. Sonuçlardaki <b>Kur</b> düğmesi aynı işi yapar.' }),
    results,
    logBox,
    h('div', { class: 'section-title' }, 'Yerel paketler (tüm projelerde kullanılabilir)'),
    localList,
    h('div', { class: 'inline', style: 'margin-top:8px' },
      h('button', {
        class: 'btn small', onclick: async () => {
          const paths = await invoke('pick_files', { title: '.sty / .cls / .bst dosyalarını seçin', filterName: 'LaTeX dosyaları', extensions: ['sty', 'cls', 'bst', 'clo', 'def', 'cfg', 'tex', 'bbx', 'cbx'], multiple: true });
          if (!paths.length) return;
          try { const n = await call('add_local_package_files', { paths }); toast(`${n} dosya eklendi.`, 'ok'); renderLocal(); } catch (_) { /* */ }
        },
      }, 'Kendi .sty/.cls dosyalarımı ekle…'),
      h('button', {
        class: 'btn small', onclick: async () => {
          const name = nameInput.value.trim();
          if (!name) { toast('Önce paket adını yazın.'); nameInput.focus(); return; }
          install(name, 'local');
        },
      }, 'CTAN\'dan doğrudan (yerel) kur'),
      h('button', { class: 'btn small', onclick: async () => invoke('open_path', { path: await invoke('packages_folder') }) }, 'Klasörü aç')),
  );
  const un = await listen('package-output', (ev) => appendLog(ev.payload));
  openModal({ title: 'LaTeX paketleri', body, wide: true, buttons: [{ label: 'Kapat', primary: true }], onClose: () => { un(); if (app.project) compile(); } });
  renderLocal();
  if (prefill && autoInstall) install(prefill);
}

// ====================================================================== Ayarlar

async function settingsDialog() {
  const s = app.settings;
  let palette = paletteId(s);
  let overrides = { ...(s.colors || {}) };
  const theme = h('select', {}, Object.entries(PALETTES).map(([id, p]) => h('option', { value: id, selected: id === palette }, p.name)));
  const pickers = {};
  const colorGrid = h('div', { class: 'color-grid' });
  const preview = () => applyColors({ ...PALETTES[palette].colors, ...overrides });
  const syncPickers = () => {
    const c = { ...PALETTES[palette].colors, ...overrides };
    for (const [key] of COLOR_FIELDS) pickers[key].value = c[key];
  };
  for (const [key, label] of COLOR_FIELDS) {
    const inp = h('input', { type: 'color', title: label });
    inp.addEventListener('input', () => { overrides[key] = inp.value; preview(); });
    pickers[key] = inp;
    colorGrid.appendChild(h('label', { class: 'color-row' }, inp, h('span', {}, label)));
  }
  theme.addEventListener('change', () => { palette = theme.value; overrides = {}; syncPickers(); preview(); });
  const resetColors = h('button', { class: 'btn small', onclick: () => { overrides = {}; syncPickers(); preview(); } }, 'Temanın renklerine dön');
  syncPickers();
  let saved = false;
  const font = h('input', { class: 'input', type: 'number', min: 10, max: 30, value: s.font_size });
  const wrap = h('input', { type: 'checkbox', checked: s.line_wrap });
  const auto = h('input', { type: 'checkbox', checked: s.auto_compile });
  const comp = h('select', {}, [['auto', 'Otomatik (önerilen)'], ['pdflatex', 'pdfLaTeX'], ['xelatex', 'XeLaTeX'], ['lualatex', 'LuaLaTeX'], ['tectonic', 'Tectonic']]
    .map(([v, l]) => h('option', { value: v, selected: s.default_compiler === v }, l)));
  const pdir = h('input', { class: 'input', value: s.projects_dir });
  const texbin = h('input', { class: 'input', value: s.tex_bin_dir, placeholder: 'Boş bırakılırsa otomatik bulunur' });
  const tecpath = h('input', { class: 'input', value: s.tectonic_path, placeholder: 'Boş bırakılırsa uygulamanın kurduğu kullanılır' });
  const engineBox = h('div', { class: 'callout' }, 'Motor bilgisi alınıyor…');
  const cacheInfo = h('span', { class: 'muted' }, '');

  const browse = (input, title) => h('button', { class: 'btn', onclick: async () => { const p = await invoke('pick_folder', { title }); if (p) input.value = p; } }, 'Seç…');
  const body = h('div', {},
    h('div', { class: 'section-title', style: 'margin-top:0' }, 'Görünüm'),
    h('div', { class: 'form-row' }, h('label', {}, 'Renk teması'), theme),
    h('div', { class: 'form-row' }, h('label', {}, 'Renkleri özelleştir'), colorGrid,
      h('div', { class: 'inline', style: 'margin-top:4px' }, resetColors, h('span', { class: 'desc' }, 'Değişiklikler hemen önizlenir; Vazgeç ile geri alınır.'))),
    h('div', { class: 'form-row' }, h('label', {}, 'Editör yazı boyutu'), font),
    h('label', { class: 'check', style: 'margin-bottom:8px' }, wrap, 'Uzun satırları kaydır'),
    h('label', { class: 'check', style: 'margin-bottom:8px;display:flex' }, auto, 'Kaydedince otomatik derle'),
    h('div', { class: 'section-title' }, 'Derleme'),
    h('div', { class: 'form-row' }, h('label', {}, 'Yeni projeler için varsayılan derleyici'), comp,
      h('span', { class: 'desc' }, 'Otomatik: sistemde MiKTeX/TeX Live varsa pdfLaTeX (fontspec kullanan belgelerde XeLaTeX), yoksa Tectonic. Belgenin başına "% !TEX program = xelatex" yazarak da seçebilirsiniz.')),
    engineBox,
    h('div', { class: 'form-row', style: 'margin-top:12px' }, h('label', {}, 'TeX (MiKTeX / TeX Live) bin klasörü'), h('div', { class: 'inline' }, texbin, browse(texbin, 'pdflatex.exe\'nin bulunduğu klasör'))),
    h('div', { class: 'form-row' }, h('label', {}, 'Tectonic yolu (tectonic.exe)'), tecpath),
    h('div', { class: 'section-title' }, 'Dosyalar'),
    h('div', { class: 'form-row' }, h('label', {}, 'Proje klasörü'), h('div', { class: 'inline' }, pdir, browse(pdir, 'Projelerin kaydedileceği klasör'))),
    h('div', { class: 'form-row' }, h('label', {}, 'Tectonic paket önbelleği'), cacheInfo),
  );
  openModal({
    title: 'Ayarlar', body, wide: true,
    onClose: () => { if (!saved) applyTheme(); },
    buttons: [{ label: 'Vazgeç' }, {
      label: 'Kaydet', primary: true, action: async () => {
        saved = true;
        const base = PALETTES[palette].colors;
        const colors = Object.fromEntries(Object.entries(overrides).filter(([k, v]) => v && v.toLowerCase() !== base[k]));
        await updateSettings({
          palette, colors, theme: luminance({ ...base, ...colors }.paper) < 0.3 ? 'dark' : 'light', font_size: Math.max(10, Math.min(30, parseInt(font.value, 10) || 15)), line_wrap: wrap.checked, auto_compile: auto.checked,
          default_compiler: comp.value, projects_dir: pdir.value.trim() || s.projects_dir, tex_bin_dir: texbin.value.trim(), tectonic_path: tecpath.value.trim(),
        });
        $('#optAutoCompile').checked = app.settings.auto_compile;
        await refreshEngine(true);
        toast('Ayarlar kaydedildi.', 'ok');
      },
    }],
  });
  await refreshEngine(true);
  const e = app.engine;
  engineBox.innerHTML = '';
  engineBox.className = 'callout ' + (engineReady() ? 'ok' : 'warn');
  engineBox.append(
    h('div', { html: `<b>Tectonic:</b> ${e.tectonic ? esc(e.tectonic_version || 'kurulu') + ` <span class="muted">(${esc(e.tectonic)})</span>` : 'kurulu değil'}` }),
    h('div', { html: `<b>Sistem TeX:</b> ${e.system ? `${esc(e.system.dist)} — ${e.system.engines.map(prettyEngine).join(', ')} <span class="muted">(${esc(e.system.bin_dir)})</span>` : 'bulunamadı (pdfLaTeX için <a href="#" class="mk">MiKTeX</a> kurabilirsiniz)'}` }),
    h('div', { style: 'margin-top:6px' },
      h('button', { class: 'btn small', onclick: () => installEngineDialog().then(() => refreshEngine(true)) }, e.tectonic ? 'Tectonic\'i güncelle / yeniden kur' : 'Tectonic\'i kur'),
      ' ', h('button', { class: 'btn small', onclick: async () => { await refreshEngine(true); toast('Motorlar yeniden tarandı.'); } }, 'Yeniden tara')),
  );
  const mk = engineBox.querySelector('.mk');
  if (mk) mk.onclick = (ev) => { ev.preventDefault(); invoke('open_url', { url: 'https://miktex.org/download' }); };
  invoke('tectonic_cache_info').then((c) => {
    cacheInfo.innerHTML = '';
    cacheInfo.append(`${(c.size / 1048576).toFixed(1)} MB  `, h('button', { class: 'btn small', onclick: () => invoke('open_path', { path: c.path }) }, 'Klasörü aç'));
  });
}

// ====================================================================== Git (kaynak denetimi)

const gitState = { busy: false, msg: '', st: null, merging: false };
const gitRun = (args, root = app.project.root) => invoke('git', { root, args });
const isGitView = () => document.body.classList.contains('git-view');
const scheduleGitRefresh = debounce(() => refreshGit(), 1500);

// git'in İngilizce hata metninin başına kısa bir Türkçe açıklama koyar
const GIT_HINTS = [
  [/Authentication failed|could not read Username|terminal prompts disabled|Permission denied/i, 'GitHub girişi yapılamadı. Git for Windows ile gelen Git Credential Manager girişi pencerede sorar; bir kez giriş yapın.'],
  [/CONFLICT|Automatic merge failed|unmerged files|not concluded your merge/i, 'Çakışma var. Çakışan dosyalardaki <<<<<<< ======= >>>>>>> bölümlerini düzeltip + ile hazırlayın, sonra commit edin.'],
  [/would be overwritten/i, 'Uzaktaki değişiklikler, henüz commit edilmemiş değişikliklerinizle aynı dosyalara dokunuyor. Önce commit edin, sonra yeniden eşitleyin.'],
  [/fetch first|non-fast-forward|\[rejected\]/i, 'Uzak depoda sizde olmayan commit\'ler var. Uzak depo yeni açıldıysa boş olmalı (README eklemeden oluşturun).'],
  [/src refspec|does not have any commits/i, 'Henüz commit yok. Önce bir commit yapın.'],
  [/Repository not found|does not appear to be a git repository/i, 'Depo bulunamadı. Adresi ve depoya erişim izninizi kontrol edin.'],
];

function gitErrorDialog(e) {
  const m = String(e?.message || e);
  const hint = GIT_HINTS.find(([re]) => re.test(m));
  openModal({
    title: 'Git işlemi tamamlanamadı',
    body: h('div', {}, hint ? h('p', {}, hint[1]) : null, h('pre', { class: 'git-err' }, m)),
    buttons: [{ label: 'Tamam', primary: true }],
  });
}

async function gitStatus() {
  const out = await gitRun(['status', '--porcelain=v1', '-b', '-z', '-uall']);
  const st = { branch: '', upstream: '', ahead: 0, behind: 0, staged: [], changes: [], conflicts: [] };
  const parts = out.split('\0');
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i];
    if (!p) continue;
    if (p.startsWith('## ')) {
      // "## main...origin/main [ahead 1, behind 2]" ya da "## No commits yet on main"
      st.noCommits = /^(No commits yet|Initial commit) on /.test(p.slice(3));
      st.detached = p.startsWith('## HEAD (no branch)');
      const s = p.slice(3).replace(/^(No commits yet on|Initial commit on) /, '');
      const [head] = s.split(' [');
      [st.branch, st.upstream = ''] = head.split('...');
      st.ahead = +(s.match(/ahead (\d+)/) || [0, 0])[1];
      st.behind = +(s.match(/behind (\d+)/) || [0, 0])[1];
      continue;
    }
    const x = p[0], y = p[1], path = p.slice(3);
    if (x === 'R' || x === 'C') i++; // -z ile yeniden adlandırmada eski ad ayrı bir girdi
    if (x === 'U' || y === 'U' || (x === 'A' && y === 'A') || (x === 'D' && y === 'D')) { st.conflicts.push({ path, code: '!' }); continue; }
    if (x !== ' ' && x !== '?') st.staged.push({ path, code: x });
    if (y !== ' ') st.changes.push({ path, code: y === '?' ? 'U' : y });
  }
  return st;
}

// Pull ya da geri alma diskteki dosyaları değiştirdi: açık belgeleri ve ağacı diskten yeniden yükle
async function reloadFromDisk() {
  app.docs.clear();
  await refreshTree();
  if (app.current && findNode(app.current)) await openFile(app.current);
  else { app.current = null; showNoFile(); }
  buildIndex();
}

async function gitAction(fn, okMsg) {
  if (gitState.busy || !app.project) return;
  gitState.busy = true;
  $('#gitPanel').classList.add('busy');
  try {
    await saveAll();
    await fn();
    if (okMsg) toast(okMsg, 'ok');
  } catch (e) {
    gitErrorDialog(e);
  } finally {
    gitState.busy = false;
    $('#gitPanel').classList.remove('busy');
    refreshGit();
  }
}

function gitIdentityDialog() {
  const name = h('input', { class: 'input', placeholder: 'Ad Soyad' });
  const mail = h('input', { class: 'input', placeholder: 'GitHub hesabınızdaki e-posta' });
  return new Promise((resolve) => {
    let ok = false;
    openModal({
      title: 'Git kimliği',
      body: h('div', {},
        h('p', {}, 'Bu bilgisayarda Git için ad ve e-posta ayarlanmamış. Commit\'lerde bunlar görünür; bilgisayardaki tüm depolar için kaydedilir.'),
        h('div', { class: 'form-row' }, h('label', {}, 'Ad'), name),
        h('div', { class: 'form-row' }, h('label', {}, 'E-posta'), mail)),
      buttons: [{ label: 'Vazgeç' }, {
        label: 'Kaydet', primary: true, action: async () => {
          if (!name.value.trim() || !mail.value.trim()) return false;
          try {
            await gitRun(['config', '--global', 'user.name', name.value.trim()]);
            await gitRun(['config', '--global', 'user.email', mail.value.trim()]);
            ok = true;
          } catch (e) { gitErrorDialog(e); return false; }
        },
      }],
      onClose: () => resolve(ok),
    });
  });
}

async function gitCommit() {
  const st = gitState.st;
  const msg = gitState.msg.trim();
  if (!st) return;
  if (!msg && !gitState.merging) { toast('Önce bir commit notu yazın.'); $('#gitMsg')?.focus(); return; }
  if (!st.staged.length && !st.changes.length && !gitState.merging) { toast('Commit edilecek değişiklik yok.'); return; }
  if (st.conflicts.length) { toast('Önce çakışmaları düzeltip + ile hazırlayın.', 'error', 5000); return; }
  const args = msg ? ['commit', '-m', msg] : ['commit', '--no-edit'];
  await gitAction(async () => {
    // VS Code'daki gibi: hiçbir şey hazırlanmadıysa tüm değişiklikleri commit et
    if (!st.staged.length && !gitState.merging) await gitRun(['add', '-A']);
    try {
      await gitRun(args);
    } catch (e) {
      if (!/user\.email|user\.name|tell me who you are/i.test(String(e))) throw e;
      if (!(await gitIdentityDialog())) return;
      await gitRun(args);
    }
    gitState.msg = '';
    toast('Commit edildi.', 'ok');
  });
}

async function gitSync() {
  const st = gitState.st;
  await gitAction(async () => {
    if (st.upstream) {
      try { await gitRun(['pull', '--no-rebase']); } finally { await reloadFromDisk(); }
      await gitRun(['push']);
    } else {
      await gitRun(['push', '-u', 'origin', 'HEAD']);
    }
  }, 'GitHub ile eşitlendi.');
}

const gitPull = () => gitAction(async () => {
  try { await gitRun(['pull', '--no-rebase']); } finally { await reloadFromDisk(); }
}, 'Pull tamamlandı.');
const gitPush = () => gitAction(() => gitRun(gitState.st.upstream ? ['push'] : ['push', '-u', 'origin', 'HEAD']), 'Push tamamlandı.');
const gitFetch = () => gitAction(() => gitRun(['fetch', '--prune', 'origin']), 'Fetch tamamlandı.');

async function gitLog() {
  let out = '';
  try {
    out = await gitRun(['log', '--branches', '--remotes', 'HEAD', '-n', '200', '--date-order',
      '--format=%H%x1f%h%x1f%an%x1f%at%x1f%D%x1f%s%x1f%b%x1e']);
  } catch (_) { return []; } // henüz commit yok
  return out.split('\x1e').map((r) => r.replace(/^\n/, '')).filter(Boolean).map((r) => {
    const [hash, short, author, at, refs, subject, body] = r.split('\x1f');
    return {
      hash, short, author, at: +at, subject, body: (body || '').trim(),
      refs: refs ? refs.split(', ').map((s) => s.replace(/^HEAD -> /, '')).filter((s) => s !== 'HEAD' && !s.endsWith('/HEAD')) : [],
    };
  });
}

// Bir dalın ucuna dönülüyorsa dala geçer; değilse commit'e "detached" olarak geçer. Hiçbir commit silinmez.
async function gitCheckout(c, branches) {
  const st = gitState.st;
  if (st.staged.length || st.conflicts.length || st.changes.some((f) => f.code !== 'U')) {
    toast('Önce değişikliklerinizi commit edin ya da geri alın, sonra başka bir commit\'e geçin.', 'error', 6000);
    return;
  }
  const branch = c.refs.find((r) => branches.includes(r));
  if (!branch && !(await confirmDialog('Bu commit\'e dön',
    `Proje dosyaları <b>${esc(c.short)}</b> — ${esc(c.subject)} commit'indeki haline döner. Hiçbir commit silinmez; ` +
    'geri gelmek için paneldeki "dalına dön" düğmesini kullanın. Bu sırada yapacağınız commit\'ler bir dala ait olmaz.', 'Dön'))) return;
  await gitAction(async () => {
    try { await gitRun(branch ? ['switch', branch] : ['switch', '--detach', c.hash]); } finally { await reloadFromDisk(); }
  }, branch ? `${branch} dalına dönüldü.` : `${c.short} commit'ine dönüldü.`);
}

function gitHistory(log, head, branches) {
  if (!log.length) return null;
  const wrap = h('div', { class: 'git-sec git-hist' + (localStorage.getItem('gitHistOpen') === '0' ? ' collapsed' : '') });
  const fmt = (at) => new Date(at * 1000).toLocaleString('tr-TR', { dateStyle: 'short', timeStyle: 'short' });
  wrap.append(
    h('div', {
      class: 'git-sec-head clickable', onclick: () => {
        wrap.classList.toggle('collapsed');
        localStorage.setItem('gitHistOpen', wrap.classList.contains('collapsed') ? '0' : '1');
      },
    }, h('span', {}, `Geçmiş (${log.length})`)),
    ...log.map((c) => {
      const row = h('div', { class: 'gc-row' + (c.hash === head ? ' current' : ''), onclick: () => row.classList.toggle('open') },
        h('div', { class: 'gc-line' },
          h('span', { class: 'gc-subj' }, c.subject),
          c.hash === head ? h('span', { class: 'gc-here' }, 'şu an') : h('span', { class: 'git-acts' },
            h('button', { class: 'txt', title: 'Proje dosyalarını bu commit\'teki haline getir (checkout)', onclick: (e) => { e.stopPropagation(); gitCheckout(c, branches); } }, 'Dön'))),
        h('div', { class: 'gc-meta' },
          c.refs.map((r) => h('span', { class: 'gc-ref' + (branches.includes(r) ? '' : ' remote') }, r)),
          `${c.short} · ${c.author} · ${fmt(c.at)}`),
        h('pre', { class: 'gc-body', onclick: (e) => e.stopPropagation() },`${c.subject}${c.body ? '\n\n' + c.body : ''}\n\n${c.hash}`));
      return row;
    }));
  return wrap;
}

async function gitDiscard(f) {
  const untracked = f.code === 'U';
  const ok = await confirmDialog('Değişikliği geri al',
    untracked ? `<b>${esc(f.path)}</b> yeni bir dosya; geri dönüşüm kutusuna taşınacak.` : `<b>${esc(f.path)}</b> dosyasındaki commit edilmemiş değişiklikler silinecek. Bu geri alınamaz.`,
    'Geri al', true);
  if (!ok) return;
  await gitAction(async () => {
    if (untracked) await invoke('delete_entry', { root: app.project.root, path: f.path });
    else await gitRun(['restore', '--', f.path]);
    await reloadFromDisk();
  });
}

function gitRow(f, actions) {
  return h('div', { class: 'git-row', title: f.path, onclick: () => findNode(f.path) && openFile(f.path) },
    h('span', { class: `git-code c-${f.code === '!' ? 'x' : f.code}` }, f.code),
    h('span', { class: 'git-name' }, baseName(f.path)),
    h('span', { class: 'git-dir' }, dirName(f.path)),
    h('span', { class: 'git-acts' }, actions.map(([label, title, fn]) =>
      h('button', { title, onclick: (e) => { e.stopPropagation(); fn(); } }, label))));
}

function gitSection(title, files, headActs, rowActs) {
  if (!files.length) return null;
  return h('div', { class: 'git-sec' },
    h('div', { class: 'git-sec-head' }, h('span', {}, `${title} (${files.length})`),
      h('span', { class: 'git-acts' }, headActs.map(([label, t, fn]) => h('button', { title: t, onclick: fn }, label)))),
    files.map((f) => gitRow(f, rowActs(f))));
}

async function refreshGit() {
  const panel = $('#gitPanel');
  if (!app.project || !isGitView() || gitState.busy) return;
  const root = app.project.root;
  const norm = (s) => s.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
  let top = '';
  try { top = (await gitRun(['rev-parse', '--show-toplevel'])).trim(); } catch (e) {
    if (/Git bulunamadı/.test(String(e))) {
      panel.replaceChildren(h('div', { class: 'git-empty' }, h('p', {}, 'Bu bilgisayarda Git kurulu değil.'),
        h('button', { class: 'btn small', onclick: () => invoke('open_url', { url: 'https://git-scm.com/download/win' }) }, 'Git for Windows\'u indir')));
      return;
    }
  }
  if (!app.project || app.project.root !== root) return;
  if (norm(top) !== norm(root)) {
    panel.replaceChildren(h('div', { class: 'git-empty' },
      h('p', {}, 'Bu proje henüz bir Git deposu değil.'),
      top ? h('p', { class: 'muted' }, `Klasör, üstteki bir deponun içinde: ${top}`) : null,
      h('button', { class: 'btn primary small', onclick: () => gitAction(() => gitRun(['init', '-b', 'main']), 'Git deposu oluşturuldu.') }, 'Git deposu oluştur')));
    return;
  }
  let st, remotes, merging, log, head, branches;
  try {
    [st, remotes, merging, log, head, branches] = await Promise.all([
      gitStatus(),
      gitRun(['remote']).catch(() => ''),
      gitRun(['rev-parse', '-q', '--verify', 'MERGE_HEAD']).then(() => true, () => false),
      gitLog(),
      gitRun(['rev-parse', 'HEAD']).then((s) => s.trim(), () => ''),
      gitRun(['for-each-ref', '--format=%(refname:short)', 'refs/heads']).then((s) => s.split('\n').filter(Boolean), () => []),
    ]);
  } catch (e) { panel.replaceChildren(h('pre', { class: 'git-err' }, String(e))); return; }
  if (!app.project || app.project.root !== root) return;
  gitState.st = st;
  gitState.merging = merging;

  const hasOrigin = remotes.split(/\s+/).includes('origin');
  const msg = h('textarea', { id: 'gitMsg', rows: 3, placeholder: merging ? 'Birleştirme notu (boş bırakılabilir)' : 'Commit notu (Ctrl+Enter ile commit)', spellcheck: 'false' });
  msg.value = gitState.msg;
  msg.oninput = () => { gitState.msg = msg.value; };
  msg.onkeydown = (e) => { if (e.ctrlKey && e.key === 'Enter') { e.preventDefault(); gitCommit(); } };
  const commitLabel = merging ? 'Birleştirmeyi commit et' : st.staged.length ? 'Commit' : 'Tümünü commit et';

  const remoteBox = hasOrigin ? null : (() => {
    const url = h('input', { class: 'input', placeholder: 'https://github.com/kullanici/depo.git' });
    return h('div', { class: 'git-remote' },
      h('p', {}, 'GitHub bağlı değil.'),
      h('button', { class: 'btn primary small', onclick: githubCreateDialog }, 'GitHub\'da depo oluştur'),
      h('p', { class: 'muted' }, 'ya da var olan boş bir deponun adresini yapıştırın:'),
      url,
      h('button', {
        class: 'btn small', onclick: () => {
          const u = url.value.trim();
          if (u) gitAction(() => gitRun(['remote', 'add', 'origin', u]), 'GitHub deposu bağlandı.');
        },
      }, 'Bağla'));
  })();

  const sync = hasOrigin && st.upstream && !st.detached ? h('button', {
    class: 'btn small', onclick: gitSync, title: `${st.upstream} ile önce pull, sonra push`,
  }, 'Eşitle') : null;
  const remoteBtns = hasOrigin ? h('div', { class: 'git-btns' },
    h('button', { class: 'btn small', title: 'GitHub\'daki yeni commit\'leri indir; dosyalarınıza dokunmaz', onclick: gitFetch }, 'Fetch'),
    h('button', { class: 'btn small', disabled: !st.upstream || st.detached, title: 'Yeni commit\'leri indir ve dosyalara uygula', onclick: gitPull }, `Pull${st.behind ? ' ↓' + st.behind : ''}`),
    h('button', { class: 'btn small', disabled: st.detached, title: st.upstream ? `Commit'lerinizi ${st.upstream} dalına gönder` : 'Dalı GitHub\'a ilk kez gönder', onclick: gitPush },
      `${st.upstream || st.detached ? 'Push' : 'GitHub\'a gönder'}${st.ahead ? ' ↑' + st.ahead : ''}`)) : null;
  const headCommit = log.find((c) => c.hash === head);
  const detachedBox = st.detached ? h('div', { class: 'git-detached' },
    h('p', {}, `Eski bir commit'e bakıyorsunuz: ${headCommit ? `${headCommit.short} — ${headCommit.subject}` : head.slice(0, 7)}. Burada yapacağınız commit'ler bir dala ait olmaz.`),
    branches.map((b) => h('button', { class: 'btn primary small', onclick: () => gitCheckout({ refs: [b] }, branches) }, `${b} dalına dön`))) : null;

  const stage = (p) => gitAction(() => gitRun(['add', '--', p]));
  panel.replaceChildren(...[
    h('div', { class: 'git-head' },
      h('span', { class: 'git-branch', title: st.upstream || 'Uzak dal yok' }, st.detached ? `HEAD @ ${head.slice(0, 7)}` : st.branch || '(dal yok)'),
      h('span', { class: 'spacer' }), sync,
      h('button', { class: 'btn small', title: 'Durumu yenile', onclick: () => refreshGit() }, 'Yenile')),
    remoteBtns,
    detachedBox,
    remoteBox,
    h('div', { class: 'git-commit' }, msg, h('button', { class: 'btn primary small', onclick: gitCommit }, commitLabel)),
    h('div', { class: 'git-lists' },
      gitSection('Çakışmalar', st.conflicts, [], (f) => [['+', 'Çakışmayı düzelttim, hazırla', () => stage(f.path)]]),
      gitSection('Hazırlanan değişiklikler', st.staged,
        [['−', 'Tümünü hazırlıktan çıkar', () => gitAction(() => gitRun(['reset', '-q']))]],
        (f) => [['−', 'Hazırlıktan çıkar', () => gitAction(() => gitRun(['reset', '-q', '--', f.path]))]]),
      gitSection('Değişiklikler', st.changes,
        [['+', 'Tümünü hazırla', () => gitAction(() => gitRun(['add', '-A']))]],
        (f) => [['↺', 'Değişikliği geri al', () => gitDiscard(f)], ['+', 'Hazırla (stage)', () => stage(f.path)]]),
      !st.staged.length && !st.changes.length && !st.conflicts.length ? h('p', { class: 'git-none' }, 'Değişiklik yok.') : null,
      gitHistory(log, head, branches)),
  ].filter(Boolean));
}

function githubCreateDialog() {
  // GitHub depo adında yalnızca harf, rakam, . _ - olabilir
  const slug = app.project.name.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/ı/g, 'i')
    .replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '') || 'latex-projesi';
  const name = h('input', { class: 'input', value: slug });
  const desc = h('input', { class: 'input', placeholder: 'İsteğe bağlı' });
  const vis = h('div', { class: 'template-grid' },
    h('label', {}, h('input', { type: 'radio', name: 'ghvis', value: 'private', checked: true }), 'Özel (private) — yalnızca siz ve davet ettikleriniz görür'),
    h('label', {}, h('input', { type: 'radio', name: 'ghvis', value: 'public' }), 'Herkese açık (public) — herkes görebilir'));
  openModal({
    title: 'GitHub\'da depo oluştur',
    body: h('div', {},
      h('div', { class: 'form-row' }, h('label', {}, 'Depo adı'), name),
      h('div', { class: 'form-row' }, h('label', {}, 'Görünürlük'), vis),
      h('div', { class: 'form-row' }, h('label', {}, 'Açıklama'), desc,
        h('span', { class: 'desc' }, 'GitHub girişi kayıtlı değilse Git giriş penceresini açar.'))),
    buttons: [{ label: 'Vazgeç' }, {
      label: 'Oluştur', primary: true, action: async (btn) => {
        const n = name.value.trim();
        if (!/^[A-Za-z0-9._-]+$/.test(n)) { toast('Depo adında yalnızca harf, rakam, nokta, - ve _ olabilir.', 'error', 5000); name.focus(); return false; }
        const priv = $('input[name=ghvis]:checked', vis).value === 'private';
        btn.disabled = true; btn.textContent = 'Oluşturuluyor…';
        let url;
        try {
          url = await invoke('github_create_repo', { name: n, private: priv, description: desc.value.trim() });
        } catch (e) {
          btn.disabled = false; btn.textContent = 'Oluştur';
          gitErrorDialog(e);
          return false;
        }
        const pushNow = !gitState.st?.noCommits;
        gitAction(async () => {
          await gitRun(['remote', 'add', 'origin', url]);
          if (pushNow) await gitRun(['push', '-u', 'origin', 'HEAD']);
        }, pushNow ? `GitHub'da ${n} oluşturuldu ve gönderildi.` : `GitHub'da ${n} oluşturuldu. İlk commit'ten sonra "GitHub'a gönder"e basın.`);
      },
    }],
  });
}

function cloneDialog() {
  const url = h('input', { class: 'input', placeholder: 'https://github.com/kullanici/depo.git' });
  const loc = h('input', { class: 'input', value: app.settings.projects_dir });
  openModal({
    title: 'GitHub\'dan aç',
    body: h('div', {},
      h('div', { class: 'form-row' }, h('label', {}, 'Depo adresi'), url,
        h('span', { class: 'desc' }, 'Özel depolar için Git, GitHub girişini kendi penceresinde bir kez sorar.')),
      h('div', { class: 'form-row' }, h('label', {}, 'Konum'),
        h('div', { class: 'inline' }, loc, h('button', {
          class: 'btn', onclick: async () => {
            const p = await invoke('pick_folder', { title: 'Deponun indirileceği klasör' });
            if (p) loc.value = p;
          },
        }, 'Değiştir…')),
        h('span', { class: 'desc' }, 'Depo bu klasörün içine kendi adıyla indirilir.'))),
    buttons: [{ label: 'Vazgeç' }, {
      label: 'İndir ve aç', primary: true, action: async (btn) => {
        const u = url.value.trim().replace(/\/+$/, '');
        const parent = loc.value.trim().replace(/[\\/]+$/, '');
        if (!u || !parent) { url.focus(); return false; }
        const name = u.split(/[/:]/).pop().replace(/\.git$/, '');
        btn.disabled = true; btn.textContent = 'İndiriliyor…';
        try {
          await invoke('git', { root: parent, args: ['clone', '--', u, name] });
        } catch (e) {
          btn.disabled = false; btn.textContent = 'İndir ve aç';
          gitErrorDialog(e);
          return false;
        }
        setTimeout(() => openProject(`${parent}\\${name}`), 10);
      },
    }],
  });
}

// ====================================================================== Bölücüler, kısayollar, sürükle-bırak

function showSideView(view) {
  const visible = !document.body.classList.contains('sidebar-hidden');
  if (visible && isGitView() === (view === 'git')) { setSidebarVisible(false); return; }
  document.body.classList.toggle('git-view', view === 'git');
  setSidebarVisible(true);
  if (view === 'git') refreshGit();
}

function setSidebarVisible(show) {
  document.body.classList.toggle('sidebar-hidden', !show);
  $('#btnToggleSidebar').classList.toggle('on', show && !isGitView());
  $('#btnGitView').classList.toggle('on', show && isGitView());
  localStorage.setItem('sidebarHidden', show ? '0' : '1');
  if (app.cm) app.cm.refresh();
}

function setupSplitters() {
  setSidebarVisible(localStorage.getItem('sidebarHidden') !== '1');
  $('#btnToggleSidebar').onclick = () => showSideView('files');
  $('#btnGitView').onclick = () => showSideView('git');
  const outlineWrap = $('#outlineWrap');
  outlineWrap.classList.toggle('collapsed', localStorage.getItem('outlineCollapsed') === '1');
  $('#outlineToggle').onclick = () => {
    outlineWrap.classList.toggle('collapsed');
    localStorage.setItem('outlineCollapsed', outlineWrap.classList.contains('collapsed') ? '1' : '0');
  };
  const sidebar = $('#sidebar');
  const editorPane = $('#editorPane');
  const pdfPane = $('#pdfPane');
  const sw = localStorage.getItem('sidebarWidth'); if (sw) sidebar.style.width = sw;
  const er = localStorage.getItem('editorRatio'); if (er) { editorPane.style.flex = `${er} 1 0`; pdfPane.style.flex = `${1 - er} 1 0`; }
  const drag = (splitter, onMove, onEnd) => {
    splitter.addEventListener('mousedown', (e) => {
      e.preventDefault();
      splitter.classList.add('dragging');
      document.body.style.cursor = 'col-resize';
      const cover = h('div', { style: 'position:fixed;inset:0;z-index:999;cursor:col-resize' });
      document.body.appendChild(cover);
      const mm = (ev) => onMove(ev);
      const mu = () => {
        splitter.classList.remove('dragging'); document.body.style.cursor = ''; cover.remove();
        window.removeEventListener('mousemove', mm); window.removeEventListener('mouseup', mu);
        onEnd && onEnd(); app.cm.refresh();
      };
      window.addEventListener('mousemove', mm); window.addEventListener('mouseup', mu);
    });
  };
  drag($('#split1'), (e) => {
    const w = Math.max(150, Math.min(500, e.clientX));
    sidebar.style.width = w + 'px';
  }, () => localStorage.setItem('sidebarWidth', sidebar.style.width));
  drag($('#split2'), (e) => {
    const left = editorPane.getBoundingClientRect().left;
    const total = editorPane.offsetWidth + pdfPane.offsetWidth;
    const ratio = Math.max(0.15, Math.min(0.85, (e.clientX - left) / total));
    editorPane.style.flex = `${ratio} 1 0`; pdfPane.style.flex = `${1 - ratio} 1 0`;
    app._ratio = ratio;
  }, () => { if (app._ratio) localStorage.setItem('editorRatio', app._ratio); });
}

let fontWheelAcc = 0;

// Ctrl ile basılan yakınlaştırma tuşları: karaktere ve (klavye düzeninden bağımsız) fiziksel tuşa göre
function zoomKey(e) {
  if (e.key === '+' || e.key === '=' || e.code === 'Equal' || e.code === 'NumpadAdd') return 'in';
  if (e.key === '-' || e.code === 'Minus' || e.code === 'NumpadSubtract') return 'out';
  if (e.key === '0' || e.code === 'Digit0' || e.code === 'Numpad0') return 'reset';
  return null;
}
const DEFAULT_FONT_SIZE = 15;
const saveFontSize = debounce(() => updateSettings({ font_size: app.settings.font_size }), 600);

// Editör yazı boyutunu değiştirir (alt çubuktaki düğmeler, Ctrl+tekerlek ve Ctrl +/-/0 ortak kullanır)
function setEditorFontSize(size, save = true) {
  size = Math.max(10, Math.min(30, Math.round(size)));
  $('#fontSize').textContent = String(size);
  if (size === app.settings.font_size) return;
  app.settings.font_size = size;
  if (app.cm) {
    app.cm.getWrapperElement().style.fontSize = size + 'px';
    app.cm.refresh();
  }
  if (save) saveFontSize();
}

function setupShortcuts() {
  // Proje açık değilken de (ana sayfa) Ctrl +/-/0 tüm pencereyi yakınlaştırmasın
  document.addEventListener('keydown', (e) => {
    if (e.ctrlKey && !e.altKey && zoomKey(e) && (!app.project || $('#editor').classList.contains('hidden'))) e.preventDefault();
  }, true);
  document.addEventListener('wheel', (e) => {
    if (!e.ctrlKey || e.defaultPrevented) return;
    if ($('#pdfContainer').contains(e.target)) return;
    e.preventDefault();
    if (e.target.closest && e.target.closest('.CodeMirror')) {
      // Touchpad sıkıştırması çok sayıda küçük olay üretir: hareket biriktikçe 1 punto değiştir
      fontWheelAcc += e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY;
      if (Math.abs(fontWheelAcc) < 40) return;
      const step = fontWheelAcc < 0 ? 1 : -1;
      fontWheelAcc = 0;
      setEditorFontSize(app.settings.font_size + step);
    }
  }, { passive: false });
  $('#editorPane').addEventListener('pointerdown', () => { app.lastArea = 'editor'; });
  for (const [id, fn] of [['#fontDown', () => app.settings.font_size - 1], ['#fontUp', () => app.settings.font_size + 1], ['#fontSize', () => DEFAULT_FONT_SIZE]]) {
    const b = $(id);
    b.addEventListener('mousedown', (e) => e.preventDefault()); // editörün odağı kaybolmasın
    b.addEventListener('click', () => setEditorFontSize(fn()));
  }
  document.addEventListener('keydown', (e) => {
    if (!app.project || $('#editor').classList.contains('hidden')) return;
    if ($('#modalRoot').children.length) return;
    const k = e.key.toLowerCase();
    if (e.ctrlKey && !e.altKey && (k === 's' || (k === 'enter' && e.target.id !== 'gitMsg'))) {
      e.preventDefault(); e.stopPropagation();
      compile(e.shiftKey);
    } else if (e.ctrlKey && !e.shiftKey && !e.altKey && k === 'f') {
      // Ctrl+F: odak PDF tarafındaysa PDF içinde, değilse .tex dosyasında arar
      const inPdf = $('#pdfPane').contains(document.activeElement) && document.activeElement !== document.body;
      const inEditor = document.activeElement && document.activeElement.closest && document.activeElement.closest('.CodeMirror');
      if (inPdf || (!inEditor && app.lastArea === 'pdf')) {
        e.preventDefault(); e.stopPropagation();
        openPdfSearch();
      } else if (app.current && app.docs.get(app.current)) {
        e.preventDefault(); e.stopPropagation();
        openEditorFind(false);
      }
    } else if (e.ctrlKey && !e.shiftKey && !e.altKey && k === 'h') {
      // Ctrl+H: .tex dosyasında bul ve değiştir
      if (app.current && app.docs.get(app.current)) {
        e.preventDefault(); e.stopPropagation();
        openEditorFind(true);
      }
    } else if (e.ctrlKey && !e.altKey && zoomKey(e)) {
      // Tüm pencerenin yakınlaşmasını engelle; PDF odaktaysa PDF'i, değilse editör yazısını büyüt/küçült
      e.preventDefault(); e.stopPropagation();
      const z = zoomKey(e);
      if ($('#pdfPane').contains(document.activeElement)) {
        if (z === 'reset') setZoom('page-width'); else stepZoom(z === 'out' ? 1 / 1.15 : 1.15);
      } else if (z === 'reset') setEditorFontSize(DEFAULT_FONT_SIZE);
      else setEditorFontSize(app.settings.font_size + (z === 'out' ? -1 : 1));
    } else if (e.ctrlKey && e.shiftKey && (k === 'e' || k === 'g')) {
      e.preventDefault(); e.stopPropagation();
      showSideView(k === 'g' ? 'git' : 'files');
    } else if (e.ctrlKey && k === '.') {
      e.preventDefault(); e.stopPropagation();
      syncToPdf();
    } else if (e.key === 'Escape') {
      hideMenus();
    }
  }, true);
}

function setupDragDrop() {
  const overlay = $('#dropOverlay');
  listen('tauri://drag-enter', () => { if (app.project) overlay.classList.remove('hidden'); });
  listen('tauri://drag-over', () => { if (app.project) overlay.classList.remove('hidden'); });
  listen('tauri://drag-leave', () => overlay.classList.add('hidden'));
  listen('tauri://drag-drop', async (e) => {
    overlay.classList.add('hidden');
    const paths = (e.payload && (e.payload.paths || e.payload)) || [];
    if (!Array.isArray(paths) || !paths.length) return;
    if (!app.project) {
      const p = paths[0];
      if (/\.zip$/i.test(p)) importZipFlow(p);
      else openProject(p);
      return;
    }
    importPaths(paths, app.selectedDir);
  });
}
