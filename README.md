# Fare LaTeX Editor — Yerel LaTeX Editörü

Rust (Tauri) ile yazılmış, internet gerektirmeyen (paket indirme hariç) bir **Overleaf alternatifi**.

## İndir

Windows kurulum dosyası **[Releases](../../releases/latest)** sayfasında: `Fare LaTeX Editor_x.y.z_x64-setup.exe`
dosyasını indirip çalıştırın. Yönetici izni gerekmez; program Başlat menüsüne ve masaüstüne eklenir,
Ayarlar → Uygulamalar bölümünden kaldırılabilir.

Kurulum dosyası dijital olarak imzalı olmadığından Windows "Windows bilgisayarınızı korudu" uyarısı
gösterebilir: **Ek bilgi → Yine de çalıştır** ile devam edin.

## Kaynaktan derleme

Gerekenler: [Rust](https://rustup.rs) (stable, MSVC) ve Windows 10/11 (WebView2).

```powershell
cargo build --release
```

Programı bu bilgisayara kısayollarıyla kurmak için:

```powershell
powershell -ExecutionPolicy Bypass -File install.ps1
```

## Yeni sürüm yayınlama

`tauri.conf.json` ve `Cargo.toml` içindeki `version` değerini artırıp commit'leyin, ardından aynı numarayla
bir etiket gönderin. GitHub Actions ([release.yml](.github/workflows/release.yml)) kurulum dosyasını derleyip
Release'e ekler:

```powershell
git tag v1.1.0
```

```powershell
git push origin v1.1.0
```

## İlk kullanım

1. Uygulamayı açın. LaTeX motoru yoksa **Motoru Kur** düğmesi çıkar → tek tıkla **Tectonic** indirilir (~22 MB).
   Tectonic, `\usepackage{…}` ile yazdığınız paketleri derleme sırasında **otomatik indirir** (tam TeX Live deposu).
2. **Zip'ten İçe Aktar** ile bir şablon zip'i (ör. `TestSample\IEEE-...zip`) ya da **Yeni Proje** ile hazır şablon açın.
3. Yazın; dosyalar otomatik kaydedilir. **Ctrl+S** ya da **Derle** düğmesi PDF'i sağda gösterir.

MiKTeX veya TeX Live kuruluysa otomatik algılanır; **pdfLaTeX / XeLaTeX / LuaLaTeX** seçilebilir
(BibTeX/Biber/MakeIndex ve tekrar derlemeler otomatik yapılır).

## Özellikler

- Sözdizimi renklendirme, otomatik tamamlama (komutlar, ortamlar, `\ref`/`\cite` etiketleri, paketler, dosyalar)
- Dosya ağacı: yeni dosya/klasör, yeniden adlandırma, Geri Dönüşüm Kutusu'na silme, sürükle-bırak ile dosya ekleme
- PDF önizleme (pdf.js): yakınlaştırma, metin seçme, tıklanabilir bağlantılar, derlemeden sonra konum korunur
- **SyncTeX**: PDF'te çift tıklama → kaynak satırı; **Ctrl+.** → imlecin PDF'teki yeri
- Hata paneli: hata/uyarılar Türkçe açıklamalarla, tıklayınca ilgili satıra gider; eksik paket için tek tık kurulum
- Paket yöneticisi: CTAN araması, MiKTeX/TeX Live/Tectonic ile kurulum, CTAN'dan doğrudan yerel kurulum,
  kendi `.sty/.cls` dosyalarınızı tüm projelerde kullanma
- Ana hat (bölüm listesi), biçimlendirme araç çubuğu, açık/koyu tema
- Türkçe eski dosyalar (Windows-1254) ve CRLF satır sonları korunarak kaydedilir
- Projeyi zip olarak dışa aktarma, PDF'i kaydetme

## Klavye kısayolları

| Kısayol | İşlev |
|---|---|
| Ctrl+S / Ctrl+Enter | Kaydet ve derle (Ctrl+Shift+S: temizleyip derle) |
| Ctrl+. | İmlecin yerini PDF'te göster |
| Ctrl+Space | Otomatik tamamlama |
| Ctrl+B / Ctrl+I | Kalın / İtalik |
| Ctrl+/ | Yorum satırı |
| Ctrl+F / Ctrl+H | Editörde bul / bul ve değiştir kutusu (Enter: sonraki, F3 / Shift+F3, Alt+C/W/R: harf duyarlı / tam kelime / düzenli ifade, Ctrl+Alt+Enter: tümünü değiştir) |
| Ctrl+G | Satıra git |
| Ctrl+F (PDF'e tıkladıktan sonra) | PDF içinde ara (Enter: sonraki, Shift+Enter: önceki) |
| Ctrl+tekerlek / touchpad sıkıştırma | PDF'te imleç etrafında yakınlaştır; editörde yazı boyutu |
| Ctrl+Shift+E | Dosya panelini gizle / göster |

Renk teması ve tek tek arayüz renkleri **Ayarlar → Görünüm** bölümünden değiştirilebilir.

## Klasörler

- Ayarlar, Tectonic, yerel paketler, derleme çıktıları: `%LOCALAPPDATA%\FareLatexEditor`
  (derleme ara dosyaları proje klasörünüzü kirletmez)
- Yeni projeler: `Belgeler\Fare LaTeX Projeleri` (Ayarlar'dan değiştirilebilir)

## Kaynak kod

| Dosya | İçerik |
|---|---|
| `src/compile.rs` | Derleme hattı (Tectonic / pdfLaTeX+BibTeX/Biber döngüsü) |
| `src/logparse.rs` | LaTeX günlük ayrıştırıcı |
| `src/synctex.rs` | SyncTeX ayrıştırıcı (ileri/geri arama) |
| `src/engine.rs` | Motor bulma ve Tectonic kurulumu |
| `src/packages.rs` | CTAN / paket yönetimi |
| `src/project.rs` | Dosya işlemleri, zip, şablonlar |
| `ui/` | Arayüz (CodeMirror 5, pdf.js 3 — `ui/vendor` içinde, çevrimdışı) |

Testler: `cargo test --release`
