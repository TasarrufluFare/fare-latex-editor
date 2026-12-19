'use strict';
/* Fare LaTeX Editor — Paket yöneticisi ve Ayarlar pencereleri.
   app.js'ten sonra yüklenir (index.html); app.js'in genel işlevlerini kullanır. */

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
