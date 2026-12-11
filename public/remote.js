(function () {
  // Slides kumanda uygulaması (PWA): öğretmenin telefonu sunumla eşleşir, notları gösterir, slaytları ilerletir.
  // Eşleşme uygulamanın içinde yapılır (QR okutma veya 6 haneli kod); böylece ana ekrana eklenmiş
  // uygulama da kendi çerezini alır (iPhone'da ana ekran uygulaması Safari ile çerez paylaşmaz).
  const $ = (s) => document.querySelector(s);
  let socket = null;
  let state = null;
  let wakeLock = null;
  const store = {
    get(k) { try { return localStorage.getItem(k); } catch { return null; } },
    set(k, v) { try { localStorage.setItem(k, v); } catch { /* yok say */ } },
  };

  const screens = ['#r-msg', '#r-pair', '#r-main'];
  function show(id) { for (const s of screens) $(s).classList.toggle('hidden', s !== id); }

  function message(icon, title, text) {
    show('#r-msg');
    $('#r-msg-icon').textContent = icon;
    $('#r-msg-title').textContent = title;
    $('#r-msg-text').textContent = text || '';
  }

  function showPair(notice, error) {
    state = null;
    stopScan();
    show('#r-pair');
    $('#r-notice').classList.toggle('hidden', !notice);
    $('#r-notice').textContent = notice || '';
    $('#r-err').textContent = error || '';
    $('#r-scan').disabled = false;
    $('#r-code-btn').disabled = false;
    updateInstallHint();
  }

  // --- Yazı boyutu ve "sadece notlar" (telefonda hatırlanır) ---
  let size = Number(store.get('remoteNoteSize')) || 20;
  function applySize() {
    size = Math.min(44, Math.max(14, size));
    document.documentElement.style.setProperty('--note-size', size + 'px');
    store.set('remoteNoteSize', String(size));
  }
  applySize();
  $('#r-smaller').addEventListener('click', () => { size -= 2; applySize(); });
  $('#r-bigger').addEventListener('click', () => { size += 2; applySize(); });

  function setNotesOnly(on) {
    document.body.classList.toggle('notes-only', on);
    $('#r-mode').setAttribute('aria-pressed', String(on));
    $('#r-mode').title = on ? 'Slaytları ve düğmeleri göster' : 'Sadece notlar';
    $('#r-mode').textContent = on ? '🎛' : '📝';
    store.set('remoteNotesOnly', on ? '1' : '0');
  }
  setNotesOnly(store.get('remoteNotesOnly') === '1');
  $('#r-mode').addEventListener('click', () => setNotesOnly(!document.body.classList.contains('notes-only')));

  // --- Süre ---
  const pad = (n) => String(n).padStart(2, '0');
  setInterval(() => {
    if (!state) return;
    const sec = Math.max(0, Math.floor((Date.now() - state.startedAt) / 1000));
    const h = Math.floor(sec / 3600);
    $('#r-timer').textContent = (h ? h + ':' : '') + pad(Math.floor((sec % 3600) / 60)) + ':' + pad(sec % 60);
  }, 1000);

  // --- Ekran açık kalsın (destekleyen tarayıcılarda) ---
  async function keepAwake() {
    try {
      if ('wakeLock' in navigator && !wakeLock) {
        wakeLock = await navigator.wakeLock.request('screen');
        wakeLock.addEventListener('release', () => { wakeLock = null; });
      }
    } catch { /* yok say */ }
  }
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && state) keepAwake(); });

  function setImg(img, url) { if (url && img.getAttribute('src') !== url) img.src = url; }

  function render(s) {
    const changed = !state || state.current !== s.current;
    state = s;
    show('#r-main');
    document.title = `${s.current + 1}/${s.total} · ${s.title}`;
    document.documentElement.style.setProperty('--aspect', String(s.aspect || 16 / 9));
    $('#r-title').textContent = s.title;
    $('#r-counter').textContent = `${s.current + 1} / ${s.total}`;
    setImg($('#r-cur'), s.slideUrl);
    $('#r-next-fig').classList.toggle('empty', !s.nextUrl);
    if (s.nextUrl) setImg($('#r-next'), s.nextUrl);
    const note = $('#r-note');
    note.classList.toggle('empty', !s.note.trim());
    note.textContent = s.note.trim() ? s.note : 'Bu slaytta not yok.';
    if (changed) note.scrollTop = 0;
    $('#r-nextnote-box').classList.toggle('hidden', !s.nextNote.trim());
    $('#r-nextnote').textContent = s.nextNote;
    $('#r-prev').disabled = s.current === 0;
    $('#r-nextbtn').disabled = s.current + 1 >= s.total;
    $('#r-blackbtn').classList.toggle('on', s.black);
    $('#r-black-note').classList.toggle('hidden', !s.black);
    renderFinish();
    keepAwake();
  }

  // --- "Bitirdim" durumu: kaç kişi bitirdi, kalan süre ---
  let finEndAt = null;
  let finTick = null;
  function drawFinish() {
    if (!state || finEndAt == null) return;
    const left = Math.max(0, finEndAt - Date.now());
    const sec = Math.ceil(left / 1000);
    $('#r-finsec').textContent = left > 0 ? sec + ' sn' : (state.current + 1 < state.total ? 'değişiyor…' : 'süre doldu');
    $('#r-finbar').classList.toggle('urgent', left > 0 && sec <= 5);
    if (left <= 0) { clearInterval(finTick); finTick = null; }
  }
  function renderFinish() {
    const f = (state && state.finish) || { on: false };
    $('#r-fin').setAttribute('aria-pressed', String(!!f.on));
    $('#r-finbar').classList.toggle('hidden', !f.on);
    $('#r-fincount').textContent = f.count ? `✋ ${f.count} kişi bitirdi` : '✋ İlk bitiren bekleniyor';
    if (f.remaining == null) { clearInterval(finTick); finTick = null; finEndAt = null; $('#r-finsec').textContent = ''; return; }
    const target = Date.now() + f.remaining;
    if (finEndAt == null || Math.abs(finEndAt - target) > 500) finEndAt = target;
    drawFinish();
    if (!finTick && finEndAt > Date.now()) finTick = setInterval(drawFinish, 200);
  }
  $('#r-fin').addEventListener('click', () => { if (state) send('remote:finish', { on: !(state.finish && state.finish.on) }); });

  function send(event, payload) {
    if (!socket || !state) return;
    if (navigator.vibrate) navigator.vibrate(12);
    socket.emit(event, payload, (res) => {
      if (res && !res.ok) showPair('Telefonun bağlantısı kesildi. Yeniden bağlanmak için QR okutun veya kodu girin.');
    });
  }
  const go = (d) => { if (state) send('remote:goto', { n: state.current + d }); };
  $('#r-prev').addEventListener('click', () => go(-1));
  $('#r-nextbtn').addEventListener('click', () => go(1));
  $('#r-blackbtn').addEventListener('click', () => { if (state) send('remote:black', { on: !state.black }); });
  // Telefona bağlı klavye/kumanda tuşları da çalışsın
  document.addEventListener('keydown', (e) => {
    if (!state || e.target.closest('input')) return;
    if (['ArrowRight', 'PageDown', ' '].includes(e.key)) { go(1); e.preventDefault(); }
    else if (['ArrowLeft', 'PageUp'].includes(e.key)) { go(-1); e.preventDefault(); }
  });

  // --- Sunucu bağlantısı ---
  function connect() {
    if (socket) { socket.removeAllListeners(); socket.disconnect(); }
    message('🔗', 'Bağlanıyor…');
    socket = io({ forceNew: true });
    let gotState = false;
    socket.on('remote:state', (s) => { gotState = true; $('#r-banner').classList.add('hidden'); render(s); });
    socket.on('remote:ended', (d) => {
      socket.disconnect();
      showPair(d && d.reason === 'unpaired'
        ? 'Telefon sunumdan çıkarıldı.'
        : 'Sunum sona erdi. Yeni bir sunuma bağlanmak için QR okutun veya kodu girin.');
    });
    socket.on('disconnect', () => { if (state) $('#r-banner').classList.remove('hidden'); });
    socket.on('connect', () => {
      // Bağlandı ama durum gelmediyse eşleşme geçersiz (sunum bitti veya telefon çıkarıldı)
      setTimeout(() => { if (!gotState && !state) { socket.disconnect(); showPair(); } }, 2500);
    });
  }

  async function pairWith(body) {
    $('#r-err').textContent = '';
    $('#r-scan').disabled = true;
    $('#r-code-btn').disabled = true;
    message('🔗', 'Eşleştiriliyor…');
    const res = await fetch('/api/remote/pair', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    }).catch(() => null);
    if (!res || !res.ok) {
      const data = res ? await res.json().catch(() => ({})) : {};
      showPair(null, data.error || 'Bağlantı kurulamadı. İnternetinizi kontrol edip tekrar deneyin.');
      return;
    }
    $('#r-code').value = '';
    if (navigator.vibrate) navigator.vibrate([20, 40, 20]);
    connect();
  }

  // --- 6 haneli kod ---
  const codeInput = $('#r-code');
  codeInput.addEventListener('input', () => {
    const d = codeInput.value.replace(/\D/g, '').slice(0, 6);
    codeInput.value = d.length > 3 ? d.slice(0, 3) + ' ' + d.slice(3) : d;
    $('#r-err').textContent = '';
    if (d.length === 6) pairWith({ pin: d });
  });
  $('#r-code-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const d = codeInput.value.replace(/\D/g, '');
    if (d.length !== 6) { $('#r-err').textContent = 'Kod 6 haneli olmalı.'; return; }
    pairWith({ pin: d });
  });

  // --- Uygulama içi QR okuyucu (BarcodeDetector varsa o, yoksa jsQR) ---
  let stream = null;
  let scanning = false;
  let jsQRLoading = null;
  function loadJsQR() {
    if (window.jsQR) return Promise.resolve(window.jsQR);
    jsQRLoading = jsQRLoading || new Promise((resolve, reject) => {
      const sc = document.createElement('script');
      sc.src = '/vendor/jsqr/jsQR.js';
      sc.onload = () => resolve(window.jsQR);
      sc.onerror = () => reject(new Error('QR okuyucu yüklenemedi.'));
      document.head.append(sc);
    });
    return jsQRLoading;
  }

  // QR'daki bağlantı bu sitenin /kumanda#<token> adresi olmalı
  function tokenFromQr(text) {
    try {
      const u = new URL(text, location.href);
      const t = u.hash.slice(1);
      if (u.origin === location.origin && u.pathname === '/kumanda' && /^[0-9a-f]{32}$/.test(t)) return t;
    } catch { /* yok say */ }
    return null;
  }

  function stopScan() {
    scanning = false;
    if (stream) { stream.getTracks().forEach((t) => t.stop()); stream = null; }
    const v = $('#r-video');
    v.srcObject = null;
    $('#r-scanner').classList.add('hidden');
  }

  async function startScan() {
    $('#r-err').textContent = '';
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      $('#r-err').textContent = 'Bu tarayıcı kamerayı açamıyor. Kodu elle girin.';
      return;
    }
    try {
      stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' } }, audio: false });
    } catch {
      $('#r-err').textContent = 'Kameraya izin verilmedi. Ayarlardan kamera iznini açın ya da kodu elle girin.';
      return;
    }
    const video = $('#r-video');
    video.srcObject = stream;
    $('#r-scanner').classList.remove('hidden');
    $('#r-scan-tip').textContent = 'QR kodu çerçevenin içine getirin';
    await video.play().catch(() => {});
    scanning = true;

    let detect;
    if ('BarcodeDetector' in window) {
      try {
        const formats = await window.BarcodeDetector.getSupportedFormats();
        if (formats.includes('qr_code')) {
          const bd = new window.BarcodeDetector({ formats: ['qr_code'] });
          detect = async () => { const r = await bd.detect(video); return r[0] && r[0].rawValue; };
        }
      } catch { /* jsQR'a düş */ }
    }
    if (!detect) {
      let jsQR;
      try { jsQR = await loadJsQR(); } catch (err) { stopScan(); $('#r-err').textContent = err.message; return; }
      const canvas = document.createElement('canvas');
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      detect = async () => {
        const w = video.videoWidth;
        const h = video.videoHeight;
        if (!w || !h) return null;
        const scale = Math.min(1, 640 / Math.max(w, h));
        canvas.width = Math.round(w * scale);
        canvas.height = Math.round(h * scale);
        ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
        const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
        const r = jsQR(img.data, img.width, img.height, { inversionAttempts: 'dontInvert' });
        return r && r.data;
      };
    }

    const loop = async () => {
      if (!scanning) return;
      let text = null;
      try { text = await detect(); } catch { /* sonraki kare */ }
      if (text) {
        const token = tokenFromQr(text);
        if (token) { stopScan(); pairWith({ token }); return; }
        $('#r-scan-tip').textContent = 'Bu QR, Slides telefon QR\'ı değil. Sunum ekranındaki 📱 Telefon QR\'ını okutun.';
      }
      setTimeout(loop, 180);
    };
    loop();
  }
  $('#r-scan').addEventListener('click', startScan);
  $('#r-scan-close').addEventListener('click', stopScan);

  // --- Ana ekrana ekle ipucu ---
  let installEvent = null;
  const standalone = () => window.matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
  const isIOS = /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  function updateInstallHint() {
    const box = $('#r-install');
    if (standalone()) { box.classList.add('hidden'); return; }
    if (installEvent) {
      box.replaceChildren(document.createTextNode('Slides\'ı uygulama olarak yükleyin, her derste tek dokunuşla açın.'), document.createElement('br'));
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = '📲 Uygulamayı yükle';
      b.addEventListener('click', async () => { installEvent.prompt(); await installEvent.userChoice.catch(() => {}); installEvent = null; updateInstallHint(); });
      box.append(b);
      box.classList.remove('hidden');
    } else if (isIOS) {
      box.textContent = 'İpucu: Safari\'de Paylaş ⬆️ → "Ana Ekrana Ekle" ile Slides\'ı uygulama olarak ekleyin. Uygulamada bir kez QR okutmanız yeterli.';
      box.classList.remove('hidden');
    } else {
      box.classList.add('hidden');
    }
  }
  window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); installEvent = e; updateInstallHint(); });
  window.addEventListener('appinstalled', () => { installEvent = null; updateInstallHint(); });

  if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});

  // --- Başlangıç ---
  async function start() {
    // Telefonun kamerasıyla okutulan QR bu adresi #<token> ile açar
    const token = location.hash.slice(1);
    if (token) {
      history.replaceState(null, '', location.pathname); // tek kullanımlık bağlantı adres çubuğunda kalmasın
      return pairWith({ token });
    }
    const me = await fetch('/api/remote/me').then((r) => r.json()).catch(() => ({ paired: false }));
    if (me.paired) connect(); else showPair();
  }
  start();
})();
