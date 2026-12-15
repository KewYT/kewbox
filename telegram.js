'use strict';
/* Kewbox: Telegram-бот. Присылаешь ему ссылку — она сохраняется в твою коллекцию.
 * Без зависимостей: long polling через fetch. Включается переменной KEWBOX_TELEGRAM_TOKEN (токен от @BotFather).
 * Чужие чаты бот игнорирует: действует только в личной переписке и только после привязки кодом из окна «Почта и пароль».
 * Токен бота никогда не пишем в логи: он есть в адресе запросов, поэтому ошибки сети логируем без адреса. */

const fs = require('fs');
const URL_RE = /https?:\/\/[^\s<>"'«»]+/gi;
const CODE_RE = /^[A-Za-z0-9-]{8,12}$/;

function extractUrls(text) {
  const out = [];
  for (const m of String(text).match(URL_RE) || []) {
    // Хвостовую пунктуацию отрезаем, но «)» и «]» — только непарные: …/wiki/Foo_(bar) остаётся целым.
    let u = m.replace(/[.,;:!?]+$/, '');
    while (/[)\]]$/.test(u)) {
      const close = u.slice(-1), open = close === ')' ? '(' : '[';
      if (u.split(open).length >= u.split(close).length) break;
      u = u.slice(0, -1).replace(/[.,;:!?]+$/, '');
    }
    if (u && !out.includes(u)) out.push(u);
  }
  return out;
}
const MAX_URLS = 3;
// Хэштеги берём из текста без ссылок, чтобы #якорь в адресе не стал тегом.
function split(text) {
  const clean = String(text).replace(URL_RE, ' ');
  const tags = [];
  for (const m of clean.matchAll(/#([\p{L}\p{N}_-]{1,30})/gu)) {
    const t = m[1].toLowerCase();
    if (!tags.includes(t)) tags.push(t);
  }
  const flat = (t) => t.replace(/\s+/g, ' ').trim();
  const body = clean.replace(/#[\p{L}\p{N}_-]+/gu, ' ');
  const note = flat(body);
  const t5 = tags.slice(0, 5);
  // Название: «Название | описание» либо первая строка, если сообщение из нескольких строк. Одна строка без черты — описание.
  const bar = body.indexOf('|');
  if (bar >= 0) return { tags: t5, title: flat(body.slice(0, bar)), note: flat(body.slice(bar + 1)) };
  const lines = body.split('\n').map(flat).filter(Boolean);
  if (lines.length > 1) return { tags: t5, title: lines[0], note: lines.slice(1).join(' ') };
  return { tags: t5, title: '', note };
}

const HELP = [
  'Я сохраняю ссылки в твой Kewbox.',
  '',
  'Пришли ссылку — она попадёт в категорию «Telegram». Теги пиши через #: https://example.com #статьи #прочитать',
  'Текст рядом со ссылкой станет описанием. Своё название: https://example.com Название | описание (или название на второй строке, описание на третьей)',
  '',
  '/profile — в какой профиль сохранять (/profile 2 — выбрать)',
  '',
  '/list — последние 5 ссылок',
  '/find слово — поиск по названию, адресу и тегам',
  '/unlink — отключить этот чат',
].join('\n');

const NOT_LINKED = [
  'Этот чат не подключён к Kewbox.',
  '',
  'Открой Kewbox → аватар → «Telegram-бот», нажми «Получить код» и пришли мне код сюда.',
].join('\n');

function createBot(opts) {
  const token = String(opts.token || '').trim();
  const base = String(opts.apiBase || 'https://api.telegram.org').replace(/\/+$/, '');
  const { auth, addLink, findLinks, recentLinks, pageTitle, profiles, setProfile } = opts;
  const log = opts.log || (() => {});
  const pollSec = opts.pollSeconds === undefined ? 25 : opts.pollSeconds;
  const enabled = /^\d{5,}:[A-Za-z0-9_-]{20,}$/.test(token);
  const state = { username: '', running: false, ctrl: null };

  async function call(method, params, signal) {
    let res;
    // Без таймаута один зависший запрос останавливал бота для всех чатов на ~5 минут.
    const limit = AbortSignal.timeout(method === 'getUpdates' ? (pollSec + 15) * 1000 : 15000);
    try {
      res = await fetch(base + '/bot' + token + '/' + method, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(params || {}), signal: signal ? AbortSignal.any([signal, limit]) : limit });
    } catch (e) {
      throw Object.assign(new Error('сеть: ' + ((e.cause && e.cause.code) || e.name || 'ошибка')), { network: true });
    }
    const j = await res.json().catch(() => null);
    if (!j || !j.ok) throw Object.assign(new Error((j && j.description) || ('HTTP ' + res.status)), { code: j && j.error_code, retryAfter: Number(j && j.parameters && j.parameters.retry_after) || 0 });
    return j.result;
  }
  // Обрезка не должна разрывать эмодзи: половина суррогатной пары — невалидный UTF-8, Telegram отклонит всё сообщение.
  const cut = (t, n) => { let x = String(t); if (x.length <= n) return x; x = x.slice(0, n); return /[\ud800-\udbff]$/.test(x) ? x.slice(0, -1) : x; };
  const send = (chatId, text) => {
    const p = { chat_id: chatId, text: cut(text, 3900), disable_web_page_preview: true };
    return call('sendMessage', p).catch((e) => {
      // 429 от Telegram: один повтор после указанной паузы, если она разумная.
      if (e.retryAfter && e.retryAfter <= 30) return new Promise((r) => setTimeout(r, e.retryAfter * 1000)).then(() => call('sendMessage', p));
      throw e;
    }).catch((e) => log('sendMessage: ' + e.message));
  };

  // Лимиты: 20 сообщений в минуту на чат; 5 неверных кодов за 15 минут на чат; 100 попыток кода в час на всех.
  const seen = new Map();
  const codeFails = new Map();
  let globalCodeTries = [];
  function tooFast(chatId) {
    const now = Date.now();
    const arr = (seen.get(chatId) || []).filter((t) => now - t < 60000);
    arr.push(now);
    seen.set(chatId, arr);
    if (seen.size > 5000) for (const [k, v] of seen) if (!v.length || now - v[v.length - 1] > 60000) seen.delete(k);
    return arr.length > 20 ? (arr.length === 21 ? 'warn' : 'drop') : null;
  }
  function codeBlocked(chatId) {
    const now = Date.now();
    globalCodeTries = globalCodeTries.filter((t) => now - t < 3600000);
    if (globalCodeTries.length >= 1000) return 'global'; // считаем только неверные коды: 32^8 вариантов, перебор и так безнадёжен
    const f = (codeFails.get(chatId) || []).filter((t) => now - t < 900000);
    codeFails.set(chatId, f);
    return f.length >= 5 ? 'chat' : null;
  }

  async function redeem(chatId, msg, code) {
    const blocked = codeBlocked(chatId);
    if (blocked === 'global') return send(chatId, 'Сейчас слишком много неверных кодов от разных людей. Попробуй через час.');
    if (blocked) return send(chatId, 'Слишком много неверных кодов. Подожди 15 минут и получи новый код в Kewbox.');
    const who = [msg.from.first_name, msg.from.username ? '@' + msg.from.username : ''].filter(Boolean).join(' ');
    const out = auth.telegramRedeem(code, chatId, who);
    if (out.error) {
      codeFails.set(chatId, (codeFails.get(chatId) || []).concat(Date.now()));
      globalCodeTries.push(Date.now());
      return send(chatId, out.error + '. Получи новый код в Kewbox (аватар → «Telegram-бот»).');
    }
    codeFails.delete(chatId);
    return send(chatId, 'Готово: чат подключён к аккаунту ' + out.user.username + '.\n\n' + HELP);
  }

  const fmt = (list) => list.map((r, i) => (i + 1) + '. ' + r.title + '\n' + r.url).join('\n\n');

  async function saveUrls(chatId, user, text) {
    const all = extractUrls(text);
    const urls = all.slice(0, MAX_URLS);
    const { tags, note, title: ownTitle } = split(text);
    const lines = [];
    for (const url of urls) {
      let title = urls.length === 1 ? ownTitle : '';
      if (!title) try { title = (await pageTitle(user, url)) || ''; } catch (e) { /* без названия сохраним по адресу */ }
      const out = addLink(user, { url, title, desc: urls.length === 1 ? note : '', tags, cat: 'telegram', defaultTag: 'из telegram' });
      if (out.status === 200 && out.body.success) lines.push((out.body.duplicate ? 'Уже в коллекции: ' : 'Сохранено: ') + (out.body.link.title || out.body.link.url));
      else lines.push('Не сохранено (' + url.slice(0, 60) + '): ' + ((out.body && out.body.error) || 'ошибка'));
    }
    if (all.length > MAX_URLS) lines.push('Сохраняю не больше ' + MAX_URLS + ' ссылок за раз — остальные пришли отдельным сообщением.');
    return send(chatId, lines.join('\n'));
  }

  async function handle(msg) {
    const raw = typeof msg?.text === 'string' ? msg.text : (typeof msg?.caption === 'string' ? msg.caption : null); // у фото и пересланных постов текст в caption
    if (!msg || !msg.chat || msg.chat.type !== 'private' || !msg.from || msg.from.is_bot || raw === null) return;
    const chatId = String(msg.chat.id);
    const fast = tooFast(chatId);
    if (fast === 'warn') return send(chatId, 'Слишком часто, подожди минуту.');
    if (fast) return;
    let text = raw.slice(0, 4096).trim();
    // Ссылки-гиперссылки («Читать статью» → url) и адреса без схемы Telegram отдаёт в entities, а не в тексте.
    const ents = Array.isArray(msg.entities) ? msg.entities : (Array.isArray(msg.caption_entities) ? msg.caption_entities : []);
    const extra = [];
    for (const e of ents.slice(0, 50)) {
      let u = '';
      if (e && e.type === 'text_link' && typeof e.url === 'string') u = e.url;
      else if (e && e.type === 'url' && Number.isInteger(e.offset) && Number.isInteger(e.length)) { u = raw.slice(e.offset, e.offset + e.length); if (!/^https?:\/\//i.test(u)) u = 'https://' + u; }
      if (/^https?:\/\//i.test(u) && u.length <= 2048 && !extractUrls(text).includes(u) && !extra.includes(u)) extra.push(u);
    }
    if (extra.length && !text.startsWith('/')) text = (text + '\n' + extra.join('\n')).trim();
    if (!text) return;
    const cmd = /^\/([A-Za-z_]+)(?:@\w+)?(?:\s+([\s\S]*))?$/.exec(text);
    const name = cmd && cmd[1].toLowerCase();
    const arg = cmd && (cmd[2] || '').trim();

    if ((name === 'start' || name === 'link') && arg) return redeem(chatId, msg, arg);
    const user = auth.telegramUser(chatId);
    if (!user) {
      if (!cmd && CODE_RE.test(text)) return redeem(chatId, msg, text);
      return send(chatId, NOT_LINKED);
    }
    if (user.notPro) {
      if (name === 'unlink') { auth.telegramUnlinkChat(chatId); return send(chatId, 'Чат отключён.'); }
      return send(chatId, 'Telegram-бот работает на тарифе PRO. Ссылки сейчас не сохраняются. /unlink — отключить чат.');
    }
    if (name === 'start' || name === 'help') return send(chatId, HELP);
    if (name === 'unlink') { auth.telegramUnlinkChat(chatId); return send(chatId, 'Чат отключён. Чтобы подключить снова, получи новый код в Kewbox.'); }
    if (name === 'profile') {
      const info = profiles(user);
      if (arg) {
        const n = parseInt(arg, 10);
        const low = arg.toLowerCase();
        const hit = (n >= 1 && n <= info.list.length && String(n) === arg) ? info.list[n - 1] : info.list.find((p) => p.name.toLowerCase() === low);
        const done = hit && setProfile(user, hit.id);
        if (!done) return send(chatId, 'Нет такого профиля. Напиши номер из списка /profile.');
        return send(chatId, 'Теперь сохраняю в «' + done.name + '».');
      }
      const cur = info.list.find((p) => p.id === info.current) || info.list[0];
      return send(chatId, 'Сохраняю в «' + cur.name + '». Выбрать другой — /profile номер:\n\n' + info.list.map((p, i) => (i + 1) + '. ' + p.name + (p.id === info.current ? ' ✓' : '')).join('\n'));
    }
    if (name === 'list') { const l = recentLinks(user, 5); return send(chatId, l.length ? fmt(l) : 'Пока пусто.'); }
    if (name === 'find') {
      if (!arg) return send(chatId, 'Напиши так: /find слово');
      const l = findLinks(user, arg.slice(0, 100), 5);
      return send(chatId, l.length ? fmt(l) : 'Ничего не нашлось.');
    }
    if (cmd) return send(chatId, 'Не знаю такой команды.\n\n' + HELP);
    if (extractUrls(text).length) return saveUrls(chatId, user, text);
    return send(chatId, 'Не нашёл ссылку в сообщении. Пришли адрес, который начинается с http:// или https://.\n\n/help — подсказка.');
  }

  async function loop() {
    // Offset храним на диске: после перезапуска последняя пачка сообщений иначе обрабатывается второй раз (дубли ссылок).
    let offset = 0, fails = 0;
    if (opts.offsetFile) try { offset = Math.max(0, parseInt(JSON.parse(fs.readFileSync(opts.offsetFile, 'utf8')).offset, 10) || 0); } catch (e) { /* первого запуска ещё не было */ }
    while (state.running) {
      state.ctrl = new AbortController();
      try {
        const updates = await call('getUpdates', { offset, timeout: pollSec, allowed_updates: ['message'] }, state.ctrl.signal);
        fails = 0;
        for (const u of updates) {
          offset = Math.max(offset, u.update_id + 1);
          try { await handle(u.message); } catch (e) { log('обработка сообщения: ' + e.message); }
        }
        if (opts.offsetFile && updates.length) try { fs.writeFileSync(opts.offsetFile, JSON.stringify({ offset })); } catch (e) { log('не удалось сохранить offset: ' + e.message); }
      } catch (e) {
        if (!state.running) break;
        fails++;
        if (fails === 1 || fails % 20 === 0) log('опрос Telegram: ' + e.message + (e.code === 409 ? ' (бот уже запущен в другом месте)' : ''));
        await new Promise((r) => setTimeout(r, Math.max(Math.min(30000, 1000 * 2 ** Math.min(fails, 5)), Math.min(e.retryAfter || 0, 300) * 1000)));
      }
    }
  }

  const bot = {
    enabled,
    get username() { return state.username; },
    async start() {
      if (!enabled || state.running || state.stopped) return false;
      try { state.username = (await call('getMe')).username || ''; } catch (e) {
        // Telegram недоступен при старте сервера — пробуем ещё раз в фоне, а не ждём перезапуска.
        state.retries = (state.retries || 0) + 1;
        const wait = Math.min(300000, 5000 * 2 ** Math.min(state.retries - 1, 6));
        log('Telegram-бот пока не запущен (' + e.message + '), повтор через ' + Math.round(wait / 1000) + ' с');
        state.retryTimer = setTimeout(() => bot.start().then((ok) => { if (ok && opts.onStart) opts.onStart(state.username); }), wait);
        if (state.retryTimer.unref) state.retryTimer.unref();
        return false;
      }
      state.running = true;
      loop();
      return true;
    },
    stop() { state.stopped = true; state.running = false; clearTimeout(state.retryTimer); if (state.ctrl) state.ctrl.abort(); },
    // для тестов
    handle,
  };
  return bot;
}

module.exports = { createBot, extractUrls, split };
