'use strict';

const { test, before, after } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { io: connect } = require('socket.io-client');
const crypto = require('crypto');
const { createApp } = require('../app');

let dataDir;
let server;
let base;
let cookie;
const sockets = [];

const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(200, 7)]);
const PORTAL_KEY = 'portal-test-anahtari';
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(200, 3)]);

async function start() {
  const s = createApp({ dataDir, password: 'gizli', portalKey: PORTAL_KEY, portalUrl: 'https://portal.example' });
  await s.ready;
  await new Promise((r) => s.httpServer.listen(0, r));
  return s;
}

const urlOf = (s) => `http://localhost:${s.httpServer.address().port}`;
const req = (p, opts = {}) => fetch(base + p, { ...opts, headers: { ...(opts.headers || {}), ...(opts.auth === false ? {} : { cookie }) } });

function client(withCookie, srv = server) {
  const c = typeof withCookie === 'string' ? withCookie : withCookie ? cookie : null;
  const s = connect(urlOf(srv), { transports: ['websocket'], forceNew: true, extraHeaders: c ? { cookie: c } : {} });
  sockets.push(s);
  return s;
}
const emit = (s, ev, payload) => new Promise((r) => s.emit(ev, payload, r));
const once = (s, ev) => new Promise((r) => s.once(ev, r));

before(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'slide-test-'));
  server = await start();
  base = urlOf(server);
});

after(async () => {
  for (const s of sockets) s.close();
  await server.close();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

test('yanlış şifreyle giriş yapılamaz, girişsiz yükleme yapılamaz', async () => {
  const bad = await req('/api/login', { method: 'POST', auth: false, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: 'x' }) });
  assert.strictEqual(bad.status, 401);
  const anon = await req('/api/decks', { method: 'POST', auth: false, headers: { 'Content-Type': 'application/json' }, body: '{}' });
  assert.strictEqual(anon.status, 401);
  const forged = await req('/api/decks', { method: 'POST', headers: { cookie: 'slide_auth=9999999999999.abc', 'Content-Type': 'application/json' }, body: '{}' });
  assert.strictEqual(forged.status, 401);
});

test('öğretmen girer, sunum yükler; izleyici kodla katılır ve sadece izler', async () => {
  const login = await req('/api/login', { method: 'POST', auth: false, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: 'gizli' }) });
  assert.strictEqual(login.status, 200);
  cookie = login.headers.get('set-cookie').split(';')[0];
  assert.deepStrictEqual(await (await req('/api/me')).json(), { teacher: true, name: 'Öğretmen', portal: 'https://portal.example/slide-git.php', passwordLogin: true });

  // Sunum oluştur ve 3 slayt yükle
  const created = await (await req('/api/decks', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ title: 'Hücre Bölünmesi', pageCount: 3, width: 960, height: 540 }),
  })).json();
  const id = created.deck.id;
  const early = await req(`/api/decks/${id}/finish`, { method: 'POST' });
  assert.strictEqual(early.status, 400, 'tüm slaytlar yüklenmeden bitirilemez');
  for (let n = 0; n < 3; n++) {
    const r = await req(`/api/decks/${id}/slides/${n}`, { method: 'PUT', headers: { 'Content-Type': n === 1 ? 'image/png' : 'image/jpeg' }, body: n === 1 ? PNG : JPEG });
    assert.strictEqual(r.status, 200);
  }
  const notImage = await req(`/api/decks/${id}/slides/0`, { method: 'PUT', headers: { 'Content-Type': 'image/jpeg' }, body: Buffer.from('<script>alert(1)</script>') });
  assert.strictEqual(notImage.status, 400, 'resim olmayan dosya reddedilir');
  const outOfRange = await req(`/api/decks/${id}/slides/3`, { method: 'PUT', headers: { 'Content-Type': 'image/jpeg' }, body: JPEG });
  assert.strictEqual(outOfRange.status, 400);
  assert.strictEqual((await req(`/api/decks/${id}/finish`, { method: 'POST' })).status, 200);

  const teacher = client(true);
  await once(teacher, 'teacher:state');
  const started = await emit(teacher, 'teacher:start', { deckId: id });
  assert.ok(started.ok);
  assert.match(started.code, /^\d{6}$/);
  const code = started.code;

  // Kodsuz/yanlış kodla katılım
  const viewer = client(false);
  assert.strictEqual((await emit(viewer, 'viewer:join', { code: '000000' === code ? '111111' : '000000' })).ok, false);
  const joined = await emit(viewer, 'viewer:join', { code: `${code.slice(0, 3)} ${code.slice(3)}` });
  assert.ok(joined.ok);
  assert.strictEqual(joined.state.current, 0);
  assert.strictEqual(joined.state.title, 'Hücre Bölünmesi');

  // İzleyici mevcut slaytı alabilir, henüz gösterilmeyen slaytları alamaz
  const cur = await req(joined.state.url, { auth: false });
  assert.strictEqual(cur.status, 200);
  assert.strictEqual(cur.headers.get('content-type'), 'image/jpeg');
  assert.strictEqual((await req(`/v/${code}/2`, { auth: false })).status, 404, 'ileriye bakılamaz');
  assert.strictEqual((await req(`/api/decks/${id}/slides/2`, { auth: false })).status, 401, 'öğretmen adresinden de alınamaz');

  // İzleyici kontrol edemez
  for (const ev of ['teacher:goto', 'teacher:black', 'teacher:end', 'teacher:start', 'teacher:deleteDeck']) {
    const r = await emit(viewer, ev, { code, n: 2, on: true, deckId: id, id });
    assert.strictEqual(r.ok, false, ev + ' izleyiciye kapalı olmalı');
  }

  // Öğretmen ilerletince izleyiciye anında gelir
  const stateP = once(viewer, 'state');
  assert.ok((await emit(teacher, 'teacher:goto', { code, n: 2 })).ok);
  const st = await stateP;
  assert.strictEqual(st.current, 2);
  assert.strictEqual((await req(st.url, { auth: false })).status, 200);
  assert.strictEqual((await req(`/v/${code}/1`, { auth: false })).status, 404, 'atlanan slayt gösterilmedi');

  const blackP = once(viewer, 'state');
  await emit(teacher, 'teacher:black', { code, on: true });
  assert.strictEqual((await blackP).black, true);

  // Geç katılan izleyici o anki slayttan başlar
  const late = client(false);
  const lj = await emit(late, 'viewer:join', { code });
  assert.strictEqual(lj.state.current, 2);
  assert.strictEqual(lj.state.black, true);

  // Canlı sunum silinemez
  assert.strictEqual((await emit(teacher, 'teacher:deleteDeck', { id })).ok, false);

  const endedP = once(viewer, 'ended');
  assert.ok((await emit(teacher, 'teacher:end', { code })).ok);
  await endedP;
  assert.strictEqual((await req(`/v/${code}/0`, { auth: false })).status, 404, 'bitince slaytlar kapanır');
  assert.strictEqual((await emit(late, 'viewer:join', { code })).ok, false);
});

test('canlı sunum sunucu yeniden başlayınca kaldığı yerden devam eder', async () => {
  const teacher = client(true);
  const st = await once(teacher, 'teacher:state');
  const deck = st.decks[0];
  const { code } = await emit(teacher, 'teacher:start', { deckId: deck.id });
  await emit(teacher, 'teacher:goto', { code, n: 1 });
  await new Promise((r) => setTimeout(r, 100)); // kayıt arka planda yazılır

  const second = await start();
  try {
    const v = client(false, second);
    const j = await emit(v, 'viewer:join', { code });
    assert.ok(j.ok, 'kod yeniden başlatmadan sonra geçerli');
    assert.strictEqual(j.state.current, 1);
    const img = await fetch(urlOf(second) + j.state.url);
    assert.strictEqual(img.status, 200);
    assert.strictEqual(img.headers.get('content-type'), 'image/png');
  } finally {
    await second.close();
  }
  await emit(teacher, 'teacher:end', { code });
});

test('QR kod katılım bağlantısını içerir', async () => {
  const r = await req('/api/qr/123456', { auth: false });
  assert.strictEqual(r.status, 200);
  assert.match(r.headers.get('content-type'), /svg/);
  assert.strictEqual((await req('/api/qr/abc', { auth: false })).status, 400);
});

// Portalın includes/jwt.php ile ürettiği HS256 JWT'nin aynısı
function portalJwt(claims, key = PORTAL_KEY) {
  const now = Math.floor(Date.now() / 1000);
  const body = { role: 'ogretmen', iat: now, exp: now + 300, jti: crypto.randomBytes(16).toString('hex'), ...claims };
  const part = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url') + '.'
    + Buffer.from(JSON.stringify(body)).toString('base64url');
  return part + '.' + crypto.createHmac('sha256', key).update(part).digest('base64url');
}
const portalLogin = (token) => fetch(`${base}/giris?token=${encodeURIComponent(token)}`, { redirect: 'manual' });

test('portal girişi: geçerli bağlantı çerez verir, geçersizler reddedilir, bağlantı tek kullanımlıktır', async () => {
  const token = portalJwt({ uid: 'ogretmen-7', name: 'Ayşe Yılmaz' });
  const ok = await portalLogin(token);
  assert.strictEqual(ok.status, 303);
  assert.strictEqual(ok.headers.get('location'), '/ogretmen');
  const c = ok.headers.get('set-cookie').split(';')[0];
  const me = await (await fetch(base + '/api/me', { headers: { cookie: c } })).json();
  assert.strictEqual(me.teacher, true);
  assert.strictEqual(me.name, 'Ayşe Yılmaz');

  assert.strictEqual((await portalLogin(token)).status, 401, 'aynı bağlantı ikinci kez kullanılamaz');
  assert.strictEqual((await portalLogin(portalJwt({ uid: 'ogretmen-7' }, 'yanlis'))).status, 401, 'yanlış imza');
  const past = Math.floor(Date.now() / 1000) - 10;
  assert.strictEqual((await portalLogin(portalJwt({ uid: 'ogretmen-7', exp: past }))).status, 401, 'süresi dolmuş');
  assert.strictEqual((await portalLogin(portalJwt({ uid: '123', role: 'ogrenci' }))).status, 401, 'öğrenci giremez');
  assert.strictEqual((await portalLogin(portalJwt({ uid: 'yerel' }))).status, 401, 'yerel kimliğe bürünülemez');
  const noneAlg = Buffer.from('{"alg":"none"}').toString('base64url') + '.' + token.split('.')[1] + '.';
  assert.strictEqual((await portalLogin(noneAlg)).status, 401, 'imzasız');
  assert.strictEqual((await portalLogin('')).status, 401);
});

test('her öğretmen yalnızca kendi sunumlarını görür ve yönetir', async () => {
  const login = async (uid, name) => (await portalLogin(portalJwt({ uid, name }))).headers.get('set-cookie').split(';')[0];
  const a = await login('ogretmen-21', 'A');
  const b = await login('ogretmen-22', 'B');
  const post = (c, p, body) => fetch(base + p, { method: 'POST', headers: { cookie: c, 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) });

  const { deck } = await (await post(a, '/api/decks', { title: 'A sunumu', pageCount: 1, width: 4, height: 3 })).json();
  const put = (c) => fetch(`${base}/api/decks/${deck.id}/slides/0`, { method: 'PUT', headers: { cookie: c, 'Content-Type': 'image/jpeg' }, body: JPEG });
  assert.strictEqual((await put(b)).status, 404, 'başkasının sunumuna slayt yüklenemez');
  assert.strictEqual((await put(a)).status, 200);
  assert.strictEqual((await post(b, `/api/decks/${deck.id}/finish`)).status, 404);
  assert.strictEqual((await post(a, `/api/decks/${deck.id}/finish`)).status, 200);
  assert.strictEqual((await fetch(`${base}/api/decks/${deck.id}/slides/0`, { headers: { cookie: b } })).status, 404, 'başkasının slaytı görülemez');
  assert.strictEqual((await fetch(`${base}/api/decks/${deck.id}/slides/0`, { headers: { cookie: a } })).status, 200);

  const sa = client(a);
  const sb = client(b);
  const [stA, stB] = await Promise.all([once(sa, 'teacher:state'), once(sb, 'teacher:state')]);
  assert.deepStrictEqual(stA.decks.map((d) => d.title), ['A sunumu']);
  assert.strictEqual(stB.decks.length, 0, 'B, A\'nın sunumunu görmez');
  assert.ok(!stB.decks.some((d) => d.owner === 'yerel'), 'şifreyle girenin sunumları da görünmez');

  assert.strictEqual((await emit(sb, 'teacher:start', { deckId: deck.id })).ok, false);
  const { code } = await emit(sa, 'teacher:start', { deckId: deck.id });
  for (const [ev, p] of [['teacher:goto', { code, n: 0 }], ['teacher:black', { code, on: true }], ['teacher:end', { code }],
    ['teacher:rename', { id: deck.id, title: 'x' }], ['teacher:deleteDeck', { id: deck.id }]]) {
    assert.strictEqual((await emit(sb, ev, p)).ok, false, ev + ' başkasına kapalı');
  }
  assert.ok((await emit(sa, 'teacher:end', { code })).ok);
  assert.ok((await emit(sa, 'teacher:deleteDeck', { id: deck.id })).ok);
});

test('sayfalar CSS/JS dosyalarını sürüm numarasıyla ister (önbellek eski dosyayı vermesin)', async () => {
  for (const [p, assets] of [['/', ['style.css', 'viewer.js']], ['/ogretmen', ['style.css', 'teacher.js']]]) {
    const r = await req(p, { auth: false });
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.headers.get('cache-control'), 'no-cache');
    const html = await r.text();
    for (const a of assets) {
      const m = html.match(new RegExp(`/${a.replace('.', '\\.')}\\?v=([0-9a-f]{10})"`));
      assert.ok(m, `${p} sayfası ${a} dosyasını sürümle istemeli`);
      assert.strictEqual((await req(`/${a}?v=${m[1]}`, { auth: false })).status, 200);
    }
  }
});

test('konuşmacı notları ve telefon kumandası: notlar yalnızca öğretmene ve eşleşen telefona gider', async () => {
  const login = async (uid, name) => (await portalLogin(portalJwt({ uid, name }))).headers.get('set-cookie').split(';')[0];
  const a = await login('ogretmen-31', 'A');
  const b = await login('ogretmen-32', 'B');
  const hdr = (c) => ({ cookie: c, 'Content-Type': 'application/json' });
  const { deck } = await (await fetch(base + '/api/decks', { method: 'POST', headers: hdr(a), body: JSON.stringify({ title: 'Notlu', pageCount: 3, width: 16, height: 9 }) })).json();
  for (let n = 0; n < 3; n++) await fetch(`${base}/api/decks/${deck.id}/slides/${n}`, { method: 'PUT', headers: { cookie: a, 'Content-Type': 'image/jpeg' }, body: JPEG });
  await fetch(`${base}/api/decks/${deck.id}/finish`, { method: 'POST', headers: { cookie: a } });

  // Notlar: yalnızca sahibi yazar/okur
  const putNotes = (c, notes) => fetch(`${base}/api/decks/${deck.id}/notes`, { method: 'PUT', headers: hdr(c), body: JSON.stringify({ notes }) });
  assert.strictEqual((await putNotes(b, ['x'])).status, 404, 'başkası not yazamaz');
  assert.strictEqual((await putNotes(a, ['a', 'b', 'c', 'd'])).status, 400, 'slayt sayısından fazla not reddedilir');
  assert.strictEqual((await putNotes(a, ['Giriş notu', '', 'Son\r\nsatır'])).status, 200);
  assert.deepStrictEqual((await (await fetch(`${base}/api/decks/${deck.id}/notes`, { headers: { cookie: a } })).json()).notes, ['Giriş notu', '', 'Son\nsatır']);
  assert.strictEqual((await fetch(`${base}/api/decks/${deck.id}/notes`, { headers: { cookie: b } })).status, 404);

  const ta = client(a);
  const st = await once(ta, 'teacher:state');
  const listed = st.decks.find((d) => d.id === deck.id);
  assert.strictEqual(listed.noteCount, 2);
  assert.strictEqual(listed.notes, undefined, 'not metinleri listede gönderilmez');
  const { code } = await emit(ta, 'teacher:start', { deckId: deck.id });

  // İzleyici hiçbir yoldan not almaz
  const viewer = client(false);
  const vj = await emit(viewer, 'viewer:join', { code });
  assert.ok(!JSON.stringify(vj).includes('Giriş notu'), 'izleyici durumu not içermez');

  // Eşleştirme: yalnızca sahibi QR üretir; bağlantı tek kullanımlık
  const tb = client(b);
  await once(tb, 'teacher:state');
  assert.strictEqual((await emit(tb, 'teacher:pair', { code })).ok, false, 'başkası eşleştiremez');
  const pair = await emit(ta, 'teacher:pair', { code });
  assert.ok(pair.ok && /^[0-9a-f]{32}$/.test(pair.token));
  assert.strictEqual((await fetch(`${base}/api/qr-remote/${pair.token}`, { headers: { cookie: b } })).status, 404, 'QR başkasına gösterilmez');
  assert.strictEqual((await fetch(`${base}/api/qr-remote/${pair.token}`, { headers: { cookie: a } })).status, 200);
  const pairReq = (token) => fetch(base + '/api/remote/pair', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token }) });
  const paired = await pairReq(pair.token);
  assert.strictEqual(paired.status, 200);
  const phone = paired.headers.get('set-cookie').split(';')[0];
  assert.strictEqual((await pairReq(pair.token)).status, 401, 'QR ikinci kez kullanılamaz');
  assert.strictEqual((await pairReq('0'.repeat(32))).status, 401);

  // Telefon çerezi öğretmen yetkisi vermez
  assert.strictEqual((await fetch(`${base}/api/decks/${deck.id}/notes`, { headers: { cookie: phone } })).status, 401);
  assert.strictEqual((await fetch(`${base}/api/decks/${deck.id}/slides/2`, { headers: { cookie: phone } })).status, 401);

  // Telefon notu ve sonraki slaytı görür, ilerletebilir
  const r = client(phone);
  const rs = await once(r, 'remote:state');
  assert.strictEqual(rs.note, 'Giriş notu');
  assert.strictEqual(rs.current, 0);
  assert.strictEqual((await fetch(base + rs.nextUrl, { headers: { cookie: phone } })).status, 200, 'telefon sonraki slaytı görür');
  assert.strictEqual((await fetch(base + rs.nextUrl)).status, 404, 'çerezsiz alınamaz');
  assert.strictEqual((await fetch(`${base}/v/${code}/1`)).status, 404, 'izleyici hâlâ ileriye bakamaz');

  const viewerP = once(viewer, 'state');
  const phoneP = once(r, 'remote:state');
  assert.ok((await emit(r, 'remote:goto', { n: 2 })).ok);
  const [vs, ps] = await Promise.all([viewerP, phoneP]);
  assert.strictEqual(vs.current, 2);
  assert.ok(!JSON.stringify(vs).includes('satır'), 'izleyiciye not gitmez');
  assert.strictEqual(ps.note, 'Son\nsatır');
  assert.strictEqual(ps.nextUrl, null);
  assert.ok((await emit(r, 'remote:black', { on: true })).ok);
  assert.strictEqual((await emit(viewer, 'remote:goto', { n: 0 })).ok, false, 'izleyici kumanda olamaz');

  // Not güncellenince telefona anında gelir
  const upd = once(r, 'remote:state');
  await putNotes(a, ['', '', 'Yeni not']);
  assert.strictEqual((await upd).note, 'Yeni not');

  // Telefonları çıkar: eski çerez artık çalışmaz
  const endedP = once(r, 'remote:ended');
  assert.ok((await emit(ta, 'teacher:unpair', { code })).ok);
  assert.strictEqual((await endedP).reason, 'unpaired');
  assert.strictEqual((await emit(r, 'remote:goto', { n: 0 })).ok, false);
  assert.deepStrictEqual(await (await fetch(base + '/api/remote/me', { headers: { cookie: phone } })).json(), { paired: false });
  assert.strictEqual((await fetch(`${base}/r/0`, { headers: { cookie: phone } })).status, 404);

  // Sunum bitince telefon bağlantısı da biter
  const p2 = await emit(ta, 'teacher:pair', { code });
  const phone2 = (await pairReq(p2.token)).headers.get('set-cookie').split(';')[0];
  const r2 = client(phone2);
  await once(r2, 'remote:state');
  const end2 = once(r2, 'remote:ended');
  await emit(ta, 'teacher:end', { code });
  assert.strictEqual((await end2).reason, 'teacher');
  assert.deepStrictEqual(await (await fetch(base + '/api/remote/me', { headers: { cookie: phone2 } })).json(), { paired: false });
});

test('telefon kodu (6 hane): tek kullanımlık, yeni QR eskisini geçersiz kılar, deneme sınırı var', async () => {
  const c = (await portalLogin(portalJwt({ uid: 'ogretmen-41', name: 'K' }))).headers.get('set-cookie').split(';')[0];
  const hdr = { cookie: c, 'Content-Type': 'application/json' };
  const { deck } = await (await fetch(base + '/api/decks', { method: 'POST', headers: hdr, body: JSON.stringify({ title: 'Kod', pageCount: 1, width: 4, height: 3 }) })).json();
  await fetch(`${base}/api/decks/${deck.id}/slides/0`, { method: 'PUT', headers: { cookie: c, 'Content-Type': 'image/jpeg' }, body: JPEG });
  await fetch(`${base}/api/decks/${deck.id}/finish`, { method: 'POST', headers: { cookie: c } });
  const t = client(c);
  await once(t, 'teacher:state');
  const { code } = await emit(t, 'teacher:start', { deckId: deck.id });
  const pairReq = (body) => fetch(base + '/api/remote/pair', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

  const first = await emit(t, 'teacher:pair', { code });
  assert.match(first.pin, /^\d{6}$/);
  const second = await emit(t, 'teacher:pair', { code });
  assert.strictEqual((await pairReq({ token: first.token })).status, 401, 'yeni QR açılınca eskisi geçersiz');

  const ok = await pairReq({ pin: `${second.pin.slice(0, 3)} ${second.pin.slice(3)}` });
  assert.strictEqual(ok.status, 200, 'boşluklu kod da kabul edilir');
  const phone = ok.headers.get('set-cookie').split(';')[0];
  assert.deepStrictEqual(await (await fetch(base + '/api/remote/me', { headers: { cookie: phone } })).json(), { paired: true });
  assert.strictEqual((await pairReq({ pin: second.pin })).status, 401, 'kod ikinci kez kullanılamaz');
  assert.strictEqual((await pairReq({ token: second.token })).status, 401, 'kod kullanılınca QR da geçersiz');

  // Tahmin denemesi sınırı (aynı IP'den 5 dakikada en fazla 10 deneme)
  let last;
  for (let i = 0; i < 12; i++) last = await pairReq({ pin: '000000' === second.pin ? '111111' : '000000' });
  assert.strictEqual(last.status, 429);
  await emit(t, 'teacher:end', { code });
});

test('PWA: manifest, simgeler ve service worker sunulur', async () => {
  const m = await req('/manifest.webmanifest', { auth: false });
  assert.strictEqual(m.status, 200);
  const man = JSON.parse(await m.text());
  assert.strictEqual(man.start_url, '/kumanda');
  for (const icon of man.icons) assert.strictEqual((await req(icon.src, { auth: false })).status, 200, icon.src);
  assert.strictEqual((await req('/icons/apple-touch-icon.png', { auth: false })).status, 200);
  assert.strictEqual((await req('/sw.js', { auth: false })).headers.get('cache-control'), 'no-cache');
  assert.match(await (await req('/kumanda', { auth: false })).text(), /rel="manifest"/);
  assert.strictEqual((await req('/vendor/jsqr/jsQR.js', { auth: false })).status, 200);
});

test('"Bitirdim": ilk basan sayacı başlatır, sonrakiler süreyi uzatamaz ve sayıyı artırır, süre bitince slayt ilerler', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'slide-fin-'));
  const srv = createApp({ dataDir: dir, password: 'gizli', finishMs: 600 });
  await srv.ready;
  await new Promise((r) => srv.httpServer.listen(0, r));
  const b = urlOf(srv);
  try {
    const login = await fetch(b + '/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: 'gizli' }) });
    const c = login.headers.get('set-cookie').split(';')[0];
    const { deck } = await (await fetch(b + '/api/decks', { method: 'POST', headers: { cookie: c, 'Content-Type': 'application/json' }, body: JSON.stringify({ title: 'Uygulama', pageCount: 2, width: 4, height: 3 }) })).json();
    for (let n = 0; n < 2; n++) await fetch(`${b}/api/decks/${deck.id}/slides/${n}`, { method: 'PUT', headers: { cookie: c, 'Content-Type': 'image/jpeg' }, body: JPEG });
    await fetch(`${b}/api/decks/${deck.id}/finish`, { method: 'POST', headers: { cookie: c } });
    const t = client(c, srv);
    await once(t, 'teacher:state');
    const { code } = await emit(t, 'teacher:start', { deckId: deck.id });

    const v1 = client(false, srv);
    const v2 = client(false, srv);
    const j1 = await emit(v1, 'viewer:join', { code, vid: 'aaaaaaaaaaaaaaaa' });
    await emit(v2, 'viewer:join', { code, vid: 'bbbbbbbbbbbbbbbb' });
    assert.deepStrictEqual({ on: j1.state.finish.on, count: j1.state.finish.count, remaining: j1.state.finish.remaining }, { on: false, count: 0, remaining: null });

    // Öğretmen açmadan basılamaz; izleyici açıp kapatamaz
    assert.strictEqual((await emit(v1, 'viewer:done', {})).ok, false);
    assert.strictEqual((await emit(v1, 'teacher:finish', { code, on: true })).ok, false);

    const opened = once(v1, 'state');
    assert.ok((await emit(t, 'teacher:finish', { code, on: true })).ok);
    assert.strictEqual((await opened).finish.on, true);

    const first = await emit(v1, 'viewer:done', {});
    assert.deepStrictEqual(first, { ok: true, rank: 1, slide: 0 });
    await new Promise((r) => setTimeout(r, 200));
    const second = once(v1, 'state');
    assert.strictEqual((await emit(v2, 'viewer:done', {})).rank, 2);
    const st = await second;
    assert.strictEqual(st.finish.count, 2);
    assert.ok(st.finish.remaining <= 420, 'sonradan basan sayacı sıfırlamaz: ' + st.finish.remaining);
    assert.strictEqual((await emit(v1, 'viewer:done', {})).rank, 1, 'aynı kişi iki kez sayılmaz');

    // Sayfayı yenileyen izleyici sırasını korur
    const v1b = client(false, srv);
    assert.strictEqual((await emit(v1b, 'viewer:join', { code, vid: 'aaaaaaaaaaaaaaaa' })).rank, 1);

    // Süre bitince slayt kendiliğinden ilerler ve tur sıfırlanır
    const moved = await new Promise((r) => v2.on('state', (s) => { if (s.current === 1) r(s); }));
    assert.deepStrictEqual({ count: moved.finish.count, remaining: moved.finish.remaining, on: moved.finish.on }, { count: 0, remaining: null, on: true });

    // Son slaytta süre dolar ama slayt değişmez; geç basan kabul edilmez
    await emit(v1, 'viewer:done', {});
    await new Promise((r) => setTimeout(r, 800));
    const late = await emit(v2, 'viewer:done', {});
    assert.strictEqual(late.ok, false);

    // Öğretmen iptal edebilir
    await emit(t, 'teacher:goto', { code, n: 0 });
    await emit(v1, 'viewer:done', {});
    await new Promise((r) => setTimeout(r, 50));
    const cancelled = new Promise((r) => v2.on('state', (s) => { if (s.finish.remaining == null) r(s); }));
    await emit(t, 'teacher:finishCancel', { code });
    assert.strictEqual((await cancelled).finish.count, 0);
    await new Promise((r) => setTimeout(r, 800));
    assert.strictEqual((await emit(v2, 'viewer:join', { code, vid: 'bbbbbbbbbbbbbbbb' })).state.current, 0, 'iptal edilen sayaç slaytı değiştirmez');
  } finally {
    await srv.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('"Bitirdim" süresi ayarlanabilir; süren sayımı değiştirmez, sonraki turdan geçerli olur', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'slide-fin2-'));
  const srv = createApp({ dataDir: dir, password: 'gizli' });
  await srv.ready;
  await new Promise((r) => srv.httpServer.listen(0, r));
  const b = urlOf(srv);
  try {
    const c = (await fetch(b + '/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: 'gizli' }) })).headers.get('set-cookie').split(';')[0];
    const { deck } = await (await fetch(b + '/api/decks', { method: 'POST', headers: { cookie: c, 'Content-Type': 'application/json' }, body: JSON.stringify({ title: 'S', pageCount: 2, width: 4, height: 3 }) })).json();
    for (let n = 0; n < 2; n++) await fetch(`${b}/api/decks/${deck.id}/slides/${n}`, { method: 'PUT', headers: { cookie: c, 'Content-Type': 'image/jpeg' }, body: JPEG });
    await fetch(`${b}/api/decks/${deck.id}/finish`, { method: 'POST', headers: { cookie: c } });
    const t = client(c, srv);
    await once(t, 'teacher:state');
    const { code } = await emit(t, 'teacher:start', { deckId: deck.id });
    const v = client(false, srv);
    const j = await emit(v, 'viewer:join', { code, vid: 'cccccccccccccccc' });
    assert.strictEqual(j.state.finish.duration, 15000, 'varsayılan 15 sn');

    assert.strictEqual((await emit(t, 'teacher:finish', { code, on: true, seconds: 2 })).ok, false, '5 sn altı reddedilir');
    assert.strictEqual((await emit(t, 'teacher:finish', { code, on: true, seconds: 30 })).ok, true);
    const started = new Promise((r) => v.on('state', (s) => { if (s.finish.remaining != null) r(s); }));
    await emit(v, 'viewer:done', {});
    const st = await started;
    assert.strictEqual(st.finish.duration, 30000);
    assert.ok(st.finish.remaining > 29000);

    // Süren sayımda süre değişirse o sayım aynen devam eder
    const changed = new Promise((r) => v.on('state', (s) => { if (s.finish.seconds === 60) r(s); }));
    assert.ok((await emit(t, 'teacher:finishTime', { code, seconds: 60 })).ok);
    const ch = await changed;
    assert.strictEqual(ch.finish.duration, 30000);
    assert.ok(ch.finish.remaining <= 30000);
    assert.strictEqual((await emit(v, 'teacher:finishTime', { code, seconds: 5 })).ok, false, 'izleyici süreyi değiştiremez');

    // Yeni slaytta yeni süre geçerli
    await emit(t, 'teacher:goto', { code, n: 1 });
    const next = new Promise((r) => v.on('state', (s) => { if (s.current === 1 && s.finish.remaining != null) r(s); }));
    await emit(v, 'viewer:done', {});
    assert.strictEqual((await next).finish.duration, 60000);
  } finally {
    await srv.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
