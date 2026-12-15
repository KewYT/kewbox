/* Kewbox: разбор bookmarks.html (формат Netscape) и подготовка импорта.
 * Файл работает и в браузере (window.KewBookmarks), и в Node (module.exports) — на нём держатся автотесты.
 * Здесь нет обращения к DOM кроме чтения готового дерева: nodeName, children, textContent, getAttribute.
 * Файл закладок — недоверенные данные: в ссылки пропускаем только http/https, всё остальное отбрасываем. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.KewBookmarks = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var LIMITS = {
    depth: 10, nodes: 20000, bookmarks: 5000, title: 120, url: 2048, category: 60, newCategories: 100, bytes: 5 * 1024 * 1024
  };
  var TONES = ['mint', 'lavender', 'peach', 'powder', 'gold', 'green'];
  var DEFAULT_ICON = '▤';
  var IMPORT_SLUG = 'imported';
  var IMPORT_TITLE = 'Импорт';
  var IMPORT_TAG = 'импорт';
  var SERVICE_FOLDERS = ['панель закладок', 'bookmarks bar', 'bookmarks toolbar', 'other bookmarks', 'other favorites', 'mobile bookmarks',
    'закладки', 'menu', 'bookmarks menu', 'bookmarks', 'favorites', 'favorites bar', 'избранное', 'другие закладки', 'мобильные закладки', 'меню закладок'];
  var DATE_MIN = Date.UTC(1990, 0, 1);

  // управляющие и невидимые символы: убираем везде, чтобы «java\tscript:» не прошло под видом безопасной ссылки
  var CONTROL_RE = new RegExp('[' + String.fromCharCode(0,45,31,127,45,159,0x200b,45,0x200f,0x2028,0x2029,0x202a,45,0x202e,0x2060,0xfeff) + ']', 'g');

  function sanitizeTitle(value, max) {
    var s = String(value == null ? '' : value).replace(CONTROL_RE, ' ').replace(/\s+/g, ' ').trim();
    var lim = max || LIMITS.title;
    if (s.length <= lim) return s;
    // по кодовым точкам: срез по UTF-16 разрывал эмодзи пополам
    return Array.from(s).slice(0, lim).join('').trim();
  }

  // Возвращает href (строку) или null, если ссылка не http/https или некорректна.
  function normalizeUrl(raw) {
    if (raw == null) return null;
    var s = String(raw).replace(CONTROL_RE, '').trim();
    if (!s || s.length > LIMITS.url) return null;
    if (!/^https?:\/\//i.test(s)) return null;
    var u;
    try { u = new URL(s); } catch (e) { return null; }
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    if (!u.hostname) return null;
    u.username = ''; u.password = '';
    var href = u.href;
    return href.length > LIMITS.url ? null : href;
  }

  // Ключ для поиска дублей: без схемы, www., #фрагмента, хвостового «/», utm_*/fbclid/gclid; параметры по алфавиту.
  function urlKey(href) {
    var u;
    try { u = new URL(String(href)); } catch (e) { return null; }
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    var host = u.hostname.toLowerCase().replace(/^www\./, '');
    var path = u.pathname || '/';
    if (path.length > 1) path = path.replace(/\/+$/, '') || '/';
    var pairs = [];
    u.searchParams.forEach(function (v, k) {
      var lk = k.toLowerCase();
      if (lk.indexOf('utm_') === 0 || lk === 'fbclid' || lk === 'gclid') return;
      pairs.push([k, v]);
    });
    pairs.sort(function (a, b) { return a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0; });
    var qs = pairs.map(function (p) { return encodeURIComponent(p[0]) + '=' + encodeURIComponent(p[1]); }).join('&');
    return host + (u.port ? ':' + u.port : '') + path + (qs ? '?' + qs : '');
  }

  // Группы ресурсов с одинаковой ссылкой (по urlKey). Возвращает массивы по 2+ элемента, порядок как в списке.
  function findDuplicateGroups(list) {
    var map = Object.create(null), order = [];
    (list || []).forEach(function (r) {
      var k = r && urlKey(r.url);
      if (!k) return;
      if (!map[k]) { map[k] = []; order.push(k); }
      map[k].push(r);
    });
    return order.filter(function (k) { return map[k].length > 1; }).map(function (k) { return map[k]; });
  }

  // Сливает группу в первый элемент: теги складываются, пустые описание и статус добираются у остальных.
  // Возвращает { keep, dropIds }. Исходные объекты не меняются.
  function mergeGroup(group) {
    var keep = Object.assign({}, group[0]);
    var tags = (keep.tags || []).slice(), dropIds = [];
    for (var i = 1; i < group.length; i++) {
      var o = group[i];
      dropIds.push(o.id);
      (o.tags || []).forEach(function (t) { if (tags.indexOf(t) === -1) tags.push(t); });
      if (!keep.desc && o.desc) keep.desc = o.desc;
      if (!keep.status && o.status) keep.status = o.status;
    }
    if (tags.length) keep.tags = tags;
    return { keep: keep, dropIds: dropIds };
  }

  function parseDate(attr, now) {
    var n = parseInt(attr, 10);
    if (!isFinite(n) || n <= 0) return now;
    var ms = n * 1000;
    if (ms < DATE_MIN || ms > now + 86400000) return now;
    return ms;
  }

  function hostOf(href) { try { return new URL(href).hostname.replace(/^www\./, ''); } catch (e) { return href; } }

  function tagOf(node) { return String((node && node.nodeName) || '').toUpperCase(); }
  function attrOf(node, name) { try { return node.getAttribute ? node.getAttribute(name) : null; } catch (e) { return null; } }

  function isServiceFolder(title, node) {
    if (attrOf(node, 'PERSONAL_TOOLBAR_FOLDER') != null && String(attrOf(node, 'PERSONAL_TOOLBAR_FOLDER')).toLowerCase() === 'true') return true;
    if (attrOf(node, 'UNFILED_BOOKMARKS_FOLDER') != null && String(attrOf(node, 'UNFILED_BOOKMARKS_FOLDER')).toLowerCase() === 'true') return true;
    return SERVICE_FOLDERS.indexOf(String(title || '').trim().toLowerCase()) !== -1;
  }

  // root — готовое дерево (body или элемент DL). Возвращает { items, stats }.
  // item: { title, url, folder: [названия папок сверху вниз], added }
  function parseNetscape(rootNode, opts) {
    var now = (opts && opts.now) || Date.now();
    var items = [];
    var stats = { found: 0, skipped: 0, truncated: false, tooDeep: false, nodes: 0 };

    function addBookmark(a, path) {
      stats.found++;
      var href = attrOf(a, 'HREF');
      if (href == null) href = attrOf(a, 'href');
      var url = normalizeUrl(href);
      if (!url) { stats.skipped++; return; }
      if (items.length >= LIMITS.bookmarks) { stats.truncated = true; return; }
      var title = sanitizeTitle(a.textContent) || hostOf(url);
      var added = parseDate(attrOf(a, 'ADD_DATE') != null ? attrOf(a, 'ADD_DATE') : attrOf(a, 'add_date'), now);
      items.push({ title: title, url: url, folder: path.slice(), added: added });
    }

    // loc.pending — последний заголовок папки (H3), ожидающий свой список DL (вложенный в DT или соседний)
    function walk(node, path, depth, loc) {
      var kids = node.children || [];
      for (var i = 0; i < kids.length; i++) {
        if (stats.nodes >= LIMITS.nodes) { stats.truncated = true; return; }
        stats.nodes++;
        var c = kids[i];
        var tag = tagOf(c);
        if (tag === 'H3') {
          loc.pending = { title: sanitizeTitle(c.textContent, LIMITS.category), node: c };
        } else if (tag === 'A') {
          addBookmark(c, path);
        } else if (tag === 'DL') {
          if (depth + 1 > LIMITS.depth) { stats.tooDeep = true; stats.truncated = true; loc.pending = null; continue; }
          var next = path, p = loc.pending;
          loc.pending = null;
          if (p && !(path.length === 0 && isServiceFolder(p.title, p.node))) next = path.concat(p.title || 'Без названия');
          walk(c, next, depth + 1, { pending: null });
        } else if (tag === 'SCRIPT' || tag === 'STYLE' || tag === 'H1' || tag === 'TITLE' || tag === 'META' || tag === 'HEAD') {
          continue;
        } else if (c.children && c.children.length) {
          // DT, DD, P, BODY и т.п. прозрачны: заголовок папки может стоять в DT, а её список — рядом
          walk(c, path, depth, loc);
        }
      }
    }

    walk(rootNode, [], 0, { pending: null });
    return { items: items, stats: stats };
  }

  // Убирает повторы внутри файла (остаётся первый) и помечает то, что уже есть в коллекции.
  function dedupe(items, existingKeys) {
    var seen = Object.create(null), out = [], fileDups = 0;
    var has = function (k) { return existingKeys && (existingKeys.has ? existingKeys.has(k) : false); };
    items.forEach(function (it) {
      var k = urlKey(it.url);
      if (!k) return;
      if (seen[k]) { fileDups++; return; }
      seen[k] = true;
      out.push(Object.assign({}, it, { key: k, exists: has(k) }));
    });
    return { items: out, fileDups: fileDups };
  }

  // ---------- категории ----------
  var CYR = {'а':'a','б':'b','в':'v','г':'g','д':'d','е':'e','ё':'e','ж':'zh','з':'z','и':'i','й':'i','к':'k','л':'l','м':'m','н':'n','о':'o','п':'p','р':'r','с':'s','т':'t','у':'u','ф':'f','х':'h','ц':'c','ч':'ch','ш':'sh','щ':'sch','ъ':'','ы':'y','ь':'','э':'e','ю':'yu','я':'ya'};
  function defaultSlugify(value) {
    var s = String(value || '').toLowerCase().trim(), out = '';
    for (var i = 0; i < s.length; i++) {
      var ch = s[i];
      if (CYR[ch] != null) { out += CYR[ch]; continue; }
      out += /[a-z0-9]/.test(ch) ? ch : '-';
    }
    return out.replace(/-+/g, '-').replace(/^-+|-+$/g, '').slice(0, 32);
  }

  function findExisting(cats, title, parentSlug) {
    var t = String(title).toLowerCase();
    for (var i = 0; i < cats.length; i++) {
      var c = cats[i];
      if ((c.parent || null) !== (parentSlug || null)) continue;
      if (String(c.title || '').toLowerCase() === t) return c;
      var al = String(c.aliases || '').toLowerCase().split(/[\s,]+/);
      if (al.indexOf(t) !== -1) return c;
    }
    return null;
  }

  // items — только выбранные закладки. Ничего не меняет: возвращает { newCats, slugs (по одному на закладку), capped }.
  function planCategories(items, categories, opts) {
    opts = opts || {};
    var cats = categories || [];
    var slugify = opts.slugify || defaultSlugify;
    var mode = opts.mode === 'single' ? 'single' : 'folders';
    var singleTitle = sanitizeTitle(opts.singleTitle || IMPORT_TITLE, LIMITS.category) || IMPORT_TITLE;
    var newCats = [], taken = Object.create(null), toneIdx = 0, imp = 0, capped = false;
    cats.forEach(function (c) { taken[c.slug] = true; });

    function uniq(base) {
      var s = base || ('imp-' + (++imp)), n = 2, cand = s;
      while (taken[cand]) { cand = s + '-' + n; n++; }
      return cand;
    }
    function make(title, parentSlug) {
      var slug = uniq(slugify(title) || '');
      taken[slug] = true;
      var cat = { title: title, slug: slug, desc: 'Импортировано из закладок.', count: 0, icon: DEFAULT_ICON, tone: TONES[toneIdx++ % TONES.length], parent: parentSlug || null, aliases: title.toLowerCase(), pin: false };
      newCats.push(cat);
      return cat;
    }
    var cache = Object.create(null);
    function resolve(title, parentSlug) {
      var ck = (parentSlug || '') + '\u0000' + title.toLowerCase();
      if (cache[ck]) return cache[ck];
      var ex = findExisting(cats, title, parentSlug) || findExisting(newCats, title, parentSlug);
      if (!ex) {
        if (newCats.length >= LIMITS.newCategories) { capped = true; return null; }
        ex = make(title, parentSlug);
      }
      cache[ck] = ex.slug;
      return ex.slug;
    }
    function importCat() {
      var ck = '\u0000imported';
      if (cache[ck]) return cache[ck];
      var ex = cats.concat(newCats).filter(function (c) { return c.slug === IMPORT_SLUG; })[0] || findExisting(cats, IMPORT_TITLE, null);
      if (!ex) {
        var cat = { title: IMPORT_TITLE, slug: IMPORT_SLUG, desc: 'Импортировано из закладок.', count: 0, icon: DEFAULT_ICON, tone: TONES[toneIdx++ % TONES.length], parent: null, aliases: IMPORT_TITLE.toLowerCase(), pin: false };
        taken[IMPORT_SLUG] = true;
        newCats.push(cat);
        ex = cat;
      }
      cache[ck] = ex.slug;
      return ex.slug;
    }

    var slugs = items.map(function (it) {
      if (mode === 'single') {
        var ck = '\u0000single';
        if (!cache[ck]) {
          var s = findExisting(cats, singleTitle, null);
          cache[ck] = s ? s.slug : (singleTitle === IMPORT_TITLE ? importCat() : resolve(singleTitle, null));
        }
        return cache[ck] || importCat();
      }
      var f = it.folder || [];
      if (!f.length) return importCat();
      var top = resolve(sanitizeTitle(f[0], LIMITS.category) || 'Без названия', null);
      if (!top) return importCat();
      if (f.length === 1) return top;
      var sub = resolve(sanitizeTitle(f[1], LIMITS.category) || 'Без названия', top);
      return sub || top;
    });
    return { newCats: newCats, slugs: slugs, capped: capped };
  }

  // remaining — сколько ещё можно сохранить (Infinity или null — без ограничений). Берём первые remaining по порядку файла.
  function applyQuota(items, remaining) {
    if (remaining == null || remaining === Infinity) return { take: items.slice(), dropped: 0 };
    var r = Math.max(0, Math.floor(remaining));
    return { take: items.slice(0, r), dropped: Math.max(0, items.length - r) };
  }

  // Определяет кодировку по BOM или <meta charset>. Возвращает { text, charset, replaced }.
  function decodeBuffer(buf) {
    var bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
    var charset = 'utf-8';
    if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) charset = 'utf-16le';
    else if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) charset = 'utf-16be';
    else if (!(bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf)) {
      var head = '';
      for (var i = 0; i < Math.min(bytes.length, 4096); i++) head += String.fromCharCode(bytes[i]);
      var m = /charset\s*=\s*["']?\s*([\w.:-]+)/i.exec(head);
      if (m) charset = m[1].toLowerCase();
    }
    var text;
    try { text = new TextDecoder(charset).decode(bytes); }
    catch (e) { charset = 'utf-8'; text = new TextDecoder('utf-8').decode(bytes); }
    return { text: text, charset: charset, replaced: text.indexOf('�') !== -1 };
  }

  return {
    LIMITS: LIMITS, TONES: TONES, IMPORT_TAG: IMPORT_TAG, IMPORT_SLUG: IMPORT_SLUG, IMPORT_TITLE: IMPORT_TITLE,
    normalizeUrl: normalizeUrl, urlKey: urlKey, findDuplicateGroups: findDuplicateGroups, mergeGroup: mergeGroup, sanitizeTitle: sanitizeTitle, parseNetscape: parseNetscape,
    dedupe: dedupe, planCategories: planCategories, applyQuota: applyQuota, decodeBuffer: decodeBuffer, slugify: defaultSlugify
  };
});
