//! Kalıcı uygulama ayarları (%LOCALAPPDATA%\FareLatexEditor\settings.json).

use crate::util::app_dir;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::PathBuf;

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(default)]
pub struct RecentProject {
    pub path: String,
    pub name: String,
    pub opened_at: u64,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(default)]
pub struct ProjectSettings {
    /// Ana .tex dosyası (proje-göreli).
    pub main_file: String,
    /// "auto" | "pdflatex" | "xelatex" | "lualatex" | "tectonic"
    pub compiler: String,
    /// Son açılan dosya
    pub last_file: String,
    /// \write18 / shell-escape (minted vb. için)
    pub shell_escape: bool,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(default)]
pub struct Settings {
    pub recent: Vec<RecentProject>,
    pub projects_dir: String,
    pub theme: String,
    pub font_size: u32,
    pub line_wrap: bool,
    pub auto_compile: bool,
    pub default_compiler: String,
    /// Elle belirtilen TeX (MiKTeX/TeX Live) bin klasörü; boşsa otomatik bulunur.
    pub tex_bin_dir: String,
    /// Elle belirtilen tectonic.exe; boşsa uygulamanın indirdiği kullanılır.
    pub tectonic_path: String,
    pub projects: HashMap<String, ProjectSettings>,
    /// Hazır renk teması: "western" | "western-night" | "neutral-light" | "neutral-dark"
    pub palette: String,
    /// Kullanıcının değiştirdiği renkler (ör. "accent" -> "#9e1b1b")
    pub colors: HashMap<String, String>,
}

impl Default for Settings {
    fn default() -> Self {
        let projects_dir = dirs::document_dir()
            .unwrap_or_else(|| dirs::home_dir().unwrap_or_else(std::env::temp_dir))
            .join("Fare LaTeX Projeleri");
        Settings {
            recent: vec![],
            projects_dir: projects_dir.to_string_lossy().to_string(),
            theme: "light".into(),
            font_size: 15,
            line_wrap: true,
            auto_compile: false,
            default_compiler: "auto".into(),
            tex_bin_dir: String::new(),
            tectonic_path: String::new(),
            projects: HashMap::new(),
            palette: String::new(),
            colors: HashMap::new(),
        }
    }
}

fn settings_path() -> PathBuf {
    app_dir().join("settings.json")
}

pub fn project_key(path: &str) -> String {
    path.replace('\\', "/").trim_end_matches('/').to_lowercase()
}

impl Settings {
    pub fn load() -> Settings {
        match std::fs::read_to_string(settings_path()) {
            Ok(s) => serde_json::from_str(&s).unwrap_or_default(),
            Err(_) => Settings::default(),
        }
    }

    pub fn save(&self) {
        if let Ok(s) = serde_json::to_string_pretty(self) {
            let tmp = settings_path().with_extension("json.tmp");
            if std::fs::write(&tmp, s).is_ok() {
                let _ = std::fs::rename(&tmp, settings_path());
            }
        }
    }

    pub fn project(&self, path: &str) -> ProjectSettings {
        self.projects.get(&project_key(path)).cloned().unwrap_or_default()
    }

    pub fn set_project(&mut self, path: &str, ps: ProjectSettings) {
        self.projects.insert(project_key(path), ps);
    }

    pub fn touch_recent(&mut self, path: &str, name: &str) {
        let key = project_key(path);
        self.recent.retain(|r| project_key(&r.path) != key);
        let now = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_secs())
            .unwrap_or(0);
        self.recent.insert(
            0,
            RecentProject { path: path.to_string(), name: name.to_string(), opened_at: now },
        );
        self.recent.truncate(30);
    }
}
