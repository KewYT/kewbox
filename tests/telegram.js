// Telegram-бот против настоящего сервера и поддельного Telegram API. Запуск: node tests/telegram.js
const { spawn } = require('child_process');
const fs = require('fs');
const http = require('http');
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
const PORT = 39125, FAKE = 39126;
const BASE = 'http://127.0.0.1:' + PORT;
const TOKEN = '123456789:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const post = (url, body, cookie) => fetch(BASE + url, { method: 'POST', headers: Object.assign({ 'Content-Type': 'application/json' }, cookie ? { Cookie: cookie } : {}), body: JSON.stringify(body) });

// ---------- поддельный Telegram ----------
const queue = [];          // обновления для бота
const sent = [];           // что бот отправил: { chat, text }
let updateId = 100;
const fake = http.createServer((req, res) => {
  let raw = '';
  req.on('data', (c) => { raw += c; });
  req.on('end', async () => {
    const m = /^\/bot([^/]+)\/(\w+)$/.exec(req.url);
    const send = (obj) => { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(obj)); };
    if (!m || m[1] !== TOKEN) return send({ ok: false, error_code: 401, description: 'Unauthorized' });
    const body = raw ? JSON.parse(raw) : {};
    if (m[2] === 'getMe') return send({ ok: true, result: { username: 'kewbox_test_bot' } });
    if (m[2] === 'sendMessage') { sent.push({ chat: String(body.chat_id), text: body.text }); return send({ ok: true, result: {} }); }
    if (m[2] === 'getUpdates') {
      for (let i = 0; i < 20 && !queue.length; i++) await wait(50);
      const out = queue.splice(0).filter((u) => u.update_id >= (body.offset || 0));
      return send({ ok: true, result: out });
    }
    send({ ok: false, error_code: 404, description: 'no method' });
  });
});
function say(chatId, text, type, extra) {
  queue.push({ update_id: ++updateId, message: { ...(extra || {}), text, chat: { id: chatId, type: type || 'private' }, from: { id: chatId, first_name: 'Тест', username: 'tester', is_bot: false } } });
}
async function reply(chatId, text, type, extra) {
  const before = sent.length;
  say(chatId, text, type, extra);
  for (let i = 0; i < 80 && sent.length === before; i++) await wait(50);
  return sent.length > before ? sent[sent.length - 1].text : null;
}

(async function main() {
  console.log('\nTelegram-бот');
  await new Promise((r) => fake.listen(FAKE, '127.0.0.1', r));
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kewbox-tg-'));
  const child = spawn(process.execPath, ['server.js'], {
    cwd: ROOT, stdio: 'ignore',
    env: Object.assign({}, process.env, {
      KEWBOX_CONSENT_OPTIONAL: '1', KEWBOX_DATA_DIR: path.join(tmp, 'data'), KEWBOX_BACKUP_DIR: path.join(tmp, 'backups'), PORT: String(PORT), HOST: '127.0.0.1',
      KEWBOX_SMTP_USER: '', KEWBOX_MAIL_OUTBOX: '', KEWBOX_META_TOTAL_MS: '1500',
      KEWBOX_TELEGRAM_TOKEN: TOKEN, KEWBOX_TELEGRAM_API: 'http://127.0.0.1:' + FAKE,
    }),
  });
  let up = false;
  for (let i = 0; i < 60 && !up; i++) { try { up = (await fetch(BASE + '/api/health')).ok; } catch (e) { await wait(250); } }
  check('сервер запустился', up);

  const reg = await post('/api/auth/register', { username: 'owner', password: 'verysecret7' });
  const cookie = (reg.headers.getSetCookie()[0] || '').split(';')[0];
  let st = {};
  for (let i = 0; i < 40 && !st.enabled; i++) { st = await (await fetch(BASE + '/api/account/telegram', { headers: { Cookie: cookie } })).json(); if (!st.enabled) await wait(100); }
  check('бот запущен, имя известно', st.enabled === true && st.bot === 'kewbox_test_bot' && st.chats.length === 0);
  check('без входа статус недоступен', (await fetch(BASE + '/api/account/telegram')).status === 401);

  const bad = await post('/api/account/telegram/code', { password: 'wrongwrong' }, cookie);
  check('код по неверному паролю не выдаётся', bad.status === 400);
  const good = await (await post('/api/account/telegram/code', { password: 'verysecret7' }, cookie)).json();
  check('код выдаётся по паролю', /^[A-Z2-9]{8}$/.test(good.code || ''), JSON.stringify(good));

  check('непривязанный чат: подсказка, ссылка не сохраняется', /не подключён/.test(await reply(222, 'https://example.com/x') || ''));
  const wrong = await reply(222, 'ZZZZZZZZ');
  check('неверный код отклоняется', /не подошёл/.test(wrong || ''), wrong);

  const ok = await reply(111, '/start ' + good.code);
  check('код привязывает чат', /подключён к аккаунту owner/.test(ok || ''), ok);
  check('код одноразовый', /не подошёл/.test(await reply(333, good.code) || ''));
  st = await (await fetch(BASE + '/api/account/telegram', { headers: { Cookie: cookie } })).json();
  check('привязанный чат виден в статусе', st.chats.length === 1);

  check('группы бот игнорирует', (await reply(-555, 'https://example.com/group', 'group')) === null);

  const saved = await reply(111, 'Смотри https://example.com/tg-page #статьи #Прочитать интересная заметка');
  check('ссылка сохраняется', /^Сохранено: /.test(saved || ''), saved);
  const dup = await reply(111, 'https://www.example.com/tg-page/');
  check('повтор определяется', /^Уже в коллекции/.test(dup || ''), dup);

  const me = await (await fetch(BASE + '/api/v1/me', { headers: { Cookie: cookie } })).json().catch(() => ({}));
  const profiles = await (async () => {
    const t = (await (await post('/api/account/tokens', { name: 'chk', password: 'verysecret7', scopes: ['read'] }, cookie)).json()).token;
    return { token: t, me: await (await fetch(BASE + '/api/v1/me', { headers: { Authorization: 'Bearer ' + t } })).json() };
  })();
  const stored = await (await fetch(BASE + '/api/load/' + profiles.me.defaultProfile + '/resources', { headers: { Cookie: cookie } })).json();
  const r = (stored.data || [])[0] || {};
  check('в коллекции одна запись: категория, теги, описание', stored.data.length === 1 && r.cat === 'telegram' && r.tags.join() === 'статьи,прочитать' && r.desc === 'Смотри интересная заметка', JSON.stringify(r));

  const noTag = await reply(111, 'http://example.org/another');
  check('без тегов ставится тег «из telegram»', /^Сохранено/.test(noTag || ''));
  const stored2 = await (await fetch(BASE + '/api/load/' + profiles.me.defaultProfile + '/resources', { headers: { Cookie: cookie } })).json();
  check('тег по умолчанию', stored2.data.some((x) => x.url.includes('example.org') && x.tags.join() === 'из telegram'));

  check('опасная схема не сохраняется', /Не нашёл ссылку/.test(await reply(111, 'javascript:alert(1) file:///etc/passwd') || ''));
  const list = await reply(111, '/list');
  check('/list показывает последние', /example\.org/.test(list || '') && /tg-page/.test(list || ''), list);
  const found = await reply(111, '/find статьи');
  check('/find ищет по тегам', /tg-page/.test(found || '') && !/example\.org/.test(found || ''), found);
  check('/find без слова — подсказка', /\/find слово/.test(await reply(111, '/find') || ''));

  // своё название и описание: «Название | описание»
  const own = await reply(111, 'https://example.com/titled Моё название | Моё описание #x');
  check('название и описание из сообщения', /Моё название/.test(own || ''), own);
  const st1 = await (await fetch(BASE + '/api/load/' + profiles.me.defaultProfile + '/resources', { headers: { Cookie: cookie } })).json();
  const t1 = st1.data.find((x) => x.url.includes('/titled')) || {};
  check('название и описание сохранены', t1.title === 'Моё название' && t1.desc === 'Моё описание' && t1.tags.join() === 'x', JSON.stringify(t1));

  await reply(111, ['https://example.com/lines', 'Название со строки', 'Описание со строки'].join(String.fromCharCode(10)));
  const stL = await (await fetch(BASE + '/api/load/' + profiles.me.defaultProfile + '/resources', { headers: { Cookie: cookie } })).json();
  const tL = stL.data.find((x) => x.url.includes('/lines')) || {};
  check('многострочное: строка 2 — название, остальное — описание', tL.title === 'Название со строки' && tL.desc === 'Описание со строки', JSON.stringify(tL));

  // выбор профиля
  const pid = profiles.me.defaultProfile;
  await post('/api/save/g' + pid.slice(1) + '/profiles', { data: [{ id: pid, name: 'Моя коллекция' }, { id: 'work', name: 'Работа' }] }, cookie);
  const stP = await (await fetch(BASE + '/api/account/telegram', { headers: { Cookie: cookie } })).json();
  check('в окне бота виден список профилей', stP.profiles.length === 2 && stP.profile === pid, JSON.stringify(stP.profiles));
  const pl = await reply(111, '/profile');
  check('/profile показывает список', /1. Моя коллекция ✓/.test(pl || '') && /2. Работа/.test(pl || ''), pl);
  check('/profile с неверным номером', /Нет такого профиля/.test(await reply(111, '/profile 9') || ''));
  check('/profile 2 выбирает', /Работа/.test(await reply(111, '/profile 2') || ''));
  await reply(111, 'https://example.com/for-work');
  const work = await (await fetch(BASE + '/api/load/work/resources', { headers: { Cookie: cookie } })).json();
  check('ссылка легла в выбранный профиль', (work.data || []).length === 1 && work.data[0].url.includes('for-work'));
  check('/list читает выбранный профиль', /for-work/.test(await reply(111, '/list') || '') && !/example.org/.test(await reply(111, '/list') || ''));
  const sel = await post('/api/account/telegram/profile', { profile: pid }, cookie);
  check('профиль меняется из окна', sel.status === 200 && /Моя коллекция/.test(await reply(111, '/profile') || ''));
  const badSel = await post('/api/account/telegram/profile', { profile: 'p000000000000' }, cookie);
  check('чужой профиль выбрать нельзя', badSel.status === 400);

  // разбор адресов: скобки в адресе, пунктуация, больше трёх ссылок
  const tg = require('../telegram.js');
  check('скобки в адресе сохраняются', tg.extractUrls('https://en.wikipedia.org/wiki/Foo_(bar)')[0] === 'https://en.wikipedia.org/wiki/Foo_(bar)');
  check('непарная скобка и точка отрезаются', tg.extractUrls('(см. https://x.example/a).')[0] === 'https://x.example/a');
  check('все ссылки находятся, лимит — при сохранении', tg.extractUrls('https://a.example/ https://b.example/ https://c.example/ https://d.example/').length === 4);

  // ссылка-гиперссылка из пересланного поста: адреса нет в тексте, он в entities
  const tl = await reply(111, 'Читать статью', undefined, { entities: [{ type: 'text_link', offset: 0, length: 13, url: 'https://hidden.example/article' }] });
  check('ссылка-гиперссылка (text_link) сохраняется', /Сохранено/.test(tl || ''), tl);

  // перебор кодов
  let last = '';
  for (let i = 0; i < 6; i++) last = await reply(444, 'ABCDEFGH') || '';
  check('после 5 неверных кодов чат блокируется', /Слишком много/.test(last), last);

  check('/unlink отключает чат', /отключён/.test(await reply(111, '/unlink') || ''));
  check('после отключения ссылки не принимаются', /не подключён/.test(await reply(111, 'https://example.com/after') || ''));
  const stored3 = await (await fetch(BASE + '/api/load/' + profiles.me.defaultProfile + '/resources', { headers: { Cookie: cookie } })).json();
  check('после отключения ничего не добавилось', stored3.data.length === 5);

  // сброс пароля/удаление отвязывают чаты: проверяем отключение из браузера
  const code2 = await (await post('/api/account/telegram/code', { password: 'verysecret7' }, cookie)).json();
  await reply(112, code2.code);
  const del = await fetch(BASE + '/api/account/telegram', { method: 'DELETE', headers: { Cookie: cookie } });
  check('отключение из браузера', del.status === 200 && /не подключён/.test(await reply(112, 'https://example.com/x2') || ''));

  child.kill(); fake.close();
  setTimeout(() => {
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (e) {}
    console.log('\n' + '='.repeat(50));
    if (failures.length) { console.log('Не прошло: ' + failures.length); failures.forEach((f) => console.log(' - ' + f)); process.exit(1); }
    console.log('Все ' + passed + ' проверок пройдены.');
    process.exit(0);
  }, 600);
})().catch((e) => { console.error(e); process.exit(1); });
