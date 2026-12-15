// Автотесты сервера Kewbox: аккаунты, права и лимиты тарифа.
// Запуск: node tests/smoke.js
// Сервер поднимается на временной папке данных, настоящие файлы не трогаются.

const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const PORT = 39117;
const BASE = 'http://127.0.0.1:' + PORT;

let passed = 0;
const failures = [];

function check(name, ok, detail) {
  if (ok) { passed++; console.log('  ok  ' + name); return; }
  failures.push(name + (detail ? ' — ' + detail : ''));
  console.log('  FAIL ' + name + (detail ? ' — ' + detail : ''));
}

function eq(name, actual, expected) {
  check(name, JSON.stringify(actual) === JSON.stringify(expected), 'получено ' + JSON.stringify(actual) + ', ждали ' + JSON.stringify(expected));
}

// Клиент с собственной банкой cookie — так же, как ведёт себя браузер.
function client() {
  let cookie = '';
  return async function req(method, url, body) {
    const res = await fetch(BASE + url, {
      method,
      headers: Object.assign(
        { 'Content-Type': 'application/json' },
        cookie ? { Cookie: cookie } : {}
      ),
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const set = res.headers.getSetCookie ? res.headers.getSetCookie() : [];
    for (const c of set) {
      const pair = c.split(';')[0];
      if (pair.startsWith('kewbox_sid=')) cookie = pair.endsWith('=') ? '' : pair;
    }
    let json = null;
    try { json = await res.json(); } catch (e) { json = null; }
    return { status: res.status, body: json, headers: res.headers };
  };
}

async function waitForServer() {
  for (let i = 0; i < 60; i++) {
    try {
      const r = await fetch(BASE + '/api/health');
      if (r.ok) return true;
    } catch (e) { /* ещё не поднялся */ }
    await new Promise((r) => setTimeout(r, 250));
  }
  return false;
}

(async function main() {
  // Фикстуры для проверки /api/metadata: allowSrv — «внешний сайт» (разрешён через allow-список),
  // hitSrv — «внутренний» сервис, его порт в список НЕ входит, обращений к нему быть не должно.
  const http = require('http');
  let hitCount = 0;
  const hitSrv = http.createServer((q, s) => { hitCount++; s.writeHead(200, { 'Content-Type': 'text/html' }); s.end('<title>SECRET</title>'); });
  await new Promise((r) => hitSrv.listen(0, '127.0.0.1', r));
  const hitPort = hitSrv.address().port;
  const allowSrv = http.createServer((q, s) => {
    const p = q.url.split('?')[0];
    const send = (code, type, body) => { s.writeHead(code, { 'Content-Type': type }); s.end(body); };
    if (p === '/ok') return send(200, 'text/html; charset=utf-8', '<head><meta property="og:title" content="Хороший сайт"><meta property="og:description" content="Описание сайта"></head>');
    if (p === '/plain') return send(200, 'text/html', '<head><title>  Просто\n   заголовок </title><meta name="description" content="Простое описание"></head>');
    if (p === '/apos') return send(200, 'text/html; charset=utf-8', '<head><meta property="og:title" content="It\'s a \'test\' site"><meta name="description" content=\'Say "hi" here\'></head>');
    if (p === '/cp1251') { s.writeHead(200, { 'Content-Type': 'text/html; charset=windows-1251' }); return s.end(Buffer.concat([Buffer.from('<head><title>'), Buffer.from([0xcf, 0xf0, 0xe8, 0xe2, 0xe5, 0xf2, 0x20, 0xec, 0xe8, 0xf0]), Buffer.from('</title></head>')])); }
    if (p === '/meta-charset') { s.writeHead(200, { 'Content-Type': 'text/html' }); return s.end(Buffer.concat([Buffer.from('<head><meta charset="windows-1251"><title>'), Buffer.from([0xcf, 0xf0, 0xe8, 0xe2, 0xe5, 0xf2]), Buffer.from('</title></head>')])); }
    if (p === '/entities') return send(200, 'text/html; charset=utf-8', '<head><title>A &amp; B &#1055;&#x44F; &#39;q&#39; &lt;b&gt;</title></head>');
    if (p === '/redir-ok') { s.writeHead(302, { Location: '/ok' }); return s.end(); }
    if (p === '/redir-internal') { s.writeHead(302, { Location: 'http://127.0.0.1:' + hitPort + '/' }); return s.end(); }
    if (p === '/redir-loop') { s.writeHead(302, { Location: '/redir-loop' }); return s.end(); }
    if (p === '/slow') { // «slowloris»: сначала title, потом капает по байту и не заканчивает
      s.writeHead(200, { 'Content-Type': 'text/html' }); s.write('<head><title>Slow</title>');
      const t = setInterval(() => { s.write(' '); }, 200);
      s.on('close', () => clearInterval(t));
      return;
    }
    if (p === '/big') { s.writeHead(200, { 'Content-Type': 'text/html' }); s.write('<head><title>Big page</title></head>'); return s.end('x'.repeat(2 * 1024 * 1024)); }
    if (p === '/hang') return; // молчит: ни заголовков, ни тела
    if (p === '/gone') return send(410, 'text/plain', 'gone');
    if (p === '/boom') return send(500, 'text/plain', 'boom');
    if (p === '/forbidden') return send(403, 'text/plain', 'no bots');
    if (p === '/json') return send(200, 'application/json', '{"title":"nope"}');
    send(404, 'text/plain', 'no');
  });
  await new Promise((r) => allowSrv.listen(0, '127.0.0.1', r));
  const allowPort = allowSrv.address().port;
  const ALLOW = 'http://127.0.0.1:' + allowPort;

  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kewbox-smoke-'));
  const child = spawn(process.execPath, ['server.js'], {
    cwd: ROOT,
    env: Object.assign({}, process.env, { KEWBOX_CONSENT_OPTIONAL: '1', KEWBOX_DATA_DIR: dataDir, PORT: String(PORT), HOST: '127.0.0.1', KEWBOX_REGISTER_PER_HOUR: '1000', KEWBOX_METADATA_TEST_ALLOW: '127.0.0.1:' + allowPort, KEWBOX_META_TOTAL_MS: '1500', KEWBOX_LINKCHECK_TOTAL_MS: '1200', KEWBOX_LINKCHECK_RETRY_MS: '50' }),
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const serverLog = [];
  child.stdout.on('data', (d) => serverLog.push(String(d)));
  child.stderr.on('data', (d) => serverLog.push(String(d)));

  const cleanup = () => { try { child.kill(); } catch (e) {}
    try { fs.unlinkSync(path.join(ROOT, 'cache', 'favicons', 'backup-config-' + require('crypto').createHash('sha1').update(path.resolve(dataDir)).digest('hex').slice(0, 10) + '.json')); } catch (e) {} try { allowSrv.closeAllConnections(); allowSrv.close(); hitSrv.closeAllConnections(); hitSrv.close(); } catch (e) {} };
  process.on('exit', cleanup);

  if (!await waitForServer()) {
    console.error('Сервер не поднялся:\n' + serverLog.join(''));
    cleanup();
    process.exit(1);
  }

  const admin = client();
  const user2 = client();
  const anon = client();

  console.log('\n1. До входа всё закрыто');
  eq('чтение без сессии — 401', (await anon('GET', '/api/load/kew/resources')).status, 401);
  eq('запись без сессии — 401', (await anon('POST', '/api/save/kew/resources', { data: [] })).status, 401);
  eq('список пользователей без сессии — 401', (await anon('GET', '/api/admin/users')).status, 401);
  eq('синхронизация без сессии — 401', (await anon('POST', '/api/sync')).status, 401);

  console.log('\n2. Регистрация первого аккаунта (владелец)');
  const reg = await admin('POST', '/api/auth/register', { username: 'kewne', password: 'verysecret1' });
  eq('регистрация прошла', reg.status, 200);
  check('первый аккаунт — админ', reg.body && reg.body.user && reg.body.user.isAdmin === true);
  check('первый аккаунт — PRO', reg.body && reg.body.user && reg.body.user.isPro === true);
  eq('слабый пароль отклонён', (await client()('POST', '/api/auth/register', { username: 'x', password: '123' })).status, 400);
  const lay = await client()('POST', '/api/auth/register', { username: 'layout1', password: 'пароль12345' });
  eq('пароль в другой раскладке отклонён', lay.status, 400);
  eq('код password_layout', lay.body && lay.body.code, 'password_layout');
  eq('слишком длинный пароль отклонён', (await client()('POST', '/api/auth/register', { username: 'layout2', password: 'a'.repeat(129) })).status, 400);
  const cfg = await client()('GET', '/api/config');
  eq('/api/config публичный', cfg.status, 200);
  check('/api/config отдаёт email', cfg.body && cfg.body.contact && /@/.test(cfg.body.contact.email));
  eq('короткий логин отклонён', (await client()('POST', '/api/auth/register', { username: 'ab', password: 'verysecret1' })).status, 400);
  eq('неверный пароль отклонён', (await client()('POST', '/api/auth/login', { username: 'kewne', password: 'nope' })).status, 401);

  console.log('\n3. Свои данные пишутся и читаются');
  eq('сохранение ресурсов', (await admin('POST', '/api/save/kew/resources', { data: [{ id: 'a', title: 'GitHub' }] })).status, 200);
  const loaded = await admin('GET', '/api/load/kew/resources');
  eq('чтение вернуло то же', loaded.body && loaded.body.data, [{ id: 'a', title: 'GitHub' }]);

  console.log('\n4. Второй пользователь — обычный FREE');
  const reg2 = await user2('POST', '/api/auth/register', { username: 'drug', password: 'verysecret2' });
  eq('регистрация второго', reg2.status, 200);
  check('второй — не админ', reg2.body.user.isAdmin === false);
  eq('второй — FREE', reg2.body.user.plan, 'free');

  console.log('\n5. Чужие данные недоступны');
  eq('чтение чужого профиля — 404', (await user2('GET', '/api/load/kew/resources')).status, 404);
  eq('запись в чужой профиль — 404', (await user2('POST', '/api/save/kew/resources', { data: [] })).status, 404);
  const leak = await user2('GET', '/api/load/kew/resources');
  check('чужие данные не утёкли', !leak.body || !leak.body.data);

  console.log('\n6. У второго своя коллекция, и её не видно в его старом списке');
  const list2 = await user2('GET', '/api/load/g' + reg2.body.user.id + '/profiles');
  const ids2 = (list2.body.data || []).map((p) => p.id);
  check('в списке есть личная коллекция', ids2.some((i) => i.indexOf('p') === 0 && !i.includes('kew')), JSON.stringify(ids2));
  check('в списке есть общий профиль', ids2.includes('shared'));
  check('профиля kew в списке нет', !ids2.includes('kew'));
  eq('у второго свой id', reg2.body.user.id !== reg.body.user.id, true);

  console.log('\n7. Общий профиль: читают все, пишет только админ');
  eq('админ наполняет общий', (await admin('POST', '/api/save/shared/resources', { data: [{ id: 's1' }] })).status, 200);
  const sharedRead = await user2('GET', '/api/load/shared/resources');
  eq('второй читает общий', sharedRead.body.data, [{ id: 's1' }]);
  eq('второй не пишет в общий — 403', (await user2('POST', '/api/save/shared/resources', { data: [] })).status, 403);
  eq('данные общего не пострадали', (await admin('GET', '/api/load/shared/resources')).body.data, [{ id: 's1' }]);

  console.log('\n7b. Общий профиль: матрица прав, обход регистром, санитизация');
  const SHARED_KEYS = ['resources', 'categories', 'links', 'favorites'];
  const gid2 = 'g' + reg2.body.user.id;
  eq('аноним не читает общий — 401', (await anon('GET', '/api/load/shared/resources')).status, 401);
  eq('аноним не пишет в общий — 401', (await anon('POST', '/api/save/shared/resources', { data: [] })).status, 401);
  for (const k of SHARED_KEYS) {
    eq('не-админ не пишет shared/' + k + ' — 403', (await user2('POST', '/api/save/shared/' + k, { data: [{ id: 'evil' }] })).status, 403);
    eq('админ пишет shared/' + k + ' — 200', (await admin('POST', '/api/save/shared/' + k, { data: [{ id: 'ok-' + k }] })).status, 200);
    eq('не-админ читает shared/' + k + ' — 200', (await user2('GET', '/api/load/shared/' + k)).body.data, [{ id: 'ok-' + k }]);
    eq('админ читает shared/' + k + ' — 200', (await admin('GET', '/api/load/shared/' + k)).status, 200);
  }
  for (const variant of ['SHARED', 'Shared', 'sHaRed']) {
    eq('обход регистром (' + variant + ') запись — 403', (await user2('POST', '/api/save/' + variant + '/resources', { data: [{ id: 'evil' }] })).status, 403);
    eq('обход регистром (' + variant + ') чтение — 403', (await user2('GET', '/api/load/' + variant + '/resources')).status, 403);
  }
  // Задачи и доски в общем профиле запрещены всем (в том числе админу); неизвестные ключи — 400.
  for (const k of ['tasks', 'boards']) eq('админ не пишет shared/' + k + ' — 403', (await admin('POST', '/api/save/shared/' + k, { data: [{ id: 'x' }] })).status, 403);
  eq('неизвестный ключ — 400', (await admin('POST', '/api/save/shared/notes', { data: [] })).status, 400);
  eq('общий профиль после попыток обхода цел', (await admin('GET', '/api/load/shared/resources')).body.data, [{ id: 'ok-resources' }]);
  check('файл с другим регистром не создан', !fs.readdirSync(dataDir).some((f) => /^shared_/i.test(f) && !f.startsWith('shared_')), JSON.stringify(fs.readdirSync(dataDir).filter((f) => /^shared/i.test(f))));
  eq('чужое пространство настроек в другом регистре — 403', (await user2('POST', '/api/save/G' + reg.body.user.id + '/profiles', { data: [] })).status, 403);
  eq('чужие настройки — 403', (await user2('POST', '/api/save/g' + reg.body.user.id + '/profiles', { data: [] })).status, 403);

  // Санитизация списка профилей: поддельный общий профиль и чужие id не проходят.
  const sanitized = await user2('POST', '/api/save/' + gid2 + '/profiles', { data: [
    { id: 'SHARED', name: 'Подделка', shared: true },
    { id: 'Shared', name: 'Подделка без флага' },
    { id: 'kew', name: 'Чужой' },
    { id: 'G' + reg.body.user.id, name: 'Пространство настроек' },
    { id: 'shared', name: 'Мой общий', shared: true, color: 'red' },
    { id: 'shared', name: 'Дубль' },
  ] });
  eq('сохранение списка профилей — 200', sanitized.status, 200);
  const listAfter = (await user2('GET', '/api/load/' + gid2 + '/profiles')).body.data || [];
  const idsAfter = listAfter.map((p) => p.id);
  check('в списке ровно один shared', idsAfter.filter((i) => i === 'shared').length === 1, JSON.stringify(idsAfter));
  check('поддельные id регистром отброшены', !idsAfter.some((i) => i !== 'shared' && i.toLowerCase() === 'shared'), JSON.stringify(idsAfter));
  check('чужой профиль отброшен', !idsAfter.includes('kew') && !idsAfter.some((i) => /^g/i.test(i) && i.length === 13), JSON.stringify(idsAfter));
  const sharedEntry = listAfter.find((p) => p.id === 'shared');
  check('общий профиль каноничный и только для чтения', sharedEntry && sharedEntry.shared === true && sharedEntry.readonly === true && sharedEntry.name === 'Общее' && sharedEntry.color === 'gold', JSON.stringify(sharedEntry));
  check('на диск записан санитизированный список', !fs.readFileSync(path.join(dataDir, gid2 + '_profiles.json'), 'utf8').includes('Подделка'));
  check('осталась личная коллекция', listAfter.some((p) => !p.shared));

  // Флаг empty (пустой профиль без дефолтных данных) — только булево true.
  const ownEntry = listAfter.find((p) => !p.shared);
  await user2('POST', '/api/save/' + gid2 + '/profiles', { data: [Object.assign({}, ownEntry, { empty: 'yes' }), { id: 'shared', shared: true }] });
  const emptyBad = ((await user2('GET', '/api/load/' + gid2 + '/profiles')).body.data || []).find((p) => p.id === ownEntry.id);
  check('empty не-булев отбрасывается', emptyBad && !('empty' in emptyBad), JSON.stringify(emptyBad));
  await user2('POST', '/api/save/' + gid2 + '/profiles', { data: [Object.assign({}, ownEntry, { empty: true }), { id: 'shared', shared: true }] });
  const emptyOk = ((await user2('GET', '/api/load/' + gid2 + '/profiles')).body.data || []).find((p) => p.id === ownEntry.id);
  check('empty:true сохраняется', emptyOk && emptyOk.empty === true, JSON.stringify(emptyOk));
  check('запись под поддельным профилем после санитизации не прошла', (await user2('POST', '/api/save/SHARED/resources', { data: [] })).status === 403);

  // Квоты: не-админ не может «протолкнуть» ничего в общий, а админ не ограничен лимитом FREE.
  const manyShared = Array.from({ length: 120 }, (_, i) => ({ id: 'q' + i }));
  eq('не-админ с большим массивом в shared — 403', (await user2('POST', '/api/save/shared/resources', { data: manyShared })).status, 403);
  eq('админ кладёт много в shared — 200', (await admin('POST', '/api/save/shared/resources', { data: manyShared })).status, 200);
  eq('общий профиль не считается в личный лимит ресурсов', (await user2('GET', '/api/load/shared/resources')).body.data.length, 120);
  eq('вернули общий в исходное состояние', (await admin('POST', '/api/save/shared/resources', { data: [{ id: 's1' }] })).status, 200);

  // Понижение админа на лету: сессия жива, а права уже нет.
  const t2 = reg2.body.user.id;
  eq('делаем второго админом', (await admin('PATCH', '/api/admin/users/' + t2, { role: 'admin' })).status, 200);
  eq('новый админ пишет в shared — 200', (await user2('POST', '/api/save/shared/resources', { data: [{ id: 's1' }, { id: 's2' }] })).status, 200);
  eq('понижаем обратно', (await admin('PATCH', '/api/admin/users/' + t2, { role: 'user' })).status, 200);
  eq('понижённый на лету не пишет в shared — 403', (await user2('POST', '/api/save/shared/resources', { data: [] })).status, 403);
  eq('данные общего после понижения целы', (await admin('GET', '/api/load/shared/resources')).body.data, [{ id: 's1' }, { id: 's2' }]);
  await admin('POST', '/api/save/shared/resources', { data: [{ id: 's1' }] });

  // Отключённый пользователь теряет доступ сразу, в том числе на чтение общего.
  eq('отключаем второго', (await admin('PATCH', '/api/admin/users/' + t2, { disabled: true })).status, 200);
  eq('отключённый не читает shared — 401', (await user2('GET', '/api/load/shared/resources')).status, 401);
  eq('отключённый не пишет в shared — 401', (await user2('POST', '/api/save/shared/resources', { data: [] })).status, 401);
  eq('включаем обратно', (await admin('PATCH', '/api/admin/users/' + t2, { disabled: false })).status, 200);
  eq('повторный вход второго', (await user2('POST', '/api/auth/login', { username: 'drug', password: 'verysecret2' })).status, 200);
  eq('после возврата читает shared — 200', (await user2('GET', '/api/load/shared/resources')).status, 200);

  console.log('\n7b. Автобэкап');
  eq('бэкап без входа — 401', (await anon('GET', '/api/backup/status')).status, 401);
  eq('статус бэкапа не админу — 403', (await user2('GET', '/api/backup/status')).status, 403);
  eq('запуск бэкапа не админу — 403', (await user2('POST', '/api/backup/run')).status, 403);
  eq('конфиг бэкапа не админу — 403', (await user2('POST', '/api/backup/config', { enabled: true })).status, 403);
  const bst = await admin('GET', '/api/backup/status');
  eq('статус бэкапа админу — 200', bst.status, 200);
  eq('по умолчанию выключен', bst.body.enabled, false);
  eq('интервал меньше 15 минут отклонён', (await admin('POST', '/api/backup/config', { intervalMin: 5 })).status, 400);
  eq('хранить 0 копий отклонено', (await admin('POST', '/api/backup/config', { keep: 0 })).status, 400);
  eq('enabled не boolean отклонён', (await admin('POST', '/api/backup/config', { enabled: 'yes' })).status, 400);
  const bcf = await admin('POST', '/api/backup/config', { enabled: true, intervalMin: 60, keep: 2 });
  check('конфиг бэкапа сохранён', bcf.status === 200 && bcf.body.enabled === true && bcf.body.intervalMin === 60 && bcf.body.keep === 2);
  const brun = await admin('POST', '/api/backup/run');
  eq('ручной бэкап — 200', brun.status, 200);
  check('в копию попали json-файлы', brun.body && brun.body.files > 0 && /^_autobackup-\d{8}/.test(brun.body.dir));
  check('kewbox.db в копию не попал', !fs.existsSync(path.join(dataDir, brun.body.dir, 'kewbox.db')));
  eq('копия видна в статусе', (await admin('GET', '/api/backup/status')).body.count >= 1, true);
  await admin('POST', '/api/backup/config', { enabled: false });
  eq('gitAuto не boolean отклонён', (await admin('POST', '/api/backup/config', { gitAuto: 'on' })).status, 400);
  eq('gitAuto не админу — 403', (await user2('POST', '/api/backup/config', { gitAuto: true })).status, 403);
  const gcf = await admin('POST', '/api/backup/config', { gitAuto: true });
  check('gitAuto включается', gcf.status === 200 && gcf.body.gitAuto === true);
  await admin('POST', '/api/backup/config', { gitAuto: false });

  console.log('\n8. Лимит 50 ресурсов на FREE');
  const fifty = Array.from({ length: 50 }, (_, i) => ({ id: 'r' + i }));
  const ownId = ids2.find((i) => i.startsWith('p'));
  eq('50 ресурсов проходят', (await user2('POST', '/api/save/' + ownId + '/resources', { data: fifty })).status, 200);
  const over = await user2('POST', '/api/save/' + ownId + '/resources', { data: fifty.concat([{ id: 'r50' }]) });
  eq('51-й ресурс отклонён', over.status, 403);
  eq('код ошибки — quota', over.body && over.body.code, 'quota');
  eq('на диске осталось 50', (await user2('GET', '/api/load/' + ownId + '/resources')).body.data.length, 50);
  // Регистр ключа не обходит лимит (на NTFS это тот же файл).
  eq('Resources в другом регистре тоже режется по лимиту', (await user2('POST', '/api/save/' + ownId + '/Resources', { data: fifty.concat([{ id: 'r51' }]) })).status, 403);
  eq('RESOURCES — тоже', (await user2('POST', '/api/save/' + ownId + '/RESOURCES', { data: fifty.concat([{ id: 'r52' }]) })).status, 403);
  // Свои теги/статусы/категории: FREE — до двух сверх стандартных, PRO без лимита.
  const tagged = (tags) => fifty.slice(0, 3).map((r, i) => Object.assign({}, r, { tags: tags[i] ? [tags[i]] : [] }));
  eq('два своих тега проходят', (await user2('POST', '/api/save/' + ownId + '/resources', { data: tagged(['мой-один', 'мой-два']) })).status, 200);
  eq('стандартный тег не считается', (await user2('POST', '/api/save/' + ownId + '/resources', { data: tagged(['мой-один', 'мой-два', 'ai']) })).status, 200);
  const third = await user2('POST', '/api/save/' + ownId + '/resources', { data: tagged(['мой-один', 'мой-два', 'мой-три']) });
  eq('третий свой тег — 403', third.status, 403);
  eq('код — quota', third.body && third.body.code, 'quota');
  eq('два своих статуса проходят', (await user2('POST', '/api/save/' + ownId + '/custom-statuses', { data: ['А', 'Б', 'Изучено'] })).status, 200);
  eq('третий свой статус — 403', (await user2('POST', '/api/save/' + ownId + '/custom-statuses', { data: ['А', 'Б', 'В'] })).status, 403);
  eq('два своих категории проходят', (await user2('POST', '/api/save/' + ownId + '/categories', { data: [{ slug: 'vpn', title: 'VPN' }, { slug: 'k1', title: 'К1' }, { slug: 'k2', title: 'К2' }, { slug: 'imported', title: 'Импорт' }] })).status, 200);
  eq('третья своя категория — 403', (await user2('POST', '/api/save/' + ownId + '/categories', { data: [{ slug: 'k1', title: 'К1' }, { slug: 'k2', title: 'К2' }, { slug: 'k3', title: 'К3' }] })).status, 403);
  eq('удаление и правка существующих свои не блокируются', (await user2('POST', '/api/save/' + ownId + '/categories', { data: [{ slug: 'k1', title: 'К1 новое' }] })).status, 200);
  eq('слишком большой popular — 400', (await user2('POST', '/api/save/' + ownId + '/popular', { data: new Array(501).fill({ id: 'p', title: 't' }) })).status, 400);
  eq('вернули 50 ресурсов', (await user2('POST', '/api/save/' + ownId + '/resources', { data: fifty })).status, 200);
  eq('админа лимит не касается', (await admin('POST', '/api/save/kew/resources', { data: Array.from({ length: 200 }, (_, i) => ({ id: 'x' + i })) })).status, 200);

  console.log('\n8a. Импорт закладок: квота и небезопасные ссылки');
  const imported = Array.from({ length: 25 }, (_, i) => ({ id: 'imp' + i, title: 'T' + i, url: 'https://example.com/' + i, desc: '', cat: 'imported', tags: ['импорт'], status: '', added: 1700000000000 }));
  const over25 = await user2('POST', '/api/save/' + ownId + '/resources', { data: fifty.concat(imported) });
  eq('50 + 25 импортированных — 403', over25.status, 403);
  eq('код ошибки — quota', over25.body && over25.body.code, 'quota');
  eq('на диске прежние 50', (await user2('GET', '/api/load/' + ownId + '/resources')).body.data, fifty);
  eq('после обрезки до свободного места (50 из 50) проходит', (await user2('POST', '/api/save/' + ownId + '/resources', { data: fifty.slice(0, 25).concat(imported) })).status, 200);
  eq('вернули 50', (await user2('POST', '/api/save/' + ownId + '/resources', { data: fifty })).status, 200);
  for (const evil of ['javascript:alert(1)', 'JaVaScRiPt:alert(1)', 'java\tscript:alert(1)', 'data:text/html,<b>x</b>', 'file:///etc/passwd', 'vbscript:x']) {
    const r = await user2('POST', '/api/save/' + ownId + '/resources', { data: [{ id: 'e', url: evil }] });
    eq('небезопасный url ' + JSON.stringify(evil) + ' — 400', r.status, 400);
  }
  eq('url не строкой — 400', (await user2('POST', '/api/save/' + ownId + '/resources', { data: [{ id: 'e', url: { href: 'x' } }] })).status, 400);
  eq('на диске всё ещё прежние 50', (await user2('GET', '/api/load/' + ownId + '/resources')).body.data, fifty);
  eq('старые записи без url / с пустым / без схемы проходят', (await user2('POST', '/api/save/' + ownId + '/resources', { data: [{ id: 'a' }, { id: 'b', url: '' }, { id: 'c', url: 'github.com' }, { id: 'd', url: 'https://ok.example/x' }] })).status, 200);
  eq('вернули 50 снова', (await user2('POST', '/api/save/' + ownId + '/resources', { data: fifty })).status, 200);
  eq('админ: 70 закладок с https — проходят', (await admin('POST', '/api/save/kew/resources', { data: fifty.concat(imported) })).status, 200);
  eq('админ: javascript: — 400 и в общем профиле', (await admin('POST', '/api/save/shared/resources', { data: [{ id: 'x', url: 'javascript:1' }] })).status, 400);

  console.log('\n8b. Лимит досок на FREE (только основная)');
  const b1 = [{ id: 'main', name: 'Основная', main: true }];
  const b2 = b1.concat([{ id: 'b1', name: 'Работа' }]);
  eq('одна доска FREE проходит', (await user2('POST', '/api/save/' + ownId + '/boards', { data: b1 })).status, 200);
  const boardOver = await user2('POST', '/api/save/' + ownId + '/boards', { data: b2 });
  eq('вторая доска отклонена', boardOver.status, 403);
  eq('код ошибки — quota', boardOver.body && boardOver.body.code, 'quota');
  eq('на диске осталась одна', (await user2('GET', '/api/load/' + ownId + '/boards')).body.data.length, 1);
  eq('PRO добавляет вторую', (await admin('POST', '/api/save/kew/boards', { data: b2 })).status, 200);

console.log('\n9. Один личный профиль на FREE, несколько на PRO');
  eq('второй профиль — 403', (await user2('POST', '/api/save/' + ownId + '/profiles', { data: [{ id: ownId, name: 'Моя' }, { id: ownId + '-2', name: 'Вторая' }] })).status, 200);
  // sanitizeProfileList не даст занять второй профиль: он не попадёт в список.
  const after = await user2('GET', '/api/load/g' + reg2.body.user.id + '/profiles');
  const personal = (after.body.data || []).filter((p) => !p.shared);
  eq('у второго остался один личный профиль', personal.length, 1);
  const direct = await user2('POST', '/api/save/' + ownId + '-2/resources', { data: [] });
  eq('прямая запись во второй профиль — 403', direct.status, 403);

  console.log('\n10. Админка: выдача PRO вручную');
  eq('второй не админ — список ему не отдают', (await user2('GET', '/api/admin/users')).status, 403);
  const users = await admin('GET', '/api/admin/users');
  eq('админ видит двух', users.body.users.length, 2);
  const target = reg2.body.user.id;
  eq('выдача PRO', (await admin('PATCH', '/api/admin/users/' + target, { plan: 'pro' })).status, 200);
  const afterPro = await client();
  await afterPro('POST', '/api/auth/login', { username: 'drug', password: 'verysecret2' });
  check('после выдачи виден PRO', (await afterPro('GET', '/api/auth/me')).body.user.isPro === true);
  const fiftyp1 = fifty.concat([{ id: 'r50' }]);
  eq('PRO добавляет 51-й ресурс', (await afterPro('POST', '/api/save/' + ownId + '/resources', { data: fiftyp1 })).status, 200);

  console.log('\n11. Блокировка аккаунта');
  eq('блокируем', (await admin('PATCH', '/api/admin/users/' + target, { disabled: true })).status, 200);
  eq('сессия блокированного мертва', (await afterPro('GET', '/api/load/kew/resources')).status, 401);
  const relogin = await client();
  eq('вход заблокированному запрещён', (await relogin('POST', '/api/auth/login', { username: 'drug', password: 'verysecret2' })).status, 401);
  await admin('PATCH', '/api/admin/users/' + target, { disabled: false });

  console.log('\n12. Синхронизация только на PRO');
  const fresh = client();
  const reg3 = await fresh('POST', '/api/auth/register', { username: 'freeuser', password: 'verysecret3' });
  eq('FREE видит отказ синхронизации', (await fresh('POST', '/api/sync')).status, 403);
  check('в отказе помечен PRO', (await fresh('POST', '/api/sync')).body.code === 'pro');
  check('у третьего тоже есть общий профиль', ((await fresh('GET', '/api/load/shared/resources')).body.data || []).length === 1);
  check('у третьего своя личная коллекция', ((await fresh('GET', '/api/load/g' + reg3.body.user.id + '/profiles')).body.data || []).some((p) => !p.shared && p.id.indexOf('p') === 0));
  check('третий не видит профили других', !JSON.stringify((await fresh('GET', '/api/load/g' + reg3.body.user.id + '/profiles')).body.data).includes('kew'));
  check('секреты в /api/auth/me не отдаются', !JSON.stringify((await fresh('GET', '/api/auth/me')).body).match(/hash|salt/i));

  console.log('\n12b. Личный бэкап PRO');
  eq('FREE: список копий закрыт', (await fresh('GET', '/api/mybackup')).status, 403);
  eq('FREE: создание копии закрыто', (await fresh('POST', '/api/mybackup')).status, 403);
  eq('FREE: восстановление закрыто', (await fresh('POST', '/api/mybackup/restore', { name: '20260101-000000' })).status, 403);
  const mbU = client();
  const mbReg = await mbU('POST', '/api/auth/register', { username: 'mbuser', password: 'verysecret9' });
  await admin('PATCH', '/api/admin/users/' + mbReg.body.user.id, { plan: 'pro' });
  const mbP = 'p' + mbReg.body.user.id;
  await mbU('POST', '/api/save/' + mbP + '/resources', { data: [{ id: 'r1', title: 'Мой ресурс', url: 'https://mine.example' }] });
  const mbMade = await mbU('POST', '/api/mybackup');
  eq('PRO: копия создана', mbMade.status, 200);
  check('в копии есть файлы', mbMade.body.files >= 1, JSON.stringify(mbMade.body));
  const mbDir = path.join(dataDir, '_userbackup', mbReg.body.user.id, mbMade.body.name);
  const mbFiles = fs.readdirSync(mbDir);
  check('в копии только файлы этого аккаунта', mbFiles.length > 0 && mbFiles.every((f) => f.startsWith('g' + mbReg.body.user.id + '_') || f.startsWith(mbP + '_')), JSON.stringify(mbFiles));
  await mbU('POST', '/api/save/' + mbP + '/resources', { data: [] });
  const mbRest = await mbU('POST', '/api/mybackup/restore', { name: mbMade.body.name });
  eq('восстановление проходит', mbRest.status, 200);
  check('ресурсы вернулись', ((await mbU('GET', '/api/load/' + mbP + '/resources')).body.data || []).length === 1);
  check('перед восстановлением создана страховочная копия', !!mbRest.body.safety && ((await mbU('GET', '/api/mybackup')).body.snaps || []).includes(mbRest.body.safety));
  const goneAfter = JSON.parse(fs.readFileSync(path.join(dataDir, mbP + '_resources-gone.json'), 'utf8'));
  check('вернувшаяся из копии ссылка вычеркнута из удалённых', !('r1' in goneAfter), JSON.stringify(goneAfter));
  const snapsBefore = ((await mbU('GET', '/api/mybackup')).body.snaps || []).length;
  const same1 = await mbU('POST', '/api/mybackup');
  check('копия без изменений не плодится', same1.body.unchanged === true && ((await mbU('GET', '/api/mybackup')).body.snaps || []).length === snapsBefore, JSON.stringify(same1.body));
  const again = await mbU('POST', '/api/mybackup/restore', { name: mbMade.body.name });
  check('повторное восстановление без изменений не создаёт страховочную копию', again.status === 200 && again.body.safety === null && ((await mbU('GET', '/api/mybackup')).body.snaps || []).length === snapsBefore, JSON.stringify(again.body));
  await mbU('POST', '/api/save/' + mbP + '/resources', { data: [{ id: 'r1', title: 'Мой ресурс', url: 'https://mine.example' }, { id: 'r9', title: 'Новый после копии', url: 'https://new.example' }] });
  await mbU('POST', '/api/mybackup/restore', { name: mbMade.body.name });
  const gone2 = JSON.parse(fs.readFileSync(path.join(dataDir, mbP + '_resources-gone.json'), 'utf8'));
  check('убранная восстановлением ссылка попадает в удалённые (старая вкладка её не вернёт)', typeof gone2.r9 === 'number', JSON.stringify(gone2));
  eq('имя копии с путём отклоняется', (await mbU('POST', '/api/mybackup/restore', { name: '../../x' })).status, 400);
  eq('несуществующая копия — 404', (await mbU('POST', '/api/mybackup/restore', { name: '20000101-000000' })).status, 404);
  eq('автокопия включается', (await mbU('POST', '/api/mybackup/config', { auto: true })).body.auto, true);
  eq('другой PRO не видит чужие копии', (await admin('GET', '/api/mybackup')).body.snaps.length, 0);
  for (let i = 0; i < 6; i++) { await mbU('POST', '/api/save/' + mbP + '/resources', { data: [{ id: 'k' + i, title: 'v' + i, url: 'https://k' + i + '.example' }] }); await mbU('POST', '/api/mybackup'); }
  check('хранится не больше 5 копий', ((await mbU('GET', '/api/mybackup')).body.snaps || []).length <= 5);

  console.log('\n12c. Проверка мёртвых ссылок (PRO)');
  const lcU = client();
  const lcReg = await lcU('POST', '/api/auth/register', { username: 'lcuser', password: 'verysecret9' });
  eq('FREE: проверка закрыта', (await lcU('POST', '/api/linkcheck', { urls: [ALLOW + '/ok'] })).status, 403);
  await admin('PATCH', '/api/admin/users/' + lcReg.body.user.id, { plan: 'pro' });
  eq('без входа — 401', (await anon('POST', '/api/linkcheck', { urls: [ALLOW + '/ok'] })).status, 401);
  eq('пустой список — 400', (await lcU('POST', '/api/linkcheck', { urls: [] })).status, 400);
  eq('больше 5 адресов — 400', (await lcU('POST', '/api/linkcheck', { urls: Array(6).fill(ALLOW + '/ok') })).status, 400);
  eq('не строка — 400', (await lcU('POST', '/api/linkcheck', { urls: [123] })).status, 400);
  const lcR = await lcU('POST', '/api/linkcheck', { urls: [ALLOW + '/ok', ALLOW + '/nope', ALLOW + '/gone', ALLOW + '/boom', ALLOW + '/forbidden'] });
  eq('проверка проходит', lcR.status, 200);
  const lcBy = {}; (lcR.body.results || []).forEach((x) => { lcBy[x.url.replace(ALLOW, '')] = x.state; });
  eq('живая страница', lcBy['/ok'], 'ok');
  eq('404 — мёртвая', lcBy['/nope'], 'dead');
  eq('410 — мёртвая', lcBy['/gone'], 'dead');
  eq('500 — сомнительная, не мёртвая', lcBy['/boom'], 'doubt');
  eq('403 (сайт не пускает бота) — живая', lcBy['/forbidden'], 'ok');
  const lcSlow = await lcU('POST', '/api/linkcheck', { urls: [ALLOW + '/hang'] });
  eq('таймаут — сомнительная', lcSlow.body.results[0].state, 'doubt');
  const lcPriv = await lcU('POST', '/api/linkcheck', { urls: ['http://127.0.0.1:' + hitPort + '/', 'http://169.254.169.254/latest/', 'ftp://x.example/'] });
  check('внутренние адреса не опрашиваются', lcPriv.body.results.every((x) => x.state === 'doubt') && hitCount === 0, JSON.stringify(lcPriv.body));

  console.log('\n13. Удаление аккаунта освобождает файлы, но не для повторного захвата');
  const before = fs.readdirSync(dataDir).filter((f) => f.startsWith(ownId + '_'));
  check('файлы второго были на диске', before.length > 0, JSON.stringify(before));
  await admin('DELETE', '/api/admin/users/' + target);
  const afterDel = fs.readdirSync(dataDir).filter((f) => f.startsWith(ownId + '_'));
  check('файлы уведены из обращения', afterDel.every((f) => f.endsWith('.orphan')), JSON.stringify(afterDel));
  eq('второй больше не входит', (await client()('POST', '/api/auth/login', { username: 'drug', password: 'verysecret2' })).status, 401);
  eq('его профиль больше не займётся', (await fresh('POST', '/api/save/' + ownId + '/resources', { data: [] })).status, 404);
  eq('единственного админа удалить нельзя', (await admin('DELETE', '/api/admin/users/' + reg.body.user.id)).status, 400);

  console.log('\n13b. Публичные тарифы /api/plans');
  const plansClient = client();
  const plansRes = await plansClient('GET', '/api/plans');
  eq('без сессии — 200', plansRes.status, 200);
  const plans = (plansRes.body || {}).plans || {};
  eq('лимиты FREE', plans.free && plans.free.limits, { resources: 50, personalProfiles: 1, themes: 13, designs: 2, boards: 1, customTags: 2, customStatuses: 2, customCategories: 2 });
  const plansJson = JSON.stringify(plansRes.body);
  check('в JSON нет Infinity/NaN', !/Infinity|NaN/.test(plansJson));
  const proLim = (plans.pro && plans.pro.limits) || {};
  check('безлимит PRO — null (ресурсы, профили, доски)', proLim.resources === null && proLim.personalProfiles === null && proLim.boards === null);
  check('темы PRO — конечное число', Number.isFinite(proLim.themes));
  eq('совпадает с limits пользователя FREE', plans.free.limits, (await fresh('GET', '/api/auth/me')).body.user.limits);
  check('нет hash/salt', !/hash|salt/i.test(plansJson));
  check('нет цен и оплаты, кроме payment:false', plans.payment === false && !/price|cost|usd|stripe|руб/i.test(plansJson));
  const foreign = await fetch(BASE + '/api/plans', { headers: { Origin: 'http://evil.example' } });
  eq('чужой Origin — 403', foreign.status, 403);

  console.log('\n14. Выход из аккаунта');
  eq('выход', (await fresh('POST', '/api/auth/logout')).status, 200);
  eq('после выхода сессии нет', (await fresh('GET', '/api/load/shared/resources')).status, 401);

  console.log('\n15. Публичные ручки остались открытыми');
  check('health отвечает без входа', (await anon('GET', '/api/health')).status === 200);
  eq('favicon без входа закрыт (иначе любой забивает диск кэшем)', (await anon('GET', '/api/favicon?d=example.com')).status, 401);

  console.log('\n16. Файлы данных не отдаются по HTTP');
  eq('data/ закрыт', (await anon('GET', '/data/__global_profiles.json')).status, 404);
  eq('server.js закрыт', (await anon('GET', '/server.js')).status, 404);
  eq('auth.js закрыт', (await anon('GET', '/auth.js')).status, 404);
  eq('netguard.js закрыт', (await anon('GET', '/netguard.js')).status, 404);
  const rawGet = (p) => new Promise((resolve) => {
    const rq = require('http').request({ host: '127.0.0.1', port: PORT, path: p, method: 'GET' }, (r) => { r.resume(); resolve(r.statusCode); });
    rq.on('error', () => resolve(0)); rq.end();
  });
  for (const p of ['//auth.js', '//netguard.js', '//server.js', '/./auth.js', '//data/__global_profiles.json', '//tests/smoke.js', '//package.json', '/%2e/auth.js', '/..%2fauth.js', '/%2fauth.js', '/\\auth.js']) eq('обход пути закрыт: ' + p, await rawGet(p), 404);
  for (const p of ['/', '/app.js', '/styles.css']) eq('интерфейс отдаётся: ' + p, await rawGet(p), 200);
  eq('tests/ закрыт', (await anon('GET', '/tests/smoke.js')).status, 404);
  eq('база закрыта', (await anon('GET', '/data/kewbox.db')).status, 404);

  console.log('\n17. Метаданные сайта (/api/metadata)');
  const netguard = require('../netguard');
  const md = (u) => admin('GET', '/api/metadata?url=' + encodeURIComponent(u));
  eq('без входа — 401', (await anon('GET', '/api/metadata?url=example.com')).status, 401);
  eq('без url — 400', (await admin('GET', '/api/metadata')).status, 400);
  for (const u of ['http://', 'a b.com', 'javascript:alert(1)', 'ftp://example.com/x', 'file:///etc/passwd', 'https://user:pw@example.com/', 'example.com:22', 'http://example.com:3000/', 'intranet', 'https://' + 'a'.repeat(2100) + '.com']) {
    eq('отклонён: ' + u.slice(0, 40), (await md(u)).status, 400);
  }
  const internal = ['localhost', 'localhost.', 'a.localhost', 'foo.local', '127.0.0.1', '10.0.0.5', '192.168.1.1', '169.254.169.254', '172.16.0.1', '100.64.0.1', '0.0.0.0',
    '[::1]', '[::ffff:7f00:1]', '[::ffff:127.0.0.1]', '[fe80::1]', '[fc00::1]', '[::]', '2130706433', '0x7f.1', '017700000001', '127.0.0.1:' + hitPort, '8.8.8.8'];
  for (const h of internal) eq('внутренний/IP закрыт: ' + h, (await md('http://' + h + '/')).status, 400);
  eq('hitSrv не получил обращений на этапе проверки', hitCount, 0);

  const ok = await md(ALLOW + '/ok');
  eq('/ok — 200', ok.status, 200);
  eq('/ok — данные', ok.body.data, { title: 'Хороший сайт', description: 'Описание сайта' });
  eq('/plain — title и description', (await md(ALLOW + '/plain')).body.data, { title: 'Просто заголовок', description: 'Простое описание' });
  eq('/apos — апострофы', (await md(ALLOW + '/apos')).body.data, { title: "It's a 'test' site", description: 'Say "hi" here' });
  eq('/entities — &#NNN; и &#xHH;', (await md(ALLOW + '/entities')).body.data.title, "A & B Пя 'q' <b>");
  eq('/cp1251 — windows-1251 из заголовка', (await md(ALLOW + '/cp1251')).body.data.title, 'Привет мир');
  eq('/meta-charset — кодировка из <meta>', (await md(ALLOW + '/meta-charset')).body.data.title, 'Привет');
  const rok = await md(ALLOW + '/redir-ok');
  eq('/redir-ok — 200 и данные', [rok.status, rok.body.data.title], [200, 'Хороший сайт']);
  const rin = await md(ALLOW + '/redir-internal');
  check('/redir-internal — без данных', rin.status === 200 && rin.body.data && !rin.body.data.title, JSON.stringify(rin.body));
  eq('/redir-internal — hitSrv не получил ни одного запроса', hitCount, 0);
  let t0 = Date.now();
  const loop = await md(ALLOW + '/redir-loop');
  check('/redir-loop — не виснет и без данных', Date.now() - t0 < 5000 && loop.body && loop.body.data && !loop.body.data.title);
  eq('/big — title найден в начале', (await md(ALLOW + '/big')).body.data.title, 'Big page');
  const js = await md(ALLOW + '/json');
  check('/json — без данных', !(js.body && js.body.data && js.body.data.title), JSON.stringify(js.body));
  t0 = Date.now();
  const slow = await md(ALLOW + '/slow');
  check('/slow — укладывается в дедлайн и отдаёт title', Date.now() - t0 < 4000 && slow.body.data && slow.body.data.title === 'Slow', (Date.now() - t0) + 'мс ' + JSON.stringify(slow.body));

  console.log('\n17b. Юнит-проверки netguard');
  for (const ip of ['127.0.0.1', '10.1.2.3', '172.31.0.1', '192.168.0.1', '169.254.1.1', '100.127.0.1', '0.0.0.0', '224.0.0.1', '::1', '::', '::ffff:7f00:1', '::ffff:10.0.0.1', 'fc00::1', 'fd12::1', 'fe80::1', '64:ff9b::7f00:1', 'ff02::1']) check('isPrivateIp(' + ip + ')', netguard.isPrivateIp(ip));
  for (const ip of ['8.8.8.8', '1.1.1.1', '172.32.0.1', '100.128.0.1', '2606:4700:4700::1111', '::ffff:8.8.8.8']) check('публичный ' + ip, !netguard.isPrivateIp(ip));
  for (const h of ['localhost', 'LOCALHOST.', 'x.localhost', 'printer.local', 'db.internal', 'intranet', '[::1]']) check('isPrivateHost(' + h + ')', netguard.isPrivateHost(h));
  for (const h of ['example.com', '10.example.com', 'localhost.example.com', 'xn--80ak6aa92e.com']) check('публичное имя ' + h, !netguard.isPrivateHost(h));

  console.log('\n17c. Лимит частоты (отдельный пользователь)');
  const rater = client();
  await rater('POST', '/api/auth/register', { username: 'rater1', password: 'verysecret3' });
  let got429 = null;
  for (let i = 0; i < 30 && !got429; i++) {
    const r = await rater('GET', '/api/metadata?url=' + encodeURIComponent(ALLOW + '/ok?i=' + i));
    if (r.status === 429) got429 = r;
  }
  check('после ~20 запросов в минуту — 429', !!got429);
  check('429 содержит Retry-After', !!(got429 && Number(got429.headers.get('retry-after')) > 0));

  console.log('\n18. Безопасность (находки аудита)');
  // «Сырой» HTTP: fetch нормализует путь и не даёт подменить Host
  const raw = (line, host) => new Promise((resolve) => {
    const s = require('net').connect(PORT, '127.0.0.1', () => s.write(line + '\r\nHost: ' + (host || '127.0.0.1:' + PORT) + '\r\nConnection: close\r\n\r\n'));
    let buf = ''; s.on('data', (d) => { buf += d; }); s.on('end', () => resolve(+(buf.split(' ')[1] || 0))); s.on('error', () => resolve(0));
  });
  for (const p of ['/server.js::$DATA', '/auth.js%3a%3a$DATA', '/server.js.', '/server.js%20', '/README.md::$DATA']) check('статика ' + p + ' не отдаётся', (await raw('GET ' + p + ' HTTP/1.1')) !== 200);
  eq('чужое имя в Host (DNS rebinding) — 421', await raw('GET /api/plans HTTP/1.1', 'evil.example:' + PORT), 421);
  eq('Host localhost — пускаем', await raw('GET /api/plans HTTP/1.1', 'localhost:' + PORT), 200);
  eq('Host *.local — пускаем', await raw('GET /api/plans HTTP/1.1', 'mypc.local:' + PORT), 200);
  const page = await fetch(BASE + '/');
  eq('X-Frame-Options: DENY', page.headers.get('x-frame-options'), 'DENY');
  check('CSP запрещает фреймы и чужие скрипты', /frame-ancestors 'none'/.test(page.headers.get('content-security-policy') || '') && /script-src 'self'/.test(page.headers.get('content-security-policy') || ''));
  check('health не раскрывает путь к данным', !('storage' in ((await anon('GET', '/api/health')).body || {})));

  fs.writeFileSync(path.join(dataDir, '__global_resources.json'), JSON.stringify([{ title: 'legacy-secret' }]));
  fs.writeFileSync(path.join(dataDir, 'p-ghost-x_resources.json'), JSON.stringify([{ title: 'ghost-secret' }]));
  const sec1 = client(), sec2 = client(), sec3 = client();
  await sec1('POST', '/api/auth/register', { username: 'sec1', password: 'verysecret4' });
  const s2 = await sec2('POST', '/api/auth/register', { username: 'sec2', password: 'verysecret5' });
  const s3 = await sec3('POST', '/api/auth/register', { username: 'sec3', password: 'verysecret6' });
  eq('служебный __global недоступен', (await sec1('GET', '/api/load/__global/resources')).status, 400);
  eq('/api/list/_ недоступен', (await sec1('GET', '/api/list/_')).status, 400);
  eq('профиль без владельца (пришёл через git) не читается', (await sec1('GET', '/api/load/p-ghost-x/resources')).status, 404);
  eq('… и не регистр-обходом', (await sec1('GET', '/api/load/P-GHOST-X/resources')).status, 404);
  eq('… и не занимается', (await sec1('POST', '/api/save/p-ghost-x/theme', { data: 'x' })).status, 404);
  const ghost = await admin('GET', '/api/load/p-ghost-x/resources');
  check('админ видит профиль без владельца', ghost.status === 200 && JSON.stringify(ghost.body).includes('ghost-secret'));
  await admin('POST', '/api/save/my_sec/resources', { data: [{ title: 'dot-secret', url: 'https://d.example' }] });
  eq('«my.sec» не читает файл профиля «my_sec»', (await sec1('GET', '/api/load/my.sec/resources')).status, 400);
  eq('чужой личный id p<id> не занять', (await sec1('POST', '/api/save/p' + s2.body.user.id + '/theme', { data: 'x' })).status, 403);
  eq('свой личный id p<id> — можно', (await sec2('POST', '/api/save/p' + s2.body.user.id + '/theme', { data: 'x' })).status, 200);
  eq('быстрые ссылки: mailto:/tg: принимаются', (await sec2('POST', '/api/save/p' + s2.body.user.id + '/links', { data: [['Почта', 'mailto:a@b.example', '●'], ['TG', 'tg://resolve?domain=x', '●']] })).status, 200);
  eq('быстрые ссылки: javascript: отклоняется', (await sec2('POST', '/api/save/p' + s2.body.user.id + '/links', { data: [['x', 'javascript:alert(1)', '●']] })).status, 400);
  await admin('PATCH', '/api/admin/users/' + s3.body.user.id, { plan: 'pro' });
  eq('PRO не-админ не запускает git-синхронизацию', (await sec3('POST', '/api/sync')).status, 403);
  eq('PRO не-админ не делает reset через resolve', (await sec3('POST', '/api/sync/resolve', { strategy: 'remote' })).status, 403);
  eq('PRO не-админ не видит статус git', (await sec3('GET', '/api/sync/status')).status, 403);
  const ulist = (await admin('GET', '/api/admin/users')).body.users;
  const admins = ulist.filter((u) => u.isAdmin && !u.disabled);
  if (admins.length === 1) {
    eq('единственного админа нельзя понизить', (await admin('PATCH', '/api/admin/users/' + admins[0].id, { role: 'user' })).status, 400);
    eq('… и отключить', (await admin('PATCH', '/api/admin/users/' + admins[0].id, { disabled: true })).status, 400);
  }
  const tRe = Date.now(); netguard.metaFrom(' <meta'.repeat(43000)); netguard.metaFrom('<!--'.repeat(65000)); netguard.metaFrom('<title'.repeat(40000));
  check('metaFrom на злом HTML быстрее 1 с (ReDoS)', Date.now() - tRe < 1000, (Date.now() - tRe) + ' мс');
  for (const ip of ['::ffff:0:7f00:1', '100::1']) check('приватный ' + ip, netguard.isPrivateIp(ip));

  cleanup();

  console.log('\n' + '='.repeat(50));
  if (failures.length) {
    console.log('Провалено ' + failures.length + ' из ' + (passed + failures.length) + ':');
    failures.forEach((f) => console.log('  - ' + f));
    console.log('\nЖурнал сервера:\n' + serverLog.join(''));
    process.exit(1);
  }
  console.log('Все ' + passed + ' проверок пройдены.');
  process.exit(0);
})();
