//! Git komutları (sistemdeki git.exe) ve GitHub'da depo oluşturma.
//! GitHub girişini Git Credential Manager yönetir; jeton arayüze hiç gitmez.

use crate::util::{self, no_window};
use crate::R;
use serde::Serialize;
use std::process::{Command, Stdio};

const NO_GIT: &str = "Git bulunamadı. Git for Windows'u kurun: https://git-scm.com";

/// Arayüzün çalıştırabildiği git alt komutları. Başka bir şey (alias, `-c ...`) reddedilir.
const ALLOWED: &[&str] = &[
    "rev-parse", "remote", "log", "for-each-ref", "add", "reset", "restore", "commit", "pull", "push", "fetch", "switch", "init", "config", "clone",
];
/// Uzak sürece komut çalıştırtabilen seçenekler.
const DENIED_PREFIX: &[&str] = &["--upload-pack", "--receive-pack", "--exec", "--config", "--template", "-u"];

fn check_args(args: &[String]) -> R<()> {
    let sub = args.first().map(String::as_str).unwrap_or("");
    if !ALLOWED.contains(&sub) {
        return Err(format!("İzin verilmeyen git komutu: {sub}"));
    }
    // `-u` yalnızca `push -u origin HEAD` için gerekli ve güvenli; diğer alt komutlarda reddedilir.
    // `commit -m "..."` içindeki serbest metin denetlenmez.
    if sub == "commit" {
        return Ok(());
    }
    if let Some(bad) = args.iter().skip(1).find(|a| DENIED_PREFIX.iter().any(|d| a.starts_with(d)) && !(sub == "push" && *a == "-u")) {
        return Err(format!("İzin verilmeyen git seçeneği: {bad}"));
    }
    // Yalnızca kimlik ayarı yapılabilir
    if sub == "config" && !(args.len() == 4 && args[1] == "--global" && (args[2] == "user.name" || args[2] == "user.email")) {
        return Err("İzin verilmeyen git ayarı.".into());
    }
    Ok(())
}

fn run_git(root: &str, args: &[String]) -> R<String> {
    let out = no_window(&mut Command::new("git"))
        .arg("-C")
        .arg(root)
        .args(["-c", "core.quotepath=false"])
        // Açılan klasörün .git/config'i `status` sırasında program çalıştırmasın
        .args(["-c", "core.fsmonitor=false"])
        .args(args)
        // Konsol yok: parola istemi takılıp kalmasın, hata versin
        .env("GIT_TERMINAL_PROMPT", "0")
        .stdin(Stdio::null())
        .output()
        .map_err(|_| NO_GIT.to_string())?;
    let stdout = String::from_utf8_lossy(&out.stdout).into_owned();
    if out.status.success() {
        return Ok(stdout);
    }
    let stderr = String::from_utf8_lossy(&out.stderr).trim().to_string();
    Err(if stderr.is_empty() { stdout.trim().to_string() } else { stderr })
}

#[tauri::command]
pub async fn git(root: String, args: Vec<String>) -> R<String> {
    tauri::async_runtime::spawn_blocking(move || check_args(&args).and_then(|_| run_git(&root, &args))).await.map_err(|e| e.to_string())?
}

#[derive(Serialize, Default, Debug, PartialEq)]
pub struct GitFile {
    pub path: String,
    /// M değişti, A eklendi, D silindi, R yeniden adlandırıldı, U yeni dosya, ! çakışma
    pub code: char,
}

#[derive(Serialize, Default, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct GitStatus {
    pub branch: String,
    pub upstream: String,
    pub ahead: u32,
    pub behind: u32,
    pub no_commits: bool,
    pub detached: bool,
    pub staged: Vec<GitFile>,
    pub changes: Vec<GitFile>,
    pub conflicts: Vec<GitFile>,
}

/// "ahead 2, behind 1" içinden sayıyı okur.
fn count_after(s: &str, key: &str) -> u32 {
    s.split_once(key).map(|(_, r)| r.chars().take_while(char::is_ascii_digit).collect::<String>()).and_then(|n| n.parse().ok()).unwrap_or(0)
}

/// `git status --porcelain=v1 -b -z -uall` çıktısını ayrıştırır.
pub fn parse_status(out: &str) -> GitStatus {
    let mut st = GitStatus::default();
    let mut parts = out.split('\0');
    while let Some(p) = parts.next() {
        if p.is_empty() {
            continue;
        }
        if let Some(head) = p.strip_prefix("## ") {
            // "main...origin/main [ahead 1, behind 2]", "No commits yet on main", "HEAD (no branch)"
            st.detached = head.starts_with("HEAD (no branch)");
            st.no_commits = head.starts_with("No commits yet on ") || head.starts_with("Initial commit on ");
            let head = head.trim_start_matches("No commits yet on ").trim_start_matches("Initial commit on ");
            let names = head.split(" [").next().unwrap_or("");
            let (b, u) = names.split_once("...").unwrap_or((names, ""));
            st.branch = b.to_string();
            st.upstream = u.to_string();
            st.ahead = count_after(head, "ahead ");
            st.behind = count_after(head, "behind ");
            continue;
        }
        let mut c = p.chars();
        let (Some(x), Some(y)) = (c.next(), c.next()) else { continue };
        let path = p.get(3..).unwrap_or("").to_string();
        if x == 'R' || x == 'C' {
            parts.next(); // -z ile yeniden adlandırmada eski ad ayrı bir girdi
        }
        if x == 'U' || y == 'U' || (x == 'A' && y == 'A') || (x == 'D' && y == 'D') {
            st.conflicts.push(GitFile { path, code: '!' });
            continue;
        }
        if x != ' ' && x != '?' {
            st.staged.push(GitFile { path: path.clone(), code: x });
        }
        if y != ' ' {
            st.changes.push(GitFile { path, code: if y == '?' { 'U' } else { y } });
        }
    }
    st
}

#[tauri::command]
pub async fn git_status(root: String) -> R<GitStatus> {
    tauri::async_runtime::spawn_blocking(move || {
        run_git(&root, &["status", "--porcelain=v1", "-b", "-z", "-uall"].map(String::from)).map(|o| parse_status(&o))
    })
    .await
    .map_err(|e| e.to_string())?
}

/// `git credential fill|reject` ile GitHub kimliğini sorar ya da geçersiz diye bildirir.
fn git_credential(action: &str, input: &[u8]) -> R<Vec<u8>> {
    use std::io::Write;
    let mut child = no_window(&mut Command::new("git"))
        .args(["credential", action])
        .env("GIT_TERMINAL_PROMPT", "0")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|_| NO_GIT.to_string())?;
    child.stdin.take().unwrap().write_all(input).map_err(|e| e.to_string())?;
    Ok(child.wait_with_output().map_err(|e| e.to_string())?.stdout)
}

/// GitHub'da yeni depo açar ve klonlama adresini döndürür. Jetonu Git Credential Manager verir
/// (kayıtlı giriş yoksa kendi giriş penceresini açar).
#[tauri::command]
pub async fn github_create_repo(name: String, private: bool, description: String) -> R<String> {
    tauri::async_runtime::spawn_blocking(move || {
        let cred = git_credential("fill", b"protocol=https\nhost=github.com\n\n")?;
        let text = String::from_utf8_lossy(&cred);
        let token = text
            .lines()
            .find_map(|l| l.strip_prefix("password="))
            .ok_or("GitHub girişi yapılamadı. Giriş penceresi açılmadıysa Git for Windows'u yeniden kurun.")?;
        let res = util::http_agent()
            .post("https://api.github.com/user/repos")
            .set("Authorization", &format!("Bearer {token}"))
            .set("Accept", "application/vnd.github+json")
            .send_json(serde_json::json!({ "name": name, "private": private, "description": description }));
        match res {
            Ok(r) => {
                let v: serde_json::Value = r.into_json().map_err(|e| e.to_string())?;
                v["clone_url"].as_str().map(String::from).ok_or_else(|| "GitHub beklenmeyen bir yanıt verdi.".into())
            }
            Err(ureq::Error::Status(code, r)) => {
                let v: serde_json::Value = r.into_json().unwrap_or_default();
                let msg = v["errors"][0]["message"].as_str().or(v["message"].as_str()).unwrap_or("").to_string();
                Err(match code {
                    401 => {
                        // Kayıtlı giriş geçersiz: unut ki bir sonraki denemede yeniden sorulsun
                        let _ = git_credential("reject", &cred);
                        "GitHub girişi geçersiz ya da süresi dolmuş. Yeniden deneyin; giriş penceresi açılacak.".into()
                    }
                    422 if msg.contains("already exists") => "Hesabınızda bu adla bir depo zaten var. Başka bir ad seçin.".into(),
                    _ => format!("GitHub depoyu oluşturamadı ({code}): {msg}"),
                })
            }
            Err(e) => Err(format!("GitHub'a bağlanılamadı: {e}")),
        }
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    fn f(path: &str, code: char) -> GitFile {
        GitFile { path: path.into(), code }
    }

    #[test]
    fn status_staged_changes_rename_untracked() {
        // Gerçek `git status -z` çıktısı: Türkçe/boşluklu adlar, yeniden adlandırma (eski ad ayrı girdi)
        let out = "## main\0MM bölüm/giriş.tex\0 M main.tex\0R  yeni.tex\0eski.tex\0?? bölüm/şekil ğ.tex\0";
        let st = parse_status(out);
        assert_eq!(st.branch, "main");
        assert_eq!(st.upstream, "");
        assert_eq!(st.staged, vec![f("bölüm/giriş.tex", 'M'), f("yeni.tex", 'R')]);
        assert_eq!(st.changes, vec![f("bölüm/giriş.tex", 'M'), f("main.tex", 'M'), f("bölüm/şekil ğ.tex", 'U')]);
        assert!(st.conflicts.is_empty());
    }

    #[test]
    fn status_ahead_behind_and_conflict() {
        let st = parse_status("## main...origin/main [ahead 2, behind 11]\0UU main.tex\0");
        assert_eq!((st.branch.as_str(), st.upstream.as_str(), st.ahead, st.behind), ("main", "origin/main", 2, 11));
        assert_eq!(st.conflicts, vec![f("main.tex", '!')]);
        assert!(st.staged.is_empty() && st.changes.is_empty());
        let st = parse_status("## main...origin/main [behind 3]\0");
        assert_eq!((st.ahead, st.behind), (0, 3));
    }

    #[test]
    fn status_no_commits_and_detached() {
        let st = parse_status("## No commits yet on main\0?? a.tex\0");
        assert!(st.no_commits && !st.detached);
        assert_eq!(st.branch, "main");
        let st = parse_status("## HEAD (no branch)\0");
        assert!(st.detached && !st.no_commits);
    }

    #[test]
    fn only_listed_subcommands_run() {
        let a = |v: &[&str]| v.iter().map(|s| s.to_string()).collect::<Vec<_>>();
        assert!(check_args(&a(&["status"])).is_err()); // status yalnızca git_status ile
        assert!(check_args(&a(&["-c", "core.sshCommand=calc", "fetch"])).is_err());
        assert!(check_args(&a(&["alias.x", "!calc"])).is_err());
        assert!(check_args(&a(&["clone", "--upload-pack=calc", "--", "https://x"])).is_err());
        assert!(check_args(&a(&["push", "-u", "origin", "HEAD"])).is_ok());
        assert!(check_args(&a(&["clone", "-u", "calc", "--", "https://x"])).is_err());
        assert!(check_args(&a(&["config", "--global", "core.editor", "calc"])).is_err());
        assert!(check_args(&a(&["config", "--global", "user.name", "Ali"])).is_ok());
        assert!(check_args(&a(&["commit", "-m", "-u düzeltmesi"])).is_ok());
    }
}
