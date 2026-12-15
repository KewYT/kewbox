// Защита от SSRF и разбор страниц для автозаполнения по ссылке (GET /api/metadata).
// Здесь всё, что ходит «наружу» по адресу, который ввёл пользователь: проверка адресов,
// безопасный DNS-резолв, скачивание страницы с перепроверкой каждого редиректа,
// определение кодировки и вытаскивание названия/описания.

const net = require('net');
const dns = require('dns');
const http = require('http');
const https = require('https');

// ---------- проверка IP-адресов ----------

function isPrivateIPv4(ip) {
  const p = String(ip).split('.');
  if (p.length !== 4) return true;
  const o = p.map(function (x) { return /^\d{1,3}$/.test(x) ? Number(x) : NaN; });
  if (o.some(function (n) { return !(n >= 0 && n <= 255); })) return true;
  const a = o[0], b = o[1], c = o[2];
  if (a === 0) return true;                              // 0.0.0.0/8
  if (a === 10) return true;                             // 10/8
  if (a === 100 && b >= 64 && b <= 127) return true;     // 100.64/10 (CGNAT)
  if (a === 127) return true;                            // loopback
  if (a === 169 && b === 254) return true;               // link-local, облачные метаданные
  if (a === 172 && b >= 16 && b <= 31) return true;      // 172.16/12
  if (a === 192 && b === 0 && c === 0) return true;      // 192.0.0.0/24
  if (a === 192 && b === 0 && c === 2) return true;      // TEST-NET-1
  if (a === 192 && b === 168) return true;               // 192.168/16
  if (a === 198 && (b === 18 || b === 19)) return true;  // бенчмарки
  if (a === 198 && b === 51 && c === 100) return true;   // TEST-NET-2
  if (a === 203 && b === 0 && c === 113) return true;    // TEST-NET-3
  if (a >= 224) return true;                             // multicast, зарезервировано, broadcast
  return false;
}

// Разворачивает IPv6 в 8 чисел по 16 бит; при ошибке — null.
function expandIPv6(ip) {
  let s = String(ip).toLowerCase().replace(/%.*$/, '');
  if (!net.isIPv6(s)) return null;
  // хвост в виде IPv4 (::ffff:1.2.3.4) превращаем в две группы
  const m = s.match(/^(.*:)(\d+\.\d+\.\d+\.\d+)$/);
  if (m) {
    const q = m[2].split('.').map(Number);
    s = m[1] + ((q[0] << 8) | q[1]).toString(16) + ':' + ((q[2] << 8) | q[3]).toString(16);
  }
  let head = s, tail = '';
  const dbl = s.indexOf('::');
  if (dbl !== -1) { head = s.slice(0, dbl); tail = s.slice(dbl + 2); }
  const h = head ? head.split(':') : [];
  const t = tail ? tail.split(':') : [];
  let groups;
  if (dbl !== -1) {
    const fill = 8 - h.length - t.length;
    if (fill < 0) return null;
    groups = h.concat(new Array(fill).fill('0'), t);
  } else {
    groups = h;
  }
  if (groups.length !== 8) return null;
  const nums = groups.map(function (g) { return parseInt(g || '0', 16); });
  return nums.some(function (n) { return !(n >= 0 && n <= 0xffff); }) ? null : nums;
}

function v4from(hi, lo) {
  return (hi >> 8) + '.' + (hi & 255) + '.' + (lo >> 8) + '.' + (lo & 255);
}

function isPrivateIPv6(ip) {
  const g = expandIPv6(ip);
  if (!g) return true;
  const first5Zero = g[0] === 0 && g[1] === 0 && g[2] === 0 && g[3] === 0 && g[4] === 0;
  if (first5Zero && g[5] === 0) return true;                       // ::, ::1 и ::/96 (совместимые IPv4)
  if (first5Zero && g[5] === 0xffff) return isPrivateIPv4(v4from(g[6], g[7])); // ::ffff:a.b.c.d
  if (g[0] === 0 && g[1] === 0 && g[2] === 0 && g[3] === 0 && g[4] === 0xffff && g[5] === 0) return true; // ::ffff:0:a.b.c.d (IPv4-translated)
  if (g[0] === 0x100 && g[1] === 0 && g[2] === 0 && g[3] === 0) return true; // 100::/64 (discard)
  if (g[0] === 0x64 && g[1] === 0xff9b) return true;               // 64:ff9b::/96 (NAT64)
  if (g[0] === 0x2002) return isPrivateIPv4(v4from(g[1], g[2]));   // 6to4 — смотрим вшитый IPv4
  if (g[0] === 0x2001 && g[1] === 0) return true;                  // Teredo
  if (g[0] === 0x2001 && g[1] === 0xdb8) return true;              // документация
  if ((g[0] & 0xfe00) === 0xfc00) return true;                     // fc00::/7 (ULA)
  if ((g[0] & 0xffc0) === 0xfe80) return true;                     // fe80::/10 (link-local)
  if ((g[0] & 0xffc0) === 0xfec0) return true;                     // fec0::/10 (устаревший site-local)
  if ((g[0] & 0xff00) === 0xff00) return true;                     // multicast
  return false;
}

function isPrivateIp(ip) {
  const s = String(ip || '').replace(/^\[|\]$/g, '');
  if (net.isIPv4(s)) return isPrivateIPv4(s);
  if (net.isIPv6(s)) return isPrivateIPv6(s);
  return true; // непонятное — считаем закрытым
}

// ---------- проверка имени хоста ----------

function normHost(hostname) {
  return String(hostname || '').toLowerCase().replace(/^\[|\]$/g, '').replace(/\.+$/, '');
}

// true — во внутреннюю сеть (или имя заведомо внутреннее). Публичные IP-литералы здесь не «частные»,
// их отдельно закрывает isIpLiteral.
function isPrivateHost(hostname) {
  const h = normHost(hostname);
  if (!h) return true;
  if (h.indexOf(':') !== -1) return isPrivateIp(h);
  if (net.isIPv4(h)) return isPrivateIPv4(h);
  if (/^[\d.]+$/.test(h) || /^0x[0-9a-f.]+$/i.test(h)) return true; // недонормализованные числовые формы
  if (h === 'localhost' || /\.(localhost|local|internal|localdomain|lan|home\.arpa)$/.test(h)) return true;
  if (h.indexOf('.') === -1) return true; // одиночное имя — это внутренняя сеть
  return false;
}

function isIpLiteral(hostname) {
  const h = normHost(hostname);
  return h.indexOf(':') !== -1 || net.isIP(h) !== 0;
}

// ---------- тестовый allow-список ----------
// KEWBOX_METADATA_TEST_ALLOW="127.0.0.1:PORT,..." — точные пары host:port, которым разрешено ходить
// даже во внутреннюю сеть. По умолчанию пусто; нужен только автотестам.
function testAllowed(hostname, port) {
  const raw = process.env.KEWBOX_METADATA_TEST_ALLOW;
  if (!raw) return false;
  const key = normHost(hostname) + ':' + String(port);
  return raw.split(',').some(function (x) { return x.trim().toLowerCase() === key; });
}

if (process.env.KEWBOX_METADATA_TEST_ALLOW) {
  console.warn('[netguard] ВНИМАНИЕ: задан KEWBOX_METADATA_TEST_ALLOW — защита от SSRF ослаблена для: ' + process.env.KEWBOX_METADATA_TEST_ALLOW + '. Только для тестов!');
}

const OK_PORTS = { '': 1, '80': 1, '443': 1, '8080': 1, '8443': 1 };

// Возвращает текст причины отказа или '' если адрес можно запрашивать.
function checkTarget(u) {
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return 'Только http и https';
  if (u.username || u.password) return 'Адрес с логином не поддерживается';
  const port = u.port || (u.protocol === 'https:' ? '443' : '80');
  if (testAllowed(u.hostname, port)) return '';
  if (!OK_PORTS[u.port]) return 'Этот порт недоступен';
  if (isPrivateHost(u.hostname)) return 'Внутренние адреса недоступны';
  if (isIpLiteral(u.hostname)) return 'Нужно доменное имя, а не IP-адрес';
  return '';
}

// ---------- безопасный DNS-lookup (защита от DNS rebinding) ----------
// Имя резолвится нашим хуком и ПРОВЕРЯЕТСЯ каждый из адресов; сокет подключается именно к проверенному.
function safeLookup(hostname, options, cb) {
  if (typeof options === 'function') { cb = options; options = {}; }
  options = options || {};
  dns.lookup(hostname, options, function (err, address, family) {
    if (err) return cb(err);
    const list = Array.isArray(address) ? address.map(function (a) { return a.address; }) : [address];
    if (!list.length || list.some(isPrivateIp)) {
      const e = new Error('Адрес ведёт во внутреннюю сеть');
      e.code = 'EPRIVATE';
      return cb(e);
    }
    cb(null, address, family);
  });
}

// ---------- скачивание страницы ----------

function fail(code, msg) { const e = new Error(msg || code); e.code = code; return e; }

// Скачивает страницу, проверяя протокол/порт/хост на каждом хопе редиректа.
// Возвращает { status, type, buf, url, partial }. opts.signal — AbortSignal (клиент ушёл).
function fetchPage(startUrl, opts) {
  opts = Object.assign({ maxRedirects: 3, maxBytes: 256 * 1024, idleMs: 5000, totalMs: 8000 }, opts || {});
  return new Promise(function (resolve, reject) {
    let finished = false, curReq = null, curRes = null, chunks = [], size = 0, gotBody = false, htmlBody = false;
    let status = 0, type = '', curUrl = startUrl;

    function finish(err, val) {
      if (finished) return;
      finished = true;
      clearTimeout(totalTimer);
      if (opts.signal) opts.signal.removeEventListener('abort', onAbort);
      try { if (curRes) curRes.destroy(); } catch (e) { /* ничего */ }
      try { if (curReq) curReq.destroy(); } catch (e) { /* ничего */ }
      if (err) reject(err); else resolve(val);
    }
    function result(partial) {
      return { status: status, type: type, buf: Buffer.concat(chunks, Math.min(size, opts.maxBytes)), url: curUrl, partial: !!partial };
    }
    const totalTimer = setTimeout(function () {
      // Общий дедлайн: если уже читаем HTML — разбираем то, что успели получить.
      if (gotBody && htmlBody && size > 0) finish(null, result(true));
      else finish(fail('ETOTAL', 'Слишком долго'));
    }, opts.totalMs);
    function onAbort() { finish(fail('EABORT', 'Отменено')); }
    if (opts.signal) {
      if (opts.signal.aborted) return onAbort();
      opts.signal.addEventListener('abort', onAbort);
    }

    function hop(urlStr, left) {
      if (finished) return;
      let u;
      try { u = new URL(urlStr); } catch (e) { return finish(fail('EBADURL', 'Неверный адрес')); }
      const why = checkTarget(u);
      if (why) return finish(fail('EBLOCKED', why));
      curUrl = u.href;
      const port = u.port || (u.protocol === 'https:' ? '443' : '80');
      const lib = u.protocol === 'https:' ? https : http;
      const reqOpts = {
        headers: {
          'User-Agent': 'Mozilla/5.0 (compatible; Kewbox)',
          'Accept': 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.1',
          'Accept-Language': 'ru,en;q=0.8'
        }
      };
      if (!testAllowed(u.hostname, port)) reqOpts.lookup = safeLookup;
      const req = lib.get(u, reqOpts, function (r) {
        curRes = r;
        status = r.statusCode;
        type = String(r.headers['content-type'] || '');
        if ([301, 302, 303, 307, 308].indexOf(status) !== -1 && r.headers.location) {
          r.resume();
          if (left <= 0) return finish(fail('EREDIRECTS', 'Слишком много перенаправлений'));
          let next;
          try { next = new URL(r.headers.location, u).href; } catch (e) { return finish(fail('EBADURL', 'Неверный адрес')); }
          return hop(next, left - 1);
        }
        htmlBody = status >= 200 && status < 300 && /(text\/html|application\/xhtml)/i.test(type);
        if (!htmlBody) return finish(null, result(false));
        gotBody = true;
        r.on('data', function (c) {
          if (finished) return;
          chunks.push(c); size += c.length;
          if (size >= opts.maxBytes) finish(null, result(true)); // обрезаем: head обычно в начале
        });
        r.on('end', function () { finish(null, result(false)); });
        r.on('error', function (e) { if (size > 0) finish(null, result(true)); else finish(e); });
        r.on('aborted', function () { if (size > 0) finish(null, result(true)); else finish(fail('ECONNRESET')); });
      });
      curReq = req;
      req.setTimeout(opts.idleMs, function () { finish(fail('EIDLE', 'Сайт не отвечает')); });
      req.on('error', function (e) { finish(e); });
    }
    hop(startUrl, opts.maxRedirects);
  });
}

// ---------- кодировка и разбор HTML ----------

function labelOk(label) {
  try { new TextDecoder(label); return true; } catch (e) { return false; }
}

function pickCharset(contentType, buf) {
  if (buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) return 'utf-8';
  if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe) return 'utf-16le';
  if (buf.length >= 2 && buf[0] === 0xfe && buf[1] === 0xff) return 'utf-16be';
  let m = String(contentType || '').match(/charset\s*=\s*["']?([\w.:-]+)/i);
  if (m && labelOk(m[1])) return m[1].toLowerCase();
  const head = buf.slice(0, 2048).toString('latin1');
  m = head.match(/<meta[^>]+charset\s*=\s*["']?\s*([\w.:-]+)/i);
  if (m && labelOk(m[1])) return m[1].toLowerCase();
  return 'utf-8';
}

function decodeHtml(buf, contentType) {
  const cs = pickCharset(contentType, buf);
  let s;
  try { s = new TextDecoder(cs).decode(buf); } catch (e) { s = buf.toString('utf8'); }
  return s.charCodeAt(0) === 0xfeff ? s.slice(1) : s;
}

const NAMED = { lt: '<', gt: '>', quot: '"', apos: "'", amp: '&', nbsp: ' ', laquo: '«', raquo: '»', mdash: '—', ndash: '–', hellip: '…', copy: '©', reg: '®', middot: '·', bull: '•', times: '×' };
function decodeEntities(s) {
  return String(s || '').replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, function (all, name) {
    if (name[0] === '#') {
      const n = (name[1] === 'x' || name[1] === 'X') ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10);
      if (!(n > 0 && n <= 0x10ffff) || (n >= 0xd800 && n <= 0xdfff)) return ' ';
      return String.fromCodePoint(n);
    }
    const v = NAMED[name.toLowerCase()];
    return v === undefined ? all : v;
  });
}

function clip(s, max) {
  const chars = Array.from(String(s || '').replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim());
  return chars.length > max ? chars.slice(0, max).join('').trim() : chars.join('');
}

// Разбор атрибутов одного тега <meta …>: поддерживает "…", '…' и без кавычек.
function parseAttrs(tag) {
  const attrs = {};
  const re = /([^\s"'<>\/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g;
  let m;
  const body = tag.replace(/^<meta\b/i, '');
  while ((m = re.exec(body))) {
    const k = m[1].toLowerCase();
    if (!(k in attrs)) attrs[k] = m[2] !== undefined ? m[2] : (m[3] !== undefined ? m[3] : (m[4] || ''));
  }
  return attrs;
}

// Комментарии вырезаем через indexOf: регэксп /<!--[\s\S]*?-->/ на тысячах незакрытых «<!--» работает квадратично.
function stripComments(s) {
  let out = '', i = 0;
  for (;;) {
    const a = s.indexOf('<!--', i);
    if (a < 0) return out + s.slice(i);
    out += s.slice(i, a);
    const b = s.indexOf('-->', a + 4);
    if (b < 0) return out;
    i = b + 3;
  }
}

// Название и описание лежат в <head>: дальше 128 КБ не смотрим, а длину тега ограничиваем —
// иначе страница из тысяч незакрытых «<meta» на секунды блокировала бы весь сервер.
function metaFrom(html) {
  let src = stripComments(String(html || '').slice(0, 131072));
  const headEnd = src.search(/<\/head>/i);
  if (headEnd > 0) src = src.slice(0, headEnd);
  const map = {};
  const re = /<meta\b[^>]{0,1000}>/gi;
  let m, n = 0;
  while ((m = re.exec(src)) && n++ < 200) {
    const a = parseAttrs(m[0]);
    const key = String(a.property || a.name || '').toLowerCase();
    if (key && a.content !== undefined && !(key in map) && String(a.content).trim()) map[key] = a.content;
  }
  const pick = function (names) {
    for (let i = 0; i < names.length; i++) if (map[names[i]]) return decodeEntities(map[names[i]]);
    return '';
  };
  let title = pick(['og:title', 'twitter:title']);
  if (!clip(title, 200)) {
    const t = src.match(/<title[^>]{0,200}>([\s\S]{0,1000}?)<\/title>/i);
    title = t ? decodeEntities(t[1]) : '';
  }
  const desc = pick(['og:description', 'twitter:description', 'description']);
  return { title: clip(title, 200), description: clip(desc, 300) };
}

// ---------- лимиты и кэш ----------

const rateState = new Map(); // userId -> { hits: [время], active }
function metaRateMax() { return Number(process.env.KEWBOX_META_RATE) || 20; }
const META_PARALLEL = 2;

// { ok:true, release() } или { ok:false, retryAfter } (сек).
function checkMetaRate(userId) {
  const now = Date.now();
  const key = String(userId);
  let st = rateState.get(key);
  if (!st) { st = { hits: [], active: 0 }; rateState.set(key, st); }
  st.hits = st.hits.filter(function (t) { return now - t < 60000; });
  if (st.hits.length >= metaRateMax()) {
    return { ok: false, retryAfter: Math.max(1, Math.ceil((60000 - (now - st.hits[0])) / 1000)) };
  }
  if (st.active >= META_PARALLEL) return { ok: false, retryAfter: 2 };
  st.hits.push(now);
  st.active++;
  let done = false;
  rateState.forEach(function (v, k) { // чистим устаревшие записи всех пользователей
    if (k !== key && !v.active && !v.hits.some(function (t) { return now - t < 60000; })) rateState.delete(k);
  });
  return { ok: true, release: function () { if (!done) { done = true; st.active = Math.max(0, st.active - 1); } } };
}

const META_TTL = 10 * 60 * 1000, META_MAX = 500;
const metaCache = new Map(); // href -> { t, data }
function cacheGet(href) {
  const e = metaCache.get(href);
  if (!e) return null;
  if (Date.now() - e.t > META_TTL) { metaCache.delete(href); return null; }
  return e.data;
}
function cacheSet(href, data) {
  if (metaCache.size >= META_MAX) metaCache.delete(metaCache.keys().next().value);
  metaCache.set(href, { t: Date.now(), data: data });
}

module.exports = {
  isPrivateIPv4, isPrivateIPv6, isPrivateIp, isPrivateHost, isIpLiteral, checkTarget, safeLookup,
  fetchPage, pickCharset, decodeHtml, decodeEntities, metaFrom, checkMetaRate, cacheGet, cacheSet
};
