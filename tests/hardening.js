// Защита от найденных дыр (проверка «ломай и исправляй»). Запуск: node tests/hardening.js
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
const PORT = 39131;
const BASE = 'http://127.0.0.1:' + PORT;
async function call(method, url, body, opts) {
  opts = opts || {};
  const headers = { 'Content-Type': 'application/json' };
  if (opts.cookie) headers.Cookie = opts.cookie;
  if (opts.bearer) headers.Authorization = 'Bearer ' + opts.bearer;
  if (opts.xff) headers['X-Forwarded-For'] = opts.xff;
  const r = await fetch(BASE + url, { method, headers, body: opts.raw !== undefined ? opts.raw : (body ? JSON.stringify(body) : undefined) });
  const sc = (r.headers.getSetCookie && r.headers.getSetCookie()[0]) || '';
  const text = await r.text();
  let json = null; try { json = JSON.parse(text); } catch (e) {}
  return { status: r.status, headers: r.headers, body: json, text, cookie: sc.split(';')[0] };
}
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

(async function main() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kewbox-hard-'));
  const outbox = path.join(tmp, 'outbox');
  const child = spawn(process.execPath, ['server.js'], {
    cwd: ROOT, stdio: 'ignore',
    env: Object.assign({}, process.env, {
      KEWBOX_DATA_DIR: path.join(tmp, 'data'), KEWBOX_BACKUP_DIR: path.join(tmp, 'backups'), PORT: String(PORT), HOST: '127.0.0.1',
      KEWBOX_REGISTER_PER_HOUR: '1000', KEWBOX_SMTP_USER: '', KEWBOX_MAIL_OUTBOX: outbox, KEWBOX_PUBLIC_URL: 'https://kewbox.example',
      KEWBOX_LEGAL_HOSTING: "Hetzner $' $& X", KEWBOX_CONTACT_EMAIL: '',
    }),
  });
  const mails = () => (fs.existsSync(outbox) ? fs.readdirSync(outbox).sort().map((f) => fs.readFileSync(path.join(outbox, f), 'utf8')) : []);
  let up = false;
  for (let i = 0; i < 60 && !up; i++) { try { up = (await fetch(BASE + '/api/health')).ok; } catch (e) { await wait(250); } }
  console.log('\nЗащита (найденные дыры)');
  check('сервер запустился', up);

  // ---- статика: только файлы интерфейса
  for (const p of ['/', '/app.js', '/bookmarks.js', '/styles.css', '/sw.js', '/manifest.webmanifest', '/icons/icon-192.png']) {
    check('отдаётся ' + p, (await fetch(BASE + p)).status === 200);
  }
  for (const p of ['/ENV~1', '/env~1', '/PACKAG~1.JSO', '/NODE_M~1/express/package.json', '/kewbox.ps1', '/Kewbox.vbs', '/KEWBOX~1.VBS', '/kewbox.html', '/extension/manifest.json', '/APP~1.JS', '/.env']) {
    check('закрыт ' + p, (await fetch(BASE + p)).status === 404);
  }

  const owner = await call('POST', '/api/auth/register', { username: 'owner', password: 'verysecret7', consent: true, email: 'owner@example.com' });
  const ann = await call('POST', '/api/auth/register', { username: 'ann', password: 'verysecret7', consent: true, email: 'ann@example.com' });
  const bob = await call('POST', '/api/auth/register', { username: 'bob', password: 'verysecret7', consent: true, email: 'bob@example.com' });
  await call('PATCH', '/api/admin/users/' + ann.body.user.id, { plan: 'pro' }, { cookie: owner.cookie });
  const annPid = 'p' + ann.body.user.id;

  // ---- ключ «куда ушли ссылки удалённой автокатегории» сохраняется
  const red = await call('POST', '/api/save/' + annPid + '/auto-cat-redirect', { data: { telegram: 'tools' } }, { cookie: ann.cookie });
  const redBack = await call('GET', '/api/load/' + annPid + '/auto-cat-redirect', null, { cookie: ann.cookie });
  check('auto-cat-redirect сохраняется и читается', red.status === 200 && redBack.body && redBack.body.data && redBack.body.data.telegram === 'tools', red.status + ' ' + redBack.text);
  // ---- /api/list не показывает ключи профиля с похожим id (p<id>_x)
  fs.writeFileSync(path.join(tmp, 'data', annPid + '_secret_notes.json'), '[]');
  const lst = await call('GET', '/api/list/' + annPid, null, { cookie: ann.cookie });
  check('/api/list — только известные ключи', lst.status === 200 && Array.isArray(lst.body.keys) && lst.body.keys.indexOf('auto-cat-redirect') !== -1 && !lst.body.keys.some((k) => /_/.test(k)), lst.text);
  // ---- значок сайта: невалидный домен и зарезервированные имена Windows не ломают сервер
  const fv = await call('GET', '/api/favicon?d=..%2F..%2Fserver.js', null, { cookie: ann.cookie });
  check('favicon: путь вместо домена — 404', fv.status === 404);

  // ---- JSON-ошибки без трассировки
  const badJson = await call('POST', '/api/auth/login', null, { raw: '{x' });
  check('битый JSON — короткий JSON-ответ без путей', badJson.status === 400 && badJson.body && badJson.body.success === false && !/node_modules|[A-Z]:\\/.test(badJson.text), badJson.text.slice(0, 120));

  // ---- запросы без токена не блокируют вход
  for (let i = 0; i < 12; i++) await call('GET', '/api/v1/me');
  for (let i = 0; i < 3; i++) await call('GET', '/api/v1/me', null, { bearer: 'garbage' });
  const lg = await call('POST', '/api/auth/login', { username: 'bob', password: 'verysecret7' });
  check('после запросов без токена вход работает', lg.status === 200, lg.status + ' ' + lg.text + ' bob=' + JSON.stringify(bob.body));

  // ---- почта: одна на аккаунт, ссылка сброса гаснет после смены почты
  const dupMail = await call('POST', '/api/auth/register', { username: 'squat', password: 'verysecret7', consent: true, email: 'ann@example.com' });
  check('чужую почту занять нельзя', dupMail.status === 400, JSON.stringify(dupMail.body));
  await call('POST', '/api/auth/forgot', { email: 'ann@example.com' });
  const mail = mails().pop() || '';
  const token = (/#reset=([a-f0-9]{64})/.exec(mail) || [])[1];
  check('письмо сброса пришло', !!token);
  const ch = await call('POST', '/api/account/email', { password: 'verysecret7', email: 'ann2@example.com' }, { cookie: ann.cookie });
  check('почта сменена', ch.status === 200, JSON.stringify(ch.body));
  const late = await call('POST', '/api/auth/reset', { token, password: 'hijacked99' });
  check('старая ссылка сброса после смены почты не работает', late.status === 400, JSON.stringify(late.body));

  // ---- слияние: ссылка из расширения не теряется при сохранении из браузера
  const tok = (await call('POST', '/api/account/tokens', { name: 'ext', password: 'verysecret7', scopes: ['add', 'read'] }, { cookie: ann.cookie })).body.token;
  const uiItem = { id: 'ui-1', title: 'UI', url: 'https://ui.example/', cat: 'misc', tags: [], status: '', added: 1 };
  await call('POST', '/api/save/' + annPid + '/resources', { data: [uiItem], seen: ['ui-1'] }, { cookie: ann.cookie });
  const ext = await call('POST', '/api/v1/links', { url: 'https://from-ext.example/' }, { bearer: tok });
  check('расширение сохранило', ext.status === 200 && ext.body.success, JSON.stringify(ext.body));
  const stale = await call('POST', '/api/save/' + annPid + '/resources', { data: [uiItem, { id: 'ui-2', title: 'UI2', url: 'https://ui2.example/', cat: 'misc', tags: [] }], seen: ['ui-1'] }, { cookie: ann.cookie });
  check('сервер вернул ссылку, которой браузер не видел', stale.status === 200 && Array.isArray(stale.body.added) && stale.body.added.length === 1 && stale.body.added[0].url.includes('from-ext'), JSON.stringify(stale.body));
  let stored = (await call('GET', '/api/load/' + annPid + '/resources', null, { cookie: ann.cookie })).body.data;
  check('в файле все три ссылки', stored.length === 3, JSON.stringify(stored.map((r) => r.url)));
  const del = await call('POST', '/api/save/' + annPid + '/resources', { data: [uiItem], seen: stored.map((r) => r.id) }, { cookie: ann.cookie });
  stored = (await call('GET', '/api/load/' + annPid + '/resources', null, { cookie: ann.cookie })).body.data;
  check('удаление из браузера работает (виденные ссылки не возвращаются)', del.status === 200 && stored.length === 1, JSON.stringify(stored.map((r) => r.url)));

  // ---- /api/v1/links: типы полей и удалённый профиль
  check('url массивом — 400', (await call('POST', '/api/v1/links', { url: ['https://arr.example/x'] }, { bearer: tok })).status === 400);
  check('url объектом — 400, не 500', (await call('POST', '/api/v1/links', { url: { toString: 1 } }, { bearer: tok })).status === 400);
  check('profile числом — 400', (await call('POST', '/api/v1/links', { url: 'https://n.example/', profile: 123 }, { bearer: tok })).status === 400);
  const typed = await call('POST', '/api/v1/links', { url: 'https://typed.example/', title: { a: 1 }, desc: ['d1', 'd2'], tags: [{ a: 1 }, ['x'], 5, 'ok'] }, { bearer: tok });
  stored = (await call('GET', '/api/load/' + annPid + '/resources', null, { cookie: ann.cookie })).body.data;
  const t = stored.find((r) => r.url.includes('typed')) || {};
  check('нестроковые title/desc/tags отброшены', typed.status === 200 && t.title === 'typed.example' && t.desc === '' && t.tags.join() === 'ok', JSON.stringify(t));
  const ghost = await call('POST', '/api/v1/links', { url: 'https://ghost.example/', profile: 'deletedprof' }, { bearer: tok });
  stored = (await call('GET', '/api/load/' + annPid + '/resources', null, { cookie: ann.cookie })).body.data;
  check('профиль не из списка — ссылка в основном профиле', ghost.status === 200 && stored.some((r) => r.url.includes('ghost')));
  check('общий профиль через v1 — отказ', (await call('POST', '/api/v1/links', { url: 'https://s.example/', profile: 'shared' }, { bearer: tok })).status === 403);
  check('чужой личный профиль через v1 — отказ', (await call('POST', '/api/v1/links', { url: 'https://s.example/', profile: 'p' + bob.body.user.id }, { bearer: tok })).status === 403);

  // ---- подозрения, которые раньше не проверялись
  const upperVictim = 'P' + bob.body.user.id;
  const squatUpper = await call('POST', '/api/save/' + upperVictim + '/resources', { data: [] }, { cookie: ann.cookie });
  check('чужой личный id в другом регистре не занять', squatUpper.status >= 400, String(squatUpper.status));
  await call('POST', '/api/save/p' + bob.body.user.id + '/resources', { data: [{ id: 'b1', title: 'B', url: 'https://b.example/', cat: 'misc', tags: [] }] }, { cookie: bob.cookie });
  const bobLoad = await call('GET', '/api/load/p' + bob.body.user.id + '/resources', null, { cookie: bob.cookie });
  check('владелец по-прежнему читает свой профиль', bobLoad.status === 200 && Array.isArray(bobLoad.body.data) && bobLoad.body.data.length === 1, JSON.stringify(bobLoad.body));

  // ---- удаление первого админа не уничтожает общий профиль
  await call('POST', '/api/save/shared/resources', { data: [{ id: 's1', title: 'Shared', url: 'https://shared.example/', cat: 'misc', tags: [] }] }, { cookie: owner.cookie });
  await call('PATCH', '/api/admin/users/' + bob.body.user.id, { role: 'admin' }, { cookie: owner.cookie });
  const killOwner = await call('DELETE', '/api/admin/users/' + owner.body.user.id, null, { cookie: bob.cookie });
  check('второй админ удалил первого', killOwner.status === 200, JSON.stringify(killOwner.body));
  const sharedAfter = await call('GET', '/api/load/shared/resources', null, { cookie: ann.cookie });
  check('общий профиль на месте', Array.isArray(sharedAfter.body && sharedAfter.body.data) && sharedAfter.body.data.length === 1, JSON.stringify(sharedAfter.body));
  const bobWrites = await call('POST', '/api/save/shared/resources', { data: [] }, { cookie: bob.cookie });
  check('новый админ пишет в общий профиль', bobWrites.status === 200);

  // ---- за прокси (Caddy на этой машине) лимиты считаются по X-Forwarded-For, у каждого посетителя свои
  let xffBlocked = false;
  for (let i = 0; i < 11; i++) { const r = await call('POST', '/api/auth/login', { username: 'ann', password: 'nope' + i }, { xff: '203.0.113.7' }); if (r.status === 429) xffBlocked = true; }
  check('за прокси: подбор с одного адреса блокирует этот адрес', xffBlocked);
  const other = await call('POST', '/api/auth/login', { username: 'bob', password: 'verysecret7' }, { xff: '203.0.113.8' });
  check('за прокси: другой посетитель входит как обычно', other.status === 200, other.status + ' ' + other.text);
  const direct = await call('POST', '/api/auth/login', { username: 'bob', password: 'verysecret7' });
  check('за прокси: сам прокси (127.0.0.1) не заблокирован чужим подбором', direct.status === 200, direct.status + ' ' + direct.text);

  // ---- находки тестирования субагентами
  const bobLogin = await call('POST', '/api/auth/login', { username: 'bob', password: 'verysecret7' }, { xff: '203.0.113.9' });
  const bobC = bobLogin.cookie, bobPid = 'p' + bob.body.user.id;
  check('нет заголовка X-Powered-By', !bobLogin.headers.get('x-powered-by'));
  const deep = '['.repeat(400000) + ']'.repeat(400000);
  const anon = await call('POST', '/api/plans', null, { raw: deep });
  check('аноним: большое тело отклоняется до разбора (413)', anon.status === 413, anon.status + '');
  const big = await call('POST', '/api/save/' + bobPid + '/theme', { data: 'A'.repeat(20000) }, { cookie: bobC });
  check('настройка-флажок больше 16 КБ — 413', big.status === 413, big.status + ' ' + big.text.slice(0, 80));
  const okQ = await call('POST', '/api/save/' + bobPid + '/quotes', { data: [['Цитата', 'Автор']] }, { cookie: bobC });
  check('обычное сохранение проходит', okQ.status === 200, okQ.text);
  const nest = await call('POST', '/api/save/' + bobPid + '/favorites', null, { cookie: bobC, raw: '{"data":' + '['.repeat(20000) + ']'.repeat(20000) + '}' });
  check('ошибка сервера без внутренних подробностей', nest.status >= 400 && !/stack|Maximum call/i.test(nest.text), nest.status + ' ' + nest.text.slice(0, 80));
  for (const bad of [{}, null, 'x', [null, 1, 'x']]) {
    const r = await call('POST', '/api/save/' + bobPid + '/resources', { data: bad }, { cookie: bobC });
    check('ресурсы неверного формата — 400 bad-format: ' + JSON.stringify(bad), r.status === 400 && r.body && r.body.code === 'bad-format', r.status + ' ' + r.text);
  }
  const typedReg = await call('POST', '/api/auth/register', { username: 'typed1', password: { a: 1 }, consent: true, email: 'typed1@example.com' }, { xff: '203.0.113.10' });
  check('регистрация: пароль-объект — 400', typedReg.status === 400, typedReg.status + ' ' + typedReg.text);

  // PRO → FREE: лишнее можно удалять и править, добавлять — нет
  const many = Array.from({ length: 60 }, (_, i) => ({ id: 'r' + i, title: 'R' + i, url: 'https://e' + i + '.example/', tags: [] }));
  const carlos = await call('POST', '/api/auth/register', { username: 'carlos', password: 'verysecret7', consent: true, email: 'carlos@example.com' }, { xff: '203.0.113.11' });
  const cPid = 'p' + carlos.body.user.id;
  await call('PATCH', '/api/admin/users/' + carlos.body.user.id, { plan: 'pro' }, { cookie: bobC });
  const s60 = await call('POST', '/api/save/' + cPid + '/resources', { data: many }, { cookie: carlos.cookie });
  await call('PATCH', '/api/admin/users/' + carlos.body.user.id, { plan: 'free' }, { cookie: bobC });
  const s59 = await call('POST', '/api/save/' + cPid + '/resources', { data: many.slice(1) }, { cookie: carlos.cookie });
  check('после PRO→FREE удаление одной из 60 проходит', s60.status === 200 && s59.status === 200, s60.status + ' ' + s59.status + ' ' + s59.text);
  const edited = many.slice(1).map((r, i) => (i ? r : Object.assign({}, r, { title: 'Новое' })));
  const sEd = await call('POST', '/api/save/' + cPid + '/resources', { data: edited }, { cookie: carlos.cookie });
  check('после PRO→FREE правка при 59 проходит', sEd.status === 200, sEd.status + ' ' + sEd.text);
  const sAdd = await call('POST', '/api/save/' + cPid + '/resources', { data: edited.concat([{ id: 'new', title: 'N', url: 'https://n.example/', tags: [] }]) }, { cookie: carlos.cookie });
  check('после PRO→FREE добавление сверх лимита — 403', sAdd.status === 403, sAdd.status + '');
  const bigQ = await call('POST', '/api/save/' + cPid + '/quotes', { data: ['A'.repeat(1100000)] }, { cookie: carlos.cookie });
  check('FREE: раздел больше 1 МБ — 413', bigQ.status === 413, bigQ.status + '');
  const disStr = await call('PATCH', '/api/admin/users/' + carlos.body.user.id, { disabled: 'false' }, { cookie: bobC });
  check('админка: disabled строкой — 400, а не блокировка', disStr.status === 400, disStr.status + ' ' + disStr.text);
  const gold = await call('PATCH', '/api/admin/users/' + carlos.body.user.id, { plan: 'gold' }, { cookie: bobC });
  check('админка: неизвестный тариф — 400', gold.status === 400, gold.status + '');

  // повреждённый файл данных: ошибка, а не «пусто»; запись поверх откладывает копию
  fs.writeFileSync(path.join(tmp, 'data', bobPid + '_links.json'), '[{"broken"');
  const brk = await call('GET', '/api/load/' + bobPid + '/links', null, { cookie: bobC });
  check('битый файл — 500 broken, а не data:null', brk.status === 500 && brk.body && brk.body.code === 'broken', brk.status + ' ' + brk.text);
  const fix = await call('POST', '/api/save/' + bobPid + '/links', { data: [] }, { cookie: bobC });
  check('запись поверх битого файла сохраняет его копию', fix.status === 200 && fs.readdirSync(path.join(tmp, 'data')).some((f) => f.startsWith(bobPid + '_links.json.broken-')), fix.status + '');

  // ручной бэкап несколько раз в одну минуту
  const runs = [];
  for (let i = 0; i < 3; i++) runs.push((await call('POST', '/api/backup/run', {}, { cookie: bobC })).status);
  check('три бэкапа подряд — без 500', runs.every((x) => x === 200), runs.join(','));
  check('кэш и настройки тестового сервера — не в папке проекта', fs.existsSync(path.join(tmp, 'cache', 'favicons')));

  // расширение получает понятный 421 (с CORS), а не «сервер недоступен»
  const h421 = await new Promise((ok) => require('http').get({ host: '127.0.0.1', port: PORT, path: '/api/v1/me', headers: { Host: 'kewbox.evil.example' } }, (r) => { r.resume(); ok(r); }).on('error', () => ok({ statusCode: 0, headers: {} })));
  check('421 на /api/v1 — с CORS', h421.statusCode === 421 && h421.headers['access-control-allow-origin'] === '*', h421.statusCode + '');

  // ---- оферта и политика
  const terms = await call('GET', '/terms'), privacy = await call('GET', '/privacy');
  check('/terms и /privacy открываются без входа', terms.status === 200 && privacy.status === 200 && /публичная оферта/i.test(terms.text) && /152-ФЗ/.test(privacy.text));
  check('без реквизитов — предупреждение, без подстановок {{…}}', /не заполнил реквизиты/.test(terms.text) && !/{{[A-Z]+}}/.test(terms.text + privacy.text));
  check('без KEWBOX_SECURE нет HSTS', !terms.headers.get('strict-transport-security'));
  check('$ в реквизитах не ломает подстановку', privacy.text.includes("Hetzner $&#39; $&amp; X"), (privacy.text.match(/Hetzner.{0,30}/) || [''])[0]);
  check('пустая почта для связи — «не указано», а не чужой адрес', !/kewnewkew4/.test(terms.text) && /не указано/.test(terms.text));
  const withConsent = await call('POST', '/api/auth/register', { username: 'carol', password: 'verysecret7', email: 'carol@example.com', consent: true });
  check('регистрация с согласием проходит', withConsent.status === 200, withConsent.text);
  const noConsent = await call('POST', '/api/auth/register', { username: 'dave', password: 'verysecret7', email: 'dave@example.com' }, { xff: '203.0.113.20' });
  check('без согласия с офертой — 400 consent', noConsent.status === 400 && noConsent.body.code === 'consent', noConsent.status + ' ' + noConsent.text);
  const takenCodes = [];
  for (let i = 0; i < 7; i++) { const r = await call('POST', '/api/auth/register', { username: 'ann', password: 'verysecret7', consent: true, email: 'zz@example.com' }, { xff: '203.0.113.21' }); takenCodes.push(r.status); }
  check('перебор занятых логинов: после 5 попыток — 429', takenCodes.slice(0, 5).every((x) => x === 400) && takenCodes[5] === 429 && takenCodes[6] === 429, takenCodes.join(','));

  // ---- синхронизация между устройствами: версия файла, 409 и слияние
  const M = require('../syncmerge.js');
  const annRes = '/api/save/' + annPid + '/resources';
  const first = await call('POST', annRes, { data: [{ id: 'r1', title: 'Один', url: 'https://one.example' }, { id: 'r2', title: 'Два', url: 'https://two.example' }] }, { cookie: ann.cookie });
  check('sync: сохранение без rev работает по-старому и отдаёт версию', first.status === 200 && typeof first.body.rev === 'string' && first.body.rev.length > 0, first.text);
  const ld = await call('GET', '/api/load/' + annPid + '/resources', null, { cookie: ann.cookie });
  check('sync: load отдаёт ту же версию', ld.body && ld.body.rev === first.body.rev, ld.text);
  const noFile = await call('GET', '/api/load/' + annPid + '/favorites', null, { cookie: ann.cookie });
  check('sync: нет файла — data null, rev пустой', noFile.body && noFile.body.data === null && noFile.body.rev === '', noFile.text);
  // устройство A (актуальная версия) правит заголовок r1 и удаляет r2
  const devA = await call('POST', annRes, { rev: ld.body.rev, data: [{ id: 'r1', title: 'Один (A)', url: 'https://one.example', updated: Date.now() }] }, { cookie: ann.cookie });
  check('sync: сохранение с актуальной rev проходит, версия меняется', devA.status === 200 && devA.body.rev && devA.body.rev !== ld.body.rev, devA.text);
  // устройство B на старой версии: старый r1, удалённый r2 и своя новая r3
  const bLocal = [{ id: 'r1', title: 'Один', url: 'https://one.example' }, { id: 'r2', title: 'Два', url: 'https://two.example' }, { id: 'r3', title: 'Три', url: 'https://three.example' }];
  const devB = await call('POST', annRes, { rev: ld.body.rev, data: bLocal, seen: ['r1', 'r2'] }, { cookie: ann.cookie });
  check('sync: устаревшая rev — 409 с текущими данными и версией', devB.status === 409 && devB.body.code === 'conflict' && devB.body.rev === devA.body.rev
    && Array.isArray(devB.body.data) && devB.body.data.length === 1 && devB.body.data[0].title === 'Один (A)', devB.text);
  check('sync: 409 по ресурсам несёт tombstone удалённых id', !!(devB.body && devB.body.gone && typeof devB.body.gone.r2 === 'number'), devB.text);
  const afterConflict = await call('GET', '/api/load/' + annPid + '/resources', null, { cookie: ann.cookie });
  check('sync: при 409 файл не перезаписан', afterConflict.body.rev === devA.body.rev && afterConflict.body.data.length === 1);
  const mergedRes = M.mergeResources(bLocal, devB.body.data, { seen: new Set(['r1', 'r2']), gone: devB.body.gone });
  check('sync: слияние — правка с A цела, удалённая r2 не вернулась, новая r3 с B осталась',
    mergedRes.map((r) => r.id + ':' + r.title).join('|') === 'r1:Один (A)|r3:Три', JSON.stringify(mergedRes));
  const retry = await call('POST', annRes, { rev: devB.body.rev, data: mergedRes, seen: ['r1', 'r2'] }, { cookie: ann.cookie });
  check('sync: повтор со свежей rev проходит', retry.status === 200 && retry.body.rev !== devB.body.rev, retry.text);
  // ссылку добавил бот/расширение (запись мимо браузера) — версия меняется, браузер получает 409, а не затирает её
  fs.writeFileSync(path.join(tmp, 'data', annPid + '_resources.json'), JSON.stringify(mergedRes.concat([{ id: 'bot1', title: 'Из бота', url: 'https://bot.example' }]), null, 2));
  const staleBot = await call('POST', annRes, { rev: retry.body.rev, data: mergedRes, seen: ['r1', 'r2', 'r3'] }, { cookie: ann.cookie });
  const withBot = staleBot.status === 409 ? M.mergeResources(mergedRes, staleBot.body.data, { seen: new Set(['r1', 'r2', 'r3']), gone: staleBot.body.gone }) : [];
  check('sync: запись мимо браузера меняет rev, слияние подтягивает ссылку бота', staleBot.status === 409 && withBot.some((r) => r.id === 'bot1') && withBot.length === 3, staleBot.status + ' ' + JSON.stringify(withBot));
  // r2 вернули (отмена удаления) — tombstone снимается
  const undo = await call('POST', annRes, { rev: staleBot.body.rev, data: withBot.concat([{ id: 'r2', title: 'Два', url: 'https://two.example' }]) }, { cookie: ann.cookie });
  const probe = await call('POST', annRes, { rev: 'old', data: [] }, { cookie: ann.cookie });
  check('sync: возвращённая ссылка уходит из tombstone', undo.status === 200 && probe.status === 409 && probe.body.gone && !('r2' in probe.body.gone), probe.text);
  check('sync: tombstone-файл не читается через /api/load', (await call('GET', '/api/load/' + annPid + '/resources-gone', null, { cookie: ann.cookie })).status === 400);
  // правка ссылки после её удаления на другом устройстве не теряется; без правки — удаление побеждает
  const t0 = Date.now();
  check('sync: правка после удаления побеждает tombstone', M.mergeResources([{ id: 'x', title: 'new', updated: t0 + 5 }], [], { seen: ['x'], gone: { x: t0 } }).length === 1);
  check('sync: без правки удалённое не воскресает', M.mergeResources([{ id: 'x', title: 'old', updated: t0 - 5 }], [], { seen: [], gone: { x: t0 } }).length === 0);
  check('sync: удалённое здесь не возвращается с сервера', M.mergeResources([], [{ id: 'y', title: 'y' }], { seen: ['y'] }).length === 0);
  check('sync: более свежая правка побеждает, при равенстве — серверная',
    M.mergeResources([{ id: 'z', title: 'L', updated: 10 }], [{ id: 'z', title: 'R', updated: 5 }], {})[0].title === 'L'
    && M.mergeResources([{ id: 'z', title: 'L' }], [{ id: 'z', title: 'R' }], {})[0].title === 'R');
  const stamped = M.stampChanged([{ id: 'a', title: 'A' }, { id: 'b', title: 'B', updated: 1 }], [{ id: 'a', title: 'A2' }, { id: 'b', title: 'B', updated: 1 }], 777);
  check('sync: updated ставится только изменённым ссылкам', stamped[0].updated === 777 && stamped[1].updated === 1, JSON.stringify(stamped));
  check('sync: с deleted удаляется только удалённое здесь, вернувшееся из бэкапа остаётся',
    JSON.stringify(M.mergeResources([], [{ id: 'y' }, { id: 'w' }], { seen: ['y', 'w'], deleted: ['y'] }).map((r) => r.id)) === '["w"]');
  // «Отменить» удаление: ссылка вернулась в список — получает свежий updated и побеждает запись о своём удалении
  const back = M.stampChanged([], [{ id: 'x', title: 'old', updated: t0 - 50 }], t0 + 10);
  check('sync: отмена удаления переживает конфликт', M.mergeResources(back, [], { seen: ['x'], gone: { x: t0 }, deleted: [] }).length === 1);
  // перенос карточки каталога (правка на месте) при конфликте: base — копия, правка не теряется
  const popBase = [{ id: 'p', tags: ['misc'] }], popLocal = [{ id: 'p', tags: ['vpn'] }], popRemote = [{ id: 'p', tags: ['misc'] }, { id: 'q', tags: [] }];
  const popMerged = M.mergeValue(popBase, popLocal, popRemote);
  check('sync: перенос из каталога переживает конфликт', popMerged.length === 2 && popMerged[0].tags[0] === 'vpn', JSON.stringify(popMerged));
  const appSrc = fs.readFileSync(path.join(__dirname, '..', 'app.js'), 'utf8');
  check('sync: base хранится копией, а не ссылкой на рабочие данные', /m\.b = data === undefined \? null : JSON\.parse\(JSON\.stringify\(data\)\)/.test(appSrc));

  // небольшие разделы: трёхстороннее слияние по копии «как было на сервере»
  const fav = M.mergeValue(['a', 'b'], ['a', 'b', 'c'], ['b', 'd']);
  check('sync: избранное — удалённое на сервере уходит, добавленное с обеих сторон остаётся', fav.slice().sort().join() === 'b,c,d', JSON.stringify(fav));
  const cats = M.mergeValue([{ slug: 'x', title: 'X' }, { slug: 'y', title: 'Y' }], [{ slug: 'x', title: 'X2' }, { slug: 'y', title: 'Y' }], [{ slug: 'x', title: 'X' }, { slug: 'y', title: 'Y2' }, { slug: 'z', title: 'Z' }]);
  check('sync: категории — правки разных категорий с двух устройств сохраняются', cats.map((c) => c.title).join() === 'X2,Y2,Z', JSON.stringify(cats));
  const tk = M.mergeValue([{ id: 't', title: 't', done: false }], [{ id: 't', title: 't', done: true }], [{ id: 't', title: 't2', done: false }]);
  check('sync: задачи — правки разных полей одной задачи сливаются', tk.length === 1 && tk[0].title === 't2' && tk[0].done === true, JSON.stringify(tk));
  const lk = M.mergeValue([['A', 'https://a']], [['A!', 'https://a'], ['B', 'https://b']], [['A', 'https://a'], ['C', 'https://c']], { idOf: (l) => 'u:' + l[1] });
  check('sync: быстрые ссылки — по адресу, переименование и новые с обеих сторон', JSON.stringify(lk) === JSON.stringify([['A!', 'https://a'], ['C', 'https://c'], ['B', 'https://b']]), JSON.stringify(lk));
  const obj = M.mergeValue({ a: 1, b: 2 }, { a: 1, b: 3 }, { b: 2, c: 4 });
  check('sync: объект — по ключам (удаление на сервере, правка здесь, новое там)', JSON.stringify(obj) === JSON.stringify({ b: 3, c: 4 }), JSON.stringify(obj));
  check('sync: без base ничего не удаляется', M.mergeValue(undefined, ['a'], ['b']).slice().sort().join() === 'a,b');
  const favSave = await call('POST', '/api/save/' + annPid + '/favorites', { rev: '', data: ['r1'] }, { cookie: ann.cookie });
  const favDup = await call('POST', '/api/save/' + annPid + '/favorites', { rev: '', data: ['r3'] }, { cookie: ann.cookie });
  check('sync: rev "" — «файла не было»: первая запись проходит, вторая с той же rev — 409', favSave.status === 200 && favDup.status === 409 && JSON.stringify(favDup.body.data) === '["r1"]', favDup.text);

  // ---- удаление профиля владельцем
  const dataDir = path.join(tmp, 'data');
  for (const pid of ['kq', 'kq_x']) {
    const r = await call('POST', '/api/save/' + pid + '/resources', { data: [{ id: 'k1', title: 'K', url: 'https://k.example' }] }, { cookie: ann.cookie });
    check('профиль ' + pid + ' создан', r.status === 200, r.text);
  }
  await call('POST', '/api/save/kq/resources', { data: [] }, { cookie: ann.cookie }); // появится kq_resources-gone.json
  check('чужой профиль удалить нельзя (404)', (await call('DELETE', '/api/profile/kq', null, { cookie: bob.cookie })).status === 404);
  check('без входа удалить нельзя', (await call('DELETE', '/api/profile/kq')).status === 401);
  const delKq = await call('DELETE', '/api/profile/kq', null, { cookie: ann.cookie });
  check('владелец удаляет профиль', delKq.status === 200 && delKq.body.success === true, delKq.text);
  check('файлы профиля ушли в .orphan (вместе с tombstone ссылок)', !fs.existsSync(path.join(dataDir, 'kq_resources.json')) && fs.existsSync(path.join(dataDir, 'kq_resources.json.orphan'))
    && fs.existsSync(path.join(dataDir, 'kq_resources-gone.json.orphan')));
  check('файлы профиля с похожим id (kq_x) не тронуты', fs.existsSync(path.join(dataDir, 'kq_x_resources.json')));
  check('удалённый профиль не читается', (await call('GET', '/api/load/kq/resources', null, { cookie: ann.cookie })).status === 404);
  check('устаревшее устройство не занимает удалённый id заново', (await call('POST', '/api/save/kq/resources', { data: [] }, { cookie: ann.cookie })).status === 404);
  const plist = await call('GET', '/api/load/g' + ann.body.user.id + '/profiles', null, { cookie: ann.cookie });
  const plist2 = await call('POST', '/api/save/g' + ann.body.user.id + '/profiles', { data: [{ id: 'kq', name: 'KQ' }, { id: annPid, name: 'Моя' }] }, { cookie: ann.cookie });
  const plist3 = await call('GET', '/api/load/g' + ann.body.user.id + '/profiles', null, { cookie: ann.cookie });
  check('удалённый профиль не возвращается в список профилей', plist.status === 200 && plist2.status === 200 && !plist3.body.data.some((p) => p.id === 'kq'), plist3.text);
  check('повторное удаление — 404', (await call('DELETE', '/api/profile/kq', null, { cookie: ann.cookie })).status === 404);
  await call('POST', '/api/save/' + bobPid + '/resources', { data: [] }, { cookie: bob.cookie });
  const lastOne = await call('DELETE', '/api/profile/' + bobPid, null, { cookie: bob.cookie });
  check('единственный личный профиль удалить нельзя (400)', lastOne.status === 400 && fs.existsSync(path.join(dataDir, bobPid + '_resources.json')), lastOne.text);
  const sharedDel = await call('DELETE', '/api/profile/shared', null, { cookie: bobC }); // bob — админ и наследник общего профиля
  check('общий профиль удалить нельзя даже админу', sharedDel.status === 403 && fs.existsSync(path.join(dataDir, 'shared_resources.json')), sharedDel.text);

  // ---- подбор чужого пароля нельзя «сбрасывать» входом в свой аккаунт
  // (в самом конце: после этого с адреса 127.0.0.1 вход заблокирован на 15 минут)
  let blocked = false, lockInfo = null;
  for (let round = 0; round < 3 && !blocked; round++) {
    for (let i = 0; i < 6; i++) {
      const r = await call('POST', '/api/auth/login', { username: 'ann', password: 'wrong' + round + i });
      if (/Слишком много/.test((r.body && r.body.error) || '')) { blocked = true; lockInfo = r; }
    }
    await call('POST', '/api/auth/login', { username: 'bob', password: 'verysecret7' });
  }
  check('успешный вход в свой аккаунт не обнуляет счётчик подбора', blocked);
  check('блокировка входа: 429 и сколько секунд ждать', !!lockInfo && lockInfo.status === 429 && lockInfo.body.retryAfter > 800 && lockInfo.body.retryAfter <= 900 && lockInfo.headers.get('retry-after') === String(lockInfo.body.retryAfter), lockInfo && lockInfo.text);

  child.kill();
  setTimeout(() => {
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (e) {}
    console.log('\n' + '='.repeat(50));
    if (failures.length) { console.log('Не прошло: ' + failures.length); failures.forEach((f) => console.log(' - ' + f)); process.exit(1); }
    console.log('Все ' + passed + ' проверок пройдены.');
    process.exit(0);
  }, 600);
})().catch((e) => { console.error(e); process.exit(1); });
