//! Küçük yardımcı fonksiyonlar: uygulama klasörü, yol güvenliği, süreç ayarları.

use std::path::{Component, Path, PathBuf};
use std::process::Command;

/// Uygulamanın veri klasörü: %LOCALAPPDATA%\FareLatexEditor
pub fn app_dir() -> PathBuf {
    let base = dirs::data_local_dir().unwrap_or_else(std::env::temp_dir);
    let dir = base.join("FareLatexEditor");
    static MIGRATE: std::sync::Once = std::sync::Once::new();
    MIGRATE.call_once(|| migrate_old_dir(&base.join(["Local", "TeX"].concat()), &dir));
    let _ = std::fs::create_dir_all(&dir);
    dir
}

/// Uygulamanın eski adıyla (LocalTeX) oluşturulmuş ayarları, motoru ve paketleri yeni klasöre taşır.
fn migrate_old_dir(old: &Path, new: &Path) {
    if !old.is_dir() {
        return;
    }
    if !new.exists() && std::fs::rename(old, new).is_ok() {
        return;
    }
    let _ = std::fs::create_dir_all(new);
    if let Ok(rd) = std::fs::read_dir(old) {
        for e in rd.flatten() {
            let target = new.join(e.file_name());
            let empty_dir = target.is_dir() && std::fs::read_dir(&target).map(|mut r| r.next().is_none()).unwrap_or(false);
            if empty_dir {
                let _ = std::fs::remove_dir(&target);
            }
            if !target.exists() {
                let _ = std::fs::rename(e.path(), &target);
            }
        }
    }
    // Eski klasör boşaldıysa kaldır
    let _ = std::fs::remove_dir(old);
}

pub fn bin_dir() -> PathBuf {
    let d = app_dir().join("bin");
    let _ = std::fs::create_dir_all(&d);
    d
}

/// Kullanıcının CTAN'dan yerel olarak kurduğu paketlerin klasörü.
pub fn local_packages_dir() -> PathBuf {
    let d = app_dir().join("packages");
    let _ = std::fs::create_dir_all(&d);
    d
}

pub fn builds_dir() -> PathBuf {
    let d = app_dir().join("builds");
    let _ = std::fs::create_dir_all(&d);
    d
}

/// Konsol penceresi açılmadan süreç başlatmak için (Windows GUI uygulaması).
pub fn no_window(cmd: &mut Command) -> &mut Command {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    cmd
}

/// Yolları her zaman ileri eğik çizgi ile gösterir.
pub fn slash(p: &Path) -> String {
    p.to_string_lossy().replace('\\', "/")
}

/// `rel` yolunun `root` dışına çıkmamasını garanti ederek birleştirir.
pub fn safe_join(root: &Path, rel: &str) -> Result<PathBuf, String> {
    let rel = rel.replace('\\', "/");
    let rel = rel.trim_start_matches('/');
    let mut out = root.to_path_buf();
    for comp in Path::new(rel).components() {
        match comp {
            Component::Normal(c) => out.push(c),
            Component::CurDir => {}
            _ => return Err(format!("Geçersiz yol: {rel}")),
        }
    }
    Ok(out)
}

/// `path`, `root` altındaysa proje-göreli yolu ('/' ile) döndürür.
pub fn relative_to(root: &Path, path: &Path) -> Option<String> {
    let norm = |p: &Path| -> String {
        let s = slash(p);
        let s = s.strip_prefix("//?/").unwrap_or(&s).to_string();
        let mut parts: Vec<&str> = Vec::new();
        for part in s.split('/') {
            match part {
                "" | "." => {
                    if parts.is_empty() && s.starts_with('/') {
                        parts.push("");
                    }
                }
                ".." => {
                    parts.pop();
                }
                p => parts.push(p),
            }
        }
        parts.join("/").to_lowercase()
    };
    let r = norm(root);
    let full = slash(path);
    let p = norm(path);
    if p.starts_with(&(r.clone() + "/")) {
        // Orijinal büyük/küçük harfleri korumak için tam yolu yeniden normalleştir
        let mut parts: Vec<&str> = Vec::new();
        let full = full.strip_prefix("//?/").unwrap_or(&full);
        for part in full.split('/') {
            match part {
                "" | "." => {}
                ".." => {
                    parts.pop();
                }
                x => parts.push(x),
            }
        }
        let n_root = r.split('/').filter(|x| !x.is_empty()).count();
        if parts.len() > n_root {
            return Some(parts[n_root..].join("/"));
        }
    }
    None
}

/// Kararlı (Rust sürümünden bağımsız) FNV-1a özeti.
pub fn fnv_hash(s: &str) -> u64 {
    let mut h: u64 = 0xcbf29ce484222325;
    for b in s.to_lowercase().bytes() {
        h ^= b as u64;
        h = h.wrapping_mul(0x100000001b3);
    }
    h
}

pub fn http_agent() -> ureq::Agent {
    ureq::AgentBuilder::new()
        .user_agent("FareLatexEditor/1.0 (LaTeX editor)")
        .timeout_connect(std::time::Duration::from_secs(20))
        .timeout_read(std::time::Duration::from_secs(120))
        .build()
}

/// PATH içinde bir çalıştırılabilir dosya arar.
pub fn which(exe: &str) -> Option<PathBuf> {
    let path = std::env::var_os("PATH")?;
    for dir in std::env::split_paths(&path) {
        let cand = dir.join(exe);
        if cand.is_file() {
            return Some(cand);
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn safe_join_rejects_parent() {
        let root = Path::new("C:/proj");
        assert!(safe_join(root, "../x.tex").is_err());
        assert!(safe_join(root, "a/../../x").is_err());
        assert_eq!(safe_join(root, "a/b.tex").unwrap(), Path::new("C:/proj/a/b.tex"));
    }

    #[test]
    fn relative_paths() {
        let root = Path::new("C:\\Users\\X\\proj");
        assert_eq!(
            relative_to(root, Path::new("C:/Users/X/proj/./sec/a.tex")).as_deref(),
            Some("sec/a.tex")
        );
        assert_eq!(
            relative_to(root, Path::new("c:/users/x/PROJ/main.tex")).as_deref(),
            Some("main.tex")
        );
        assert_eq!(relative_to(root, Path::new("C:/texlive/article.cls")), None);
    }
}
