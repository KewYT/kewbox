// Проверка капчи при регистрации: поддельный «Cloudflare» принимает только токен good-token.
// Запуск: node tests/captcha.js
const { spawn } = require('child_process');
const http = require('http');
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
const PORT = 39121;
const post = (url, body) => fetch('http://127.0.0.1:' + PORT + url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
  .then(async (r) => ({ status: r.status, body: await r.json().catch(() => null) }));

(async function main() {
  const seen = [];
  const fake = http.createServer((q, s) => {
    let raw = '';
    q.on('data', (c) => { raw += c; });
    q.on('end', () => {
      const p = new URLSearchParams(raw);
      seen.push({ secret: p.get('secret'), response: p.get('response') });
      s.writeHead(200, { 'Content-Type': 'application/json' });
      s.end(JSON.stringify({ success: p.get('secret') === 'sekret' && p.get('response') === 'good-token' }));
    });
  });
  await new Promise((r) => fake.listen(0, '127.0.0.1', r));
  const verifyUrl = 'http://127.0.0.1:' + fake.address().port + '/siteverify';

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kewbox-cap-'));
  const child = spawn(process.execPath, ['server.js'], {
    cwd: ROOT, stdio: 'ignore',
    env: Object.assign({}, process.env, {
      KEWBOX_CONSENT_OPTIONAL: '1', KEWBOX_DATA_DIR: path.join(tmp, 'data'), KEWBOX_BACKUP_DIR: path.join(tmp, 'backups'), PORT: String(PORT), HOST: '127.0.0.1',
      KEWBOX_REGISTER_PER_HOUR: '1000', KEWBOX_TURNSTILE_SITEKEY: '0x4AAAAAAAtestkey', KEWBOX_TURNSTILE_SECRET: 'sekret', KEWBOX_TURNSTILE_VERIFY_URL: verifyUrl,
    }),
  });
  let up = false;
  for (let i = 0; i < 60 && !up; i++) {
    try { up = (await fetch('http://127.0.0.1:' + PORT + '/api/health')).ok; } catch (e) { await new Promise((r) => setTimeout(r, 250)); }
  }
  console.log('\nКапча при регистрации');
  check('сервер запустился', up);

  const cfg = await (await fetch('http://127.0.0.1:' + PORT + '/api/config')).json();
  check('конфиг отдаёт публичный ключ', cfg.captcha && cfg.captcha.provider === 'turnstile' && cfg.captcha.siteKey === '0x4AAAAAAAtestkey', JSON.stringify(cfg.captcha));
  check('секрет наружу не уходит', !JSON.stringify(cfg).includes('sekret'));
  const csp = (await fetch('http://127.0.0.1:' + PORT + '/')).headers.get('content-security-policy') || '';
  check('CSP пускает Cloudflare', /script-src 'self' https:\/\/challenges\.cloudflare\.com/.test(csp) && /frame-src 'self' https:\/\/challenges\.cloudflare\.com/.test(csp), csp);

  const first = await post('/api/auth/register', { username: 'owner', password: 'verysecret7' });
  check('первый аккаунт (админ) создаётся без капчи', first.status === 200 && first.body.first === true, JSON.stringify(first.body));

  const none = await post('/api/auth/register', { username: 'user1', password: 'verysecret7' });
  check('без токена отказ', none.status === 400 && none.body.code === 'captcha', JSON.stringify(none.body));
  const bad = await post('/api/auth/register', { username: 'user1', password: 'verysecret7', captcha: 'bad-token' });
  check('неверный токен — отказ', bad.status === 400 && bad.body.code === 'captcha', JSON.stringify(bad.body));
  const nonStr = await post('/api/auth/register', { username: 'user1', password: 'verysecret7', captcha: { a: 1 } });
  check('токен не строкой — отказ', nonStr.status === 400 && nonStr.body.code === 'captcha');
  check('в Cloudflare уходит секрет и токен', seen.some((x) => x.secret === 'sekret' && x.response === 'bad-token'));
  const ok = await post('/api/auth/register', { username: 'user1', password: 'verysecret7', captcha: 'good-token' });
  check('верный токен — аккаунт создан', ok.status === 200 && ok.body.success, JSON.stringify(ok.body));
  const login = await post('/api/auth/login', { username: 'user1', password: 'verysecret7' });
  check('вход капчи не требует', login.status === 200, JSON.stringify(login.body));

  await new Promise((r) => fake.close(r));
  const down = await post('/api/auth/register', { username: 'user2', password: 'verysecret7', captcha: 'good-token' });
  check('проверка недоступна — регистрацию не пускаем', down.status === 400 && down.body.code === 'captcha', JSON.stringify(down.body));

  child.kill();
  setTimeout(() => {
    fs.rmSync(tmp, { recursive: true, force: true });
    console.log('\n' + '='.repeat(50));
    if (failures.length) { console.log('Не прошло: ' + failures.length); failures.forEach((f) => console.log(' - ' + f)); process.exit(1); }
    console.log('Все ' + passed + ' проверок пройдены.');
    process.exit(0);
  }, 500);
})().catch((e) => { console.error(e); process.exit(1); });
