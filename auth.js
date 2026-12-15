// ---------- Kewbox: аккаунты, роли и тарифы ----------
// Встроенный в Node 24 модуль node:sqlite — база лежит рядом с данными (data/kewbox.db),
// поэтому переезжает вместе с ними в бэкап и в git-синхронизацию.
// Никаких нативных зависимостей: обычный `npm install` ничего не собирает.

const { DatabaseSync } = require('node:sqlite');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

// Лимиты бесплатного тарифа. Проверяются на сервере — иначе их легко обойти.
const FREE_RESOURCE_LIMIT = 50;
const FREE_PROFILE_LIMIT = 1;
const FREE_BOARD_LIMIT = 0; // сверх обязательной «Основной»
const FREE_CUSTOM_LIMIT = 2; // своих тегов, статусов и категорий сверх стандартных
// Стандартные значения не считаются «своими». Должны совпадать с app.js.
const BASE_STATUSES = ['Изучено', 'В планах', 'Устарело'];
const BASE_TAGS = ['бесплатно', 'платно', 'открытый код', 'ai', 'дизайн', 'учёба', 'инструмент', 'видео', 'импорт', 'из расширения', 'из telegram'];
const DEFAULT_CATEGORY_SLUGS = ['langs', 'langs-study', 'vpn', 'notes', 'memes', 'boards', 'design', 'productivity', 'web', 'awesome', 'selfhost', 'misc', 'ai', 'video', 'study', 'tools', 'imported', 'telegram'];
const SHARED_PROFILE_ID = 'shared';
const SESSION_TTL = 30 * 24 * 3600 * 1000; // 30 дней
const USERNAME_RE = /^[a-z0-9_.-]{3,32}$/;
const EMAIL_RE = /^[^\s@<>"',;]+@[^\s@<>"',;]+\.[^\s@<>"',;]{2,}$/;
const RESET_TTL = 60 * 60 * 1000; // ссылка сброса живёт час
const TOKEN_SCOPES = ['read', 'add']; // read — читать и искать свои ссылки, add — добавлять ссылки
const TOKEN_RE = /^kbx_[A-Za-z0-9_-]{43}$/;
const MAX_TOKENS = 10;
const TG_CODE_TTL = 10 * 60 * 1000; // код привязки Telegram живёт 10 минут

const LIMITS = {
  free: { resources: FREE_RESOURCE_LIMIT, personalProfiles: FREE_PROFILE_LIMIT, themes: 13, designs: 2, boards: FREE_BOARD_LIMIT + 1, customTags: FREE_CUSTOM_LIMIT, customStatuses: FREE_CUSTOM_LIMIT, customCategories: FREE_CUSTOM_LIMIT },
  pro: { resources: Infinity, personalProfiles: Infinity, themes: 13, designs: 12, boards: Infinity, customTags: Infinity, customStatuses: Infinity, customCategories: Infinity },
};

// Публичное описание тарифов для экрана входа: только лимиты и список возможностей.
// Безлимит (Infinity) отдаём как null — JSON не умеет Infinity. Цен и платёжных данных нет.
function publicPlans() {
  const lim = (l) => ({
    resources: Number.isFinite(l.resources) ? l.resources : null,
    personalProfiles: Number.isFinite(l.personalProfiles) ? l.personalProfiles : null,
    themes: Number.isFinite(l.themes) ? l.themes : null,
    designs: Number.isFinite(l.designs) ? l.designs : null,
    boards: Number.isFinite(l.boards) ? l.boards : null,
    customTags: Number.isFinite(l.customTags) ? l.customTags : null,
    customStatuses: Number.isFinite(l.customStatuses) ? l.customStatuses : null,
    customCategories: Number.isFinite(l.customCategories) ? l.customCategories : null,
  });
  return {
    payment: false,
    free: { limits: lim(LIMITS.free) },
    pro: { limits: lim(LIMITS.pro) },
    features: {
      free: ['Каталог и поиск', 'Базовые теги, статусы и категории', 'Базовая статистика', 'Локальное хранение данных', 'Ручной JSON-экспорт'],
      pro: ['Каталог и поиск', 'Теги, статусы и категории без ограничений', 'Полная статистика с графиками', 'Бэкап: личные копии и восстановление в один клик'],
    },
  };
}

function createAuth(dataDir, opts = {}) {
  const secureCookies = !!opts.secureCookies;
  const db = new DatabaseSync(path.join(dataDir, 'kewbox.db'));

  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      username TEXT NOT NULL UNIQUE,
      pass_hash TEXT NOT NULL,
      salt TEXT NOT NULL,
      role TEXT NOT NULL DEFAULT 'user',
      plan TEXT NOT NULL DEFAULT 'free',
      created_at INTEGER NOT NULL,
      disabled INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS sessions (
      token TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS profiles (
      id TEXT PRIMARY KEY,
      owner_id TEXT NOT NULL,
      name TEXT NOT NULL,
      shared INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT);
    CREATE TABLE IF NOT EXISTS tombstones (id TEXT PRIMARY KEY);
    CREATE INDEX IF NOT EXISTS sessions_user ON sessions(user_id);
    CREATE TABLE IF NOT EXISTS api_tokens (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      name TEXT NOT NULL,
      token_hash TEXT NOT NULL UNIQUE,
      scopes TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      last_used INTEGER
    );
    CREATE INDEX IF NOT EXISTS api_tokens_user ON api_tokens(user_id);
    CREATE TABLE IF NOT EXISTS password_resets (
      token_hash TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      expires_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS telegram_links (
      chat_id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      tg_name TEXT,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS telegram_links_user ON telegram_links(user_id);
    CREATE TABLE IF NOT EXISTS telegram_codes (
      code_hash TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      expires_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS vault_bindings (
      user_id TEXT PRIMARY KEY,
      path TEXT NOT NULL,
      vault_key TEXT NOT NULL,
      updated_at INTEGER NOT NULL
    );
  `);
  // Почта добавлена позже: у старых баз колонки нет.
  if (!db.prepare('PRAGMA table_info(users)').all().some((c) => c.name === 'email')) db.exec('ALTER TABLE users ADD COLUMN email TEXT');
  // Профиль, в который бот сохраняет ссылки (пусто = основной «Моя коллекция»).
  if (!db.prepare('PRAGMA table_info(users)').all().some((c) => c.name === 'tg_profile')) db.exec('ALTER TABLE users ADD COLUMN tg_profile TEXT');
  // Когда пользователь поставил галочку согласия с соглашением и политикой (и какой их редакции).
  if (!db.prepare('PRAGMA table_info(users)').all().some((c) => c.name === 'consent_at')) db.exec('ALTER TABLE users ADD COLUMN consent_at INTEGER; ALTER TABLE users ADD COLUMN consent_ver TEXT');
  db.exec('CREATE INDEX IF NOT EXISTS users_email ON users(email)');

  const q = {
    userByName: db.prepare('SELECT * FROM users WHERE username = ?'),
    userById: db.prepare('SELECT * FROM users WHERE id = ?'),
    usersByEmail: db.prepare('SELECT * FROM users WHERE email = ? AND disabled = 0 ORDER BY created_at LIMIT 5'),
    emailTaken: db.prepare('SELECT 1 AS x FROM users WHERE email = ? AND id != ?'),
    setEmail: db.prepare('UPDATE users SET email = ? WHERE id = ?'),
    setPass: db.prepare('UPDATE users SET pass_hash = ?, salt = ? WHERE id = ?'),
    insertReset: db.prepare('INSERT INTO password_resets (token_hash, user_id, expires_at) VALUES (?, ?, ?)'),
    resetByHash: db.prepare('SELECT * FROM password_resets WHERE token_hash = ?'),
    dropUserResets: db.prepare('DELETE FROM password_resets WHERE user_id = ?'),
    dropExpiredResets: db.prepare('DELETE FROM password_resets WHERE expires_at < ?'),
    insertToken: db.prepare('INSERT INTO api_tokens (id, user_id, name, token_hash, scopes, created_at) VALUES (?, ?, ?, ?, ?, ?)'),
    tokensByUser: db.prepare('SELECT id, name, scopes, created_at, last_used FROM api_tokens WHERE user_id = ? ORDER BY created_at'),
    countTokens: db.prepare('SELECT COUNT(*) AS n FROM api_tokens WHERE user_id = ?'),
    tokenByHash: db.prepare('SELECT t.id, t.user_id, t.scopes, t.last_used FROM api_tokens t JOIN users u ON u.id = t.user_id WHERE t.token_hash = ? AND u.disabled = 0'),
    deleteToken: db.prepare('DELETE FROM api_tokens WHERE id = ? AND user_id = ?'),
    dropUserTokens: db.prepare('DELETE FROM api_tokens WHERE user_id = ?'),
    touchToken: db.prepare('UPDATE api_tokens SET last_used = ? WHERE id = ?'),
    insertTgCode: db.prepare('INSERT INTO telegram_codes (code_hash, user_id, expires_at) VALUES (?, ?, ?)'),
    tgCodeByHash: db.prepare('SELECT * FROM telegram_codes WHERE code_hash = ?'),
    dropTgCode: db.prepare('DELETE FROM telegram_codes WHERE code_hash = ?'),
    dropUserTgCodes: db.prepare('DELETE FROM telegram_codes WHERE user_id = ?'),
    dropExpiredTgCodes: db.prepare('DELETE FROM telegram_codes WHERE expires_at < ?'),
    tgLinksByUser: db.prepare('SELECT chat_id, tg_name, created_at FROM telegram_links WHERE user_id = ? ORDER BY created_at'),
    tgLinkByChat: db.prepare('SELECT user_id FROM telegram_links WHERE chat_id = ?'),
    countTgLinks: db.prepare('SELECT COUNT(*) AS n FROM telegram_links WHERE user_id = ?'),
    insertTgLink: db.prepare('INSERT OR REPLACE INTO telegram_links (chat_id, user_id, tg_name, created_at) VALUES (?, ?, ?, ?)'),
    dropUserTgLinks: db.prepare('DELETE FROM telegram_links WHERE user_id = ?'),
    setTgProfile: db.prepare('UPDATE users SET tg_profile = ? WHERE id = ?'),
    setConsent: db.prepare('UPDATE users SET consent_at = ?, consent_ver = ? WHERE id = ?'),
    dropTgLinkByChat: db.prepare('DELETE FROM telegram_links WHERE chat_id = ?'),
    dropOtherSessions: db.prepare('DELETE FROM sessions WHERE user_id = ? AND token != ?'),
    allUsers: db.prepare('SELECT id, username, role, plan, created_at, disabled FROM users ORDER BY created_at'),
    countUsers: db.prepare('SELECT COUNT(*) AS n FROM users'),
    insertUser: db.prepare('INSERT INTO users (id, username, pass_hash, salt, role, plan, created_at, disabled) VALUES (?, ?, ?, ?, ?, ?, ?, 0)'),
    updateUser: db.prepare('UPDATE users SET role = ?, plan = ?, disabled = ? WHERE id = ?'),
    deleteUser: db.prepare('DELETE FROM users WHERE id = ?'),
    insertSession: db.prepare('INSERT INTO sessions (token, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)'),
    sessionByToken: db.prepare('SELECT s.user_id, s.expires_at FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token = ? AND u.disabled = 0'),
    dropSession: db.prepare('DELETE FROM sessions WHERE token = ?'),
    dropUserSessions: db.prepare('DELETE FROM sessions WHERE user_id = ?'),
    dropExpired: db.prepare('DELETE FROM sessions WHERE expires_at < ?'),
    profile: db.prepare('SELECT * FROM profiles WHERE id = ?'),
    profileCI: db.prepare('SELECT * FROM profiles WHERE lower(id) = lower(?)'),
    countProfiles: db.prepare('SELECT COUNT(*) AS n FROM profiles'),
    countOwned: db.prepare('SELECT COUNT(*) AS n FROM profiles WHERE owner_id = ? AND shared = 0'),
    ownedProfiles: db.prepare('SELECT * FROM profiles WHERE owner_id = ?'),
    insertProfile: db.prepare('INSERT INTO profiles (id, owner_id, name, shared) VALUES (?, ?, ?, ?)'),
    deleteProfileRow: db.prepare('DELETE FROM profiles WHERE id = ?'),
    setProfileOwner: db.prepare('UPDATE profiles SET owner_id = ? WHERE id = ?'),
    insertTombstone: db.prepare('INSERT OR IGNORE INTO tombstones (id) VALUES (?)'),
    isTombstone: db.prepare('SELECT 1 AS x FROM tombstones WHERE lower(id) = lower(?)'),
    getMeta: db.prepare('SELECT v FROM meta WHERE k = ?'),
    setMeta: db.prepare('INSERT INTO meta (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v'),
    vaultBinding: db.prepare('SELECT * FROM vault_bindings WHERE user_id = ?'),
    setVaultBinding: db.prepare('INSERT INTO vault_bindings (user_id, path, vault_key, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(user_id) DO UPDATE SET path = excluded.path, vault_key = excluded.vault_key, updated_at = excluded.updated_at'),
    dropVaultBinding: db.prepare('DELETE FROM vault_bindings WHERE user_id = ?'),
  };

  // ---------- пароли ----------
  function hashPassword(password, salt) {
    return crypto.scryptSync(String(password), salt, 64).toString('hex');
  }
  function makeSalt() {
    return crypto.randomBytes(16).toString('hex');
  }
  function verifyPassword(password, salt, expectedHex) {
    const a = Buffer.from(hashPassword(password, salt), 'hex');
    const b = Buffer.from(expectedHex, 'hex');
    // timingSafeEqual бросает на разной длине, поэтому длины сравниваем отдельно.
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  }

  // ---------- cookie ----------
  function parseCookies(header) {
    const out = {};
    for (const part of String(header || '').split(';')) {
      const i = part.indexOf('=');
      if (i < 0) continue;
      const k = part.slice(0, i).trim();
      if (!k) continue;
      try { out[k] = decodeURIComponent(part.slice(i + 1).trim()); } catch (e) { out[k] = part.slice(i + 1).trim(); }
    }
    return out;
  }
  const COOKIE_NAME = 'kewbox_sid';
  function setSessionCookie(res, token) {
    const bits = [
      COOKIE_NAME + '=' + token,
      'Path=/',
      'HttpOnly',
      'SameSite=Lax',
      'Max-Age=' + Math.floor(SESSION_TTL / 1000),
    ];
    if (secureCookies) bits.push('Secure');
    res.append('Set-Cookie', bits.join('; '));
  }
  function clearSessionCookie(res) {
    const bits = [COOKIE_NAME + '=', 'Path=/', 'HttpOnly', 'SameSite=Lax', 'Max-Age=0'];
    if (secureCookies) bits.push('Secure');
    res.append('Set-Cookie', bits.join('; '));
  }

  // ---------- сессии ----------
  function createSession(userId) {
    const token = crypto.randomBytes(32).toString('hex');
    const now = Date.now();
    q.dropExpired.run(now);
    q.insertSession.run(token, userId, now, now + SESSION_TTL);
    return token;
  }
  function publicUser(row) {
    if (!row) return null;
    const plan = row.plan === 'pro' ? 'pro' : 'free';
    return {
      id: row.id, username: row.username, role: row.role,
      plan, isPro: plan === 'pro' || row.role === 'admin',
      isAdmin: row.role === 'admin',
      limits: LIMITS[plan],
      createdAt: row.created_at,
      email: row.email || '',
    };
  }
  function userFromRequest(req) {
    const token = parseCookies(req.headers.cookie)[COOKIE_NAME];
    if (!token) return null;
    const hit = q.sessionByToken.get(token);
    if (!hit) return null;
    if (hit.expires_at < Date.now()) { q.dropSession.run(token); return null; }
    return publicUser(q.userById.get(hit.user_id));
  }

  // ---------- ограничение попыток входа ----------
  const attempts = new Map();
  // Неверные токены считаем отдельно: иначе любой сайт запросами без токена к /api/v1 (там CORS *) блокировал бы вход.
  const tokenAttempts = new Map();
  // Истёкшие блокировки (и IP в них) удаляем, а не ждём, пока адрес придёт снова.
  setInterval(() => {
    const now = Date.now();
    for (const m of [attempts, tokenAttempts]) for (const [k, v] of m) if (now > v.until) m.delete(k);
  }, 600000).unref();
  function loginBlocked(ip, map) {
    map = map || attempts;
    const rec = map.get(ip);
    if (!rec) return false;
    if (Date.now() > rec.until) { map.delete(ip); return false; }
    return rec.count >= 10;
  }
  // Сколько секунд осталось до снятия блокировки (0 — не заблокирован).
  function blockedFor(ip, map) {
    if (!loginBlocked(ip, map)) return 0;
    return Math.max(1, Math.ceil(((map || attempts).get(ip).until - Date.now()) / 1000));
  }
  function noteFailure(ip, map) {
    map = map || attempts;
    if (map.size > 10000) for (const [k, v] of map) if (Date.now() > v.until) map.delete(k);
    const rec = map.get(ip) || { count: 0, until: Date.now() + 15 * 60 * 1000 };
    rec.count += 1;
    rec.until = Date.now() + 15 * 60 * 1000;
    map.set(ip, rec);
  }

  // ---------- перенос данных первого (админского) аккаунта ----------
  // До аккаунтов всё лежало в __global_*.json и в профилях без владельца.
  // Первый зарегистрировавшийся становится админом и забирает это себе.
  function adoptLegacyData(userId) {
    if (q.getMeta.get('owner_migrated')) return;
    const stamp = new Date().toISOString().slice(0, 10).replace(/-/g, '');
    const backupDir = path.join(dataDir, '_backup-' + stamp);
    try {
      fs.mkdirSync(backupDir, { recursive: true });
      let copied = 0;
      for (const f of fs.readdirSync(dataDir)) {
        if (f.startsWith('__global_') && f.endsWith('.json')) copied += claimGlobal(userId, f);
      }
      // Профили из старого общего списка становятся личными профилями админа.
      let legacyProfiles = [];
      const pf = path.join(dataDir, '__global_profiles.json');
      try { if (fs.existsSync(pf)) legacyProfiles = JSON.parse(fs.readFileSync(pf, 'utf8')) || []; } catch (e) { legacyProfiles = []; }
      if (!Array.isArray(legacyProfiles) || !legacyProfiles.length) legacyProfiles = [{ id: 'kew', name: 'Моя коллекция' }];
      for (const p of legacyProfiles) {
        const id = String(p.id || '').trim();
        if (!id || id === SHARED_PROFILE_ID) continue;
        try { q.insertProfile.run(id, userId, String(p.name || id), 0); } catch (e) { /* уже есть */ }
        copied += backupFile(id, backupDir);
      }
      // Общий профиль: наполняет админ, читают все.
      try { q.insertProfile.run(SHARED_PROFILE_ID, userId, 'Общее', 1); } catch (e) { /* уже есть */ }
      q.setMeta.run('owner_migrated', userId);
      q.setMeta.run('owner_backup', backupDir);
      console.log(`\n👤 Первый аккаунт создан. Ваши данные перенесены к нему (${copied} файл(ов)).`);
      console.log(`🗂  Резервная копия: ${backupDir}\n`);
    } catch (e) {
      console.error('Не удалось перенести прежние данные:', e.message);
    }
  }

  // Копирует __global_<key>.json в персональное пространство g<userId>_<key>.json
  function claimGlobal(userId, fileName) {
    const key = fileName.slice('__global_'.length, -'.json'.length);
    const src = path.join(dataDir, fileName);
    const dst = path.join(dataDir, `g${userId}_${key}.json`);
    if (fs.existsSync(dst)) return 0;
    fs.copyFileSync(src, dst);
    return 1;
  }
  function backupFile(profileId, backupDir) {
    let n = 0;
    const prefix = profileId + '_';
    for (const f of fs.readdirSync(dataDir)) {
      if (!f.startsWith(prefix) || !f.endsWith('.json')) continue;
      try { fs.copyFileSync(path.join(dataDir, f), path.join(backupDir, f)); n += 1; } catch (e) {}
    }
    return n;
  }

  // ---------- регистрация и вход ----------
  const DUMMY_SALT = makeSalt();
  const DUMMY_HASH = hashPassword('x', DUMMY_SALT);
  function checkPassword(pass) {
    if (/[^\x20-\x7E]/.test(pass)) return { error: 'У вас другая раскладка', code: 'password_layout' };
    if (pass.length < 8) return { error: 'Пароль минимум 8 символов', code: 'password_short' };
    if (pass.length > 128) return { error: 'Пароль слишком длинный (максимум 128 символов)', code: 'password_long' };
    return null;
  }
  // '' — адрес не указан (можно), null — указан неверно.
  function normEmail(v) {
    const e = String(v == null ? '' : v).trim().toLowerCase();
    if (!e) return '';
    return e.length <= 254 && EMAIL_RE.test(e) ? e : null;
  }
  function register(username, password, email) {
    if (typeof username !== 'string' || typeof password !== 'string' || (email != null && typeof email !== 'string')) return { error: 'Неверный формат данных' };
    const name = String(username || '').trim().toLowerCase();
    const pass = String(password || '');
    if (!USERNAME_RE.test(name)) return { error: 'Логин: 3–32 символа, латиница, цифры, . _ -' };
    const bad = checkPassword(pass);
    if (bad) return bad;
    const mail = normEmail(email);
    if (mail === null) return { error: 'Похоже, в адресе почты опечатка', code: 'email' };
    if (q.userByName.get(name)) return { error: 'Такой логин уже занят' };
    // Одна почта — один аккаунт: иначе чужие аккаунты с вашей почтой вытесняют ваш из письма сброса.
    if (mail && q.emailTaken.get(mail, '')) return { error: 'Эта почта уже привязана к другому аккаунту', code: 'email' };

    const isFirst = q.countUsers.get().n === 0;
    const id = crypto.randomBytes(6).toString('hex');
    const salt = makeSalt();
    const now = Date.now();
    // Первый аккаунт — это вы: админ и PRO, чтобы вы могли настраивать всё остальное.
    const role = isFirst ? 'admin' : 'user';
    const plan = isFirst ? 'pro' : 'free';
    q.insertUser.run(id, name, hashPassword(pass, salt), salt, role, plan, now);
    if (mail) q.setEmail.run(mail, id);
    if (isFirst) adoptLegacyData(id);
    return { user: publicUser(q.userById.get(id)), isFirst };
  }

  function login(username, password, ip) {
    const wait = blockedFor(ip);
    if (wait) return { error: 'Слишком много попыток входа. Подождите ' + Math.ceil(wait / 60) + ' мин.', retryAfter: wait };
    const name = String(username || '').trim().toLowerCase();
    const row = q.userByName.get(name);
    // Считаем пароль даже для несуществующего логина, чтобы по времени ответа нельзя было
    // перебирать имена пользователей.
    const ok = row ? verifyPassword(String(password || ''), row.salt, row.pass_hash) : verifyPassword(String(password || ''), DUMMY_SALT, DUMMY_HASH);
    if (!row || !ok) {
      noteFailure(ip);
      const wait2 = blockedFor(ip);
      if (wait2) return { error: 'Слишком много попыток входа. Подождите ' + Math.ceil(wait2 / 60) + ' мин.', retryAfter: wait2 };
      const left = 10 - ((attempts.get(ip) || {}).count || 0);
      return { error: 'Неверный логин или пароль' + (left <= 3 ? '. Осталось попыток: ' + left : '') };
    }
    if (row.disabled) return { error: 'Аккаунт отключён администратором' };
    // Счётчик неудач не обнуляем: иначе, входя в свой аккаунт между попытками, можно бесконечно подбирать чужой пароль.
    return { user: publicUser(row) };
  }

  // ---------- доступ к данным профиля ----------
  // Возвращает { ok } либо { ok:false, status, body }.
  function checkAccess(user, profileId, mode) {
    const write = mode === 'write';
    profileId = String(profileId);
    // На файловой системе без учёта регистра SHARED и shared — один и тот же файл, поэтому
    // любой не канонический вариант написания зарезервированных id отклоняем целиком.
    if (profileId !== SHARED_PROFILE_ID && profileId.toLowerCase() === SHARED_PROFILE_ID) return deny(403, 'Недопустимый id профиля');
    if (/^g[a-f0-9]{12}$/i.test(profileId) && !/^g[a-f0-9]{12}$/.test(profileId)) return deny(403, 'Недопустимый id профиля');
    const isSharedId = profileId === SHARED_PROFILE_ID;
    const globalNs = /^g[a-f0-9]{12}$/.test(profileId);
    const row = q.profile.get(profileId);
    // id становится частью имени файла, а лишние символы схлопываются в «_»: без этой проверки «my.list»
    // читал бы файл чужого профиля «my_list». «_» в начале — служебные файлы (__global_*).
    if (!row && (!/^[A-Za-z0-9_-]{1,64}$/.test(profileId) || profileId[0] === '_')) return deny(400, 'Недопустимый id профиля');

    if (globalNs) {
      if (profileId.slice(1) !== user.id) return deny(403, 'Это чужие настройки');
      return { ok: true };
    }
    if (isSharedId) {
      if (!write) return { ok: true };
      if (!user.isAdmin) return deny(403, 'Общий профиль пополняет только администратор');
      return { ok: true };
    }
    if (!row) {
      const clash = q.profileCI.get(profileId);
      if (clash && clash.id !== profileId) return deny(404, 'Профиль недоступен');
      if (q.isTombstone.get(profileId)) return deny(404, 'Профиль недоступен');
      // Файлы есть, а владельца в базе нет: профиль пришёл через git с другого компьютера (kewbox.db не синхронизируется).
      // Такие данные открываем и занимаем только админу — иначе их прочитал бы и забрал себе любой аккаунт.
      if (!user.isAdmin && orphanFilesExist(profileId)) return deny(404, 'Профиль недоступен');
      // Личный id «p<id аккаунта>» занимает только его хозяин: иначе, зная id, можно заранее занять чужую коллекцию.
      // Админ — исключение: на второй машине (после git pull) у него новый id, а старая коллекция p<старый id> — его же.
      if (write && !user.isAdmin && /^p[a-f0-9]{12}$/i.test(profileId) && profileId !== personalProfileId(user)) return deny(403, 'Это чужой профиль');
      if (!write) return { ok: true }; // читать ещё нечего, файл не создан
      if (!user.isPro && q.ownedProfiles.all(user.id).filter((p) => !p.shared).length >= FREE_PROFILE_LIMIT) {
        return deny(403, 'Бесплатно доступен один личный профиль', 'quota');
      }
      return { ok: true, claim: true, ownerId: user.id, name: profileId };
    }
    if (row.shared) {
      if (!write) return { ok: true };
      if (!user.isAdmin) return deny(403, 'Общий профиль пополняет только администратор');
      return { ok: true };
    }
    if (row.owner_id !== user.id) return deny(404, 'Профиль недоступен');
    return { ok: true };
  }
  // Есть ли на диске файлы «<id>_<ключ>.json» (без учёта регистра: на Windows «Kew» и «kew» — одни файлы).
  function orphanFilesExist(profileId) {
    const pre = String(profileId).toLowerCase() + '_';
    try {
      return fs.readdirSync(dataDir).some((f) => { const l = f.toLowerCase(); return l.startsWith(pre) && /^[a-z0-9-]+\.json$/.test(l.slice(pre.length)); });
    } catch (e) { return false; }
  }
  function deny(status, error, code) {
    return { ok: false, status, body: { success: false, error, code: code || null } };
  }

  // Уже сохранённое значение: нужно, чтобы считать лимит только по НОВЫМ своим значениям
  // (старые данные сверх лимита не должны блокировать любую правку).
  function readSaved(profileId, key) {
    try {
      const f = path.join(dataDir, String(profileId).replace(/[^a-zA-Z0-9_:-]/g, '_') + '_' + key + '.json');
      return JSON.parse(fs.readFileSync(f, 'utf8'));
    } catch (e) { return null; }
  }
  const strSet = (list, skip) => new Set((Array.isArray(list) ? list : []).filter((x) => typeof x === 'string' && !skip.includes(x)));
  const tagsOf = (list) => {
    const s = new Set();
    for (const r of Array.isArray(list) ? list : []) {
      if (r && Array.isArray(r.tags)) r.tags.forEach((t) => { if (typeof t === 'string' && !BASE_TAGS.includes(t.toLowerCase())) s.add(t.toLowerCase()); });
    }
    return s;
  };
  const slugsOf = (list) => strSet((Array.isArray(list) ? list : []).map((c) => c && c.slug), DEFAULT_CATEGORY_SLUGS);
  // Превышен лимит, только если появились новые значения и всего их стало больше лимита.
  function overCustom(next, prev, limit) {
    for (const v of next) if (!prev.has(v) && next.size > limit) return true;
    return false;
  }

  // Проверка лимитов тарифа по содержимому, которое собираются записать.
  function checkQuota(user, profileId, key, value) {
    if (user.isPro) return null;
    const isSharedId = profileId === SHARED_PROFILE_ID;
    if (!isSharedId) {
      const custom = (what, over) => over ? deny(403, `Бесплатно можно добавить до ${FREE_CUSTOM_LIMIT} своих ${what}. Это тариф PRO.`, 'quota') : null;
      if (key === 'resources') {
        const hit = custom('тегов', overCustom(tagsOf(value), tagsOf(readSaved(profileId, key)), FREE_CUSTOM_LIMIT));
        if (hit) return hit;
      }
      if (key === 'custom-statuses') {
        const hit = custom('статусов', overCustom(strSet(value, BASE_STATUSES), strSet(readSaved(profileId, key), BASE_STATUSES), FREE_CUSTOM_LIMIT));
        if (hit) return hit;
      }
      if (key === 'categories') {
        const hit = custom('категорий', overCustom(slugsOf(value), slugsOf(readSaved(profileId, key)), FREE_CUSTOM_LIMIT));
        if (hit) return hit;
      }
    }
    if (key === 'resources' && !isSharedId) {
      const n = Array.isArray(value) ? value.length : 0;
      const prev = readSaved(profileId, key);
      // После перехода с PRO на FREE ресурсов может быть больше лимита: удалять и править их можно, добавлять — нет.
      if (n > FREE_RESOURCE_LIMIT && n > (Array.isArray(prev) ? prev.length : 0)) {
        return deny(403, `Бесплатно можно хранить ${FREE_RESOURCE_LIMIT} ресурсов. Это тариф PRO.`, 'quota');
      }
    }
    // Доски: первая («Основная») есть всегда, поэтому личим только добавленные сверх неё.
    if (key === 'boards' && !isSharedId && Array.isArray(value)) {
      // Считаем все доски, кроме одной «main»: и без id, и повторы «main» — иначе ими обходился лимит.
      const extra = value.filter((b) => b && typeof b === 'object').length - (value.some((b) => b && b.id === 'main') ? 1 : 0);
      const prevBoards = readSaved(profileId, key);
      const prevExtra = Array.isArray(prevBoards) ? prevBoards.filter((b) => b && typeof b === 'object').length - (prevBoards.some((b) => b && b.id === 'main') ? 1 : 0) : 0;
      if (extra > FREE_BOARD_LIMIT && extra > prevExtra) {
        return deny(403, `Бесплатно доступна ${FREE_BOARD_LIMIT + 1} доска. Это тариф PRO.`, 'quota');
      }
    }
    return null;
  }

  // Общий профиль должен быть виден в списке у всех, даже если клиент его не знает.
  function withSharedProfile(profiles) {
    if (!Array.isArray(profiles)) return profiles;
    if (profiles.some((p) => p && p.shared)) return profiles;
    const shared = q.profile.get(SHARED_PROFILE_ID);
    if (!shared) return profiles;
    return profiles.concat([{ id: SHARED_PROFILE_ID, name: shared.name || 'Общее', description: 'Наполняет администратор, доступно всем', color: 'gold', shared: true, readonly: true }]);
  }

  // Список профилей приходит из браузера, поэтому его нельзя принимать как есть:
  // выбрасываем чужие id, занимаем свободные (с проверкой тарифа) и гарантируем каждому
  // собственную коллекцию. Иначе новый аккаунт по умолчанию получил бы профиль 'kew'
  // и увидел бы данные админа.
  function sanitizeProfileList(user, profiles) {
    const list = Array.isArray(profiles) ? profiles.filter((p) => p && typeof p.id === 'string') : [];
    const out = [];
    const seen = new Set();
    for (const p of list) {
      const canon = p.id.toLowerCase();
      if (seen.has(canon)) continue;
      if ('empty' in p) { if (p.empty === true) p.empty = true; else delete p.empty; } // флаг «пустой профиль» — только булево true
      if (canon === SHARED_PROFILE_ID && p.id !== SHARED_PROFILE_ID) continue;
      if (/^g[a-f0-9]{12}$/i.test(p.id)) continue; // пространство имён настроек — не профиль
      if (p.shared) {
        if (p.id !== SHARED_PROFILE_ID) continue;
        seen.add(canon);
        out.push({ id: SHARED_PROFILE_ID, name: 'Общее', description: 'Наполняет администратор, доступно всем', color: 'gold', shared: true, readonly: true });
        continue;
      }
      if (canon === SHARED_PROFILE_ID) continue; // id общего профиля без флага shared — подделка
      const row = q.profile.get(p.id);
      const clash = q.profileCI.get(p.id);
      if (clash && clash.id !== p.id) continue; // совпадает с чужим id с точностью до регистра
      if (row) {
        if (row.owner_id !== user.id) continue; // чужой профиль в списке — выбрасываем молча
        seen.add(canon);
        out.push(p);
        continue;
      }
      if (!/^[A-Za-z0-9_-]{1,64}$/.test(p.id)) continue; // имя файла строится из id
      if (q.isTombstone.get(p.id)) continue;  // освобождённый после удаления аккаунта id не занимается заново
      if (p.id[0] === '_') continue;
      if (!user.isAdmin && /^p[a-f0-9]{12}$/i.test(p.id) && p.id !== personalProfileId(user)) continue; // чужой личный id
      if (!user.isAdmin && orphanFilesExist(p.id)) continue; // данные без владельца (пришли через git) — только админу
      const owned = q.countOwned.get(user.id).n;
      if (!user.isPro && owned >= FREE_PROFILE_LIMIT) continue;
      try {
        q.insertProfile.run(p.id, user.id, String(p.name || p.id).slice(0, 40), 0);
      } catch (e) { continue; }
      seen.add(canon);
      out.push(p);
    }
    if (!out.some((p) => !p.shared)) {
      out.push({ id: personalProfileId(user), name: 'Моя коллекция', description: 'Личные ресурсы', color: 'lavender' });
    }
    // Общий профиль в списке всегда один и всегда последний.
    return withSharedProfile(out.filter((p) => !p.shared));
  }

  function personalProfileId(user) {
    return 'p' + user.id;
  }

  // ---------- админка ----------
  const api = {
    db, q, publicUser, userFromRequest, createSession, setSessionCookie, clearSessionCookie,
    recordConsent(userId, ver) { q.setConsent.run(Date.now(), String(ver || '').slice(0, 32), userId); },
    parseCookies, loginBlocked, checkAccess, checkQuota, withSharedProfile, sanitizeProfileList, personalProfileId,
    hashPassword, verifyPassword,
    limits: LIMITS,
    sharedProfileId: SHARED_PROFILE_ID,

    requireAuth(req, res, next) {
      const user = userFromRequest(req);
      if (!user) return res.status(401).json({ success: false, error: 'Нужно войти' });
      req.user = user;
      next();
    },
    requireAdmin(req, res, next) {
      if (!req.user || !req.user.isAdmin) return res.status(403).json({ success: false, error: 'Нужны права администратора' });
      next();
    },
    requirePro(req, res, next) {
      if (!req.user) return res.status(401).json({ success: false, error: 'Нужно войти' });
      if (!req.user.isPro) return res.status(403).json({ success: false, error: 'Функция доступна на тарифе PRO', code: 'pro' });
      next();
    },

    register,
    login,
    normEmail,

    // ---------- личные API-токены ----------
    // Токен показывается один раз при создании; в базе только sha256. Работает лишь на /api/v1 по заголовку
    // Authorization: Bearer — куки там не принимаются, поэтому чужая страница не может действовать от имени владельца.
    createToken(userId, password, name, scopes, ip) {
      if (loginBlocked(ip)) return { error: 'Слишком много попыток. Подождите 15 минут.' };
      const row = q.userById.get(userId);
      if (!row) return { error: 'Пользователь не найден' };
      if (row.plan !== 'pro' && row.role !== 'admin') return { error: 'Расширение и Telegram-бот — на тарифе PRO' };
      if (!verifyPassword(String(password || ''), row.salt, row.pass_hash)) { noteFailure(ip); return { error: 'Неверный пароль' }; }
      const sc = TOKEN_SCOPES.filter((s) => Array.isArray(scopes) && scopes.includes(s));
      if (!sc.length) return { error: 'Выберите, что разрешить токену' };
      if (q.countTokens.get(userId).n >= MAX_TOKENS) return { error: 'Не больше ' + MAX_TOKENS + ' токенов. Удалите ненужные.' };
      const label = String(name || '').replace(/[\u0000-\u001f\u007f<>]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 40) || 'Токен';
      const token = 'kbx_' + crypto.randomBytes(32).toString('base64url');
      const id = crypto.randomBytes(4).toString('hex');
      q.insertToken.run(id, userId, label, crypto.createHash('sha256').update(token).digest('hex'), sc.join(','), Date.now());
      return { token, info: { id, name: label, scopes: sc, createdAt: Date.now(), lastUsed: null } };
    },
    listTokens(userId) {
      return q.tokensByUser.all(userId).map((t) => ({ id: t.id, name: t.name, scopes: t.scopes.split(','), createdAt: t.created_at, lastUsed: t.last_used || null }));
    },
    revokeToken(userId, id) {
      return q.deleteToken.run(String(id || ''), userId).changes > 0;
    },
    // ---------- Telegram-бот ----------
    // Код привязки: одноразовый, 10 минут, в базе только sha256. Выдаётся по паролю (как токен), потому что бот
    // получает право добавлять ссылки. Чат привязывается к одному аккаунту; на аккаунт не больше 3 чатов.
    telegramStatus(userId) {
      return { chats: q.tgLinksByUser.all(userId).map((l) => ({ name: l.tg_name || '', createdAt: l.created_at })), profile: (q.userById.get(userId) || {}).tg_profile || '' };
    },
    telegramMakeCode(userId, password, ip) {
      if (loginBlocked(ip)) return { error: 'Слишком много попыток. Подождите 15 минут.' };
      const row = q.userById.get(userId);
      if (!row) return { error: 'Пользователь не найден' };
      if (row.plan !== 'pro' && row.role !== 'admin') return { error: 'Расширение и Telegram-бот — на тарифе PRO' };
      if (!verifyPassword(String(password || ''), row.salt, row.pass_hash)) { noteFailure(ip); return { error: 'Неверный пароль' }; }
      if (q.countTgLinks.get(userId).n >= 3) return { error: 'Уже подключено 3 чата. Отключите ненужные.' };
      const now = Date.now();
      q.dropExpiredTgCodes.run(now);
      q.dropUserTgCodes.run(userId); // действует только последний код
      const ALPHA = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
      const bytes = crypto.randomBytes(8);
      let code = '';
      for (let i = 0; i < 8; i++) code += ALPHA[bytes[i] % ALPHA.length];
      q.insertTgCode.run(crypto.createHash('sha256').update(code).digest('hex'), userId, now + TG_CODE_TTL);
      return { code, expiresAt: now + TG_CODE_TTL };
    },
    telegramRedeem(code, chatId, tgName) {
      const c = String(code || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
      if (c.length !== 8) return { error: 'Код не подошёл' };
      const hash = crypto.createHash('sha256').update(c).digest('hex');
      const rec = q.tgCodeByHash.get(hash);
      if (!rec || rec.expires_at < Date.now()) return { error: 'Код не подошёл или устарел' };
      const row = q.userById.get(rec.user_id);
      if (!row || row.disabled) return { error: 'Код не подошёл' };
      q.dropTgCode.run(hash);
      if (q.countTgLinks.get(rec.user_id).n >= 3 && !q.tgLinkByChat.get(String(chatId))) return { error: 'Уже подключено 3 чата' };
      q.insertTgLink.run(String(chatId), rec.user_id, String(tgName || '').slice(0, 64), Date.now());
      return { user: publicUser(row) };
    },
    // null — чат не привязан; { notPro: true } — привязан, но тариф уже FREE.
    telegramUser(chatId) {
      const l = q.tgLinkByChat.get(String(chatId));
      const row = l && q.userById.get(l.user_id);
      if (!row || row.disabled) return null;
      if (row.plan !== 'pro' && row.role !== 'admin') return { notPro: true };
      return Object.assign(publicUser(row), { tgProfile: row.tg_profile || '' });
    },
    telegramSetProfile(userId, profileId) { q.setTgProfile.run(profileId ? String(profileId).slice(0, 60) : null, userId); },
    telegramUnlinkChat(chatId) { return q.dropTgLinkByChat.run(String(chatId)).changes > 0; },
    telegramUnlinkAll(userId) { q.dropUserTgLinks.run(userId); q.dropUserTgCodes.run(userId); },

    // Возвращает { user, scopes } либо { status, error }.
    userFromToken(req, ip) {
      const m = /^Bearer (\S+)$/.exec(String(req.headers.authorization || ''));
      const raw = m && m[1];
      // Запрос без токена или с мусором вместо токена — не попытка подбора, его не считаем.
      if (!raw || !TOKEN_RE.test(raw)) return { status: 401, error: 'Неверный или отозванный токен' };
      if (loginBlocked(ip, tokenAttempts)) return { status: 429, error: 'Слишком много неверных токенов. Подождите 15 минут.' };
      const rec = q.tokenByHash.get(crypto.createHash('sha256').update(raw).digest('hex'));
      if (!rec) { noteFailure(ip, tokenAttempts); return { status: 401, error: 'Неверный или отозванный токен' }; }
      const now = Date.now();
      if (!rec.last_used || now - rec.last_used > 60000) q.touchToken.run(now, rec.id);
      const owner = q.userById.get(rec.user_id);
      if (owner.plan !== 'pro' && owner.role !== 'admin') return { status: 403, error: 'Расширение и API — на тарифе PRO' };
      return { user: publicUser(owner), scopes: rec.scopes.split(',') };
    },
    requireToken(scope) {
      return (req, res, next) => {
        const out = api.userFromToken(req, req.ip || 'unknown');
        if (out.error) return res.status(out.status).json({ success: false, error: out.error });
        if (scope && !out.scopes.includes(scope) && !(scope === 'any')) return res.status(403).json({ success: false, error: 'У токена нет права «' + scope + '»' });
        req.user = out.user; req.tokenScopes = out.scopes;
        next();
      };
    },

    // Почта нужна для сброса пароля. Менять можно только зная текущий пароль: иначе украденная сессия перехватит аккаунт.
    changeEmail(userId, password, email, ip) {
      if (loginBlocked(ip)) return { error: 'Слишком много попыток. Подождите 15 минут.' };
      const row = q.userById.get(userId);
      if (!row) return { error: 'Пользователь не найден' };
      if (!verifyPassword(String(password || ''), row.salt, row.pass_hash)) { noteFailure(ip); return { error: 'Неверный пароль' }; }
      const mail = normEmail(email);
      if (mail === null) return { error: 'Похоже, в адресе почты опечатка' };
      if (mail && q.emailTaken.get(mail, userId)) return { error: 'Эта почта уже привязана к другому аккаунту' };
      q.setEmail.run(mail || null, userId);
      q.dropUserResets.run(userId); // ссылка, ушедшая на старую почту, больше не действует
      return { user: publicUser(q.userById.get(userId)) };
    },
    // Смена пароля из профиля: остальные устройства выходят, текущее остаётся.
    changePassword(userId, current, next, keepToken, ip) {
      if (loginBlocked(ip)) return { error: 'Слишком много попыток. Подождите 15 минут.' };
      const row = q.userById.get(userId);
      if (!row) return { error: 'Пользователь не найден' };
      if (!verifyPassword(String(current || ''), row.salt, row.pass_hash)) { noteFailure(ip); return { error: 'Неверный текущий пароль' }; }
      const pass = String(next || '');
      const bad = checkPassword(pass);
      if (bad) return bad;
      const salt = makeSalt();
      q.setPass.run(hashPassword(pass, salt), salt, userId);
      q.dropOtherSessions.run(userId, keepToken || '');
      q.dropUserResets.run(userId);
      return { ok: true };
    },
    // Сброс пароля. В базе хранится только хэш токена: утечка базы не даёт готовых ссылок.
    // Возвращает по одному токену на каждый аккаунт с этой почтой (обычно один).
    startReset(email) {
      const mail = normEmail(email);
      if (!mail) return [];
      const now = Date.now();
      q.dropExpiredResets.run(now);
      return q.usersByEmail.all(mail).map((u) => {
        const token = crypto.randomBytes(32).toString('hex');
        q.dropUserResets.run(u.id); // действует только последняя ссылка
        q.insertReset.run(crypto.createHash('sha256').update(token).digest('hex'), u.id, now + RESET_TTL);
        return { username: u.username, token };
      });
    },
    finishReset(token, password) {
      const t = String(token || '');
      if (!/^[a-f0-9]{64}$/.test(t)) return { error: 'Ссылка недействительна или устарела', code: 'token' };
      const hash = crypto.createHash('sha256').update(t).digest('hex');
      const rec = q.resetByHash.get(hash);
      if (!rec || rec.expires_at < Date.now()) { if (rec) q.dropUserResets.run(rec.user_id); return { error: 'Ссылка недействительна или устарела', code: 'token' }; }
      const pass = String(password || '');
      const bad = checkPassword(pass);
      if (bad) return bad; // токен остаётся: можно ввести другой пароль
      const salt = makeSalt();
      q.setPass.run(hashPassword(pass, salt), salt, rec.user_id);
      q.dropUserSessions.run(rec.user_id);
      q.dropUserTokens.run(rec.user_id);
      q.dropUserTgLinks.run(rec.user_id);
      q.dropUserResets.run(rec.user_id);
      return { ok: true };
    },

    listUsers() {
      return q.allUsers.all().map((r) => Object.assign(publicUser(r), { disabled: !!r.disabled, email: undefined }));
    },
    updateUser(id, patch) {
      const row = q.userById.get(id);
      if (!row) return { error: 'Пользователь не найден' };
      if ((patch.role !== undefined && patch.role !== 'admin' && patch.role !== 'user') || (patch.plan !== undefined && patch.plan !== 'pro' && patch.plan !== 'free') || (patch.disabled !== undefined && typeof patch.disabled !== 'boolean')) return { error: 'Неверные значения: role admin|user, plan pro|free, disabled true|false' };
      const role = patch.role === 'admin' || patch.role === 'user' ? patch.role : row.role;
      const plan = patch.plan === 'pro' || patch.plan === 'free' ? patch.plan : row.plan;
      const disabled = patch.disabled === undefined ? row.disabled : (patch.disabled ? 1 : 0);
      const activeAdmins = q.allUsers.all().filter((u) => u.role === 'admin' && !u.disabled).length;
      if (row.role === 'admin' && !row.disabled && (role !== 'admin' || disabled) && activeAdmins <= 1) return { error: 'Нельзя снять права или отключить единственного администратора' };
      q.updateUser.run(role, plan, disabled, id);
      if (disabled) { q.dropUserSessions.run(id); q.dropUserTokens.run(id); q.dropUserTgLinks.run(id); q.dropUserResets.run(id); }
      return { user: publicUser(q.userById.get(id)) };
    },
    deleteUser(id) {
      const row = q.userById.get(id);
      if (!row) return { error: 'Пользователь не найден' };
      const admins = q.allUsers.all().filter((u) => u.role === 'admin' && u.disabled === 0);
      if (row.role === 'admin' && admins.length <= 1) return { error: 'Нельзя удалить единственного администратора' };
      q.dropUserSessions.run(id);
      q.dropUserTokens.run(id);
      q.dropUserTgLinks.run(id);
      q.dropUserTgCodes.run(id);
      q.dropUserResets.run(id);
      const heir = admins.find((u) => u.id !== id);
      for (const p of q.ownedProfiles.all(id)) {
        // Общий профиль не принадлежит одному человеку: при удалении админа он переходит другому админу.
        if (p.shared) { if (heir) q.setProfileOwner.run(heir.id, p.id); continue; }
        q.insertTombstone.run(p.id);
        q.deleteProfileRow.run(p.id);
        this.orphanFiles(p.id);
      }
      this.orphanFiles('g' + id); // настройки аккаунта
      try { fs.rmSync(path.join(dataDir, '_userbackup', id), { recursive: true, force: true }); } catch (e) {}
      q.deleteUser.run(id);
      return { ok: true };
    },
    // Владелец удаляет свой профиль. Id уходит в tombstone, как при удалении аккаунта: иначе устаревшее
    // устройство первым же сохранением заняло бы его заново и вернуло удалённые данные.
    deleteProfile(user, profileId) {
      const row = q.profile.get(String(profileId));
      if (!row || row.owner_id !== user.id) return { status: 404, error: 'Профиль недоступен' };
      if (row.shared) return { status: 403, error: 'Общий профиль удалить нельзя' };
      if (q.countOwned.get(user.id).n <= 1) return { status: 400, error: 'Нельзя удалить единственный личный профиль' };
      q.insertTombstone.run(row.id);
      q.deleteProfileRow.run(row.id);
      this.orphanFiles(row.id);
      if (q.userById.get(user.id).tg_profile === row.id) q.setTgProfile.run('', user.id);
      return { ok: true };
    },
    // Файлы удалённого пользователя уводим из обращения: переименовываем, чтобы их
    // не мог подхватить новый аккаунт с тем же именем профиля.
    // После «<id>_» — только ключ без «_»: у профиля «kew» нельзя зацепить файлы профиля «kew_x» («kew_x_resources.json»).
    orphanFiles(profileId) {
      const prefix = profileId + '_';
      for (const f of fs.readdirSync(dataDir)) {
        if (!f.startsWith(prefix) || !/^[a-z0-9-]+\.json$/i.test(f.slice(prefix.length))) continue;
        try { fs.renameSync(path.join(dataDir, f), path.join(dataDir, f + '.orphan')); } catch (e) {}
      }
    },
    // ---------- Obsidian: у каждого аккаунта своя папка заметок ----------
    vaultFor(userId) {
      const r = q.vaultBinding.get(userId);
      return r ? { path: r.path, key: r.vault_key, updatedAt: r.updated_at } : null;
    },
    setVault(userId, vaultPath, key) {
      q.setVaultBinding.run(userId, vaultPath, key, Date.now());
      return this.vaultFor(userId);
    },
    dropVault(userId) { q.dropVaultBinding.run(userId); },

    stats() {
      const all = q.allUsers.all();
      return {
        users: all.length,
        pro: all.filter((u) => u.plan === 'pro').length,
        admins: all.filter((u) => u.role === 'admin').length,
        disabled: all.filter((u) => u.disabled).length,
        profiles: q.countProfiles.get().n,
      };
    },
  };
  return api;
}

module.exports = { createAuth, publicPlans, LIMITS, SHARED_PROFILE_ID };
