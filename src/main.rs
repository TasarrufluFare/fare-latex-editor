#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod compile;
mod engine;
mod logparse;
mod packages;
mod project;
mod settings;
mod synctex;
mod texsupport;
mod util;

use compile::{CompileRequest, CompileResult, CompileState};
use engine::EngineInfo;
use serde::Serialize;
use settings::{ProjectSettings, Settings};
use std::io::BufRead;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::SystemTime;
use tauri::{AppHandle, Emitter, Manager, State};
use tauri_plugin_dialog::DialogExt;
use util::{no_window, slash};

#[derive(Default)]
struct AppState {
    settings: Mutex<Settings>,
    compile: CompileState,
    engine: Mutex<Option<EngineInfo>>,
    synctex: Mutex<Option<(PathBuf, SystemTime, Arc<synctex::SyncData>)>>,
    closing: AtomicBool,
}

type R<T> = Result<T, String>;

fn engine_info_cached(state: &AppState, refresh: bool) -> EngineInfo {
    let mut guard = state.engine.lock().unwrap();
    if refresh || guard.is_none() {
        let s = state.settings.lock().unwrap().clone();
        *guard = Some(engine::detect(&s, true));
    }
    guard.clone().unwrap_or_default()
}

// ---------------------------------------------------------------- Ayarlar

#[tauri::command]
fn get_settings(state: State<AppState>) -> Settings {
    state.settings.lock().unwrap().clone()
}

/// Arayüz tercihlerini günceller (yalnızca gönderilen alanlar).
#[tauri::command]
fn update_settings(state: State<AppState>, patch: serde_json::Value) -> R<Settings> {
    let mut s = state.settings.lock().unwrap();
    let mut v = serde_json::to_value(&*s).map_err(|e| e.to_string())?;
    if let (Some(obj), Some(p)) = (v.as_object_mut(), patch.as_object()) {
        for (k, val) in p {
            if k != "projects" && k != "recent" {
                obj.insert(k.clone(), val.clone());
            }
        }
    }
    *s = serde_json::from_value(v).map_err(|e| e.to_string())?;
    s.save();
    let out = s.clone();
    drop(s);
    *state.engine.lock().unwrap() = None;
    Ok(out)
}

#[tauri::command]
fn set_project_settings(state: State<AppState>, root: String, ps: ProjectSettings) {
    let mut s = state.settings.lock().unwrap();
    s.set_project(&root, ps);
    s.save();
}

#[tauri::command]
fn remove_recent(state: State<AppState>, path: String) -> Settings {
    let mut s = state.settings.lock().unwrap();
    let key = settings::project_key(&path);
    s.recent.retain(|r| settings::project_key(&r.path) != key);
    s.save();
    s.clone()
}

// ---------------------------------------------------------------- Motor

#[tauri::command]
fn engine_info(state: State<AppState>, refresh: bool) -> EngineInfo {
    engine_info_cached(&state, refresh)
}

#[tauri::command]
async fn install_tectonic(app: AppHandle) -> R<String> {
    tauri::async_runtime::spawn_blocking(move || {
        let emitter = |p: engine::Progress| {
            let _ = app.emit("tectonic-progress", p);
        };
        let v = engine::install_tectonic(&emitter)?;
        warm_up_tectonic(&app);
        let st = app.state::<AppState>();
        *st.engine.lock().unwrap() = None;
        Ok(v)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// İlk derlemenin hızlı olması için temel LaTeX biçim dosyalarını önceden indirir.
fn warm_up_tectonic(app: &AppHandle) {
    let tec = engine::managed_tectonic();
    let dir = util::app_dir().join("tmp").join("warmup");
    let _ = std::fs::remove_dir_all(&dir);
    if std::fs::create_dir_all(&dir).is_err() {
        return;
    }
    let src = "\\documentclass{article}\n\\usepackage{amsmath,amssymb,graphicx,hyperref}\n\\begin{document}\nMerhaba $x^2$\n\\end{document}\n";
    if std::fs::write(dir.join("warmup.tex"), src).is_err() {
        return;
    }
    let mut cmd = Command::new(&tec);
    no_window(&mut cmd)
        .args(["warmup.tex", "--outdir", &dir.to_string_lossy()])
        .current_dir(&dir)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped());
    if let Ok(mut child) = cmd.spawn() {
        if let Some(err) = child.stderr.take() {
            for line in std::io::BufReader::new(err).lines().map_while(Result::ok) {
                let _ = app.emit(
                    "tectonic-progress",
                    engine::Progress { stage: "warmup".into(), message: line, downloaded: 0, total: 0 },
                );
            }
        }
        let _ = child.wait();
    }
    let _ = std::fs::remove_dir_all(&dir);
    let _ = app.emit(
        "tectonic-progress",
        engine::Progress { stage: "done".into(), message: "Hazır".into(), downloaded: 0, total: 0 },
    );
}

// ---------------------------------------------------------------- Diyaloglar

#[tauri::command]
async fn pick_folder(app: AppHandle, title: String) -> Option<String> {
    tauri::async_runtime::spawn_blocking(move || {
        app.dialog().file().set_title(&title).blocking_pick_folder().and_then(|p| p.into_path().ok()).map(|p| p.to_string_lossy().to_string())
    })
    .await
    .ok()
    .flatten()
}

#[tauri::command]
async fn pick_files(app: AppHandle, title: String, filter_name: Option<String>, extensions: Option<Vec<String>>, multiple: bool) -> Vec<String> {
    tauri::async_runtime::spawn_blocking(move || {
        let mut d = app.dialog().file().set_title(&title);
        if let (Some(n), Some(exts)) = (filter_name, extensions) {
            let refs: Vec<&str> = exts.iter().map(|s| s.as_str()).collect();
            d = d.add_filter(n, &refs);
        }
        let paths = if multiple {
            d.blocking_pick_files().unwrap_or_default()
        } else {
            d.blocking_pick_file().into_iter().collect()
        };
        paths.into_iter().filter_map(|p| p.into_path().ok()).map(|p| p.to_string_lossy().to_string()).collect()
    })
    .await
    .unwrap_or_default()
}

#[tauri::command]
async fn pick_save(app: AppHandle, title: String, default_name: String, filter_name: String, extension: String) -> Option<String> {
    tauri::async_runtime::spawn_blocking(move || {
        app.dialog()
            .file()
            .set_title(&title)
            .set_file_name(&default_name)
            .add_filter(filter_name, &[extension.as_str()])
            .blocking_save_file()
            .and_then(|p| p.into_path().ok())
            .map(|p| p.to_string_lossy().to_string())
    })
    .await
    .ok()
    .flatten()
}

// ---------------------------------------------------------------- Projeler

#[derive(Serialize)]
struct ProjectInfo {
    root: String,
    name: String,
    settings: ProjectSettings,
    candidates: Vec<String>,
}

#[tauri::command]
fn open_project(state: State<AppState>, path: String) -> R<ProjectInfo> {
    let root = PathBuf::from(&path);
    if !root.is_dir() {
        return Err(format!("Klasör bulunamadı: {path}"));
    }
    let root = std::fs::canonicalize(&root).map(|p| PathBuf::from(slash(&p).trim_start_matches("//?/").replace('/', "\\"))).unwrap_or(root);
    let root_s = root.to_string_lossy().to_string();
    let name = root.file_name().map(|s| s.to_string_lossy().to_string()).unwrap_or_else(|| root_s.clone());
    let candidates = project::main_candidates(&root);
    let mut s = state.settings.lock().unwrap();
    let mut ps = s.project(&root_s);
    if ps.main_file.is_empty() || !root.join(&ps.main_file).is_file() {
        ps.main_file = candidates.first().cloned().unwrap_or_default();
    }
    if ps.compiler.is_empty() {
        ps.compiler = s.default_compiler.clone();
    }
    s.set_project(&root_s, ps.clone());
    s.touch_recent(&root_s, &name);
    s.save();
    Ok(ProjectInfo { root: root_s, name, settings: ps, candidates })
}

#[tauri::command]
fn create_project(state: State<AppState>, name: String, template: String, parent: Option<String>) -> R<String> {
    let parent = parent.filter(|p| !p.trim().is_empty()).unwrap_or_else(|| state.settings.lock().unwrap().projects_dir.clone());
    let p = project::create_project(Path::new(&parent), &name, &template)?;
    Ok(p.to_string_lossy().to_string())
}

#[tauri::command]
fn import_zip(state: State<AppState>, zip_path: String) -> R<String> {
    let dir = state.settings.lock().unwrap().projects_dir.clone();
    let p = project::import_zip(Path::new(&zip_path), Path::new(&dir))?;
    Ok(p.to_string_lossy().to_string())
}

#[tauri::command]
fn templates() -> Vec<(String, String)> {
    project::TEMPLATES.iter().map(|(a, b)| (a.to_string(), b.to_string())).collect()
}

#[tauri::command]
fn list_tree(root: String) -> R<Vec<project::Node>> {
    project::tree(Path::new(&root))
}

#[tauri::command]
fn main_candidates(root: String) -> Vec<String> {
    project::main_candidates(Path::new(&root))
}

#[tauri::command]
fn read_file(root: String, path: String) -> R<project::FileContent> {
    project::read_text(Path::new(&root), &path)
}

#[tauri::command]
fn write_file(root: String, path: String, content: String, encoding: String, eol: String) -> R<()> {
    project::write_text(Path::new(&root), &path, &content, &encoding, &eol)
}

#[tauri::command]
fn create_entry(root: String, path: String, is_dir: bool) -> R<()> {
    project::create_entry(Path::new(&root), &path, is_dir)
}

#[tauri::command]
fn rename_entry(root: String, from: String, to: String) -> R<()> {
    project::rename_entry(Path::new(&root), &from, &to)
}

#[tauri::command]
fn delete_entry(root: String, path: String) -> R<()> {
    project::delete_entry(Path::new(&root), &path)
}

#[tauri::command]
fn import_into(root: String, target: String, paths: Vec<String>) -> R<Vec<String>> {
    project::import_into(Path::new(&root), &target, &paths)
}

#[tauri::command]
fn read_image(root: String, path: String) -> R<String> {
    project::read_image_data_url(Path::new(&root), &path)
}

#[tauri::command]
async fn export_zip(root: String, dest: String) -> R<()> {
    tauri::async_runtime::spawn_blocking(move || project::export_zip(Path::new(&root), Path::new(&dest)))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
fn path_exists(path: String) -> bool {
    Path::new(&path).exists()
}

#[tauri::command]
fn open_path(path: String) -> R<()> {
    no_window(&mut Command::new("explorer")).arg(&path).spawn().map(|_| ()).map_err(|e| e.to_string())
}

#[tauri::command]
fn reveal_path(path: String) -> R<()> {
    let p = path.replace('/', "\\");
    no_window(&mut Command::new("explorer")).arg(format!("/select,{p}")).spawn().map(|_| ()).map_err(|e| e.to_string())
}

#[tauri::command]
fn open_url(url: String) -> R<()> {
    if !(url.starts_with("https://") || url.starts_with("http://")) {
        return Err("Geçersiz adres".into());
    }
    no_window(&mut Command::new("rundll32")).args(["url.dll,FileProtocolHandler", &url]).spawn().map(|_| ()).map_err(|e| e.to_string())
}

// ---------------------------------------------------------------- Git

/// Sistemdeki git'i proje klasöründe çalıştırır. GitHub girişini Git Credential Manager kendi penceresiyle sorar.
#[tauri::command]
async fn git(root: String, args: Vec<String>) -> R<String> {
    tauri::async_runtime::spawn_blocking(move || {
        let out = no_window(&mut Command::new("git"))
            .arg("-C").arg(&root)
            .args(["-c", "core.quotepath=false"])
            .args(&args)
            // Konsol yok: parola istemi takılıp kalmasın, hata versin
            .env("GIT_TERMINAL_PROMPT", "0")
            .stdin(Stdio::null())
            .output()
            .map_err(|_| "Git bulunamadı. Git for Windows'u kurun: https://git-scm.com".to_string())?;
        let stdout = String::from_utf8_lossy(&out.stdout).into_owned();
        if out.status.success() {
            return Ok(stdout);
        }
        let stderr = String::from_utf8_lossy(&out.stderr).trim().to_string();
        Err(if stderr.is_empty() { stdout.trim().to_string() } else { stderr })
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
        .map_err(|_| "Git bulunamadı. Git for Windows'u kurun: https://git-scm.com".to_string())?;
    child.stdin.take().unwrap().write_all(input).map_err(|e| e.to_string())?;
    Ok(child.wait_with_output().map_err(|e| e.to_string())?.stdout)
}

/// GitHub'da yeni depo açar ve klonlama adresini döndürür. Jetonu Git Credential Manager verir
/// (kayıtlı giriş yoksa kendi giriş penceresini açar); jeton arayüze hiç gitmez.
#[tauri::command]
async fn github_create_repo(name: String, private: bool, description: String) -> R<String> {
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

// ---------------------------------------------------------------- Güncelleme

const RELEASES_API: &str = "https://api.github.com/repos/TasarrufluFare/fare-latex-editor/releases/latest";
const RELEASE_DOWNLOAD: &str = "https://github.com/TasarrufluFare/fare-latex-editor/releases/download/";

#[derive(Serialize)]
struct UpdateInfo {
    version: String,
    current: String,
    notes: String,
    url: String,
    size: u64,
}

/// "v1.0.10" -> [1, 0, 10]; Vec karşılaştırması sürüm sırasını verir.
fn version_parts(s: &str) -> Vec<u64> {
    s.trim_start_matches('v').split(['.', '-']).map_while(|p| p.parse().ok()).collect()
}

/// GitHub'daki son sürüm bu sürümden yeniyse bilgisini döndürür.
#[tauri::command]
async fn check_update() -> R<Option<UpdateInfo>> {
    tauri::async_runtime::spawn_blocking(|| {
        // Geliştirme kopyasından (target\...) çalışırken güncelleme önerme
        let exe = std::env::current_exe().map_err(|e| e.to_string())?;
        if exe.components().any(|c| c.as_os_str() == "target") {
            return Ok(None);
        }
        let v: serde_json::Value = util::http_agent()
            .get(RELEASES_API)
            .set("Accept", "application/vnd.github+json")
            .call()
            .map_err(|e| e.to_string())?
            .into_json()
            .map_err(|e| e.to_string())?;
        let tag = v["tag_name"].as_str().unwrap_or("");
        let current = env!("CARGO_PKG_VERSION");
        if version_parts(tag) <= version_parts(current) {
            return Ok(None);
        }
        let assets = v["assets"].as_array().cloned().unwrap_or_default();
        let Some(a) = assets.iter().find(|a| a["name"].as_str().is_some_and(|n| n.ends_with("-setup.exe"))) else {
            return Ok(None); // kurulum dosyası henüz yüklenmemiş
        };
        Ok(Some(UpdateInfo {
            version: tag.trim_start_matches('v').to_string(),
            current: current.to_string(),
            notes: v["body"].as_str().unwrap_or("").to_string(),
            url: a["browser_download_url"].as_str().unwrap_or("").to_string(),
            size: a["size"].as_u64().unwrap_or(0),
        }))
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Kurulum dosyasını indirir, uygulama kapandıktan sonra sessizce kurup yeni sürümü açacak
/// bir PowerShell sürecini başlatır ve uygulamayı kapatır.
#[tauri::command]
async fn install_update(app: AppHandle, url: String) -> R<()> {
    use std::io::{Read, Write};
    // shortcut: kurulum dosyasının imzası denetlenmiyor, yalnızca bu deponun HTTPS indirme adresine güveniliyor;
    // imzalı sürüm yayımlanınca tauri-plugin-updater'a geçilebilir
    if !url.starts_with(RELEASE_DOWNLOAD) || !url.ends_with("-setup.exe") {
        return Err("Geçersiz güncelleme adresi.".into());
    }
    let progress = app.clone();
    let setup = tauri::async_runtime::spawn_blocking(move || -> R<PathBuf> {
        let resp = util::http_agent().get(&url).call().map_err(|e| format!("İndirilemedi: {e}"))?;
        let total: u64 = resp.header("Content-Length").and_then(|s| s.parse().ok()).unwrap_or(0);
        let path = std::env::temp_dir().join("FareLatexEditor-setup.exe");
        let mut file = std::fs::File::create(&path).map_err(|e| e.to_string())?;
        let mut reader = resp.into_reader();
        let (mut buf, mut done, mut last) = (vec![0u8; 64 * 1024], 0u64, 0u64);
        loop {
            let n = reader.read(&mut buf).map_err(|e| format!("İndirme kesildi: {e}"))?;
            if n == 0 {
                break;
            }
            file.write_all(&buf[..n]).map_err(|e| e.to_string())?;
            done += n as u64;
            if done - last >= 256 * 1024 {
                last = done;
                let _ = progress.emit("update-progress", (done, total));
            }
        }
        if total > 0 && done != total {
            return Err("İndirme yarıda kaldı; yeniden deneyin.".into());
        }
        Ok(path)
    })
    .await
    .map_err(|e| e.to_string())??;

    let utf16: Vec<u8> = update_script(&setup).encode_utf16().flat_map(|c| c.to_le_bytes()).collect();
    use base64::Engine;
    let encoded = base64::engine::general_purpose::STANDARD.encode(utf16);
    no_window(&mut Command::new("powershell"))
        .args(["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-EncodedCommand", &encoded])
        .spawn()
        .map_err(|e| format!("Kurulum başlatılamadı: {e}"))?;
    let st = app.state::<AppState>();
    compile::cancel(&st.compile);
    app.exit(0);
    Ok(())
}

/// Uygulama kapandıktan sonra kurulumu sessizce çalıştırıp yeni sürümü, kurulumun yazdığı konumdan açan betik.
fn update_script(setup: &Path) -> String {
    let q = |s: String| s.replace('\'', "''");
    format!(
        "Start-Sleep -Seconds 2\n\
         Start-Process -FilePath '{setup}' -ArgumentList '/S' -Wait\n\
         $u = Get-ItemProperty 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*' -ErrorAction SilentlyContinue | \
           Where-Object {{ $_.DisplayName -eq 'Fare LaTeX Editor' }} | Select-Object -First 1\n\
         $exe = if ($u -and $u.DisplayIcon) {{ ($u.DisplayIcon -replace '\"', '') -replace ',\\d+$', '' }} \
           else {{ Join-Path $env:LOCALAPPDATA 'Fare LaTeX Editor\\fare-latex-editor.exe' }}\n\
         if (Test-Path $exe) {{ Start-Process -FilePath $exe }}",
        setup = q(setup.to_string_lossy().into_owned()),
    )
}

#[cfg(test)]
mod update_tests {
    use super::*;

    #[test]
    fn version_order() {
        assert!(version_parts("v1.0.10") > version_parts("1.0.9"));
        assert!(version_parts("v1.1.0") > version_parts("1.0.99"));
        assert!(version_parts("v1.0.1") == version_parts("1.0.1"));
        assert!(version_parts("") < version_parts("0.0.1")); // etiket yoksa güncelleme önerilmez
    }

    /// Betiği diske yazar; PowerShell ayrıştırıcısıyla denetlemek için: cargo test -- --ignored
    #[test]
    #[ignore]
    fn write_update_script() {
        let s = update_script(Path::new(r"C:\Users\Ali'nin Bilgisayarı\AppData\Local\Temp\FareLatexEditor-setup.exe"));
        std::fs::write(std::env::temp_dir().join("fare-update-script.ps1"), format!("\u{feff}{s}")).unwrap();
    }
}

// ---------------------------------------------------------------- Derleme

#[tauri::command]
async fn compile(app: AppHandle, req: CompileRequest) -> R<CompileResult> {
    tauri::async_runtime::spawn_blocking(move || {
        let st = app.state::<AppState>();
        if st.compile.running.swap(true, Ordering::SeqCst) {
            return Err("Zaten bir derleme sürüyor.".to_string());
        }
        st.compile.cancelled.store(false, Ordering::SeqCst);
        let info = engine_info_cached(&st, false);
        let info = if info.any() { info } else { engine_info_cached(&st, true) };
        let emitter = |s: &str| {
            let _ = app.emit("compile-output", s.to_string());
        };
        let res = compile::compile(&emitter, &st.compile, &info, &req);
        st.compile.running.store(false, Ordering::SeqCst);
        Ok(res)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
fn cancel_compile(state: State<AppState>) {
    compile::cancel(&state.compile);
}

#[tauri::command]
fn clean_build(root: String) {
    compile::clean(Path::new(&root));
}

#[tauri::command]
fn read_pdf(path: String) -> R<tauri::ipc::Response> {
    let p = PathBuf::from(&path);
    if !p.starts_with(util::builds_dir()) && p.extension().map(|e| e != "pdf").unwrap_or(true) {
        return Err("Geçersiz PDF yolu".into());
    }
    let bytes = std::fs::read(&p).map_err(|e| format!("PDF okunamadı: {e}"))?;
    Ok(tauri::ipc::Response::new(bytes))
}

#[tauri::command]
fn copy_file(src: String, dest: String) -> R<()> {
    std::fs::copy(&src, &dest).map(|_| ()).map_err(|e| format!("Kopyalanamadı: {e}"))
}

// ---------------------------------------------------------------- SyncTeX

fn sync_data(state: &AppState, root: &str, main: &str) -> Option<Arc<synctex::SyncData>> {
    let rootp = PathBuf::from(root);
    let out = compile::build_dir_for(&rootp);
    let stem = Path::new(main).file_stem()?.to_string_lossy().to_string();
    let candidates = [out.join(format!("{stem}.synctex.gz")), out.join(format!("{stem}.synctex"))];
    let path = candidates.iter().find(|p| p.is_file())?.clone();
    let mt = std::fs::metadata(&path).and_then(|m| m.modified()).ok()?;
    let mut cache = state.synctex.lock().unwrap();
    if let Some((p, t, d)) = cache.as_ref() {
        if *p == path && *t == mt {
            return Some(d.clone());
        }
    }
    let data = Arc::new(synctex::load(&path, &rootp).ok()?);
    *cache = Some((path, mt, data.clone()));
    Some(data)
}

#[tauri::command]
fn synctex_forward(state: State<AppState>, root: String, main: String, file: String, line: u32) -> Option<synctex::PdfPos> {
    sync_data(&state, &root, &main)?.forward(&file, line)
}

#[tauri::command]
fn synctex_inverse(state: State<AppState>, root: String, main: String, page: u32, x: f32, y: f32) -> Option<synctex::SrcPos> {
    sync_data(&state, &root, &main)?.inverse(page, x, y)
}

// ---------------------------------------------------------------- Paketler

#[tauri::command]
async fn ctan_search(query: String) -> R<Vec<packages::CtanPkg>> {
    tauri::async_runtime::spawn_blocking(move || packages::ctan_search(&query)).await.map_err(|e| e.to_string())?
}

#[tauri::command]
async fn install_package(app: AppHandle, name: String, method: String) -> R<String> {
    tauri::async_runtime::spawn_blocking(move || {
        let st = app.state::<AppState>();
        let info = engine_info_cached(&st, false);
        packages::install(&app, &info, &name, &method)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
fn local_packages() -> Vec<packages::LocalPkg> {
    packages::list_local()
}

#[tauri::command]
fn remove_local_package(name: String) -> R<()> {
    packages::remove_local(&name)
}

#[tauri::command]
fn add_local_package_files(paths: Vec<String>) -> R<usize> {
    packages::add_local_files(&paths)
}

#[tauri::command]
fn packages_folder() -> String {
    util::local_packages_dir().to_string_lossy().to_string()
}

#[derive(Serialize)]
struct CacheInfo {
    path: String,
    size: u64,
}

#[tauri::command]
async fn tectonic_cache_info() -> CacheInfo {
    tauri::async_runtime::spawn_blocking(|| {
        let p = packages::tectonic_cache_dir();
        CacheInfo { size: packages::dir_size(&p), path: p.to_string_lossy().to_string() }
    })
    .await
    .unwrap_or(CacheInfo { path: String::new(), size: 0 })
}

/// Arayüz kaydetmeyi bitirince uygulamayı kapatır.
#[tauri::command]
fn quit_app(app: AppHandle) {
    let st = app.state::<AppState>();
    compile::cancel(&st.compile);
    app.exit(0);
}

/// Komut satırından derleme (test ve otomasyon için):
/// fare-latex-editor.exe --derle <proje klasörü> [ana dosya] [derleyici]
fn cli_compile(args: &[String]) -> i32 {
    let root = match args.first() {
        Some(r) => PathBuf::from(r),
        None => {
            eprintln!("Kullanım: fare-latex-editor --derle <proje klasörü> [ana dosya] [derleyici]");
            return 2;
        }
    };
    let root = std::fs::canonicalize(&root).map(|p| PathBuf::from(slash(&p).trim_start_matches("//?/").replace('/', "\\"))).unwrap_or(root);
    let main_file = args.get(1).cloned().unwrap_or_else(|| project::main_candidates(&root).first().cloned().unwrap_or_default());
    let compiler = args.get(2).cloned().unwrap_or_else(|| "auto".into());
    let settings = Settings::load();
    let info = engine::detect(&settings, false);
    let state = CompileState::default();
    let req = CompileRequest { root: root.to_string_lossy().to_string(), main_file, compiler, clean: false, shell_escape: false };
    let emit = |s: &str| print!("{s}");
    let res = compile::compile(&emit, &state, &info, &req);
    println!("
== Durum: {} | Motor: {} | {} ms", res.status, res.engine, res.duration_ms);
    for n in &res.notes {
        println!("Not: {n}");
    }
    for e in &res.entries {
        println!(
            "[{}] {}:{} {}{}",
            e.level,
            e.file.clone().or(e.source.clone()).unwrap_or_default(),
            e.line.map(|l| l.to_string()).unwrap_or_default(),
            e.message,
            e.missing.as_ref().map(|m| format!(" (eksik: {m})")).unwrap_or_default()
        );
    }
    if let Some(p) = &res.pdf {
        println!("PDF: {p}");
    }
    if res.status == "success" || res.status == "error" { 0 } else { 1 }
}

fn main() {
    let args: Vec<String> = std::env::args().collect();
    if args.get(1).map(|a| a == "--senkron").unwrap_or(false) && args.len() >= 6 {
        // fare-latex-editor --senkron <proje> <ana dosya> <dosya> <satır>: SyncTeX ileri + geri arama testi
        let root = PathBuf::from(&args[2]);
        let out = compile::build_dir_for(&root);
        let stem = Path::new(&args[3]).file_stem().unwrap_or_default().to_string_lossy().to_string();
        let data = synctex::load(&out.join(format!("{stem}.synctex.gz")), &root).expect("synctex");
        let line: u32 = args[5].parse().unwrap_or(1);
        let fwd = data.forward(&args[4], line);
        println!("ileri: {fwd:?}");
        if let Some(p) = fwd {
            println!("geri: {:?}", data.inverse(p.page, p.x + p.w / 2.0, p.y + p.h / 2.0));
        }
        std::process::exit(0);
    }
    if args.get(1).map(|a| a == "--motor-kur").unwrap_or(false) {
        // fare-latex-editor --motor-kur: Tectonic'i indirip kurar (arayüzdeki "Motoru Kur" ile aynı)
        let last = std::cell::Cell::new(String::new());
        let emit = |p: engine::Progress| {
            if p.message != last.take() {
                println!("[{}] {} {}/{}", p.stage, p.message, p.downloaded, p.total);
            }
            last.set(p.message.clone());
        };
        match engine::install_tectonic(&emit) {
            Ok(v) => println!("Kuruldu: {v} -> {}", engine::managed_tectonic().display()),
            Err(e) => {
                eprintln!("Hata: {e}");
                std::process::exit(1);
            }
        }
        std::process::exit(0);
    }
    if args.get(1).map(|a| a == "--ice-aktar").unwrap_or(false) && args.len() >= 4 {
        // fare-latex-editor --ice-aktar <zip> <hedef üst klasör>
        match project::import_zip(Path::new(&args[2]), Path::new(&args[3])) {
            Ok(p) => println!("{}", p.display()),
            Err(e) => eprintln!("{e}"),
        }
        std::process::exit(0);
    }
    if args.get(1).map(|a| a == "--sablon").unwrap_or(false) && args.len() >= 5 {
        // fare-latex-editor --sablon <üst klasör> <ad> <şablon>: şablondan proje oluşturur
        match project::create_project(Path::new(&args[2]), &args[3], &args[4]) {
            Ok(p) => println!("{}", p.display()),
            Err(e) => eprintln!("{e}"),
        }
        std::process::exit(0);
    }
    if args.get(1).map(|a| a == "--derle").unwrap_or(false) {
        #[cfg(windows)]
        unsafe {
            // GUI alt sistemiyle derlendiğimiz için çıktıyı çağıran konsola bağla
            extern "system" {
                fn AttachConsole(pid: u32) -> i32;
            }
            AttachConsole(u32::MAX);
        }
        std::process::exit(cli_compile(&args[2..]));
    }
    let state = AppState { settings: Mutex::new(Settings::load()), ..Default::default() };
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(state)
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                let st = window.state::<AppState>();
                if !st.closing.swap(true, Ordering::SeqCst) {
                    // Önce arayüze kaydedilmemiş değişiklikleri yazma fırsatı ver
                    api.prevent_close();
                    let _ = window.emit("app-close-requested", ());
                    let app = window.app_handle().clone();
                    std::thread::spawn(move || {
                        std::thread::sleep(std::time::Duration::from_secs(4));
                        let st = app.state::<AppState>();
                        compile::cancel(&st.compile);
                        app.exit(0);
                    });
                } else {
                    compile::cancel(&st.compile);
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            get_settings,
            update_settings,
            set_project_settings,
            remove_recent,
            engine_info,
            install_tectonic,
            pick_folder,
            pick_files,
            pick_save,
            open_project,
            create_project,
            import_zip,
            templates,
            list_tree,
            main_candidates,
            read_file,
            write_file,
            create_entry,
            rename_entry,
            delete_entry,
            import_into,
            read_image,
            export_zip,
            path_exists,
            open_path,
            reveal_path,
            open_url,
            git,
            github_create_repo,
            check_update,
            install_update,
            compile,
            cancel_compile,
            clean_build,
            read_pdf,
            copy_file,
            synctex_forward,
            synctex_inverse,
            ctan_search,
            install_package,
            local_packages,
            remove_local_package,
            add_local_package_files,
            packages_folder,
            tectonic_cache_info,
            quit_app,
        ])
        .run(tauri::generate_context!())
        .expect("Fare LaTeX Editor başlatılamadı");
}
