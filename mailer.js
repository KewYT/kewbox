// Отправка писем (сброс пароля). Gmail SMTP: нужен «пароль приложения», а не обычный пароль от почты.
// Включается, когда заданы KEWBOX_SMTP_USER и KEWBOX_SMTP_PASS. Без них восстановление пароля выключено, всё остальное работает.
//   KEWBOX_SMTP_HOST (smtp.gmail.com), KEWBOX_SMTP_PORT (465), KEWBOX_SMTP_FROM (по умолчанию = пользователь)
//   KEWBOX_MAIL_OUTBOX — папка: письма не отправляются, а пишутся туда файлами (для тестов и отладки).
const fs = require('fs');
const path = require('path');

function createMailer(env = process.env) {
  const user = String(env.KEWBOX_SMTP_USER || '').trim();
  const pass = String(env.KEWBOX_SMTP_PASS || '').replace(/\s+/g, ''); // Google показывает пароль приложения с пробелами
  const outbox = String(env.KEWBOX_MAIL_OUTBOX || '').trim();
  const enabled = !!(outbox || (user && pass));
  const from = String(env.KEWBOX_SMTP_FROM || '').trim() || (user ? 'Kewbox <' + user + '>' : 'Kewbox <kewbox@localhost>');
  let transport = null;

  async function send({ to, subject, text }) {
    if (!enabled) throw new Error('mail disabled');
    if (outbox) {
      fs.mkdirSync(outbox, { recursive: true });
      const f = path.join(outbox, Date.now() + '-' + Math.random().toString(36).slice(2, 8) + '.json');
      fs.writeFileSync(f, JSON.stringify({ to, subject, text }, null, 2));
      return;
    }
    if (!transport) {
      const port = Number(env.KEWBOX_SMTP_PORT) || 465;
      transport = require('nodemailer').createTransport({
        host: env.KEWBOX_SMTP_HOST || 'smtp.gmail.com', port, secure: port === 465,
        auth: { user, pass }, connectionTimeout: 10000, greetingTimeout: 10000, socketTimeout: 15000,
      });
    }
    await transport.sendMail({ from, to, subject, text });
  }
  return { enabled, send };
}

module.exports = { createMailer };
