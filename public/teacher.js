// Öğretmen paneli: PDF yükleme, sunum başlatma ve sunumu yönetme.
const $ = (s) => document.querySelector(s);

function el(tag, attrs, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') node.className = v;
    else if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
    else node.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat()) {
    if (c == null || c === false) continue;
    node.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return node;
}

let toastTimer;
function toast(msg) {
  let t = $('.toast');
  if (!t) { t = el('div', { class: 'toast' }); document.body.append(t); }
  t.textContent = msg;
  t.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.add('hidden'), 3500);
}

const fmtCode = (c) => `${c.slice(0, 3)} ${c.slice(3)}`;
const slideUrl = (deckId, n) => `/api/decks/${deckId}/slides/${n}`;
const joinHost = () => location.host;

let socket = null;
let state = { decks: [], sessions: [] };
let presenting = null; // canlı sunumun kodu
try { presenting = sessionStorage.getItem('presenting'); } catch { /* yok say */ }

function call(event, payload) {
  return new Promise((resolve) => {
    socket.emit(event, payload, (res) => {
      if (!res || !res.ok) toast((res && res.error) || 'İşlem başarısız.');
      resolve(res || { ok: false });
    });
  });
}

// ===================================================================== giriş

function showView(id) {
  for (const v of ['v-login', 'v-library', 'v-present']) $('#' + v).classList.toggle('hidden', v !== id);
  document.body.classList.toggle('presenting', id === 'v-present');
  $('#back').classList.toggle('hidden', id !== 'v-present');
  $('#logout').classList.toggle('hidden', id === 'v-login');
}

function connect() {
  if (socket) socket.disconnect();
  socket = io({ forceNew: true });
  socket.on('connect', () => { $('#conn').textContent = 'Bağlı'; });
  socket.on('disconnect', () => { $('#conn').textContent = 'Bağlantı koptu…'; });
  socket.on('teacher:state', (s) => {
    state = s;
    renderLibrary();
    if (presenting) {
      if (state.sessions.some((x) => x.code === presenting)) renderPresenter();
      else { toast('Sunum sona erdi.'); stopPresenting(); }
    } else if ($('#v-login').classList.contains('hidden') === false) {
      showView('v-library');
    }
  });
}

async function boot() {
  const me = await fetch('/api/me').then((r) => r.json()).catch(() => ({ teacher: false }));
  if (me.teacher) {
    $('#who').textContent = me.name || '';
    showView(presenting ? 'v-present' : 'v-library');
    connect();
  } else {
    showView('v-login');
    $('#conn').textContent = '';
    $('#portal-login').classList.toggle('hidden', !me.portal);
    if (me.portal) $('#portal-link').href = me.portal;
    $('#login-form').classList.toggle('hidden', !me.passwordLogin);
    $('#no-login').classList.toggle('hidden', !!(me.portal || me.passwordLogin));
    if (me.passwordLogin && !me.portal) $('#password').focus();
  }
}

$('#login-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  $('#login-error').textContent = '';
  const res = await fetch('/api/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ password: $('#password').value }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) { $('#login-error').textContent = data.error || 'Giriş başarısız.'; return; }
  $('#password').value = '';
  location.reload(); // adı ve sunumları yeniden yükle
});

$('#logout').addEventListener('click', async () => {
  await fetch('/api/logout', { method: 'POST' });
  try { sessionStorage.removeItem('presenting'); } catch { /* yok say */ }
  location.reload();
});

// ===================================================================== kütüphane

function renderLibrary() {
  const live = $('#live-list');
  live.replaceChildren(...state.sessions.map((s) => el('div', { class: 'live-card' },
    el('div', {},
      el('div', { style: 'font-weight:800' }, s.title),
      el('div', { class: 'muted' }, `Slayt ${s.current + 1}/${s.total} · ${s.viewers} izleyici`)),
    el('div', { class: 'code-big' }, fmtCode(s.code)),
    el('div', { class: 'row' },
      el('button', { class: 'btn primary', onclick: () => startPresenting(s.code) }, 'Sunuma dön ▶'),
      el('button', { class: 'btn red', onclick: () => endSession(s.code) }, 'Bitir')))));
  $('#live-panel').classList.toggle('hidden', state.sessions.length === 0);

  const liveDecks = new Set(state.sessions.map((s) => s.deckId));
  const list = $('#deck-list');
  if (!state.decks.length) {
    list.replaceChildren(el('p', { class: 'muted', style: 'margin:0' }, 'Henüz sunum yok. Yukarıdaki alana bir PDF bırakın.'));
    return;
  }
  list.replaceChildren(el('table', {},
    el('thead', {}, el('tr', {}, el('th', {}, ''), el('th', {}, 'Sunum'), el('th', {}, 'Slayt'), el('th', {}, 'Yüklenme'), el('th', {}, ''))),
    el('tbody', {}, state.decks.map((d) => el('tr', {},
      el('td', {}, d.ready ? el('img', { class: 'deck-thumb', src: slideUrl(d.id, 0), loading: 'lazy', alt: '' }) : null),
      el('td', {}, el('strong', {}, d.title), ' ',
        liveDecks.has(d.id) ? el('span', { class: 'badge live' }, 'CANLI') : null,
        d.ready ? null : d.id === uploadingDeckId ? el('span', { class: 'badge' }, 'Yükleniyor…') : el('span', { class: 'badge warn' }, 'Yükleme tamamlanmadı')),
      el('td', {}, d.pageCount),
      el('td', { class: 'muted' }, new Date(d.createdAt).toLocaleDateString('tr-TR')),
      el('td', {}, el('div', { class: 'row', style: 'justify-content:flex-end;flex-wrap:nowrap' },
        d.ready && !liveDecks.has(d.id) ? el('button', { class: 'btn green small', onclick: () => startDeck(d) }, '▶ Başlat') : null,
        d.ready ? el('button', { class: 'btn ghost small', onclick: () => openNotes(d), title: 'Konuşmacı notları' }, d.noteCount ? `Notlar (${d.noteCount})` : 'Notlar') : null,
        el('button', { class: 'btn ghost small', onclick: () => renameDeck(d) }, 'Adını değiştir'),
        el('button', { class: 'btn ghost small', disabled: liveDecks.has(d.id), onclick: () => deleteDeck(d) }, 'Sil'))))))));
}

async function startDeck(deck) {
  const res = await call('teacher:start', { deckId: deck.id });
  if (res.ok) {
    startPresenting(res.code);
    openJoinScreen();
  }
}

async function renameDeck(deck) {
  const title = prompt('Sunumun yeni adı:', deck.title);
  if (title && title.trim() && title.trim() !== deck.title) await call('teacher:rename', { id: deck.id, title });
}

async function deleteDeck(deck) {
  if (confirm(`"${deck.title}" silinsin mi? Bu geri alınamaz.`)) {
    const res = await call('teacher:deleteDeck', { id: deck.id });
    if (res.ok) toast('Sunum silindi.');
  }
}

async function endSession(code) {
  if (!confirm('Sunum bitirilsin mi? İzleyicilerin ekranında "Sunum sona erdi" yazacak.')) return;
  await call('teacher:end', { code });
}

// ===================================================================== PDF yükleme

let pdfjs = null;
async function loadPdfJs() {
  if (!pdfjs) {
    pdfjs = await import('/vendor/pdfjs/pdf.min.mjs');
    pdfjs.GlobalWorkerOptions.workerSrc = '/vendor/pdfjs/pdf.worker.min.mjs';
  }
  return pdfjs;
}

const LONG_SIDE = 1920; // slayt resimlerinin uzun kenarı (piksel)

function canvasToBlob(canvas) {
  return new Promise((resolve) => {
    canvas.toBlob((b) => {
      // Safari WebP üretemez; o zaman JPEG kullan
      if (b && b.type === 'image/webp') resolve(b);
      else canvas.toBlob(resolve, 'image/jpeg', 0.9);
    }, 'image/webp', 0.88);
  });
}

async function putWithRetry(url, blob) {
  for (let attempt = 1; ; attempt++) {
    try {
      const res = await fetch(url, { method: 'PUT', headers: { 'Content-Type': blob.type }, body: blob });
      if (res.ok) return;
      const data = await res.json().catch(() => ({}));
      if (res.status < 500 || attempt >= 3) throw new Error(data.error || `Yükleme hatası (${res.status})`);
    } catch (err) {
      if (attempt >= 3) throw err;
    }
    await new Promise((r) => setTimeout(r, 1000 * attempt));
  }
}

// --- Yükleme ekranı: idle → busy → done | error, PowerPoint dosyası için rehber ---
const up = {
  root: $('#uploader'), drop: $('#dropzone'), file: $('#file'),
  name: $('#up-name'), status: $('#up-status'), bar: $('#up-bar'), fill: $('#up-fill'),
  step: $('#up-step'), pct: $('#up-pct'), thumb: $('#up-thumb'),
};
let uploading = false;
let uploadingDeckId = null;
let cancelRequested = false;
let lastDeckId = null;
let thumbUrl = null;

const isPdf = (f) => /\.pdf$/i.test(f.name) || f.type === 'application/pdf';
const isSlides = (f) => /\.(pptx?|ppsx?|potx?|key|odp)$/i.test(f.name) || /presentation|powerpoint/i.test(f.type);
const fmtSize = (b) => (b > 1048576 ? `${(b / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(b / 1024))} KB`);

function setUpState(st) { up.root.dataset.state = st; }
function setProgress(ratio, step) {
  const p = Math.round(ratio * 100);
  up.fill.style.width = `${p}%`;
  up.bar.setAttribute('aria-valuenow', String(p));
  up.pct.textContent = `%${p}`;
  if (step != null) up.step.textContent = step;
}
function setThumb(blob) {
  if (thumbUrl) URL.revokeObjectURL(thumbUrl);
  thumbUrl = blob ? URL.createObjectURL(blob) : null;
  if (thumbUrl) up.thumb.src = thumbUrl; else up.thumb.removeAttribute('src');
  up.root.classList.toggle('has-thumb', !!thumbUrl);
}
function resetUploader() {
  setThumb(null);
  setProgress(0, '');
  setUpState('idle');
}

// PDF slaytlar için, aynı sunumun PPTX'i (isteğe bağlı) konuşmacı notları için kullanılır
let pendingNotes = null;
function handleFiles(list) {
  const files = [...(list || [])];
  if (!files.length || uploading) return;
  const pdf = files.find(isPdf);
  const pptx = files.find((f) => /\.pptx$/i.test(f.name));
  if (pptx) pendingNotes = pptx;
  if (pdf) return uploadPdf(pdf);
  const slides = files.find(isSlides);
  if (slides) {
    $('#up-guide-file').textContent = `"${slides.name}" bir sunum dosyası. Sunum ekranı PDF ile çalışır.`;
    $('#up-guide-notes').classList.toggle('hidden', !pendingNotes);
    setUpState('guide');
    return;
  }
  toast('Lütfen PDF dosyası seçin.');
}

async function uploadPdf(file) {
  uploading = true;
  cancelRequested = false;
  lastDeckId = null;
  setThumb(null);
  setUpState('busy');
  up.name.textContent = file.name;
  up.status.textContent = `${fmtSize(file.size)} · PDF açılıyor…`;
  setProgress(0, 'Hazırlanıyor');
  let task = null;
  let deck = null;
  try {
    const lib = await loadPdfJs();
    task = lib.getDocument({ data: await file.arrayBuffer() });
    const pdf = await task.promise;
    const first = (await pdf.getPage(1)).getViewport({ scale: 1 });
    const title = file.name.replace(/\.pdf$/i, '').replace(/[_]+/g, ' ').trim() || 'Sunum';
    up.status.textContent = `${fmtSize(file.size)} · ${pdf.numPages} slayt`;
    const res = await fetch('/api/decks', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title, pageCount: pdf.numPages, width: first.width, height: first.height }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Sunum oluşturulamadı.');
    deck = data.deck;
    uploadingDeckId = deck.id;
    renderLibrary();

    const canvas = document.createElement('canvas');
    for (let i = 1; i <= pdf.numPages; i++) {
      if (cancelRequested) throw new Error('İptal edildi.');
      setProgress((i - 1) / pdf.numPages, `Slayt ${i} / ${pdf.numPages}`);
      const page = await pdf.getPage(i);
      const base = page.getViewport({ scale: 1 });
      const viewport = page.getViewport({ scale: LONG_SIDE / Math.max(base.width, base.height) });
      canvas.width = Math.round(viewport.width);
      canvas.height = Math.round(viewport.height);
      await page.render({ canvas, viewport, background: '#ffffff' }).promise;
      const blob = await canvasToBlob(canvas);
      if (i === 1 || i % 3 === 0) setThumb(blob); // ilerlerken önizleme
      await putWithRetry(`/api/decks/${deck.id}/slides/${i - 1}`, blob);
      page.cleanup();
    }
    if (cancelRequested) throw new Error('İptal edildi.');
    setProgress(1, 'Tamamlanıyor');
    const fin = await fetch(`/api/decks/${deck.id}/finish`, { method: 'POST' });
    if (!fin.ok) throw new Error((await fin.json().catch(() => ({}))).error || 'Yükleme tamamlanamadı.');
    lastDeckId = deck.id;
    let noteMsg = '';
    if (pendingNotes) {
      const f = pendingNotes;
      pendingNotes = null;
      up.step.textContent = 'Notlar okunuyor';
      try {
        const r = await readPptxNotes(f);
        await saveNotes(deck.id, r.notes.slice(0, deck.pageCount));
        noteMsg = ` · ${r.notes.slice(0, deck.pageCount).filter((x) => x.trim()).length} slaytta not`;
        if (r.notes.length !== deck.pageCount) toast(`Dikkat: PDF ${deck.pageCount} sayfa, PPTX ${r.notes.length} slayt. Notlar sırayla eşleştirildi; "Notlar"dan kontrol edin.`);
      } catch (err) {
        toast('Notlar okunamadı: ' + (err.message || err));
      }
    }
    up.status.textContent = `${deck.pageCount} slayt yüklendi${noteMsg} · sunmaya hazır`;
    setProgress(1, 'Yüklendi');
    setUpState('done');
  } catch (err) {
    if (!cancelRequested) console.error(err);
    if (deck && socket) call('teacher:deleteDeck', { id: deck.id }).catch(() => {}); // yarım kalanı temizle
    if (cancelRequested) { resetUploader(); toast('Yükleme iptal edildi.'); }
    else {
      up.status.textContent = 'Yükleme başarısız: ' + (err.message || err);
      setUpState('error');
    }
  } finally {
    if (task) task.destroy();
    uploading = false;
    uploadingDeckId = null;
    pendingNotes = null;
    renderLibrary();
    up.file.value = '';
  }
}

const pickFile = () => { if (!uploading) up.file.click(); };
up.file.addEventListener('change', (e) => handleFiles(e.target.files));
up.drop.addEventListener('click', pickFile);
up.drop.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pickFile(); } });
$('#up-cancel').addEventListener('click', () => { cancelRequested = true; up.status.textContent = 'İptal ediliyor…'; });
$('#up-again').addEventListener('click', () => { resetUploader(); pickFile(); });
$('#up-start').addEventListener('click', () => {
  const deck = state.decks.find((d) => d.id === lastDeckId);
  if (deck) { resetUploader(); startDeck(deck); }
});
$('#up-pick-pdf').addEventListener('click', () => { resetUploader(); pickFile(); });
$('#up-guide-close').addEventListener('click', () => { pendingNotes = null; resetUploader(); });

// Dosya sayfanın herhangi bir yerine sürüklenince alan vurgulanır; dışarı bırakılırsa tarayıcı PDF'i açmaz
let dragDepth = 0;
const hasFiles = (e) => [...(e.dataTransfer?.types || [])].includes('Files');
window.addEventListener('dragenter', (e) => { if (hasFiles(e)) { dragDepth++; up.root.classList.add('drag-page'); } });
window.addEventListener('dragleave', (e) => { if (hasFiles(e) && --dragDepth <= 0) { dragDepth = 0; up.root.classList.remove('drag-page', 'drag-over'); } });
window.addEventListener('dragover', (e) => { if (hasFiles(e)) e.preventDefault(); });
window.addEventListener('drop', (e) => {
  if (!hasFiles(e)) return;
  e.preventDefault();
  dragDepth = 0;
  up.root.classList.remove('drag-page', 'drag-over');
  const libraryOpen = !$('#v-library').classList.contains('hidden');
  if (libraryOpen && (up.root.dataset.state === 'idle' || up.root.dataset.state === 'guide' || e.target.closest('#uploader'))) {
    handleFiles(e.dataTransfer.files);
  }
});
up.drop.addEventListener('dragover', () => up.root.classList.add('drag-over'));
up.drop.addEventListener('dragleave', (e) => { if (!up.drop.contains(e.relatedTarget)) up.root.classList.remove('drag-over'); });

// ===================================================================== sunum

let thumbsDeck = null;
const current = () => state.sessions.find((s) => s.code === presenting);

function startPresenting(code) {
  presenting = code;
  try { sessionStorage.setItem('presenting', code); } catch { /* yok say */ }
  thumbsDeck = null;
  showView('v-present');
  renderPresenter();
}

function stopPresenting() {
  presenting = null;
  try { sessionStorage.removeItem('presenting'); } catch { /* yok say */ }
  closeJoinScreen();
  closePair();
  if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
  showView('v-library');
}

function preload(url) { const i = new Image(); i.src = url; }

function renderPresenter() {
  const s = current();
  if (!s) return;
  const deck = state.decks.find((d) => d.id === s.deckId);
  if (!deck) return;
  $('#p-title').textContent = s.title;
  $('#p-counter').textContent = `${s.current + 1} / ${s.total}`;
  $('#p-code').textContent = fmtCode(s.code);
  $('#p-url').textContent = joinHost();
  const qr = `/api/qr/${s.code}`;
  if ($('#p-qr').getAttribute('src') !== qr) { $('#p-qr').src = qr; $('#js-qr').src = qr; }
  $('#p-viewers').textContent = s.viewers;
  $('#js-viewers').textContent = `${s.viewers} kişi katıldı`;
  $('#js-title').textContent = s.title;
  $('#js-url').textContent = joinHost();
  $('#js-code').textContent = fmtCode(s.code);
  const cur = slideUrl(deck.id, s.current);
  if ($('#p-current').getAttribute('src') !== cur) $('#p-current').src = cur;
  const hasNext = s.current + 1 < s.total;
  $('#p-nextimg').classList.toggle('hidden', !hasNext);
  if (hasNext && $('#p-nextimg').getAttribute('src') !== slideUrl(deck.id, s.current + 1)) $('#p-nextimg').src = slideUrl(deck.id, s.current + 1);
  $('#p-nextnote').textContent = hasNext ? '' : 'Son slayttasınız.';
  $('#p-prev').disabled = s.current === 0;
  $('#p-next').disabled = !hasNext;
  $('#p-black').classList.toggle('active', s.black);
  $('#p-black').textContent = s.black ? '⬛ Karartmayı kaldır' : '⬛ Ekranı karart';
  $('#p-black-note').classList.toggle('hidden', !s.black);
  renderFinish(s);
  const note = (s.note || '').trim();
  $('#p-note').classList.toggle('empty', !note);
  $('#p-note').textContent = note ? s.note : 'Bu slaytta not yok.';
  $('#p-phone-count').classList.toggle('hidden', !s.remotes);
  $('#p-phone-count').textContent = s.remotes || '';
  $('#pair-count').textContent = s.remotes ? `${s.remotes} telefon bağlı` : 'Bağlı telefon yok';
  if (s.remotes > lastRemotes && !$('#pair-modal').classList.contains('hidden')) { closePair(); toast('📱 Telefon bağlandı.'); }
  lastRemotes = s.remotes || 0;
  $('#p-stage').style.aspectRatio = `${deck.width} / ${deck.height}`;
  if (hasNext) preload(slideUrl(deck.id, s.current + 1));
  if (s.current > 0) preload(slideUrl(deck.id, s.current - 1));

  // Küçük resim şeridi (sunum başına bir kez kurulur)
  const thumbs = $('#p-thumbs');
  if (thumbsDeck !== deck.id) {
    thumbsDeck = deck.id;
    thumbs.replaceChildren(...Array.from({ length: deck.pageCount }, (_, i) => el('button', { 'data-n': i, onclick: () => go(i), title: `Slayt ${i + 1}` },
      el('img', { src: slideUrl(deck.id, i), loading: 'lazy', alt: '' }),
      el('span', {}, i + 1))));
  }
  const shown = new Set(s.shown || []);
  thumbs.querySelectorAll('button').forEach((b) => {
    const n = Number(b.dataset.n);
    b.classList.toggle('current', n === s.current);
    b.classList.toggle('seen', shown.has(n) && n !== s.current);
  });
  const cb = thumbs.querySelector('button.current');
  if (cb) cb.scrollIntoView({ block: 'nearest', inline: 'center' });
}

function go(n) {
  const s = current();
  if (!s || n < 0 || n >= s.total || n === s.current) return;
  // Öğretmen ekranı anında güncellensin; sunucu onayı ardından gelir
  s.current = n;
  s.shown = [...new Set([...(s.shown || []), n])];
  if (s.finish) s.finish = { ...s.finish, count: 0, remaining: null };
  renderPresenter();
  call('teacher:goto', { code: s.code, n });
}

function toggleBlack() {
  const s = current();
  if (!s) return;
  s.black = !s.black;
  renderPresenter();
  call('teacher:black', { code: s.code, on: s.black });
}

// --- "Bitirdim" geri sayımı: öğretmen ekranında (tam ekranda projeksiyonda) da görünür ---
let finEndAt = null;
let finTick = null;

function drawFinish() {
  const s = current();
  const f = s && s.finish;
  if (!f || finEndAt == null) return;
  const left = Math.max(0, finEndAt - Date.now());
  const sec = Math.ceil(left / 1000);
  const hasNext = s.current + 1 < s.total;
  $('#p-fin-sec').textContent = left > 0 ? String(sec) : (hasNext ? 'Slayt değişiyor…' : 'Süre doldu');
  $('#p-fin-fill').style.transform = `scaleX(${f.duration ? left / f.duration : 0})`;
  $('#p-fin').classList.toggle('urgent', left > 0 && sec <= 5);
  $('#p-fin').classList.toggle('over', left <= 0);
  if (left <= 0) { clearInterval(finTick); finTick = null; }
}

function renderFinish(s) {
  const f = s.finish || { on: false };
  $('#p-finish').classList.toggle('active', !!f.on);
  $('#p-finish').textContent = f.on ? '✋ Bitirdim ✓' : '✋ Bitirdim';
  const box = $('#p-fin');
  box.classList.toggle('hidden', !f.on || s.black);
  const running = f.on && f.remaining != null;
  box.classList.toggle('waiting', !running);
  $('#p-fin-count').textContent = f.count ? `✋ ${f.count} kişi bitirdi` : `✋ İlk bitiren bekleniyor · ${fmtSec(f.seconds || savedFinishSec())}`;
  const sel = $('#p-finish-sec');
  const secs = String(f.seconds || savedFinishSec());
  if (document.activeElement !== sel && sel.value !== secs) {
    if (![...sel.options].some((o) => o.value === secs)) sel.add(new Option(fmtSec(Number(secs)), secs));
    sel.value = secs;
  }
  if (!running) { clearInterval(finTick); finTick = null; finEndAt = null; return; }
  const target = Date.now() + f.remaining;
  if (finEndAt == null || Math.abs(finEndAt - target) > 500) finEndAt = target;
  drawFinish();
  if (!finTick && finEndAt > Date.now()) finTick = setInterval(drawFinish, 200);
}

const fmtSec = (n) => (n >= 60 && n % 30 === 0 ? `${String(n / 60).replace('.', ',')} dk` : `${n} sn`);
function savedFinishSec() {
  let v = 15;
  try { v = Number(localStorage.getItem('finishSec')) || 15; } catch { /* yok say */ }
  return v;
}

function toggleFinish() {
  const s = current();
  if (!s) return;
  const on = !(s.finish && s.finish.on);
  s.finish = { ...(s.finish || {}), on, count: 0, remaining: null };
  renderPresenter();
  const seconds = Number($('#p-finish-sec').value) || savedFinishSec();
  call('teacher:finish', { code: s.code, on, seconds });
  toast(on ? `✋ İzleyicilerde "Bitirdim" düğmesi açıldı. İlk basan ${fmtSec(seconds)} sayacı başlatır.` : '"Bitirdim" düğmesi kapatıldı.');
}

$('#p-finish').addEventListener('click', toggleFinish);
// --- Kumanda (clicker) tuşu: ses +/- tuşları varsayılan, istenirse başka bir tuş atanır ---
const VOLUME_KEYS = ['AudioVolumeUp', 'AudioVolumeDown', 'VolumeUp', 'VolumeDown'];
// Kumandanın karartma (boş ekran) düğmesi B / . / Tab gönderir: bu düğme Bitirdim'i açıp kapatır
const BLANK_KEYS = ['b', 'B', '.', 'Tab'];
const NAV_KEYS = ['ArrowRight', 'ArrowDown', 'PageDown', ' ', 'Enter', 'ArrowLeft', 'ArrowUp', 'PageUp', 'Backspace', 'Home', 'End', 'Escape', 'k', 'K', 'f', 'F'];
let learningKey = false;
let learnTimer = null;

function savedFinishKey() {
  try { return JSON.parse(localStorage.getItem('finishKey') || 'null'); } catch { return null; }
}
const keyName = (k) => ({ AudioVolumeUp: 'Ses +', AudioVolumeDown: 'Ses −', VolumeUp: 'Ses +', VolumeDown: 'Ses −', AudioVolumeMute: 'Sessiz', ' ': 'Boşluk' }[k] || k);

function isFinishKey(e) {
  if (e.key === 'd' || e.key === 'D' || BLANK_KEYS.includes(e.key) || VOLUME_KEYS.includes(e.key)) return true;
  const saved = savedFinishKey();
  return !!saved && ((saved.key && saved.key !== 'Unidentified' && e.key === saved.key) || (saved.code && e.code === saved.code));
}

function startLearnKey() {
  learningKey = true;
  toast('⌨ Kumandada ✋ Bitirdim için kullanacağınız tuşa basın… (Esc: vazgeç)');
  clearTimeout(learnTimer);
  learnTimer = setTimeout(() => {
    if (!learningKey) return;
    learningKey = false;
    toast('Tuş algılanmadı. Bu kumanda düğmesi tarayıcıya ulaşmıyor olabilir; D tuşu ve ✋ düğmesi her zaman çalışır.');
  }, 10000);
}

// Tuş öğrenme modu: diğer kısayollardan önce yakala
document.addEventListener('keydown', (e) => {
  if (!learningKey) return;
  e.preventDefault();
  e.stopImmediatePropagation();
  if (['Shift', 'Control', 'Alt', 'Meta'].includes(e.key)) return;
  learningKey = false;
  clearTimeout(learnTimer);
  if (e.key === 'Escape') { toast('Vazgeçildi.'); return; }
  if (NAV_KEYS.includes(e.key)) { toast(`"${keyName(e.key)}" zaten slayt geçişi/karartma için kullanılıyor; başka bir tuş seçin.`); return; }
  try { localStorage.setItem('finishKey', JSON.stringify({ key: e.key, code: e.code })); } catch { /* yok say */ }
  updateFinishTitle();
  toast(`✓ "${keyName(e.key || e.code)}" tuşu artık ✋ Bitirdim'i açıp kapatır.`);
}, true);

function updateFinishTitle() {
  const saved = savedFinishKey();
  const extra = saved && !VOLUME_KEYS.includes(saved.key) ? `, ${keyName(saved.key || saved.code)}` : '';
  $('#p-finish').title = `İzleyicilerde "Bitirdim" düğmesini aç/kapat (kumandanın karartma düğmesi, B, D${extra})`;
}
updateFinishTitle();

$('#p-finish-sec').addEventListener('change', (e) => {
  if (e.target.value === 'key') {
    const s = current();
    e.target.value = String((s && s.finish && s.finish.seconds) || savedFinishSec());
    e.target.blur();
    startLearnKey();
    return;
  }
  const seconds = Number(e.target.value);
  try { localStorage.setItem('finishSec', String(seconds)); } catch { /* yok say */ }
  const s = current();
  if (!s) return;
  s.finish = { ...(s.finish || {}), seconds };
  call('teacher:finishTime', { code: s.code, seconds });
  const running = s.finish.remaining != null;
  toast(running ? `Süre ${fmtSec(seconds)} oldu; şu anki sayım değişmez, sonraki turdan geçerli.` : `Geri sayım süresi: ${fmtSec(seconds)}`);
  e.target.blur();
});
$('#p-fin-cancel').addEventListener('click', (e) => {
  e.stopPropagation(); // tam ekranda slayta tıklamak ilerletir; burada ilerletmesin
  const s = current();
  if (s) call('teacher:finishCancel', { code: s.code });
});

function toggleFull() {
  if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
  else $('#p-stage').requestFullscreen().catch(() => toast('Tam ekran açılamadı.'));
}

function openJoinScreen() { $('#join-screen').classList.remove('hidden'); }
function closeJoinScreen() { $('#join-screen').classList.add('hidden'); }

$('#p-prev').addEventListener('click', () => { const s = current(); if (s) go(s.current - 1); });
$('#p-next').addEventListener('click', () => { const s = current(); if (s) go(s.current + 1); });
$('#p-black').addEventListener('click', toggleBlack);
$('#p-full').addEventListener('click', toggleFull);
$('#p-join').addEventListener('click', openJoinScreen);
$('#js-close').addEventListener('click', closeJoinScreen);
$('#p-end').addEventListener('click', () => { const s = current(); if (s) endSession(s.code); });
$('#back').addEventListener('click', stopPresenting);
// Tam ekrandayken slayta tıklamak ileri götürür (projeksiyonda pratik)
$('#p-stage').addEventListener('click', () => { if (document.fullscreenElement) { const s = current(); if (s) go(s.current + 1); } });

document.addEventListener('keydown', (e) => {
  const modal = document.querySelector('.modal:not(.hidden)');
  if (modal) { if (e.key === 'Escape') { closeModals(); e.preventDefault(); } return; }
  if (!presenting || $('#v-present').classList.contains('hidden')) return;
  if (e.target.closest('input, textarea, select') || e.ctrlKey || e.metaKey || e.altKey) return;
  const s = current();
  if (!s) return;
  const k = e.key;
  // Kumandanın ses tuşu (veya atanan tuş): basılı tutunca tekrar tekrar açıp kapatmasın
  if (isFinishKey(e) && $('#join-screen').classList.contains('hidden')) {
    e.preventDefault();
    if (!e.repeat) toggleFinish();
    return;
  }
  if (!$('#join-screen').classList.contains('hidden')) {
    if (k === 'Escape' || k === 'ArrowRight' || k === ' ' || k === 'PageDown' || k === 'Enter') { closeJoinScreen(); e.preventDefault(); }
    return;
  }
  if (['ArrowRight', 'ArrowDown', 'PageDown', ' ', 'Enter', 'n', 'N'].includes(k)) go(s.current + 1);
  else if (['ArrowLeft', 'ArrowUp', 'PageUp', 'Backspace', 'p', 'P'].includes(k)) go(s.current - 1);
  else if (k === 'Home') go(0);
  else if (k === 'End') go(s.total - 1);
  else if (k === 'k' || k === 'K') toggleBlack();
  else if (k === 'f' || k === 'F') toggleFull();
  else return;
  e.preventDefault();
});

// ===================================================================== konuşmacı notları

let jszipLoading = null;
function loadJsZip() {
  if (window.JSZip) return Promise.resolve(window.JSZip);
  jszipLoading = jszipLoading || new Promise((resolve, reject) => {
    const sc = document.createElement('script');
    sc.src = '/vendor/jszip/jszip.min.js';
    sc.onload = () => resolve(window.JSZip);
    sc.onerror = () => reject(new Error('PPTX okuyucu yüklenemedi.'));
    document.head.append(sc);
  });
  return jszipLoading;
}

const NS_A = 'http://schemas.openxmlformats.org/drawingml/2006/main';
const NS_R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';

// PPTX'ten slayt sırasına göre konuşmacı notlarını okur. Gizli slaytlar atlanır
// (PowerPoint onları PDF'e de koymaz), böylece notlar PDF sayfalarıyla eşleşir.
async function readPptxNotes(file) {
  const JSZip = await loadJsZip();
  let zip;
  try { zip = await JSZip.loadAsync(file); } catch { throw new Error('Dosya PPTX olarak açılamadı.'); }
  const xml = async (p) => {
    const f = zip.file(p);
    return f ? new DOMParser().parseFromString(await f.async('string'), 'application/xml') : null;
  };
  const resolve = (dir, target) => {
    if (target.startsWith('/')) return target.slice(1);
    const parts = dir.split('/');
    for (const seg of target.split('/')) { if (seg === '..') parts.pop(); else if (seg && seg !== '.') parts.push(seg); }
    return parts.join('/');
  };
  const rels = async (p) => {
    const i = p.lastIndexOf('/');
    const dir = p.slice(0, i);
    const doc = await xml(`${dir}/_rels/${p.slice(i + 1)}.rels`);
    const out = {};
    if (doc) for (const r of doc.getElementsByTagName('Relationship')) out[r.getAttribute('Id')] = { type: r.getAttribute('Type') || '', target: resolve(dir, r.getAttribute('Target') || '') };
    return out;
  };
  const noteText = (doc) => {
    for (const sp of doc.getElementsByTagNameNS('*', 'sp')) {
      const ph = sp.getElementsByTagNameNS('*', 'ph')[0];
      if (!ph || ph.getAttribute('type') !== 'body') continue;
      return [...sp.getElementsByTagNameNS(NS_A, 'p')].map((para) => {
        let t = '';
        for (const n of para.getElementsByTagNameNS(NS_A, '*')) {
          if (n.localName === 't') t += n.textContent;
          else if (n.localName === 'br') t += '\n';
        }
        return t;
      }).join('\n').replace(/\n{3,}/g, '\n\n').trim();
    }
    return '';
  };

  const pres = await xml('ppt/presentation.xml');
  if (!pres) throw new Error('Geçerli bir PowerPoint (PPTX) dosyası değil.');
  const presRels = await rels('ppt/presentation.xml');
  const notes = [];
  let hidden = 0;
  for (const id of pres.getElementsByTagNameNS('*', 'sldId')) {
    const rel = presRels[id.getAttributeNS(NS_R, 'id') || id.getAttribute('r:id')];
    if (!rel) continue;
    const slide = await xml(rel.target);
    if (slide && slide.documentElement.getAttribute('show') === '0') { hidden++; continue; }
    const nrel = Object.values(await rels(rel.target)).find((r) => /\/notesSlide$/.test(r.type));
    const nd = nrel ? await xml(nrel.target) : null;
    notes.push(nd ? noteText(nd) : '');
  }
  return { notes, hidden };
}

async function saveNotes(deckId, notes) {
  const res = await fetch(`/api/decks/${deckId}/notes`, {
    method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ notes }),
  });
  if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || 'Notlar kaydedilemedi.');
}

let notesDeck = null;
async function openNotes(deck) {
  const res = await fetch(`/api/decks/${deck.id}/notes`);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) { toast(data.error || 'Notlar alınamadı.'); return; }
  notesDeck = deck;
  $('#notes-title').textContent = `Notlar · ${deck.title}`;
  $('#notes-info').textContent = '';
  $('#notes-list').replaceChildren(...data.notes.map((t, i) => el('div', { class: 'note-row' },
    el('div', { class: 'note-thumb' }, el('img', { src: slideUrl(deck.id, i), loading: 'lazy', alt: '' }), el('span', {}, i + 1)),
    el('textarea', { rows: 3, 'data-n': i, placeholder: `Slayt ${i + 1} için not`, 'aria-label': `Slayt ${i + 1} notu` }, t))));
  $('#notes-modal').classList.remove('hidden');
  const first = $('#notes-list textarea');
  if (first) first.focus();
}

$('#notes-pptx').addEventListener('change', async (e) => {
  const f = e.target.files[0];
  e.target.value = '';
  if (!f || !notesDeck) return;
  $('#notes-info').textContent = 'Okunuyor…';
  try {
    const r = await readPptxNotes(f);
    const areas = [...document.querySelectorAll('#notes-list textarea')];
    areas.forEach((a, i) => { a.value = r.notes[i] || ''; });
    const found = r.notes.slice(0, areas.length).filter((x) => x.trim()).length;
    $('#notes-info').textContent = `${found} slaytta not bulundu` + (r.hidden ? ` · ${r.hidden} gizli slayt atlandı` : '')
      + (r.notes.length !== areas.length ? ` · Dikkat: PPTX ${r.notes.length}, PDF ${areas.length} slayt` : '') + '. Kaydetmeyi unutmayın.';
  } catch (err) {
    $('#notes-info').textContent = 'Okunamadı: ' + (err.message || err);
  }
});

$('#notes-save').addEventListener('click', async () => {
  if (!notesDeck) return;
  const notes = [...document.querySelectorAll('#notes-list textarea')].map((a) => a.value);
  try {
    await saveNotes(notesDeck.id, notes);
    toast('Notlar kaydedildi.');
    closeModals();
  } catch (err) { toast(err.message); }
});

$('#p-edit-notes').addEventListener('click', () => {
  const s = current();
  const deck = s && state.decks.find((d) => d.id === s.deckId);
  if (deck) openNotes(deck);
});

// ===================================================================== telefon (kumanda)

let pairTimer = null;
let lastRemotes = 0;
const pad2 = (n) => String(n).padStart(2, '0');

async function newPairQr() {
  const s = current();
  if (!s) return;
  const res = await call('teacher:pair', { code: s.code });
  if (!res.ok) return;
  const qr = $('#pair-qr');
  qr.classList.remove('expired');
  qr.src = `/api/qr-remote/${res.token}`;
  $('#pair-pin').textContent = `${res.pin.slice(0, 3)} ${res.pin.slice(3)}`;
  $('#pair-pin').classList.remove('expired');
  $('#pair-url').textContent = `${location.host}/kumanda`;
  const until = Date.now() + res.expiresIn;
  clearInterval(pairTimer);
  const tick = () => {
    const left = Math.max(0, until - Date.now());
    $('#pair-expire').textContent = left ? `${Math.floor(left / 60000)}:${pad2(Math.floor(left / 1000) % 60)} geçerli` : 'Süresi doldu, yeni QR açın';
    if (!left) { clearInterval(pairTimer); qr.classList.add('expired'); $('#pair-pin').classList.add('expired'); }
  };
  tick();
  pairTimer = setInterval(tick, 1000);
}

function openPair() {
  const s = current();
  if (!s) return;
  lastRemotes = s.remotes || 0;
  $('#pair-modal').classList.remove('hidden');
  newPairQr();
}
function closePair() {
  $('#pair-modal').classList.add('hidden');
  clearInterval(pairTimer);
  $('#pair-qr').removeAttribute('src');
  $('#pair-pin').textContent = '··· ···';
}
function closeModals() {
  closePair();
  $('#notes-modal').classList.add('hidden');
  notesDeck = null;
}

$('#p-phone').addEventListener('click', openPair);
$('#pair-new').addEventListener('click', newPairQr);
$('#pair-close').addEventListener('click', closePair);
$('#notes-close').addEventListener('click', closeModals);
$('#notes-cancel').addEventListener('click', closeModals);
$('#pair-unpair').addEventListener('click', async () => {
  const s = current();
  if (!s || !confirm('Bu sunuma bağlı tüm telefonlar çıkarılsın mı?')) return;
  const res = await call('teacher:unpair', { code: s.code });
  if (res.ok) { toast('Telefonlar çıkarıldı.'); newPairQr(); }
});
document.querySelectorAll('.modal').forEach((m) => m.addEventListener('click', (e) => { if (e.target === m) closeModals(); }));

boot();
