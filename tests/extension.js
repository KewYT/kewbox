// Расширение браузера: манифест и общий код (extension/api.js) против настоящего сервера. Запуск: node tests/extension.js
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { pathToFileURL } = require('url');

const ROOT = path.join(__dirname, '..');
const EXT = path.join(ROOT, 'extension');
let passed = 0;
const failures = [];
function check(name, ok, detail) {
  if (ok) { passed++; console.log('  ok  ' + name); return; }
  failures.push(name + (detail ? ' — ' + detail : ''));
  console.log('  FAIL ' + name + (detail ? ' — ' + detail : ''));
}
const PORT = 39124;
const BASE = 'http://127.0.0.1:' + PORT;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const post = (url, body, cookie) => fetch(BASE + url, { method: 'POST', headers: Object.assign({ 'Content-Type': 'application/json' }, cookie ? { Cookie: cookie } : {}), body: JSON.stringify(body) });

(async function main() {
  console.log('\nРасширение браузера');
  const mf = JSON.parse(fs.readFileSync(path.join(EXT, 'manifest.json'), 'utf8'));
  check('манифест MV3', mf.manifest_version === 3);
  const allowed = ['activeTab', 'storage', 'contextMenus'];
  check('только минимальные права, без доступа ко всем сайтам', (mf.permissions || []).every((p) => allowed.includes(p)) && !mf.host_permissions && !mf.optional_host_permissions && !mf.content_scripts, JSON.stringify(mf.permissions));
  const files = [mf.background.service_worker, mf.action.default_popup, mf.options_ui.page].concat(Object.values(mf.icons));
  check('все файлы из манифеста существуют', files.every((f) => fs.existsSync(path.join(EXT, f))), files.filter((f) => !fs.existsSync(path.join(EXT, f))).join());
  const code = ['api.js', 'background.js', 'popup.js', 'options.js'].map((f) => fs.readFileSync(path.join(EXT, f), 'utf8')).join('\n');
  check('в коде нет eval и внешних скриптов', !/\beval\(|new Function\(|https?:\/\/[^'"\s]*\.(js)\b/.test(code));
  for (const h of ['popup.html', 'options.html']) {
    const html = fs.readFileSync(path.join(EXT, h), 'utf8');
    check(h + ': нет инлайн-скриптов (запрещены CSP расширений)', !/<script(?![^>]*\bsrc=)[^>]*>/i.test(html) && !/\son[a-z]+\s*=/i.test(html));
  }

  const api = await import(pathToFileURL(path.join(EXT, 'api.js')).href);
  check('адрес сервера нормализуется', api.normServer('localhost:3000/') === 'http://localhost:3000' && api.normServer('kewbox.example.com') === 'https://kewbox.example.com' && api.normServer('') === '' && api.normServer('http://a.b/x/y') === 'http://a.b');
  check('теги разбираются, не больше пяти', api.parseTags(' a, b;c\n d,,e, f, g ').join() === 'a,b,c,d,e');
  check('сохраняются только http/https', api.isSavable('https://a.com') && !api.isSavable('chrome://extensions') && !api.isSavable('javascript:1') && !api.isSavable(''));

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kewbox-ext-'));
  const child = spawn(process.execPath, ['server.js'], {
    cwd: ROOT, stdio: 'ignore',
    env: Object.assign({}, process.env, { KEWBOX_CONSENT_OPTIONAL: '1', KEWBOX_DATA_DIR: path.join(tmp, 'data'), KEWBOX_BACKUP_DIR: path.join(tmp, 'backups'), PORT: String(PORT), HOST: '127.0.0.1', KEWBOX_SMTP_USER: '', KEWBOX_MAIL_OUTBOX: '' }),
  });
  let up = false;
  for (let i = 0; i < 60 && !up; i++) { try { up = (await fetch(BASE + '/api/health')).ok; } catch (e) { await wait(250); } }
  check('сервер запустился', up);

  const reg = await post('/api/auth/register', { username: 'owner', password: 'verysecret7' });
  const cookie = (reg.headers.getSetCookie()[0] || '').split(';')[0];
  const tok = (await (await post('/api/account/tokens', { name: 'ext', password: 'verysecret7', scopes: ['add'] }, cookie)).json()).token;
  const cfg = { server: BASE + '/', token: tok, profile: '', tags: 'расширение' };

  const me = await api.whoAmI(cfg);
  check('whoAmI: подключение проверяется', me.user.username === 'owner' && me.scopes.join() === 'add');
  const profs = await api.listProfiles(cfg);
  check('список профилей', profs.profiles.length >= 1 && /^p[a-f0-9]{12}$/.test(profs.defaultProfile));

  const saved = await api.saveLink(cfg, { url: 'https://example.com/article?utm_source=x', title: 'Статья' });
  check('сохранение страницы', saved.duplicate === false && saved.link.title === 'Статья');
  const again = await api.saveLink(cfg, { url: 'http://www.example.com/article', title: 'Другое название' });
  check('повтор определяется как дубликат', again.duplicate === true);
  const stored = await (await fetch(BASE + '/api/load/' + profs.defaultProfile + '/resources', { headers: { Cookie: cookie } })).json();
  check('ссылка с тегом по умолчанию лежит в коллекции', stored.data.length === 1 && stored.data[0].tags[0] === 'расширение');

  const t2 = await api.saveLink(cfg, { url: 'https://example.com/article', title: 'Статья' }, { tags: ['другой'] });
  const t3 = await api.saveLink(Object.assign({}, cfg, { tags: '' }), { url: 'https://example.com/article/', title: 'Статья' }, { tags: [] });
  const after = await (await fetch(BASE + '/api/load/' + profs.defaultProfile + '/resources', { headers: { Cookie: cookie } })).json();
  check('повтор с другими тегами или без них не создаёт дубликат', t2.duplicate === true && t3.duplicate === true && after.data.length === 1, JSON.stringify([t2.duplicate, t3.duplicate, after.data.length]));

  const rej = async (fn) => { try { await fn(); return null; } catch (e) { return e.message; } };
  check('chrome://-страница отклоняется до запроса', /нельзя/.test(await rej(() => api.saveLink(cfg, { url: 'chrome://extensions', title: 'x' })) || ''));
  check('неверный токен — понятное сообщение', /Токен не подошёл/.test(await rej(() => api.whoAmI({ server: BASE, token: 'kbx_' + 'A'.repeat(43) })) || ''));
  check('пустые настройки — понятное сообщение', /настройках/.test(await rej(() => api.whoAmI({ server: '', token: '' })) || ''));
  check('недоступный сервер — понятное сообщение', /недоступен/.test(await rej(() => api.whoAmI({ server: 'http://127.0.0.1:1', token: tok })) || ''));

  child.kill();
  setTimeout(() => {
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (e) {}
    console.log('\n' + '='.repeat(50));
    if (failures.length) { console.log('Не прошло: ' + failures.length); failures.forEach((f) => console.log(' - ' + f)); process.exit(1); }
    console.log('Все ' + passed + ' проверок пройдены.');
    process.exit(0);
  }, 600);
})().catch((e) => { console.error(e); process.exit(1); });
