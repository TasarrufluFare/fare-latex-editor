//! TeX motorlarının bulunması (Tectonic, MiKTeX, TeX Live) ve Tectonic'in otomatik kurulumu.

use crate::settings::Settings;
use crate::util::{bin_dir, http_agent, no_window, which};
use serde::Serialize;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::process::Command;

#[derive(Serialize, Clone, Debug, Default)]
pub struct SystemTex {
    /// "MiKTeX" | "TeX Live" | "TeX"
    pub dist: String,
    pub bin_dir: String,
    /// Bulunan motorlar: pdflatex, xelatex, lualatex
    pub engines: Vec<String>,
    pub has_bibtex: bool,
    pub has_biber: bool,
    pub has_makeindex: bool,
}

#[derive(Serialize, Clone, Debug, Default)]
pub struct EngineInfo {
    pub tectonic: Option<String>,
    pub tectonic_version: Option<String>,
    pub tectonic_managed: bool,
    pub system: Option<SystemTex>,
}

impl EngineInfo {
    pub fn any(&self) -> bool {
        self.tectonic.is_some() || self.system.as_ref().map(|s| !s.engines.is_empty()).unwrap_or(false)
    }
}

pub fn managed_tectonic() -> PathBuf {
    bin_dir().join("tectonic.exe")
}

pub fn find_tectonic(settings: &Settings) -> Option<(PathBuf, bool)> {
    if !settings.tectonic_path.trim().is_empty() {
        let p = PathBuf::from(settings.tectonic_path.trim());
        if p.is_file() {
            return Some((p, false));
        }
    }
    let m = managed_tectonic();
    if m.is_file() {
        return Some((m, true));
    }
    which("tectonic.exe").map(|p| (p, false))
}

fn candidate_bin_dirs(settings: &Settings) -> Vec<PathBuf> {
    let mut v = Vec::new();
    if !settings.tex_bin_dir.trim().is_empty() {
        v.push(PathBuf::from(settings.tex_bin_dir.trim()));
    }
    if let Some(p) = which("pdflatex.exe").or_else(|| which("xelatex.exe")).or_else(|| which("lualatex.exe")) {
        if let Some(d) = p.parent() {
            v.push(d.to_path_buf());
        }
    }
    let env = |k: &str| std::env::var_os(k).map(PathBuf::from);
    if let Some(l) = env("LOCALAPPDATA") {
        v.push(l.join("Programs").join("MiKTeX").join("miktex").join("bin").join("x64"));
    }
    for k in ["ProgramFiles", "ProgramFiles(x86)"] {
        if let Some(p) = env(k) {
            v.push(p.join("MiKTeX").join("miktex").join("bin").join("x64"));
            v.push(p.join("MiKTeX").join("miktex").join("bin"));
        }
    }
    if let Some(a) = env("APPDATA") {
        for sub in ["windows", "win32", "win64"] {
            v.push(a.join("TinyTeX").join("bin").join(sub));
        }
    }
    // C:\texlive\<yıl>\bin\windows
    for root in ["C:\\texlive", "D:\\texlive"] {
        if let Ok(rd) = std::fs::read_dir(root) {
            let mut years: Vec<PathBuf> = rd.flatten().map(|e| e.path()).filter(|p| p.is_dir()).collect();
            years.sort();
            years.reverse();
            for y in years {
                for sub in ["windows", "win64", "win32"] {
                    v.push(y.join("bin").join(sub));
                }
            }
        }
    }
    v
}

pub fn find_system_tex(settings: &Settings) -> Option<SystemTex> {
    for dir in candidate_bin_dirs(settings) {
        let engines: Vec<String> = ["pdflatex", "xelatex", "lualatex"]
            .iter()
            .filter(|e| dir.join(format!("{e}.exe")).is_file())
            .map(|s| s.to_string())
            .collect();
        if engines.is_empty() {
            continue;
        }
        let dist = if dir.join("miktex.exe").is_file() || dir.join("mpm.exe").is_file() || dir.join("initexmf.exe").is_file() {
            "MiKTeX"
        } else if dir.join("tlmgr.bat").is_file() || dir.join("tlmgr.exe").is_file() || dir.join("tlmgr").is_file() {
            "TeX Live"
        } else {
            "TeX"
        };
        return Some(SystemTex {
            dist: dist.into(),
            bin_dir: dir.to_string_lossy().to_string(),
            engines,
            has_bibtex: dir.join("bibtex.exe").is_file(),
            has_biber: dir.join("biber.exe").is_file(),
            has_makeindex: dir.join("makeindex.exe").is_file(),
        });
    }
    None
}

pub fn tectonic_version(path: &Path) -> Option<String> {
    let out = no_window(&mut Command::new(path)).arg("--version").output().ok()?;
    let s = String::from_utf8_lossy(&out.stdout).trim().to_string();
    if s.is_empty() {
        None
    } else {
        Some(s)
    }
}

pub fn detect(settings: &Settings, with_version: bool) -> EngineInfo {
    let mut info = EngineInfo::default();
    if let Some((p, managed)) = find_tectonic(settings) {
        if with_version {
            info.tectonic_version = tectonic_version(&p);
        }
        info.tectonic = Some(p.to_string_lossy().to_string());
        info.tectonic_managed = managed;
    }
    info.system = find_system_tex(settings);
    info
}

#[derive(Serialize, Clone)]
pub struct Progress {
    pub stage: String,
    pub message: String,
    pub downloaded: u64,
    pub total: u64,
}

fn emit(app: &dyn Fn(Progress), stage: &str, message: &str, downloaded: u64, total: u64) {
    app(Progress { stage: stage.into(), message: message.into(), downloaded, total });
}

const FALLBACK_URL: &str =
    "https://github.com/tectonic-typesetting/tectonic/releases/download/tectonic%400.17.0/tectonic-0.17.0-x86_64-pc-windows-msvc.zip";

/// GitHub'dan en son kararlı Tectonic sürümünün Windows indirme adresini bulur.
fn latest_tectonic_url() -> String {
    let agent = http_agent();
    let resp = agent
        .get("https://api.github.com/repos/tectonic-typesetting/tectonic/releases?per_page=60")
        .set("Accept", "application/vnd.github+json")
        .call();
    if let Ok(resp) = resp {
        if let Ok(json) = resp.into_json::<serde_json::Value>() {
            if let Some(arr) = json.as_array() {
                for rel in arr {
                    let tag = rel["tag_name"].as_str().unwrap_or("");
                    if !tag.starts_with("tectonic@") || rel["prerelease"].as_bool().unwrap_or(false) {
                        continue;
                    }
                    if let Some(assets) = rel["assets"].as_array() {
                        for a in assets {
                            let name = a["name"].as_str().unwrap_or("");
                            if name.contains("x86_64-pc-windows-msvc") && name.ends_with(".zip") {
                                if let Some(u) = a["browser_download_url"].as_str() {
                                    return u.to_string();
                                }
                            }
                        }
                    }
                }
            }
        }
    }
    FALLBACK_URL.to_string()
}

/// Tectonic'i indirip %LOCALAPPDATA%\FareLatexEditor\bin içine kurar.
pub fn install_tectonic(app: &dyn Fn(Progress)) -> Result<String, String> {
    emit(app, "resolve", "Son sürüm aranıyor…", 0, 0);
    let url = latest_tectonic_url();
    emit(app, "download", "Tectonic indiriliyor…", 0, 0);

    let resp = http_agent()
        .get(&url)
        .call()
        .map_err(|e| format!("İndirme başarısız: {e}. İnternet bağlantınızı kontrol edin."))?;
    let total: u64 = resp.header("Content-Length").and_then(|s| s.parse().ok()).unwrap_or(0);
    let mut reader = resp.into_reader();
    let zip_path = bin_dir().join("tectonic-download.zip");
    let mut file = std::fs::File::create(&zip_path).map_err(|e| e.to_string())?;
    let mut buf = vec![0u8; 64 * 1024];
    let mut done: u64 = 0;
    let mut last_emit = std::time::Instant::now();
    loop {
        let n = reader.read(&mut buf).map_err(|e| format!("İndirme kesildi: {e}"))?;
        if n == 0 {
            break;
        }
        file.write_all(&buf[..n]).map_err(|e| e.to_string())?;
        done += n as u64;
        if last_emit.elapsed().as_millis() > 150 {
            emit(app, "download", "Tectonic indiriliyor…", done, total);
            last_emit = std::time::Instant::now();
        }
    }
    drop(file);
    emit(app, "extract", "Arşiv açılıyor…", done, total);

    let f = std::fs::File::open(&zip_path).map_err(|e| e.to_string())?;
    let mut zip = zip::ZipArchive::new(f).map_err(|e| format!("Bozuk arşiv: {e}"))?;
    let mut found = false;
    for i in 0..zip.len() {
        let mut entry = zip.by_index(i).map_err(|e| e.to_string())?;
        let name = entry.name().replace('\\', "/");
        if name.rsplit('/').next() == Some("tectonic.exe") {
            let target = managed_tectonic();
            let tmp = target.with_extension("exe.new");
            let mut out = std::fs::File::create(&tmp).map_err(|e| e.to_string())?;
            std::io::copy(&mut entry, &mut out).map_err(|e| e.to_string())?;
            drop(out);
            let _ = std::fs::remove_file(&target);
            std::fs::rename(&tmp, &target).map_err(|e| e.to_string())?;
            found = true;
            break;
        }
    }
    let _ = std::fs::remove_file(&zip_path);
    if !found {
        return Err("Arşivde tectonic.exe bulunamadı.".into());
    }
    let v = tectonic_version(&managed_tectonic()).ok_or("Tectonic çalıştırılamadı.")?;
    emit(app, "done", &format!("{v} kuruldu"), done, total);
    Ok(v)
}
