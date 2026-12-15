/* Kewbox: слияние правок с разных устройств.
 * Сервер хранит у каждого файла версию (rev). Устройство сохраняет с версией, на которой основаны его правки;
 * если файл тем временем изменился, сервер отвечает 409 с текущими данными, а здесь их сливают с локальными.
 * Файл работает и в браузере (window.KewMerge), и в Node (module.exports) — на нём держатся автотесты. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.KewMerge = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  function same(a, b) { return JSON.stringify(a) === JSON.stringify(b); }
  function isPlain(o) { return !!o && typeof o === 'object' && !Array.isArray(o); }
  // Элемент списка узнаём по id, у категорий — по slug, у остального (строки, пары «цитата, автор») — по значению.
  function defaultId(x) {
    if (isPlain(x)) {
      if (typeof x.id === 'string' || typeof x.id === 'number') return 'i:' + x.id;
      if (typeof x.slug === 'string') return 's:' + x.slug;
    }
    return 'j:' + JSON.stringify(x);
  }
  function indexBy(list, idOf) {
    var m = new Map();
    (Array.isArray(list) ? list : []).forEach(function (x) { var k = idOf(x); if (!m.has(k)) m.set(k, x); });
    return m;
  }

  // Трёхстороннее слияние объекта по ключам: base — то, что устройство последний раз получило с сервера.
  // Изменённое одной стороной берём у неё; изменённое обеими — локальное. Без base ничего не удаляем.
  function mergeObject(base, local, remote) {
    var hasBase = isPlain(base), out = {};
    var keys = Object.keys(remote || {}).concat(Object.keys(local || {}));
    keys.forEach(function (k) {
      if (Object.prototype.hasOwnProperty.call(out, k)) return;
      var hasL = Object.prototype.hasOwnProperty.call(local || {}, k), hasR = Object.prototype.hasOwnProperty.call(remote || {}, k);
      var l = hasL ? local[k] : undefined, r = hasR ? remote[k] : undefined;
      var hasB = hasBase && Object.prototype.hasOwnProperty.call(base, k), b = hasB ? base[k] : undefined;
      var v;
      if (hasL && hasR && same(l, r)) v = { x: l };
      else if (hasBase && (hasL ? hasB && same(l, b) : !hasB)) v = hasR ? { x: r } : null;       // локально не трогали — как на сервере
      else if (hasBase && (hasR ? hasB && same(r, b) : !hasB)) v = hasL ? { x: l } : null;       // на сервере не трогали — как здесь
      else v = hasL ? { x: l } : { x: r };                                                        // правили обе стороны: локальное (удаление проигрывает правке)
      if (v) Object.defineProperty(out, k, { value: v.x, enumerable: true, writable: true, configurable: true });
    });
    return out;
  }

  // Трёхстороннее слияние списка: удалённое одной стороной и не тронутое другой — удаляется,
  // новое с любой стороны — остаётся, правка побеждает удаление. Порядок — локальный, новые с сервера
  // встают после своего соседа по серверному списку.
  function mergeList(base, local, remote, idOf) {
    idOf = idOf || defaultId;
    var hasBase = Array.isArray(base);
    var B = indexBy(base, idOf), L = indexBy(local, idOf), R = indexBy(remote, idOf);
    function pick(k) {
      var inL = L.has(k), inR = R.has(k), inB = B.has(k);
      var l = L.get(k), r = R.get(k), b = B.get(k);
      if (inL && inR) {
        if (same(l, r)) return { x: l };
        if (inB && same(l, b)) return { x: r };
        if (inB && same(r, b)) return { x: l };
        if (isPlain(l) && isPlain(r)) return { x: mergeObject(inB ? b : null, l, r) };
        return { x: l };
      }
      if (inL) return hasBase && inB && same(l, b) ? null : { x: l };   // на сервере удалили, здесь не правили — удаляем
      return hasBase && inB && same(r, b) ? null : { x: r };            // здесь удалили, на сервере не правили — удаляем
    }
    var out = [], keys = [], used = new Set();
    (Array.isArray(local) ? local : []).forEach(function (x) {
      var k = idOf(x);
      if (used.has(k)) return;
      used.add(k);
      var p = pick(k);
      if (p) { out.push(p.x); keys.push(k); }
    });
    var at = 0;
    (Array.isArray(remote) ? remote : []).forEach(function (x) {
      var k = idOf(x);
      if (used.has(k)) { var i = keys.indexOf(k); if (i !== -1) at = i + 1; return; }
      used.add(k);
      var p = pick(k);
      if (!p) return;
      out.splice(at, 0, p.x); keys.splice(at, 0, k); at++;
    });
    return out;
  }

  // Любое значение раздела: списки и объекты сливаются, простые значения — локальное, если его меняли здесь.
  function mergeValue(base, local, remote, opts) {
    opts = opts || {};
    if (remote === null || remote === undefined) return local;
    if (Array.isArray(local) && Array.isArray(remote)) return mergeList(Array.isArray(base) ? base : null, local, remote, opts.idOf);
    if (isPlain(local) && isPlain(remote)) return mergeObject(isPlain(base) ? base : null, local, remote);
    if (base !== undefined && base !== null && same(local, base)) return remote;
    return local;
  }

  function stamp(r) { return Math.max(+r.updated || 0, 0); }
  // Ресурсы весят мегабайты, копию «как было на сервере» для них не храним. Вместо неё:
  //   seen — id ссылок, которые это устройство уже видело на сервере;
  //   gone — { id: время удаления } с сервера;
  //   updated — время последней правки ссылки.
  // Ссылка есть с обеих сторон — берём более свежую правку (при равенстве — серверную).
  // Только здесь: удалена на сервере после нашей правки — остаётся; была на сервере раньше — удаляем; новая — остаётся.
  // Только на сервере: если передан deleted (id, удалённые здесь и ещё не отправленные) — удаляем только их,
  // остальное оставляем: это новое с другого устройства, бота, расширения или вернувшееся из бэкапа.
  // Без deleted (старые вызовы) — по seen: видели — значит, удалили здесь.
  function mergeResources(local, remote, opts) {
    opts = opts || {};
    var seen = opts.seen instanceof Set ? opts.seen : new Set(Array.isArray(opts.seen) ? opts.seen : []);
    var deleted = opts.deleted == null ? null : opts.deleted instanceof Set ? opts.deleted : new Set(Array.isArray(opts.deleted) ? opts.deleted : []);
    var gone = isPlain(opts.gone) ? opts.gone : {};
    local = Array.isArray(local) ? local : [];
    remote = Array.isArray(remote) ? remote : [];
    var R = new Map();
    remote.forEach(function (r) { if (r && r.id != null && !R.has(r.id)) R.set(r.id, r); });
    var out = [], used = new Set();
    local.forEach(function (l) {
      if (!l || l.id == null) { if (l) out.push(l); return; }
      if (used.has(l.id)) return;
      used.add(l.id);
      if (R.has(l.id)) { var r = R.get(l.id); out.push(stamp(l) > stamp(r) ? l : r); return; }
      if (Object.prototype.hasOwnProperty.call(gone, l.id)) { if (stamp(l) > +gone[l.id]) out.push(l); return; }
      if (seen.has(l.id)) return;
      out.push(l);
    });
    remote.forEach(function (r) {
      if (!r || r.id == null || used.has(r.id)) return;
      used.add(r.id);
      if (deleted ? deleted.has(r.id) : seen.has(r.id)) return;
      out.push(r);
    });
    return out;
  }

  // Проставляет updated ссылкам, которые изменились или появились по сравнению с прошлым сохранённым списком.
  // Появившиеся — это и новые, и возвращённые «Отменить»: без свежего updated возвращённая ссылка проиграла бы
  // записи о своём удалении в gone.
  function stampChanged(prev, next, now) {
    if (!Array.isArray(prev)) return next;
    var before = new Map();
    prev.forEach(function (r) { if (r && r.id != null) before.set(r.id, r); });
    (Array.isArray(next) ? next : []).forEach(function (r) {
      if (!r || r.id == null) return;
      var p = before.get(r.id);
      if (!p) { r.updated = now; return; }
      var a = Object.assign({}, p), b = Object.assign({}, r);
      delete a.updated; delete b.updated;
      if (!same(a, b)) r.updated = now;
    });
    return next;
  }

  return { mergeValue: mergeValue, mergeList: mergeList, mergeObject: mergeObject, mergeResources: mergeResources, stampChanged: stampChanged, defaultId: defaultId };
});
