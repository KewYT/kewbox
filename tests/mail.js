// Почта и сброс пароля: письма пишутся в папку (KEWBOX_MAIL_OUTBOX) вместо отправки.
// Запуск: node tests/mail.js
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
const PORT = 39122;
const BASE = 'http://127.0.0.1:' + PORT;
async function call(method, url, body, cookie) {
  const r = await fetch(BASE + url, { method, headers: Object.assign({ 'Content-Type': 'application/json' }, cookie ? { Cookie: cookie } : {}), body: body ? JSON.stringify(body) : undefined });
  const sc = (r.headers.getSetCookie && r.headers.getSetCookie()[0]) || '';
  return { status: r.status, body: await r.json().catch(() => null), cookie: sc.split(';')[0] };
}
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

(async function main() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kewbox-mail-'));
  const outbox = path.join(tmp, 'outbox');
  const spawnServer = (extra) => spawn(process.execPath, ['server.js'], {
    cwd: ROOT, stdio: 'ignore',
    env: Object.assign({}, process.env, {
      KEWBOX_CONSENT_OPTIONAL: '1', KEWBOX_DATA_DIR: path.join(tmp, 'data'), KEWBOX_BACKUP_DIR: path.join(tmp, 'backups'), PORT: String(PORT), HOST: '127.0.0.1',
      KEWBOX_REGISTER_PER_HOUR: '1000', KEWBOX_PUBLIC_URL: 'https://kewbox.example/', KEWBOX_MAIL_OUTBOX: outbox,
    }, extra || {}),
  });
  const waitUp = async () => { for (let i = 0; i < 60; i++) { try { if ((await fetch(BASE + '/api/health')).ok) return true; } catch (e) { await wait(250); } } return false; };
  const mails = () => (fs.existsSync(outbox) ? fs.readdirSync(outbox).sort().map((f) => JSON.parse(fs.readFileSync(path.join(outbox, f), 'utf8'))) : []);

  const child = spawnServer();
  console.log('\nПочта и сброс пароля');
  check('сервер запустился', await waitUp());
  check('конфиг сообщает, что почта включена', (await call('GET', '/api/config')).body.mail === true);

  const owner = await call('POST', '/api/auth/register', { username: 'owner', password: 'verysecret7' });
  check('первый аккаунт без почты создаётся', owner.status === 200);
  const noMail = await call('POST', '/api/auth/register', { username: 'user1', password: 'verysecret7' });
  check('обычному пользователю почта обязательна', noMail.status === 400 && noMail.body.code === 'email', JSON.stringify(noMail.body));
  const badMail = await call('POST', '/api/auth/register', { username: 'user1', password: 'verysecret7', email: 'not-an-email' });
  check('кривая почта отклоняется', badMail.status === 400, JSON.stringify(badMail.body));
  const u1 = await call('POST', '/api/auth/register', { username: 'user1', password: 'verysecret7', email: ' User1@Example.COM ' });
  check('регистрация с почтой', u1.status === 200 && u1.body.user.email === 'user1@example.com', JSON.stringify(u1.body));
  const me = await call('GET', '/api/auth/me', null, u1.cookie);
  check('почта видна владельцу', me.body.user.email === 'user1@example.com');
  const adminList = await call('GET', '/api/admin/users', null, owner.cookie);
  check('админ не видит чужие почты в списке', adminList.status === 200 && adminList.body.users.every((u) => !('email' in u)), JSON.stringify(adminList.body.users));

  // ---- запрос сброса
  const unknown = await call('POST', '/api/auth/forgot', { email: 'nobody@example.com' });
  const known = await call('POST', '/api/auth/forgot', { email: 'USER1@example.com' });
  check('ответ одинаков для известной и неизвестной почты', unknown.status === 200 && known.status === 200 && unknown.body.message === known.body.message, JSON.stringify([unknown.body, known.body]));
  await wait(300);
  let box = mails();
  check('письмо ушло одно — только на известный адрес', box.length === 1 && box[0].to === 'user1@example.com', JSON.stringify(box.map((m) => m.to)));
  const link = (box[0] && /https:\/\/kewbox\.example\/#reset=([a-f0-9]{64})/.exec(box[0].text)) || null;
  check('ссылка строится из KEWBOX_PUBLIC_URL', !!link);
  const token = link && link[1];
  check('токен не хранится в базе открытым текстом', (() => {
    const { DatabaseSync } = require('node:sqlite');
    const d = new DatabaseSync(path.join(tmp, 'data', 'kewbox.db'));
    const rows = d.prepare('SELECT token_hash FROM password_resets').all();
    d.close();
    return rows.length === 1 && rows[0].token_hash !== token;
  })());

  const weak = await call('POST', '/api/auth/reset', { token, password: 'short' });
  check('слабый пароль отклонён, ссылка остаётся рабочей', weak.status === 400 && weak.body.code === 'password_short');
  const badTok = await call('POST', '/api/auth/reset', { token: 'a'.repeat(64), password: 'brandnew99' });
  check('чужой токен не подходит', badTok.status === 400 && badTok.body.code === 'token');
  const done = await call('POST', '/api/auth/reset', { token, password: 'brandnew99' });
  check('сброс по ссылке', done.status === 200 && done.body.success, JSON.stringify(done.body));
  const again = await call('POST', '/api/auth/reset', { token, password: 'another1234' });
  check('ссылка одноразовая', again.status === 400 && again.body.code === 'token');
  const oldSess = await call('GET', '/api/auth/me', null, u1.cookie);
  check('старые сессии сброшены', oldSess.body.user === null);
  check('старый пароль не работает', (await call('POST', '/api/auth/login', { username: 'user1', password: 'verysecret7' })).status === 401);
  const relog = await call('POST', '/api/auth/login', { username: 'user1', password: 'brandnew99' });
  check('новый пароль работает', relog.status === 200);

  // ---- смена из профиля
  const other = await call('POST', '/api/auth/login', { username: 'user1', password: 'brandnew99' });
  const wrong = await call('POST', '/api/account/password', { current: 'nope-nope-1', password: 'changed12345' }, relog.cookie);
  check('смена пароля с неверным текущим отклонена', wrong.status === 400);
  const chg = await call('POST', '/api/account/password', { current: 'brandnew99', password: 'changed12345' }, relog.cookie);
  check('смена пароля из профиля', chg.status === 200);
  check('текущая сессия осталась', (await call('GET', '/api/auth/me', null, relog.cookie)).body.user !== null);
  check('другие сессии сброшены', (await call('GET', '/api/auth/me', null, other.cookie)).body.user === null);
  const em1 = await call('POST', '/api/account/email', { email: 'new@example.com', password: 'wrongwrong1' }, relog.cookie);
  check('смена почты без верного пароля отклонена', em1.status === 400);
  const em2 = await call('POST', '/api/account/email', { email: 'new@example.com', password: 'changed12345' }, relog.cookie);
  check('смена почты', em2.status === 200 && em2.body.user.email === 'new@example.com');
  const noAuth = await call('POST', '/api/account/email', { email: 'x@example.com', password: 'changed12345' });
  check('без входа смена почты закрыта', noAuth.status === 401);

  // ---- устаревшая ссылка и лимиты
  await call('POST', '/api/auth/forgot', { email: 'new@example.com' });
  await wait(300);
  const box2 = mails();
  const t2 = /#reset=([a-f0-9]{64})/.exec(box2[box2.length - 1].text)[1];
  const { DatabaseSync } = require('node:sqlite');
  const d = new DatabaseSync(path.join(tmp, 'data', 'kewbox.db'));
  d.prepare('UPDATE password_resets SET expires_at = ?').run(Date.now() - 1000);
  d.close();
  const exp = await call('POST', '/api/auth/reset', { token: t2, password: 'brandnew99' });
  check('просроченная ссылка не работает', exp.status === 400 && exp.body.code === 'token');
  let limited = null;
  for (let i = 0; i < 6 && !limited; i++) { const r = await call('POST', '/api/auth/forgot', { email: 'flood' + i + '@example.com' }); if (r.status === 429) limited = r; }
  check('частые запросы сброса ограничены', !!limited);

  // ---- без настройки почты
  child.kill();
  await wait(600);
  const child2 = spawnServer({ KEWBOX_MAIL_OUTBOX: '', KEWBOX_SMTP_USER: '', KEWBOX_SMTP_PASS: '' });
  check('сервер без почты запустился', await waitUp());
  check('конфиг: почта выключена', (await call('GET', '/api/config')).body.mail === false);
  check('forgot без настройки — 503', (await call('POST', '/api/auth/forgot', { email: 'new@example.com' })).status === 503);
  const free = await call('POST', '/api/auth/register', { username: 'user2', password: 'verysecret7' });
  check('без почты на сервере регистрация идёт как раньше', free.status === 200, JSON.stringify(free.body));

  child2.kill();
  setTimeout(() => {
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (e) {}
    console.log('\n' + '='.repeat(50));
    if (failures.length) { console.log('Не прошло: ' + failures.length); failures.forEach((f) => console.log(' - ' + f)); process.exit(1); }
    console.log('Все ' + passed + ' проверок пройдены.');
    process.exit(0);
  }, 600);
})().catch((e) => { console.error(e); process.exit(1); });
