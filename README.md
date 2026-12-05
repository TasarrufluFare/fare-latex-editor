# Fare LaTeX Editor

Bilgisayarınızda çalışan, Overleaf benzeri bir LaTeX editörü. Solda `.tex` dosyanızı yazarsınız, sağda PDF
çıktısını görürsünüz. Hesap açmanız ya da dosyalarınızı bir sunucuya yüklemeniz gerekmez; projeleriniz
kendi bilgisayarınızdaki klasörlerde durur ve internet olmadan da çalışabilirsiniz.

- Yazdıkça otomatik kaydeder, **Ctrl+S** ile derleyip PDF'i hemen gösterir.
- Eksik LaTeX paketlerini ilk kullanımda kendiliğinden indirir; ayrıca bir şey kurmanız gerekmez.
- Hataları Türkçe açıklamalarıyla listeler ve tıklayınca ilgili satıra götürür.
- PDF'te çift tıklayınca o yazının kaynaktaki satırına gider.
- Overleaf ya da dergilerden indirdiğiniz zip şablonlarını doğrudan açar.

## İndirme ve kurulum

Windows 10 veya 11 gerekir.

1. **[Son sürümü indirin](../../releases/latest)**: sayfadaki *Assets* bölümünden
   `Fare.LaTeX.Editor_..._x64-setup.exe` dosyasını indirin.
2. İndirdiğiniz dosyayı çalıştırıp kurulumu tamamlayın. Yönetici izni gerekmez.
3. Programı Başlat menüsünden ya da masaüstündeki **Fare LaTeX Editor** kısayolundan açın.

**"Windows bilgisayarınızı korudu" uyarısı çıkarsa:** Kurulum dosyası dijital olarak imzalı olmadığı için
Windows bu uyarıyı gösterebilir. **Ek bilgi**'ye, ardından **Yine de çalıştır**'a tıklayın.

## İlk açılış

Belgeleri PDF'e çevirmek için bir LaTeX derleme motoru gerekir. İlk açılışta program bunu sorar:
**Tectonic'i kur** düğmesine basmanız yeterli (yaklaşık 22 MB, tek seferlik). İlk derleme, temel LaTeX
dosyaları indirildiği için birkaç dakika sürebilir; sonrakiler birkaç saniyede biter.

Bilgisayarınızda MiKTeX veya TeX Live zaten kuruluysa program onları kendiliğinden bulur ve kullanır.

## Proje açmak

Ana ekranda üç seçenek vardır:

- **Yeni proje:** Hazır bir şablondan başlar: Makale (Türkçe), Rapor / Tez, Sunum (Beamer),
  IEEE Konferans Makalesi ya da Boş belge.
- **Zip'ten içe aktar:** Overleaf'ten ya da bir derginin sitesinden indirdiğiniz şablon zip'ini açar.
- **Klasör aç:** Bilgisayarınızdaki mevcut bir LaTeX klasörünü açar.

Bir zip dosyasını ya da klasörü program penceresine sürükleyip bırakmak da yeterlidir. Son açtığınız
projeler ana ekranda listelenir. Yeni projeler varsayılan olarak `Belgeler\Fare LaTeX Projeleri`
klasörüne kaydedilir.

## Yazmak ve derlemek

- Dosyalar siz yazdıkça otomatik kaydedilir.
- **Derle** düğmesi ya da **Ctrl+S** belgeyi derler; PDF sağda güncellenir ve kaldığınız sayfada kalır.
- Birden fazla `.tex` dosyası varsa hangisinin derleneceğini üst çubuktaki **ana dosya** listesinden seçin.
  Dosya panelinde bir `.tex` dosyasına sağ tıklayıp **Ana dosya yap** da diyebilirsiniz.
- Derleyiciyi üst çubuktan değiştirebilirsiniz. Ne seçeceğinizi bilmiyorsanız **Otomatik** kalsın.
- Kaynakça (`.bib`), içindekiler ve çapraz başvurular için gereken tekrar derlemeler kendiliğinden yapılır.
- Resim ve başka dosyaları eklemek için dosya panelindeki **Ekle** düğmesini kullanın ya da dosyaları
  pencereye sürükleyin.
- `\` yazınca komutlar, `\begin{` yazınca ortamlar, `\ref{` ve `\cite{` içinde etiketler ve kaynaklar önerilir.
  Bir ortam seçildiğinde kapanış satırı (`\end{…}`) da eklenir.

### Hatalar

Derleme bittiğinde PDF'in üstündeki durum yazısı sonucu gösterir ("Derlendi", "2 hata" gibi). Bu yazıya
tıklayınca hatalar ve uyarılar listelenir:

- Her hatanın altında Türkçe bir açıklama ve çözüm önerisi bulunur.
- Hataya tıklayınca ilgili dosya ve satır açılır; hatalı satırlar editörde de işaretlenir.
- Eksik bir paket yüzünden hata alırsanız **"… paketini kur"** düğmesiyle tek tıkla kurabilirsiniz.
- Hatalar olsa bile mümkünse PDF yine üretilir.

### PDF önizleme

- **Yakınlaştırma:** Touchpad'de iki parmakla sıkıştırın ya da Ctrl+fare tekerleğini kullanın.
  Üst çubuktaki **−** / **+** ve yakınlaştırma listesi de işe yarar.
- **Kaynağa gitme:** PDF'te bir yere çift tıklayınca o kısmın yazıldığı satır açılır. Tersi için editörde
  **Ctrl+.** (ya da **Konuma git**) imlecin bulunduğu yeri PDF'te gösterir.
- **Arama:** PDF'e tıkladıktan sonra **Ctrl+F** ile PDF içinde arayabilirsiniz.
- **Kaydetme:** **Kaydet** düğmesi ya da **Menü → PDF'i farklı kaydet…** PDF'i istediğiniz yere kaydeder.

### Bul ve değiştir

Editördeyken **Ctrl+F** arama kutusunu, **Ctrl+H** bul ve değiştir kutusunu açar. Kutudaki seçenekler:

- **Aa**: büyük/küçük harfe duyarlı arama
- **ab|**: yalnızca tam kelime
- **.\***: düzenli ifade

**Tümünü değiştir** ile yapılan değişiklikler tek bir **Ctrl+Z** ile geri alınabilir.

## LaTeX paketleri

Çoğu zaman hiçbir şey yapmanız gerekmez: `\usepackage{…}` ile yazdığınız paket ilk derlemede kendiliğinden
indirilir. Elle kurmak için üst çubuktaki **Paketler** düğmesini kullanın:

- Paket adını yazıp **Kur**'a basın ya da CTAN'da arayın.
- Kendi `.sty` / `.cls` dosyalarınızı eklerseniz bütün projelerinizde kullanılabilir.

## Görünüm

**Menü → Ayarlar** bölümünden şunları değiştirebilirsiniz:

- **Renk teması:** Batı, Batı gecesi, Orman, Nötr açık, Nötr koyu
- **Tek tek renkler:** vurgu, çubuklar, editör zemini, dosya paneli, yazı ve PDF zemini
- **Editör:** yazı boyutu ve satır kaydırma

Editörün yazı boyutunu hızlıca değiştirmek için alt çubuğun sağındaki **− 15 +** düğmelerini
kullanabilirsiniz; sayıya tıklamak varsayılan boyuta döndürür. Dosya panelini **Dosyalar** düğmesi ya da
**Ctrl+Shift+E** ile gizleyip editöre daha fazla yer açabilirsiniz.

## Klavye kısayolları

| Kısayol | İşlev |
|---|---|
| Ctrl+S | Kaydet ve derle |
| Ctrl+Shift+S | Ara dosyaları silip baştan derle |
| Ctrl+F / Ctrl+H | Bul / Bul ve değiştir (PDF'e tıkladıysanız Ctrl+F PDF içinde arar) |
| Ctrl+. | İmlecin yerini PDF'te göster |
| PDF'te çift tıklama | O yazının kaynaktaki satırına git |
| Ctrl+Space | Otomatik tamamlama önerileri |
| Ctrl+B / Ctrl+I | Kalın / İtalik |
| Ctrl+/ | Satırı yorum yap / yorumu kaldır |
| Ctrl+G | Satıra git |
| Ctrl+D | Satırı çoğalt |
| Ctrl+Z / Ctrl+Y | Geri al / Yinele |
| Ctrl + / Ctrl − / Ctrl+0 | Editörde yazı boyutu; PDF'e tıkladıysanız PDF yakınlaştırma |
| Ctrl+Shift+E | Dosya panelini gizle / göster |

Programın içinde de **Menü → Klavye kısayolları** altında bu liste bulunur.

## Sık karşılaşılan sorunlar

**Bir paket bulunamadı hatası alıyorum.**
Hata listesindeki **"… paketini kur"** düğmesine basın ya da **Paketler** penceresinden paketi kurun.
İnternet bağlantınızın açık olduğundan emin olun.

**Kaynakçam boş çıkıyor (biblatex kullanıyorum).**
Yerleşik motor Biber programını çalıştıramaz. Belgenizde `\usepackage[backend=bibtex]{biblatex}` yazın
ya da MiKTeX/TeX Live kurup derleyiciyi **pdfLaTeX** yapın.

**Türkçe belgede biblatex veya TikZ garip hatalar veriyor.**
`\usepackage[turkish]{babel}` satırını `\usepackage[turkish,shorthands=:!]{babel}` olarak değiştirin.
Programın Türkçe şablonları zaten böyle gelir.

**Derleme garip hatalarla takılıyor.**
**Derle** düğmesinin yanındaki oktan **Temizleyip yeniden derle**'yi seçin (Ctrl+Shift+S).

**`minted` gibi dış program çalıştıran paketler çalışmıyor.**
**Derle** düğmesinin yanındaki oktan **Shell-escape** seçeneğini açın. Bu seçenek belgenin bilgisayarınızda
komut çalıştırmasına izin verir; yalnızca güvendiğiniz projelerde açın.

## Kaldırma

**Ayarlar → Uygulamalar → Yüklü uygulamalar** listesinden *Fare LaTeX Editor*'ü kaldırın.
Projeleriniz silinmez. Programın ayarları, indirilen derleme motoru ve paketler
`%LOCALAPPDATA%\FareLatexEditor` klasöründe durur; tamamen temizlemek isterseniz bu klasörü de silebilirsiniz.
