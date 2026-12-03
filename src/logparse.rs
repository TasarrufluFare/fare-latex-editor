//! LaTeX .log dosyası ayrıştırıcısı: hatalar, uyarılar ve kutu (overfull/underfull) mesajları.

use crate::util::relative_to;
use regex::Regex;
use serde::Serialize;
use std::path::Path;
use std::sync::LazyLock;

#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct LogEntry {
    /// "error" | "warning" | "typesetting"
    pub level: String,
    pub message: String,
    /// Proje-göreli dosya (proje içindeyse)
    pub file: Option<String>,
    /// Mesajın geldiği dosyanın adı (proje dışındaysa da gösterilir)
    pub source: Option<String>,
    pub line: Option<u32>,
    pub context: String,
    /// Eksik dosya hatasında dosya adı (ör. "siunitx.sty")
    pub missing: Option<String>,
}

static RE_FILE_LINE_ERR: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"^(.+?\.[A-Za-z0-9]{1,8}):(\d+): (.+)$").unwrap());
static RE_LNUM: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^l\.(\d+)(.*)$").unwrap());
static RE_WARNING: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"^(LaTeX Font|LaTeX|Package [^\s]+|Class [^\s]+|pdfTeX|Module [^\s]+) [Ww]arning(?: \(\w+\))?: (.*)$")
        .unwrap()
});
static RE_INPUT_LINE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?:on|at) input line (\d+)").unwrap());
static RE_BADBOX: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"^((?:Overfull|Underfull) \\[hv]box .*?)(?:in paragraph |in alignment |detected )?at lines? (\d+)").unwrap());
static RE_BADBOX_ANY: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"^(Overfull|Underfull) \\[hv]box").unwrap());
static RE_MISSING: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?:File|file) [`'‘]([^'’]+)['’] not found").unwrap()
});
static RE_TECTONIC: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"^(error|warning): (?:([^\s:][^:]*?|[A-Za-z]:[^:]+?):(\d+): )?(.+)$").unwrap());

/// TeX, log satırlarını 79 karakterde böler; dosya yollarını doğru izlemek için birleştir.
fn unwrap_lines(log: &str) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    let mut acc = String::new();
    for raw in log.lines() {
        let line = raw.trim_end_matches('\r');
        let wrapped = line.len() == 79 || line.chars().count() == 79;
        acc.push_str(line);
        if !wrapped {
            out.push(std::mem::take(&mut acc));
        }
    }
    if !acc.is_empty() {
        out.push(acc);
    }
    out
}

struct FileStack {
    stack: Vec<Option<String>>,
}

impl FileStack {
    fn current(&self) -> Option<&String> {
        self.stack.iter().rev().find_map(|x| x.as_ref())
    }

    /// Satırdaki parantezlere göre açılan/kapanan dosyaları izler.
    fn scan(&mut self, line: &str) {
        let chars: Vec<char> = line.chars().collect();
        let mut i = 0;
        while i < chars.len() {
            match chars[i] {
                '(' => {
                    i += 1;
                    let mut token = String::new();
                    if i < chars.len() && chars[i] == '"' {
                        i += 1;
                        while i < chars.len() && chars[i] != '"' {
                            token.push(chars[i]);
                            i += 1;
                        }
                        i += 1;
                    } else {
                        while i < chars.len() && !matches!(chars[i], ' ' | '(' | ')' | '\t' | '[' | '{' | '<' | '>' | '"') {
                            token.push(chars[i]);
                            i += 1;
                        }
                    }
                    if looks_like_file(&token) {
                        self.stack.push(Some(token));
                    } else {
                        self.stack.push(None);
                    }
                    continue;
                }
                ')' => {
                    self.stack.pop();
                }
                _ => {}
            }
            i += 1;
        }
    }
}

fn looks_like_file(token: &str) -> bool {
    if token.len() < 3 {
        return false;
    }
    let t = token.trim_end_matches(['.', ',', ':', ';']);
    let has_ext = t
        .rsplit_once('.')
        .map(|(a, ext)| {
            !a.is_empty() && !ext.is_empty() && ext.len() <= 8 && ext.chars().all(|c| c.is_ascii_alphanumeric())
                && ext.chars().any(|c| c.is_ascii_alphabetic())
        })
        .unwrap_or(false);
    // Tectonic \input dosyalarını uzantısız yazar: "(bolum/giris"
    has_ext || ((t.contains('/') || t.contains('\\')) && !t.contains(' '))
}

fn resolve_file(root: &Path, token: &str) -> (Option<String>, Option<String>) {
    let t = token.trim().trim_matches('"');
    if t.is_empty() {
        return (None, None);
    }
    let p = Path::new(t);
    let mut full = if p.is_absolute() || t.contains(':') { p.to_path_buf() } else { root.join(p) };
    if !full.exists() {
        let with_tex = full.with_file_name(format!("{}.tex", full.file_name().map(|s| s.to_string_lossy().to_string()).unwrap_or_default()));
        if with_tex.is_file() {
            full = with_tex;
        }
    }
    let display = t.replace('\\', "/").rsplit('/').next().map(|s| s.to_string());
    (relative_to(root, &full), display)
}

/// Bir LaTeX log dosyasını ayrıştırır.
pub fn parse_log(log: &str, root: &Path) -> Vec<LogEntry> {
    let lines = unwrap_lines(log);
    let mut files = FileStack { stack: Vec::new() };
    let mut entries: Vec<LogEntry> = Vec::new();
    let mut i = 0;
    while i < lines.len() {
        let line = &lines[i];

        // 1) "! Hata mesajı" biçimi
        if let Some(msg) = line.strip_prefix("! ") {
            // Tectonic: "! ! LaTeX Error: …not found.."
            let msg = msg.trim_start_matches("! ");
            let msg = if msg.ends_with("..") { &msg[..msg.len() - 1] } else { msg };
            let (file, source) = files.current().map(|f| resolve_file(root, f)).unwrap_or((None, None));
            let mut message = msg.trim().to_string();
            let mut ctx = Vec::new();
            let mut lnum: Option<u32> = None;
            let mut j = i + 1;
            while j < lines.len() && j < i + 12 {
                let l = &lines[j];
                if let Some(c) = RE_LNUM.captures(l) {
                    lnum = c[1].parse().ok();
                    ctx.push(l.clone());
                    if j + 1 < lines.len() && !lines[j + 1].trim().is_empty() {
                        ctx.push(lines[j + 1].clone());
                        j += 1;
                    }
                    j += 1;
                    break;
                }
                if l.starts_with("! ") {
                    break;
                }
                ctx.push(l.clone());
                j += 1;
            }
            let missing = RE_MISSING.captures(&message).map(|c| c[1].to_string());
            if message.starts_with("==> Fatal error occurred") {
                message = "Ölümcül hata: PDF oluşturulamadı.".into();
            }
            entries.push(LogEntry {
                level: "error".into(),
                message,
                file,
                source,
                line: lnum,
                context: ctx.join("\n").trim().to_string(),
                missing,
            });
            i = j.max(i + 1);
            continue;
        }

        // 2) -file-line-error biçimi: ./main.tex:12: Undefined control sequence.
        if let Some(c) = RE_FILE_LINE_ERR.captures(line) {
            let path = c[1].to_string();
            let is_tex_path = !path.contains(' ') || path.contains('/') || path.contains('\\');
            if is_tex_path && looks_like_file(&path) && !path.starts_with("Package") && !path.starts_with("LaTeX") {
                let (file, source) = resolve_file(root, &path);
                let lnum: Option<u32> = c[2].parse().ok();
                let message = c[3].trim().to_string();
                let mut ctx = Vec::new();
                let mut j = i + 1;
                while j < lines.len() && j < i + 12 {
                    let l = &lines[j];
                    ctx.push(l.clone());
                    if RE_LNUM.is_match(l) {
                        if j + 1 < lines.len() && !lines[j + 1].trim().is_empty() {
                            ctx.push(lines[j + 1].clone());
                            j += 1;
                        }
                        j += 1;
                        break;
                    }
                    j += 1;
                }
                let missing = RE_MISSING.captures(&message).map(|c| c[1].to_string());
                entries.push(LogEntry {
                    level: "error".into(),
                    message,
                    file,
                    source,
                    line: lnum,
                    context: ctx.join("\n").trim().to_string(),
                    missing,
                });
                i = j;
                continue;
            }
        }

        // 3) Uyarılar
        if let Some(c) = RE_WARNING.captures(line) {
            let kind = c[1].to_string();
            let mut message = c[2].trim().to_string();
            let pkg = kind.split_whitespace().nth(1).map(|s| s.to_string());
            let mut j = i + 1;
            while j < lines.len() && j < i + 8 {
                let l = lines[j].trim_end();
                if l.trim().is_empty() {
                    break;
                }
                let cont = if let Some(p) = &pkg {
                    l.strip_prefix(&format!("({p})")).map(|s| s.trim().to_string())
                } else {
                    None
                };
                match cont {
                    Some(s) => message.push_str(&format!(" {s}")),
                    None => {
                        if kind.starts_with("LaTeX") && !l.starts_with('(') && !l.starts_with('[') && !l.contains(".tex") {
                            message.push_str(&format!(" {}", l.trim()));
                        } else {
                            break;
                        }
                    }
                }
                j += 1;
            }
            let lnum = RE_INPUT_LINE.captures(&message).and_then(|c| c[1].parse().ok());
            let (file, source) = files.current().map(|f| resolve_file(root, f)).unwrap_or((None, None));
            let level = if kind == "LaTeX Font" { "typesetting" } else { "warning" };
            let prefix = if kind.starts_with("Package") || kind.starts_with("Class") || kind.starts_with("Module") {
                format!("{}: ", kind.split_whitespace().nth(1).unwrap_or(""))
            } else {
                String::new()
            };
            entries.push(LogEntry {
                level: level.into(),
                message: format!("{prefix}{}", message.trim()),
                file,
                source,
                line: lnum,
                context: lines[i..j.min(lines.len())].join("\n"),
                missing: None,
            });
            // Uyarı satırındaki parantezleri de say (dosya yığını bozulmasın)
            for l in &lines[i..j.min(lines.len())] {
                files.scan(l);
            }
            i = j.max(i + 1);
            continue;
        }

        // 4) XeTeX/LuaTeX eksik karakter uyarısı (ör. fontta Türkçe karakter yok)
        if line.starts_with("Missing character: There is no") {
            let (file, source) = files.current().map(|f| resolve_file(root, f)).unwrap_or((None, None));
            // "nullfont" uyarıları (ör. beamer/TikZ) görünür çıktıyı etkilemez
            let level = if line.contains("nullfont") { "typesetting" } else { "warning" };
            entries.push(LogEntry {
                level: level.into(),
                message: format!("Fontta karakter yok: {}", line.trim_start_matches("Missing character: ")),
                file,
                source,
                line: None,
                context: line.clone(),
                missing: None,
            });
            i += 1;
            continue;
        }

        // 5) Overfull / Underfull kutular
        if RE_BADBOX_ANY.is_match(line) {
            let (file, source) = files.current().map(|f| resolve_file(root, f)).unwrap_or((None, None));
            let (message, lnum) = match RE_BADBOX.captures(line) {
                Some(c) => (c[1].trim().to_string(), c[2].parse().ok()),
                None => (line.trim().to_string(), None),
            };
            entries.push(LogEntry {
                level: "typesetting".into(),
                message,
                file,
                source,
                line: lnum,
                context: line.clone(),
                missing: None,
            });
            // Kutu içeriği satırlarını atla (parantez içerebilir, dosya yığınını bozar)
            let mut j = i + 1;
            while j < lines.len() && j < i + 30 {
                let l = &lines[j];
                if l.trim().is_empty() {
                    break;
                }
                if l.starts_with('[') || l.starts_with(" []") || l.starts_with('\\') || l.starts_with(' ') || l.starts_with('.')
                    || l.starts_with("|") || l.starts_with("$")
                {
                    j += 1;
                    continue;
                }
                break;
            }
            i = j;
            continue;
        }

        files.scan(line);
        i += 1;
    }

    // Eksik dosya hatasının ardından gelen anlamsız hata zincirini ayıkla
    let missing_locs: Vec<(Option<String>, Option<u32>)> =
        entries.iter().filter(|e| e.missing.is_some()).map(|e| (e.file.clone(), e.line)).collect();
    if !missing_locs.is_empty() {
        entries.retain(|e| {
            e.missing.is_some()
                || e.level != "error"
                || !(missing_locs.iter().any(|(f, l)| *f == e.file && (*l == e.line || e.line.is_none()))
                    || e.message.contains("failed to load")
                    || e.message.starts_with("Emergency stop"))
        });
    }
    // Yinelenenleri kaldır
    let mut uniq: Vec<LogEntry> = Vec::new();
    for e in entries {
        if !uniq.iter().any(|u| u.level == e.level && u.message == e.message && u.file == e.file && u.line == e.line) {
            uniq.push(e);
        }
    }
    let rank = |l: &str| match l {
        "error" => 0,
        "warning" => 1,
        _ => 2,
    };
    uniq.sort_by_key(|e| rank(&e.level));
    uniq
}

/// Tectonic'in stderr çıktısını ayrıştırır (log dosyası yoksa yedek olarak).
pub fn parse_tectonic_output(out: &str, root: &Path) -> Vec<LogEntry> {
    let mut v = Vec::new();
    for line in out.lines() {
        if let Some(c) = RE_TECTONIC.captures(line.trim()) {
            let msg = c[4].trim().trim_start_matches("! ").to_string();
            if msg.starts_with("halted on potentially-recoverable error")
                || msg.starts_with("the TeX engine had an error")
                || msg.starts_with("TeX reported errors")
            {
                continue;
            }
            let (file, source) = c.get(2).map(|m| resolve_file(root, m.as_str())).unwrap_or((None, None));
            let level = if &c[1] == "error" { "error" } else { "warning" };
            v.push(LogEntry {
                level: level.into(),
                missing: RE_MISSING.captures(&msg).map(|c| c[1].to_string()),
                message: msg,
                file,
                source,
                line: c.get(3).and_then(|m| m.as_str().parse().ok()),
                context: line.to_string(),
            });
        }
    }
    v
}

#[cfg(test)]
mod tests {
    use super::*;

    const LOG: &str = r#"This is pdfTeX, Version 3.141592653-2.6-1.40.25 (TeX Live 2023) (preloaded format=pdflatex 2023.5.1)  1 JAN 2024 12:00
entering extended mode
 restricted \write18 enabled.
**main.tex
(./main.tex
LaTeX2e <2023-06-01> patch level 1
(c:/texlive/2023/texmf-dist/tex/latex/base/article.cls
Document Class: article 2023/05/17 v1.4n Standard LaTeX document class
(c:/texlive/2023/texmf-dist/tex/latex/base/size10.clo
File: size10.clo 2023/05/17 v1.4n Standard LaTeX file (size option)
)
\c@part=\count185
) (./sections/intro.tex
! Undefined control sequence.
l.3 \foo

The control sequence at the end of the top line
)

LaTeX Warning: Reference `fig:x' on page 1 undefined on input line 12.


Package hyperref Warning: Token not allowed in a PDF string (Unicode):
(hyperref)                removing `math shift' on input line 20.

Overfull \hbox (12.0pt too wide) in paragraph at lines 25--27
[]\OT1/cmr/m/n/10 Some text|
 []

! LaTeX Error: File `siunitx.sty' not found.

Type X to quit or <RETURN> to proceed,
or enter new name. (Default extension: sty)

Enter file name:
! Emergency stop.
<read *>

l.30 \begin
          {document}^^M
)
"#;

    #[test]
    fn parses_typical_log() {
        let root = Path::new("C:/proj");
        let e = parse_log(LOG, root);
        let undefined = e.iter().find(|x| x.message.starts_with("Undefined control")).unwrap();
        assert_eq!(undefined.file.as_deref(), Some("sections/intro.tex"));
        assert_eq!(undefined.line, Some(3));
        let missing = e.iter().find(|x| x.missing.is_some()).unwrap();
        assert_eq!(missing.missing.as_deref(), Some("siunitx.sty"));
        assert_eq!(missing.file.as_deref(), Some("main.tex"));
        let refw = e.iter().find(|x| x.message.contains("fig:x")).unwrap();
        assert_eq!(refw.level, "warning");
        assert_eq!(refw.line, Some(12));
        assert_eq!(refw.file.as_deref(), Some("main.tex"));
        let hyp = e.iter().find(|x| x.message.starts_with("hyperref:")).unwrap();
        assert_eq!(hyp.line, Some(20));
        assert!(hyp.message.contains("removing"));
        let bb = e.iter().find(|x| x.level == "typesetting").unwrap();
        assert_eq!(bb.line, Some(25));
        assert_eq!(e[0].level, "error");
    }

    #[test]
    fn file_line_error_format() {
        let log = "(./main.tex\n./main.tex:7: Undefined control sequence.\nl.7 \\bad\n\n)";
        let e = parse_log(log, Path::new("C:/proj"));
        assert_eq!(e.len(), 1);
        assert_eq!(e[0].file.as_deref(), Some("main.tex"));
        assert_eq!(e[0].line, Some(7));
    }

    #[test]
    fn tectonic_extensionless_input_and_missing() {
        let dir = std::env::temp_dir().join(format!("lt-log-{}", std::process::id()));
        std::fs::create_dir_all(dir.join("bolum")).unwrap();
        std::fs::write(dir.join("bolum/a.tex"), "x").unwrap();
        let log = "(main.tex (size10.clo\n) (bolum/a\n! Undefined control sequence.\nl.2 \\tanimsiz\n\n)\n! ! LaTeX Error: File `yok.sty' not found..\n\nl.3 \\begin\n\n! Undefined control sequence.\nl.3 \\begin\n\n! LaTeX Error: The package . failed to load.\nl.3 \\begin\n)";
        let e = parse_log(log, &dir);
        let u = e.iter().find(|x| x.message.starts_with("Undefined")).unwrap();
        assert_eq!(u.file.as_deref(), Some("bolum/a.tex"));
        assert_eq!(u.line, Some(2));
        let m = e.iter().find(|x| x.missing.is_some()).unwrap();
        assert_eq!(m.message, "LaTeX Error: File `yok.sty' not found.");
        assert_eq!(e.iter().filter(|x| x.level == "error").count(), 2);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn tectonic_stderr() {
        let out = "note: Running TeX ...\nerror: main.tex:5: Undefined control sequence\nerror: halted on potentially-recoverable error as specified\n";
        let e = parse_tectonic_output(out, Path::new("C:/proj"));
        assert_eq!(e.len(), 1);
        assert_eq!(e[0].line, Some(5));
        assert_eq!(e[0].file.as_deref(), Some("main.tex"));
    }

    #[test]
    fn miktex_quoted_paths() {
        let log = "(main.tex (\"C:\\Program Files\\MiKTeX\\tex/latex/base/article.cls\"\nDocument Class: article\n)\n! Missing $ inserted.\n<inserted text> \n                $\nl.9 a_b\n\n)";
        let e = parse_log(log, Path::new("C:/proj"));
        assert_eq!(e[0].file.as_deref(), Some("main.tex"));
        assert_eq!(e[0].line, Some(9));
    }
}
