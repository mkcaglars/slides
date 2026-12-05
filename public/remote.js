(function () {
  // Öğretmenin telefonu: sunum ekranındaki QR ile eşleşir, notları gösterir, slaytları ilerletir.
  const $ = (s) => document.querySelector(s);
  let socket = null;
  let state = null;
  let wakeLock = null;

  function message(icon, title, text) {
    $('#r-main').classList.add('hidden');
    $('#r-msg').classList.remove('hidden');
    $('#r-msg-icon').textContent = icon;
    $('#r-msg-title').textContent = title;
    $('#r-msg-text').textContent = text || '';
  }

  // --- Yazı boyutu (telefonda hatırlanır) ---
  let size = 20;
  try { size = Number(localStorage.getItem('remoteNoteSize')) || 20; } catch { /* yok say */ }
  function applySize() {
    size = Math.min(40, Math.max(14, size));
    document.documentElement.style.setProperty('--note-size', size + 'px');
    try { localStorage.setItem('remoteNoteSize', String(size)); } catch { /* yok say */ }
  }
  applySize();
  $('#r-smaller').addEventListener('click', () => { size -= 2; applySize(); });
  $('#r-bigger').addEventListener('click', () => { size += 2; applySize(); });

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
    try { if ('wakeLock' in navigator && !wakeLock) { wakeLock = await navigator.wakeLock.request('screen'); wakeLock.addEventListener('release', () => { wakeLock = null; }); } } catch { /* yok say */ }
  }
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && state) keepAwake(); });

  function setImg(img, url) { if (url && img.getAttribute('src') !== url) img.src = url; }

  function render(s) {
    const changed = !state || state.current !== s.current;
    state = s;
    $('#r-msg').classList.add('hidden');
    $('#r-main').classList.remove('hidden');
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
    keepAwake();
  }

  function send(event, payload) {
    if (!socket || !state) return;
    if (navigator.vibrate) navigator.vibrate(12);
    socket.emit(event, payload, (res) => {
      if (res && !res.ok) message('⚠️', 'Bağlantı kesildi', res.error || 'Telefon bu sunuma bağlı değil.');
    });
  }
  const go = (d) => { if (state) send('remote:goto', { n: state.current + d }); };
  $('#r-prev').addEventListener('click', () => go(-1));
  $('#r-nextbtn').addEventListener('click', () => go(1));
  $('#r-blackbtn').addEventListener('click', () => { if (state) send('remote:black', { on: !state.black }); });
  // Telefona bağlı klavye/kumanda tuşları da çalışsın
  document.addEventListener('keydown', (e) => {
    if (['ArrowRight', 'PageDown', ' '].includes(e.key)) { go(1); e.preventDefault(); }
    else if (['ArrowLeft', 'PageUp'].includes(e.key)) { go(-1); e.preventDefault(); }
  });

  function connect() {
    socket = io();
    let gotState = false;
    socket.on('remote:state', (s) => { gotState = true; $('#r-banner').classList.add('hidden'); render(s); });
    socket.on('remote:ended', (d) => {
      state = null;
      socket.disconnect();
      if (d && d.reason === 'unpaired') message('🔌', 'Telefon çıkarıldı', 'Yeniden bağlanmak için sunum ekranından yeni bir QR açıp okutun.');
      else message('🏁', 'Sunum sona erdi', 'Yeni bir sunumda telefonu kullanmak için sunum ekranındaki QR kodu okutun.');
    });
    socket.on('disconnect', () => { if (state) $('#r-banner').classList.remove('hidden'); });
    socket.on('connect', () => {
      // Bağlandı ama durum gelmediyse çerez geçersiz (sunum bitti veya telefon çıkarıldı)
      setTimeout(() => {
        if (!gotState && !state) {
          socket.disconnect();
          message('📷', 'QR kodu okutun', 'Sunum ekranında "📱 Telefon" düğmesine basıp çıkan QR kodu bu telefonla okutun.');
        }
      }, 2500);
    });
  }

  async function start() {
    const token = location.hash.slice(1);
    if (token) {
      history.replaceState(null, '', location.pathname); // tek kullanımlık bağlantı adres çubuğunda kalmasın
      message('🔗', 'Eşleştiriliyor…');
      const res = await fetch('/api/remote/pair', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token }),
      }).catch(() => null);
      if (!res || !res.ok) {
        const data = res ? await res.json().catch(() => ({})) : {};
        message('⚠️', 'Eşleştirilemedi', data.error || 'Bağlantı kurulamadı. Tekrar deneyin.');
        return;
      }
    } else {
      const me = await fetch('/api/remote/me').then((r) => r.json()).catch(() => ({ paired: false }));
      if (!me.paired) {
        message('📷', 'QR kodu okutun', 'Sunum ekranında "📱 Telefon" düğmesine basıp çıkan QR kodu bu telefonla okutun.');
        return;
      }
    }
    connect();
  }

  start();
})();
