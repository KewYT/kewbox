import { getConfig, setConfig, normServer, whoAmI } from './api.js';

const $ = (id) => document.getElementById(id);
const msg = (text, kind) => { $('msg').textContent = text; $('msg').className = 'msg' + (kind ? ' ' + kind : ''); };

$('showToken').addEventListener('click', (e) => {
  e.preventDefault();
  const t = $('token');
  t.type = t.type === 'password' ? 'text' : 'password';
  e.target.textContent = t.type === 'password' ? 'Показать' : 'Скрыть';
});

getConfig().then((c) => { $('server').value = c.server; $('token').value = c.token; $('tags').value = c.tags; });

$('form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const server = normServer($('server').value);
  const token = $('token').value.trim();
  if (!server) return msg('Адрес сервера выглядит неверно. Пример: http://localhost:3000', 'err');
  if (!/^kbx_[A-Za-z0-9_-]{43}$/.test(token)) return msg('Токен должен начинаться с kbx_ — скопируйте его целиком из Kewbox.', 'err');
  msg('Проверяем…');
  try {
    const me = await whoAmI({ server, token });
    await setConfig({ server, token, tags: $('tags').value.trim() });
    $('server').value = server;
    if (!me.scopes.includes('add')) msg('Подключено как ' + me.user.username + ', но у токена нет права «добавлять ссылки». Создайте другой токен.', 'err');
    else msg('Готово: подключено как ' + me.user.username + ' ✓', 'ok');
  } catch (err) {
    msg(err.message, 'err');
  }
});
