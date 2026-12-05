//! Derleme hattı: Tectonic ya da sistem TeX'i (pdfLaTeX/XeLaTeX/LuaLaTeX + BibTeX/Biber/MakeIndex).

use crate::engine::{EngineInfo, SystemTex};
use crate::logparse::{parse_log, parse_tectonic_output, LogEntry};
use crate::util::{builds_dir, fnv_hash, local_packages_dir, no_window};
use regex::Regex;
use serde::{Deserialize, Serialize};
use std::io::{BufRead, BufReader, Read};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{mpsc, LazyLock, Mutex};
use std::time::{Duration, Instant, SystemTime};

#[derive(Default)]
pub struct CompileState {
    pub pid: Mutex<Option<u32>>,
    pub cancelled: AtomicBool,
    pub running: AtomicBool,
}

#[derive(Deserialize, Clone, Debug)]
pub struct CompileRequest {
    pub root: String,
    pub main_file: String,
    pub compiler: String,
    #[serde(default)]
    pub clean: bool,
    #[serde(default)]
    pub shell_escape: bool,
}

#[derive(Serialize, Clone, Debug, Default)]
pub struct CompileResult {
    /// "success" | "error" | "failure" | "cancelled"
    pub status: String,
    pub pdf: Option<String>,
    pub pdf_fresh: bool,
    pub engine: String,
    pub entries: Vec<LogEntry>,
    pub log: String,
    pub output: String,
    pub duration_ms: u64,
    pub notes: Vec<String>,
}

enum Engine {
    Tectonic(PathBuf),
    System { sys: SystemTex, exe: String },
}

pub fn build_dir_for(root: &Path) -> PathBuf {
    let name: String = root
        .file_name()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_else(|| "proje".into())
        .chars()
        .map(|c| if c.is_alphanumeric() || c == '-' || c == '_' { c } else { '_' })
        .take(40)
        .collect();
    // Yol yazımından bağımsız olsun (C:/x ve C:\x\ aynı klasör)
    let key = root.to_string_lossy().replace('/', "\\");
    let key = key.trim_start_matches("\\\\?\\").trim_end_matches('\\');
    builds_dir().join(format!("{name}-{:016x}", fnv_hash(key)))
}

static RE_MAGIC: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?im)^\s*%\s*!\s*TeX\s+(?:TS-)?program\s*=\s*([A-Za-z]+)").unwrap()
});
static RE_RERUN: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(Rerun to get|Please rerun LaTeX|Label\(s\) may have changed|Please \(re\)run|Rerun LaTeX|rerunfilecheck Warning|Table widths have changed)").unwrap()
});

fn magic_program(content: &str) -> Option<String> {
    let head: String = content.lines().take(30).collect::<Vec<_>>().join("\n");
    RE_MAGIC.captures(&head).map(|c| c[1].to_lowercase())
}

fn needs_unicode_engine(content: &str) -> bool {
    content.lines().filter(|l| !l.trim_start().starts_with('%')).any(|l| {
        l.contains("{fontspec}") || l.contains("{unicode-math}") || l.contains("{polyglossia}") || l.contains("\\setmainfont")
    })
}

/// `\bibliography{...}` `\begin{document}`'ten önce yazılmışsa satır numarasını (1'den) döndürür.
/// Preamble'da `.aux` henüz açık olmadığından `\bibdata` yazılmaz; BibTeX hiç çalışmaz
/// ve tüm atıflar "?" olarak kalır.
fn bibliography_in_preamble(content: &str) -> Option<u32> {
    static BIB: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\\bibliography\s*\{").unwrap());
    static BEGIN_DOC: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\\begin\s*\{document\}").unwrap());
    for (i, line) in content.lines().enumerate() {
        let code = strip_tex_comment(line);
        let doc_at = BEGIN_DOC.find(code).map(|m| m.start());
        if let Some(m) = BIB.find(code) {
            if doc_at.map_or(true, |d| m.start() < d) {
                return Some(i as u32 + 1);
            }
        }
        if doc_at.is_some() {
            return None;
        }
    }
    None
}

/// Satırın `%` yorumundan önceki kısmı (`\%` yorum sayılmaz).
fn strip_tex_comment(line: &str) -> &str {
    let b = line.as_bytes();
    let mut i = 0;
    while i < b.len() {
        match b[i] {
            b'\\' => i += 2,
            b'%' => return &line[..i],
            _ => i += 1,
        }
    }
    line
}

fn bib_preamble_warning(content: &str, main_rel: &str) -> Option<LogEntry> {
    let line = bibliography_in_preamble(content)?;
    Some(LogEntry {
        level: "warning".into(),
        message: "\\bibliography{...} komutu \\begin{document}'ten önce (preamble'da) yazılmış. Bu konumda kaynakça \
                  dosyası .aux'a kaydedilmez, BibTeX çalışmaz ve tüm atıflar \"?\" olarak görünür. Komutu belgenin \
                  sonuna, kaynakçanın çıkmasını istediğiniz yere taşıyın (ör. \\bibliographystyle{IEEEtran} ile birlikte)."
            .into(),
        file: Some(main_rel.to_string()),
        source: Some(main_rel.to_string()),
        line: Some(line),
        context: String::new(),
        missing: None,
    })
}

fn resolve_engine(req: &CompileRequest, info: &EngineInfo, content: &str, notes: &mut Vec<String>) -> Result<Engine, String> {
    let sys = info.system.clone().filter(|s| !s.engines.is_empty());
    let tec = info.tectonic.clone().map(PathBuf::from);
    let mut wanted = req.compiler.to_lowercase();
    if wanted.is_empty() {
        wanted = "auto".into();
    }
    if wanted == "auto" {
        if let Some(m) = magic_program(content) {
            if ["pdflatex", "xelatex", "lualatex", "tectonic"].contains(&m.as_str()) {
                wanted = m;
            }
        }
    }
    if wanted == "auto" {
        if let Some(s) = &sys {
            let exe = if needs_unicode_engine(content) {
                if s.engines.contains(&"xelatex".to_string()) { "xelatex" } else { "lualatex" }
            } else {
                "pdflatex"
            };
            if s.engines.iter().any(|e| e == exe) {
                return Ok(Engine::System { sys: s.clone(), exe: exe.into() });
            }
            return Ok(Engine::System { sys: s.clone(), exe: s.engines[0].clone() });
        }
        if let Some(t) = tec {
            return Ok(Engine::Tectonic(t));
        }
        return Err("NO_ENGINE".into());
    }
    if wanted == "tectonic" {
        if let Some(t) = tec {
            return Ok(Engine::Tectonic(t));
        }
        if let Some(s) = sys {
            notes.push("Tectonic kurulu değil; sistemdeki TeX ile derlendi.".into());
            let exe = if s.engines.contains(&"xelatex".to_string()) { "xelatex".to_string() } else { s.engines[0].clone() };
            return Ok(Engine::System { sys: s, exe });
        }
        return Err("NO_ENGINE".into());
    }
    if let Some(s) = &sys {
        if s.engines.contains(&wanted) {
            return Ok(Engine::System { sys: s.clone(), exe: wanted });
        }
    }
    if let Some(t) = tec {
        notes.push(format!(
            "{} bu bilgisayarda kurulu değil; belge yerleşik Tectonic (XeLaTeX uyumlu) motoruyla derlendi.",
            match wanted.as_str() {
                "pdflatex" => "pdfLaTeX",
                "xelatex" => "XeLaTeX",
                "lualatex" => "LuaLaTeX",
                _ => "İstenen derleyici",
            }
        ));
        return Ok(Engine::Tectonic(t));
    }
    if let Some(s) = sys {
        notes.push(format!("{wanted} bulunamadı; {} kullanıldı.", s.engines[0]));
        let exe = s.engines[0].clone();
        return Ok(Engine::System { sys: s, exe });
    }
    Err("NO_ENGINE".into())
}

/// Yerel (CTAN'dan indirilmiş) paket klasörleri.
pub fn local_package_dirs() -> Vec<PathBuf> {
    let mut v = Vec::new();
    if let Ok(rd) = std::fs::read_dir(local_packages_dir()) {
        for e in rd.flatten() {
            if e.path().is_dir() {
                v.push(e.path());
            }
        }
    }
    v.sort();
    v
}

struct Runner<'a> {
    emit: &'a dyn Fn(&str),
    state: &'a CompileState,
    output: String,
    notes: Vec<String>,
}

impl Runner<'_> {
    fn emit_lines(&self, lines: &str) {
        (self.emit)(lines);
    }

    /// Bir süreci çalıştırır, çıktısını canlı olarak arayüze iletir.
    fn run(&mut self, exe: &Path, args: &[String], cwd: &Path, envs: &[(String, String)]) -> Result<i32, String> {
        if self.state.cancelled.load(Ordering::SeqCst) {
            return Err("CANCELLED".into());
        }
        let shown = format!(
            "$ {} {}\n",
            exe.file_name().map(|s| s.to_string_lossy().to_string()).unwrap_or_default(),
            args.join(" ")
        );
        self.output.push_str(&shown);
        self.emit_lines(&shown);

        let mut cmd = Command::new(exe);
        no_window(&mut cmd)
            .args(args)
            .current_dir(cwd)
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        for (k, v) in envs {
            cmd.env(k, v);
        }
        let mut child = cmd.spawn().map_err(|e| format!("{} başlatılamadı: {e}", exe.display()))?;
        *self.state.pid.lock().unwrap() = Some(child.id());

        let (tx, rx) = mpsc::channel::<String>();
        let mut handles = Vec::new();
        if let Some(out) = child.stdout.take() {
            let tx = tx.clone();
            handles.push(std::thread::spawn(move || pump(out, tx)));
        }
        if let Some(err) = child.stderr.take() {
            let tx = tx.clone();
            handles.push(std::thread::spawn(move || pump(err, tx)));
        }
        drop(tx);

        let mut batch = String::new();
        let mut last = Instant::now();
        loop {
            match rx.recv_timeout(Duration::from_millis(120)) {
                Ok(line) => {
                    batch.push_str(&line);
                    batch.push('\n');
                }
                Err(mpsc::RecvTimeoutError::Timeout) => {}
                Err(mpsc::RecvTimeoutError::Disconnected) => break,
            }
            if !batch.is_empty() && last.elapsed() > Duration::from_millis(120) {
                self.emit_lines(&batch);
                self.output.push_str(&batch);
                batch.clear();
                last = Instant::now();
            }
        }
        if !batch.is_empty() {
            self.emit_lines(&batch);
            self.output.push_str(&batch);
        }
        for h in handles {
            let _ = h.join();
        }
        let status = child.wait().map_err(|e| e.to_string())?;
        *self.state.pid.lock().unwrap() = None;
        if self.state.cancelled.load(Ordering::SeqCst) {
            return Err("CANCELLED".into());
        }
        Ok(status.code().unwrap_or(-1))
    }
}

fn pump<R: Read>(r: R, tx: mpsc::Sender<String>) {
    let mut reader = BufReader::new(r);
    let mut buf = Vec::new();
    loop {
        buf.clear();
        match reader.read_until(b'\n', &mut buf) {
            Ok(0) | Err(_) => break,
            Ok(_) => {
                let s = String::from_utf8_lossy(&buf).trim_end_matches(['\r', '\n']).to_string();
                if tx.send(s).is_err() {
                    break;
                }
            }
        }
    }
}

pub fn cancel(state: &CompileState) {
    state.cancelled.store(true, Ordering::SeqCst);
    if let Some(pid) = *state.pid.lock().unwrap() {
        let _ = no_window(&mut Command::new("taskkill")).args(["/F", "/T", "/PID", &pid.to_string()]).output();
    }
}

fn mtime(p: &Path) -> Option<SystemTime> {
    std::fs::metadata(p).and_then(|m| m.modified()).ok()
}

fn mirror_dirs(root: &Path, out: &Path) {
    for e in walkdir::WalkDir::new(root)
        .max_depth(6)
        .into_iter()
        .filter_entry(|e| !e.file_name().to_string_lossy().starts_with('.'))
        .flatten()
    {
        if e.file_type().is_dir() {
            if let Ok(rel) = e.path().strip_prefix(root) {
                if !rel.as_os_str().is_empty() {
                    let _ = std::fs::create_dir_all(out.join(rel));
                }
            }
        }
    }
}

pub fn compile(emit: &dyn Fn(&str), state: &CompileState, info: &EngineInfo, req: &CompileRequest) -> CompileResult {
    let started = Instant::now();
    let root = PathBuf::from(&req.root);
    let main_rel = req.main_file.replace('\\', "/");
    let main_path = root.join(&main_rel);
    let mut res = CompileResult::default();

    let content = match std::fs::read(&main_path) {
        Ok(b) => String::from_utf8_lossy(&b).to_string(),
        Err(_) => {
            res.status = "failure".into();
            res.entries.push(err_entry(&format!("Ana dosya bulunamadı: {main_rel}")));
            return res;
        }
    };

    let engine = match resolve_engine(req, info, &content, &mut res.notes) {
        Ok(e) => e,
        Err(e) => {
            res.status = "failure".into();
            res.engine = "yok".into();
            res.entries.push(err_entry(if e == "NO_ENGINE" {
                "NO_ENGINE"
            } else {
                &e
            }));
            return res;
        }
    };

    let out_dir = build_dir_for(&root);
    if req.clean {
        let _ = std::fs::remove_dir_all(&out_dir);
    }
    let _ = std::fs::create_dir_all(&out_dir);
    mirror_dirs(&root, &out_dir);

    let stem = Path::new(&main_rel).file_stem().map(|s| s.to_string_lossy().to_string()).unwrap_or("main".into());
    let pdf_path = out_dir.join(format!("{stem}.pdf"));
    let log_path = out_dir.join(format!("{stem}.log"));
    let pdf_before = mtime(&pdf_path);
    let _ = std::fs::remove_file(&log_path);

    let mut runner = Runner { emit, state, output: String::new(), notes: Vec::new() };
    let mut cancelled = false;

    let run_result: Result<(), String> = match &engine {
        Engine::Tectonic(tec) => {
            res.engine = "Tectonic (XeLaTeX)".into();
            run_tectonic(&mut runner, tec, &root, &main_rel, &out_dir, req.shell_escape)
        }
        Engine::System { sys, exe } => {
            res.engine = format!(
                "{} ({})",
                match exe.as_str() {
                    "pdflatex" => "pdfLaTeX",
                    "xelatex" => "XeLaTeX",
                    "lualatex" => "LuaLaTeX",
                    x => x,
                },
                sys.dist
            );
            run_system(&mut runner, sys, exe, &root, &main_rel, &stem, &out_dir, &log_path, req.shell_escape)
        }
    };
    if let Err(e) = run_result {
        if e == "CANCELLED" {
            cancelled = true;
        } else {
            res.entries.push(err_entry(&e));
        }
    }

    res.notes.extend(runner.notes.drain(..));
    res.output = runner.output;
    res.log = std::fs::read(&log_path).map(|b| String::from_utf8_lossy(&b).to_string()).unwrap_or_default();
    let mut entries = if !res.log.is_empty() { parse_log(&res.log, &root) } else { Vec::new() };
    if matches!(engine, Engine::Tectonic(_)) {
        // Tectonic bazı hataları yalnızca stderr'e yazar
        // (log dosyasında hata bulunamadıysa yedek olarak kullan)
        if !entries.iter().any(|e| e.level == "error") {
            for e in parse_tectonic_output(&res.output, &root) {
                let dup = entries.iter().any(|x| x.level == e.level && x.line == e.line && x.message.starts_with(e.message.trim_end_matches('.')));
                if !dup && (e.level == "error" || res.log.is_empty()) {
                    entries.push(e);
                }
            }
        }
    }
    entries.extend(res.entries.drain(..));
    if let Some(w) = bib_preamble_warning(&content, &main_rel) {
        // Ardından gelen onlarca "Citation undefined" uyarısının asıl nedeni bu; en üstte göster
        entries.insert(0, w);
    }
    if res.log.contains("No pages of output") {
        // Boş belge: motorun (xdvipdfmx) anlaşılmaz hataları yerine açık bir mesaj göster
        entries.retain(|e| !e.message.contains("xdvipdfmx") && !e.message.contains("something bad happened"));
        entries.insert(0, err_entry("Belge boş: \\begin{document} ile \\end{document} arasına içerik yazın."));
    }
    res.entries = entries;

    let pdf_after = mtime(&pdf_path);
    res.pdf_fresh = pdf_after.is_some() && pdf_after != pdf_before;
    if pdf_after.is_some() {
        res.pdf = Some(pdf_path.to_string_lossy().to_string());
    }
    let has_errors = res.entries.iter().any(|e| e.level == "error");
    res.status = if cancelled {
        "cancelled".into()
    } else if !res.pdf_fresh {
        if !has_errors {
            let tail: Vec<&str> = res.output.lines().rev().take(15).collect::<Vec<_>>().into_iter().rev().collect();
            res.entries.insert(0, LogEntry {
                level: "error".into(),
                message: "Derleme başarısız oldu ve PDF üretilemedi.".into(),
                file: None,
                source: None,
                line: None,
                context: tail.join("\n"),
                missing: None,
            });
        }
        "failure".into()
    } else if has_errors {
        "error".into()
    } else {
        "success".into()
    };
    res.duration_ms = started.elapsed().as_millis() as u64;
    res
}

fn err_entry(msg: &str) -> LogEntry {
    LogEntry {
        level: "error".into(),
        message: msg.to_string(),
        file: None,
        source: None,
        line: None,
        context: String::new(),
        missing: None,
    }
}

fn run_tectonic(r: &mut Runner, tec: &Path, root: &Path, main_rel: &str, out_dir: &Path, shell_escape: bool) -> Result<(), String> {
    let base: Vec<String> = vec![
        main_rel.to_string(),
        "--outdir".into(),
        out_dir.to_string_lossy().to_string(),
        "--synctex".into(),
        "--keep-logs".into(),
        "--keep-intermediates".into(),
    ];
    let mut extra: Vec<String> = Vec::new();
    // Times/Helvetica/Courier gibi klasik yazı tiplerinin XeTeX karşılıkları (bkz. texsupport.rs)
    extra.push("-Z".into());
    extra.push(format!("search-path={}", crate::texsupport::xetex_support_dir().to_string_lossy()));
    for d in local_package_dirs() {
        extra.push("-Z".into());
        extra.push(format!("search-path={}", d.to_string_lossy()));
    }
    if shell_escape {
        extra.push("-Z".into());
        extra.push(format!("shell-escape-cwd={}", root.to_string_lossy()));
    }
    // Overleaf gibi: hata olsa bile mümkünse PDF üret
    let mut args = base.clone();
    args.extend(extra.iter().cloned());
    args.push("-Z".into());
    args.push("continue-on-errors".into());
    let before = r.output.len();
    let code = r.run(tec, &args, root, &[])?;
    let produced = r.output[before..].to_string();
    if code != 0 && (produced.contains("continue-on-errors") || produced.contains("unrecognized") || produced.contains("Unknown")) && produced.contains("-Z") {
        // Eski Tectonic sürümü bu seçeneği tanımıyor olabilir
        let mut a = base.clone();
        a.extend(extra.iter().cloned());
        r.run(tec, &a, root, &[])?;
    } else if code != 0 && produced.contains("program not found") && produced.to_lowercase().contains("biber") {
        // biblatex varsayılan olarak Biber ister; Tectonic onu çalıştıramaz.
        // En azından PDF'i üretmek için tek TeX geçişiyle yeniden derle.
        r.notes.push(
            "Belge biblatex'i Biber ile kullanıyor ancak Biber bu motorda yok; kaynakça oluşturulamadı. \
             Çözüm: \\usepackage[backend=bibtex]{biblatex} yazın ya da MiKTeX/TeX Live kurup derleyiciyi pdfLaTeX yapın."
                .into(),
        );
        args.push("--pass".into());
        args.push("tex".into());
        r.run(tec, &args, root, &[])?;
    }
    Ok(())
}

#[allow(clippy::too_many_arguments)]
fn run_system(
    r: &mut Runner,
    sys: &SystemTex,
    exe: &str,
    root: &Path,
    main_rel: &str,
    stem: &str,
    out_dir: &Path,
    log_path: &Path,
    shell_escape: bool,
) -> Result<(), String> {
    let bin = PathBuf::from(&sys.bin_dir);
    let engine_exe = bin.join(format!("{exe}.exe"));
    let miktex = sys.dist == "MiKTeX";
    let pkg_dirs = local_package_dirs();
    let main_dir = root.join(main_rel).parent().map(|p| p.to_path_buf()).unwrap_or(root.to_path_buf());

    let mut args: Vec<String> = vec![
        "-interaction=nonstopmode".into(),
        "-file-line-error".into(),
        "-synctex=1".into(),
        format!("-output-directory={}", out_dir.to_string_lossy()),
    ];
    if shell_escape {
        args.push("-shell-escape".into());
    }
    let mut envs: Vec<(String, String)> = Vec::new();
    if miktex {
        args.push("-enable-installer".into());
        for d in &pkg_dirs {
            args.push(format!("-include-directory={}", d.to_string_lossy()));
        }
    } else if !pkg_dirs.is_empty() {
        let mut tex = String::from(".;");
        for d in &pkg_dirs {
            tex.push_str(&format!("{}//;", d.to_string_lossy()));
        }
        envs.push(("TEXINPUTS".into(), tex.clone()));
        envs.push(("BSTINPUTS".into(), tex));
    }
    args.push(main_rel.to_string());

    let sep = ";";
    let bib_env = vec![
        ("BIBINPUTS".to_string(), format!("{}{sep}{}{sep}", root.to_string_lossy(), main_dir.to_string_lossy())),
        (
            "BSTINPUTS".to_string(),
            format!(
                "{}{sep}{}{sep}{}",
                root.to_string_lossy(),
                main_dir.to_string_lossy(),
                pkg_dirs.iter().map(|d| format!("{}//{sep}", d.to_string_lossy())).collect::<String>()
            ),
        ),
    ];

    let mut runs = 0;
    let mut forced_reruns = 0;
    loop {
        r.run(&engine_exe, &args, root, &envs)?;
        runs += 1;
        let log = std::fs::read(log_path).map(|b| String::from_utf8_lossy(&b).to_string()).unwrap_or_default();
        if log.contains("Emergency stop") || log.contains("Fatal error occurred") || log.is_empty() {
            break;
        }
        if runs == 1 {
            let aux = std::fs::read_to_string(out_dir.join(format!("{stem}.aux"))).unwrap_or_default();
            let bcf = out_dir.join(format!("{stem}.bcf"));
            if bcf.is_file() && sys.has_biber {
                let bargs = vec!["--output-directory".to_string(), out_dir.to_string_lossy().to_string(), stem.to_string()];
                r.run(&bin.join("biber.exe"), &bargs, root, &[])?;
                forced_reruns = 1;
            } else if aux.contains("\\bibdata{") && sys.has_bibtex {
                let mut bargs: Vec<String> = Vec::new();
                if miktex {
                    bargs.push(format!("-include-directory={}", root.to_string_lossy()));
                    bargs.push(format!("-include-directory={}", main_dir.to_string_lossy()));
                }
                bargs.push(stem.to_string());
                r.run(&bin.join("bibtex.exe"), &bargs, out_dir, &bib_env)?;
                forced_reruns = 2;
            }
            if out_dir.join(format!("{stem}.idx")).is_file() && sys.has_makeindex {
                r.run(&bin.join("makeindex.exe"), &[format!("{stem}.idx")], out_dir, &[])?;
                forced_reruns = forced_reruns.max(1);
            }
            if out_dir.join(format!("{stem}.nlo")).is_file() && sys.has_makeindex {
                r.run(
                    &bin.join("makeindex.exe"),
                    &[format!("{stem}.nlo"), "-s".into(), "nomencl.ist".into(), "-o".into(), format!("{stem}.nls")],
                    out_dir,
                    &[],
                )?;
                forced_reruns = forced_reruns.max(1);
            }
        }
        if runs >= 6 {
            break;
        }
        if forced_reruns > 0 {
            forced_reruns -= 1;
            continue;
        }
        if RE_RERUN.is_match(&log) && runs < 5 {
            continue;
        }
        break;
    }
    Ok(())
}

pub fn clean(root: &Path) {
    let _ = std::fs::remove_dir_all(build_dir_for(root));
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn magic_comment() {
        assert_eq!(magic_program("% !TEX program = XeLaTeX\n\\documentclass{article}").as_deref(), Some("xelatex"));
        assert_eq!(magic_program("%!TeX TS-program = lualatex").as_deref(), Some("lualatex"));
        assert_eq!(magic_program("\\documentclass{article}"), None);
    }

    #[test]
    fn unicode_detection() {
        assert!(needs_unicode_engine("\\usepackage{fontspec}"));
        assert!(!needs_unicode_engine("% \\usepackage{fontspec}\n\\usepackage{amsmath}"));
    }

    #[test]
    fn bibliography_preamble_detection() {
        // Preamble'da: uyar
        assert_eq!(bibliography_in_preamble("\\documentclass{article}\n\\bibliography{refs}\n\\begin{document}\n\\end{document}"), Some(2));
        // Aynı satırda \begin{document}'ten önce
        assert_eq!(bibliography_in_preamble("\\bibliography{refs}\\begin{document}"), Some(1));
        // Doğru konumda: uyarma
        assert_eq!(bibliography_in_preamble("\\documentclass{article}\n\\begin{document}\nx\n\\bibliographystyle{plain}\n\\bibliography{refs}\n\\end{document}"), None);
        assert_eq!(bibliography_in_preamble("\\begin{document}\\bibliography{refs}"), None);
        // Yorum satırı, \bibliographystyle ve \%
        assert_eq!(bibliography_in_preamble("% \\bibliography{refs}\n\\bibliographystyle{plain} 100\\% \\bibliography{x}\n\\begin{document}"), Some(2));
        assert_eq!(bibliography_in_preamble("\\bibliographystyle{plain} % \\bibliography{x}\n\\begin{document}"), None);
        // biblatex'in \addbibresource'u preamble'da olmalı: uyarma
        assert_eq!(bibliography_in_preamble("\\usepackage{biblatex}\n\\addbibresource{refs.bib}\n\\begin{document}"), None);
    }
}
