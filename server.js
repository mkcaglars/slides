'use strict';

// Başlangıç dosyası. Hostinger (LiteSpeed/Passenger) uygulamayı kendi başlatıcısıyla yüklediği için
// burada require.main kontrolü YAPILMAZ: dosya nasıl yüklenirse yüklensin sunucu dinlemeye başlar.
// Testler ve başka kodlar uygulamayı ./app dosyasından alır.

const { createApp } = require('./app');

const port = Number(process.env.PORT) || 3000;
const { httpServer, ready, loginMethods } = createApp();

ready.then(() => {
  console.log(`Portal girişi: ${loginMethods.portal ? 'açık' : 'kapalı (PORTAL_ANAHTAR yok)'} · Şifreyle giriş: ${loginMethods.password ? 'açık' : 'kapalı (TEACHER_PASSWORD yok)'}`);
  if (!loginMethods.portal && !loginMethods.password) console.log('Uyarı: hiçbir öğretmen giriş yöntemi ayarlanmadı; PORTAL_ANAHTAR veya TEACHER_PASSWORD verin.');
}).catch((err) => {
  console.error('Sunucu başlatılamadı (DATA_DIR yazılabilir mi?):', err);
  process.exit(1);
});

// Hemen dinlemeye başla; veriler yüklenene kadar gelen istekler app içinde bekletilir
httpServer.listen(port, () => console.log(`Sunum sunucusu çalışıyor, port ${port}`));

module.exports = httpServer;
