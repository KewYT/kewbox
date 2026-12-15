// Проверка бэкапа сервера: копия в отдельную папку с kewbox.db -> restore.js -> новый сервер на восстановленных данных.
// Запуск: node tests/restore.js
const { spawn, spawnSync } = require('child_process');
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

function startServer(dataDir, backupDir, port) {
  const child = spawn(process.execPath, ['server.js'], {
    cwd: ROOT, stdio: 'ignore',
    env: Object.assign({}, process.env, { KEWBOX_CONSENT_OPTIONAL: '1', KEWBOX_DATA_DIR: dataDir, KEWBOX_BACKUP_DIR: backupDir, PORT: String(port), HOST: '127.0.0.1', KEWBOX_REGISTER_PER_HOUR: '1000' }),
  });
  return child;
}
function api(port) {
  let cookie = '';
  return async (method, url, body) => {
    const res = await fetch('http://127.0.0.1:' + port + url, {
      method,
      headers: Object.assign({ 'Content-Type': 'application/json' }, cookie ? { Cookie: cookie } : {}),
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    for (const c of (res.headers.getSetCookie ? res.headers.getSetCookie() : [])) {
      const pair = c.split(';')[0];
      if (pair.startsWith('kewbox_sid=')) cookie = pair;
    }
    let json = null; try { json = await res.json(); } catch (e) {}
    return { status: res.status, body: json };
  };
}
async function waitUp(port) {
  for (let i = 0; i < 60; i++) {
    try { if ((await fetch('http://127.0.0.1:' + port + '/api/health')).ok) return true; } catch (e) {}
    await new Promise((r) => setTimeout(r, 250));
  }
  return false;
}
const stop = (c) => new Promise((r) => { c.once('exit', r); c.kill(); setTimeout(r, 3000); });

(async function main() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kewbox-rst-'));
  const dataA = path.join(tmp, 'dataA'), dataB = path.join(tmp, 'dataB'), backups = path.join(tmp, 'backups');
  fs.mkdirSync(dataA);
  console.log('\nБэкап сервера и восстановление');

  const A = startServer(dataA, backups, 39119);
  check('сервер A запустился', await waitUp(39119));
  const a = api(39119);
  const reg = await a('POST', '/api/auth/register', { username: 'owner', password: 'verysecret7' });
  const uid = reg.body.user.id;
  await a('POST', '/api/save/p' + uid + '/resources', { data: [{ id: 'r1', title: 'Сохранить', url: 'https://keep.example' }] });
  const run = await a('POST', '/api/backup/run');
  check('копия создана', run.status === 200 && run.body.success, JSON.stringify(run.body));
  check('копия в отдельную папку сделана', !!run.body.ext && !run.body.extError, JSON.stringify(run.body));
  const copyDir = path.join(backups, run.body.ext || 'нет');
  check('в копии есть kewbox.db', fs.existsSync(path.join(copyDir, 'kewbox.db')));
  check('в копии есть данные пользователя', fs.existsSync(path.join(copyDir, 'p' + uid + '_resources.json')));
  const st = await a('GET', '/api/backup/status');
  check('статус показывает папку и число копий', st.body.extCount === 1 && !!st.body.extDir, JSON.stringify(st.body));
  await stop(A);

  const noArg = spawnSync(process.execPath, ['restore.js'], { cwd: ROOT, encoding: 'utf8' });
  check('restore.js без аргументов не работает молча', noArg.status !== 0);
  const bad = spawnSync(process.execPath, ['restore.js', tmp, '--to', dataB], { cwd: ROOT, encoding: 'utf8' });
  check('restore.js отказывается от папки без kewbox.db', bad.status !== 0);

  const rs = spawnSync(process.execPath, ['restore.js', copyDir, '--to', dataB], { cwd: ROOT, encoding: 'utf8' });
  check('restore.js отработал', rs.status === 0, rs.stdout + rs.stderr);
  const again = spawnSync(process.execPath, ['restore.js', copyDir, '--to', dataB], { cwd: ROOT, encoding: 'utf8' });
  check('поверх существующих данных без --yes не пишет', again.status !== 0);
  const forced = spawnSync(process.execPath, ['restore.js', copyDir, '--to', dataB, '--yes'], { cwd: ROOT, encoding: 'utf8' });
  check('с --yes прежнее уезжает в _before-restore', forced.status === 0 && fs.readdirSync(dataB).some((f) => f.startsWith('_before-restore-')), forced.stdout + forced.stderr);

  const B = startServer(dataB, path.join(tmp, 'backups2'), 39120);
  check('сервер B на восстановленных данных запустился', await waitUp(39120));
  const b = api(39120);
  const login = await b('POST', '/api/auth/login', { username: 'owner', password: 'verysecret7' });
  check('вход со старым паролем работает', login.status === 200 && login.body.user.isAdmin === true, JSON.stringify(login.body));
  const res = await b('GET', '/api/load/p' + uid + '/resources');
  check('данные на месте', (res.body.data || []).length === 1 && res.body.data[0].title === 'Сохранить', JSON.stringify(res.body));
  await stop(B);

  fs.rmSync(tmp, { recursive: true, force: true });
  console.log('\n' + '='.repeat(50));
  if (failures.length) { console.log('Не прошло: ' + failures.length); failures.forEach((f) => console.log(' - ' + f)); process.exit(1); }
  console.log('Все ' + passed + ' проверок пройдены.');
})().catch((e) => { console.error(e); process.exit(1); });
