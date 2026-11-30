'use strict';

const fs = require('fs');
const path = require('path');
const http = require('http');
const crypto = require('crypto');
const express = require('express');
const QRCode = require('qrcode');
const { Server } = require('socket.io');
const { createStorage } = require('./storage');

// ---------------------------------------------------------------------------
// Yardımcılar
// ---------------------------------------------------------------------------

const clean = (s, max = 120) => String(s || '').trim().replace(/\s+/g, ' ').slice(0, max);
const newId = () => crypto.randomBytes(8).toString('hex');
const IMAGE_TYPES = ['image/webp', 'image/jpeg', 'image/png'];
const MAX_SLIDES = 500;
const SESSION_IDLE_MS = 12 * 60 * 60 * 1000; // 12 saat işlem olmayan sunum kapanır
const COOKIE = 'slide_auth';
const COOKIE_DAYS = 30;
// Şifreyle giren öğretmenin kimliği. Portal kimlikleri "ogretmen-<id>" biçimindedir, çakışmaz.
const LOCAL_UID = 'yerel';

const b64url = (buf) => Buffer.from(buf).toString('base64url');
const escapeHtml = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function safeEqual(a, b) {
  const ha = crypto.createHash('sha256').update(String(a)).digest();
  const hb = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(ha, hb);
}

function parseCookies(header) {
  const out = {};
  for (const part of String(header || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) {
      try { out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim()); } catch { /* bozuk çerez */ }
    }
  }
  return out;
}

// Dosyanın gerçekten resim olduğunu ilk baytlarından kontrol et
function sniffImage(buf) {
  if (buf.length < 12) return null;
  if (buf.slice(0, 4).toString('ascii') === 'RIFF' && buf.slice(8, 12).toString('ascii') === 'WEBP') return 'image/webp';
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (buf.slice(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  return null;
}

// ---------------------------------------------------------------------------
// Uygulama
// ---------------------------------------------------------------------------

function createApp(opts = {}) {
  // Şifreyle giriş yalnızca TEACHER_PASSWORD verilmişse açıktır (varsayılan şifre yoktur).
  const password = String(opts.password ?? process.env.TEACHER_PASSWORD ?? '');
  // Portal girişi: portal, PORTAL_ANAHTAR ile imzalı kısa ömürlü bir JWT ile /giris'e yönlendirir.
  const portalKey = String(opts.portalKey ?? process.env.PORTAL_ANAHTAR ?? '');
  const portalUrl = String(opts.portalUrl ?? process.env.PORTAL_ADRES ?? '').replace(/\/+$/, '');
  // DATA_DIR: uygulama klasörünün dışında kalıcı bir klasör (git ile yeniden kurulumda silinmesin diye)
  const dataDir = opts.dataDir || process.env.DATA_DIR || path.join(__dirname, 'data');
  // Şifre veya portal anahtarı değişirse eski oturum çerezleri de geçersiz olur
  const secret = process.env.SESSION_SECRET
    || (password || portalKey
      ? crypto.createHash('sha256').update(`slide:${password}:${portalKey}`).digest('hex')
      : crypto.randomBytes(32).toString('hex'));
  const storage = createStorage({ dataDir });

  let decks = [];
  const sessions = new Map(); // kod -> canlı sunum

  // --- Öğretmen kimlik doğrulaması (imzalı çerez: kim olduğu + bitiş zamanı) -------

  const sign = (value) => crypto.createHmac('sha256', secret).update(value).digest('hex');
  function makeToken(user) {
    const payload = b64url(JSON.stringify({ uid: user.uid, name: user.name, exp: Date.now() + COOKIE_DAYS * 86400000 }));
    return `${payload}.${sign(payload)}`;
  }
  function readToken(token) {
    const parts = String(token || '').split('.');
    if (parts.length !== 2 || !parts[0] || !parts[1]) return null;
    if (!safeEqual(parts[1], sign(parts[0]))) return null;
    let data;
    try { data = JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf8')); } catch { return null; }
    if (!data || typeof data.uid !== 'string' || !data.uid || !(Number(data.exp) > Date.now())) return null;
    return { uid: data.uid, name: typeof data.name === 'string' ? data.name : '' };
  }
  const teacherOf = (req) => readToken(parseCookies(req.headers.cookie)[COOKIE]);

  function setAuthCookie(req, res, user) {
    res.cookie(COOKIE, makeToken(user), {
      httpOnly: true, sameSite: 'lax', secure: req.secure, maxAge: COOKIE_DAYS * 86400000, path: '/',
    });
  }

  // Portal JWT'si: HS256, en çok 10 dk geçerli, rolü öğretmen, jti ile tek kullanımlık
  const usedJti = new Map(); // jti -> bitiş (ms)
  function verifyPortalToken(token) {
    const parts = String(token || '').split('.');
    if (parts.length !== 3) throw new Error('Giriş bağlantısı geçersiz.');
    const [h, p, s] = parts;
    let header;
    let claims;
    try {
      header = JSON.parse(Buffer.from(h, 'base64url').toString('utf8'));
      claims = JSON.parse(Buffer.from(p, 'base64url').toString('utf8'));
    } catch {
      throw new Error('Giriş bağlantısı geçersiz.');
    }
    if (!header || header.alg !== 'HS256') throw new Error('Giriş bağlantısı geçersiz.');
    const expected = b64url(crypto.createHmac('sha256', portalKey).update(`${h}.${p}`).digest());
    if (!safeEqual(s, expected)) throw new Error('Giriş bağlantısı geçersiz.');

    const now = Math.floor(Date.now() / 1000);
    const exp = Number(claims && claims.exp);
    if (!Number.isFinite(exp) || exp <= now) throw new Error('Giriş bağlantısının süresi dolmuş. Portaldan yeniden açın.');
    if (exp - now > 600 || Number(claims.iat) > now + 60) throw new Error('Giriş bağlantısı geçersiz.');
    if (claims.role !== 'ogretmen') throw new Error('Sunum paneli yalnızca öğretmenler içindir.');
    const uid = typeof claims.uid === 'string' ? claims.uid.trim() : '';
    if (!uid || uid.length > 100 || uid === LOCAL_UID) throw new Error('Giriş bağlantısı geçersiz.');
    const jti = typeof claims.jti === 'string' ? claims.jti : '';
    if (jti.length < 8 || jti.length > 100) throw new Error('Giriş bağlantısı geçersiz.');

    const nowMs = Date.now();
    for (const [k, until] of usedJti) if (until < nowMs) usedJti.delete(k);
    if (usedJti.has(jti)) throw new Error('Bu giriş bağlantısı zaten kullanıldı. Portaldan yeniden açın.');
    usedJti.set(jti, exp * 1000);
    return { uid, name: clean(claims.name, 80) };
  }

  // --- Oturum yardımcıları --------------------------------------------------

  function newCode() {
    for (;;) {
      const code = String(crypto.randomInt(0, 1000000)).padStart(6, '0');
      if (!sessions.has(code)) return code;
    }
  }

  const room = (code) => 'sess:' + code;
  const teacherRoom = (uid) => 'teacher:' + uid;
  const viewerCount = (code) => (io.sockets.adapter.rooms.get(room(code)) || { size: 0 }).size;
  const deckById = (id) => decks.find((d) => d.id === id);
  // Her öğretmen yalnızca kendi sunumlarına ve canlı oturumlarına erişebilir
  const ownDeck = (id, uid) => decks.find((d) => d.id === id && d.owner === uid);
  const ownSession = (code, uid) => {
    const s = sessions.get(code);
    return s && s.owner === uid ? s : null;
  };

  function persistSession(s) {
    storage.saveSession({
      code: s.code, deckId: s.deckId, owner: s.owner, current: s.current, black: s.black,
      shown: [...s.shown], startedAt: s.startedAt, lastActivity: s.lastActivity,
    }).catch((err) => console.error('Sunum durumu kaydedilemedi:', err.message));
  }

  function viewState(s) {
    const deck = deckById(s.deckId);
    return {
      code: s.code,
      title: deck ? deck.title : '',
      total: deck ? deck.pageCount : 0,
      current: s.current,
      black: s.black,
      aspect: deck ? deck.width / deck.height : 16 / 9,
      url: `/v/${s.code}/${s.current}?d=${s.deckId}`,
    };
  }

  function teacherState(uid) {
    return {
      decks: decks.filter((d) => d.owner === uid),
      sessions: [...sessions.values()].filter((s) => s.owner === uid).map((s) => ({
        ...viewState(s), deckId: s.deckId, viewers: viewerCount(s.code), startedAt: s.startedAt, shown: [...s.shown],
      })),
    };
  }

  const pushTeacher = (uid) => { if (uid) io.to(teacherRoom(uid)).emit('teacher:state', teacherState(uid)); };

  function endSession(code, reason) {
    const s = sessions.get(code);
    if (!s) return;
    sessions.delete(code);
    storage.deleteSession(code).catch((err) => console.error('Sunum silinemedi:', err.message));
    io.to(room(code)).emit('ended', { reason });
    io.in(room(code)).socketsLeave(room(code));
    pushTeacher(s.owner);
  }

  // --- HTTP -----------------------------------------------------------------

  const app = express();
  app.set('trust proxy', 1); // Render vb. arkasında https bilgisini doğru almak için
  // Kayıtlı veriler yüklenene kadar istekleri beklet (sunucu hemen dinlemeye başlar)
  app.use((req, res, next) => { ready.then(() => next(), next); });
  // Sayfalar CSS/JS dosyalarını içerik özetiyle (?v=...) ister: yeni sürüm yayınlanınca tarayıcı ve
  // Hostinger/CDN önbelleği eski dosyayı veremez. Sayfanın kendisi her seferinde yeniden doğrulanır.
  const publicDir = path.join(__dirname, 'public');
  const assets = ['style.css', 'teacher.js', 'viewer.js'];
  const version = crypto.createHash('sha256');
  for (const f of assets) version.update(fs.readFileSync(path.join(publicDir, f)));
  const v = version.digest('hex').slice(0, 10);
  const page = (file) => fs.readFileSync(path.join(publicDir, file), 'utf8')
    .replace(/(href|src)="\/(style\.css|teacher\.js|viewer\.js)"/g, `$1="/$2?v=${v}"`);
  const sendPage = (html) => (req, res) => res.set('Cache-Control', 'no-cache').type('html').send(html);
  app.get(['/', '/index.html'], sendPage(page('index.html')));
  app.get(['/ogretmen', '/teacher', '/teacher.html'], sendPage(page('teacher.html')));

  app.use(express.static(publicDir, { index: false }));
  app.use('/vendor/pdfjs', express.static(path.join(path.dirname(require.resolve('pdfjs-dist/package.json')), 'legacy', 'build')));
  app.get('/health', (req, res) => res.json({ ok: true }));

  const portalLaunch = portalUrl ? `${portalUrl}/slide-git.php` : null;

  function messagePage(res, status, message) {
    const again = portalLaunch ? `<p><a href="${escapeHtml(portalLaunch)}">Portaldan yeniden dene</a></p>` : '';
    res.status(status).type('html').send(`<!doctype html><html lang="tr"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><title>Sunum · Giriş</title>
<link rel="stylesheet" href="/style.css"></head><body><section class="login-wrap"><div class="panel">
<h2>Giriş yapılamadı</h2><p>${escapeHtml(message)}</p>${again}<p><a href="/ogretmen">Öğretmen paneli</a></p>
</div></section></body></html>`);
  }

  // Portaldan gelen tek kullanımlık giriş bağlantısı
  app.get('/giris', (req, res) => {
    res.set('Cache-Control', 'no-store');
    res.set('Referrer-Policy', 'no-referrer');
    if (!portalKey) return messagePage(res, 503, 'Portal girişi bu sunucuda ayarlanmamış (PORTAL_ANAHTAR).');
    let user;
    try {
      user = verifyPortalToken(typeof req.query.token === 'string' ? req.query.token : '');
    } catch (err) {
      return messagePage(res, 401, err.message);
    }
    setAuthCookie(req, res, user);
    res.redirect(303, '/ogretmen');
  });

  // Basit giriş denemesi sınırı: IP başına dakikada 10 deneme
  const attempts = new Map();
  app.post('/api/login', express.json(), (req, res) => {
    if (!password) return res.status(403).json({ error: 'Şifreyle giriş kapalı. Portaldan giriş yapın.' });
    const now = Date.now();
    for (const [ip, v] of attempts) if (now > v.reset) attempts.delete(ip);
    const a = attempts.get(req.ip) || { count: 0, reset: now + 60000 };
    if (++a.count > 10) return res.status(429).json({ error: 'Çok fazla deneme. Bir dakika sonra tekrar deneyin.' });
    attempts.set(req.ip, a);
    if (!safeEqual((req.body && req.body.password) || '', password)) return res.status(401).json({ error: 'Şifre hatalı.' });
    setAuthCookie(req, res, { uid: LOCAL_UID, name: 'Öğretmen' });
    res.json({ ok: true });
  });

  app.post('/api/logout', (req, res) => {
    res.clearCookie(COOKIE, { path: '/' });
    res.json({ ok: true });
  });

  app.get('/api/me', (req, res) => {
    const t = teacherOf(req);
    res.json({ teacher: !!t, name: t ? t.name : null, portal: portalLaunch, passwordLogin: !!password });
  });

  const requireTeacher = (req, res, next) => {
    req.teacher = teacherOf(req);
    return req.teacher ? next() : res.status(401).json({ error: 'Giriş gerekli.' });
  };

  // Yeni sunum kaydı: slayt resimleri ardından tek tek yüklenir
  app.post('/api/decks', requireTeacher, express.json(), async (req, res) => {
    const title = clean(req.body && req.body.title);
    const pageCount = Number(req.body && req.body.pageCount);
    const width = Number(req.body && req.body.width);
    const height = Number(req.body && req.body.height);
    if (!title) return res.status(400).json({ error: 'Sunum adı gerekli.' });
    if (!Number.isInteger(pageCount) || pageCount < 1 || pageCount > MAX_SLIDES) {
      return res.status(400).json({ error: `Sunum 1-${MAX_SLIDES} slayt olmalı.` });
    }
    if (!(width > 0 && height > 0)) return res.status(400).json({ error: 'Slayt boyutu geçersiz.' });
    const deck = { id: newId(), owner: req.teacher.uid, title, pageCount, width, height, ready: false, createdAt: Date.now() };
    await storage.saveDeck(deck);
    decks.unshift(deck);
    pushTeacher(deck.owner);
    res.json({ ok: true, deck });
  });

  app.put('/api/decks/:id/slides/:n', requireTeacher, express.raw({ type: IMAGE_TYPES, limit: '15mb' }), async (req, res) => {
    const deck = ownDeck(req.params.id, req.teacher.uid);
    const n = Number(req.params.n);
    if (!deck) return res.status(404).json({ error: 'Sunum bulunamadı.' });
    if (!Number.isInteger(n) || n < 0 || n >= deck.pageCount) return res.status(400).json({ error: 'Slayt numarası geçersiz.' });
    const mime = Buffer.isBuffer(req.body) ? sniffImage(req.body) : null;
    if (!mime) return res.status(400).json({ error: 'Slayt resmi okunamadı.' });
    await storage.putSlide(deck.id, n, mime, req.body);
    res.json({ ok: true });
  });

  app.post('/api/decks/:id/finish', requireTeacher, async (req, res) => {
    const deck = ownDeck(req.params.id, req.teacher.uid);
    if (!deck) return res.status(404).json({ error: 'Sunum bulunamadı.' });
    const count = await storage.countSlides(deck.id);
    if (count !== deck.pageCount) return res.status(400).json({ error: `Slaytların ${count}/${deck.pageCount} tanesi yüklendi.` });
    deck.ready = true;
    await storage.saveDeck(deck);
    pushTeacher(deck.owner);
    res.json({ ok: true, deck });
  });

  async function sendSlide(res, deckId, n) {
    const slide = await storage.getSlide(deckId, n);
    if (!slide) return res.status(404).end();
    res.set('Content-Type', slide.mime);
    res.set('Cache-Control', 'private, max-age=86400');
    res.send(slide.data);
  }

  // Öğretmen kendi sunumlarının tüm slaytlarını görebilir (önizleme, sonraki slayt, küçük resimler)
  app.get('/api/decks/:id/slides/:n', requireTeacher, async (req, res) => {
    const deck = ownDeck(req.params.id, req.teacher.uid);
    if (!deck) return res.status(404).end();
    await sendSlide(res, deck.id, Number(req.params.n));
  });

  // İzleyici sadece öğretmenin bu sunumda gösterdiği slaytları alabilir (ileriye bakılamaz)
  app.get('/v/:code/:n', async (req, res) => {
    const s = sessions.get(req.params.code);
    const n = Number(req.params.n);
    if (!s || !s.shown.has(n)) return res.status(404).end();
    await sendSlide(res, s.deckId, n);
  });

  // Katılım bağlantısı için QR kod (öğretmen ekranında gösterilir)
  app.get('/api/qr/:code', async (req, res) => {
    if (!/^\d{6}$/.test(req.params.code)) return res.status(400).end();
    const url = `${req.protocol}://${req.get('host')}/?kod=${req.params.code}`;
    const svg = await QRCode.toString(url, { type: 'svg', margin: 1, errorCorrectionLevel: 'M' });
    res.set('Content-Type', 'image/svg+xml').set('Cache-Control', 'public, max-age=3600').send(svg);
  });

  app.use((err, req, res, next) => {
    if (err.type === 'entity.too.large') return res.status(413).json({ error: 'Dosya çok büyük.' });
    console.error(err);
    res.status(500).json({ error: 'Sunucu hatası.' });
    void next;
  });

  // --- Socket.IO ------------------------------------------------------------

  const httpServer = http.createServer(app);
  const io = new Server(httpServer);

  io.on('connection', (socket) => {
    const teacher = readToken(parseCookies(socket.handshake.headers.cookie)[COOKIE]);
    socket.data = { teacher, code: null };
    if (teacher) {
      socket.join(teacherRoom(teacher.uid));
      socket.emit('teacher:state', teacherState(teacher.uid));
    }

    const ownerOfCode = (code) => { const s = sessions.get(code); return s && s.owner; };

    // İzleyici: koda göre sunuma katılır, sadece izler
    socket.on('viewer:join', (payload, ack) => {
      const reply = typeof ack === 'function' ? ack : () => {};
      const code = String((payload && payload.code) || '').replace(/\D/g, '');
      const s = sessions.get(code);
      if (!s) return reply({ ok: false, error: 'Bu kodla açık bir sunum bulunamadı.' });
      const prev = socket.data.code;
      if (prev && prev !== code) socket.leave(room(prev));
      socket.data.code = code;
      socket.join(room(code));
      reply({ ok: true, state: viewState(s) });
      if (prev && prev !== code) pushTeacher(ownerOfCode(prev));
      pushTeacher(s.owner);
    });

    socket.on('viewer:leave', () => {
      const prev = socket.data.code;
      if (prev) socket.leave(room(prev));
      socket.data.code = null;
      if (prev) pushTeacher(ownerOfCode(prev));
    });

    const teacherOnly = (event, handler) => {
      socket.on(event, (payload, ack) => {
        const reply = typeof ack === 'function' ? ack : () => {};
        if (!socket.data.teacher) return reply({ ok: false, error: 'Yetkisiz.' });
        Promise.resolve()
          .then(() => handler(payload || {}, reply, socket.data.teacher.uid))
          .catch((err) => reply({ ok: false, error: err.message || 'Hata oluştu.' }));
      });
    };

    teacherOnly('teacher:start', ({ deckId }, reply, uid) => {
      const deck = ownDeck(deckId, uid);
      if (!deck) throw new Error('Sunum bulunamadı.');
      if (!deck.ready) throw new Error('Bu sunumun yüklenmesi tamamlanmamış.');
      const code = newCode();
      const s = { code, deckId, owner: uid, current: 0, black: false, shown: new Set([0]), startedAt: Date.now(), lastActivity: Date.now() };
      sessions.set(code, s);
      persistSession(s);
      pushTeacher(uid);
      reply({ ok: true, code });
    });

    teacherOnly('teacher:goto', ({ code, n }, reply, uid) => {
      const s = ownSession(code, uid);
      if (!s) throw new Error('Sunum bulunamadı.');
      const deck = deckById(s.deckId);
      const target = Number(n);
      if (!Number.isInteger(target) || target < 0 || target >= deck.pageCount) throw new Error('Slayt numarası geçersiz.');
      s.current = target;
      s.shown.add(target);
      s.lastActivity = Date.now();
      persistSession(s);
      io.to(room(code)).emit('state', viewState(s));
      pushTeacher(uid);
      reply({ ok: true });
    });

    teacherOnly('teacher:black', ({ code, on }, reply, uid) => {
      const s = ownSession(code, uid);
      if (!s) throw new Error('Sunum bulunamadı.');
      s.black = !!on;
      s.lastActivity = Date.now();
      persistSession(s);
      io.to(room(code)).emit('state', viewState(s));
      pushTeacher(uid);
      reply({ ok: true });
    });

    teacherOnly('teacher:end', ({ code }, reply, uid) => {
      if (!ownSession(code, uid)) throw new Error('Sunum bulunamadı.');
      endSession(code, 'teacher');
      reply({ ok: true });
    });

    teacherOnly('teacher:rename', async ({ id, title }, reply, uid) => {
      const deck = ownDeck(id, uid);
      const t = clean(title);
      if (!deck) throw new Error('Sunum bulunamadı.');
      if (!t) throw new Error('Sunum adı gerekli.');
      deck.title = t;
      await storage.saveDeck(deck);
      pushTeacher(uid);
      for (const s of sessions.values()) if (s.deckId === id) io.to(room(s.code)).emit('state', viewState(s));
      reply({ ok: true });
    });

    teacherOnly('teacher:deleteDeck', async ({ id }, reply, uid) => {
      if (!ownDeck(id, uid)) throw new Error('Sunum bulunamadı.');
      if ([...sessions.values()].some((s) => s.deckId === id)) throw new Error('Bu sunum şu an canlı; önce sunumu bitirin.');
      await storage.deleteDeck(id);
      decks = decks.filter((d) => d.id !== id);
      pushTeacher(uid);
      reply({ ok: true });
    });

    socket.on('disconnect', () => {
      if (socket.data.code) pushTeacher(ownerOfCode(socket.data.code));
    });
  });

  // Uzun süre işlem görmeyen sunumları kapat
  const sweeper = setInterval(() => {
    for (const s of sessions.values()) if (Date.now() - s.lastActivity > SESSION_IDLE_MS) endSession(s.code, 'idle');
  }, 10 * 60 * 1000);
  sweeper.unref();

  // Açılışta kayıtlı sunumları ve (yeniden başlatma öncesi) canlı oturumları yükle.
  // Sahibi olmayan eski sunumlar şifreyle giren öğretmene (yerel) aittir.
  const ready = storage.init()
    .then(() => storage.listDecks())
    .then((list) => {
      decks = list.map((d) => ({ ...d, owner: d.owner || LOCAL_UID })).sort((a, b) => b.createdAt - a.createdAt);
    })
    .then(() => storage.listSessions())
    .then((list) => {
      for (const s of list) {
        const deck = deckById(s.deckId);
        if (!deck || Date.now() - s.lastActivity > SESSION_IDLE_MS) {
          storage.deleteSession(s.code).catch(() => {});
          continue;
        }
        sessions.set(s.code, { ...s, owner: deck.owner, shown: new Set(s.shown) });
      }
    });

  async function close() {
    clearInterval(sweeper);
    io.close();
    httpServer.close();
    await storage.close();
  }

  return { app, httpServer, io, ready, storage, close, loginMethods: { password: !!password, portal: !!portalKey } };
}

module.exports = { createApp };
