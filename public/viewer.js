(function () {
  // İzleyici sayfası: sadece izler; slayt değiştirme, ileri/geri gibi hiçbir kontrol yoktur.
  const $ = (s) => document.querySelector(s);
  const params = new URLSearchParams(location.search);

  const socket = io({ autoConnect: true });
  let joinedCode = null;
  let wantCode = (params.get('kod') || params.get('code') || '').replace(/\D/g, '');
  let loadToken = 0;
  let lastUrl = null;
  let lastState = null;

  // Tarayıcıya özel kimlik: sayfa yenilense de "Bitirdim" sırası korunur, tekrar sayılmaz
  let vid = '';
  try { vid = localStorage.getItem('slideVid') || ''; } catch { /* yok say */ }
  if (!/^[a-z0-9]{16}$/.test(vid)) {
    vid = Array.from(crypto.getRandomValues(new Uint8Array(8)), (b) => b.toString(16).padStart(2, '0')).join('');
    try { localStorage.setItem('slideVid', vid); } catch { /* yok say */ }
  }

  function show(id) {
    $('#s-join').classList.toggle('hidden', id !== 's-join');
    $('#s-view').classList.toggle('hidden', id !== 's-view');
  }

  function setUrlCode(code) {
    const p = new URLSearchParams(location.search);
    if (code) p.set('kod', code); else { p.delete('kod'); p.delete('code'); }
    const q = p.toString();
    history.replaceState(null, '', location.pathname + (q ? '?' + q : ''));
  }

  function overlay(html) {
    const o = $('#overlay');
    if (!html) { o.classList.add('hidden'); o.replaceChildren(); return; }
    o.innerHTML = html;
    o.classList.remove('hidden');
  }

  // Yeni slaytı önce arka planda yükle, sonra göster (titreme olmasın)
  function render(state) {
    $('#v-title').textContent = state.title;
    $('#v-count').textContent = `${state.current + 1} / ${state.total}`;
    document.title = `${state.title} · Sunum`;
    $('#blackout').classList.toggle('hidden', !state.black);
    lastState = state;
    renderFinish();
    if (state.url === lastUrl) return;
    const token = ++loadToken;
    const img = new Image();
    img.onload = () => {
      if (token !== loadToken) return;
      $('#slide').src = state.url;
      lastUrl = state.url;
    };
    img.onerror = () => {
      if (token === loadToken) setTimeout(() => { if (token === loadToken) img.src = state.url + '&r=' + Date.now(); }, 1500);
    };
    img.src = state.url;
  }

  function join(code) {
    code = String(code || '').replace(/\D/g, '');
    if (code.length !== 6) {
      $('#join-error').textContent = 'Kod 6 haneli olmalı.';
      return;
    }
    $('#join-btn').disabled = true;
    socket.emit('viewer:join', { code, vid }, (res) => {
      $('#join-btn').disabled = false;
      if (!res || !res.ok) {
        if (joinedCode) { ended('Sunum sona erdi.'); return; }
        $('#join-error').textContent = (res && res.error) || 'Katılınamadı.';
        show('s-join');
        setUrlCode(null);
        return;
      }
      joinedCode = code;
      wantCode = code;
      try { sessionStorage.setItem('slideCode', code); } catch { /* yok say */ }
      setUrlCode(code);
      $('#join-error').textContent = '';
      overlay(null);
      show('s-view');
      myRank = res.rank || 0;
      mySlide = res.state.current;
      render(res.state);
      wakeBar();
    });
  }

  // --- "Bitirdim" ---------------------------------------------------------
  // İlk basan 15 sn'lik geri sayımı başlatır; sonra basanlar süreyi değiştiremez, sadece sayıyı artırır.
  let myRank = 0;
  let mySlide = -1;
  let endAt = null;
  let tick = null;
  let lastCount = 0;
  let sending = false;

  function stopTick() { clearInterval(tick); tick = null; }

  function drawTimer() {
    const f = lastState && lastState.finish;
    if (!f || endAt == null) return;
    const left = Math.max(0, endAt - Date.now());
    const sec = Math.ceil(left / 1000);
    const timer = $('#finish-timer');
    const hasNext = lastState.current + 1 < lastState.total;
    $('#finish-sec').textContent = left > 0 ? String(sec) : (hasNext ? 'Slayt değişiyor…' : 'Süre doldu');
    $('#finish-fill').style.transform = `scaleX(${f.duration ? left / f.duration : 0})`;
    timer.classList.toggle('urgent', left > 0 && sec <= 5);
    timer.classList.toggle('over', left <= 0);
    if (left <= 0) stopTick();
  }

  function renderFinish() {
    const st = lastState;
    const f = st && st.finish;
    const on = !!(f && f.on && !st.black && joinedCode);
    document.body.classList.toggle('finish-on', on);
    $('#finish').classList.toggle('hidden', !on);
    if (!on) { stopTick(); endAt = null; lastCount = 0; return; }
    if (mySlide !== st.current) { myRank = 0; mySlide = st.current; }

    const badge = $('#finish-count');
    badge.classList.toggle('hidden', !f.count);
    badge.textContent = f.count || '';
    if (f.count > lastCount) { badge.classList.remove('pop'); void badge.offsetWidth; badge.classList.add('pop'); }
    lastCount = f.count;

    const btn = $('#finish-btn');
    const over = f.remaining === 0;
    btn.classList.toggle('done', !!myRank);
    btn.classList.toggle('closed', !myRank && over);
    btn.setAttribute('aria-disabled', String(!!myRank || over));
    $('#finish-label').textContent = myRank ? `✓ Bitirdin · ${myRank}.` : over ? 'Süre doldu' : '✋ Bitirdim';

    if (f.remaining == null) { stopTick(); endAt = null; $('#finish-timer').classList.add('hidden'); return; }
    const target = Date.now() + f.remaining;
    // Aynı turda sunucudan gelen her durumda saati oynatma (yarım saniyeden az fark yok sayılır)
    if (endAt == null || Math.abs(endAt - target) > 500) endAt = target;
    $('#finish-timer').classList.remove('hidden');
    drawTimer();
    if (!tick && endAt > Date.now()) tick = setInterval(drawTimer, 200);
  }

  $('#finish-btn').addEventListener('click', () => {
    const st = lastState;
    if (!st || myRank || sending || (st.finish && st.finish.remaining === 0)) return;
    sending = true;
    socket.emit('viewer:done', {}, (res) => {
      sending = false;
      if (!res || !res.ok) return;
      myRank = res.rank;
      mySlide = res.slide;
      if (navigator.vibrate) navigator.vibrate(30);
      renderFinish();
    });
  });

  function ended(msg) {
    joinedCode = null;
    lastState = null;
    renderFinish();
    wantCode = '';
    lastUrl = null;
    try { sessionStorage.removeItem('slideCode'); } catch { /* yok say */ }
    setUrlCode(null);
    overlay(`<h2 style="margin:0">${msg}</h2><p style="margin:0;color:#cbd5e1">İzlediğiniz için teşekkürler.</p>
      <button class="btn primary" id="again">Başka bir sunuma katıl</button>`);
    $('#again').addEventListener('click', leave);
  }

  function leave() {
    socket.emit('viewer:leave');
    joinedCode = null;
    lastState = null;
    renderFinish();
    wantCode = '';
    lastUrl = null;
    try { sessionStorage.removeItem('slideCode'); } catch { /* yok say */ }
    setUrlCode(null);
    overlay(null);
    $('#slide').removeAttribute('src');
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
    $('#code').value = '';
    show('s-join');
    $('#code').focus();
  }

  socket.on('connect', () => {
    // İlk açılış veya bağlantı koptuktan sonra kaldığı sunuma yeniden bağlan
    const code = joinedCode || wantCode;
    if (code) join(code);
  });

  socket.on('disconnect', () => {
    if (joinedCode) overlay('<div class="spinner"></div><div>Bağlantı koptu, yeniden bağlanılıyor…</div>');
  });

  socket.on('state', (state) => { if (state.code === joinedCode) render(state); });
  socket.on('ended', (d) => ended(d && d.reason === 'idle' ? 'Sunum uzun süre işlem görmediği için kapandı.' : 'Sunum sona erdi.'));

  // --- Form ---
  const input = $('#code');
  input.addEventListener('input', () => {
    const digits = input.value.replace(/\D/g, '').slice(0, 6);
    input.value = digits.length > 3 ? digits.slice(0, 3) + ' ' + digits.slice(3) : digits;
    $('#join-error').textContent = '';
  });
  $('#join-form').addEventListener('submit', (e) => {
    e.preventDefault();
    join(input.value);
  });

  // --- Üst çubuk birkaç saniye sonra gizlenir, dokununca/hareket edince geri gelir ---
  let barTimer;
  function wakeBar() {
    $('#bar').classList.remove('faded');
    clearTimeout(barTimer);
    barTimer = setTimeout(() => $('#bar').classList.add('faded'), 3000);
  }
  ['mousemove', 'touchstart', 'click'].forEach((ev) => document.addEventListener(ev, () => { if (joinedCode) wakeBar(); }, { passive: true }));

  const canFullscreen = !!document.documentElement.requestFullscreen;
  if (!canFullscreen) $('#v-full').classList.add('hidden');
  $('#v-full').addEventListener('click', () => {
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
    else document.documentElement.requestFullscreen().catch(() => {});
  });
  $('#v-leave').addEventListener('click', leave);
  $('#slide').addEventListener('contextmenu', (e) => e.preventDefault());

  // Bağlantıdaki ?kod= ya da sayfa yenilenmeden önceki kod
  if (!wantCode) { try { wantCode = sessionStorage.getItem('slideCode') || ''; } catch { /* yok say */ } }
  if (wantCode) input.value = wantCode.slice(0, 3) + ' ' + wantCode.slice(3);
})();
