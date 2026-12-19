'use strict';
/* Fare LaTeX Editor — PDF görüntüleyici, yakınlaştırma, PDF içinde arama ve SyncTeX.
   app.js'ten sonra yüklenir (index.html); app.js'in genel işlevlerini kullanır. */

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
