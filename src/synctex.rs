//! Basit bir SyncTeX ayrıştırıcısı: kaynak satırı ⇄ PDF konumu eşlemesi.
//! Koordinatlar PDF noktası (bp) cinsinden ve sayfanın sol-üst köşesine göredir.

use crate::util::relative_to;
use serde::Serialize;
use std::collections::HashMap;
use std::io::Read;
use std::path::Path;

#[derive(Clone, Debug)]
struct Rec {
    page: u32,
    tag: u32,
    line: u32,
    x: f32,
    top: f32,
    bottom: f32,
    w: f32,
    is_box: bool,
    /// İçinde bulunduğu satır kutusunun yatay kapsamı (vurgulama için)
    px: f32,
    pw: f32,
}

#[derive(Default, Debug)]
pub struct SyncData {
    /// tag -> proje-göreli dosya yolu (küçük harf, '/' ile) ve orijinal hali
    inputs: HashMap<u32, (String, String)>,
    recs: Vec<Rec>,
}

#[derive(Serialize, Clone, Debug)]
pub struct PdfPos {
    pub page: u32,
    pub x: f32,
    pub y: f32,
    pub w: f32,
    pub h: f32,
}

#[derive(Serialize, Clone, Debug)]
pub struct SrcPos {
    pub file: String,
    pub line: u32,
}

fn parse_tag_line(s: &str) -> Option<(u32, u32)> {
    let mut it = s.split(',');
    let tag = it.next()?.trim().parse().ok()?;
    let line: i64 = it.next()?.trim().parse().ok()?;
    Some((tag, line.max(0) as u32))
}

fn nums(s: &str) -> Vec<f64> {
    s.split(',').filter_map(|x| x.trim().parse::<f64>().ok()).collect()
}

pub fn load(synctex_path: &Path, root: &Path) -> Result<SyncData, String> {
    let bytes = std::fs::read(synctex_path).map_err(|e| format!("SyncTeX okunamadı: {e}"))?;
    let text = if synctex_path.extension().map(|e| e == "gz").unwrap_or(false) {
        let mut d = flate2::read::GzDecoder::new(&bytes[..]);
        let mut s = String::new();
        d.read_to_string(&mut s).map_err(|e| format!("SyncTeX açılamadı: {e}"))?;
        s
    } else {
        String::from_utf8_lossy(&bytes).to_string()
    };
    Ok(parse(&text, root))
}

pub fn parse(text: &str, root: &Path) -> SyncData {
    let mut data = SyncData::default();
    let mut unit: f64 = 1.0;
    let mut mag: f64 = 1000.0;
    let mut xoff: f64 = 0.0;
    let mut yoff: f64 = 0.0;
    let mut page: u32 = 0;
    let mut in_content = false;
    // Açık kutular: (is_hbox, top, bottom, x, w)
    let mut stack: Vec<(bool, f32, f32, f32, f32)> = Vec::new();

    let conv = |v: f64, unit: f64, mag: f64| -> f32 { (v * unit * (mag / 1000.0) / 65536.0 * 72.0 / 72.27) as f32 };

    for line in text.lines() {
        if let Some(rest) = line.strip_prefix("Input:") {
            if let Some((tag, path)) = rest.split_once(':') {
                if let Ok(tag) = tag.parse::<u32>() {
                    let p = Path::new(path);
                    let full = if p.is_absolute() || path.contains(':') { p.to_path_buf() } else { root.join(p) };
                    let rel = relative_to(root, &full).unwrap_or_else(|| path.replace('\\', "/"));
                    data.inputs.insert(tag, (rel.to_lowercase(), rel));
                }
            }
            continue;
        }
        if !in_content {
            if let Some(v) = line.strip_prefix("Unit:") {
                unit = v.trim().parse().unwrap_or(1.0);
            } else if let Some(v) = line.strip_prefix("Magnification:") {
                mag = v.trim().parse().unwrap_or(1000.0);
            } else if let Some(v) = line.strip_prefix("X Offset:") {
                xoff = v.trim().parse().unwrap_or(0.0);
            } else if let Some(v) = line.strip_prefix("Y Offset:") {
                yoff = v.trim().parse().unwrap_or(0.0);
            } else if line.starts_with("Content:") {
                in_content = true;
            }
            continue;
        }
        if line.starts_with("Postamble:") {
            break;
        }
        let Some(first) = line.chars().next() else { continue };
        let body = &line[first.len_utf8()..];
        match first {
            '{' => {
                page = body.trim().parse().unwrap_or(page + 1);
                stack.clear();
            }
            '}' => {
                stack.clear();
            }
            ']' | ')' => {
                stack.pop();
            }
            '[' | '(' | 'v' | 'h' | 'x' | 'k' | 'g' | '$' => {
                // biçim: tag,line[,col]:h,v[:W,H,D]
                let mut parts = body.splitn(3, ':');
                let Some(tl) = parts.next() else { continue };
                let Some((tag, ln)) = parse_tag_line(tl) else { continue };
                let Some(hv) = parts.next() else { continue };
                let hv = nums(hv);
                if hv.len() < 2 {
                    continue;
                }
                let dims = parts.next().map(nums).unwrap_or_default();
                let x = conv(hv[0] + xoff, unit, mag);
                let y = conv(hv[1] + yoff, unit, mag);
                let has_dims = dims.len() >= 3;
                let (w, hgt, dep) = if has_dims {
                    (conv(dims[0], unit, mag), conv(dims[1], unit, mag), conv(dims[2], unit, mag))
                } else if dims.len() == 1 {
                    (conv(dims[0], unit, mag), 0.0, 0.0)
                } else {
                    (0.0, 0.0, 0.0)
                };
                let is_box = matches!(first, '[' | '(' | 'v' | 'h');
                let (top, bottom) = if is_box && has_dims {
                    (y - hgt, y + dep)
                } else if let Some(&(_, t, b, _, _)) = stack.iter().rev().find(|s| s.0) {
                    (t, b)
                } else {
                    (y - 8.0, y + 2.0)
                };
                let (px, pw) = match stack.iter().rev().find(|s| s.0) {
                    Some(&(_, _, _, sx, sw)) if !is_box || hgt + dep < 0.5 => (sx, sw),
                    _ => (x, w),
                };
                let (top, bottom) = if is_box && hgt + dep < 0.5 {
                    // Yüksekliği olmayan kutu (ör. paragraf girintisi): satırın yüksekliğini kullan
                    stack.iter().rev().find(|s| s.0).map(|s| (s.1, s.2)).unwrap_or((top, bottom))
                } else {
                    (top, bottom)
                };
                if first == '[' || first == '(' {
                    stack.push((first == '(', top, bottom, x, w));
                }
                if page > 0 {
                    data.recs.push(Rec { page, tag, line: ln, x, top, bottom, w, is_box, px, pw });
                }
            }
            _ => {}
        }
    }
    data
}

impl SyncData {
    fn tags_for(&self, file: &str) -> Vec<u32> {
        let f = file.replace('\\', "/").trim_start_matches("./").to_lowercase();
        let mut v: Vec<u32> = self
            .inputs
            .iter()
            .filter(|(_, (low, _))| {
                let low = low.trim_start_matches("./");
                low == f || low.ends_with(&format!("/{f}")) || f.ends_with(&format!("/{low}"))
                    || (low.strip_suffix(".tex") == Some(&f) || f.strip_suffix(".tex") == Some(low))
            })
            .map(|(t, _)| *t)
            .collect();
        v.sort();
        v
    }

    /// Kaynak dosya + satır → PDF konumu
    pub fn forward(&self, file: &str, line: u32) -> Option<PdfPos> {
        let tags = self.tags_for(file);
        if tags.is_empty() {
            return None;
        }
        let cands: Vec<&Rec> = self.recs.iter().filter(|r| tags.contains(&r.tag) && r.line > 0).collect();
        if cands.is_empty() {
            return None;
        }
        // En yakın satırı bul (önce sonraki satırları tercih et)
        let best_line = cands
            .iter()
            .map(|r| r.line)
            .min_by_key(|l| {
                let d = (*l as i64 - line as i64).abs();
                if *l >= line { d * 2 } else { d * 2 + 1 }
            })?;
        let on_line: Vec<&&Rec> = cands.iter().filter(|r| r.line == best_line).collect();
        let page = on_line.iter().map(|r| r.page).min()?;
        let recs: Vec<&&&Rec> = on_line.iter().filter(|r| r.page == page).collect();
        let boxes: Vec<&&&Rec> = recs.iter().filter(|r| r.is_box && r.w > 1.0 && r.bottom - r.top > 0.5).copied().collect();
        let use_recs = if boxes.is_empty() { recs.clone() } else { boxes };
        // Nokta kayıtlarında (glue/kern) içinde bulundukları satırın tamamını vurgula
        let x0 = use_recs.iter().map(|r| r.px.min(r.x)).fold(f32::MAX, f32::min);
        let x1 = use_recs.iter().map(|r| (r.px + r.pw).max(r.x + r.w)).fold(f32::MIN, f32::max);
        let y0 = use_recs.iter().map(|r| r.top).fold(f32::MAX, f32::min);
        let y1 = use_recs.iter().map(|r| r.bottom).fold(f32::MIN, f32::max);
        Some(PdfPos { page, x: x0, y: y0, w: (x1 - x0).max(1.0), h: (y1 - y0).max(1.0) })
    }

    /// PDF sayfası + konum → kaynak dosya + satır
    pub fn inverse(&self, page: u32, x: f32, y: f32) -> Option<SrcPos> {
        let on_page: Vec<&Rec> = self.recs.iter().filter(|r| r.page == page && r.line > 0).collect();
        if on_page.is_empty() {
            return None;
        }
        // Tıklanan satırın dikey aralığındaki kayıtlar arasında yatayda en yakını
        let in_row: Vec<&&Rec> = on_page
            .iter()
            .filter(|r| y >= r.top - 1.0 && y <= r.bottom + 1.0 && !(r.is_box && r.w > 200.0 && r.bottom - r.top > 40.0))
            .collect();
        let best: &Rec = if !in_row.is_empty() {
            in_row
                .iter()
                .min_by(|a, b| {
                    // Nokta kayıtları (glue, kern, math) daha kesin satır bilgisi verir
                    let da = hdist(a, x) + if a.is_box { 1.0 } else { 0.0 };
                    let db = hdist(b, x) + if b.is_box { 1.0 } else { 0.0 };
                    da.partial_cmp(&db).unwrap_or(std::cmp::Ordering::Equal)
                })
                .map(|r| **r)?
        } else {
            on_page
                .iter()
                .min_by(|a, b| {
                    let da = vdist(a, y) * 4.0 + hdist(a, x);
                    let db = vdist(b, y) * 4.0 + hdist(b, x);
                    da.partial_cmp(&db).unwrap_or(std::cmp::Ordering::Equal)
                })
                .copied()?
        };
        let (_, orig) = self.inputs.get(&best.tag)?;
        Some(SrcPos { file: orig.clone(), line: best.line })
    }
}

fn hdist(r: &Rec, x: f32) -> f32 {
    if r.w > 0.0 && x >= r.x && x <= r.x + r.w {
        0.0
    } else {
        (r.x - x).abs().min((r.x + r.w - x).abs())
    }
}

fn vdist(r: &Rec, y: f32) -> f32 {
    if y >= r.top && y <= r.bottom {
        0.0
    } else {
        (r.top - y).abs().min((r.bottom - y).abs())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const SAMPLE: &str = "SyncTeX Version:1
Input:1:C:/proj/./main.tex
Input:2:C:/proj/./sec/intro.tex
Output:pdf
Magnification:1000
Unit:1
X Offset:0
Y Offset:0
Content:
!100
{1
[1,10:4736286,4736286:30000000,40000000,0
(1,10:4736286,6000000:30000000,655360,0
g1,10:5000000,6000000
$1,11:9000000,6000000
)
(2,3:4736286,9000000:30000000,655360,0
g2,3:5000000,9000000
)
]
}1
{2
[1,20:4736286,4736286:30000000,40000000,0
(1,20:4736286,6000000:30000000,655360,0
g1,20:5000000,6000000
)
]
}2
Postamble:
";

    #[test]
    fn forward_and_inverse() {
        let d = parse(SAMPLE, Path::new("C:/proj"));
        let p = d.forward("sec/intro.tex", 3).unwrap();
        assert_eq!(p.page, 1);
        let y = 9000000.0 / 65536.0 * 72.0 / 72.27;
        assert!((p.y + p.h - y as f32).abs() < 1.0);
        let p2 = d.forward("main.tex", 19).unwrap();
        assert_eq!(p2.page, 2);
        // ters arama: 2. kutunun satırı
        let s = d.inverse(1, 80.0, y as f32 - 2.0).unwrap();
        assert_eq!(s.file, "sec/intro.tex");
        assert_eq!(s.line, 3);
        let s = d.inverse(1, 9000000.0 / 65536.0 * 0.996, 6000000.0 / 65536.0 * 0.996 - 2.0).unwrap();
        assert_eq!(s.file, "main.tex");
        assert_eq!(s.line, 11);
    }
}
