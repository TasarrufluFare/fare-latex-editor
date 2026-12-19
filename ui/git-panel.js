'use strict';
/* Fare LaTeX Editor — Git paneli (kaynak denetimi), GitHub depo oluşturma ve klonlama.
   app.js'ten sonra yüklenir (index.html); app.js'in genel işlevlerini kullanır. */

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

const gitStatus = () => invoke('git_status', { root: app.project.root }); // ayrıştırma Rust'ta (git.rs, testli)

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
  // İşlem sürerken yazılan metin, sonraki diskten yeniden yükleme ile kaybolmasın
  app.cm.setOption('readOnly', 'nocursor');
  try {
    await saveAll();
    await fn();
    if (okMsg) toast(okMsg, 'ok');
  } catch (e) {
    gitErrorDialog(e);
  } finally {
    gitState.busy = false;
    $('#gitPanel').classList.remove('busy');
    app.cm.setOption('readOnly', false);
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

// Derleme artıkları (.aux, .log...) iki bilgisayar arasında çakışma çıkarmasın diye .gitignore da yazılır
const GITIGNORE = '# LaTeX derleme artıkları\n*.aux\n*.log\n*.out\n*.toc\n*.lof\n*.lot\n*.bbl\n*.blg\n*.bcf\n*.run.xml\n*.fls\n*.fdb_latexmk\n*.synctex.gz\n*.synctex\n*.nav\n*.snm\n*.vrb\n.*.localtex-tmp\n';
async function gitInit() {
  await gitRun(['init', '-b', 'main']);
  const root = app.project.root;
  try {
    await invoke('create_entry', { root, path: '.gitignore', isDir: false });
    await invoke('write_file', { root, path: '.gitignore', content: GITIGNORE, encoding: 'utf-8', eol: 'lf' });
  } catch (_) { /* zaten var: dokunma */ }
  await refreshTree();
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
      h('button', { class: 'btn primary small', onclick: () => gitAction(gitInit, 'Git deposu oluşturuldu.') }, 'Git deposu oluştur')));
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
