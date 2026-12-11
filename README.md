# Slide: öğretmen kontrollü eş zamanlı sunum

`slides.okul.li` için: öğretmen bir sunumu başlatır, izleyiciler (hesap gerekmeden) ekrandaki 6 haneli kodu girerek sunumu kendi cihazlarında canlı izler. Slaytları **sadece öğretmen** değiştirir; izleyicilerde ileri/geri gibi hiçbir kontrol yoktur.

## Kurulum ve çalıştırma

```bash
npm install
PORTAL_ANAHTAR=... PORTAL_ADRES=https://portal.adresi npm start   # portal girişi
TEACHER_PASSWORD=gizliSifre npm start                               # veya/ayrıca şifreyle giriş
# varsayılan port 3000 (PORT ile değiştirilebilir)
```

| Sayfa | Adres |
|---|---|
| İzleyici (kod girme) | `https://slides.okul.li/` |
| İzleyici (kod bağlantıda) | `https://slides.okul.li/?kod=123456` |
| Öğretmen paneli | `https://slides.okul.li/ogretmen` |

## Nasıl çalışır?

**Öğretmen**
1. Portal masaüstündeki **Sunum** simgesiyle (ya da `/ogretmen` → *Portal ile giriş*) şifresiz girer; `TEACHER_PASSWORD` tanımlıysa şifreyle de girebilir. Giriş 30 gün hatırlanır. Her öğretmen **yalnızca kendi** sunumlarını ve canlı oturumlarını görür.
2. PowerPoint sunumunu **PDF olarak kaydeder** (*Dosya → Farklı Kaydet → PDF*) ve dersten önce yükler. Slaytlar öğretmenin tarayıcısında resme çevrilip sunucuya yüklenir; ilerleme çubuğu gösterilir.
3. **▶ Başlat** ile sunum başlar ve 6 haneli kod üretilir. Projeksiyonda kod, adres ve QR kodun büyük gösterildiği **Katılım ekranı** açılır.
4. Sunucu ekranında o anki slayt, sonraki slayt önizlemesi, küçük resim şeridi, izleyici sayısı ve kod görünür.
   - İleri: `→` `↓` `Boşluk` `PgDn` `Enter` · Geri: `←` `↑` `PgUp` · İlk/son: `Home`/`End`
   - `K` veya **⬛ Ekranı karart** düğmesi ekranı karartır (izleyiciler siyah ekran görür) · `F` tam ekran (projeksiyon için; tam ekranda slayta tıklamak ilerletir)
   - Sunum kumandaları (clicker) PgUp/PgDn gönderdiği için doğrudan çalışır.
5. **■ Sunumu bitir** ile izleyicilerde "Sunum sona erdi" görünür. Sayfayı yenilese veya kapatsa da sunum sürer; *Canlı sunumlar* listesinden geri dönülür.

**✋ Bitirdim (uygulama adımları için geri sayım)**
- Sunum ekranındaki **✋ Bitirdim** düğmesi (kumandanın **karartma düğmesi** — `B` / `.` / `Tab` —, `D` tuşu ya da telefondaki ✋) izleyici ekranlarının en üstüne yeşil bir **Bitirdim** düğmesi ekler.
- Kumandanın (clicker) karartma düğmesi bu yüzden ekranı karartmaz; karartma için ekrandaki düğme ya da `K` kullanılır. Ses +/− tuşları da denenir ama çoğu kumandada tarayıcıya ulaşmaz. Başka bir düğme kullanmak için süre listesindeki **⌨ Kumanda tuşu ata…** ile o düğmeye basarak atayın (slayt geçiş tuşları atanamaz; atama tarayıcıda hatırlanır).
- Sürenin varsayılanı 15 sn'dir; düğmenin yanındaki listeden 5 sn – 5 dk arası seçilebilir. Seçim tarayıcıda hatırlanır; sayım sürerken değiştirilirse o sayım aynen biter, yeni süre sonraki turdan geçerli olur.
- İlk basan öğrenci geri sayımı başlatır; sayaç düğmenin altında herkeste (ve öğretmen ekranında, tam ekranda projeksiyonda) görünür. Sonradan basanlar sayacı sıfırlayamaz; düğmenin yanındaki rozet 2, 3, 4… diye artar, basan öğrenci kendi sırasını görür (*✓ Bitirdin · 3.*). Aynı öğrenci iki kez sayılmaz, sayfayı yenilese de sırası korunur.
- Süre bitince slayt kendiliğinden ilerler ve yeni slaytta tur sıfırlanır. Son slaytta yalnızca "Süre doldu" görünür. Öğretmen sayacı ✕ ile durdurabilir; slaydı elle değiştirmek de turu sıfırlar. Ekran karartılmışken düğme gizlenir.

**Konuşmacı notları ve telefon (kumanda)**
- PDF notları taşımaz. Notlar için PDF ile birlikte aynı sunumun **PPTX** dosyasını da bırakın: notlar tarayıcıda PPTX'ten okunur (PPTX sunucuya yüklenmez), gizli slaytlar atlanarak PDF sayfalarıyla eşleştirilir. Notlar sunum listesindeki **Notlar** düğmesiyle sonradan eklenip düzenlenebilir.
- Telefon için **Slides uygulaması** (PWA): telefonda bir kez `https://slides.okul.li/kumanda` açılıp ana ekrana eklenir (iPhone: Safari → Paylaş → *Ana Ekrana Ekle*; Android: *Yükle*). Uygulama simgesiyle açılır.
- Sunum ekranındaki **📱 Telefon** düğmesi tek kullanımlık, 10 dk geçerli bir QR ve altında **6 haneli telefon kodu** gösterir. Uygulamada **📷 QR kodu okut** ile uygulamanın içinden okutulur ya da kod elle girilir (iPhone'da ana ekran uygulaması Safari'nin çerezlerini görmediği için eşleştirme uygulamanın içinde yapılır). Yeni QR eskisini geçersiz kılar; kod denemeleri IP başına 5 dakikada 10 ile sınırlıdır.
- Kumandada o anki slaytın notu (yazı boyutu ayarlanabilir), o anki ve sonraki slayt, süre, ileri/geri/karartma düğmeleri vardır. Üstteki **📝** düğmesi *sadece notlar* moduna geçer: slaytlar ve düğmeler gizlenir, notlar tüm ekranı kaplar (seçim hatırlanır; bu modda da telefona bağlı kumanda/klavye ile ilerletilebilir).
- Telefon 12 saat ya da sunum bitene kadar bağlı kalır; **Bağlı telefonları çıkar** ile hepsi kapatılır. Sunum bitince uygulama eşleştirme ekranına döner.
- Notlar yalnızca öğretmene ve eşleştirilmiş telefona gider; izleyicilere hiçbir yoldan gönderilmez.

**İzleyici**
- Kodu girer (ya da bağlantıyla doğrudan gelir), öğretmenin gösterdiği slaytı tam ekran görür. Geç katılan o anki slayttan başlar; bağlantı koparsa kendiliğinden yeniden bağlanır.
- İzleyici sadece öğretmenin **o ana kadar gösterdiği** slaytların resmini alabilir; ilerideki slaytlara bakamaz, PDF'in tamamı izleyiciye hiç gönderilmez.

**Neden PDF?** Tarayıcılar PPTX dosyasını açamaz. PDF, görünümü PowerPoint'tekiyle aynı tutar. Animasyonlar, geçiş efektleri ve videolar PDF'e aktarılmadığı için çalışmaz; her slayt son haliyle gösterilir.

## Veri

Veritabanı yoktur. Yüklenen sunumlar (slayt resimleri) ve canlı sunumların durumu sunucunun `data/` klasöründe tutulur.

- Ücretsiz Render gibi **diski geçici** ortamlarda sunucu uyuyup uyandığında, yeniden başladığında veya yeni sürüm yüklendiğinde yüklenen sunumlar silinir. Bu yüzden PDF'i **dersten hemen önce** yükleyin; asıl dosya sizin bilgisayarınızda kalır.
- Kalıcı diski olan bir sunucuda (Hostinger Node.js, VPS, Render kalıcı disk) sunumlar silinene kadar durur. Hostinger'da `DATA_DIR`'i uygulama klasörünün dışına ayarlayın ki git dağıtımları sunumları silmesin.
- Sunucu çalışırken yeniden başlarsa (disk silinmediyse) canlı sunum aynı kodla kaldığı slayttan devam eder. 12 saat işlem görmeyen sunum kendiliğinden kapanır.
- Slayt resimleri 1920 px genişlikte WebP'dir: yazı ağırlıklı bir slayt ~15-50 KB, fotoğraflı bir slayt ~150-400 KB tutar.

## Portal girişi

Portal (`mkcaglars/portal`) `slide-git.php` ile öğretmene 5 dakika geçerli, tek kullanımlık bir HS256 JWT üretir (`uid: ogretmen-<id>`, `name`, `role: ogretmen`, `exp`, `jti`) ve `https://slides.okul.li/giris?token=…` adresine yönlendirir. Sunucu imzayı, süreyi, rolü kontrol eder; aynı `jti` ikinci kez kabul edilmez. Geçerliyse giriş çerezi verilir ve `/ogretmen` açılır. Sunumlar `uid`'e göre ayrılır.

## Yayınlama (Hostinger Node.js + slides.okul.li)

1. hPanel → **Websites → Add website → Node.js Apps** (Business veya Cloud plan gerekir) → *Import Git repository* ile bu repoyu seçin. Dal: `main`.
2. Ayarlar: Node.js sürümü **22** (pdf.js 22.13+ ister), giriş dosyası `server.js` (Start: `npm start`, Build: boş veya `npm install`). `server.js` nasıl yüklenirse yüklensin dinlemeye başlar; uygulamanın kendisi `app.js` içindedir.
3. **Environment variables**: `PORTAL_ANAHTAR`, `PORTAL_ADRES`, isteğe bağlı `TEACHER_PASSWORD`, `SESSION_SECRET` (aşağıda açıklandı) ve
   `DATA_DIR`: uygulama klasörünün **dışında** bir klasör (ör. `/home/<kullanıcı>/slides-data`). Verilmezse sunumlar uygulama klasöründeki `data/` içinde durur ve her git dağıtımında silinebilir.
4. Alan adı: `slides.okul.li` alt alan adını bu uygulamaya bağlayın (okul.li Hostinger'daysa hPanel kendisi ayarlar; değilse DNS'te Hostinger'ın gösterdiği A/CNAME kaydını ekleyin). SSL'i hPanel'den açın.
5. Portalın `.env` dosyasında `SLIDE_ADRES=https://slides.okul.li` yapın.

Socket.IO WebSocket kullanamazsa kendiliğinden uzun yoklamaya (long-polling) düşer; sunum yine çalışır, sadece biraz daha gecikmeli olabilir.

## Yayınlama (Render)

1. Render'da **New → Web Service** ile bu repoyu seçin. Build: `npm install`, Start: `npm start`.
2. **Environment**:
   - `PORTAL_ANAHTAR`: portalın `.env` dosyasındaki `SLIDE_ANAHTAR` ile **aynı** uzun rastgele metin.
   - `PORTAL_ADRES`: portalın adresi (sonda `/` olmadan). Giriş ekranındaki *Portal ile giriş* düğmesi `PORTAL_ADRES/slide-git.php` adresine gider.
   - İsteğe bağlı `TEACHER_PASSWORD`: yedek şifreyle giriş. Verilmezse şifreyle giriş kapalıdır (varsayılan şifre yoktur). Şifreyle girenin kimliği `yerel`dir; portal öncesi yüklenen sunumlar ona aittir.
   - İsteğe bağlı `SESSION_SECRET`: giriş çerezlerini imzalamak için uzun rastgele bir metin; verilmezse şifre ve portal anahtarından türetilir.
3. **Settings → Custom Domains → Add**: alan adınızı ekleyip DNS'te Render'ın gösterdiği adrese bir **CNAME** kaydı açın. Render HTTPS sertifikasını kendisi alır.

Ücretsiz Render sunucusu 15 dakika kullanılmazsa uyur; ilk açılış 30-60 sn sürer ve uyandığında önceki yüklemeler silinmiş olur.

## Test

```bash
npm test
```
