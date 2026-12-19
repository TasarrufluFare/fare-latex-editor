'use strict';
/* Fare LaTeX Editor — Açılışta yeni sürüm denetimi ve güncelleme penceresi.
   app.js'ten sonra yüklenir (index.html); app.js'in genel işlevlerini kullanır. */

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
