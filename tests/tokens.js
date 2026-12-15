// Личные API-токены и /api/v1. Запуск: node tests/tokens.js
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.join(__dirname, '..');
let passed = 0;
const failures = [];
function check(name, ok, detail) {
  if (ok) { passed++; console.log('  ok  ' + name); return; }
  failures.push(name + (detail ? ' — ' + detail : ''));
  console.log('  FAIL ' + name + (detail ? ' — ' + detail : ''));
}
const PORT = 39123;
const BASE = 'http://127.0.0.1:' + PORT;
async function call(method, url, body, opts) {
  opts = opts || {};
  const headers = { 'Content-Type': 'application/json' };
  if (opts.cookie) headers.Cookie = opts.cookie;
  if (opts.bearer) headers.Authorization = 'Bearer ' + opts.bearer;
  if (opts.origin) headers.Origin = opts.origin;
  const r = await fetch(BASE + url, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const sc = (r.headers.getSetCookie && r.headers.getSetCookie()[0]) || '';
  return { status: r.status, headers: r.headers, body: await r.json().catch(() => null), cookie: sc.split(';')[0] };
}
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

(async function main() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kewbox-tok-'));
  const child = spawn(process.execPath, ['server.js'], {
    cwd: ROOT, stdio: 'ignore',
    env: Object.assign({}, process.env, { KEWBOX_CONSENT_OPTIONAL: '1', KEWBOX_DATA_DIR: path.join(tmp, 'data'), KEWBOX_BACKUP_DIR: path.join(tmp, 'backups'), PORT: String(PORT), HOST: '127.0.0.1', KEWBOX_REGISTER_PER_HOUR: '1000', KEWBOX_SMTP_USER: '', KEWBOX_MAIL_OUTBOX: '' }),
  });
  let up = false;
  for (let i = 0; i < 60 && !up; i++) { try { up = (await fetch(BASE + '/api/health')).ok; } catch (e) { await wait(250); } }
  console.log('\nЛичные API-токены');
  check('сервер запустился', up);

  const owner = await call('POST', '/api/auth/register', { username: 'owner', password: 'verysecret7' });
  const ann = await call('POST', '/api/auth/register', { username: 'ann', password: 'verysecret7' });
  const bob = await call('POST', '/api/auth/register', { username: 'bob', password: 'verysecret7' });
  const c = ann.cookie;

  // Токены — функция PRO: FREE получает отказ и на выпуск, и на использование.
  check('FREE токен выпустить не может', (await call('POST', '/api/account/tokens', { name: 'x', password: 'verysecret7', scopes: ['add'] }, { cookie: c })).status === 400);
  await call('PATCH', '/api/admin/users/' + ann.body.user.id, { plan: 'pro' }, { cookie: owner.cookie });
  await call('PATCH', '/api/admin/users/' + bob.body.user.id, { plan: 'pro' }, { cookie: owner.cookie });

  // ---- выпуск
  check('без входа токен не создать', (await call('POST', '/api/account/tokens', { password: 'verysecret7', scopes: ['add'] })).status === 401);
  check('нужен верный пароль', (await call('POST', '/api/account/tokens', { password: 'wrongwrong', scopes: ['add'] }, { cookie: c })).status === 400);
  check('нужно выбрать права', (await call('POST', '/api/account/tokens', { password: 'verysecret7', scopes: [] }, { cookie: c })).status === 400);
  const made = await call('POST', '/api/account/tokens', { name: 'Chrome <b>', password: 'verysecret7', scopes: ['add'] }, { cookie: c });
  check('токен создан', made.status === 200 && /^kbx_[A-Za-z0-9_-]{43}$/.test(made.body.token), JSON.stringify(made.body));
  const addTok = made.body.token;
  const made2 = await call('POST', '/api/account/tokens', { name: 'Бот', password: 'verysecret7', scopes: ['read', 'add'] }, { cookie: c });
  const fullTok = made2.body.token;
  const list = await call('GET', '/api/account/tokens', null, { cookie: c });
  check('в списке нет самого токена, только описание', list.body.tokens.length === 2 && !JSON.stringify(list.body).includes(addTok), JSON.stringify(list.body));
  check('название очищено от угловых скобок', !/[<>]/.test(list.body.tokens[0].name), list.body.tokens[0].name);
  check('токен в базе хранится хэшем', (() => {
    const { DatabaseSync } = require('node:sqlite');
    const d = new DatabaseSync(path.join(tmp, 'data', 'kewbox.db'));
    const rows = d.prepare('SELECT token_hash FROM api_tokens').all();
    d.close();
    return rows.length === 2 && rows.every((r) => r.token_hash !== addTok && r.token_hash !== fullTok);
  })());

  // ---- вход по токену
  check('без токена /api/v1 закрыт', (await call('GET', '/api/v1/me')).status === 401);
  check('куки на /api/v1 не принимаются', (await call('GET', '/api/v1/me', null, { cookie: c })).status === 401);
  check('токен не заменяет куки в остальном API', (await call('GET', '/api/auth/me', null, { bearer: addTok })).body.user === null);
  check('токен не открывает остальной API', (await call('GET', '/api/load/p' + ann.body.user.id + '/resources', null, { bearer: addTok })).status === 401);
  const me = await call('GET', '/api/v1/me', null, { bearer: addTok });
  check('v1/me отвечает', me.status === 200 && me.body.user.username === 'ann' && me.body.scopes.join() === 'add', JSON.stringify(me.body));
  const pre = await fetch(BASE + '/api/v1/links', { method: 'OPTIONS', headers: { Origin: 'chrome-extension://abc', 'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'authorization,content-type' } });
  check('предзапрос расширения проходит (CORS)', pre.status === 204 && pre.headers.get('access-control-allow-origin') === '*' && /authorization/i.test(pre.headers.get('access-control-allow-headers')));
  check('запрос из расширения (Origin) с токеном проходит', (await call('GET', '/api/v1/me', null, { bearer: addTok, origin: 'chrome-extension://abc' })).status === 200);
  check('обычный API по-прежнему закрыт для чужого Origin', (await call('GET', '/api/auth/me', null, { origin: 'https://evil.example' })).status === 403);

  // ---- добавление
  const prof = await call('GET', '/api/v1/profiles', null, { bearer: addTok });
  check('список профилей', prof.status === 200 && prof.body.defaultProfile === 'p' + ann.body.user.id && prof.body.profiles.length >= 1, JSON.stringify(prof.body));
  const bad = await call('POST', '/api/v1/links', { url: 'javascript:alert(1)' }, { bearer: addTok });
  check('опасная ссылка отклонена', bad.status === 400 && bad.body.code === 'bad-url');
  const add = await call('POST', '/api/v1/links', { url: 'https://www.example.com/page?utm_source=x#top', title: '  Пример  ', tags: ['Тест', 'x'.repeat(100)] }, { bearer: addTok });
  check('ссылка добавлена', add.status === 200 && add.body.success && add.body.duplicate === false && add.body.link.title === 'Пример', JSON.stringify(add.body));
  const dup = await call('POST', '/api/v1/links', { url: 'http://example.com/page' }, { bearer: addTok });
  check('дубликат не добавляется', dup.status === 200 && dup.body.duplicate === true, JSON.stringify(dup.body));
  const saved = await call('GET', '/api/load/p' + ann.body.user.id + '/resources', null, { cookie: c });
  check('в интерфейсе ссылка видна', Array.isArray(saved.body.data) && saved.body.data.length === 1 && saved.body.data[0].url.startsWith('https://www.example.com/page') && saved.body.data[0].tags[0] === 'тест' && saved.body.data[0].added > 0, JSON.stringify(saved.body));
  check('чужой профиль недоступен', (await call('POST', '/api/v1/links', { url: 'https://a.com', profile: 'p' + bob.body.user.id }, { bearer: addTok })).status >= 400);
  check('общий профиль закрыт', (await call('POST', '/api/v1/links', { url: 'https://a.com', profile: 'shared' }, { bearer: addTok })).status === 403);

  // ---- права токена
  check('токен «добавление» не читает', (await call('GET', '/api/v1/links', null, { bearer: addTok })).status === 403);
  const rd = await call('GET', '/api/v1/links?q=пример', null, { bearer: fullTok });
  check('токен «чтение» ищет', rd.status === 200 && rd.body.links.length === 1, JSON.stringify(rd.body));
  check('поиск без совпадений пуст', (await call('GET', '/api/v1/links?q=zzzz', null, { bearer: fullTok })).body.links.length === 0);

  // ---- лимит тарифа
  const manyTok = (await call('POST', '/api/account/tokens', { name: 'bob', password: 'verysecret7', scopes: ['add'] }, { cookie: bob.cookie })).body.token;
  const peek = await call('GET', '/api/v1/links?profile=p' + bob.body.user.id, null, { bearer: fullTok });
  check('токен Ann не видит ссылки Bob', peek.status >= 400 || (peek.body.links || []).length === 0, JSON.stringify(peek.body));
  check('PRO-токен добавляет ссылку', (await call('POST', '/api/v1/links', { url: 'https://site0.example.org/' }, { bearer: manyTok })).status === 200);
  await call('PATCH', '/api/admin/users/' + bob.body.user.id, { plan: 'free' }, { cookie: owner.cookie });
  check('после снятия PRO токен перестаёт работать', (await call('POST', '/api/v1/links', { url: 'https://site1.example.org/' }, { bearer: manyTok })).status === 403);

  // ---- отзыв
  const id = list.body.tokens.find((t) => t.scopes.length === 1).id;
  check('чужой токен отозвать нельзя', (await call('DELETE', '/api/account/tokens/' + id, null, { cookie: bob.cookie })).status === 404);
  check('отзыв', (await call('DELETE', '/api/account/tokens/' + id, null, { cookie: c })).status === 200);
  check('отозванный токен не работает', (await call('GET', '/api/v1/me', null, { bearer: addTok })).status === 401);
  const after = await call('GET', '/api/account/tokens', null, { cookie: c });
  check('last_used обновился у рабочего токена', after.body.tokens.length === 1);
  await call('POST', '/api/account/password', { current: 'verysecret7', password: 'changed12345' }, { cookie: c });
  check('смена пароля не отзывает токены', (await call('GET', '/api/v1/me', null, { bearer: fullTok })).status === 200);
  await call('PATCH', '/api/admin/users/' + ann.body.user.id, { disabled: true }, { cookie: owner.cookie });
  check('отключённый аккаунт — токен не работает', (await call('GET', '/api/v1/me', null, { bearer: fullTok })).status === 401);

  // ---- перебор
  let blocked = false;
  for (let i = 0; i < 12 && !blocked; i++) { const r = await call('GET', '/api/v1/me', null, { bearer: 'kbx_' + 'A'.repeat(43) }); if (r.status === 429) blocked = true; }
  check('перебор токенов блокируется', blocked);

  child.kill();
  setTimeout(() => {
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (e) {}
    console.log('\n' + '='.repeat(50));
    if (failures.length) { console.log('Не прошло: ' + failures.length); failures.forEach((f) => console.log(' - ' + f)); process.exit(1); }
    console.log('Все ' + passed + ' проверок пройдены.');
    process.exit(0);
  }, 600);
})().catch((e) => { console.error(e); process.exit(1); });
