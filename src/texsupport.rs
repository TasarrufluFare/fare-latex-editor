//! XeTeX (Tectonic/XeLaTeX) için uyumluluk dosyaları.
//!
//! Birçok dergi şablonu (IEEEtran, elsarticle, `times`/`helvet` paketleri) klasik PostScript
//! yazı tiplerini (`ptm` = Times, `phv` = Helvetica, `pcr` = Courier …) kullanır. pdfLaTeX bunları
//! Type1 olarak bulur; XeTeX'in varsayılan Unicode (TU) kodlamasında ise karşılıkları yoktur ve
//! LaTeX sessizce Latin Modern'e düşer: yazı tipi ve sayfa düzeni bozulur.
//! Burada bu aileleri metrik olarak uyumlu TeX Gyre OpenType yazı tiplerine eşleyen .fd dosyaları
//! üretilir; böylece çıktı pdfLaTeX ile aynı görünür.

use crate::util::app_dir;
use std::path::PathBuf;

/// (LaTeX ailesi, TeX Gyre dosya öneki, normal ağırlık eki, kalın ağırlık eki)
const FAMILIES: &[(&str, &str, &str, &str)] = &[
    ("ptm", "texgyretermes", "regular", "bold"),
    ("phv", "texgyreheros", "regular", "bold"),
    ("pcr", "texgyrecursor", "regular", "bold"),
    ("ppl", "texgyrepagella", "regular", "bold"),
    ("pbk", "texgyrebonum", "regular", "bold"),
    ("pnc", "texgyreschola", "regular", "bold"),
    ("pag", "texgyreadventor", "regular", "bold"),
];

const VERSION: &str = "localtex-tu-fd-v1";

fn font(file: &str, extra: &str) -> String {
    format!("<->\"[{file}.otf]/OT:script=latn;language=dflt;mapping=tex-text;{extra}\"")
}

fn fd(family: &str, prefix: &str, reg: &str, bold: &str) -> String {
    let r = format!("{prefix}-{reg}");
    let i = if reg == "regular" { format!("{prefix}-italic") } else { format!("{prefix}-{reg}italic") };
    let b = format!("{prefix}-{bold}");
    let bi = format!("{prefix}-{bold}italic");
    let mut s = format!("% {VERSION}\n\\ProvidesFile{{tu{family}.fd}}[Fare LaTeX Editor: TU/{family} -> {prefix} (TeX Gyre)]\n");
    s.push_str(&format!("\\DeclareFontFamily{{TU}}{{{family}}}{{}}\n"));
    for (series, n, it) in [("m", &r, &i), ("b", &b, &bi)] {
        s.push_str(&format!("\\DeclareFontShape{{TU}}{{{family}}}{{{series}}}{{n}}{{{}}}{{}}\n", font(n, "")));
        s.push_str(&format!("\\DeclareFontShape{{TU}}{{{family}}}{{{series}}}{{it}}{{{}}}{{}}\n", font(it, "")));
        s.push_str(&format!("\\DeclareFontShape{{TU}}{{{family}}}{{{series}}}{{sl}}{{{}}}{{}}\n", font(n, "FakeSlant=0.167;")));
        s.push_str(&format!("\\DeclareFontShape{{TU}}{{{family}}}{{{series}}}{{sc}}{{{}}}{{}}\n", font(n, "+smcp;")));
        s.push_str(&format!("\\DeclareFontShape{{TU}}{{{family}}}{{{series}}}{{scit}}{{{}}}{{}}\n", font(it, "+smcp;")));
        s.push_str(&format!("\\DeclareFontShape{{TU}}{{{family}}}{{{series}}}{{ui}}{{<->ssub * {family}/{series}/it}}{{}}\n"));
    }
    for (alias, target) in [("bx", "b"), ("sb", "b"), ("db", "b"), ("l", "m")] {
        for shape in ["n", "it", "sl", "sc", "scit", "ui"] {
            s.push_str(&format!("\\DeclareFontShape{{TU}}{{{family}}}{{{alias}}}{{{shape}}}{{<->ssub * {family}/{target}/{shape}}}{{}}\n"));
        }
    }
    s.push_str("\\endinput\n");
    s
}

/// Uyumluluk klasörünü (gerekirse) oluşturur ve yolunu döndürür.
pub fn xetex_support_dir() -> PathBuf {
    let dir = app_dir().join("texsupport").join("xetex");
    let _ = std::fs::create_dir_all(&dir);
    for (family, prefix, reg, bold) in FAMILIES {
        let p = dir.join(format!("tu{family}.fd"));
        let content = fd(family, prefix, reg, bold);
        let current = std::fs::read_to_string(&p).unwrap_or_default();
        if current != content {
            let _ = std::fs::write(&p, content);
        }
    }
    dir
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn fd_contents() {
        let s = fd("ptm", "texgyretermes", "regular", "bold");
        assert!(s.contains("\\DeclareFontShape{TU}{ptm}{m}{n}{<->\"[texgyretermes-regular.otf]"));
        assert!(s.contains("{b}{it}{<->\"[texgyretermes-bolditalic.otf]"));
        assert!(s.contains("{bx}{n}{<->ssub * ptm/b/n}"));
    }
}
