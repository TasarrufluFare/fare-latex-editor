//! LaTeX paket yönetimi: CTAN araması, MiKTeX/TeX Live/Tectonic ile kurulum,
//! CTAN'dan doğrudan yerel kurulum.

use crate::engine::EngineInfo;
use crate::util::{app_dir, http_agent, local_packages_dir, no_window};
use serde::{Deserialize, Serialize};
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::Command;
use tauri::{AppHandle, Emitter};

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct CtanPkg {
    pub key: String,
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub caption: String,
}

fn log(app: &AppHandle, msg: &str) {
    let _ = app.emit("package-output", msg.to_string());
}

fn cache_path() -> PathBuf {
    app_dir().join("ctan-packages.json")
}

pub fn ctan_list() -> Result<Vec<CtanPkg>, String> {
    let p = cache_path();
    let fresh = std::fs::metadata(&p)
        .and_then(|m| m.modified())
        .map(|t| t.elapsed().map(|d| d.as_secs() < 7 * 24 * 3600).unwrap_or(false))
        .unwrap_or(false);
    if fresh {
        if let Ok(s) = std::fs::read_to_string(&p) {
            if let Ok(v) = serde_json::from_str::<Vec<CtanPkg>>(&s) {
                return Ok(v);
            }
        }
    }
    match http_agent().get("https://ctan.org/json/2.0/packages").call() {
        Ok(resp) => {
            let mut body = String::new();
            resp.into_reader().take(50_000_000).read_to_string(&mut body).map_err(|e| e.to_string())?;
            let v: Vec<CtanPkg> = serde_json::from_str(&body).map_err(|e| format!("CTAN yanıtı okunamadı: {e}"))?;
            let _ = std::fs::write(&p, &body);
            Ok(v)
        }
        Err(e) => {
            // Çevrimdışıysak eski önbelleği kullan
            if let Ok(s) = std::fs::read_to_string(&p) {
                if let Ok(v) = serde_json::from_str::<Vec<CtanPkg>>(&s) {
                    return Ok(v);
                }
            }
            Err(format!("CTAN'a ulaşılamadı ({e}). İnternet bağlantısı gerekiyor."))
        }
    }
}

pub fn ctan_search(query: &str) -> Result<Vec<CtanPkg>, String> {
    let list = ctan_list()?;
    let q = query.trim().to_lowercase();
    if q.is_empty() {
        return Ok(vec![]);
    }
    let mut scored: Vec<(i32, CtanPkg)> = list
        .into_iter()
        .filter_map(|p| {
            let key = p.key.to_lowercase();
            let cap = p.caption.to_lowercase();
            let score = if key == q {
                0
            } else if key.starts_with(&q) {
                1
            } else if key.contains(&q) {
                2
            } else if cap.contains(&q) {
                3
            } else {
                return None;
            };
            Some((score, p))
        })
        .collect();
    scored.sort_by(|a, b| a.0.cmp(&b.0).then(a.1.key.len().cmp(&b.1.key.len())));
    Ok(scored.into_iter().take(60).map(|(_, p)| p).collect())
}

fn valid_name(name: &str) -> bool {
    !name.is_empty() && name.len() < 80 && name.chars().all(|c| c.is_ascii_alphanumeric() || "-_.".contains(c)) && !name.contains("..")
}

/// Bir komutu çalıştırıp çıktısını satır satır arayüze iletir.
fn run_logged(app: &AppHandle, exe: &Path, args: &[&str], cwd: Option<&Path>) -> Result<(bool, String), String> {
    log(app, &format!("$ {} {}", exe.file_name().unwrap_or_default().to_string_lossy(), args.join(" ")));
    let mut cmd = Command::new(exe);
    no_window(&mut cmd).args(args);
    if let Some(c) = cwd {
        cmd.current_dir(c);
    }
    let out = cmd.output().map_err(|e| format!("{} çalıştırılamadı: {e}", exe.display()))?;
    let mut text = String::from_utf8_lossy(&out.stdout).to_string();
    text.push_str(&String::from_utf8_lossy(&out.stderr));
    for l in text.lines().filter(|l| !l.trim().is_empty()).take(400) {
        log(app, l);
    }
    Ok((out.status.success(), text))
}

/// Paket kurulumu. `method`: "auto" (dağıtımın kendi yöneticisi) ya da "local" (CTAN'dan doğrudan).
pub fn install(app: &AppHandle, info: &EngineInfo, name: &str, method: &str) -> Result<String, String> {
    let name = name.trim().trim_end_matches(".sty").trim_end_matches(".cls");
    if !valid_name(name) {
        return Err("Geçersiz paket adı.".into());
    }
    if method == "local" {
        return install_from_ctan(app, info, name);
    }
    if let Some(sys) = &info.system {
        let bin = PathBuf::from(&sys.bin_dir);
        if sys.dist == "MiKTeX" {
            let miktex = bin.join("miktex.exe");
            if miktex.is_file() {
                let _ = run_logged(app, &miktex, &["packages", "update-package-database"], None);
                if let Ok((true, _)) = run_logged(app, &miktex, &["packages", "install", name], None) {
                    return Ok(format!("'{name}' MiKTeX ile kuruldu."));
                }
            }
            let mpm = bin.join("mpm.exe");
            if mpm.is_file() {
                let arg = format!("--install={name}");
                if let Ok((true, _)) = run_logged(app, &mpm, &[&arg], None) {
                    return Ok(format!("'{name}' MiKTeX ile kuruldu."));
                }
            }
            log(app, "MiKTeX ile kurulamadı, CTAN'dan doğrudan kurulum deneniyor…");
            return install_from_ctan(app, info, name);
        }
        if sys.dist == "TeX Live" {
            let tlmgr = if bin.join("tlmgr.bat").is_file() { bin.join("tlmgr.bat") } else { bin.join("tlmgr") };
            if let Ok((true, _)) = run_logged(app, &tlmgr, &["install", name], None) {
                return Ok(format!("'{name}' TeX Live (tlmgr) ile kuruldu."));
            }
            log(app, "tlmgr ile kurulamadı, CTAN'dan doğrudan kurulum deneniyor…");
            return install_from_ctan(app, info, name);
        }
    }
    if let Some(tec) = &info.tectonic {
        // Tectonic paketleri derleme sırasında kendisi indirir; burada önceden indiriyoruz.
        let dir = app_dir().join("tmp").join(format!("pkg-{name}"));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
        let attempts = [
            format!("\\documentclass{{article}}\n\\usepackage{{{name}}}\n\\begin{{document}}\nx\n\\end{{document}}\n"),
            format!("\\documentclass{{{name}}}\n\\begin{{document}}\nx\n\\end{{document}}\n"),
        ];
        for (i, src) in attempts.iter().enumerate() {
            let f = dir.join(format!("t{i}.tex"));
            std::fs::write(&f, src).map_err(|e| e.to_string())?;
            log(app, if i == 0 { "Tectonic paket deposundan indiriliyor…" } else { "Belge sınıfı olarak deneniyor…" });
            let fname = format!("t{i}.tex");
            let outdir = dir.to_string_lossy().to_string();
            if let Ok((true, _)) = run_logged(app, Path::new(tec), &[&fname, "--outdir", &outdir], Some(&dir)) {
                let _ = std::fs::remove_dir_all(&dir);
                return Ok(format!(
                    "'{name}' hazır. Tectonic paketi indirdi ve önbelleğe aldı; belgelerinizde doğrudan \\usepackage{{{name}}} kullanabilirsiniz."
                ));
            }
        }
        let _ = std::fs::remove_dir_all(&dir);
        log(app, "Tectonic deposunda bulunamadı, CTAN'dan doğrudan kurulum deneniyor…");
        return install_from_ctan(app, info, name);
    }
    install_from_ctan(app, info, name)
}

const KEEP_EXT: &[&str] = &[
    "sty", "cls", "clo", "cfg", "def", "fd", "bst", "bbx", "cbx", "lbx", "dbx", "ldf", "tex", "ist", "lua", "pro", "map", "enc", "tfm",
    "pfb", "otf", "ttf", "vf", "afm", "code.tex",
];

fn keep(name: &str) -> bool {
    let lower = name.to_lowercase();
    if lower.contains("/doc/") || lower.starts_with("doc/") || lower.contains("/source/") && !lower.ends_with(".ins") {
        return false;
    }
    let ext = lower.rsplit('.').next().unwrap_or("");
    KEEP_EXT.contains(&ext)
}

/// CTAN'dan paketi indirip %LOCALAPPDATA%\FareLatexEditor\packages\<ad> içine kurar.
pub fn install_from_ctan(app: &AppHandle, info: &EngineInfo, name: &str) -> Result<String, String> {
    let agent = http_agent();
    log(app, &format!("CTAN'da '{name}' aranıyor…"));
    let meta: serde_json::Value = agent
        .get(&format!("https://ctan.org/json/2.0/pkg/{name}"))
        .call()
        .map_err(|e| format!("CTAN'a ulaşılamadı ya da paket yok: {e}"))?
        .into_json()
        .map_err(|e| e.to_string())?;
    if meta.get("errors").is_some() || meta.get("id").is_none() {
        return Err(format!("CTAN'da '{name}' adlı paket bulunamadı."));
    }
    let target = local_packages_dir().join(name);
    let _ = std::fs::remove_dir_all(&target);
    std::fs::create_dir_all(&target).map_err(|e| e.to_string())?;

    let mut installed: Vec<String> = Vec::new();
    let install_path = meta["install"].as_str().unwrap_or("");
    let ctan_path = meta["ctan"]["path"].as_str().unwrap_or("");
    let is_file = meta["ctan"]["file"].as_bool().unwrap_or(false);

    let download = |url: &str| -> Result<Vec<u8>, String> {
        log(app, &format!("İndiriliyor: {url}"));
        let resp = agent.get(url).call().map_err(|e| format!("İndirilemedi: {e}"))?;
        let mut buf = Vec::new();
        resp.into_reader().take(300_000_000).read_to_end(&mut buf).map_err(|e| e.to_string())?;
        Ok(buf)
    };

    let extract = |bytes: Vec<u8>, only_tex_tree: bool, installed: &mut Vec<String>| -> Result<(), String> {
        let mut zip = zip::ZipArchive::new(std::io::Cursor::new(bytes)).map_err(|e| format!("Arşiv açılamadı: {e}"))?;
        for i in 0..zip.len() {
            let mut e = zip.by_index(i).map_err(|e| e.to_string())?;
            if e.is_dir() {
                continue;
            }
            let Some(path) = e.enclosed_name() else { continue };
            let p = path.to_string_lossy().replace('\\', "/");
            let lower = p.to_lowercase();
            let ok = if only_tex_tree {
                (lower.starts_with("tex/") || lower.starts_with("bibtex/") || lower.starts_with("fonts/") || lower.starts_with("scripts/"))
                    && !lower.starts_with("doc/")
                    && !lower.starts_with("source/")
            } else {
                keep(&p) || lower.ends_with(".ins") || lower.ends_with(".dtx")
            };
            if !ok {
                continue;
            }
            let Some(fname) = path.file_name() else { continue };
            let mut buf = Vec::new();
            e.read_to_end(&mut buf).map_err(|e| e.to_string())?;
            std::fs::write(target.join(fname), &buf).map_err(|e| e.to_string())?;
            installed.push(fname.to_string_lossy().to_string());
        }
        Ok(())
    };

    if !install_path.is_empty() {
        let bytes = download(&format!("https://mirrors.ctan.org/install{install_path}"))?;
        extract(bytes, true, &mut installed)?;
    } else if !ctan_path.is_empty() {
        if is_file {
            let bytes = download(&format!("https://mirrors.ctan.org{ctan_path}"))?;
            let fname = ctan_path.rsplit('/').next().unwrap_or(name);
            std::fs::write(target.join(fname), bytes).map_err(|e| e.to_string())?;
            installed.push(fname.to_string());
        } else {
            let bytes = download(&format!("https://mirrors.ctan.org{}.zip", ctan_path.trim_end_matches('/')))?;
            extract(bytes, false, &mut installed)?;
        }
    } else {
        return Err("Bu paket için indirilebilir dosya bulunamadı.".into());
    }

    let has_ready = installed.iter().any(|f| f.ends_with(".sty") || f.ends_with(".cls"));
    let ins: Vec<String> = installed.iter().filter(|f| f.ends_with(".ins")).cloned().collect();
    if !has_ready && !ins.is_empty() {
        log(app, "Paket kaynak koddan (.ins/.dtx) üretiliyor…");
        for f in &ins {
            generate_from_ins(app, info, &target, f);
        }
    }
    let files: Vec<String> = std::fs::read_dir(&target)
        .map(|rd| rd.flatten().map(|e| e.file_name().to_string_lossy().to_string()).collect())
        .unwrap_or_default();
    let usable = files.iter().filter(|f| f.ends_with(".sty") || f.ends_with(".cls") || f.ends_with(".bst") || f.ends_with(".tex")).count();
    if usable == 0 {
        let _ = std::fs::remove_dir_all(&target);
        return Err("Paket indirildi ancak kullanılabilir .sty/.cls dosyası bulunamadı.".into());
    }
    Ok(format!("'{name}' CTAN'dan yerel olarak kuruldu ({} dosya).", files.len()))
}

fn generate_from_ins(app: &AppHandle, info: &EngineInfo, dir: &Path, ins: &str) {
    if let Some(sys) = &info.system {
        let bin = PathBuf::from(&sys.bin_dir);
        let exe = if bin.join("latex.exe").is_file() { bin.join("latex.exe") } else { bin.join("pdflatex.exe") };
        let _ = run_logged(app, &exe, &["-interaction=batchmode", ins], Some(dir));
    } else if let Some(tec) = &info.tectonic {
        let outdir = dir.to_string_lossy().to_string();
        let _ = run_logged(
            app,
            Path::new(tec),
            &[ins, "--outdir", &outdir, "--keep-intermediates", "-Z", "continue-on-errors"],
            Some(dir),
        );
    }
}

#[derive(Serialize, Clone, Debug)]
pub struct LocalPkg {
    pub name: String,
    pub files: Vec<String>,
}

pub fn list_local() -> Vec<LocalPkg> {
    let mut v = Vec::new();
    if let Ok(rd) = std::fs::read_dir(local_packages_dir()) {
        for e in rd.flatten() {
            if e.path().is_dir() {
                let mut files: Vec<String> = std::fs::read_dir(e.path())
                    .map(|rd| rd.flatten().map(|f| f.file_name().to_string_lossy().to_string()).collect())
                    .unwrap_or_default();
                files.sort();
                v.push(LocalPkg { name: e.file_name().to_string_lossy().to_string(), files });
            }
        }
    }
    v.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()));
    v
}

pub fn remove_local(name: &str) -> Result<(), String> {
    if !valid_name(name) && name != "_kendi-dosyalarim" {
        return Err("Geçersiz paket adı.".into());
    }
    std::fs::remove_dir_all(local_packages_dir().join(name)).map_err(|e| e.to_string())
}

/// Kullanıcının kendi .sty/.cls/.bst dosyalarını tüm projelerde kullanılabilir yapar.
pub fn add_local_files(paths: &[String]) -> Result<usize, String> {
    let dir = local_packages_dir().join("_kendi-dosyalarim");
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let mut n = 0;
    for p in paths {
        let src = PathBuf::from(p);
        if let Some(name) = src.file_name() {
            std::fs::copy(&src, dir.join(name)).map_err(|e| e.to_string())?;
            n += 1;
        }
    }
    Ok(n)
}

/// Tectonic'in paket önbelleği (%LOCALAPPDATA%\TectonicProject\Tectonic).
pub fn tectonic_cache_dir() -> PathBuf {
    dirs::cache_dir()
        .or_else(dirs::data_local_dir)
        .unwrap_or_else(std::env::temp_dir)
        .join("TectonicProject")
        .join("Tectonic")
}

pub fn dir_size(p: &Path) -> u64 {
    walkdir::WalkDir::new(p).into_iter().flatten().filter_map(|e| e.metadata().ok()).filter(|m| m.is_file()).map(|m| m.len()).sum()
}
