// Проверка переноса данных первого аккаунта на настоящем наборе файлов.
// Папка data/ копируется во временную — originals не трогаются.
// Запуск: node tests/migration.js

const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const SRC_DATA = path.join(ROOT, 'data');
const PORT = 39118;
const BASE = 'http://127.0.0.1:' + PORT;

let passed = 0;
const failures = [];
function check(name, ok, detail) {
  if (ok) { passed++; console.log('  ok  ' + name); return; }
  failures.push(name + (detail ? ' — ' + detail : ''));
  console.log('  FAIL ' + name + (detail ? ' — ' + detail : ''));
}

(async function main() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kewbox-mig-'));
  const dataDir = path.join(tmp, 'data');
  fs.cpSync(SRC_DATA, dataDir, { recursive: true });
  // Боевая data/ уже мигрирована и содержит аккаунты. Возвращаем копию в состояние «до первого входа»:
  // убираем базу и личные файлы g<id>_*, а файлы из _backup-* возвращаем в корень (только в копии).
  for (const f of fs.readdirSync(dataDir)) {
    if (/^kewbox\.db/.test(f) || /^g[0-9a-f]{12}_/.test(f)) fs.rmSync(path.join(dataDir, f), { force: true });
  }
  for (const b of fs.readdirSync(dataDir).filter((f) => f.startsWith('_backup-'))) {
    for (const f of fs.readdirSync(path.join(dataDir, b))) fs.copyFileSync(path.join(dataDir, b, f), path.join(dataDir, f));
    fs.rmSync(path.join(dataDir, b), { recursive: true, force: true });
  }
  const globalsBefore = fs.readdirSync(dataDir).filter((f) => f.startsWith('__global_'));
  const profilesBefore = JSON.parse(fs.readFileSync(path.join(dataDir, '__global_profiles.json'), 'utf8'));
  const resourcesBefore = fs.existsSync(path.join(dataDir, 'kew_resources.json'))
    ? JSON.parse(fs.readFileSync(path.join(dataDir, 'kew_resources.json'), 'utf8')) : null;
  const themeBefore = JSON.parse(fs.readFileSync(path.join(dataDir, '__global_theme-style.json'), 'utf8'));

  const child = spawn(process.execPath, ['server.js'], {
    cwd: ROOT,
    env: Object.assign({}, process.env, { KEWBOX_CONSENT_OPTIONAL: '1', KEWBOX_DATA_DIR: dataDir, PORT: String(PORT), HOST: '127.0.0.1', KEWBOX_REGISTER_PER_HOUR: '1000' }),
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const log = [];
  child.stdout.on('data', (d) => log.push(String(d)));
  child.stderr.on('data', (d) => log.push(String(d)));
  const cleanup = () => { try { child.kill(); } catch (e) {} };
  process.on('exit', cleanup);

  let up = false;
  for (let i = 0; i < 60 && !up; i++) {
    try { up = (await fetch(BASE + '/api/health')).ok; } catch (e) {}
    if (!up) await new Promise((r) => setTimeout(r, 250));
  }
  if (!up) { console.error('Сервер не поднялся:\n' + log.join('')); cleanup(); process.exit(1); }

  let cookie = '';
  async function req(method, url, body) {
    const res = await fetch(BASE + url, {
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
  }

  console.log('\nПеренос прежних данных на реальном наборе файлов');
  console.log('  __global_ файлов до переноса: ' + globalsBefore.length +
    ', профилей: ' + profilesBefore.length +
    ', тема: ' + themeBefore + '\n');

  const reg = await req('POST', '/api/auth/register', { username: 'kewne', password: 'verysecret1' });
  check('регистрация прошла', reg.status === 200, JSON.stringify(reg.body));
  check('первый аккаунт — администратор', reg.body.user.isAdmin === true);
  check('первый аккаунт — PRO', reg.body.user.isPro === true);

  const uid = reg.body.user.id;
  const after = fs.readdirSync(dataDir);
  const globalsAfter = after.filter((f) => f.startsWith('__global_'));
  check('старые __global_ файлы остались на месте', globalsAfter.length === globalsBefore.length,
    globalsBefore.length + ' -> ' + globalsAfter.length);
  const migrated = after.filter((f) => f.startsWith('g' + uid + '_'));
  check('настройки перенесены в личное пространство', migrated.length > 0, JSON.stringify(migrated.slice(0, 4)));
  check('тема оформления сохранилась',
    fs.existsSync(path.join(dataDir, 'g' + uid + '_theme-style.json')),
    'ожидался g' + uid + '_theme-style.json');

  const list = await req('GET', '/api/load/g' + uid + '/profiles');
  const ids = (list.body.data || []).map((p) => p.id);
  check('профиль kew остался в списке', ids.includes('kew'), JSON.stringify(ids));
  check('общий профиль добавлен', ids.includes('shared'), JSON.stringify(ids));
  check('профилей не больше, чем было', ids.filter((i) => i !== 'shared').length === profilesBefore.length,
    JSON.stringify(ids));

  const res = await req('GET', '/api/load/kew/resources');
  check('прежние ресурсы читаются на месте', JSON.stringify(res.body.data) === JSON.stringify(resourcesBefore),
    JSON.stringify((res.body || {}).data).slice(0, 80));

  const theme = await req('GET', '/api/load/g' + uid + '/theme-style');
  check('выбранная тема та же', JSON.stringify(theme.body.data) === JSON.stringify(themeBefore),
    JSON.stringify((theme.body || {}).data));

  const backupDir = after.find((f) => f.startsWith('_backup-'));
  check('резервная копия создана', !!backupDir, JSON.stringify(after.filter((f) => f.startsWith('_backup'))));
  if (backupDir) {
    const backed = fs.readdirSync(path.join(dataDir, backupDir));
    check('в копии есть прежние файлы', backed.length > 0, JSON.stringify(backed.slice(0, 4)));
  }

  // Второй запуск не должен ничего ломать: аккаунт заводим после переноса.
  const second = await req('POST', '/api/auth/register', { username: 'drug', password: 'verysecret2' });
  check('второй пользователь — FREE', second.body.user.plan === 'free');
  const globalsFinal = fs.readdirSync(dataDir).filter((f) => f.startsWith('__global_'));
  check('перенос не повторяется', globalsFinal.length === globalsBefore.length,
    globalsBefore.length + ' -> ' + globalsFinal.length);

  cleanup();
  console.log('\n' + '='.repeat(50));
  if (failures.length) {
    console.log('Провалено ' + failures.length + ':');
    failures.forEach((f) => console.log('  - ' + f));
    console.log('\nЖурнал сервера:\n' + log.join(''));
    process.exit(1);
  }
  console.log('Все ' + passed + ' проверок пройдены.');
  console.log('Временная копия: ' + tmp);
  process.exit(0);
})();