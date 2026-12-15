const express = require('express');
const fs = require('fs');
const path = require('path');
// Секреты (токен Telegram-бота, почта) можно держать в файле .env рядом с server.js: он читается при старте и не перекрывает уже заданные переменные.
// Автотесты задают KEWBOX_DATA_DIR и работают в изолированной среде, поэтому настоящий .env им не подмешивается.
if (!process.env.KEWBOX_DATA_DIR) { try { process.loadEnvFile(path.join(__dirname, '.env')); } catch (e) { /* файла нет — это нормально */ } }
const https = require('https');
const http = require('http');
const { execFile } = require('child_process');
const { createAuth, publicPlans } = require('./auth');
const notes = require('./notes');
const { createMailer } = require('./mailer');
const netguard = require('./netguard');
const telegram = require('./telegram');
const BM = require('./bookmarks');

const app = express();
app.disable('x-powered-by');
// За обратным прокси (Caddy, nginx) все запросы приходят с 127.0.0.1, и лимиты на вход/регистрацию/сброс
// стали бы общими на всех. Поэтому адрес клиента берём из X-Forwarded-For, но только если запрос пришёл
// от доверенного прокси: по умолчанию — с этой же машины (loopback). KEWBOX_TRUST_PROXY меняет это:
// например «10.0.0.5» для прокси на другой машине или «off», чтобы заголовку не верить вовсе.
const TRUST_PROXY = String(process.env.KEWBOX_TRUST_PROXY || 'loopback').trim();
app.set('trust proxy', TRUST_PROXY === 'off' ? false : TRUST_PROXY.split(',').map((x) => x.trim()).filter(Boolean));
const PORT = Number(process.env.PORT) || 3000;
// По умолчанию сервер слушает только этот компьютер. Для телефона: HOST=0.0.0.0 (см. Kewbox-LAN.vbs)
const HOST = process.env.HOST || '127.0.0.1';
// Папку данных можно переопределить — этим пользуются автотесты, чтобы не трогать настоящие файлы.
const DATA_DIR = process.env.KEWBOX_DATA_DIR || path.join(__dirname, 'data');
// Кэш живёт рядом с данными: при другой папке данных (автотесты, KEWBOX_DATA_DIR) — в «<папка>/../cache», а не в проекте.
const CACHE_DIR = process.env.KEWBOX_CACHE_DIR || (path.resolve(DATA_DIR) === path.join(__dirname, 'data')
  ? path.join(__dirname, 'cache', 'favicons') : path.join(path.dirname(path.resolve(DATA_DIR)), 'cache', 'favicons'));
// KEWBOX_SECURE=1 ставит флаг Secure на cookie. Включите, когда сайт заработает по HTTPS.
const SECURE_COOKIES = process.env.KEWBOX_SECURE === '1';

for (const d of [DATA_DIR, CACHE_DIR]) if (!fs.existsSync(d)) fs.mkdirSync(d, { recursive: true });
const auth = createAuth(DATA_DIR, { secureCookies: SECURE_COOKIES });

// Защита от DNS rebinding: страница злоумышленника может перепривязать свой домен на 127.0.0.1 и тогда её
// запросы выглядят «своими» (Origin совпадает с Host). Поэтому принимаем только IP, localhost, локальные имена
// (.local, .lan, .home.arpa, .internal) и имена из KEWBOX_ALLOWED_HOSTS (через запятую) — например, свой домен.
const EXTRA_HOSTS = String(process.env.KEWBOX_ALLOWED_HOSTS || '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
function hostAllowed(h) {
  if (!h) return false;
  let name;
  try { name = new URL('http://' + h).hostname.toLowerCase(); } catch (e) { return false; }
  if (name === 'localhost' || name.endsWith('.localhost') || name.startsWith('[') || /^\d{1,3}(\.\d{1,3}){3}$/.test(name)) return true;
  if (/\.(local|lan|home\.arpa|internal)$/.test(name)) return true;
  return EXTRA_HOSTS.includes(name);
}
app.use((req, res, next) => {
  if (hostAllowed(req.headers.host)) return next();
  if (req.path.startsWith('/api/v1/')) res.set({ 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'Authorization, Content-Type', 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS' });
  res.status(421).type('text/plain; charset=utf-8').send('Неизвестное имя сервера. Добавьте его в переменную KEWBOX_ALLOWED_HOSTS.');
});

// Интерфейс и API работают с одного адреса, поэтому CORS не нужен. Запросы к /api с чужих сайтов блокируем,
// иначе любая страница в браузере могла бы прочитать твои данные через localhost.
app.use('/api', (req, res, next) => {
  // /api/v1 — для расширения браузера и ботов: доступ только по Bearer-токену, куки там не принимаются,
  // поэтому чужая страница ничего не получит и открытый CORS безопасен.
  if (req.path.startsWith('/v1/')) {
    res.set({ 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'Authorization, Content-Type', 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS', 'Access-Control-Max-Age': '600' });
    if (req.method === 'OPTIONS') return res.status(204).end();
    return next();
  }
  const origin = req.headers.origin;
  if (origin) {
    let ok = false;
    try { ok = new URL(origin).host === req.headers.host; } catch (e) { ok = false; }
    if (!ok) return res.status(403).json({ success: false, error: 'Cross-origin запросы запрещены' });
  }
  next();
});
// Тело разбирается до маршрута, ещё без проверки входа. Поэтому по умолчанию — маленький лимит:
// иначе 10 МБ глубоко вложенного JSON от анонима подвешивают сервер. Большое тело — только /api/save после входа.
const jsonSmall = express.json({ limit: '256kb' });
const jsonBig = express.json({ limit: '10mb' });
app.use((req, res, next) => (req.path.startsWith('/api/save/') ? next() : jsonSmall(req, res, next)));

// Заголовки безопасности: запрет встраивания во фрейм (clickjacking — невидимые «Выдать PRO»/«Удалить»
// поверх чужого сайта), запрет угадывания типа файла и CSP как вторая линия защиты от XSS.
// Инлайн-скриптов в index.html нет; инлайн-стили используются, поэтому style-src 'unsafe-inline'.
// Капча (Cloudflare Turnstile) включается парой KEWBOX_TURNSTILE_SITEKEY + KEWBOX_TURNSTILE_SECRET. Без неё всё работает как раньше.
const TURNSTILE_SITEKEY = String(process.env.KEWBOX_TURNSTILE_SITEKEY || '').trim();
const TURNSTILE_SECRET = String(process.env.KEWBOX_TURNSTILE_SECRET || '').trim();
const CAPTCHA_ON = !!(TURNSTILE_SITEKEY && TURNSTILE_SECRET);
const CF = CAPTCHA_ON ? ' https://challenges.cloudflare.com' : '';
app.use((req, res, next) => {
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'same-origin');
  if (SECURE_COOKIES) res.setHeader('Strict-Transport-Security', 'max-age=31536000');
  res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self'" + CF + "; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' data: https://fonts.gstatic.com; img-src 'self' data: blob: https:; connect-src 'self' https://fonts.googleapis.com https://fonts.gstatic.com" + CF + "; frame-src 'self'" + CF + "; frame-ancestors 'none'; base-uri 'self'; form-action 'self'; object-src 'none'");
  next();
});

// ---------- защита: наружу отдаём только файлы интерфейса ----------
// (раньше express.static(__dirname) отдавал по HTTP и папку data/, и server.js)
const PUBLIC_FILES = new Set(['/', '/index.html', '/app.js', '/bookmarks.js', '/syncmerge.js', '/styles.css', '/sw.js', '/manifest.webmanifest', '/terms', '/privacy']);
const BLOCKED = /^\/(data|cache|node_modules|\.git|\.github|tests|bak[0-9]*|_old|backups|_backup[^/]*)(\/|$)|^\/(server|auth|netguard|mailer|restore|telegram)\.js$|^\/package(-lock)?\.json$|^\/README\.md$|^\/SYNC-GITHUB\.md$|\.(bat|sh|md|log|new|bak|db)$/i;
app.use((req, res, next) => {
  let p = '/';
  try { p = decodeURIComponent(req.path); } catch (e) { return res.status(400).end(); }
  if (p.indexOf('..') !== -1 || p.indexOf('\0') !== -1) return res.status(404).end();
  // На NTFS «/server.js::$DATA», «/server.js.» и «/server.js » открывают тот же server.js, но обходят проверку расширения.
  if (p.indexOf(':') !== -1 || /[. ](\/|\\|$)/.test(p)) return res.status(404).end();
  // Проверяем нормализованный вид: express.static сам схлопывает «//x» и «/./x», а BLOCKED привязан к «^/».
  p = path.posix.normalize('/' + p.split('\\').join('/')).replace(/\/{2,}/g, '/');
  if (BLOCKED.test(p)) return res.status(404).end();
  // Вне /api/ — только явный список файлов интерфейса. Чёрного списка мало: на Windows «/ENV~1» (короткое имя 8.3)
  // открывает .env, а новые файлы в папке проекта иначе сразу становятся доступны по HTTP.
  if (!p.startsWith('/api/') && !PUBLIC_FILES.has(p) && !/^\/icons\/(?:[a-z0-9-]+\.png|cats\/cat[1-8]\.jpg)$/.test(p)) return res.status(404).end();
  next();
});
app.use(express.static(__dirname, {
  dotfiles: 'deny',
  index: 'index.html',
  setHeaders(res, file) {
    if (/sw\.js$/.test(file)) res.setHeader('Service-Worker-Allowed', '/');
    if (/\.(html|js|css|webmanifest)$/.test(file)) res.setHeader('Cache-Control', 'no-cache');
  }
}));

function sanitizeKey(key) {
  return String(key).replace(/[^a-zA-Z0-9_:-]/g, '_');
}
function dataPath(profileId, key) {
  return path.join(DATA_DIR, `${sanitizeKey(profileId)}_${sanitizeKey(key)}.json`);
}
function readJson(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { return null; }
}
// Версия файла для синхронизации между устройствами — хеш содержимого. Её не нужно хранить отдельно,
// и она меняется при любой записи: из браузера, бота, расширения, восстановления копии или git pull.
// Нет файла — пустая строка: клиент, видевший «пусто», тоже должен узнать, что файл тем временем появился.
function revOf(text) { return text == null ? '' : require('crypto').createHash('sha1').update(text).digest('hex').slice(0, 20); }
// Файл есть, но не разбирается (правили вручную, конфликт git): отдаём ошибку, а не «данных нет» —
// иначе клиент покажет пустоту и первым же сохранением затрёт то, что ещё можно восстановить.
function readJsonRev(file) {
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch (e) { return { data: null, rev: '' }; }
  try { return { data: JSON.parse(text), rev: revOf(text) }; } catch (e) { return { data: null, rev: revOf(text), broken: true }; }
}
// Когда и какие ссылки удалены: устаревшее устройство по этому списку не вернёт удалённое при слиянии.
// Лежит рядом с ресурсами («<профиль>_resources-gone.json»): уходит в .orphan вместе с профилем, но не читается через /api/load.
const GONE_MAX = 5000;
function gonePath(profileId) { return path.join(DATA_DIR, sanitizeKey(profileId) + '_resources-gone.json'); }
function readGone(profileId) {
  const g = readJson(gonePath(profileId));
  return g && typeof g === 'object' && !Array.isArray(g) ? g : {};
}
function noteGone(profileId, before, after) {
  const keep = new Set(after.map((r) => r && r.id).filter((x) => typeof x === 'string'));
  const gone = new Map(Object.entries(readGone(profileId)).filter(([, t]) => typeof t === 'number'));
  let changed = false;
  for (const r of Array.isArray(before) ? before : []) {
    if (r && typeof r.id === 'string' && !keep.has(r.id)) { gone.set(r.id, Date.now()); changed = true; }
  }
  for (const id of keep) if (gone.delete(id)) changed = true; // ссылку вернули (отмена удаления)
  if (!changed) return;
  const rows = Array.from(gone).sort((a, b) => b[1] - a[1]).slice(0, GONE_MAX);
  const file = gonePath(profileId);
  fs.writeFileSync(file + '.tmp', JSON.stringify(Object.fromEntries(rows)), 'utf8');
  fs.renameSync(file + '.tmp', file);
}

// ---------- вход, регистрация, выход ----------
// Новых аккаунтов с одного адреса — не больше KEWBOX_REGISTER_PER_HOUR в час (по умолчанию 10): иначе
// любой в сети может наплодить тысячи аккаунтов и забить базу.
const REGISTER_PER_HOUR = Number(process.env.KEWBOX_REGISTER_PER_HOUR) || 10;
const registerHits = new Map();
const registerFailHits = new Map();
function registerFails(ip) {
  const now = Date.now(), list = (registerFailHits.get(ip) || []).filter((t) => now - t < 3600000);
  if (registerFailHits.size > 10000) registerFailHits.clear();
  registerFailHits.set(ip, list);
  return list;
}
const registerTakenHits = new Map();
function registerTaken(ip) {
  const now = Date.now(), list = (registerTakenHits.get(ip) || []).filter((t) => now - t < 3600000);
  if (registerTakenHits.size > 10000) registerTakenHits.clear();
  registerTakenHits.set(ip, list);
  return list;
}
// Только для тестов: большинство из них создаёт аккаунты напрямую, без формы с галочкой.
const CONSENT_OPTIONAL = process.env.KEWBOX_CONSENT_OPTIONAL === '1';
function recentRegistrations(ip) {
  const now = Date.now(), list = (registerHits.get(ip) || []).filter((t) => now - t < 3600000);
  if (registerHits.size > 10000) registerHits.clear();
  registerHits.set(ip, list);
  return list;
}
// Проверка ответа капчи на стороне Cloudflare. При недоступности проверки регистрацию не пускаем (иначе капчу можно обойти, уронив связь).
async function verifyCaptcha(token, ip) {
  if (typeof token !== 'string' || !token || token.length > 4096) return false;
  try {
    const r = await fetch(process.env.KEWBOX_TURNSTILE_VERIFY_URL || 'https://challenges.cloudflare.com/turnstile/v0/siteverify', {
      method: 'POST',
      body: new URLSearchParams({ secret: TURNSTILE_SECRET, response: token, remoteip: ip }),
      signal: AbortSignal.timeout(6000),
    });
    const j = await r.json();
    return !!(j && j.success === true);
  } catch (e) { console.error('Captcha verify error:', e.message); return false; }
}
// Самый первый аккаунт (администратор) создаётся без капчи, чтобы настройка сервера не могла заблокировать вход.
// Почта (сброс пароля). Ссылка в письме строится из KEWBOX_PUBLIC_URL, а не из заголовка Host: иначе атакующий
// мог бы подставить свой адрес и получить токен жертвы.
const MAIL = createMailer();
const PUBLIC_URL = String(process.env.KEWBOX_PUBLIC_URL || '').trim().replace(/\/+$/, '') || 'http://localhost:' + PORT;
const noUsersYet = () => auth.db.prepare('SELECT COUNT(*) AS n FROM users').get().n === 0;
app.post('/api/auth/register', async (req, res) => {
  try {
    const ip = req.ip || 'unknown';
    if (recentRegistrations(ip).length >= REGISTER_PER_HOUR || registerFails(ip).length >= 30 || registerTaken(ip).length > 5) return res.status(429).json({ success: false, error: 'Слишком много новых аккаунтов с этого адреса. Попробуйте через час.', code: 'rate' });
    if (CAPTCHA_ON && !noUsersYet() && !(await verifyCaptcha((req.body || {}).captcha, ip))) {
      return res.status(400).json({ success: false, error: 'Не удалось подтвердить, что вы не робот. Попробуйте ещё раз.', code: 'captcha' });
    }
    // Без галочки согласия с офертой и политикой аккаунт не создаём (проверка на сервере, а не только в форме).
    if (!CONSENT_OPTIONAL && (req.body || {}).consent !== true) {
      return res.status(400).json({ success: false, error: 'Нужно принять пользовательское соглашение и политику конфиденциальности', code: 'consent' });
    }
    const email = (req.body || {}).email;
    if (MAIL.enabled && !noUsersYet() && !String(email || '').trim()) {
      return res.status(400).json({ success: false, error: 'Укажите почту: по ней можно восстановить пароль', code: 'email' });
    }
    const out = auth.register((req.body || {}).username, (req.body || {}).password, email);
    if (out.error) {
      registerFails(ip).push(Date.now());
      // Ошибки «логин/почта заняты» позволяют выяснять, кто зарегистрирован: их пускаем не более 5 в час с адреса.
      if (/занят|уже привязана/.test(out.error)) {
        const taken = registerTaken(ip);
        taken.push(Date.now());
        if (taken.length > 5) return res.status(429).json({ success: false, error: 'Слишком много попыток. Попробуйте через час.', code: 'rate' });
      }
      return res.status(400).json({ success: false, error: out.error, code: out.code }); }
    recentRegistrations(ip).push(Date.now());
    if ((req.body || {}).consent === true) auth.recordConsent(out.user.id, LEGAL_DATE);
    auth.setSessionCookie(res, auth.createSession(out.user.id));
    res.json({ success: true, user: out.user, first: !!out.isFirst });
  } catch (e) {
    console.error('Register error:', e);
    res.status(500).json({ success: false, error: 'Не удалось создать аккаунт' });
  }
});

app.post('/api/auth/login', (req, res) => {
  try {
    const ip = req.ip || 'unknown';
    const out = auth.login((req.body || {}).username, (req.body || {}).password, ip);
    if (out.retryAfter) { res.set('Retry-After', String(out.retryAfter)); return res.status(429).json({ success: false, error: out.error, retryAfter: out.retryAfter }); }
    if (out.error) return res.status(401).json({ success: false, error: out.error });
    auth.setSessionCookie(res, auth.createSession(out.user.id));
    res.json({ success: true, user: out.user });
  } catch (e) {
    console.error('Login error:', e);
    res.status(500).json({ success: false, error: 'Ошибка входа' });
  }
});

// Синхронный запрос из браузера на старте страницы — должен отвечать быстро и без лишних полей.
app.get('/api/auth/me', (req, res) => {
  const user = auth.userFromRequest(req);
  if (!user) return res.json({ success: true, user: null });
  res.set('Cache-Control', 'no-store');
  res.json({ success: true, user, sharedProfileId: auth.sharedProfileId });
});

// Публичные тарифы для экрана входа: без сессии, без цен и персональных данных.
app.get('/api/plans', (_req, res) => {
  res.set('Cache-Control', 'no-store');
  res.json({ success: true, plans: publicPlans() });
});

// ---------- оферта и политика конфиденциальности ----------
// Текст — в legal/*.html, реквизиты владельца — в .env (KEWBOX_LEGAL_*). Пока они не заполнены,
// на странице висит предупреждение, а вместо реквизитов — «не указано».
const LEGAL_DATE = '17.10.2026';
const LEGAL_PAGES = { terms: 'Пользовательское соглашение и оферта', privacy: 'Политика конфиденциальности' };
const escHtml = (v) => String(v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
function contactEmail() { return /^[^\s?&#<>"]+@[^\s?&#<>"]+$/.test(process.env.KEWBOX_CONTACT_EMAIL || '') ? process.env.KEWBOX_CONTACT_EMAIL : 'kewnewkew4@gmail.com'; }
for (const name of Object.keys(LEGAL_PAGES)) {
  app.get('/' + name, (req, res) => {
    let body;
    try { body = fs.readFileSync(path.join(__dirname, 'legal', name + '.html'), 'utf8'); } catch (e) { return res.status(404).end(); }
    let missing = false;
    const env = (k) => String(process.env[k] || '').trim();
    const site = env('KEWBOX_PUBLIC_URL') || (req.protocol + '://' + req.headers.host);
    const vals = {
      NAME: env('KEWBOX_LEGAL_NAME'), STATUS: env('KEWBOX_LEGAL_STATUS'), INN: env('KEWBOX_LEGAL_INN'), PRICE: env('KEWBOX_PRO_PRICE'),
      EMAIL: /^[^\s?&#<>"]+@[^\s?&#<>"]+$/.test(env('KEWBOX_CONTACT_EMAIL')) ? env('KEWBOX_CONTACT_EMAIL') : '', SITE: site, DATE: LEGAL_DATE,
    };
    const hosting = env('KEWBOX_LEGAL_HOSTING');
    body = body.replace('{{HOSTING}}', () => (hosting ? ', расположенном: ' + escHtml(hosting) : ''));
    body = body.replace(/\{\{([A-Z]+)\}\}/g, (all, k) => {
      if (!(k in vals)) return all;
      if (!vals[k]) { missing = true; return '<mark>не указано</mark>'; }
      return escHtml(vals[k]);
    });
    const other = name === 'terms' ? 'privacy' : 'terms';
    res.set('Cache-Control', 'no-cache');
    res.type('html').send('<!doctype html><html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
      '<title>' + LEGAL_PAGES[name] + ' — Kewbox</title><link rel="icon" type="image/png" href="/icons/favicon-32.png"><style>' +
      ':root{--paper:#f4f1e9;--ink:#232823;--muted:#6b7068;--line:#d8d5cb;--accent:#4c6b5a}' +
      '@media(prefers-color-scheme:dark){:root{--paper:#181c19;--ink:#e8e5da;--muted:#a3a89f;--line:#353b36;--accent:#9cc3ad}}' +
      'body{margin:0;background:var(--paper);color:var(--ink);font:16px/1.6 Georgia,"Times New Roman",serif}' +
      'main{max-width:760px;margin:0 auto;padding:32px 16px 64px}nav{display:flex;gap:18px;flex-wrap:wrap;font-size:14px;margin-bottom:28px}' +
      'a{color:var(--accent)}h1{font-size:30px;line-height:1.2;margin:0 0 6px}h2{font-size:19px;margin:32px 0 8px;padding-top:16px;border-top:1px solid var(--line)}' +
      '.ed{color:var(--muted);font-size:14px;margin:0 0 20px}ul{padding-left:22px}li{margin:4px 0}' +
      'mark{background:#f2c94c55;color:inherit;padding:0 4px;border-radius:3px}.warn{border:1px solid #d9a441;background:#f2c94c22;padding:12px 14px;border-radius:8px;font-size:14px;margin-bottom:24px}' +
      '</style></head><body><main><nav><a href="/">← Kewbox</a><a href="/' + other + '">' + LEGAL_PAGES[other] + '</a></nav>' +
      (missing ? '<p class="warn">Владелец сервиса ещё не заполнил реквизиты в этом документе.</p>' : '') + body + '</main></body></html>');
  });
}

// Публичные контакты для кнопки «Написать нам»: ничего секретного.
app.get('/api/config', (_req, res) => {
  const tg = String(process.env.KEWBOX_CONTACT_TELEGRAM || '').replace(/^@/, '');
  res.set('Cache-Control', 'no-store');
  res.json({ success: true, mail: MAIL.enabled, captcha: CAPTCHA_ON ? { provider: 'turnstile', siteKey: TURNSTILE_SITEKEY } : null, contact: {
    email: contactEmail(),
    telegram: /^[A-Za-z0-9_]{3,64}$/.test(tg) ? tg : '',
  } });
});

// ---------- почта и сброс пароля ----------
// Ответ на «забыли пароль» всегда один и тот же, есть такая почта или нет: иначе можно проверять, кто зарегистрирован.
const forgotHits = new Map();
setInterval(() => {
  const now = Date.now();
  for (const m of [registerHits, registerFailHits, registerTakenHits, forgotHits]) for (const [k, list] of m) if (!list.some((t) => now - t < 3600000)) m.delete(k);
  for (const [d, t] of missCache) if (now - t > 600000) missCache.delete(d);
  for (const [k, st] of linkcheckState) if (!st.active && !st.hits.some((t) => now - t < 60000)) linkcheckState.delete(k);
}, 600000).unref();
function forgotAllowed(key, max) {
  const now = Date.now(), list = (forgotHits.get(key) || []).filter((t) => now - t < 3600000);
  if (forgotHits.size > 10000) forgotHits.clear();
  if (list.length >= max) { forgotHits.set(key, list); return false; }
  list.push(now); forgotHits.set(key, list);
  return true;
}
app.post('/api/auth/forgot', (req, res) => {
  try {
    if (!MAIL.enabled) return res.status(503).json({ success: false, error: 'Восстановление пароля на этом сервере не настроено. Напишите администратору.', code: 'nomail' });
    const ip = req.ip || 'unknown';
    if (!forgotAllowed('ip:' + ip, 5)) return res.status(429).json({ success: false, error: 'Слишком много запросов. Попробуйте через час.', code: 'rate' });
    const email = auth.normEmail((req.body || {}).email);
    if (email === null) return res.status(400).json({ success: false, error: 'Похоже, в адресе почты опечатка' });
    const same = { success: true, message: 'Если такая почта есть в Kewbox, мы отправили на неё письмо со ссылкой. Она действует час.' };
    if (!email || !forgotAllowed('mail:' + email, 3)) return res.json(same);
    const found = auth.startReset(email);
    if (found.length) {
      const text = 'Вы (или кто-то другой) запросили сброс пароля в Kewbox.\n\n' +
        found.map((f) => 'Аккаунт «' + f.username + '»: ' + PUBLIC_URL + '/#reset=' + f.token).join('\n') +
        '\n\nСсылка действует 1 час и работает один раз. Если это были не вы — просто проигнорируйте письмо, пароль не изменится.';
      MAIL.send({ to: email, subject: 'Kewbox: сброс пароля', text }).catch((e) => console.error('Mail error:', e.message));
    }
    res.json(same);
  } catch (e) {
    console.error('Forgot error:', e);
    res.status(500).json({ success: false, error: 'Не удалось отправить письмо' });
  }
});

app.post('/api/auth/reset', (req, res) => {
  try {
    const ip = req.ip || 'unknown';
    if (!forgotAllowed('reset:' + ip, 20)) return res.status(429).json({ success: false, error: 'Слишком много попыток. Попробуйте через час.', code: 'rate' });
    const out = auth.finishReset((req.body || {}).token, (req.body || {}).password);
    if (out.error) return res.status(400).json({ success: false, error: out.error, code: out.code });
    res.json({ success: true });
  } catch (e) {
    console.error('Reset error:', e);
    res.status(500).json({ success: false, error: 'Не удалось сменить пароль' });
  }
});

app.post('/api/account/email', auth.requireAuth, (req, res) => {
  const out = auth.changeEmail(req.user.id, (req.body || {}).password, (req.body || {}).email, req.ip || 'unknown');
  if (out.error) return res.status(400).json({ success: false, error: out.error });
  res.json({ success: true, user: out.user });
});

app.post('/api/account/password', auth.requireAuth, (req, res) => {
  const token = auth.parseCookies(req.headers.cookie).kewbox_sid;
  const out = auth.changePassword(req.user.id, (req.body || {}).current, (req.body || {}).password, token, req.ip || 'unknown');
  if (out.error) return res.status(400).json({ success: false, error: out.error, code: out.code });
  res.json({ success: true });
});

// ---------- личные API-токены (управление: только из браузера, по сессии) ----------
app.get('/api/account/tokens', auth.requireAuth, (req, res) => {
  res.set('Cache-Control', 'no-store');
  res.json({ success: true, tokens: auth.listTokens(req.user.id) });
});
app.post('/api/account/tokens', auth.requireAuth, (req, res) => {
  const b = req.body || {};
  const out = auth.createToken(req.user.id, b.password, b.name, b.scopes, req.ip || 'unknown');
  if (out.error) return res.status(400).json({ success: false, error: out.error });
  res.set('Cache-Control', 'no-store');
  res.json({ success: true, token: out.token, info: out.info });
});
app.delete('/api/account/tokens/:id', auth.requireAuth, (req, res) => {
  if (!auth.revokeToken(req.user.id, req.params.id)) return res.status(404).json({ success: false, error: 'Токен не найден' });
  res.json({ success: true });
});

app.post('/api/auth/logout', (req, res) => {
  const token = auth.parseCookies(req.headers.cookie).kewbox_sid;
  if (token) { try { auth.q.dropSession.run(token); } catch (e) {} }
  auth.clearSessionCookie(res);
  res.json({ success: true });
});

// ---------- админка ----------
app.get('/api/admin/users', auth.requireAuth, auth.requireAdmin, (_req, res) => {
  res.json({ success: true, users: auth.listUsers(), stats: auth.stats(), limits: auth.limits });
});

app.patch('/api/admin/users/:id', auth.requireAuth, auth.requireAdmin, (req, res) => {
  const out = auth.updateUser(req.params.id, req.body || {});
  if (out.error) return res.status(400).json({ success: false, error: out.error });
  res.json({ success: true, user: out.user });
});

app.delete('/api/admin/users/:id', auth.requireAuth, auth.requireAdmin, (req, res) => {
  const out = auth.deleteUser(req.params.id);
  if (out.error) return res.status(400).json({ success: false, error: out.error });
  res.json({ success: true });
});

// ---------- хранилище JSON ----------
// Профиль выбирает браузер, но права на него проверяет сервер: раньше любой, кто
// дотянулся до порта, мог переписать чужой файл, просто подставив id в адрес.
// Ключ становится частью имени файла «<профиль>_<ключ>.json». Без подчёркивания в ключе пара
// (профиль «my», ключ «proj_links») не совпадёт с (профиль «my_proj», ключ «links») — иначе один
// пользователь мог бы перезаписать файл чужого профиля.
const KEY_RE = /^[a-zA-Z0-9-]{1,64}$/;
// На NTFS «Resources» и «resources» — один файл, поэтому ключ приводим к нижнему регистру
// (иначе /api/save/<профиль>/Resources обходил бы проверку лимитов) и принимаем только известные ключи.
const KNOWN_KEYS = new Set(['resources', 'favorites', 'collections', 'popular', 'links', 'quotes', 'hidden-categories', 'category-directory-order',
  'recent-categories', 'categories', 'custom-statuses', 'tasks', 'boards', 'active-board',
  'active-profile', 'theme', 'theme-style', 'theme-design', 'auto-theme', 'sync-auto', 'profiles', 'task-mode', 'task-hide-done',
  'stats-range', 'stats-metric', 'migrated-v2', 'favicons', 'auto-cat-redirect']);
const badKey = (req, res, next) => {
  if (!KEY_RE.test(req.params.key)) return res.status(400).json({ success: false, error: 'Недопустимый ключ' });
  req.params.key = req.params.key.toLowerCase();
  if (!KNOWN_KEYS.has(req.params.key)) return res.status(400).json({ success: false, error: 'Неизвестный ключ' });
  next();
};
const MAX_POPULAR = 500;
// Настройки-флажки весят байты; остальное ограничено, чтобы бесплатный аккаунт не мог забить диск.
const SMALL_KEYS = new Set(['active-board', 'active-profile', 'theme', 'theme-style', 'theme-design', 'auto-theme', 'sync-auto', 'task-mode', 'task-hide-done', 'stats-range', 'stats-metric', 'migrated-v2', 'favicons']);
const keyMaxBytes = (user, key) => SMALL_KEYS.has(key) ? 16 * 1024 : (user.isPro ? 9 * 1024 * 1024 : 1024 * 1024);

app.get('/api/load/:profileId/:key', auth.requireAuth, badKey, (req, res) => {
  const verdict = auth.checkAccess(req.user, req.params.profileId, 'read');
  if (!verdict.ok) return res.status(verdict.status).json(verdict.body);
  // Список профилей и общий профиль собираются на сервере: клиенту нельзя доверять
  // ни чужие id, ни отсутствие общей коллекции в списке. Это работает и когда файла
  // ещё нет — у нового аккаунта своей коллекции тоже не должно.
  const isProfileList = req.params.key === 'profiles' && /^g[a-f0-9]{12}$/.test(req.params.profileId);
  try {
    const filepath = dataPath(req.params.profileId, req.params.key);
    const got = readJsonRev(filepath);
    if (got.broken) { console.error('Повреждён файл данных:', filepath); return res.status(500).json({ success: false, error: 'Файл данных повреждён', code: 'broken' }); }
    let data = got.data;
    if (isProfileList) data = auth.sanitizeProfileList(req.user, data);
    res.set('Cache-Control', 'no-store');
    if (data === null) return res.json({ success: true, data: null, rev: got.rev });
    res.json({ success: true, data, rev: got.rev });
  } catch (error) {
    console.error('Load error:', error);
    res.status(500).json({ success: false, error: 'Ошибка сервера' });
  }
});

// Защита в глубину: интерфейс и так открывает ссылки только через safeURL, но в файл не должны попадать
// javascript:/data:/file: и т.п. Строки без схемы («github.com») старых данных не трогаем — они не разбираются как URL.
// strict (ресурсы): только http/https. Для быстрых ссылок и каталога — мягче: режем лишь исполняемые/локальные схемы,
// а mailto:, tg:, obsidian:// и т.п. из старых данных не должны блокировать сохранение всего списка.
const DANGEROUS_SCHEME = /^(javascript|vbscript|data|file|blob|about):$/;
function badResourceUrl(list, strict = true) {
  if (!Array.isArray(list)) return true; // список ресурсов — всегда массив; иначе проверка ссылок обходилась бы объектом
  for (const r of list) {
    // ресурсы и каталог — объекты { url }, быстрые ссылки — массивы [название, url, значок]
    const url = Array.isArray(r) ? r[1] : (r && typeof r === 'object' ? r.url : null);
    if (url == null || url === '') continue;
    if (typeof url !== 'string') return true;
    let u;
    try { u = new URL(url); } catch (e) { continue; }
    if (!strict) { if (DANGEROUS_SCHEME.test(u.protocol)) return true; continue; }
    if (u.protocol !== 'http:' && u.protocol !== 'https:') {
      if (/^(localhost|[\w-]+(\.[\w-]+)+):\d{1,5}([/?#]|$)/i.test(url.trim())) continue; // «localhost:3000/x» без схемы — не опасная схема
      return true;
    }
  }
  return false;
}

app.post('/api/save/:profileId/:key', auth.requireAuth, badKey, jsonBig, (req, res) => {
  const verdict = auth.checkAccess(req.user, req.params.profileId, 'write');
  if (!verdict.ok) return res.status(verdict.status).json(verdict.body);
  try {
    if (!Object.prototype.hasOwnProperty.call(req.body || {}, 'data')) {
      return res.status(400).json({ success: false, error: 'Поле data обязательно' });
    }
    let payload = req.body.data;
    if (req.params.key === 'resources' && (!Array.isArray(payload) || payload.some((r) => !r || typeof r !== 'object' || Array.isArray(r)))) {
      return res.status(400).json({ success: false, error: 'Неверный формат данных', code: 'bad-format' });
    }
    // На диск кладём уже проверенный список: без чужих id и с общим профилем на месте.
    if (req.params.key === 'profiles' && /^g[a-f0-9]{12}$/.test(req.params.profileId)) {
      payload = auth.sanitizeProfileList(req.user, payload);
    }
    const filepath = dataPath(req.params.profileId, req.params.key);
    const cur = readJsonRev(filepath);
    // Клиент присылает версию файла, на которой основаны его правки. Файл с тех пор изменился (другое устройство,
    // бот, расширение) — не перезаписываем, а отдаём текущие данные: клиент сольёт их со своими и повторит.
    // Без rev (старые клиенты, скрипты) — прежнее поведение «последняя запись побеждает».
    if (typeof req.body.rev === 'string' && req.body.rev !== cur.rev) {
      let data = cur.data;
      if (req.params.key === 'profiles' && /^g[a-f0-9]{12}$/.test(req.params.profileId)) data = auth.sanitizeProfileList(req.user, data);
      const body = { success: false, error: 'Данные изменились на другом устройстве', code: 'conflict', rev: cur.rev, data };
      if (req.params.key === 'resources') body.gone = readGone(req.params.profileId);
      res.set('Cache-Control', 'no-store');
      return res.status(409).json(body);
    }
    // Браузер присылает id ссылок, которые он уже видел. Ссылки в файле, которых он не видел (их добавили бот,
    // расширение или другое устройство после загрузки страницы), не теряем, а дописываем и возвращаем ему.
    let added = [];
    if (req.params.key === 'resources' && Array.isArray(payload) && Array.isArray(req.body.seen)) {
      const seen = new Set(req.body.seen.slice(0, 200000).filter((x) => typeof x === 'string'));
      const mine = new Set(payload.map((r) => r && r.id).filter(Boolean));
      const current = cur.data;
      if (Array.isArray(current)) added = current.filter((r) => r && typeof r.id === 'string' && !mine.has(r.id) && !seen.has(r.id));
      if (added.length) payload = payload.concat(added);
    }
    if (req.params.key === 'resources' || req.params.key === 'links' || req.params.key === 'popular') {
      const bad = badResourceUrl(payload, req.params.key === 'resources');
      if (bad) return res.status(400).json({ success: false, error: 'Недопустимая ссылка в ресурсах: разрешены только http и https', code: 'bad-url' });
    }
    if (req.params.key === 'popular' && (!Array.isArray(payload) || payload.length > MAX_POPULAR)) {
      return res.status(400).json({ success: false, error: 'Слишком много карточек каталога (максимум ' + MAX_POPULAR + ')', code: 'too-big' });
    }
    if (req.params.key === 'tasks' || req.params.key === 'boards') {
      if (req.params.profileId === 'shared' || (auth.q.profile.get(req.params.profileId) || {}).shared) return res.status(403).json({ success: false, error: 'В общем профиле нет задач', code: 'shared-tasks' });
    }
    const quota = auth.checkQuota(req.user, req.params.profileId, req.params.key, payload);
    if (quota) return res.status(quota.status).json(quota.body);
    // Новый профиль при первом сохранении занимает владельца, чтобы его не занял кто-то другой.
    if (verdict.claim) {
      try { auth.q.insertProfile.run(req.params.profileId, verdict.ownerId, verdict.name, 0); }
      catch (e) { /* параллельный запрос занял раньше — проверка доступа уже прошла */ }
    }
    const json = JSON.stringify(payload, null, 2);
    if (Buffer.byteLength(json) > keyMaxBytes(req.user, req.params.key)) return res.status(413).json({ success: false, error: 'Слишком много данных для одного раздела', code: 'too-big' });
    // Повреждённый файл не затираем молча — откладываем рядом, его можно будет восстановить вручную.
    if (cur.broken) { try { fs.renameSync(filepath, filepath + '.broken-' + Date.now()); } catch (e) {} }
    if (req.params.key === 'resources') noteGone(req.params.profileId, cur.data, payload);
    const tmp = filepath + '.tmp';
    fs.writeFileSync(tmp, json, 'utf8');
    fs.renameSync(tmp, filepath);
    scheduleGitSync();
    res.json(added.length ? { success: true, rev: revOf(json), added } : { success: true, rev: revOf(json) });
  } catch (error) {
    console.error('Save error:', error);
    res.status(500).json({ success: false, error: 'Ошибка сервера' });
  }
});

// Удаление профиля владельцем: файлы → .orphan (purgeOrphans сотрёт их через 30 дней), строка в базе — прочь.
app.delete('/api/profile/:profileId', auth.requireAuth, (req, res) => {
  const out = auth.deleteProfile(req.user, req.params.profileId);
  if (!out.ok) return res.status(out.status).json({ success: false, error: out.error });
  scheduleGitSync();
  res.json({ success: true });
});

app.get('/api/list/:profileId', auth.requireAuth, (req, res) => {
  const verdict = auth.checkAccess(req.user, req.params.profileId, 'read');
  if (!verdict.ok) return res.status(verdict.status).json(verdict.body);
  try {
    const prefix = sanitizeKey(req.params.profileId) + '_';
    const files = fs.readdirSync(DATA_DIR)
      .filter(f => f.startsWith(prefix) && f.endsWith('.json'))
      .map(f => f.slice(prefix.length, -5))
      .filter(k => KNOWN_KEYS.has(k));
    res.json({ success: true, keys: files });
  } catch (error) {
    console.error('List error:', error);
    res.status(500).json({ success: false, error: 'Ошибка сервера' });
  }
});

// ---------- /api/v1: для расширения браузера, бота и скриптов (Bearer-токен) ----------
function v1Profile(req, res, write) {
  const pid = String((req.method === 'GET' ? req.query.profile : (req.body || {}).profile) || auth.personalProfileId(req.user));
  const verdict = auth.checkAccess(req.user, pid, write ? 'write' : 'read');
  if (!verdict.ok) { res.status(verdict.status).json(verdict.body); return null; }
  return { pid, verdict };
}
app.get('/api/v1/me', auth.requireToken('any'), (req, res) => {
  res.json({ success: true, user: { username: req.user.username, plan: req.user.plan }, scopes: req.tokenScopes, defaultProfile: auth.personalProfileId(req.user) });
});
app.get('/api/v1/profiles', auth.requireToken('any'), (req, res) => {
  const list = auth.sanitizeProfileList(req.user, readJson(dataPath('g' + req.user.id, 'profiles')));
  res.json({ success: true, defaultProfile: auth.personalProfileId(req.user), profiles: list.filter((p) => !p.shared).map((p) => ({ id: p.id, name: p.name })) });
});
app.get('/api/v1/links', auth.requireToken('read'), (req, res) => {
  const hit = v1Profile(req, res, false);
  if (!hit) return;
  const list = readJson(dataPath(hit.pid, 'resources'));
  const q = String(req.query.q || '').trim().toLowerCase().slice(0, 100);
  const limitN = parseInt(req.query.limit, 10);
  const limit = Math.min(Math.max(Number.isFinite(limitN) ? limitN : 20, 1), 100);
  const out = [];
  for (const r of Array.isArray(list) ? list : []) {
    if (!r || typeof r.url !== 'string') continue;
    if (q && !((r.title || '') + ' ' + r.url + ' ' + (Array.isArray(r.tags) ? r.tags.join(' ') : '')).toLowerCase().includes(q)) continue;
    out.push({ id: r.id, title: r.title, url: r.url, tags: r.tags || [], cat: r.cat || '', added: r.added || null });
    if (out.length >= limit) break;
  }
  res.set('Cache-Control', 'no-store');
  res.json({ success: true, links: out });
});
// Общий путь добавления ссылки: /api/v1/links и Telegram-бот. Возвращает { status, body }.
function addLinkForUser(user, b) {
  const fail = (status, body) => ({ status, body });
  try {
    if (typeof b.url !== 'string') return fail(400, { success: false, error: 'Нужна ссылка http:// или https://', code: 'bad-url' });
    if (b.profile !== undefined && b.profile !== null && typeof b.profile !== 'string') return fail(400, { success: false, error: 'Неверный профиль' });
    const str = (v) => (typeof v === 'string' ? v : '');
    const url = BM.normalizeUrl(b.url);
    if (!url) return fail(400, { success: false, error: 'Нужна ссылка http:// или https://', code: 'bad-url' });
    // Профиль берём только из списка профилей пользователя: иначе расширение с устаревшей настройкой
    // складывало бы ссылки в удалённый профиль, которого нигде не видно.
    const own = botProfiles(Object.assign({}, user, { tgProfile: '' }));
    const asked = b.profile || own.current;
    // Чужой и общий профиль — отказ; свой, но удалённый из списка (или несуществующий) — основной профиль.
    const askedVerdict = auth.checkAccess(user, asked, 'write');
    if (!askedVerdict.ok) return fail(askedVerdict.status, askedVerdict.body);
    if (asked === 'shared' || (auth.q.profile.get(asked) || {}).shared) return fail(403, { success: false, error: 'В общий профиль ссылки добавляет администратор из интерфейса' });
    const pid = own.list.some((p) => p.id === asked) ? asked : own.current;
    const verdict = pid === asked ? askedVerdict : auth.checkAccess(user, pid, 'write');
    if (!verdict.ok) return fail(verdict.status, verdict.body);
    const list = readJson(dataPath(pid, 'resources')) || [];
    if (!Array.isArray(list)) return fail(500, { success: false, error: 'Файл ресурсов повреждён' });
    const key = BM.urlKey(url);
    const dup = list.find((r) => r && typeof r.url === 'string' && BM.urlKey(r.url) === key);
    if (dup) return { status: 200, body: { success: true, duplicate: true, link: { id: dup.id, title: dup.title, url: dup.url } } };
    let host = url; try { host = new URL(url).hostname.replace(/^www\./, ''); } catch (e) {}
    const tags = (Array.isArray(b.tags) ? b.tags : []).filter((t) => typeof t === 'string').slice(0, 5).map((t) => BM.sanitizeTitle(t, 30).toLowerCase()).filter(Boolean);
    const item = {
      id: require('crypto').randomUUID(), title: BM.sanitizeTitle(str(b.title), 120) || host, url,
      desc: BM.sanitizeTitle(str(b.desc), 300), cat: /^[a-z0-9-]{1,60}$/.test(String(b.cat || '')) ? b.cat : 'imported',
      tags: tags.length ? tags : [b.defaultTag || 'из расширения'], status: '', added: Date.now(),
    };
    const next = list.concat([item]);
    const quota = auth.checkQuota(user, pid, 'resources', next);
    if (quota) return fail(quota.status, quota.body);
    if (verdict.claim) { try { auth.q.insertProfile.run(pid, verdict.ownerId, verdict.name, 0); } catch (e) { /* уже занят — доступ проверен */ } }
    const filepath = dataPath(pid, 'resources');
    fs.writeFileSync(filepath + '.tmp', JSON.stringify(next, null, 2), 'utf8');
    fs.renameSync(filepath + '.tmp', filepath);
    scheduleGitSync();
    return { status: 200, body: { success: true, duplicate: false, link: { id: item.id, title: item.title, url: item.url } } };
  } catch (e) {
    console.error('add link error:', e);
    return fail(500, { success: false, error: 'Не удалось сохранить ссылку' });
  }
}
app.post('/api/v1/links', auth.requireToken('add'), (req, res) => {
  const body = Object.assign({}, req.body || {});
  delete body.defaultTag; // служебное поле только для бота
  const out = addLinkForUser(req.user, body);
  res.status(out.status).json(out.body);
});

// Профили, в которые бот может писать: свои (без общего). Выбранный, но удалённый профиль заменяется основным.
function botProfiles(user) {
  const list = auth.sanitizeProfileList(user, readJson(dataPath('g' + user.id, 'profiles'))).filter((p) => !p.shared).map((p) => ({ id: p.id, name: String(p.name || p.id).slice(0, 60) }));
  const main = auth.personalProfileId(user);
  const current = list.some((p) => p.id === user.tgProfile) ? user.tgProfile : (list.some((p) => p.id === main) ? main : (list[0] || { id: main }).id);
  return { list, current };
}
function botSetProfile(user, id) {
  const hit = botProfiles(user).list.find((p) => p.id === id);
  if (!hit) return null;
  auth.telegramSetProfile(user.id, id === auth.personalProfileId(user) ? '' : id);
  return hit;
}
// Для бота: поиск и последние ссылки из выбранного профиля пользователя.
function botLinks(user, filter, n) {
  const list = readJson(dataPath(botProfiles(user).current, 'resources'));
  const rows = (Array.isArray(list) ? list : []).filter((r) => r && typeof r.url === 'string' && r.title !== undefined);
  return rows.filter(filter).slice(-1000).sort((a, b) => (b.added || 0) - (a.added || 0)).slice(0, n)
    .map((r) => ({ title: String(r.title || r.url).slice(0, 120), url: r.url }));
}
function botRecent(user, n) { return botLinks(user, () => true, n); }
function botFind(user, q, n) {
  const needle = String(q).toLowerCase();
  return botLinks(user, (r) => (String(r.title || '') + ' ' + r.url + ' ' + (Array.isArray(r.tags) ? r.tags.join(' ') : '')).toLowerCase().includes(needle), n);
}
// Название страницы для бота: та же защита от SSRF, что у /api/metadata.
async function botPageTitle(user, href) {
  let target; try { target = new URL(href); } catch (e) { return ''; }
  if (netguard.checkTarget(target)) return '';
  const cached = netguard.cacheGet(target.href);
  if (cached) return cached.title || '';
  const rate = netguard.checkMetaRate(user.id);
  if (!rate.ok) return '';
  try {
    const r = await netguard.fetchPage(target.href, { totalMs: metaTotalMs });
    if (r.status >= 200 && r.status < 300 && /(text\/html|application\/xhtml)/i.test(r.type)) {
      const data = netguard.metaFrom(netguard.decodeHtml(r.buf, r.type));
      netguard.cacheSet(target.href, data);
      return data.title || '';
    }
  } catch (e) { /* без названия */ } finally { rate.release(); }
  return '';
}

const tgBot = telegram.createBot({
  token: process.env.KEWBOX_TELEGRAM_TOKEN, apiBase: process.env.KEWBOX_TELEGRAM_API, offsetFile: path.join(DATA_DIR, '_telegram-offset.json'),
  auth, addLink: (user, b) => addLinkForUser(user, Object.assign({ profile: botProfiles(user).current }, b)), profiles: botProfiles, setProfile: botSetProfile, findLinks: botFind, recentLinks: botRecent, pageTitle: botPageTitle,
  log: (m) => console.log('Telegram:', m),
  onStart: (name) => console.log('🤖 Telegram-бот: @' + name),
});
// Привязка чата: статус, одноразовый код (по паролю), отключение. Только из браузера, по сессии.
// ---------- Obsidian: своя папка заметок у каждого аккаунта ----------
// Заметки отдаёт локальная читалка, ключ аккаунта хранится здесь и наружу не уходит.
async function notesData(req, kind, query) {
  if (!['tree', 'note', 'search'].includes(kind)) return { status: 404, error: 'Не найдено' };
  const v = auth.vaultFor(req.user.id);
  if (!v) return { status: 404, error: 'Заметки не подключены' };
  if (kind === 'tree') return notes.tree(v.path);
  if (kind === 'note') return notes.note(v.path, String(query.path || ''));
  return notes.search(v.path, String(query.q || ''));
}

app.get('/api/vault', auth.requireAuth, async (req, res) => {
  const v = auth.vaultFor(req.user.id);
  if (!v) return res.json({ success: true, vault: null });
  const out = notes.tree(v.path);
  res.json({
    success: true,
    vault: { path: v.path, updatedAt: v.updatedAt, online: !out.error, notes: out.data ? out.data.total : null },
  });
});

app.put('/api/vault', auth.requireAuth, async (req, res) => {
  const check = notes.validatePath(req.body && req.body.path);
  if (check.error) return res.status(400).json({ success: false, error: check.error });
  const old = auth.vaultFor(req.user.id);
  const key = old ? old.key : notes.newKey();
  auth.setVault(req.user.id, check.path, key);
  const out = notes.tree(check.path);
  res.json({
    success: true,
    vault: { path: check.path, notes: out.data ? out.data.total : check.count, online: !out.error },
  });
});

app.delete('/api/vault', auth.requireAuth, async (req, res) => {
  auth.dropVault(req.user.id);
  res.json({ success: true });
});

app.post('/api/vault/check', auth.requireAuth, (req, res) => {
  const check = notes.validatePath(req.body && req.body.path);
  if (check.error) return res.status(400).json({ success: false, error: check.error });
  res.json({ success: true, path: check.path, notes: check.count });
});

// Личная выдача по сессии; те же данные по токену для расширения и бота.
app.get('/api/notes/:kind', auth.requireAuth, async (req, res) => {
  const out = await notesData(req, req.params.kind, req.query);
  if (out.error) return res.status(out.status || 503).json({ success: false, error: out.error });
  res.json({ success: true, data: out.data });
});

app.get('/api/v1/notes/:kind', auth.requireToken('read'), async (req, res) => {
  const out = await notesData(req, req.params.kind, req.query);
  if (out.error) return res.status(out.status || 503).json({ success: false, error: out.error });
  res.json({ success: true, data: out.data });
});

app.get('/api/account/telegram', auth.requireAuth, (req, res) => {
  res.set('Cache-Control', 'no-store');
  const st = auth.telegramStatus(req.user.id);
  const info = botProfiles(Object.assign({}, req.user, { tgProfile: st.profile }));
  res.json(Object.assign({ success: true, enabled: tgBot.enabled && !!tgBot.username, bot: tgBot.username }, st, { profile: info.current, profiles: info.list }));
});
app.post('/api/account/telegram/code', auth.requireAuth, (req, res) => {
  if (!tgBot.enabled || !tgBot.username) return res.status(400).json({ success: false, error: 'Бот не включён администратором' });
  const out = auth.telegramMakeCode(req.user.id, (req.body || {}).password, req.ip || 'unknown');
  if (out.error) return res.status(400).json({ success: false, error: out.error });
  res.set('Cache-Control', 'no-store');
  res.json({ success: true, code: out.code, expiresAt: out.expiresAt, bot: tgBot.username });
});
app.post('/api/account/telegram/profile', auth.requireAuth, (req, res) => {
  const hit = botSetProfile(req.user, String((req.body || {}).profile || ''));
  if (!hit) return res.status(400).json({ success: false, error: 'Такого профиля нет' });
  res.json({ success: true, profile: hit.id, name: hit.name });
});
app.delete('/api/account/telegram', auth.requireAuth, (req, res) => {
  auth.telegramUnlinkAll(req.user.id);
  res.json({ success: true });
});

// Без пути к данным: адрес отвечает без входа, а путь на диске посторонним знать незачем.
app.get('/api/health', (_req, res) => res.json({ success: true }));

// ---------- favicon-прокси с кэшем на диске ----------
// Браузер просит /api/favicon?d=github.com — сервер один раз скачивает значок,
// кладёт в cache/favicons и дальше отдаёт с диска (быстро, офлайн, без утечки адресов страницы).
const FAVICON_PROVIDERS = process.env.FAVICON_PROVIDER
  ? [process.env.FAVICON_PROVIDER]
  : ['https://www.google.com/s2/favicons?domain={d}&sz=64', 'https://icons.duckduckgo.com/ip3/{d}.ico'];
const missCache = new Map(); // домен -> время, когда не нашли (не долбим провайдера)

function fetchBuffer(url, redirects = 4, timeout = 6000) {
  return new Promise((resolve, reject) => {
    const lib = url.startsWith('https:') ? https : http;
    const req = lib.get(url, { headers: { 'User-Agent': 'Mozilla/5.0 Kewbox' }, timeout }, (r) => {
      if (r.statusCode >= 300 && r.statusCode < 400 && r.headers.location && redirects > 0) {
        r.resume();
        return resolve(fetchBuffer(new URL(r.headers.location, url).href, redirects - 1, timeout));
      }
      const chunks = []; let size = 0;
      r.on('data', (c) => { size += c.length; if (size > 512 * 1024) { req.destroy(); reject(new Error('too big')); } else chunks.push(c); });
      r.on('end', () => resolve({ status: r.statusCode, type: String(r.headers['content-type'] || ''), buf: Buffer.concat(chunks) }));
    });
    req.on('timeout', () => { req.destroy(); reject(new Error('timeout')); });
    req.on('error', reject);
  });
}

// ---------- метаданные сайта для автозаполнения ----------
// Сервер сам сходит на страницу и достанет название и описание, чтобы пользователю не приходилось
// вбивать их вручную. Вся защита от SSRF (внутренние адреса, редиректы, DNS rebinding, лимиты)
// живёт в netguard.js. Ошибки сети отдаём как пустой результат: автозаполнение не должно мешать.
const metaTotalMs = Number(process.env.KEWBOX_META_TOTAL_MS) || 8000;

app.get('/api/metadata', auth.requireAuth, async (req, res) => {
  const raw = String(req.query.url || '').trim();
  const bad = (msg) => res.status(400).json({ success: false, error: msg });
  if (!raw || raw.length > 2048 || /\s/.test(raw)) return bad('Не понял адрес');
  let target;
  try { target = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : 'https://' + raw); } catch (e) { return bad('Не понял адрес'); }
  const why = netguard.checkTarget(target);
  if (why) return bad(why);

  const rate = netguard.checkMetaRate(req.user.id);
  if (!rate.ok) {
    res.set('Retry-After', String(rate.retryAfter));
    return res.status(429).json({ success: false, error: 'Слишком часто, подождите немного' });
  }
  res.set('Cache-Control', 'no-store');
  const ctrl = new AbortController();
  res.on('close', () => { if (!res.writableFinished) ctrl.abort(); });
  try {
    const cached = netguard.cacheGet(target.href);
    if (cached) return res.json({ success: true, data: cached });
    const r = await netguard.fetchPage(target.href, { totalMs: metaTotalMs, signal: ctrl.signal });
    if (r.status >= 200 && r.status < 300 && /(text\/html|application\/xhtml)/i.test(r.type)) {
      const data = netguard.metaFrom(netguard.decodeHtml(r.buf, r.type));
      netguard.cacheSet(target.href, data);
      return res.json({ success: true, data });
    }
    if (r.status >= 300 && r.status < 400) return res.json({ success: true, data: { title: '', description: '' } });
    res.status(422).json({ success: false, error: 'Страница не отдала название' });
  } catch (e) {
    if (!res.headersSent) res.json({ success: true, data: { title: '', description: '' } });
  } finally {
    rate.release();
  }
});

// ---------- проверка мёртвых ссылок (PRO) ----------
// Клиент шлёт пачки до 5 адресов. «Мёртвая» — только 404/410 или несуществующий домен, и то лишь если это подтвердилось второй проверкой.
// Таймауты, 5xx, обрывы — «сомнительно» (сайт мог просто лежать). 401/403/429 и т.п. — «жива» (сайт отвечает, просто не пускает бота).
const LINKCHECK_BATCH = 5, LINKCHECK_PER_MIN = 150;
const linkcheckTotalMs = Number(process.env.KEWBOX_LINKCHECK_TOTAL_MS) || 7000;
const linkcheckState = new Map(); // userId -> { hits: [время], active }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function probeLink(href, signal) {
  try {
    const r = await netguard.fetchPage(href, { totalMs: linkcheckTotalMs, idleMs: 5000, maxBytes: 1024, signal });
    if (r.status === 404 || r.status === 410) return { state: 'dead', status: r.status, reason: 'Страница не найдена (' + r.status + ')' };
    if (r.status >= 500) return { state: 'doubt', status: r.status, reason: 'Ошибка сайта (' + r.status + ')' };
    return { state: 'ok', status: r.status };
  } catch (e) {
    if (e.code === 'ENOTFOUND' || e.code === 'ENODATA') return { state: 'dead', reason: 'Домен не существует' };
    if (e.code === 'EBLOCKED' || e.code === 'EPRIVATE' || e.code === 'EBADURL') return { state: 'doubt', reason: 'Адрес нельзя проверить с сервера' };
    if (e.code === 'EABORT') return { state: 'doubt', reason: 'Отменено' };
    return { state: 'doubt', reason: e.code === 'ETOTAL' || e.code === 'EIDLE' ? 'Сайт не отвечает' : 'Не удалось подключиться' };
  }
}
async function checkLink(href, signal) {
  const first = await probeLink(href, signal);
  if (first.state !== 'dead') return first;
  await sleep(Number(process.env.KEWBOX_LINKCHECK_RETRY_MS) || 1500);
  const second = await probeLink(href, signal);
  return second.state === 'dead' ? second : (second.state === 'ok' ? second : { state: 'doubt', reason: 'Результат нестабилен' });
}
app.post('/api/linkcheck', auth.requireAuth, auth.requirePro, async (req, res) => {
  const urls = req.body && req.body.urls;
  if (!Array.isArray(urls) || !urls.length || urls.length > LINKCHECK_BATCH || urls.some((u) => typeof u !== 'string' || u.length > 2048)) {
    return res.status(400).json({ success: false, error: 'Нужно от 1 до ' + LINKCHECK_BATCH + ' адресов' });
  }
  const now = Date.now(), key = String(req.user.id);
  let st = linkcheckState.get(key);
  if (!st) { st = { hits: [], active: 0 }; linkcheckState.set(key, st); }
  st.hits = st.hits.filter((t) => now - t < 60000);
  if (st.active >= 1 || st.hits.length + urls.length > LINKCHECK_PER_MIN) {
    res.set('Retry-After', '5');
    return res.status(429).json({ success: false, error: 'Слишком часто, подождите немного' });
  }
  for (let i = 0; i < urls.length; i++) st.hits.push(now);
  st.active++;
  res.set('Cache-Control', 'no-store');
  const ctrl = new AbortController();
  res.on('close', () => { if (!res.writableFinished) ctrl.abort(); });
  try {
    const results = await Promise.all(urls.map(async (u) => {
      let target;
      try { target = new URL(u); } catch (e) { return { url: u, state: 'doubt', reason: 'Неверный адрес' }; }
      const why = netguard.checkTarget(target);
      if (why) return { url: u, state: 'doubt', reason: 'Адрес нельзя проверить с сервера' };
      return Object.assign({ url: u }, await checkLink(target.href, ctrl.signal));
    }));
    res.json({ success: true, results });
  } catch (e) {
    if (!res.headersSent) res.status(500).json({ success: false, error: 'Не получилось проверить' });
  } finally {
    st.active = Math.max(0, st.active - 1);
  }
});

const faviconCountCache = { n: -1, t: 0 };
function faviconCount() {
  if (faviconCountCache.n < 0 || Date.now() - faviconCountCache.t > 600000) {
    try { faviconCountCache.n = fs.readdirSync(CACHE_DIR).length / 2; } catch (e) { faviconCountCache.n = 0; }
    faviconCountCache.t = Date.now();
  }
  return faviconCountCache.n;
}
app.get('/api/favicon', auth.requireAuth, async (req, res) => {
  const d = String(req.query.d || '').toLowerCase();
  if (!/^[a-z0-9]([a-z0-9.-]{0,251}[a-z0-9])?$/.test(d) || d.indexOf('.') === -1 || /^[\d.]+$/.test(d)) return res.status(404).end();
  const file = path.join(CACHE_DIR, 'f_' + d + '.bin');
  const meta = path.join(CACHE_DIR, 'f_' + d + '.type');
  const IMG_RE = /^image\/(png|x-icon|vnd\.microsoft\.icon|gif|jpeg|webp)$/i;
  const send = (buf, type) => { res.set({ 'Content-Type': IMG_RE.test(type) ? type : 'image/png', 'Cache-Control': 'public, max-age=604800', 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "default-src 'none'; sandbox" }); res.send(buf); };
  try {
    if (fs.existsSync(file)) return send(fs.readFileSync(file), fs.existsSync(meta) ? fs.readFileSync(meta, 'utf8') : 'image/png');
    if (missCache.has(d) && Date.now() - missCache.get(d) < 10 * 60 * 1000) return res.status(404).end();
    for (const tpl of FAVICON_PROVIDERS) {
      try {
        const r = await fetchBuffer(tpl.replace('{d}', encodeURIComponent(d)));
        const type = r.type.split(';')[0].trim();
        if (r.status === 200 && r.buf.length > 0 && r.buf.length <= 200 * 1024 && IMG_RE.test(type)) {
          // Кэш не раздуваем бесконечно: после 5000 значков отдаём без записи на диск.
          if (faviconCount() < 5000) { fs.writeFileSync(file, r.buf); fs.writeFileSync(meta, type); faviconCountCache.n++; }
          return send(r.buf, r.type.split(';')[0]);
        }
      } catch (e) { /* пробуем следующего провайдера */ }
    }
    missCache.set(d, Date.now());
    res.status(404).end();
  } catch (e) {
    res.status(500).end();
  }
});

// ---------- синхронизация данных через GitHub (git в папке data/) ----------
// Это функция тарифа PRO, но она забирает в git всю папку data/ — данные всех аккаунтов этого сервера.
// Поэтому запускает её только администратор: иначе любой PRO мог бы сделать git reset --hard чужих данных.
let syncBusy = false;
function git(args, opts = {}) {
  return new Promise((resolve, reject) => {
    execFile('git', args, {
      cwd: DATA_DIR, timeout: opts.timeout || 60000, windowsHide: true, maxBuffer: 4 * 1024 * 1024,
      env: Object.assign({}, process.env, { GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C' })
    }, (err, stdout, stderr) => {
      if (err) { err.stderr = String(stderr || ''); err.stdout = String(stdout || ''); return reject(err); }
      resolve(String(stdout || '').trim());
    });
  });
}
const isRepo = () => fs.existsSync(path.join(DATA_DIR, '.git'));
// База аккаунтов (хэши паролей и токенов) не должна попадать в git: одного «git rm --cached» мало, следующий «git add -A» вернёт её обратно.
function ensureGitIgnore() {
  const f = path.join(DATA_DIR, '.gitignore');
  let cur = ''; try { cur = fs.readFileSync(f, 'utf8'); } catch (e) {}
  const have = new Set(cur.split(/\r?\n/).map((x) => x.trim()));
  const add = ['*.tmp', 'kewbox.db*', '_backup-*/', '_autobackup-*/', '*.orphan', '*.broken-*', '_userbackup/'].filter((x) => !have.has(x));
  if (add.length) fs.writeFileSync(f, (cur && !cur.endsWith('\n') ? cur + '\n' : cur) + add.join('\n') + '\n');
}
const ID = ['-c', 'user.name=Kewbox', '-c', 'user.email=kewbox@localhost'];

app.get('/api/sync/status', auth.requireAuth, auth.requirePro, auth.requireAdmin, async (_req, res) => {
  try {
    await git(['--version']);
  } catch (e) { return res.json({ success: true, git: false, repo: false, hint: 'Git не найден. Установи Git for Windows: https://git-scm.com/download/win' }); }
  if (!isRepo()) return res.json({ success: true, git: true, repo: false, hint: 'Папка data/ ещё не подключена к GitHub. Запусти setup-github-sync.bat' });
  try {
    const remote = await git(['remote', 'get-url', 'origin']).catch(() => '');
    const branch = await git(['rev-parse', '--abbrev-ref', 'HEAD']).catch(() => '');
    const dirty = (await git(['status', '--porcelain'])).split('\n').filter(Boolean).length;
    const last = await git(['log', '-1', '--format=%cI']).catch(() => '');
    res.json({ success: true, git: true, repo: true, remote: remote.replace(/\/\/[^@/]+@/, '//'), branch, dirty, last });
  } catch (e) { res.json({ success: false, error: e.stderr || e.message }); }
});

app.post('/api/sync', auth.requireAuth, auth.requirePro, auth.requireAdmin, async (_req, res) => {
  if (syncBusy) return res.status(409).json({ success: false, error: 'Синхронизация уже идёт' });
  if (!isRepo()) return res.status(400).json({ success: false, error: 'Папка data/ не подключена к GitHub. Запусти setup-github-sync.bat' });
  syncBusy = true;
  const log = [];
  try {
    ensureGitIgnore();
    await git(['rm', '-r', '--cached', '--ignore-unmatch', '-q', 'kewbox.db', 'kewbox.db-wal', 'kewbox.db-shm', 'kewbox.db-journal']).catch(() => {});
    await git(['add', '-A']);
    let committed = false;
    if ((await git(['status', '--porcelain'])).trim()) {
      await git(ID.concat(['commit', '-m', 'Kewbox sync ' + new Date().toISOString()]));
      committed = true; log.push('Локальные изменения сохранены в коммит');
    }
    const remote = await git(['remote']).catch(() => '');
    if (!remote.trim()) throw Object.assign(new Error('Не задан remote (адрес репозитория GitHub)'), { stderr: '' });
    const before = await git(['rev-parse', 'HEAD']).catch(() => '');
    const remoteHeads = await git(['ls-remote', '--heads', 'origin']);
    let pulled = false;
    if (remoteHeads.trim()) {
      try {
        await git(ID.concat(['pull', '--rebase', '--autostash', 'origin', await git(['rev-parse', '--abbrev-ref', 'HEAD'])]), { timeout: 90000 });
      } catch (e) {
        await git(['rebase', '--abort']).catch(() => {});
        return res.status(409).json({ success: false, conflict: true, error: 'Конфликт: данные изменены и здесь, и на GitHub. Ничего не потеряно — открой папку data в Git и разреши конфликт (см. SYNC-GITHUB.md).', detail: (e.stderr || e.message).slice(0, 400) });
      }
      const after = await git(['rev-parse', 'HEAD']).catch(() => '');
      pulled = !!before && before !== after;
      if (pulled) log.push('Получены изменения с GitHub');
    }
    await git(['push', '-u', 'origin', 'HEAD'], { timeout: 90000 });
    log.push('Отправлено на GitHub');
    res.json({ success: true, pulled, committed, log });
  } catch (e) {
    const msg = String(e.stderr || e.message || e);
    let human = msg.slice(0, 400);
    if (/Authentication failed|could not read Username|terminal prompts disabled|403|401/i.test(msg)) human = 'GitHub не принял вход. Выполни setup-github-sync.bat ещё раз или один раз сделай git push вручную в папке data — Windows запомнит пароль/токен.';
    else if (/Could not resolve host|unable to access|Failed to connect/i.test(msg)) human = 'Нет связи с GitHub (проверь интернет).';
    res.status(500).json({ success: false, error: human });
  } finally { syncBusy = false; }
});

// разрешение конфликта целиком в одну из сторон
app.post('/api/sync/resolve', auth.requireAuth, auth.requirePro, auth.requireAdmin, async (req, res) => {
  const strategy = req.body && req.body.strategy;
  if (!isRepo()) return res.status(400).json({ success: false, error: 'Папка data/ не подключена к GitHub' });
  if (syncBusy) return res.status(409).json({ success: false, error: 'Синхронизация уже идёт' });
  syncBusy = true;
  try {
    const branch = await git(['rev-parse', '--abbrev-ref', 'HEAD']);
    await git(['rebase', '--abort']).catch(() => {});
    ensureGitIgnore();
    await git(['rm', '-r', '--cached', '--ignore-unmatch', '-q', 'kewbox.db', 'kewbox.db-wal', 'kewbox.db-shm', 'kewbox.db-journal']).catch(() => {});
    await git(['add', '-A']);
    if ((await git(['status', '--porcelain'])).trim()) await git(ID.concat(['commit', '-m', 'Kewbox sync ' + new Date().toISOString()]));
    await git(['fetch', 'origin', branch], { timeout: 90000 });
    if (strategy === 'remote') {
      await git(['reset', '--hard', 'origin/' + branch]);
      return res.json({ success: true, pulled: true, log: ['Взяты данные с GitHub, локальные изменения отброшены'] });
    }
    if (strategy === 'local') {
      await git(['push', '--force-with-lease', '-u', 'origin', 'HEAD'], { timeout: 90000 });
      return res.json({ success: true, pulled: false, log: ['Твои данные отправлены на GitHub вместо старых'] });
    }
    res.status(400).json({ success: false, error: 'strategy: local | remote' });
  } catch (e) {
    res.status(500).json({ success: false, error: String(e.stderr || e.message).slice(0, 400) });
  } finally { syncBusy = false; }
});

// ---------- автобэкап JSON-данных (управляет админ) ----------
// Копии лежат рядом с данными: это откат от ошибки, а не защита от потери диска.
// kewbox.db (пароли, сессии) и служебные файлы в копию не попадают.
// Для другой папки данных (KEWBOX_DATA_DIR, например у автотестов) — свой файл настроек,
// иначе тесты на временной папке переключали бы настоящие автобэкап и отправку на GitHub.
const BACKUP_CFG = path.join(CACHE_DIR, path.resolve(DATA_DIR) === path.join(__dirname, 'data') ? 'backup-config.json'
  : 'backup-config-' + require('crypto').createHash('sha1').update(path.resolve(DATA_DIR)).digest('hex').slice(0, 10) + '.json');
const BACKUP_DIR_RE = /^_autobackup-\d{8}(-\d{4})?(-\d{1,3})?$/;
// Вторая копия — в отдельной папке и ВМЕСТЕ с kewbox.db (аккаунты, пароли, сессии). Туда по умолчанию кладём рядом с проектом;
// лучше указать другой диск или облачную папку: KEWBOX_BACKUP_DIR. В GitHub kewbox.db не уходит (там хэши паролей).
const EXT_BACKUP_DIR = process.env.KEWBOX_BACKUP_DIR
  || (path.resolve(DATA_DIR) === path.join(__dirname, 'data') ? path.join(__dirname, 'backups') : path.resolve(DATA_DIR) + '-backups');
const EXT_BACKUP_RE = /^kewbox-\d{8}-\d{6}(-\d{1,3})?$/;
const extBackupDirs = () => { try { return fs.readdirSync(EXT_BACKUP_DIR, { withFileTypes: true }).filter((d) => d.isDirectory() && EXT_BACKUP_RE.test(d.name)).map((d) => d.name).sort(); } catch (e) { return []; } };
function extBackupNow(keep) {
  const now = new Date(), p2 = (n) => String(n).padStart(2, '0');
  const base = 'kewbox-' + now.getFullYear() + p2(now.getMonth() + 1) + p2(now.getDate()) + '-' + p2(now.getHours()) + p2(now.getMinutes()) + p2(now.getSeconds());
  const exist = extBackupDirs();
  let name = base, n = 1;
  while (exist.includes(name)) name = base + '-' + (n++);
  const tmp = path.join(EXT_BACKUP_DIR, name + '.tmp');
  fs.rmSync(tmp, { recursive: true, force: true });
  fs.mkdirSync(tmp, { recursive: true });
  for (const f of fs.readdirSync(DATA_DIR, { withFileTypes: true })) {
    if (f.isFile() && f.name.endsWith('.json')) fs.copyFileSync(path.join(DATA_DIR, f.name), path.join(tmp, f.name));
  }
  // VACUUM INTO даёт целый, согласованный файл базы даже во время работы сервера (простое копирование могло бы поймать половину записи).
  auth.db.prepare('VACUUM INTO ?').run(path.join(tmp, 'kewbox.db'));
  fs.renameSync(tmp, path.join(EXT_BACKUP_DIR, name));
  const all = extBackupDirs();
  const old = (d) => { try { return Date.now() - fs.statSync(path.join(EXT_BACKUP_DIR, d)).mtimeMs > RETAIN_MS; } catch (e) { return false; } };
  for (const d of all.filter((d, i) => i < all.length - keep || old(d))) fs.rmSync(path.join(EXT_BACKUP_DIR, d), { recursive: true, force: true });
  return name;
}
let backupBusy = false;
const RETAIN_MS = 90 * 24 * 3600000;
// Файлы удалённых аккаунтов (*.orphan) держим 30 дней — на случай ошибочного удаления, потом стираем.
function purgeOrphans() {
  try {
    for (const f of fs.readdirSync(DATA_DIR)) {
      if (!f.endsWith('.orphan')) continue;
      const p = path.join(DATA_DIR, f);
      if (Date.now() - fs.statSync(p).mtimeMs > 30 * 24 * 3600000) fs.rmSync(p, { force: true });
    }
  } catch (e) { console.error('Очистка удалённых аккаунтов:', e.message); }
}
setInterval(purgeOrphans, 3600000).unref();
setTimeout(purgeOrphans, 10000).unref();
function readBackupCfg() {
  let c = {};
  try { c = JSON.parse(fs.readFileSync(BACKUP_CFG, 'utf8')); } catch (e) {}
  return {
    enabled: c.enabled === true,
    intervalMin: Number.isInteger(c.intervalMin) && c.intervalMin >= 15 && c.intervalMin <= 10080 ? c.intervalMin : 360,
    keep: Number.isInteger(c.keep) && c.keep >= 1 && c.keep <= 60 ? c.keep : 7,
    last: typeof c.last === 'string' ? c.last : null,
    lastError: typeof c.lastError === 'string' ? c.lastError : null,
    gitAuto: c.gitAuto === true,
    gitLast: typeof c.gitLast === 'string' ? c.gitLast : null,
    gitError: typeof c.gitError === 'string' ? c.gitError : null,
  };
}
function writeAtomic(file, text) { fs.writeFileSync(file + '.tmp', text); fs.renameSync(file + '.tmp', file); }
function writeBackupCfg(c) { try { writeAtomic(BACKUP_CFG, JSON.stringify(c)); } catch (e) { console.error('backup cfg:', e.message); } }
const backupDirs = () => fs.readdirSync(DATA_DIR, { withFileTypes: true }).filter((d) => d.isDirectory() && BACKUP_DIR_RE.test(d.name)).map((d) => d.name).sort();
function backupNow() {
  const cfg = readBackupCfg();
  backupBusy = true;
  try {
    const now = new Date(), p2 = (n) => String(n).padStart(2, '0');
    const day = '' + now.getFullYear() + p2(now.getMonth() + 1) + p2(now.getDate());
    const taken = backupDirs();
    let name = '_autobackup-' + day;
    if (taken.includes(name)) name += '-' + p2(now.getHours()) + p2(now.getMinutes());
    for (let n = 1, base = name; taken.includes(name); n++) name = base + '-' + n;
    const dir = path.join(DATA_DIR, name);
    const tmp = dir + '.tmp';
    fs.rmSync(tmp, { recursive: true, force: true });
    fs.mkdirSync(tmp, { recursive: true });
    let files = 0;
    for (const f of fs.readdirSync(DATA_DIR, { withFileTypes: true })) {
      if (!f.isFile() || !f.name.endsWith('.json')) continue;
      fs.copyFileSync(path.join(DATA_DIR, f.name), path.join(tmp, f.name)); files++;
    }
    fs.renameSync(tmp, dir);
    const all = backupDirs();
    // Политика обещает: в копиях данные живут не дольше 90 дней.
    const old = (d) => { try { return Date.now() - fs.statSync(path.join(DATA_DIR, d)).mtimeMs > RETAIN_MS; } catch (e) { return false; } };
    const drop = all.filter((d, i) => i < all.length - cfg.keep || old(d));
    for (const d of drop) if (BACKUP_DIR_RE.test(d)) fs.rmSync(path.join(DATA_DIR, d), { recursive: true, force: true });
    let ext = null, extError = null;
    try { ext = extBackupNow(cfg.keep); } catch (e) { extError = String(e.message).slice(0, 200); console.error('Копия в отдельную папку не удалась:', e.message); }
    writeBackupCfg(Object.assign(cfg, { last: now.toISOString(), lastError: extError }));
    return { dir: name, files, removed: drop.length, ext, extError };
  } catch (e) {
    writeBackupCfg(Object.assign(cfg, { lastError: String(e.message).slice(0, 200) }));
    throw e;
  } finally { backupBusy = false; }
}
function backupTick() {
  const cfg = readBackupCfg();
  if (!cfg.enabled || backupBusy) return;
  if (cfg.last && Date.now() - Date.parse(cfg.last) < cfg.intervalMin * 60000) return;
  try { backupNow(); } catch (e) { console.error('Автобэкап не удался:', e.message); }
}
setInterval(backupTick, 60000).unref();
setTimeout(backupTick, 5000).unref();

app.get('/api/backup/status', auth.requireAuth, auth.requireAdmin, (_req, res) => {
  const cfg = readBackupCfg();
  const dirs = backupDirs();
  res.set('Cache-Control', 'no-store');
  res.json(Object.assign({ success: true, count: dirs.length, dirs: dirs.slice(-10), extDir: EXT_BACKUP_DIR, extCount: extBackupDirs().length }, cfg));
});
app.post('/api/backup/config', auth.requireAuth, auth.requireAdmin, (req, res) => {
  const b = req.body || {}, cfg = readBackupCfg();
  if (b.enabled !== undefined) { if (typeof b.enabled !== 'boolean') return res.status(400).json({ success: false, error: 'enabled: true | false' }); cfg.enabled = b.enabled; }
  if (b.gitAuto !== undefined) { if (typeof b.gitAuto !== 'boolean') return res.status(400).json({ success: false, error: 'gitAuto: true | false' }); cfg.gitAuto = b.gitAuto; if (b.gitAuto) scheduleGitSync(); }
  if (b.intervalMin !== undefined) { if (!Number.isInteger(b.intervalMin) || b.intervalMin < 15 || b.intervalMin > 10080) return res.status(400).json({ success: false, error: 'Интервал: от 15 до 10080 минут' }); cfg.intervalMin = b.intervalMin; }
  if (b.keep !== undefined) { if (!Number.isInteger(b.keep) || b.keep < 1 || b.keep > 60) return res.status(400).json({ success: false, error: 'Хранить копий: от 1 до 60' }); cfg.keep = b.keep; }
  writeBackupCfg(cfg);
  res.json(Object.assign({ success: true }, cfg));
});
app.post('/api/backup/run', auth.requireAuth, auth.requireAdmin, (_req, res) => {
  if (backupBusy) return res.status(409).json({ success: false, error: 'Копия уже создаётся' });
  try { res.json(Object.assign({ success: true }, backupNow())); }
  catch (e) { res.status(500).json({ success: false, error: String(e.message).slice(0, 200) }); }
});

// ---------- личный бэкап PRO-пользователя ----------
// Копия только его собственных файлов (личные профили и настройки). Лежит в data/_userbackup/<id аккаунта>/<дата>/.
// Чужие данные в копию не попадают и при восстановлении не затрагиваются. Git и общий автобэкап админа — отдельная вещь.
const USER_BACKUP_DIR = path.join(DATA_DIR, '_userbackup');
const USER_BACKUP_KEEP = 5;
const USER_SNAP_RE = /^\d{8}-\d{6}(-\d{1,3})?$/;
const USER_ID_RE = /^[a-f0-9]{6,64}$/;
const userBackupBusy = new Set();
const userBackupRoot = (user) => path.join(USER_BACKUP_DIR, user.id);
function userBackupCfg(root) {
  let c = {};
  try { c = JSON.parse(fs.readFileSync(path.join(root, 'config.json'), 'utf8')); } catch (e) {}
  return { auto: c.auto === true, last: typeof c.last === 'string' ? c.last : null };
}
function writeUserBackupCfg(root, c) { fs.mkdirSync(root, { recursive: true }); writeAtomic(path.join(root, 'config.json'), JSON.stringify(c)); }
const userSnaps = (root) => { try { return fs.readdirSync(root, { withFileTypes: true }).filter((d) => d.isDirectory() && USER_SNAP_RE.test(d.name)).map((d) => d.name).sort(); } catch (e) { return []; } };
// Файлы, которые принадлежат этому аккаунту: g<id>_*.json и <его профиль>_*.json с известным ключом.
function userOwnedFile(user, fileName) {
  if (!fileName.endsWith('.json') || !/^[A-Za-z0-9_:-]+\.json$/.test(fileName)) return false;
  const prefixes = ['g' + user.id + '_'].concat(auth.q.ownedProfiles.all(user.id).filter((p) => !p.shared).map((p) => p.id + '_'));
  return prefixes.some((pre) => fileName.startsWith(pre) && KNOWN_KEYS.has(fileName.slice(pre.length, -5).toLowerCase()));
}
function sameDirFiles(a, b) {
  try {
    const fa = fs.readdirSync(a).sort(), fb = fs.readdirSync(b).sort();
    if (fa.join('\n') !== fb.join('\n')) return false;
    return fa.every((f) => fs.readFileSync(path.join(a, f)).equals(fs.readFileSync(path.join(b, f))));
  } catch (e) { return false; }
}
function userBackupNow(user, protect) {
  const root = userBackupRoot(user);
  const now = new Date(), p2 = (n) => String(n).padStart(2, '0');
  const base = '' + now.getFullYear() + p2(now.getMonth() + 1) + p2(now.getDate()) + '-' + p2(now.getHours()) + p2(now.getMinutes()) + p2(now.getSeconds());
  const exist = userSnaps(root);
  let name = base, n = 1;
  while (exist.includes(name)) name = base + '-' + (n++);
  const tmp = path.join(root, name + '.tmp');
  fs.rmSync(tmp, { recursive: true, force: true });
  fs.mkdirSync(tmp, { recursive: true });
  let files = 0;
  for (const f of fs.readdirSync(DATA_DIR, { withFileTypes: true })) {
    if (!f.isFile() || !userOwnedFile(user, f.name)) continue;
    fs.copyFileSync(path.join(DATA_DIR, f.name), path.join(tmp, f.name)); files++;
  }
  // Такое состояние уже лежит в одной из копий — новую не делаем: иначе каждое нажатие (и каждое восстановление
  // со страховочной копией) вытесняло бы из пяти хранимых старые, нужные копии одинаковыми.
  const twin = exist.slice().reverse().find((d) => sameDirFiles(tmp, path.join(root, d)));
  if (twin) {
    fs.rmSync(tmp, { recursive: true, force: true });
    writeUserBackupCfg(root, Object.assign(userBackupCfg(root), { last: now.toISOString() }));
    return { name: twin, files, unchanged: true };
  }
  fs.renameSync(tmp, path.join(root, name));
  const all = userSnaps(root).filter((d) => d !== protect);
  const drop = all.slice(0, Math.max(0, all.length - (USER_BACKUP_KEEP - (protect ? 1 : 0))));
  for (const d of drop) fs.rmSync(path.join(root, d), { recursive: true, force: true });
  writeUserBackupCfg(root, Object.assign(userBackupCfg(root), { last: now.toISOString() }));
  return { name, files };
}
app.get('/api/mybackup', auth.requireAuth, auth.requirePro, (req, res) => {
  const root = userBackupRoot(req.user), cfg = userBackupCfg(root);
  res.set('Cache-Control', 'no-store');
  res.json({ success: true, auto: cfg.auto, last: cfg.last, keep: USER_BACKUP_KEEP, snaps: userSnaps(root).reverse() });
});
app.post('/api/mybackup', auth.requireAuth, auth.requirePro, (req, res) => {
  if (userBackupBusy.has(req.user.id)) return res.status(409).json({ success: false, error: 'Копия уже создаётся' });
  userBackupBusy.add(req.user.id);
  try { res.json(Object.assign({ success: true }, userBackupNow(req.user))); }
  catch (e) { res.status(500).json({ success: false, error: String(e.message).slice(0, 200) }); }
  finally { userBackupBusy.delete(req.user.id); }
});
app.post('/api/mybackup/config', auth.requireAuth, auth.requirePro, (req, res) => {
  const b = req.body || {};
  if (typeof b.auto !== 'boolean') return res.status(400).json({ success: false, error: 'auto: true | false' });
  const root = userBackupRoot(req.user);
  writeUserBackupCfg(root, Object.assign(userBackupCfg(root), { auto: b.auto }));
  res.json({ success: true, auto: b.auto });
});
app.post('/api/mybackup/restore', auth.requireAuth, auth.requirePro, (req, res) => {
  const name = (req.body || {}).name;
  if (typeof name !== 'string' || !USER_SNAP_RE.test(name)) return res.status(400).json({ success: false, error: 'Недопустимое имя копии' });
  const root = userBackupRoot(req.user), dir = path.join(root, name);
  if (!userSnaps(root).includes(name)) return res.status(404).json({ success: false, error: 'Копия не найдена' });
  if (userBackupBusy.has(req.user.id)) return res.status(409).json({ success: false, error: 'Копия уже создаётся' });
  userBackupBusy.add(req.user.id);
  try {
    const safety = userBackupNow(req.user, name); // перед восстановлением сохраняем текущее состояние
    let restored = 0;
    for (const f of fs.readdirSync(dir)) {
      if (!userOwnedFile(req.user, f)) continue; // берём только то, что принадлежит этому аккаунту
      const dst = path.join(DATA_DIR, f), tmp = dst + '.tmp';
      // Ссылки, которые восстановление убирает, записываем в удалённые, а вернувшиеся — вычёркиваем оттуда:
      // иначе устройство с открытой старой вкладкой при следующем сохранении вернуло бы убранное.
      const resM = /^(.+)_resources\.json$/.exec(f), before = resM ? readJson(dst) : null;
      fs.copyFileSync(path.join(dir, f), tmp);
      fs.renameSync(tmp, dst); restored++;
      if (resM) { const after = readJson(dst); if (Array.isArray(after)) noteGone(resM[1], before, after); }
    }
    scheduleGitSync();
    res.json({ success: true, restored, safety: safety.unchanged ? null : safety.name });
  } catch (e) { res.status(500).json({ success: false, error: String(e.message).slice(0, 200) }); }
  finally { userBackupBusy.delete(req.user.id); }
});
// Автокопия раз в сутки для тех, у кого включена (и пока у них PRO).
function userBackupTick() {
  let ids = [];
  try { ids = fs.readdirSync(USER_BACKUP_DIR).filter((d) => USER_ID_RE.test(d)); } catch (e) { return; }
  for (const id of ids) {
    try {
      const row = auth.q.userById.get(id);
      if (!row || row.disabled || (row.plan !== 'pro' && row.role !== 'admin') || userBackupBusy.has(id)) continue;
      const cfg = userBackupCfg(path.join(USER_BACKUP_DIR, id));
      if (!cfg.auto || (cfg.last && Date.now() - Date.parse(cfg.last) < 24 * 3600 * 1000)) continue;
      userBackupBusy.add(id);
      try { userBackupNow({ id }); } finally { userBackupBusy.delete(id); }
    } catch (e) { console.error('Личный бэкап не удался:', e.message); }
  }
}
setInterval(userBackupTick, 10 * 60000).unref();

// Фоновая отправка на GitHub после каждого сохранения (включает админ). Копит правки ~20 с и отправляет одним коммитом.
let gitSyncTimer = null;
function scheduleGitSync() {
  if (!readBackupCfg().gitAuto || !isRepo()) return;
  clearTimeout(gitSyncTimer);
  gitSyncTimer = setTimeout(gitSyncBackground, 20000);
  gitSyncTimer.unref();
}
async function gitSyncBackground() {
  if (syncBusy) { gitSyncTimer = setTimeout(gitSyncBackground, 20000); gitSyncTimer.unref(); return; }
  syncBusy = true;
  let err = null;
  try {
    ensureGitIgnore();
    await git(['rm', '-r', '--cached', '--ignore-unmatch', '-q', 'kewbox.db', 'kewbox.db-wal', 'kewbox.db-shm', 'kewbox.db-journal']).catch(() => {});
    await git(['add', '-A']);
    if ((await git(['status', '--porcelain'])).trim()) await git(ID.concat(['commit', '-m', 'Kewbox auto ' + new Date().toISOString()]));
    if (!(await git(['remote']).catch(() => '')).trim()) throw new Error('Не задан remote GitHub');
    const branch = await git(['rev-parse', '--abbrev-ref', 'HEAD']);
    if ((await git(['ls-remote', '--heads', 'origin'])).trim()) {
      try { await git(ID.concat(['pull', '--rebase', '--autostash', 'origin', branch]), { timeout: 90000 }); }
      catch (e) { await git(['rebase', '--abort']).catch(() => {}); throw new Error('Конфликт с GitHub — реши вручную в «Синхронизации»'); }
    }
    await git(['push', '-u', 'origin', 'HEAD'], { timeout: 90000 });
  } catch (e) { err = String(e.stderr || e.message || e).slice(0, 200); console.error('Фоновая синхронизация не удалась:', err); }
  finally { syncBusy = false; }
  const c = readBackupCfg();
  writeBackupCfg(Object.assign(c, err ? { gitError: err } : { gitLast: new Date().toISOString(), gitError: null }));
}

app.use((err, req, res, next) => {
  if (res.headersSent) return next(err);
  const status = err.status || err.statusCode || 500;
  if (status >= 500) console.error('Ошибка запроса:', err);
  res.status(status).json({ success: false, error: err.type === 'entity.too.large' ? 'Слишком большой запрос' : status < 500 ? 'Неверный запрос' : 'Ошибка сервера' });
});

app.listen(PORT, HOST, () => {
  tgBot.start().then((ok) => { if (ok) console.log('🤖 Telegram-бот: @' + tgBot.username); });
  console.log(`\n🚀 Kewbox backend: http://localhost:${PORT}` + (HOST === '127.0.0.1' ? '  (доступен только с этого компьютера)' : `  (слушает ${HOST})`));
  console.log(`📁 JSON storage: ${DATA_DIR}`);
  const known = auth.stats().users;
  console.log(known
    ? `👥 Аккаунтов: ${known} (PRO: ${auth.stats().pro})`
    : '👥 Аккаунтов пока нет — откройте сайт и зарегистрируйтесь: первый станет администратором.');
  console.log(known ? '' : '\n');
});
