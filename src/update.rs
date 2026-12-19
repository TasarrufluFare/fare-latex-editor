//! Açılışta GitHub Release'lerinde yeni sürüm arar; istenirse kurulum dosyasını indirip sessizce kurar.

use crate::util::{self, download_to, no_window};
use crate::{compile, AppState, R};
use serde::Serialize;
use std::path::{Path, PathBuf};
use std::process::Command;
use tauri::{AppHandle, Emitter, Manager};

const RELEASES_API: &str = "https://api.github.com/repos/TasarrufluFare/fare-latex-editor/releases/latest";
const RELEASE_DOWNLOAD: &str = "https://github.com/TasarrufluFare/fare-latex-editor/releases/download/";

#[derive(Serialize)]
pub struct UpdateInfo {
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
pub async fn check_update() -> R<Option<UpdateInfo>> {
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
pub async fn install_update(app: AppHandle, url: String) -> R<()> {
    // shortcut: kurulum dosyasının imzası denetlenmiyor, yalnızca bu deponun HTTPS indirme adresine güveniliyor;
    // imzalı sürüm yayımlanınca tauri-plugin-updater'a geçilebilir
    if !url.starts_with(RELEASE_DOWNLOAD) || !url.ends_with("-setup.exe") || url.contains("..") {
        return Err("Geçersiz güncelleme adresi.".into());
    }
    let progress = app.clone();
    let setup = tauri::async_runtime::spawn_blocking(move || -> R<PathBuf> {
        let path = std::env::temp_dir().join("FareLatexEditor-setup.exe");
        download_to(&url, &path, |done, total| {
            let _ = progress.emit("update-progress", (done, total));
        })?;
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

