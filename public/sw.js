// Slides kumanda uygulaması: veriler canlı olduğu için önbellek tutulmaz.
// Bağlantı yoksa boş ekran yerine kısa bir uyarı sayfası gösterilir.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));
self.addEventListener('fetch', (e) => {
  if (e.request.mode !== 'navigate') return;
  e.respondWith(fetch(e.request).catch(() => new Response(
    '<!doctype html><html lang="tr"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">'
    + '<title>Slides</title><body style="margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;'
    + 'background:#0b1120;color:#e5e7eb;font-family:system-ui,sans-serif;text-align:center;padding:24px">'
    + '<div><div style="font-size:44px">📡</div><h1 style="font-size:20px">İnternet bağlantısı yok</h1>'
    + '<p style="color:#94a3b8">Bağlantı gelince yeniden deneyin.</p>'
    + '<button onclick="location.reload()" style="font:inherit;font-weight:700;padding:12px 20px;border:0;border-radius:12px;background:#3b82f6;color:#fff">Yeniden dene</button></div>',
    { headers: { 'Content-Type': 'text/html; charset=utf-8' } },
  )));
});
