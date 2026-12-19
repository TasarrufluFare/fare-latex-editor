//! Proje dosyaları: ağaç, okuma/yazma (kodlama + satır sonu korunur), içe/dışa aktarma, şablonlar.

use crate::util::{safe_join, slash};
use serde::Serialize;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};

#[derive(Serialize, Clone, Debug)]
pub struct Node {
    pub name: String,
    pub path: String,
    pub is_dir: bool,
    pub size: u64,
    pub children: Vec<Node>,
}

const HIDDEN: &[&str] = &[".git", ".svn", ".hg", "__MACOSX", ".DS_Store", "Thumbs.db", "desktop.ini", ".localtex", ".vscode", ".idea"];

pub fn is_hidden(name: &str) -> bool {
    HIDDEN.iter().any(|h| h.eq_ignore_ascii_case(name))
}

pub fn tree(root: &Path) -> Result<Vec<Node>, String> {
    if !root.is_dir() {
        return Err(format!("Klasör bulunamadı: {}", root.display()));
    }
    let mut count = 0usize;
    Ok(walk(root, root, 0, &mut count))
}

fn walk(root: &Path, dir: &Path, depth: usize, count: &mut usize) -> Vec<Node> {
    let mut nodes = Vec::new();
    if depth > 12 || *count > 8000 {
        return nodes;
    }
    let Ok(rd) = std::fs::read_dir(dir) else { return nodes };
    for e in rd.flatten() {
        let name = e.file_name().to_string_lossy().to_string();
        if is_hidden(&name) {
            continue;
        }
        *count += 1;
        let path = e.path();
        let rel = path.strip_prefix(root).map(slash).unwrap_or_default();
        let ft = match e.file_type() {
            Ok(t) => t,
            Err(_) => continue,
        };
        if ft.is_dir() {
            nodes.push(Node { name, path: rel, is_dir: true, size: 0, children: walk(root, &path, depth + 1, count) });
        } else {
            let size = e.metadata().map(|m| m.len()).unwrap_or(0);
            nodes.push(Node { name, path: rel, is_dir: false, size, children: vec![] });
        }
    }
    nodes.sort_by(|a, b| b.is_dir.cmp(&a.is_dir).then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase())));
    nodes
}

#[derive(Serialize, Clone, Debug)]
pub struct FileContent {
    pub content: String,
    /// "utf-8" | "utf-8-bom" | "windows-1254"
    pub encoding: String,
    /// "lf" | "crlf"
    pub eol: String,
    pub binary: bool,
    pub size: u64,
}

pub fn read_text(root: &Path, rel: &str) -> Result<FileContent, String> {
    let p = safe_join(root, rel)?;
    let meta = std::fs::metadata(&p).map_err(|e| format!("Dosya okunamadı: {e}"))?;
    let size = meta.len();
    if size > 15 * 1024 * 1024 {
        return Ok(FileContent { content: String::new(), encoding: "utf-8".into(), eol: "lf".into(), binary: true, size });
    }
    let bytes = std::fs::read(&p).map_err(|e| format!("Dosya okunamadı: {e}"))?;
    let probe = &bytes[..bytes.len().min(8192)];
    if probe.contains(&0) {
        return Ok(FileContent { content: String::new(), encoding: "utf-8".into(), eol: "lf".into(), binary: true, size });
    }
    let (text, encoding) = if let Some(rest) = bytes.strip_prefix(&[0xEF, 0xBB, 0xBF]) {
        (String::from_utf8_lossy(rest).to_string(), "utf-8-bom")
    } else {
        match std::str::from_utf8(&bytes) {
            Ok(s) => (s.to_string(), "utf-8"),
            Err(_) => {
                // Eski Türkçe dosyalar genellikle Windows-1254 kodlamasındadır
                let (cow, _, _) = encoding_rs::WINDOWS_1254.decode(&bytes);
                (cow.to_string(), "windows-1254")
            }
        }
    };
    let eol = if text.contains("\r\n") { "crlf" } else { "lf" };
    Ok(FileContent { content: text.replace("\r\n", "\n"), encoding: encoding.into(), eol: eol.into(), binary: false, size })
}

pub fn write_text(root: &Path, rel: &str, content: &str, encoding: &str, eol: &str) -> Result<(), String> {
    let p = safe_join(root, rel)?;
    let text = if eol == "crlf" { content.replace("\r\n", "\n").replace('\n', "\r\n") } else { content.to_string() };
    let bytes: Vec<u8> = match encoding {
        "windows-1254" => {
            let (cow, _, had_errors) = encoding_rs::WINDOWS_1254.encode(&text);
            if had_errors {
                // Kodlamaya sığmayan karakter varsa UTF-8 olarak kaydet
                text.into_bytes()
            } else {
                cow.to_vec()
            }
        }
        "utf-8-bom" => {
            let mut v = vec![0xEF, 0xBB, 0xBF];
            v.extend_from_slice(text.as_bytes());
            v
        }
        _ => text.into_bytes(),
    };
    if let Some(parent) = p.parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let tmp = p.with_file_name(format!(".{}.localtex-tmp", p.file_name().unwrap_or_default().to_string_lossy()));
    let ok = std::fs::write(&tmp, &bytes).is_ok() && std::fs::rename(&tmp, &p).is_ok();
    if !ok {
        let _ = std::fs::remove_file(&tmp);
        std::fs::write(&p, &bytes).map_err(|e| format!("Kaydedilemedi: {e}"))?;
    }
    Ok(())
}

pub fn create_entry(root: &Path, rel: &str, is_dir: bool) -> Result<(), String> {
    let p = safe_join(root, rel)?;
    if p.exists() {
        return Err("Bu adda bir dosya/klasör zaten var.".into());
    }
    if is_dir {
        std::fs::create_dir_all(&p).map_err(|e| e.to_string())
    } else {
        if let Some(parent) = p.parent() {
            std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        }
        let initial = match p.extension().and_then(|e| e.to_str()) {
            Some("tex") => "% Yeni bölüm\n\n",
            Some("bib") => "% Kaynakça girdileri\n\n",
            _ => "",
        };
        std::fs::write(&p, initial).map_err(|e| e.to_string())
    }
}

pub fn rename_entry(root: &Path, from: &str, to: &str) -> Result<(), String> {
    let a = safe_join(root, from)?;
    let b = safe_join(root, to)?;
    if b.exists() && !a.to_string_lossy().eq_ignore_ascii_case(&b.to_string_lossy()) {
        return Err("Hedef adda bir dosya zaten var.".into());
    }
    if let Some(parent) = b.parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    std::fs::rename(&a, &b).map_err(|e| format!("Yeniden adlandırılamadı: {e}"))
}

/// Dosyayı Geri Dönüşüm Kutusu'na taşır (kalıcı silme yapmaz).
pub fn delete_entry(root: &Path, rel: &str) -> Result<(), String> {
    let p = safe_join(root, rel)?;
    if rel.trim_matches(['/', '\\', '.']).is_empty() {
        return Err("Proje kök klasörü silinemez.".into());
    }
    trash::delete(&p).map_err(|e| format!("Geri Dönüşüm Kutusu'na taşınamadı: {e}"))
}

fn copy_recursive(src: &Path, dst: &Path) -> Result<(), String> {
    if src.is_dir() {
        std::fs::create_dir_all(dst).map_err(|e| e.to_string())?;
        for e in std::fs::read_dir(src).map_err(|e| e.to_string())?.flatten() {
            copy_recursive(&e.path(), &dst.join(e.file_name()))?;
        }
        Ok(())
    } else {
        std::fs::copy(src, dst).map(|_| ()).map_err(|e| format!("{} kopyalanamadı: {e}", src.display()))
    }
}

/// Dışarıdan dosya/klasörleri projeye kopyalar.
pub fn import_into(root: &Path, target_rel: &str, paths: &[String]) -> Result<Vec<String>, String> {
    let target = safe_join(root, target_rel)?;
    std::fs::create_dir_all(&target).map_err(|e| e.to_string())?;
    let mut added = Vec::new();
    for p in paths {
        let src = PathBuf::from(p);
        let Some(name) = src.file_name() else { continue };
        let dst = target.join(name);
        if dst == src {
            continue;
        }
        // Klasörü kendi içine kopyalamak sonsuz döngüye girer (A -> proje\A -> proje\A\proje\A ...)
        let (s, d) = (slash(&src).to_lowercase(), slash(&dst).to_lowercase());
        if src.is_dir() && d.starts_with(&format!("{}/", s.trim_end_matches('/'))) {
            return Err(format!("'{}' klasörü kendi içine kopyalanamaz.", name.to_string_lossy()));
        }
        copy_recursive(&src, &dst)?;
        added.push(dst.strip_prefix(root).map(slash).unwrap_or_default());
    }
    Ok(added)
}

fn unique_dir(parent: &Path, name: &str) -> PathBuf {
    let clean: String = name
        .chars()
        .map(|c| if "<>:\"/\\|?*".contains(c) { '_' } else { c })
        .collect::<String>()
        .trim()
        .trim_end_matches('.')
        .to_string();
    let clean = if clean.is_empty() { "Proje".to_string() } else { clean };
    let mut p = parent.join(&clean);
    let mut n = 2;
    while p.exists() {
        p = parent.join(format!("{clean} ({n})"));
        n += 1;
    }
    p
}

const ZIP_MAX_FILE: u64 = 1 << 30;
const ZIP_MAX_TOTAL: u64 = 4 << 30;

/// Bir zip arşivini yeni bir proje klasörüne açar (Overleaf "Proje yükle" gibi).
pub fn import_zip(zip_path: &Path, projects_dir: &Path) -> Result<PathBuf, String> {
    let f = std::fs::File::open(zip_path).map_err(|e| format!("Zip açılamadı: {e}"))?;
    let mut zip = zip::ZipArchive::new(f).map_err(|e| format!("Geçersiz zip dosyası: {e}"))?;

    // Tüm girdiler tek bir üst klasörün altındaysa o klasörü atla
    let mut names: Vec<PathBuf> = Vec::new();
    for i in 0..zip.len() {
        let e = zip.by_index(i).map_err(|e| e.to_string())?;
        if let Some(n) = e.enclosed_name() {
            if !n.components().any(|c| is_hidden(&c.as_os_str().to_string_lossy())) {
                names.push(n.to_path_buf());
            }
        }
    }
    if names.is_empty() {
        return Err("Zip arşivi boş.".into());
    }
    let first: Option<std::ffi::OsString> = names[0].components().next().map(|c| c.as_os_str().to_os_string());
    let strip = first
        .as_ref()
        .map(|f| names.iter().all(|n| n.components().count() >= 1 && n.components().next().map(|c| c.as_os_str()) == Some(f.as_os_str())))
        .unwrap_or(false)
        && names.iter().any(|n| n.components().count() > 1);

    std::fs::create_dir_all(projects_dir).map_err(|e| e.to_string())?;
    let stem = zip_path.file_stem().map(|s| s.to_string_lossy().to_string()).unwrap_or("Proje".into());
    let dest = unique_dir(projects_dir, &stem);
    std::fs::create_dir_all(&dest).map_err(|e| e.to_string())?;

    let extracted = (|| -> Result<(), String> {
        let mut total = 0u64;
        for i in 0..zip.len() {
            let mut e = zip.by_index(i).map_err(|e| e.to_string())?;
            let Some(name) = e.enclosed_name() else { continue };
            if name.components().any(|c| is_hidden(&c.as_os_str().to_string_lossy())) {
                continue;
            }
            let rel: PathBuf = if strip { name.components().skip(1).collect() } else { name.to_path_buf() };
            if rel.as_os_str().is_empty() {
                continue;
            }
            let out = dest.join(&rel);
            if e.is_dir() {
                std::fs::create_dir_all(&out).map_err(|e| e.to_string())?;
            } else {
                if let Some(p) = out.parent() {
                    std::fs::create_dir_all(p).map_err(|e| e.to_string())?;
                }
                let mut f = std::fs::File::create(&out).map_err(|e| e.to_string())?;
                // Sınırı aşan arşiv (zip bombası) belleği/diski doldurmasın
                let n = std::io::copy(&mut (&mut e).take(ZIP_MAX_FILE + 1), &mut f).map_err(|e| e.to_string())?;
                total += n;
                if n > ZIP_MAX_FILE || total > ZIP_MAX_TOTAL {
                    return Err("Zip arşivi çok büyük açılıyor (dosya başına 1 GB, toplam 4 GB sınırı).".into());
                }
            }
        }
        Ok(())
    })();
    if let Err(e) = extracted {
        let _ = std::fs::remove_dir_all(&dest);
        return Err(e);
    }
    Ok(dest)
}

/// Projeyi zip olarak dışa aktarır.
pub fn export_zip(root: &Path, dest: &Path) -> Result<(), String> {
    let f = std::fs::File::create(dest).map_err(|e| format!("Zip oluşturulamadı: {e}"))?;
    let mut zw = zip::ZipWriter::new(f);
    let opts = zip::write::SimpleFileOptions::default().compression_method(zip::CompressionMethod::Deflated);
    for e in walkdir::WalkDir::new(root)
        .into_iter()
        .filter_entry(|e| !is_hidden(&e.file_name().to_string_lossy()))
        .flatten()
    {
        let p = e.path();
        if p == dest {
            continue;
        }
        let rel = match p.strip_prefix(root) {
            Ok(r) if !r.as_os_str().is_empty() => slash(r),
            _ => continue,
        };
        if e.file_type().is_dir() {
            zw.add_directory(format!("{rel}/"), opts).map_err(|e| e.to_string())?;
        } else {
            zw.start_file(rel, opts).map_err(|e| e.to_string())?;
            let data = std::fs::read(p).map_err(|e| e.to_string())?;
            zw.write_all(&data).map_err(|e| e.to_string())?;
        }
    }
    zw.finish().map_err(|e| e.to_string())?;
    Ok(())
}

fn has_documentclass(text: &str) -> bool {
    text.lines().any(|l| {
        let t = l.trim_start();
        !t.starts_with('%') && (t.contains("\\documentclass") || t.contains("\\documentstyle"))
    })
}

/// Ana dosya olabilecek .tex dosyaları (\documentclass içerenler).
pub fn main_candidates(root: &Path) -> Vec<String> {
    let mut v: Vec<String> = Vec::new();
    for e in walkdir::WalkDir::new(root)
        .max_depth(3)
        .into_iter()
        .filter_entry(|e| !is_hidden(&e.file_name().to_string_lossy()))
        .flatten()
    {
        let p = e.path();
        if e.file_type().is_file() && p.extension().map(|x| x.eq_ignore_ascii_case("tex")).unwrap_or(false) {
            if let Ok(b) = std::fs::read(p) {
                if has_documentclass(&String::from_utf8_lossy(&b)) {
                    if let Ok(rel) = p.strip_prefix(root) {
                        v.push(slash(rel));
                    }
                }
            }
        }
    }
    v.sort_by_key(|p| {
        let name = p.rsplit('/').next().unwrap_or(p).to_lowercase();
        let depth = p.matches('/').count();
        let pri = if name == "main.tex" {
            0
        } else if name.contains("main") || name.contains("thesis") || name.contains("tez") || name.contains("paper") {
            1
        } else {
            2
        };
        (depth, pri, p.to_lowercase())
    });
    v
}

pub fn read_image_data_url(root: &Path, rel: &str) -> Result<String, String> {
    use base64::Engine;
    let p = safe_join(root, rel)?;
    let ext = p.extension().and_then(|e| e.to_str()).unwrap_or("").to_lowercase();
    let mime = match ext.as_str() {
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "svg" => "image/svg+xml",
        "bmp" => "image/bmp",
        "webp" => "image/webp",
        _ => return Err("Önizleme desteklenmiyor".into()),
    };
    let bytes = std::fs::read(&p).map_err(|e| e.to_string())?;
    Ok(format!("data:{mime};base64,{}", base64::engine::general_purpose::STANDARD.encode(bytes)))
}

pub const TEMPLATES: &[(&str, &str)] = &[
    ("article", "Makale (Türkçe)"),
    ("report", "Rapor / Tez"),
    ("beamer", "Sunum (Beamer)"),
    ("ieee", "IEEE Konferans Makalesi"),
    ("blank", "Boş belge"),
];

const PREAMBLE_FONTS: &str = r"% Hem pdfLaTeX hem XeLaTeX/LuaLaTeX ile çalışan yazı tipi ayarı
\usepackage{iftex}
\ifPDFTeX
  \usepackage[T1]{fontenc}
  \usepackage[utf8]{inputenc}
  \usepackage{lmodern}
\else
  \usepackage{fontspec}
\fi
";

fn template_files(template: &str) -> Vec<(&'static str, String)> {
    match template {
        "report" => vec![
            ("main.tex", format!(r"\documentclass[12pt,a4paper]{{report}}
{PREAMBLE_FONTS}\usepackage[turkish,shorthands=:!]{{babel}}
\usepackage{{amsmath,amssymb}}
\usepackage{{graphicx}}
\usepackage[margin=2.5cm]{{geometry}}
\usepackage{{hyperref}}

\title{{Rapor Başlığı}}
\author{{Yazar Adı}}
\date{{\today}}

\begin{{document}}
\maketitle
\tableofcontents

\chapter{{Giriş}}
\input{{bolumler/giris}}

\chapter{{Sonuç}}
Çalışmanın sonuçları burada özetlenir \cite{{knuth1984}}.

\bibliographystyle{{plain}}
\bibliography{{kaynaklar}}
\end{{document}}
")),
            ("bolumler/giris.tex", "Bu bölüm ayrı bir dosyada yazılmıştır. Türkçe karakterler: ğüşıöç ĞÜŞİÖÇ.\n".to_string()),
            ("kaynaklar.bib", BIB.to_string()),
        ],
        "beamer" => vec![("main.tex", format!(r"\documentclass{{beamer}}
{PREAMBLE_FONTS}\usepackage[turkish,shorthands=:!]{{babel}}
\usetheme{{Madrid}}

\title{{Sunum Başlığı}}
\author{{Yazar Adı}}
\date{{\today}}

\begin{{document}}
\frame{{\titlepage}}

\begin{{frame}}{{Gündem}}
  \begin{{itemize}}
    \item Birinci madde
    \item İkinci madde
  \end{{itemize}}
\end{{frame}}

\begin{{frame}}{{Bir Denklem}}
  \[ e^{{i\pi}} + 1 = 0 \]
\end{{frame}}
\end{{document}}
"))],
        "ieee" => vec![
            ("main.tex", r"\documentclass[conference]{IEEEtran}
\usepackage{cite}
\usepackage{amsmath,amssymb,amsfonts}
\usepackage{graphicx}
\usepackage{textcomp}
\usepackage{xcolor}

\begin{document}

\title{Paper Title}

\author{\IEEEauthorblockN{First Author}
\IEEEauthorblockA{\textit{Department} \\
\textit{University}\\
City, Country \\
email@example.com}
}

\maketitle

\begin{abstract}
This document is a model and instructions for \LaTeX.
\end{abstract}

\begin{IEEEkeywords}
component, formatting, style, styling, insert
\end{IEEEkeywords}

\section{Introduction}
Write your introduction here \cite{knuth1984}.

\section{Method}
\begin{equation}
a+b=\gamma \label{eq:1}
\end{equation}

\bibliographystyle{IEEEtran}
\bibliography{refs}

\end{document}
".to_string()),
            ("refs.bib", BIB.to_string()),
        ],
        "blank" => vec![("main.tex", format!(r"\documentclass{{article}}
{PREAMBLE_FONTS}
\begin{{document}}

Merhaba! Yazmaya buradan başlayın.

\end{{document}}
"))],
        _ => vec![
            ("main.tex", format!(r"\documentclass[11pt,a4paper]{{article}}
{PREAMBLE_FONTS}\usepackage[turkish,shorthands=:!]{{babel}}
\usepackage{{amsmath,amssymb}}
\usepackage{{graphicx}}
\usepackage[margin=2.5cm]{{geometry}}
\usepackage{{hyperref}}

\title{{Makale Başlığı}}
\author{{Yazar Adı}}
\date{{\today}}

\begin{{document}}
\maketitle

\begin{{abstract}}
Bu bölümde çalışmanın kısa bir özeti yer alır.
\end{{abstract}}

\section{{Giriş}}
Fare LaTeX Editor ile yazmaya başlayın! Derlemek için \textbf{{Ctrl+S}} ya da \textbf{{Derle}} düğmesini kullanın.
Türkçe karakterler sorunsuz çalışır: ğüşıöç ĞÜŞİÖÇ.

\section{{Yöntem}}
Denklem~\eqref{{eq:euler}} ünlü Euler özdeşliğidir:
\begin{{equation}}
  e^{{i\pi}} + 1 = 0 \label{{eq:euler}}
\end{{equation}}

Kaynak gösterimi örneği~\cite{{knuth1984}}.

\bibliographystyle{{plain}}
\bibliography{{kaynaklar}}

\end{{document}}
")),
            ("kaynaklar.bib", BIB.to_string()),
        ],
    }
}

const BIB: &str = r"@book{knuth1984,
  author    = {Donald E. Knuth},
  title     = {The {\TeX}book},
  publisher = {Addison-Wesley},
  year      = {1984}
}
";

pub fn create_project(parent: &Path, name: &str, template: &str) -> Result<PathBuf, String> {
    std::fs::create_dir_all(parent).map_err(|e| format!("Klasör oluşturulamadı: {e}"))?;
    let dir = unique_dir(parent, name);
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    for (rel, content) in template_files(template) {
        let p = dir.join(rel);
        if let Some(pp) = p.parent() {
            std::fs::create_dir_all(pp).map_err(|e| e.to_string())?;
        }
        std::fs::write(&p, content).map_err(|e| e.to_string())?;
    }
    Ok(dir)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn folder_cannot_be_copied_into_itself() {
        let base = std::env::temp_dir().join(format!("localtex-selfcopy-{}", std::process::id()));
        let proj = base.join("proje");
        std::fs::create_dir_all(&proj).unwrap();
        std::fs::write(proj.join("a.tex"), "x").unwrap();
        // Üst klasörü (içinde proje olan) projeye bırakmak: base -> proje/base sonsuz döngü olurdu
        let err = import_into(&proj, "", &[base.to_string_lossy().to_string()]);
        assert!(err.is_err(), "kendi içine kopyalama reddedilmeli");
        assert!(!proj.join(base.file_name().unwrap()).exists());
        // Sıradan bir dış klasör kopyalanabilir
        let other = std::env::temp_dir().join(format!("localtex-other-{}", std::process::id()));
        std::fs::create_dir_all(&other).unwrap();
        std::fs::write(other.join("b.tex"), "y").unwrap();
        assert!(import_into(&proj, "", &[other.to_string_lossy().to_string()]).is_ok());
        let _ = std::fs::remove_dir_all(&base);
        let _ = std::fs::remove_dir_all(&other);
    }

    #[test]
    fn roundtrip_encodings() {
        let dir = std::env::temp_dir().join(format!("localtex-test-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("a.tex"), b"\xC7al\xFD\xFEma\r\nsat\xFDr\r\n").unwrap(); // windows-1254
        let c = read_text(&dir, "a.tex").unwrap();
        assert_eq!(c.encoding, "windows-1254");
        assert_eq!(c.eol, "crlf");
        assert_eq!(c.content, "Çalışma\nsatır\n");
        write_text(&dir, "a.tex", &c.content, &c.encoding, &c.eol).unwrap();
        assert_eq!(std::fs::read(dir.join("a.tex")).unwrap(), b"\xC7al\xFD\xFEma\r\nsat\xFDr\r\n");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn templates_have_main() {
        for (id, _) in TEMPLATES {
            let files = template_files(id);
            assert!(files.iter().any(|(n, c)| *n == "main.tex" && has_documentclass(c)));
        }
    }
}
