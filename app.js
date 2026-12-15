const $ = (s) => document.querySelector(s);
// crypto.randomUUID есть только на HTTPS и localhost: с телефона по http://192.168.… его нет, и добавление ссылки падало.
function uid() {
  if (window.crypto && typeof crypto.randomUUID === 'function') try { return crypto.randomUUID(); } catch (e) {}
  var b = new Uint8Array(16); crypto.getRandomValues(b); b[6] = (b[6] & 15) | 64; b[8] = (b[8] & 63) | 128;
  var h = Array.from(b, function(x) { return (x + 256).toString(16).slice(1); }).join('');
  return h.slice(0, 8) + '-' + h.slice(8, 12) + '-' + h.slice(12, 16) + '-' + h.slice(16, 20) + '-' + h.slice(20);
}
const categoryGrid = $('#categoryGrid');
const popularGrid = $('#popularGrid');
const quickLinks = $('#quickLinks');
const modal = $('#modalBackdrop');
const modalTemplate = modal.innerHTML;

// ---------- вход и аккаунт ----------
// Сессия проверяется до загрузки данных и синхронно: весь остальной код написан
// синхронно (load() делает sync XHR), и переписывать его ради входа не хочется.
// Если пользователь не вошёл, приложение вообще не запускается — показываем вход.
var meOffline = false;
var me = (function() {
  try {
    var xhr = new XMLHttpRequest();
    xhr.open('GET', '/api/auth/me', false);
    xhr.send(null);
    if (xhr.status >= 200 && xhr.status < 300) {
      var u = (JSON.parse(xhr.responseText) || {}).user || null;
      try { if (u) localStorage.setItem('kewbox:last-me', JSON.stringify(Object.assign({}, u, { email: undefined }))); else localStorage.removeItem('kewbox:last-me'); } catch (e) {}
      return u;
    }
    if (xhr.status && xhr.status < 500) return null;
  } catch (e) {}
  // Нет сети или сервер лежит (502 за прокси) — это не «вышли из аккаунта»: открываем сохранённую в браузере копию.
  try { var last = JSON.parse(localStorage.getItem('kewbox:last-me') || 'null'); if (last && last.id) { meOffline = true; return last; } } catch (e) {}
  return null;
})();
function isPro() { return !!(me && me.isPro); }
function isAdmin() { return !!(me && me.isAdmin); }
// Настройки (темы, профили, синхронизация) у каждого свои: g<id пользователя>_*.
function globalProfileId() { return 'g' + me.id; }
var FREE_LIMITS_FALLBACK = { resources: 50, personalProfiles: 1, themes: 13, designs: 2, boards: 1, customTags: 2, customStatuses: 2, customCategories: 2 };
// Стандартные значения не считаются «своими» (должны совпадать с auth.js).
var BASE_TAGS = ['бесплатно', 'платно', 'открытый код', 'ai', 'дизайн', 'учёба', 'инструмент', 'видео', 'импорт', 'из расширения', 'из telegram'];
var DEFAULT_CAT_SLUGS = ['langs', 'langs-study', 'vpn', 'notes', 'memes', 'boards', 'design', 'productivity', 'web', 'awesome', 'selfhost', 'misc', 'ai', 'video', 'study', 'tools', 'imported', 'telegram'];
// Превысит ли добавление новых своих значений лимит FREE. existing — уже занятые свои значения.
function customLimitHit(kind, existing, added) {
  if (isPro() || isReadonlyProfile()) return false;
  var lim = myLimits()[kind]; if (lim == null) return false;
  var all = existing.slice(), fresh = false;
  added.forEach(function(v) { if (all.indexOf(v) === -1) { all.push(v); fresh = true; } });
  return fresh && all.length > lim;
}
function customLimitMsg(what, kind) { return 'Бесплатно можно добавить до ' + (myLimits()[kind] || 2) + ' своих ' + what + ' — без ограничений в PRO'; }
function myLimits() { return (me && me.limits) || FREE_LIMITS_FALLBACK; }
function escapeHTML(value) { return String(value ?? '').replace(/[&<>"']/g, (c) => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c])); }

// ---------- тарифы: общие строки для экрана входа и окна PRO ----------
// Лимиты приходят с сервера (null = без ограничений); здесь только формулировки.
function ruPlural(n, one, few, many) {
  var m10 = n % 10, m100 = n % 100;
  if (m10 === 1 && m100 !== 11) return one;
  if (m10 >= 2 && m10 <= 4 && (m100 < 10 || m100 >= 20)) return few;
  return many;
}
// Для PRO число тем не выводим: «Все темы» верно при любом их количестве.
function planRows(free, pro) {
  free = free || {}; pro = pro || {};
  var un = function(v) { return v == null; };
  var boards = function(n) { return n + ' ' + ruPlural(n, 'доска', 'доски', 'досок'); };
  var profs = function(n) { return n + ' ' + ruPlural(n, 'личный', 'личных', 'личных'); };
  return [
    ['Каталог и поиск', 'Полный доступ', 'Полный доступ'],
    ['Свои ресурсы и ссылки', un(free.resources) ? 'Без лимита' : 'До ' + free.resources, un(pro.resources) ? 'Без лимита' : 'До ' + pro.resources],
    ['Теги, статусы, категории', 'Базовые', 'Без ограничений'],
    ['Задачи и доска-стикеры', un(free.boards) ? 'Много досок' : boards(free.boards), un(pro.boards) ? 'Много досок' : boards(pro.boards)],
    ['Профили', un(free.personalProfiles) ? 'Несколько' : profs(free.personalProfiles), un(pro.personalProfiles) ? 'Несколько' : profs(pro.personalProfiles)],
    ['Цвета оформления', 'Все цвета', 'Все цвета'],
    ['Дизайн интерфейса', un(free.designs) ? 'Все дизайны' : free.designs + ' ' + ruPlural(free.designs, 'дизайн', 'дизайна', 'дизайнов'), 'Все дизайны'],
    ['Статистика', 'Базовая', 'Полная, с графиками'],
    ['Бэкап', 'Ручной JSON-экспорт', 'Личные копии на сервере и восстановление'],
  ];
}
function planRowsHTML(rows) {
  return rows.map(function(r) {
    return '<tr><th scope="row">' + escapeHTML(r[0]) + '</th><td class="plan-free">' + escapeHTML(r[1]) + '</td><td class="plan-pro">' + escapeHTML(r[2]) + '</td></tr>';
  }).join('');
}
var PLAN_CARD_ROWS = [1, 4, 5, 3];
function planCardHTML(name, col, rows, extras, footer) {
  var items = PLAN_CARD_ROWS.map(function(i) { return rows[i][0] + ': ' + rows[i][col]; }).concat(extras || []);
  return '<article class="plan-card plan-card-' + name.toLowerCase() + '"><h3>' + escapeHTML(name) + '</h3><ul>' +
    items.map(function(t) { return '<li>' + escapeHTML(t) + '</li>'; }).join('') + '</ul>' + footer + '</article>';
}

var CONTACT = { email: 'kewnewkew4@gmail.com', telegram: '' };
function loadContact(cb) {
  fetch('/api/config', { headers: { Accept: 'application/json' } }).then(function(r) { return r.json(); }).then(function(j) {
    if (j && j.contact && /^[^\s?&#<>"]+@[^\s?&#<>"]+$/.test(j.contact.email)) CONTACT = j.contact;
  }).catch(function() {}).then(function() { if (cb) cb(); });
}
function mailtoHref(topic, body) {
  return 'mailto:' + CONTACT.email + '?subject=' + encodeURIComponent('Kewbox: ' + (topic || 'Сообщение')) + (body ? '&body=' + encodeURIComponent(body) : '');
}

function showAuthScreen() {
  document.title = 'Kewbox — вход';
  // Экран входа следует теме системы: темнота ночью не должна слепить до входа.
  document.body.className = 'auth-body' + (window.matchMedia && matchMedia('(prefers-color-scheme: dark)').matches ? ' dark-theme' : '');
  document.body.innerHTML =
    '<div class="auth-hero"><div class="auth-wrap"><div class="auth-card">' +
    '<div class="auth-brand"><span class="auth-logo">◈</span><b>Kewbox</b></div>' +
    '<h1>Вход в Kewbox</h1>' +
    '<p class="auth-sub">Своя коллекция ссылок, закладки и заметки — на любом устройстве.</p>' +
    '<form id="authForm" autocomplete="on">' +
    '<label>Логин<input name="username" required autocomplete="username" autocapitalize="off" spellcheck="false" placeholder="latin_123"></label>' +
    '<label>Пароль<span class="pw-wrap"><input name="password" type="password" required autocomplete="current-password" placeholder="минимум 8 символов"><button type="button" class="pw-eye" id="pwEye" aria-label="Показать пароль" title="Показать пароль">👁</button></span></label>' +
    '<label id="emailLbl" hidden>Почта<input name="email" type="email" autocomplete="email" autocapitalize="off" spellcheck="false" placeholder="для восстановления пароля"></label>' +
    '<div class="pw-hint" id="pwHint" role="status" aria-live="polite" hidden>У вас другая раскладка</div>' +
    '<label class="auth-consent" id="consentLbl" hidden><input type="checkbox" name="consent"><span>Принимаю <a href="/terms" target="_blank" rel="noopener">пользовательское соглашение</a> и даю согласие на обработку персональных данных по <a href="/privacy" target="_blank" rel="noopener">политике конфиденциальности</a></span></label>' +
    '<div class="captcha-box" id="captchaBox" hidden></div>' +
    '<button class="auth-submit" type="submit">Войти →</button>' +
    '<div class="auth-msg" id="authMsg"></div>' +
    '<a href="#" class="auth-plans-link" id="forgotLink" hidden>Забыли пароль?</a>' +
    '</form>' +
    '<div class="auth-sep"><span id="authSepText">нет аккаунта?</span></div>' +
    '<button class="auth-ghost" id="toRegister">Создать бесплатный аккаунт</button>' +
    '<p class="auth-note">Первый зарегистрировавшийся становится администратором. Остальные — обычные пользователи.</p>' +
    '</div>' +
    '<div class="auth-links"><a href="#authPlans" class="auth-plans-link" id="plansLink">Тарифы ↓</a>' +
    '<a href="#" class="auth-plans-link" id="authContact">✉ Написать нам</a></div>' +
    '<div class="auth-links auth-legal"><a href="/terms" target="_blank" rel="noopener">Оферта</a><a href="/privacy" target="_blank" rel="noopener">Конфиденциальность</a></div>' +
    '</div></div><div class="auth-below" id="authPlans"></div>';
  var freeLimits = null;
  var form = document.getElementById('authForm');
  var msg = document.getElementById('authMsg');
  var regBtn = document.getElementById('toRegister');
  var mode = 'login';
  var pwHint = document.getElementById('pwHint');
  function checkPwLayout() { pwHint.hidden = !(mode === 'register' && /[^\x20-\x7E]/.test(form.password.value)); }
  form.password.addEventListener('input', checkPwLayout);
  document.getElementById('pwEye').addEventListener('click', function() {
    var show = form.password.type === 'password';
    form.password.type = show ? 'text' : 'password';
    this.classList.toggle('on', show);
    this.setAttribute('aria-label', show ? 'Скрыть пароль' : 'Показать пароль'); this.title = this.getAttribute('aria-label');
    form.password.focus();
  });
  form.password.addEventListener('change', checkPwLayout);
  loadContact();
  // Капча (Cloudflare Turnstile): только при регистрации и только если включена на сервере; обычно невидима, спрашивает лишь подозрительных.
  var captcha = null, captchaToken = '', captchaWidget = null, mailOn = false;
  var RESET_RE = /^#reset=([a-f0-9]{64})$/;
  var captchaBox = document.getElementById('captchaBox');
  fetch('/api/config', { headers: { Accept: 'application/json' } }).then(function(r) { return r.json(); }).then(function(j) {
    if (j && j.mail) { mailOn = true; setMode(mode); }
    if (j && j.captcha && j.captcha.provider === 'turnstile' && /^[A-Za-z0-9_-]{8,80}$/.test(j.captcha.siteKey)) { captcha = j.captcha; if (mode === 'register') mountCaptcha(); }
  }).catch(function() {});
  function mountCaptcha() {
    if (!captcha || captchaWidget !== null) return;
    captchaBox.hidden = false;
    function render() {
      if (captchaWidget !== null || !window.turnstile) return;
      captchaWidget = window.turnstile.render(captchaBox, {
        sitekey: captcha.siteKey, appearance: 'interaction-only', theme: 'auto', language: 'ru',
        callback: function(t) { captchaToken = t; }, 'expired-callback': function() { captchaToken = ''; }, 'error-callback': function() { captchaToken = ''; }
      });
    }
    if (window.turnstile) return render();
    var s = document.createElement('script');
    s.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
    s.async = true; s.onload = render;
    s.onerror = function() { captchaBox.hidden = true; msg.className = 'auth-msg err'; msg.textContent = 'Не загрузилась проверка «я не робот». Отключите блокировщик или попробуйте позже.'; };
    document.head.appendChild(s);
  }
  function resetCaptcha() { captchaToken = ''; if (captchaWidget !== null && window.turnstile) try { window.turnstile.reset(captchaWidget); } catch (e) {} }
  document.getElementById('authContact').addEventListener('click', function(e) { e.preventDefault(); location.href = mailtoHref('Сообщение'); });
  document.getElementById('plansLink').addEventListener('click', function(e) { e.preventDefault(); document.getElementById('authPlans').scrollIntoView({ behavior: 'smooth' }); });
  function setMode(next) {
    mode = next;
    var title = document.querySelector('.auth-card h1');
    var sub = document.querySelector('.auth-sub');
    var submit = document.querySelector('.auth-submit');
    title.textContent = next === 'login' ? 'Вход в Kewbox' : 'Регистрация';
    sub.textContent = next === 'login'
      ? 'Своя коллекция ссылок, закладки и заметки — на любом устройстве.'
      : (freeLimits && freeLimits.resources != null && freeLimits.themes != null
        ? 'Бесплатно: каталог, поиск, до ' + freeLimits.resources + ' своих ресурсов, ' + freeLimits.themes + ' ' + ruPlural(freeLimits.themes, 'тема', 'темы', 'тем') + ' и локальные данные.'
        : 'Бесплатно: каталог, поиск и локальные данные.');
    submit.textContent = next === 'login' ? 'Войти →' : 'Создать аккаунт →';
    regBtn.textContent = next === 'login' ? 'Создать бесплатный аккаунт' : 'У меня уже есть аккаунт';
    form.password.autocomplete = next === 'login' ? 'current-password' : 'new-password';
    msg.textContent = ''; msg.className = 'auth-msg';
    document.getElementById('authSepText').textContent = next === 'login' ? 'нет аккаунта?' : 'или';
    // блокировка — только для входа: восстановление пароля после неё как раз и нужно
    if (next !== 'login') submit.disabled = false;
    checkPwLayout();
    if (captchaBox) { if (next === 'register') mountCaptcha(); else captchaBox.hidden = true; }
    var forgot = next === 'forgot', reset = next === 'reset';
    document.getElementById('emailLbl').hidden = !(next === 'register' || forgot);
    document.getElementById('consentLbl').hidden = next !== 'register';
    form.consent.required = next === 'register';
    form.email.required = (next === 'register' && mailOn) || forgot;
    form.password.closest('label').hidden = forgot;
    form.password.required = !forgot;
    form.username.closest('label').hidden = forgot || reset;
    form.username.required = !(forgot || reset);
    document.getElementById('forgotLink').hidden = !(mailOn && next === 'login');
    if (forgot) {
      title.textContent = 'Восстановление пароля';
      sub.textContent = 'Укажите почту аккаунта — пришлём ссылку для сброса пароля.';
      submit.textContent = 'Отправить ссылку';
      regBtn.textContent = 'Вернуться ко входу';
    } else if (reset) {
      title.textContent = 'Новый пароль';
      sub.textContent = 'Придумайте новый пароль. Со всех устройств придётся войти заново.';
      submit.textContent = 'Сменить пароль';
      regBtn.textContent = 'Ко входу';
      form.password.autocomplete = 'new-password';
    }
  }
  regBtn.addEventListener('click', function() {
    if (mode === 'reset' && location.hash) history.replaceState(null, '', location.pathname + location.search);
    setMode(mode === 'login' ? 'register' : 'login');
  });
  document.getElementById('forgotLink').addEventListener('click', function(e) { e.preventDefault(); setMode('forgot'); form.email.focus(); });
  if (RESET_RE.test(location.hash)) setMode('reset');
  window.addEventListener('hashchange', function() { if (RESET_RE.test(location.hash)) setMode('reset'); });
  // старая ошибка не висит после исправления поля
  form.addEventListener('input', function() { if (msg.classList.contains('err') && !(lockTimer && mode === 'login')) { msg.textContent = ''; msg.className = 'auth-msg'; } });
  var lockTimer = null, captchaWait = null;
  function startLock(sec) {
    var submit = document.querySelector('.auth-submit'), until = Date.now() + sec * 1000;
    try { localStorage.setItem('kewbox:login-lock', String(until)); } catch (e) {}
    clearInterval(lockTimer);
    function tick() {
      var left = Math.max(0, Math.ceil((until - Date.now()) / 1000));
      if (!left) { clearInterval(lockTimer); lockTimer = null; submit.disabled = false; try { localStorage.removeItem('kewbox:login-lock'); } catch (e) {} if (mode === 'login') { msg.className = 'auth-msg'; msg.textContent = 'Можно попробовать снова.'; } return; }
      if (mode !== 'login') return;
      submit.disabled = true;
      msg.className = 'auth-msg err';
      msg.textContent = 'Слишком много неверных попыток. Вход снова откроется через ' + Math.floor(left / 60) + ':' + String(left % 60).padStart(2, '0');
    }
    tick(); lockTimer = setInterval(tick, 1000);
  }
  // блокировка переживает F5
  try { var lockLeft = Math.ceil(((+localStorage.getItem('kewbox:login-lock') || 0) - Date.now()) / 1000); if (lockLeft > 0) startLock(Math.min(3600, lockLeft)); } catch (e) {}
  form.addEventListener('submit', function(e) {
    e.preventDefault();
    if (lockTimer && mode === 'login') return;
    // Капча отдаёт токен не сразу: ждём его до 10 секунд, а не шлём пустой и не пугаем «вы робот».
    if (mode === 'register' && captcha && !captchaToken) {
      if (captchaWait) return;
      msg.className = 'auth-msg'; msg.textContent = 'Проверяем, что вы не робот…';
      var waited = 0;
      captchaWait = setInterval(function() {
        waited += 250;
        if (!captchaToken && waited < 10000) return;
        clearInterval(captchaWait); captchaWait = null;
        if (captchaToken) { if (form.requestSubmit) form.requestSubmit(); else form.dispatchEvent(new Event('submit', { cancelable: true })); }
        else { msg.className = 'auth-msg err'; msg.textContent = 'Проверка «я не робот» не прошла. Обновите страницу и попробуйте ещё раз.'; }
      }, 250);
      return;
    }
    var f = new FormData(form);
    msg.className = 'auth-msg';
    msg.textContent = 'Проверяем…';
    var sent = mode, payload;
    if (sent === 'forgot') payload = { email: f.get('email') };
    else if (sent === 'reset') {
      var rm = RESET_RE.exec(location.hash);
      if (!rm) { msg.className = 'auth-msg err'; msg.textContent = 'Ссылка повреждена. Запросите новую.'; return; }
      payload = { token: rm[1], password: f.get('password') };
    } else payload = { username: f.get('username'), password: f.get('password'), email: sent === 'register' ? f.get('email') : undefined, captcha: sent === 'register' ? captchaToken : undefined, consent: sent === 'register' ? !!f.get('consent') : undefined };
    fetch('/api/auth/' + sent, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload)
    }).then(function(r) {
      return r.json().then(function(j) { return { ok: r.ok, body: j }; });
    }).then(function(out) {
      if (out.ok && out.body && out.body.success && sent === 'forgot') { msg.className = 'auth-msg'; msg.textContent = out.body.message || 'Письмо отправлено.'; return; }
      if (out.ok && out.body && out.body.success && sent === 'reset') {
        history.replaceState(null, '', location.pathname + location.search);
        setMode('login'); form.password.value = '';
        msg.className = 'auth-msg'; msg.textContent = 'Пароль изменён. Войдите с новым паролем.';
        return;
      }
      if (out.ok && out.body && out.body.success) { location.reload(); return; }
      if (out.body && out.body.retryAfter > 0) { startLock(Math.min(3600, out.body.retryAfter)); return; }
      msg.className = 'auth-msg err';
      msg.textContent = (out.body && out.body.error) || 'Не получилось. Попробуйте ещё раз.';
      if (mode === 'register') resetCaptcha(); // токен одноразовый
      if (out.body && out.body.code === 'password_layout') pwHint.hidden = false;
    }).catch(function() {
      msg.className = 'auth-msg err';
      msg.textContent = 'Сервер недоступен. Проверьте, что Kewbox запущен.';
    });
  });
  form.querySelector('input').focus();

  // Тарифы грузим отдельно и не блокируем форму: при ошибке блока просто нет.
  fetch('/api/plans', { headers: { Accept: 'application/json' } }).then(function(r) {
    if (!r.ok) throw new Error('plans ' + r.status);
    return r.json();
  }).then(function(j) {
    var pl = j && j.plans;
    if (!pl || !pl.free || !pl.pro || !pl.free.limits || !pl.pro.limits) throw new Error('plans format');
    freeLimits = pl.free.limits;
    var rows = planRows(pl.free.limits, pl.pro.limits);
    var feats = pl.features || {};
    var sec = document.createElement('section');
    sec.className = 'auth-plans';
    sec.setAttribute('aria-labelledby', 'authPlansTitle');
    sec.innerHTML = '<h2 id="authPlansTitle">Тарифы</h2>' +
      '<div class="plan-cards">' +
      planCardHTML('FREE', 1, rows, feats.free, '<button type="button" class="auth-ghost" id="plansToRegister">Создать бесплатный аккаунт</button>') +
      planCardHTML('PRO', 2, rows, feats.pro, '<button type="button" class="auth-ghost" id="proSoon" disabled aria-disabled="true" aria-describedby="proSoonNote">PRO — скоро</button>' +
        '<p class="plan-note" id="proSoonNote">Оплата пока не подключена. PRO выдаёт администратор вручную.</p>') +
      '</div>' +
      '<details class="plan-details"><summary>Подробное сравнение</summary><div class="plan-table-wrap"><table class="plan-table">' +
      '<thead><tr><th scope="col">Функция</th><th scope="col">FREE</th><th scope="col">PRO</th></tr></thead><tbody>' + planRowsHTML(rows) + '</tbody></table></div></details>';
    document.getElementById('authPlans').appendChild(sec);
    document.getElementById('plansToRegister').addEventListener('click', function() {
      setMode('register');
      document.querySelector('.auth-hero').scrollIntoView({ behavior: 'smooth' });
      form.querySelector('input').focus();
    });
    if (mode === 'register') setMode('register');
  }).catch(function() { var l = document.getElementById('plansLink'); if (l) l.hidden = true; });
}

if (me) {
function personalProfiles() { return profiles.filter(function(p) { return !p.shared; }); }
function activeProfile() { return profiles.find(function(p) { return p.id === activeProfileId; }) || profiles[0]; }
function isReadonlyProfile() { var p = activeProfile(); return !!(p && p.shared); }


function openProModal(reason) {
  if (!modal) return;
  var lim = isPro() ? FREE_LIMITS_FALLBACK : myLimits();
  var allRows = planRows(lim, { resources: null, personalProfiles: null, themes: null, boards: null });
  var rows = planRowsHTML(allRows);
  modal.innerHTML = '<div class="modal pro-modal" role="dialog" aria-modal="true">' +
    '<button class="modal-close" id="modalClose" aria-label="Закрыть">×</button>' +
    '<div class="modal-kicker">KEWBOX / ТАРИФЫ</div>' +
    '<h2>' + escapeHTML(reason || 'Это возможность тарифа PRO') + '</h2>' +
    '<p class="pro-lead">На бесплатном тарифе: ' + escapeHTML(PLAN_CARD_ROWS.map(function(i) { return allRows[i][0].toLowerCase() + ' — ' + allRows[i][1].toLowerCase(); }).join('; ')) + '. Остальное — на PRO.</p>' +
    '<table class="plan-table"><thead><tr><th>Функция</th><th>FREE</th><th>PRO</th></tr></thead><tbody>' + rows + '</tbody></table>' +
    '<div class="modal-actions"><button type="button" class="cancel" id="proCancel">Понятно</button></div></div>';
  showModal();
  document.getElementById('modalClose').addEventListener('click', closeModal);
  document.getElementById('proCancel').addEventListener('click', closeModal);
}

function openAccountModal() {
  if (!modal) return;
  modal.innerHTML = '<div class="modal pro-modal" role="dialog" aria-modal="true">' +
    '<button class="modal-close" id="modalClose" aria-label="Закрыть">×</button>' +
    '<div class="modal-kicker">KEWBOX / АККАУНТ</div><h2>Почта и пароль</h2>' +
    '<h3 class="acc-sub">Почта для восстановления</h3>' +
    '<p class="pro-lead">По ней можно сбросить пароль, если забудете. Пустое поле — убрать почту.</p>' +
    '<label class="contact-field">Почта<input id="accEmail" type="email" autocomplete="email" value="' + escapeHTML(me.email || '') + '"></label>' +
    '<label class="contact-field">Текущий пароль<input id="accEmailPw" type="password" autocomplete="current-password"></label>' +
    '<div class="modal-actions"><button type="button" class="submit" id="accEmailSave">Сохранить почту</button></div>' +
    '<h3 class="acc-sub">Сменить пароль</h3>' +
    '<label class="contact-field">Текущий пароль<input id="accPwOld" type="password" autocomplete="current-password"></label>' +
    '<label class="contact-field">Новый пароль<input id="accPwNew" type="password" autocomplete="new-password" placeholder="минимум 8 символов"></label>' +
    '<div class="modal-actions"><button type="button" class="submit" id="accPwSave">Сменить пароль</button></div>' +
    '<div class="auth-msg" id="accMsg" role="status" aria-live="polite"></div>' +
    '<div class="modal-actions"><button type="button" class="cancel" id="accCancel">Закрыть</button></div></div>';
  showModal();
  var msg = document.getElementById('accMsg');
  function post(url, body, ok) {
    msg.className = 'auth-msg'; msg.textContent = 'Сохраняем…';
    fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
      .then(function(r) { return r.json().then(function(j) { return { ok: r.ok, body: j }; }); })
      .then(function(out) {
        if (out.ok && out.body && out.body.success) { msg.textContent = ''; ok(out.body); return; }
        msg.className = 'auth-msg err'; msg.textContent = (out.body && out.body.error) || 'Не получилось. Попробуйте ещё раз.';
      }).catch(function() { msg.className = 'auth-msg err'; msg.textContent = 'Сервер недоступен.'; });
  }
  document.getElementById('modalClose').addEventListener('click', closeModal);
  document.getElementById('accCancel').addEventListener('click', closeModal);
  document.getElementById('accEmailSave').addEventListener('click', function() {
    post('/api/account/email', { email: document.getElementById('accEmail').value, password: document.getElementById('accEmailPw').value }, function(b) {
      me.email = (b.user && b.user.email) || ''; document.getElementById('accEmailPw').value = '';
      msg.className = 'auth-msg'; msg.textContent = me.email ? 'Почта сохранена.' : 'Почта убрана.';
    });
  });
  document.getElementById('accPwSave').addEventListener('click', function() {
    post('/api/account/password', { current: document.getElementById('accPwOld').value, password: document.getElementById('accPwNew').value }, function() {
      document.getElementById('accPwOld').value = ''; document.getElementById('accPwNew').value = '';
      msg.className = 'auth-msg'; msg.textContent = 'Пароль изменён. На других устройствах придётся войти заново.';
    });
  });
}

function openExtensionModal() {
  if (!modal) return;
  if (!isPro()) { openProModal('Расширение для браузера — это тариф PRO'); return; }
  modal.innerHTML = '<div class="modal pro-modal" role="dialog" aria-modal="true">' +
    '<button class="modal-close" id="modalClose" aria-label="Закрыть">×</button>' +
    '<div class="modal-kicker">KEWBOX / ИНТЕГРАЦИИ</div><h2>Расширение для браузера</h2>' +
    '<p class="pro-lead">Ссылки из расширения попадают в категорию «Импорт из расширения» с тегом «из расширения».</p>' +
    '<h3 class="acc-sub">Токены для расширения и ботов</h3>' +
    '<p class="pro-lead">Токен даёт программе доступ к вашим ссылкам без пароля. Показывается один раз — сохраните его сразу. Отозвать можно в любой момент.</p>' +
    '<p class="pro-lead">Адрес сервера для расширения: <code>' + escapeHTML(location.origin) + '</code> — вставьте его вместе с токеном в настройках расширения.</p>' +
    '<div id="accTokens" class="tok-list"></div>' +
    '<label class="contact-field">Название<input id="tokName" maxlength="40" placeholder="Например: Chrome на ноутбуке"></label>' +
    '<div class="tok-scopes"><label><input type="checkbox" id="tokAdd" checked> добавлять ссылки</label><label><input type="checkbox" id="tokRead"> читать и искать</label></div>' +
    '<label class="contact-field">Ваш пароль<input id="tokPw" type="password" autocomplete="current-password"></label>' +
    '<div class="modal-actions"><button type="button" class="submit" id="tokCreate">Создать токен</button></div>' +
    '<div class="tok-new" id="tokNew" hidden></div>' +
    '<div class="auth-msg" id="accMsg" role="status" aria-live="polite"></div></div>';
  showModal();
  var msg = document.getElementById('accMsg');
  function post(url, body, ok) {
    msg.className = 'auth-msg'; msg.textContent = 'Сохраняем…';
    fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
      .then(function(r) { return r.json().then(function(j) { return { ok: r.ok, body: j }; }); })
      .then(function(out) {
        if (out.ok && out.body && out.body.success) { msg.textContent = ''; ok(out.body); return; }
        msg.className = 'auth-msg err'; msg.textContent = (out.body && out.body.error) || 'Не получилось. Попробуйте ещё раз.';
      }).catch(function() { msg.className = 'auth-msg err'; msg.textContent = 'Сервер недоступен.'; });
  }
  document.getElementById('modalClose').addEventListener('click', closeModal);
  var tokBox = document.getElementById('accTokens');
  function ago(ts) { return ts ? new Date(ts).toLocaleDateString('ru-RU') : 'не использовался'; }
  function loadTokens() {
    fetch('/api/account/tokens', { headers: { Accept: 'application/json' } }).then(function(r) { return r.json(); }).then(function(j) {
      var list = (j && j.tokens) || [];
      tokBox.innerHTML = list.length ? list.map(function(t) {
        return '<div class="tok-row"><div><b>' + escapeHTML(t.name) + '</b><small>' + t.scopes.map(function(s) { return s === 'add' ? 'добавление' : 'чтение'; }).join(' + ') + ' · ' + escapeHTML(ago(t.lastUsed)) + '</small></div>' +
          '<button type="button" class="cancel" data-tok-del="' + escapeHTML(t.id) + '">Отозвать</button></div>';
      }).join('') : '<p class="pro-lead">Токенов пока нет.</p>';
    }).catch(function() {});
  }
  loadTokens();
  tokBox.addEventListener('click', function(e) {
    var b = e.target.closest('[data-tok-del]');
    if (!b) return;
    if (!window.confirm('Отозвать токен? Программы с ним перестанут работать.')) return;
    fetch('/api/account/tokens/' + encodeURIComponent(b.dataset.tokDel), { method: 'DELETE' }).then(loadTokens);
  });
  document.getElementById('tokCreate').addEventListener('click', function() {
    var scopes = []; if (document.getElementById('tokAdd').checked) scopes.push('add'); if (document.getElementById('tokRead').checked) scopes.push('read');
    post('/api/account/tokens', { name: document.getElementById('tokName').value, scopes: scopes, password: document.getElementById('tokPw').value }, function(b) {
      document.getElementById('tokPw').value = ''; document.getElementById('tokName').value = '';
      var box = document.getElementById('tokNew');
      box.hidden = false;
      box.innerHTML = '<p><b>Токен создан. Скопируйте его сейчас — потом он не покажется.</b></p><code></code><button type="button" class="cancel" id="tokCopy">Скопировать</button>';
      box.querySelector('code').textContent = b.token;
      document.getElementById('tokCopy').addEventListener('click', function() {
        try { navigator.clipboard.writeText(b.token).then(function() { toast('Токен скопирован'); }, function() { toast('Выделите токен и скопируйте вручную'); }); } catch (e) { toast('Выделите токен и скопируйте вручную'); }
      });
      loadTokens();
    });
  });
}

function openTelegramModal() {
  if (!modal) return;
  if (!isPro()) { openProModal('Telegram-бот — это тариф PRO'); return; }
  modal.innerHTML = '<div class="modal pro-modal" role="dialog" aria-modal="true">' +
    '<button class="modal-close" id="modalClose" aria-label="Закрыть">×</button>' +
    '<div class="modal-kicker">KEWBOX / ИНТЕГРАЦИИ</div><h2>Telegram-бот</h2>' +
    '<div id="accTg"><p class="pro-lead">Загрузка…</p></div>' +
    '<div class="auth-msg" id="accMsg" role="status" aria-live="polite"></div></div>';
  showModal();
  var msg = document.getElementById('accMsg');
  function post(url, body, ok) {
    msg.className = 'auth-msg'; msg.textContent = 'Сохраняем…';
    fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
      .then(function(r) { return r.json().then(function(j) { return { ok: r.ok, body: j }; }); })
      .then(function(out) {
        if (out.ok && out.body && out.body.success) { msg.textContent = ''; ok(out.body); return; }
        msg.className = 'auth-msg err'; msg.textContent = (out.body && out.body.error) || 'Не получилось. Попробуйте ещё раз.';
      }).catch(function() { msg.className = 'auth-msg err'; msg.textContent = 'Сервер недоступен.'; });
  }
  document.getElementById('modalClose').addEventListener('click', closeModal);
  // Telegram: показываем блок, только если администратор включил бота.
  var tgBox = document.getElementById('accTg');
  function loadTelegram() {
    fetch('/api/account/telegram', { headers: { Accept: 'application/json' } }).then(function(r) { return r.json(); }).then(function(j) {
      if (!j || !j.success || !j.enabled) { tgBox.innerHTML = '<p class="pro-lead">Бот не включён администратором сервера.</p>'; return; }
      var chats = (j.chats || []).map(function(c) { return '<div class="tok-row"><div><b>' + escapeHTML(c.name || 'Чат') + '</b><small>подключён ' + escapeHTML(new Date(c.createdAt).toLocaleDateString('ru-RU')) + '</small></div></div>'; }).join('');
      tgBox.innerHTML = '<p class="pro-lead">Присылайте ссылки боту <b>@' + escapeHTML(j.bot) + '</b> — они сохранятся в категорию «Telegram». Чтобы подключить чат, получите код и отправьте его боту.</p>' +
        '<label class="contact-field">Сохранять в профиль<select id="tgProfile">' + (j.profiles || []).map(function(p) { return '<option value="' + escapeHTML(p.id) + '"' + (p.id === j.profile ? ' selected' : '') + '>' + escapeHTML(p.name) + '</option>'; }).join('') + '</select></label>' +
        '<p class="pro-lead"><small>Название и описание можно задать в сообщении: <code>https://… Название | описание #тег</code>. Профиль меняется и командой /profile в боте.</small></p>' +
        (chats ? '<div class="tok-list">' + chats + '</div><div class="modal-actions"><button type="button" class="cancel" id="tgUnlink">Отключить все чаты</button></div>' : '') +
        '<label class="contact-field">Ваш пароль<input id="tgPw" type="password" autocomplete="current-password"></label>' +
        '<div class="modal-actions"><button type="button" class="submit" id="tgCode">Получить код</button></div>' +
        '<div class="tok-new" id="tgNew" hidden></div>';
      document.getElementById('tgProfile').addEventListener('change', function(e) {
        post('/api/account/telegram/profile', { profile: e.target.value }, function(b) { msg.className = 'auth-msg'; msg.textContent = 'Бот сохраняет в «' + b.name + '»'; });
      });
      var un = document.getElementById('tgUnlink');
      if (un) un.addEventListener('click', function() {
        if (!window.confirm('Отключить Telegram? Бот перестанет сохранять ссылки.')) return;
        fetch('/api/account/telegram', { method: 'DELETE' }).then(loadTelegram);
      });
      document.getElementById('tgCode').addEventListener('click', function() {
        post('/api/account/telegram/code', { password: document.getElementById('tgPw').value }, function(b) {
          document.getElementById('tgPw').value = '';
          var box = document.getElementById('tgNew');
          box.hidden = false;
          box.innerHTML = '<p><b>Отправьте этот код боту @' + escapeHTML(b.bot) + ' в личные сообщения. Он действует 10 минут и срабатывает один раз.</b></p><code></code>' +
            '<a class="view-action" target="_blank" rel="noopener" href="https://t.me/' + encodeURIComponent(b.bot) + '?start=' + encodeURIComponent(b.code) + '">Открыть бота с кодом</a>';
          box.querySelector('code').textContent = b.code;
        });
      });
    }).catch(function() {});
  }
  loadTelegram();
}

function openContactModal() {
  if (!modal) return;
  loadContact(function() {
    var tg = CONTACT.telegram ? '<p class="contact-line">Telegram: <a href="https://t.me/' + encodeURIComponent(CONTACT.telegram) + '" target="_blank" rel="noopener">@' + escapeHTML(CONTACT.telegram) + '</a></p>' : '';
    modal.innerHTML = '<div class="modal pro-modal" role="dialog" aria-modal="true">' +
      '<button class="modal-close" id="modalClose" aria-label="Закрыть">×</button>' +
      '<div class="modal-kicker">KEWBOX / СВЯЗЬ</div><h2>Написать нам</h2>' +
      '<p class="pro-lead">Реклама, предложения, баги — выберите тему, и откроется письмо.</p>' +
      '<label class="contact-field">Тема<select id="contactTopic"><option>Реклама</option><option>Предложение</option><option>Баг</option><option>Другое</option></select></label>' +
      '<label class="contact-field">Сообщение<textarea id="contactBody" rows="5" maxlength="500" placeholder="Напишите коротко, что нужно"></textarea></label>' +
      '<p class="contact-line">Почта: <b>' + escapeHTML(CONTACT.email) + '</b></p>' + tg +
      '<div class="modal-actions"><button type="button" class="cancel" id="contactCopy">Скопировать адрес</button><button type="button" class="cancel" id="contactCancel">Отмена</button><button type="button" class="submit" id="contactSend">Открыть почту</button></div></div>';
    showModal();
    document.getElementById('modalClose').addEventListener('click', closeModal);
    document.getElementById('contactCancel').addEventListener('click', closeModal);
    document.getElementById('contactCopy').addEventListener('click', function() {
      try { navigator.clipboard.writeText(CONTACT.email).then(function() { toast('Адрес скопирован'); }, function() { toast(CONTACT.email); }); } catch (e) { toast(CONTACT.email); }
    });
    document.getElementById('contactSend').addEventListener('click', function() {
      var a = document.createElement('a');
      a.href = mailtoHref(document.getElementById('contactTopic').value, document.getElementById('contactBody').value);
      document.body.appendChild(a); a.click(); a.remove();
      closeModal();
    });
  });
}

(function() {
  var foot = document.querySelector('.side-footer');
  if (foot && !document.getElementById('sideContact')) {
    foot.insertAdjacentHTML('beforeend', '<button class="side-contact" id="sideContact" type="button" aria-label="Написать нам" title="Написать нам">✉ <span>Написать нам</span></button>');
    document.getElementById('sideContact').addEventListener('click', openContactModal);
  }
})();

// Должна быть объявлена до первого serverLoad(): иначе sync XHR падает в TDZ и список профилей берётся только из кэша.
const API_BASE = '/api';
// Версии файлов и слияние (см. setSyncMeta) — тоже до первого serverLoad().
var syncMeta = {};
var canMerge = typeof window.KewMerge === 'object';
let profiles = loadGlobal('profiles', null) || [{id:'kew',name:'Kew',description:'Владелец коллекции',color:'lavender'},{id:'work',name:'Work',description:'Рабочие материалы',color:'mint'},{id:'study',name:'Study',description:'Учёба и книги',color:'peach'}];
let activeProfileId = loadGlobal('active-profile', null) || (profiles[0] && profiles[0].id) || 'kew';
if (!profiles.some(function(p) { return p.id === activeProfileId; })) activeProfileId = profiles[0].id;
function ns(key) { return 'kewbox:' + activeProfileId + ':' + key; }
// Данные хранятся на ПК через локальный Node.js backend в папке ./data.
// localStorage остаётся только кэшем, чтобы интерфейс работал быстро.
function cacheSet(key, value) { try { localStorage.setItem(ns(key), JSON.stringify(value)); } catch (e) {} }
function cacheGet(key, fallback) { try { var v = localStorage.getItem(ns(key)); return v == null ? fallback : JSON.parse(v); } catch (e) { return fallback; } }
// Настройки хранятся с префиксом пользователя: на одном компьютере или телефоне
// два человека не должны видеть темы и список профилей друг друга.
function globalCacheKey(key) { return 'kewbox:u' + me.id + ':' + key; }
function cacheGlobalSet(key, value) { try { localStorage.setItem(globalCacheKey(key), JSON.stringify(value)); } catch (e) {} }
function cacheGlobalGet(key, fallback) { try { var v = localStorage.getItem(globalCacheKey(key)); return v == null ? fallback : JSON.parse(v); } catch (e) { return fallback; } }

// Синхронная загрузка нужна только при старте страницы, чтобы существующий
// код приложения мог остаться синхронным. Если backend недоступен — используем cache/fallback.
function serverLoad(profileId, key) {
  try {
    var xhr = new XMLHttpRequest();
    xhr.open('GET', API_BASE + '/load/' + encodeURIComponent(profileId) + '/' + encodeURIComponent(key), false);
    xhr.send(null);
    if (xhr.status >= 200 && xhr.status < 300) {
      var payload = JSON.parse(xhr.responseText);
      if (payload && payload.success) setSyncMeta(profileId, key, payload.rev, payload.data, true);
      if (payload && payload.success && payload.data !== null) return { found:true, data:payload.data };
    }
    return { found:false, status:xhr.status };
  } catch (e) {}
  return { found:false };
}
// Синхронизация между устройствами. У каждого файла на сервере есть версия (rev); сохраняем с той, на которой
// основаны правки, а при 409 сливаем серверные данные со своими (syncmerge.js) и повторяем.
// rev и base («как было на сервере», для слияния небольших разделов) держим в памяти вкладки: две вкладки одного
// браузера — те же два устройства, общий localStorage дал бы устаревшей вкладке чужую версию. В localStorage они
// попадают вместе с кэшем раздела — по ним после F5 уходят неотправленные правки.
function cacheKeyFor(profile, key) { return (me && profile === globalProfileId()) ? globalCacheKey(key) : 'kewbox:' + profile + ':' + key; }
function getSyncMeta(profile, key) {
  var id = profile + '|' + key;
  if (!(id in syncMeta)) { var m = null; try { m = JSON.parse(localStorage.getItem('kewbox:rev:' + profile + ':' + key)); } catch (e) {} syncMeta[id] = m && typeof m.r === 'string' ? m : null; }
  return syncMeta[id];
}
function setSyncMeta(profile, key, rev, data, persist) {
  if (typeof rev !== 'string') return;
  var m = { r: rev };
  // Копия, а не ссылка: данные часто правят на месте (перенос, статус), и base менялась бы вместе с ними —
  // слияние сочло бы правку «не тронутой» и взяло серверное. Ресурсам base не нужна: у них deleted, gone и updated.
  if (key !== 'resources') m.b = data === undefined ? null : JSON.parse(JSON.stringify(data));
  syncMeta[profile + '|' + key] = m;
  if (persist) persistSyncMeta(profile, key);
}
function persistSyncMeta(profile, key) {
  var m = syncMeta[profile + '|' + key];
  try { if (m) localStorage.setItem('kewbox:rev:' + profile + ':' + key, JSON.stringify(m)); } catch (e) {}
}
function linkId(l) { return Array.isArray(l) ? 'u:' + l[1] : window.KewMerge.defaultId(l); }
function mergeRemote(profile, key, local, j) {
  if (key === 'resources') return window.KewMerge.mergeResources(local, j.data, { seen: seenSet(profile), gone: j.gone, deleted: deletedSet(profile) });
  var m = getSyncMeta(profile, key);
  return window.KewMerge.mergeValue(m ? m.b : undefined, local, j.data, key === 'links' ? { idOf: linkId } : null);
}
// Слитое значение становится текущим: в кэш и в переменные открытого профиля, чтобы следующее сохранение его не затёрло.
var lastMergeToast = 0;
function applyMerged(profile, key, value) {
  try { localStorage.setItem(cacheKeyFor(profile, key), JSON.stringify(value)); } catch (e) {}
  persistSyncMeta(profile, key);
  try {
    if (me && profile === globalProfileId()) { if (key === 'profiles' && Array.isArray(value)) profiles = value; return; }
    if (profile !== activeProfileId) return;
    var arr = Array.isArray(value) ? value : [];
    switch (key) {
      case 'resources': resources = cleanResourceList(arr).map(function(r) { return Object.assign({}, r, { cat: resolveCategorySlug(r.cat), id: r.id || uid() }); }); break;
      case 'favorites': favorites = new Set(arr); break;
      case 'collections': collections = arr; break;
      case 'categories': categories = arr.filter(function(c) { return c && typeof c === 'object' && isStr(c.slug) && isStr(c.title); }); break;
      case 'category-directory-order': categoryDirectoryOrder = arr; break;
      case 'popular': popular = cleanPopularList(arr); break;
      case 'links': links = cleanLinkList(arr); break;
      case 'quotes': quotes = cleanQuoteList(arr); if (!quotes.length) quotes = defaultQuotes.map(function(q) { return q.slice(); }); break;
      case 'hidden-categories': hiddenCategories = new Set(arr); break;
      case 'recent-categories': recentCategories = arr; break;
      case 'tasks': tasks = arr; break;
      case 'boards': boards = normalizeBoards(arr); break;
      case 'auto-cat-redirect': if (value && typeof value === 'object' && !Array.isArray(value)) autoCatRedirect = value; break;
      default: return;
    }
    refreshAll();
    // Не перекрываем тост с «Отменить»: слияние обычно случается сразу после действия, и кнопка отмены пропадала бы.
    var tEl = document.getElementById('toast'), undoShown = tEl && tEl.classList.contains('show') && tEl.classList.contains('has-undo');
    if (!undoShown && Date.now() - lastMergeToast > 10000) { lastMergeToast = Date.now(); toast('Подтянуты изменения с другого устройства'); }
  } catch (e) { console.warn('applyMerged', key, e); }
}
function markDirty(profile, key, on) { try { var k = 'kewbox:dirty:' + profile + ':' + key; if (on) localStorage.setItem(k, '1'); else localStorage.removeItem(k); } catch (e) {} }
function isDirty(profile, key) { try { return localStorage.getItem('kewbox:dirty:' + profile + ':' + key) === '1'; } catch (e) { return false; } }
// Ответы 401/403/404 — отказ по существу (нет сессии, нет прав, чужой профиль): повторять бессмысленно.
function isDenied(status) { return status === 401 || status === 403 || status === 404; }
function dropCache(profile, key) {
  try { localStorage.removeItem((me && profile === globalProfileId()) ? globalCacheKey(key) : 'kewbox:' + profile + ':' + key); } catch (e) {}
}
var denyReloadScheduled = false;
function onSaveDenied(status) {
  if (denyReloadScheduled) return;
  denyReloadScheduled = true;
  var noReload = false;
  if (status === 401) { try { var last = +sessionStorage.getItem('kewbox:reload401') || 0; if (Date.now() - last < 60000) noReload = true; else sessionStorage.setItem('kewbox:reload401', String(Date.now())); } catch (e) {} }
  toast(status === 401 ? 'Сессия истекла — войдите снова' : status === 403 ? 'Нет прав на изменение — данные обновлены с сервера' : 'Профиль недоступен — данные обновлены');
  if (!noReload) setTimeout(function() { location.reload(); }, 1200);
}
var lastQuotaAt = 0;
function onQuotaDenied(profile, key, message) {
  lastQuotaAt = Date.now();
  markDirty(profile, key, false); dropCache(profile, key);
  if (key === 'resources' && profile === activeProfileId) {
    // откатываем список к тому, что реально лежит на сервере
    var remote = serverLoad(profile, 'resources');
    if (remote.found && Array.isArray(remote.data)) { noteSeen(profile, remote.data); resources = remote.data.map(function(r) { return Object.assign({}, r, { cat: resolveCategorySlug(r.cat), id: r.id || uid() }); }); cacheSet('resources', remote.data); try { refreshAll(); } catch (e) {} }
  }
  if (typeof openProModal === 'function') openProModal((message || 'Лимит тарифа FREE') + ' Последнее изменение не сохранено.');
}
// id ссылок, которые этот браузер уже видел НА СЕРВЕРЕ (после загрузки или удачного сохранения). Сервер по нему отличает ссылку, удалённую здесь, от ссылки,
// которую после загрузки страницы добавили бот, расширение или другое устройство (её он сохранит и вернёт в added).
var seenRes = {};
// Виденные id храним и в браузере: иначе после неудачного сохранения и F5 сервер принимал удалённую ссылку за «новую от бота» и возвращал её.
function seenSet(profile) {
  if (seenRes[profile]) return seenRes[profile];
  var arr = []; try { arr = JSON.parse(localStorage.getItem('kewbox:seen:' + profile) || '[]'); } catch (e) {}
  return (seenRes[profile] = new Set(Array.isArray(arr) ? arr.filter(function(x) { return typeof x === 'string'; }) : []));
}
function noteSeen(profile, list) {
  if (!Array.isArray(list)) return;
  var s = seenSet(profile), n = s.size;
  list.forEach(function(r) { if (r && typeof r.id === 'string') s.add(r.id); });
  if (s.size !== n) try { localStorage.setItem('kewbox:seen:' + profile, JSON.stringify(Array.from(s).slice(-20000))); } catch (e) {}
}
// id ссылок, удалённых здесь и ещё не дошедших до сервера. При слиянии только они убирают серверную ссылку:
// «видели раньше» для этого не годится — ссылку, вернувшуюся на сервер из бэкапа, слияние удалило бы снова.
var deletedRes = {};
function deletedSet(profile) {
  if (deletedRes[profile]) return deletedRes[profile];
  var arr = []; try { arr = JSON.parse(localStorage.getItem('kewbox:resdel:' + profile) || '[]'); } catch (e) {}
  return (deletedRes[profile] = new Set(Array.isArray(arr) ? arr.filter(function(x) { return typeof x === 'string'; }) : []));
}
function persistDeleted(profile) {
  var s = deletedSet(profile);
  try { if (s.size) localStorage.setItem('kewbox:resdel:' + profile, JSON.stringify(Array.from(s).slice(-20000))); else localStorage.removeItem('kewbox:resdel:' + profile); } catch (e) {}
}
function noteDeleted(profile, prev, next) {
  if (!Array.isArray(prev) || !Array.isArray(next)) return;
  var s = deletedSet(profile), n = s.size, now = new Set();
  next.forEach(function(r) { if (r && typeof r.id === 'string') { now.add(r.id); s.delete(r.id); } });
  prev.forEach(function(r) { if (r && typeof r.id === 'string' && !now.has(r.id)) s.add(r.id); });
  if (s.size || n) persistDeleted(profile);
}
// Сохранение прошло: удалённое, которого нет в отправленном списке, сервер уже знает (записал в gone).
// То, что удалили, пока запрос был в пути, в отправленном списке ещё есть — оно остаётся до следующего сохранения.
function forgetDeleted(profile, sent) {
  if (!Array.isArray(sent)) return;
  var s = deletedSet(profile); if (!s.size) return;
  var have = new Set(sent.map(function(r) { return r && r.id; }));
  s.forEach(function(id) { if (!have.has(id)) s.delete(id); });
  persistDeleted(profile);
}
function takeAdded(profile, added) {
  if (!Array.isArray(added) || !added.length) return;
  noteSeen(profile, added);
  if (profile !== activeProfileId || typeof resources === 'undefined') return;
  var have = new Set(resources.map(function(r) { return r.id; }));
  var fresh = cleanResourceList(added).filter(function(r) { return !have.has(r.id); }).map(function(r) { return Object.assign({}, r, { cat: resolveCategorySlug(r.cat) }); });
  if (!fresh.length) return;
  resources = resources.concat(fresh);
  cacheSet('resources', resources);
  try { refreshAll(); } catch (e) {}
  var tEl = document.getElementById('toast'); if (!(tEl && tEl.classList.contains('show') && tEl.classList.contains('has-undo'))) toast('Подтянуты новые ссылки из бота/расширения: ' + fresh.length);
}
// Сохранения одного раздела идут строго по очереди: параллельные запросы могли записаться в обратном порядке,
// и после F5 последнее изменение пропадало. Пока запрос в пути, копим только самое свежее значение.
// Флаг «не отправлено» ставим до запроса: если вкладку закроют посреди сохранения, при следующей загрузке правка уйдёт снова.
var saveQueue = {};
// После восстановления копии на сервере эта вкладка ничего не отправляет до перезагрузки: старые данные в памяти
// при слиянии перебили бы восстановленные.
var savesFrozen = false;
function freezeAfterRestore() {
  savesFrozen = true;
  var rm = [];
  try { for (var i = 0; i < localStorage.length; i++) { var k = localStorage.key(i); if (k && /^kewbox:(dirty|resdel|rev):/.test(k)) rm.push(k); } rm.forEach(function(k) { localStorage.removeItem(k); }); } catch (e) {}
}
// Другая вкладка (или окно установленного приложения) восстановила копию — перечитываем данные с сервера.
window.addEventListener('storage', function(e) {
  if (e.key !== 'kewbox:restored' || !e.newValue) return;
  savesFrozen = true;
  toast('Данные восстановлены из копии — обновляю…');
  setTimeout(function() { location.reload(); }, 600);
});
function postSave(profile, key, value) {
  if (savesFrozen) return Promise.resolve();
  var k = profile + '|' + key, q = saveQueue[k];
  markDirty(profile, key, true);
  if (q) { q.value = value; q.waiting = true; return q.done; }
  q = saveQueue[k] = { waiting: false };
  q.done = sendSave(profile, key, value).then(function next() {
    if (!q.waiting) { delete saveQueue[k]; return; }
    var v = q.value; q.waiting = false; q.value = undefined;
    return sendSave(profile, key, v).then(next);
  });
  return q.done;
}
// Свои новые ссылки в seen попадают только после удачного сохранения: иначе при 409 слияние приняло бы
// ещё не отправленную ссылку за удалённую на другом устройстве.
function sendSave(profile, key, value, tries) {
  var body = { data: value }, meta = canMerge ? getSyncMeta(profile, key) : null;
  if (meta) body.rev = meta.r;
  if (key === 'resources' && Array.isArray(value)) body.seen = Array.from(seenSet(profile));
  var json = JSON.stringify(body);
  return fetch(API_BASE + '/save/' + encodeURIComponent(profile) + '/' + encodeURIComponent(key), {
    method:'POST', headers:{'Content-Type':'application/json'}, body:json, keepalive: json.length < 60000
  }).then(function(r){
    if (r.ok) {
      var qq = saveQueue[profile + '|' + key]; if (!qq || !qq.waiting) markDirty(profile, key, false);
      return r.json().catch(function() { return null; }).then(function(j) {
        if (j && typeof j.rev === 'string') {
          setSyncMeta(profile, key, j.rev, value, false);
          // В localStorage — только если в кэше лежит именно это значение (другая вкладка могла записать своё).
          try { if (localStorage.getItem(cacheKeyFor(profile, key)) === JSON.stringify(value)) persistSyncMeta(profile, key); } catch (e) {}
        }
        if (key === 'resources') { noteSeen(profile, value); forgetDeleted(profile, value); takeAdded(profile, j && j.added); }
      });
    }
    // Файл изменился на другом устройстве: сливаем с самой свежей своей версией (в очереди может ждать более новая) и повторяем.
    if (r.status === 409 && canMerge) {
      return r.json().catch(function() { return null; }).then(function(j) {
        if (!j || j.code !== 'conflict' || typeof j.rev !== 'string' || (tries || 0) >= 3) throw new Error('HTTP 409');
        var qq = saveQueue[profile + '|' + key], local = value;
        if (qq && qq.waiting) { local = qq.value; qq.waiting = false; qq.value = undefined; }
        var merged = mergeRemote(profile, key, local, j);
        setSyncMeta(profile, key, j.rev, j.data, false);
        if (key === 'resources') noteSeen(profile, j.data);
        applyMerged(profile, key, merged);
        return sendSave(profile, key, merged, (tries || 0) + 1);
      });
    }
    // Лимит тарифа — это не «нет прав»: страницу не перезагружаем, показываем тарифы и возвращаем данные с сервера.
    if (r.status === 403) {
      return r.json().catch(function() { return null; }).then(function(body) {
        if (body && body.code === 'quota') { onQuotaDenied(profile, key, body.error); return; }
        markDirty(profile, key, false); dropCache(profile, key);
        onSaveDenied(403);
      });
    }
    // 400 — сервер отверг сами данные (например, небезопасная ссылка): повторять бессмысленно.
    if (r.status === 400) {
      markDirty(profile, key, false); dropCache(profile, key);
      return r.json().catch(function() { return null; }).then(function(body) {
        if (profile === activeProfileId) toast(body && body.code === 'bad-url' ? 'Ссылка не принята: нужен адрес с http:// или https://' : 'Сервер отклонил данные — изменение не сохранено');
      });
    }
    if (r.status === 401) { markDirty(profile, key, true); onSaveDenied(401); return; } // правка остаётся в кэше и уйдёт на сервер после входа
    if (isDenied(r.status)) {
      // Не копим «грязные» данные и не держим устаревший кэш: следующая загрузка возьмёт серверные.
      markDirty(profile, key, false); dropCache(profile, key);
      if (r.status !== 404 || profile === activeProfileId) onSaveDenied(r.status);
      return;
    }
    throw new Error('HTTP ' + r.status);
  }).catch(function(e){ markDirty(profile, key, true); console.warn('Backend save failed (будет отправлено позже):', key, e); });
}
// Режим «только чтение»: общий профиль у не-админа. Админ в нём редактирует свободно.
function isReadonlyView() { return isReadonlyProfile() && !isAdmin(); }
function guardWrite(silent) { if (!isReadonlyView()) return true; if (!silent) toast('Общий профиль — только чтение'); return false; }
function applyReadonlyClass() {
  var on = isReadonlyView();
  document.body.classList.toggle('ro-profile', on);
  document.body.classList.toggle('is-shared', isReadonlyProfile());
  if (typeof roChip !== 'undefined' && roChip) roChip.hidden = !on;
}
function save(key, value) {
  if (!guardWrite(true)) return Promise.resolve();
  if (key === 'resources' && canMerge) { var prevRes = cacheGet('resources', null); window.KewMerge.stampChanged(prevRes, value, Date.now()); noteDeleted(activeProfileId, prevRes, value); } // время правки и удалённое — для слияния
  cacheSet(key, value); persistSyncMeta(activeProfileId, key);
  return postSave(activeProfileId, key, value);
}
// Источник правды — папка data/ на сервере (так работает и git pull с другого устройства).
// Если сервер недоступен или в браузере есть неотправленные правки — берём копию из браузера.
function load(key, fallback) {
  var cached = cacheGet(key, null);
  if (cached !== null && isDirty(activeProfileId, key)) { postSave(activeProfileId, key, cached); return cached; }
  var remote = serverLoad(activeProfileId, key);
  if (remote.found) { cacheSet(key, remote.data); if (key === 'resources') noteSeen(activeProfileId, remote.data); return remote.data; }
  if (isDenied(remote.status)) { dropCache(activeProfileId, key); return fallback; }
  return cached !== null ? cached : fallback;
}
function saveGlobal(key, value) { cacheGlobalSet(key, value); persistSyncMeta(globalProfileId(), key); return postSave(globalProfileId(), key, value); }
function loadGlobal(key, fallback) {
  var cached = cacheGlobalGet(key, null);
  if (cached !== null && isDirty(globalProfileId(), key)) { postSave(globalProfileId(), key, cached); return cached; }
  var remote = serverLoad(globalProfileId(), key);
  if (remote.found) { cacheGlobalSet(key, remote.data); return remote.data; }
  if (isDenied(remote.status)) { dropCache(globalProfileId(), key); return fallback; }
  return cached !== null ? cached : fallback;
}
const defaultCategories = [
  { title:'Языки программирования', desc:'C++, Java, Python, Go и другие языки. Учиться, практиковаться, расти.', count:8, icon:'⌗', tone:'lavender', slug:'langs', parent:null, aliases:'программирование код c++ java python go' },
  { title:'Изучение', desc:'Учебные планы, темы, прогресс по языкам.', count:0, icon:'▤', tone:'powder', slug:'langs-study', parent:null, aliases:'учебный план изучение' },
  { title:'VPN', desc:'Сервисы для приватности, обхода блокировок и безопасного интернета.', count:4, icon:'🛡', tone:'mint', slug:'vpn', parent:null, aliases:'впн приватность' },
  { title:'Заметки', desc:'Заметки, второй мозг, PKM, базы знаний.', count:5, icon:'✎', tone:'peach', slug:'notes', parent:null, aliases:'заметки obsidian logseq tana roam' },
  { title:'Мемы и юмор', desc:'Мемы, гифки, AI-генераторы и смешные подборки.', count:9, icon:'☻', tone:'green', slug:'memes', parent:null, aliases:'мемы гифки юмор' },
  { title:'Доски', desc:'Онлайн-доски, схемы, командная работа.', count:13, icon:'▥', tone:'gold', slug:'boards', parent:null, aliases:'доски miro схемы' },
  { title:'Дизайн', desc:'Стоки, иконки, шрифты, инструменты дизайнера.', count:9, icon:'✦', tone:'powder', slug:'design', parent:null, aliases:'дизайн графика стоки шрифты' },
  { title:'Продуктивность', desc:'Задачи, таймеры, фокус-сессии и учёт времени.', count:9, icon:'⏱', tone:'mint', slug:'productivity', parent:null, aliases:'продуктивность задачи таймер' },
  { title:'Веб-разработка', desc:'Обучение, документация, плеер кода и песочницы.', count:9, icon:'◇', tone:'lavender', slug:'web', parent:null, aliases:'веб фронтенд html css js' },
  { title:'Awesome-списки', desc:'Кураторы лучших репозиториев на GitHub.', count:5, icon:'★', tone:'peach', slug:'awesome', parent:null, aliases:'awesome github списки' },
  { title:'Самохостинг и приватность', desc:'Свои сервисы на своём железе, заметки и шифрование.', count:7, icon:'◈', tone:'green', slug:'selfhost', parent:null, aliases:'самохостинг приватность hedgedoc' },
  { title:'Разное', desc:'Образование, редактура, антиплагиат и прочее.', count:6, icon:'ϟ', tone:'gold', slug:'misc', parent:null, aliases:'разное образование редактура' },
  { title:'AI', desc:'Нейросети, генераторы, ассистенты, полезные сервисы.', count:24, icon:'♧', tone:'peach', slug:'ai', parent:null, aliases:'ии искуссвенный интеллект нейросети' },
  { title:'Video', desc:'Монтаж, эффекты, музыка, превью, YouTube и т.д.', count:18, icon:'▣', tone:'powder', slug:'video', parent:null, aliases:'видео монтаж' },
  { title:'Study', desc:'Курсы, обучение, лекции, полезные сайты.', count:21, icon:'▤', tone:'green', slug:'study', parent:null, aliases:'учёба учеба курсы' },
  { title:'Tools', desc:'Программы, расширения, сайты, сервисы, API.', count:32, icon:'⚒', tone:'gold', slug:'tools', parent:null, aliases:'инструменты сервисы' }
];
const defaultPopular = [
  {id:'langs-learncpp',title:'LearnCpp.com',desc:'Бесплатный гид по C++ от основ до семантики.',tags:['langs'],tone:'lavender',url:'https://www.learncpp.com'},
  {id:'langs-googlecth',title:'Google C++ Class',desc:'Введение в C++ от Google, лекции и упражнения.',tags:['langs'],tone:'lavender',url:'https://developers.google.com/edu/c++/'},
  {id:'langs-sololearn',title:'Sololearn',desc:'Короткие курсы по многим языкам в браузере.',tags:['langs'],tone:'lavender',url:'https://www.sololearn.com'},
  {id:'langs-leetcode',title:'LeetCode',desc:'Алгоритмические задачи и собеседования.',tags:['langs'],tone:'lavender',url:'https://leetcode.com'},
  {id:'langs-codewars',title:'Codewars',desc:'Ката и совместные вызовы по языкам.',tags:['langs'],tone:'lavender',url:'https://www.codewars.com'},
  {id:'langs-exercism',title:'Exercism',desc:'Менторство и упражнения на 60+ языках.',tags:['langs'],tone:'lavender',url:'https://exercism.org'},
  {id:'langs-hackerrank',title:'HackerRank',desc:'Практика и сертификация по языкам.',tags:['langs'],tone:'lavender',url:'https://www.hackerrank.com'},
  {id:'langs-replit-lang',title:'Replit',desc:'IDE в браузере для 50+ языков.',tags:['langs'],tone:'lavender',url:'https://replit.com'},
  {id:'notes-awesome-obsidian',title:'awesome-obsidian',desc:'Куратор ресурсов по Obsidian на GitHub.',tags:['notes'],tone:'lavender',url:'https://github.com/kmaaslag/awesome-obsidian'},
  {id:'notes-logseq',title:'Logseq',desc:'Outliner-заметки с поддержкой графов.',tags:['notes'],tone:'lavender',url:'https://logseq.com'},
  {id:'notes-tana',title:'Tana',desc:'Supertags и структурлированные заметки.',tags:['notes'],tone:'lavender',url:'https://tana.inc'},
  {id:'notes-scrintal',title:'Scrintal',desc:'Визуальные карточки и доски.',tags:['notes'],tone:'lavender',url:'https://scrintal.com'},
  {id:'notes-roam',title:'Roam Research',desc:'Бидирекциональные заметки, классика PKM.',tags:['notes'],tone:'lavender',url:'https://roamresearch.com'},
  {id:'memes-9gag',title:'9GAG',desc:'Мемы, гифки и видео.',tags:['memes'],tone:'lavender',url:'https://9gag.com'},
  {id:'memes-ifunny',title:'iFunny',desc:'Мемы с сообществом.',tags:['memes'],tone:'lavender',url:'https://ifunny.co'},
  {id:'memes-fj',title:'FunnyJunk',desc:'Классика мемов.',tags:['memes'],tone:'lavender',url:'https://funnyjunk.com'},
  {id:'memes-imgflip',title:'ImgFlip',desc:'Генератор мемов и коллаж.',tags:['memes'],tone:'lavender',url:'https://imgflip.com'},
  {id:'memes-supermeme',title:'Supermeme.ai',desc:'AI-генератор мемов по тексту.',tags:['memes'],tone:'lavender',url:'https://www.supermeme.ai'},
  {id:'memes-canva-meme',title:'Canva AI Meme',desc:'Мемы в Canva с AI-подсказками.',tags:['memes'],tone:'lavender',url:'https://www.canva.com/create/memes/'},
  {id:'memes-memesmix',title:'memesmix.net',desc:'Русские мемы и пародии.',tags:['memes'],tone:'lavender',url:'https://memesmix.net'},
  {id:'memes-mrmem',title:'mr-mem.ru',desc:'Мемы на русском.',tags:['memes'],tone:'lavender',url:'https://mr-mem.ru'},
  {id:'memes-imeme',title:'i-meme.ru',desc:'Подборки мемов и шуток.',tags:['memes'],tone:'lavender',url:'https://i-meme.ru'},
  {id:'boards-miro',title:'Miro',desc:'Онлайн-доски для командной работы.',tags:['boards'],tone:'lavender',url:'https://miro.com'},
  {id:'boards-figjam',title:'FigJam',desc:'Доски от Figma для совместного скетча.',tags:['boards'],tone:'lavender',url:'https://www.figma.com/figjam/'},
  {id:'boards-mural',title:'Mural',desc:'Визуальное сотрудничество.',tags:['boards'],tone:'lavender',url:'https://mural.co'},
  {id:'boards-ms-whiteboard',title:'Microsoft Whiteboard',desc:'Бесплатная доска от Microsoft.',tags:['boards'],tone:'lavender',url:'https://www.microsoft.com/microsoft-whiteboard/'},
  {id:'boards-lucidspark',title:'Lucidspark',desc:'Виртуальные доски и майндмапы.',tags:['boards'],tone:'lavender',url:'https://lucidspark.com'},
  {id:'boards-excalidraw',title:'Excalidraw',desc:'Минималистичные ргкие доски.',tags:['boards'],tone:'lavender',url:'https://excalidraw.com'},
  {id:'boards-drawio',title:'draw.io',desc:'Бесплатный редактор диаграмм.',tags:['boards'],tone:'lavender',url:'https://app.diagrams.net'},
  {id:'boards-pruffme',title:'Pruffme',desc:'Русские онлайн-доски и вебинары.',tags:['boards'],tone:'lavender',url:'https://pruffme.com'},
  {id:'boards-unidraw',title:'Unidraw',desc:'Простая доска для обучения.',tags:['boards'],tone:'lavender',url:'https://unidraw.com'},
  {id:'boards-mts-link',title:'МТС Линк Доски',desc:'Российские доски от МТС.',tags:['boards'],tone:'lavender',url:'https://link.mts.ru/boards/'},
  {id:'boards-esboard',title:'Эсборд',desc:'Онлайн-доски на русском.',tags:['boards'],tone:'lavender',url:'https://esboard.ru'},
  {id:'boards-holst',title:'Holst',desc:'Совместные доски и мапы.',tags:['boards'],tone:'lavender',url:'https://holst.app'},
  {id:'boards-myboards',title:'MyBoards',desc:'Доски и флоу для команд.',tags:['boards'],tone:'lavender',url:'https://myboards.app'},
  {id:'design-unsplash',title:'Unsplash',desc:'Бесплатные фото в высоком качестве.',tags:['design'],tone:'lavender',url:'https://unsplash.com'},
  {id:'design-pexels',title:'Pexels',desc:'Стоковые фото и видео.',tags:['design'],tone:'lavender',url:'https://www.pexels.com'},
  {id:'design-pixabay',title:'Pixabay',desc:'Фото, векторы и видео бесплатно.',tags:['design'],tone:'lavender',url:'https://pixabay.com'},
  {id:'design-undraw',title:'unDraw',desc:'Открытые SVG-иллюстрации.',tags:['design'],tone:'lavender',url:'https://undraw.co/illustrations'},
  {id:'design-blush',title:'Blush',desc:'Коллекции иллюстраций и паттернов.',tags:['design'],tone:'lavender',url:'https://blush.design'},
  {id:'design-google-fonts',title:'Google Fonts',desc:'Бесплатные шрифты для веба.',tags:['design'],tone:'lavender',url:'https://fonts.google.com'},
  {id:'design-figma',title:'Figma',desc:'Коллаборативный интерфейс дизайн.',tags:['design'],tone:'lavender',url:'https://figma.com'},
  {id:'design-canva',title:'Canva',desc:'Графический редактор онлайн.',tags:['design'],tone:'lavender',url:'https://canva.com'},
  {id:'design-behance',title:'Behance',desc:'Портфолио дизайнеров.',tags:['design'],tone:'lavender',url:'https://www.behance.net'},
  {id:'design-dribbble',title:'Dribbble',desc:'Вдохновение и работы дизайнеров.',tags:['design'],tone:'lavender',url:'https://dribbble.com'},
  {id:'prod-todoist',title:'Todoist',desc:'Таск-менеджер с проектами.',tags:['productivity'],tone:'lavender',url:'https://todoist.com'},
  {id:'prod-things3',title:'Things 3',desc:'Таск-менеджер для macOS и iOS.',tags:['productivity'],tone:'lavender',url:'https://culturedcode.com/things/'},
  {id:'prod-anydo',title:'Any.do',desc:'Простые задачи и календарь.',tags:['productivity'],tone:'lavender',url:'https://www.any.do'},
  {id:'prod-gkeep',title:'Google Keep',desc:'Быстрые заметки от Google.',tags:['productivity'],tone:'lavender',url:'https://keep.google.com'},
  {id:'prod-weeek',title:'WEEEK',desc:'Планирование задач на русском.',tags:['productivity'],tone:'lavender',url:'https://weeek.net'},
  {id:'prod-toggl',title:'Toggl',desc:'Тайм-трекер для фрилансеров.',tags:['productivity'],tone:'lavender',url:'https://toggl.com'},
  {id:'prod-clockify',title:'Clockify',desc:'Бесплатный тайм-трекер.',tags:['productivity'],tone:'lavender',url:'https://clockify.me'},
  {id:'prod-myhours',title:'My Hours',desc:'Учёт рабочего времени.',tags:['productivity'],tone:'lavender',url:'https://myhours.com'},
  {id:'prod-focusmate',title:'Focusmate',desc:'Совместный фокус с партнёром.',tags:['productivity'],tone:'lavender',url:'https://focusmate.com'},
  {id:'web-fcc',title:'freeCodeCamp',desc:'Бесплатная программа по веб-разработке.',tags:['web'],tone:'lavender',url:'https://www.freecodecamp.org'},
  {id:'web-odin',title:'The Odin Project',desc:'Полный курс по fullstack.',tags:['web'],tone:'lavender',url:'https://www.theodinproject.com'},
  {id:'web-codecademy',title:'Codecademy',desc:'Интерактивные курсы по языкам.',tags:['web'],tone:'lavender',url:'https://www.codecademy.com'},
  {id:'web-roadmap',title:'Roadmap.sh',desc:'Дорожные карты по развитию.',tags:['web'],tone:'lavender',url:'https://roadmap.sh'},
  {id:'web-devdocs',title:'DevDocs.io',desc:'Вся документация в одном месте.',tags:['web'],tone:'lavender',url:'https://devdocs.io'},
  {id:'web-frontend-mentor',title:'Frontend Mentor',desc:'Практика вёрстки по макетам.',tags:['web'],tone:'lavender',url:'https://www.frontendmentor.io'},
  {id:'web-omatsuri',title:'Omatsuri.app',desc:'Набор полезных инструментов.',tags:['web'],tone:'lavender',url:'https://omatsuri.app'},
  {id:'web-codepen',title:'CodePen',desc:'Online плеер кода.',tags:['web'],tone:'lavender',url:'https://codepen.io'},
  {id:'web-replit',title:'Replit',desc:'IDE в браузере для веб-проектов.',tags:['web'],tone:'lavender',url:'https://replit.com'},
  {id:'awesome-sindresorhus',title:'sindresorhus/awesome',desc:'Мета-подборка awesome-списков.',tags:['awesome'],tone:'lavender',url:'https://github.com/sindresorhus/awesome'},
  {id:'awesome-python',title:'awesome-python',desc:'Лучшие библиотеки и фреймворки Python.',tags:['awesome'],tone:'lavender',url:'https://github.com/vinta/awesome-python'},
  {id:'awesome-go',title:'awesome-go',desc:'Гид по Go с разделами.',tags:['awesome'],tone:'lavender',url:'https://github.com/avelino/awesome-go'},
  {id:'awesome-selfhosted',title:'awesome-selfhosted',desc:'Свои сервисы на любой вкус.',tags:['awesome'],tone:'lavender',url:'https://github.com/awesome-selfhosted/awesome-selfhosted'},
  {id:'awesome-obsidian-list',title:'awesome-obsidian',desc:'Куратор ресурсов по Obsidian.',tags:['awesome'],tone:'lavender',url:'https://github.com/kmaaslag/awesome-obsidian'},
  {id:'self-hedgedoc',title:'HedgeDoc',desc:'Совместные маркдаун-заметки.',tags:['selfhost'],tone:'lavender',url:'https://hedgedoc.org'},
  {id:'self-flatnotes',title:'FlatNotes',desc:'Минималистичные заметки на файлах.',tags:['selfhost'],tone:'lavender',url:'https://github.com/Dubrzr/flatnotes'},
  {id:'self-karakeep',title:'KaraKeep',desc:'Закладки и веб-вырезки вручную.',tags:['selfhost'],tone:'lavender',url:'https://karakeep.app'},
  {id:'self-standardnotes',title:'StandardNotes',desc:'E2EE заметки с плагинами.',tags:['selfhost'],tone:'lavender',url:'https://standardnotes.com'},
  {id:'self-trilium',title:'Trilium',desc:'Иерархические заметки.',tags:['selfhost'],tone:'lavender',url:'https://github.com/zadam/trilium'},
  {id:'self-awesome',title:'awesome-selfhosted',desc:'Гид по самохостингу.',tags:['selfhost'],tone:'lavender',url:'https://github.com/awesome-selfhosted/awesome-selfhosted'},
  {id:'misc-khan',title:'Khan Academy',desc:'Бесплатные курсы от школы до экономики.',tags:['misc'],tone:'lavender',url:'https://www.khanacademy.org'},
  {id:'misc-academic',title:'Academic Earth',desc:'Курсы лучших университетов.',tags:['misc'],tone:'lavender',url:'https://academicearth.org'},
  {id:'misc-ggarage',title:'Google Garage Courses',desc:'Бесплатные курсы от Google по диджиталу.',tags:['misc'],tone:'lavender',url:'https://learndigital.withgoogle.com'},
  {id:'misc-glavred',title:'Главред',desc:'Сервис улучшения русского текста.',tags:['misc'],tone:'lavender',url:'https://glvrd.ru'},
  {id:'misc-orfogrammka',title:'Орфограммка',desc:'Проверка орфографии и стилписание.',tags:['misc'],tone:'lavender',url:'https://orfogrammka.ru'},
  {id:'misc-antiplagiat',title:'Antiplagiat',desc:'Проверка текстов на уникальность.',tags:['misc'],tone:'lavender',url:'https://antiplagiat.ru'},
];
var EMPTY_PROFILE = !!(activeProfile() && activeProfile().empty);
function isStr(v) { return typeof v === 'string'; }
function cleanPopularList(list) { return (Array.isArray(list) ? list : []).filter(function(p) { return p && typeof p === 'object' && !Array.isArray(p) && isStr(p.title) && (isStr(p.id) || typeof p.id === 'number'); }).map(function(p) { return Object.assign({}, p, { id: String(p.id), tags: Array.isArray(p.tags) ? p.tags.filter(isStr) : [] }); }); }
function cleanLinkList(list) { return (Array.isArray(list) ? list : []).filter(function(l) { return Array.isArray(l) && isStr(l[0]) && isStr(l[1]); }).map(function(l) { return [l[0], l[1], isStr(l[2]) ? l[2] : '●']; }); }
function cleanQuoteList(list) { return (Array.isArray(list) ? list : []).filter(function(q) { return Array.isArray(q) && isStr(q[0]) && isStr(q[1]); }).map(function(q) { return [q[0], q[1]]; }); }
function cleanResourceList(list) { return (Array.isArray(list) ? list : []).filter(function(r) { return r && typeof r === 'object' && !Array.isArray(r) && isStr(r.title); }).map(function(r) { return Object.assign({}, r, { tags: Array.isArray(r.tags) ? r.tags.filter(isStr) : [] }); }); }
// Удалили автокатегорию («Telegram», «Импорт из расширения») — запоминаем, куда ушли её ссылки, и туда же кладём новые.
var autoCatRedirect = load('auto-cat-redirect', null);
if (!autoCatRedirect || typeof autoCatRedirect !== 'object' || Array.isArray(autoCatRedirect)) autoCatRedirect = {};
let categories = load('categories', null);
categories = Array.isArray(categories) ? categories.filter(function(c) { return c && typeof c === 'object' && isStr(c.slug) && isStr(c.title); }).map(function(c) { return Object.assign(c, { count: Math.max(0, Math.floor(+c.count) || 0) }); }) : (EMPTY_PROFILE ? [] : defaultCategories.map(function(c) { return Object.assign({}, c); }));
// Расширение и бот кладут ссылки в свои категории, но создаются они только при импорте закладок: без этого ссылка не видна во вкладках.
(function() {
 var raw = load('resources', []);
 if (!Array.isArray(raw)) return;
 var AUTO = [
  { slug: 'imported', title: 'Импорт из расширения', desc: 'Ссылки, сохранённые расширением браузера.', icon: '▤', tone: 'mint', aliases: 'импорт из расширения' },
  { slug: 'telegram', title: 'Telegram', desc: 'Ссылки, присланные боту в Telegram.', icon: '➤', tone: 'powder', aliases: 'telegram телеграм бот' }
 ];
 var changed = false;
 AUTO.forEach(function(a) {
  if (!raw.some(function(r) { return r && r.cat === a.slug; })) return;
  if (categories.some(function(c) { return c.slug === a.slug; })) return;
  var to = autoCatRedirect[a.slug];
  if (to && categories.some(function(c) { return c.slug === to; })) return;
  categories.push({ title: a.title, slug: a.slug, desc: a.desc, count: 0, icon: a.icon, tone: a.tone, parent: null, aliases: a.aliases, pin: false });
  changed = true;
 });
 if (changed) { try { saveCategories(); } catch (e) {} }
})();
let categoryDirectoryOrder = load('category-directory-order', null) || categories.filter(function(c) { return !c.parent; }).map(function(c) { return c.slug; });
let popular = load('popular', null);
if (!Array.isArray(popular)) popular = EMPTY_PROFILE ? [] : defaultPopular.map(function(p) { return Object.assign({}, p); });
const defaultLinks = [['GitHub','https://github.com','●'],['YouTube','https://youtube.com','▶'],['Telegram','https://telegram.org','➤'],['ChatGPT','https://chatgpt.com','◎'],['Claude','https://claude.ai','✹'],['Perplexity','https://perplexity.ai','✦'],['Codex','https://platform.openai.com/docs','◉'],['Docker','https://docker.com','◈'],['Figma','https://figma.com','▦'],['Notion','https://notion.so','▧']];
let links = load('links', null);
links = Array.isArray(links) ? cleanLinkList(links) : (EMPTY_PROFILE ? [] : defaultLinks.map((x) => [...x]));
let resources = cleanResourceList(load('resources', [])).map((r) => ({...r, cat: resolveCategorySlug(r.cat), id: r.id || uid()}));
let favorites = new Set(load('favorites', []));
let collections = load('collections', []);
let recentCategories = load('recent-categories', []);
// --- One-shot migration: legacy global keys -> kew profile namespace ---
(function migrateLegacyData() {
  try {
    if (loadGlobal('migrated-v2', false)) return;
    var legacyKeys = ['popular','resources','favorites','links','quotes','hidden-categories'];
    var migrated = false;
    legacyKeys.forEach(function(k) {
      var legacyVal = localStorage.getItem('kewbox-' + k);
      if (legacyVal == null) return;
      try {
        // не перезаписывать, если у профиля уже есть значение
        var existing = localStorage.getItem('kewbox:kew:' + k);
        if (existing == null) {
          localStorage.setItem('kewbox:kew:' + k, legacyVal);
          migrated = true;
        }
      } catch (e) {}
    });
    if (migrated) {
      // тема тоже мигрируем
      var legacyTheme = localStorage.getItem('kewbox-theme');
      if (legacyTheme != null && loadGlobal('theme', null) == null) {
        localStorage.setItem(globalCacheKey('theme'), legacyTheme);
      }
    }
    saveGlobal('migrated-v2', true);
  } catch (e) { console.warn('migration failed', e); }
})();
let activeCategory = null; let modalMode = 'resource'; let quoteIndex = 0; let popularPage = 0; const POPULAR_PAGE_SIZE = 4; let hiddenCategories = new Set(load('hidden-categories', []));
const defaultQuotes = [['Лучшее время для создания чего-то нового — сейчас.','Kew'],['Сначала сделай рабочим, потом красивым.','Kew'],['Хорошие инструменты освобождают мысли.','Kew']];
let quotes = cleanQuoteList(load('quotes', null));
if (!quotes.length) quotes = defaultQuotes.map(function(q) { return q.slice(); });
if (Array.isArray(popular) && Array.isArray(popular[0])) { popular = popular.map((p, i) => ({id:`legacy-${i}-${String(p[0]).toLowerCase().replace(/\W+/g,'-')}`, title:p[0], desc:p[1], tags:[p[2],p[3]], tone:p[4], url:p[5]})); save('popular', popular); }
popular = cleanPopularList(popular);

function safeURL(value) { try { const u = new URL(String(value)); return ['http:','https:'].includes(u.protocol) ? u.href : '#'; } catch { return '#'; } }
function normalizeCategory(value) { const key = String(value || '').toLowerCase(); const map = {work:'code',create:'ai',fun:'memes',learn:'study',code:'code',ai:'ai',video:'video',study:'study',tools:'tools',memes:'memes',langs:'langs','langs-study':'langs-study',vpn:'vpn',notes:'notes',boards:'boards',design:'design',productivity:'productivity',web:'web',awesome:'awesome',selfhost:'selfhost',misc:'misc'}; return map[key] || 'tools'; }
function resolveCategorySlug(value) {
 const raw = String(value || '').trim();
 if (categories.some(function(c) { return c.slug === raw; })) return raw;
 var to = autoCatRedirect && Object.prototype.hasOwnProperty.call(autoCatRedirect, raw) ? autoCatRedirect[raw] : '';
 if (to && categories.some(function(c) { return c.slug === to; })) return to;
 return normalizeCategory(raw);
}
// Сколько ссылок в категориях: свои + карточки «Из каталога» (они привязаны к категории тегом-слагом). Каждую — один раз.
function countInCats(slugs) {
 var n = resources.filter(function(r) { return slugs.indexOf(r.cat) !== -1; }).length;
 return n + popular.filter(function(p) { return (p.tags || []).some(function(t) { return slugs.indexOf(t) !== -1; }); }).length;
}
function updateStats() { const values = [resources.length + popular.length, categories.length, favorites.size]; document.querySelectorAll('.stats p b').forEach((el, i) => { el.textContent = values[i]; }); }
function getDescendantSlugs(slug) {
  var result = [slug];
  var stack = [slug];
  while (stack.length) {
   var cur = stack.pop();
   categories.filter(function(c) { return c.parent === cur; }).forEach(function(child) {
    if (result.indexOf(child.slug) !== -1) return; // цикл родителей (кривой импорт) вешал вкладку
    result.push(child.slug); stack.push(child.slug);
   });
  }
  return result;
 }
function isUserCategory(c) { return !defaultCategories.some(function(base) { return base.slug === c.slug; }); }
function isSidebarPinned(c) { return c.pin !== false; }
function saveCategories() { save('categories', categories); }
function orderedDirectoryCategories() {
 var bySlug = {};
 categories.forEach(function(c) { bySlug[c.slug] = c; });
 var ordered = [];
 categoryDirectoryOrder.forEach(function(slug) { if (bySlug[slug] && !bySlug[slug].parent) { ordered.push(bySlug[slug]); delete bySlug[slug]; } });
 categories.forEach(function(c) { if (!c.parent && bySlug[c.slug]) { ordered.push(c); delete bySlug[c.slug]; } });
 return ordered;
}
function rememberCategory(slug) {
 recentCategories = [slug].concat(recentCategories.filter(function(item) { return item !== slug; })).slice(0, 20);
 save('recent-categories', recentCategories);
}
function renderCategories() { var visible = categories.filter(function(c) { return !hiddenCategories.has(c.slug) && (!c.parent || hiddenCategories.has(c.parent)); }); var visible2 = visible.filter(function(c) { return !c.parent || !hiddenCategories.has(c.parent); }); var hidden = categories.filter(function(c) { return hiddenCategories.has(c.slug); }); categoryGrid.setAttribute('data-sortable', 'home-cats'); categoryGrid.innerHTML = visible2.map(function(c) { return categoryMarkup(c, false); }).join(''); let panel = document.getElementById('hiddenCategoriesPanel'); if (!panel) {  panel = document.createElement('div');  panel.id = 'hiddenCategoriesPanel';  panel.className = 'hidden-cats';  categoryGrid.parentElement.appendChild(panel); } if (hidden.length) { panel.hidden = false; var restoreAll = hidden.length > 1 ? '<button class="hidden-restore-all" data-restore-all>↻ Вернуть все (' + hidden.length + ')</button>' : ''; panel.innerHTML = '<div class="hidden-head"><h4>Скрытые категории</h4>' + restoreAll + '</div>'; panel.innerHTML += hidden.map(function(c) { return '<button class="hidden-chip" data-cattoggle="' + esc(c.slug) + '">' + iconHTML(c.icon) + ' ' + escapeHTML(c.title) + '</button>'; }).join(''); } else { panel.hidden = true; panel.innerHTML = ''; }}
// Делегирование кликов в скрытой панели категорий (restore-all и cattoggle)
var hiddenPanelRoot = categoryGrid.parentElement;
if (hiddenPanelRoot) {
  hiddenPanelRoot.addEventListener('click', function(ev) {
    if (ev.target.closest('[data-restore-all]')) {
      hiddenCategories.clear(); save('hidden-categories', []); renderCategories(); toast('Все категории возвращены'); return;
    }
    var chip = ev.target.closest('[data-cattoggle]');
    if (chip && ev.target.closest('#hiddenCategoriesPanel')) {
      ev.preventDefault(); ev.stopPropagation();
      var slug = chip.dataset.cattoggle;
      if (hiddenCategories.has(slug)) { hiddenCategories.delete(slug); toast('Категория возвращена'); }
      else { hiddenCategories.add(slug); toast('Категория скрыта'); }
      save('hidden-categories', [].concat(Array.from(hiddenCategories)));
      renderCategories();
    }
  });
}

function renderQuote() { if (!quotes.length) quotes = defaultQuotes.map(function(x) { return x.slice(); }); if (quoteIndex >= quotes.length || quoteIndex < 0) quoteIndex = 0; const q = quotes[quoteIndex] || defaultQuotes[0]; var bq = $('.right-rail blockquote'); bq.classList.remove('q-swap'); void bq.offsetWidth; bq.classList.add('q-swap'); bq.innerHTML = `«${escapeHTML(q[0])}»<cite>— ${escapeHTML(q[1])}</cite><div class="quote-controls"><button id="quotePrev" aria-label="Предыдущая цитата">←</button><button id="quoteEdit">изменить</button><button id="quoteNext" aria-label="Следующая цитата">→</button></div>`; }
function renderRecent() {
 var slug = recentCategories[0];
 var category = categories.find(function(c) { return c.slug === slug; });
 if (category) { renderCategory(category.slug, category.title); return; }
 $('#viewMessage').innerHTML = '<div class="category-header"><h2>Недавнее</h2></div><div class="empty-category">Открой категорию, чтобы она появилась здесь.</div>';
}
function renderCollections() {
 var cards = collections.map(function(collection) {
  var categoryItems = (collection.categorySlugs || []).map(function(slug, index) {
   var cat = categories.find(function(c) { return c.slug === slug; });
   if (!cat) return '';
   return '<div class="collection-category" data-slug="' + escapeHTML(cat.slug) + '"><button class="collection-category-link" data-coll-category="' + escapeHTML(cat.slug) + '">' + iconHTML(cat.icon) + ' ' + escapeHTML(cat.title) + '</button><span class="collection-category-tools"><button class="coll-move" data-coll-up="' + esc(collection.id) + '" data-coll-index="' + index + '" aria-label="Выше">↑</button><button class="coll-move" data-coll-down="' + esc(collection.id) + '" data-coll-index="' + index + '" aria-label="Ниже">↓</button><button data-coll-remove="' + esc(collection.id) + '" data-coll-index="' + index + '" aria-label="Убрать категорию">×</button></span></div>';
  }).join('');
  return '<article class="collection-card"><div class="collection-card-head"><h3>' + escapeHTML(collection.title) + '</h3><div><button class="view-action" data-collection-edit="' + esc(collection.id) + '">изменить</button><button class="view-action danger" data-collection-delete="' + esc(collection.id) + '" aria-label="Удалить коллекцию">×</button></div></div><div class="collection-category-list" data-sortable="coll" data-coll-id="' + esc(collection.id) + '">' + (categoryItems || '<span class="muted">Категории ещё не добавлены</span>') + '</div></article>';
 }).join('');
 $('#viewMessage').innerHTML = '<div class="category-header"><h2>Коллекции</h2><button class="view-action" data-new-collection>＋ Новая коллекция</button></div><p class="cat-count">Собирай несколько категорий в одну подборку. <span class="hint-fine">Перетаскивай их, чтобы поменять порядок.</span><span class="hint-touch">Удерживай и перетаскивай или жми ↑/↓.</span></p><div class="collection-list">' + (cards || '<div class="empty-category">Создай первую коллекцию.</div>') + '</div>';
}
function openCollectionModal(collectionId) {
 var current = collectionId ? collections.find(function(c) { return c.id === collectionId; }) : null;
 var selected = new Set(current ? current.categorySlugs || [] : []);
 modal.innerHTML = '<div class="modal" role="dialog" aria-modal="true"><button class="modal-close" id="collectionModalClose" aria-label="Закрыть">×</button><div class="modal-kicker">KEWBOX / КОЛЛЕКЦИЯ</div><h2>' + (current ? 'Изменить коллекцию' : 'Новая коллекция') + '</h2><form id="collectionForm"><label>Название<input name="title" required maxlength="60" value="' + escapeHTML(current ? current.title : '') + '" placeholder="Например, Учёба"></label><div class="collection-picker">' + categories.map(function(c) { return '<label class="collection-check"><input type="checkbox" name="categories" value="' + escapeHTML(c.slug) + '" ' + (selected.has(c.slug) ? 'checked' : '') + '><span>' + iconHTML(c.icon) + ' ' + escapeHTML(c.title) + '</span></label>'; }).join('') + '</div><div class="modal-actions"><button type="button" class="cancel" id="collectionModalCancel">Отмена</button><button class="submit" type="submit">Сохранить</button></div></form></div>';
 showModal();
 var form = document.getElementById('collectionForm');
 form.querySelectorAll('.collection-check').forEach(function(label) {
  label.addEventListener('click', function(e) {
   if (e.target.tagName === 'INPUT') return;
   e.preventDefault();
   var input = label.querySelector('input');
   input.checked = !input.checked;
  });
 });
 document.getElementById('collectionModalClose').addEventListener('click', closeModal);
 document.getElementById('collectionModalCancel').addEventListener('click', closeModal);
 form.addEventListener('submit', function(e) {
  e.preventDefault();
  var data = new FormData(form);
  var item = { id: current ? current.id : uid(), title: String(data.get('title') || '').trim(), categorySlugs: Array.from(form.querySelectorAll('input[name="categories"]:checked')).map(function(input) { return input.value; }) };
  if (current) collections = collections.map(function(c) { return c.id === current.id ? item : c; }); else collections.push(item);
  save('collections', collections); closeModal(); renderCollections(); toast('Коллекция сохранена');
 });
}
function moveCategory(slug, direction) {
 if (!guardWrite()) return;
 var roots = orderedDirectoryCategories();
 var current = roots.findIndex(function(c) { return c.slug === slug; });
 var target = current + direction;
 if (current < 0 || target < 0 || target >= roots.length) return;
 var order = categoryDirectoryOrder.filter(function(item) { return categories.some(function(c) { return c.slug === item && !c.parent; }); });
 categories.filter(function(c) { return !c.parent && order.indexOf(c.slug) === -1; }).forEach(function(c) { order.push(c.slug); });
 var a = order.indexOf(roots[current].slug); var b = order.indexOf(roots[target].slug);
 var item = order[a]; order[a] = order[b]; order[b] = item;
 categoryDirectoryOrder = order;
 save('category-directory-order', categoryDirectoryOrder);
 renderAllCategories();
}
function showView(view, title) { document.querySelectorAll('.nav-item').forEach((n) => n.classList.toggle('active', n.dataset.view === view)); $('#crumbTitle').textContent = String(title == null ? '' : title).toUpperCase(); const home = view === 'home'; const fullView = view === 'categories' || view === 'favorites' || view === 'collections' || view === 'profile' || view === 'notes'; $('.hero').hidden = !home; $('.search-box').hidden = !home; $('#categoriesSection').hidden = !(home || view === 'favorites' || view === 'recent'); $('#popularSection').hidden = !(home || view === 'favorites' || view === 'recent'); $('#viewMessage').hidden = !fullView; if (view === 'categories') { if (activeCategory) renderCategory(activeCategory, title); else renderAllCategories(); } if (view === 'favorites') {
   $('#categoriesSection').hidden = true;
   $('#popularSection').hidden = true;
   renderFavorites();
 } if (view === 'recent') renderPopular(); if (view === 'collections') { $('#categoriesSection').hidden = true; $('#popularSection').hidden = true; $('#viewMessage').innerHTML = '<h2>Коллекции</h2><p>Создавай тематические подборки из своих ресурсов.</p><button class="view-action" id="newCollection">＋ Новая коллекция</button>'; } if (view === 'profile') { $('#categoriesSection').hidden = true; $('#popularSection').hidden = true; var activeP = profiles.find(function(p) { return p.id === activeProfileId; }) || profiles[0]; var profileCards = profiles.map(function(p) {   var isActive = p.id === activeProfileId;   return '<div class="profile-card-wrap' + (p.shared ? ' is-shared' : '') + '"><button class="profile-card ' + (isActive ? 'selected' : '') + '" data-profile="' + escapeHTML(p.id) + '"><b>' + escapeHTML(p.name) + '</b><span>' + escapeHTML(p.description) + '</span>' + (p.shared ? '<i class="shared-badge">Общее</i>' : '') + (isActive ? '<i class="active-dot"></i>' : '') + '</button>' + (!p.shared && personalProfiles().length > 1 ? '<button class="profile-del" data-profile-del="' + escapeHTML(p.id) + '" aria-label="Удалить профиль">×</button>' : '') + '</div>'; }).join(''); var tools = '<div class="profile-tools"><button class="view-action" data-export>↓ Экспорт JSON</button><label class="view-action file-label">↑ Импорт<input type="file" accept=".json,application/json" id="importFile" hidden></label><label class="view-action file-label" id="importBookmarksLabel">↑ Закладки (HTML)<input type="file" accept=".html,.htm,text/html" id="importBookmarks" hidden></label><button class="view-action" data-dupes>🧹 Дубликаты</button><button class="view-action" data-linkcheck>🔗 Мёртвые ссылки' + (isPro() ? '' : ' 🔒') + '</button><button class="view-action danger" data-reset>⚠ Сбросить данные</button></div>'; var head = '<div class="profile-active"><span class="profile-dot ' + escapeHTML(activeP.color || 'lavender') + '"></span><b>' + escapeHTML(activeP.name) + '</b><small>активный профиль</small></div>'; var account = '<div class="account-card"><div class="account-top"><span class="avatar">' + escapeHTML(String(me.username || '?').slice(0, 1).toUpperCase()) + '</span><div><b>' + escapeHTML(me.username) + '</b><small>' + (isPro() ? 'PRO' : 'FREE') + ' тариф' + (isAdmin() ? ' · администратор' : '') + '</small></div></div><div class="account-actions">' + (isAdmin() ? '<button class="view-action" data-view="admin">🛡 Админка</button>' : '') + '<button class="view-action" data-pro>Тарифы</button></div></div>'; $('#viewMessage').innerHTML = '<h2>Профили</h2><p>У каждого человека свои категории, ресурсы, избранное. Кликните по карточке, чтобы сделать её активной.</p>' + account + head + '<div class="profile-list">' + profileCards + '</div>' + tools + '<button class="view-action" id="addProfile">＋ Добавить профиль</button>';} }
function refreshCategorySelect(preferred) {
  var form = $('#resourceForm');
  if (!form) return;
  var sel = form.querySelector('select[name="cat"]');
  if (!sel) return;
  var current = preferred || sel.value;
  function render(parentSlug, depth) {
   var out = '';
   var nodes = categories.filter(function(c) { return (parentSlug == null ? !c.parent : c.parent === parentSlug); });
   nodes.forEach(function(c) {
    var prefix = depth === 0 ? '' : new Array(depth + 1).join('— ') + ' ';
    out += '<option value="' + esc(c.slug) + '">' + prefix + escapeHTML(c.title) + '</option>';
    out += render(c.slug, depth + 1);
   });
   return out;
  }
  sel.innerHTML = render(null, 0);
  var target = current && categories.some(function(c) { return c.slug === current; }) ? current : (sel.options[0] && sel.options[0].value);
  if (target) sel.value = target;
 }
function openModal(mode, preferredCat) { if (mode !== 'quick' && !categories.length) { toast('Сначала создайте категорию'); openNewCategoryModal(); return; } if (!$('#resourceForm')) { modal.innerHTML = modalTemplate; $('#modalClose').addEventListener('click', closeModal); $('#modalCancel').addEventListener('click', closeModal); $('#resourceForm').addEventListener('submit', resourceSubmit); } modalMode = mode; $('#modalTitle').textContent = mode === 'quick' ? 'Добавить быструю ссылку' : 'Добавить ресурс'; if (mode !== 'quick') refreshCategorySelect(preferredCat); [...$('#resourceForm').querySelectorAll('label')].forEach((label, i) => { label.hidden = mode === 'quick' && i > 1; }); showModal(); setTimeout(() => { if (!isCoarsePointer()) modal.querySelector('input').focus(); }, 40); }
function openFavoritesPicker() {
 var popRows = popular.map(function(p) {
  var checked = favorites.has(p.id) ? 'checked' : '';
  return '<label class="fav-pick-row"><input type="checkbox" data-favpick-id="' + escapeHTML(p.id) + '" data-favpick-kind="popular" ' + checked + '><span><b>' + escapeHTML(p.title) + '</b><small>' + escapeHTML(p.url) + '</small></span></label>';
 }).join('');
 var userRows = resources.map(function(r) {
  var checked = favorites.has(r.id) ? 'checked' : '';
  return '<label class="fav-pick-row"><input type="checkbox" data-favpick-id="' + escapeHTML(r.id) + '" data-favpick-kind="user" ' + checked + '><span><b>' + escapeHTML(r.title) + '</b><small>' + escapeHTML(r.url) + '</small></span></label>';
 }).join('');
 modal.innerHTML = '<div class="modal fav-picker-modal" role="dialog" aria-modal="true"><button class="modal-close" id="modalClose" aria-label="Закрыть">×</button><div class="modal-kicker">KEWBOX / ИЗБРАННОЕ</div><h2>Выбери ресурсы</h2><div class="fav-picker-list">' + (popRows ? '<h3 class="resources-head" style="margin-top:0;border-top:0;padding-top:0">Из каталога</h3>' + popRows : '') + (userRows ? '<h3 class="resources-head">Мои ресурсы</h3>' + userRows : '') + '</div><div class="modal-actions"><button type="button" class="cancel" id="favPickCancel">Готово</button></div></div>';
 showModal();
 var form = modal.querySelector('.modal');
 form.addEventListener('change', function(ev) {
  var cb = ev.target;
  if (cb && cb.matches('input[data-favpick-id]')) {
   if (cb.checked) favorites.add(cb.dataset.favpickId); else favorites.delete(cb.dataset.favpickId);
   save('favorites', [].concat(Array.from(favorites)));
   updateStats();
  }
 });
 document.getElementById('modalClose').addEventListener('click', closeModal);
 document.getElementById('favPickCancel').addEventListener('click', function() { closeModal(); renderFavorites(); });
}
function openProfileModal() { var tones = ['mint','lavender','peach','powder','gold','green']; var toneButtons = tones.map(function(t) { return '<button type="button" class="tone-pick ' + t + (t === 'lavender' ? ' selected' : '') + '" data-tone="' + t + '" aria-label="' + t + '"></button>'; }).join(''); modal.innerHTML = '<div class="modal" role="dialog" aria-modal="true"><button class="modal-close" id="modalClose" aria-label="Закрыть">×</button><div class="modal-kicker">KEWBOX / НОВЫЙ ПРОФИЛЬ</div><h2>Добавить профиль</h2><form id="profileForm"><label>Имя профиля<input name="name" required maxlength="40" placeholder="Например, Друг"></label><label>Описание<input name="description" maxlength="80" placeholder="Личная коллекция"></label><label>Цвет<div class="tone-grid" id="profileToneGrid">' + toneButtons + '</div><input type="hidden" name="color" id="profileColor" value="lavender"></label><div class="modal-actions"><button type="button" class="cancel" id="profileCancel">Отмена</button><button class="submit" type="submit">Создать профиль →</button></div></form></div>'; showModal(); var form = $('#profileForm'); var colorInput = $('#profileColor'); var tp = form.querySelectorAll('.tone-pick'); for (var i2 = 0; i2 < tp.length; i2++) { (function(b) { b.addEventListener('click', function() { colorInput.value = b.dataset.tone; for (var j2 = 0; j2 < tp.length; j2++) { tp[j2].classList.toggle('selected', tp[j2] === b); } }); })(tp[i2]); } form.addEventListener('submit', function(e) { e.preventDefault(); if (!isPro() && personalProfiles().length >= myLimits().personalProfiles) { closeModal(); openProModal('Больше одного личного профиля — это тариф PRO'); return; } var f = new FormData(form);  var slug = 'p-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8);  profiles.push({ id: slug, name: f.get('name').trim(), description: (f.get('description') || '').trim() || 'Личный профиль', color: f.get('color') || 'lavender', empty: true });  activeProfileId = slug; var svP = Promise.all([saveGlobal('profiles', profiles), saveGlobal('active-profile', activeProfileId)]); closeModal(); try { sessionStorage.setItem('kewbox:pending-toast', 'Профиль создан и активен: ' + profiles[profiles.length - 1].name); } catch (ex) {} svP.then(function() { location.reload(); }, function() { location.reload(); }); }); $('#modalClose').addEventListener('click', closeModal); $('#profileCancel').addEventListener('click', closeModal); if (!isCoarsePointer()) form.querySelector('input').focus();}


document.querySelectorAll('.search-box kbd').forEach(function(el) { el.remove(); });
renderCategories(); renderPopular(); renderLinks(); renderQuote(); updateStats();
document.querySelectorAll('a[target="_blank"]').forEach((a) => { a.rel = 'noopener noreferrer'; }); const dateText = new Intl.DateTimeFormat('ru-RU', {day:'2-digit', month:'2-digit', year:'2-digit'}).format(new Date()).replace(/\./g,'.'); document.querySelector('.top-meta').childNodes.forEach((node) => { if (node.nodeType === Node.TEXT_NODE && node.textContent.includes('13.09.26')) node.textContent = node.textContent.replace('13.09.26', dateText); });
$('#addSide').setAttribute('aria-label','Добавить категорию'); $('#addQuick').setAttribute('aria-label','Добавить быструю ссылку'); $('#manageLinks').setAttribute('aria-label','Настроить быстрые ссылки'); $('#themeToggle').setAttribute('aria-label','Переключить тему'); $('#modalClose').setAttribute('aria-label','Закрыть окно');
$('#search').addEventListener('input', (e) => syncSearch(e.target.value)); $('#globalSearch').addEventListener('input', (e) => syncSearch(e.target.value));
document.addEventListener('keydown', (e) => { if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k' && !['INPUT','TEXTAREA','SELECT'].includes(document.activeElement.tagName)) { e.preventDefault(); $('#search').focus(); } if (e.key === 'Escape') closeModal(); });
modal.addEventListener('keydown',(e)=>{if(e.key!=='Tab')return;const focusable=[...modal.querySelectorAll('button,input,textarea,select,[href]')].filter((x)=>!x.hidden);if(!focusable.length)return;const first=focusable[0],last=focusable[focusable.length-1];if(e.shiftKey&&document.activeElement===first){e.preventDefault();last.focus();}else if(!e.shiftKey&&document.activeElement===last){e.preventDefault();first.focus();}});
document.querySelectorAll('.nav-item').forEach((b) => b.addEventListener('click', () => { if (b.dataset.view === 'categories') activeCategory = null; showView(b.dataset.view, b.querySelector('span').textContent); }));
document.querySelectorAll('.category-nav button[data-filter]').forEach((b) => b.addEventListener('click', () => { try {   activeCategory = normalizeCategory(b.dataset.filter);   showView('categories', b.querySelector('span').textContent); } catch (err) {   console.error('category-nav click failed', err);   const v = document.getElementById('viewMessage');   if (v) { v.hidden = false; v.innerHTML = '<h2>' + esc(b.querySelector('span').textContent) + '</h2><p>Не удалось открыть категорию: ' + esc(err && err.message) + '</p>'; } }}));
$('#viewMessage').addEventListener('click', function(e) {
 var up = e.target.closest('[data-cat-up]');
 var down = e.target.closest('[data-cat-down]');
 if (up || down) { e.preventDefault(); e.stopPropagation(); moveCategory((up || down).dataset.catUp || (up || down).dataset.catDown, up ? -1 : 1); return; }
 var pin = e.target.closest('[data-pincat]');
 if (pin) {
  e.preventDefault(); e.stopPropagation();
  var pinCat = categories.find(function(c) { return c.slug === pin.dataset.pincat; });
  if (!pinCat) return;
  pinCat.pin = !isSidebarPinned(pinCat); saveCategories();
  if (pinCat.pin) restorePinnedCategories(); else { var pinButton = document.querySelector('.category-nav button[data-filter="' + CSS.escape(pinCat.slug) + '"]'); if (pinButton) pinButton.remove(); }
  renderAllCategories(); refreshSidebarEditButtons(); toast(pinCat.pin ? 'Категория закреплена' : 'Категория откреплена'); return;
 }
 var editC = e.target.closest('[data-editcat]');
 if (editC) { e.preventDefault(); e.stopPropagation(); e.stopImmediatePropagation(); openCategoryModal({ edit: editC.dataset.editcat }); return; }
 var del = e.target.closest('[data-deletecat]');
 if (del) { e.preventDefault(); e.stopPropagation(); e.stopImmediatePropagation(); deleteCategory(del.dataset.deletecat, del.closest('.category-card,.subcat-item')); return; }
 var toggle = e.target.closest('[data-cattoggle]');
 if (toggle) { e.preventDefault(); e.stopPropagation(); var hiddenSlug = toggle.dataset.cattoggle; if (hiddenCategories.has(hiddenSlug)) hiddenCategories.delete(hiddenSlug); else hiddenCategories.add(hiddenSlug); save('hidden-categories', Array.from(hiddenCategories)); renderAllCategories(); toast(hiddenCategories.has(hiddenSlug) ? 'Убрано из быстрого доступа' : 'Добавлено в быстрый доступ'); return; }
 var dirCard = e.target.closest('.category-card');
 if (dirCard && !e.target.closest('.category-manage-bar')) { e.preventDefault(); activeCategory = dirCard.dataset.category; rememberCategory(activeCategory); var dcat = categories.find(function(c) { return c.slug === activeCategory; }); showView('categories', dcat ? dcat.title : activeCategory); return; }
 var addCategory = e.target.closest('[data-add-category]');
 if (addCategory) { e.preventDefault(); openNewCategoryModal(); return; }
});
categoryGrid.addEventListener('click', function(e) {
 var orderUp = e.target.closest('[data-cat-up]');
 var orderDown = e.target.closest('[data-cat-down]');
 if (orderUp || orderDown) {
  e.preventDefault(); e.stopPropagation();
  moveCategory((orderUp || orderDown).dataset.catUp || (orderUp || orderDown).dataset.catDown, orderUp ? -1 : 1);
  return;
 }
 var pin = e.target.closest('[data-pincat]');
 if (pin) {
  e.preventDefault(); e.stopPropagation();
  var pinCat = categories.find(function(c) { return c.slug === pin.dataset.pincat; });
  if (pinCat) {
   pinCat.pin = !isSidebarPinned(pinCat);
   saveCategories();
   if (pinCat.pin) restorePinnedCategories();
   else { var pinnedBtn = document.querySelector('.category-nav button[data-filter="' + CSS.escape(pinCat.slug) + '"]'); if (pinnedBtn) pinnedBtn.remove(); }
   refreshSidebarEditButtons();
   renderCategories();
   toast(pinCat.pin ? 'Категория добавлена в сайдбар' : 'Категория откреплена');
  }
  return;
 }
 var editCat = e.target.closest('[data-editcat]');
  if (editCat) { e.preventDefault(); e.stopPropagation(); openCategoryModal({ edit: editCat.dataset.editcat }); return; }
  var delCat = e.target.closest('[data-deletecat]');
  if (delCat) { e.preventDefault(); e.stopPropagation(); deleteCategory(delCat.dataset.deletecat, delCat.closest('.category-card')); return; }
  var tog = e.target.closest('[data-cattoggle]');
 if (tog) {
  e.preventDefault(); e.stopPropagation();
  var slug = tog.dataset.cattoggle;
  var card = tog.closest('.category-card');
  var willHide = !hiddenCategories.has(slug);
  if (card && willHide) {
   card.classList.add('is-removing');
   setTimeout(function() { hiddenCategories.add(slug); save('hidden-categories', [].concat(Array.from(hiddenCategories))); renderCategories(); toast('Категория скрыта из быстрого доступа'); }, 220);
  } else if (card) {
   card.classList.add('is-restoring');
   setTimeout(function() { hiddenCategories.delete(slug); save('hidden-categories', [].concat(Array.from(hiddenCategories))); renderCategories(); toast('Категория вернута'); }, 220);
  } else if (willHide) { hiddenCategories.add(slug); save('hidden-categories', [].concat(Array.from(hiddenCategories))); renderCategories(); }
  else { hiddenCategories.delete(slug); save('hidden-categories', [].concat(Array.from(hiddenCategories))); renderCategories(); }
  return;
 }
 var card2 = e.target.closest('.category-card');
 if (card2) { activeCategory = card2.dataset.category; rememberCategory(activeCategory); showView('categories', card2.querySelector('h3').textContent); }
});
$('#allCategories').addEventListener('click', () => { activeCategory = null; syncSearch(''); showView('categories','Категории'); }); $('#showAllPopular').addEventListener('click', () => { popularPage = 0; showView('recent','Популярное'); });
$('#addSide').addEventListener('click', () => openNewCategoryModal()); $('#addQuick').addEventListener('click', () => openModal('quick')); $('#modalClose').addEventListener('click', closeModal); $('#modalCancel').addEventListener('click', closeModal);
function resourceSubmit(e) { e.preventDefault(); const f = new FormData(e.target); const title = f.get('title').trim(); const url = safeURL(f.get('url').trim()); if (url === '#') return toast('Нужна ссылка http:// или https://'); const desc = f.get('desc').trim() || 'Новый ресурс в твоей коллекции.'; if (modalMode !== 'quick' && resources.some(function(r) { return window.KewBookmarks.urlKey(r.url) === window.KewBookmarks.urlKey(url); })) return toast('Уже в коллекции: ' + url); if (modalMode === 'quick') { links.push([title,url,title[0] || '◉']); save('links',links); renderLinks(); toast('Быстрая ссылка добавлена'); } else { if (!isPro() && !isReadonlyProfile() && resources.length >= myLimits().resources) { closeModal(); openProModal('Бесплатно можно хранить ' + myLimits().resources + ' ресурсов'); return; } if (isReadonlyProfile() && !isAdmin()) { closeModal(); toast('Общий профиль пополняет администратор'); return; } var catVal = resolveCategorySlug(f.get('cat')); var newTags = parseTags(f.get('tags')); if (customLimitHit('customTags', customTagsOf(resources), newTags.filter(function(x) { return BASE_TAGS.indexOf(x) === -1; }))) { closeModal(); openProModal(customLimitMsg('тегов', 'customTags')); return; } resources.push({id:uid(),title,url,desc,cat:catVal,tags:newTags,status:'',added:Date.now()}); save('resources',resources); renderCategories(); updateStats(); if (activeCategory && !$('#viewMessage').hidden) { var ac = categories.find(function(c) { return c.slug === activeCategory; }); renderCategory(activeCategory, ac ? ac.title : activeCategory); } toast('Ресурс добавлен в ' + (categories.find(function(c) { return c.slug === catVal; }) || {title:catVal}).title); } e.target.reset(); closeModal(); }
$('#resourceForm').addEventListener('submit', resourceSubmit);
quickLinks.addEventListener('click', (e) => { const ed = e.target.closest('[data-link-edit]'); if (ed) { e.preventDefault(); openLinkEditModal(+ed.dataset.linkEdit); return; } const del = e.target.closest('[data-delete]'); if (del) { e.preventDefault(); deleteLink(+del.dataset.delete, del.closest('.quick-row')); } });
popularGrid.addEventListener('click', (e) => { const prev = e.target.closest('.popular-prev'); if (prev) { popularPage = Math.max(0, popularPage - 1); renderPopular(); pageTurn(); return; } const next = e.target.closest('.popular-next'); if (next) { popularPage += 1; renderPopular(); pageTurn(); return; } const fav = e.target.closest('[data-favorite]'); if (fav) { const item = popular.find((p) => p.id === fav.dataset.favorite); if (item) { favorites.has(item.id) ? favorites.delete(item.id) : favorites.add(item.id); save('favorites', [...favorites]); fav.classList.toggle('active', favorites.has(item.id)); updateStats(); } return; } const pe = e.target.closest('[data-popedit]'); if (pe) { e.preventDefault(); e.stopPropagation(); openResourceEditModal('pop', pe.dataset.popedit); return; } const del = e.target.closest('[data-popdelete]'); if (del) { e.preventDefault(); e.stopPropagation(); deletePopular(del.dataset.popdelete, del.closest('.popular-card')); } });
function isFavoritesView() { var h = document.querySelector('#viewMessage .category-header h2'); return !$('#viewMessage').hidden && !!h && h.textContent === 'Избранное'; }
$('#viewMessage').addEventListener('click', function(e) {
 var uEdit = e.target.closest('[data-user-edit]');
 if (uEdit) { e.preventDefault(); openResourceEditModal('user', uEdit.dataset.userEdit); return; }
 var pEdit = e.target.closest('[data-popedit]');
 if (pEdit) { e.preventDefault(); e.stopPropagation(); openResourceEditModal('pop', pEdit.dataset.popedit); return; }
 var catStar = e.target.closest('[data-favorite]');
 if (catStar) {
  e.preventDefault();
  var cid = catStar.dataset.favorite;
  var had = favorites.has(cid);
  if (had) favorites.delete(cid); else favorites.add(cid);
  save('favorites', [].concat(Array.from(favorites)));
  var cardEl = catStar.closest('.popular-card');
  if (had && isFavoritesView() && cardEl) { cardEl.classList.add('is-removing'); setTimeout(function() { renderFavorites(); renderPopular(); updateStats(); }, 220); }
  else { catStar.classList.toggle('active', !had); catStar.setAttribute('aria-label', !had ? 'Убрать из избранного' : 'Добавить в избранное'); renderPopular(); updateStats(); }
  toast(had ? 'Убрано из избранного' : 'Добавлено в избранное');
  return;
 }
 var catDel = e.target.closest('[data-popdelete]');
 if (catDel) { e.preventDefault(); e.stopPropagation(); deletePopular(catDel.dataset.popdelete, catDel.closest('.popular-card')); return; }
 var favToggle = e.target.closest('[data-user-fav]');
 if (favToggle) {
  var id = favToggle.dataset.userFav;
  if (favorites.has(id)) favorites.delete(id); else favorites.add(id);
  save('favorites', [].concat(Array.from(favorites)));
  var inFavNow = !$('#viewMessage').hidden && document.querySelector('.category-header h2') && document.querySelector('.category-header h2').textContent === 'Избранное';
  if (inFavNow) renderFavorites();
  else {
   var row = favToggle.closest('.user-resource,.user-card'); if (row) row.classList.toggle('is-fav', favorites.has(id));
   favToggle.setAttribute('aria-label', favorites.has(id) ? 'Убрать из избранного' : 'В избранное'); if (favToggle.classList.contains('popular-star')) favToggle.classList.toggle('active', favorites.has(id)); else favToggle.textContent = favorites.has(id) ? '★' : '☆';
  }
  updateStats();
  toast(favorites.has(id) ? 'Добавлено в избранное' : 'Убрано из избранного');
  return;
 }
 var favPick = e.target.closest('[data-fav-pick]');
 if (favPick) { openFavoritesPicker(); return; }
 var favAdd = e.target.closest('[data-fav-add]');
 if (favAdd) { openModal('resource'); return; }
 var mvBtn = e.target.closest('[data-move-res]');
 if (mvBtn) { openMoveResourcesModal(mvBtn.dataset.moveRes); return; }
 var subBtn = e.target.closest('[data-add-subcat]');
 if (subBtn) { openNewCategoryModalWithParent(activeCategory); return; }
 var goBtn = e.target.closest('[data-cat-go]');
 if (goBtn) { var gs = goBtn.dataset.catGo, gc = categories.find(function(c) { return c.slug === gs; }); activeCategory = gs; rememberCategory(gs); showView('categories', gc ? gc.title : gs); return; }
 if (e.target.closest('[data-cat-root]')) { activeCategory = null; showView('categories', 'Категории'); return; }
 var subItem = e.target.closest('.subcat-item');
 if (subItem) { activeCategory = subItem.dataset.category; var ct2 = categories.find(function(c) { return c.slug === subItem.dataset.category; }); showView('categories', ct2 ? ct2.title : subItem.dataset.category); return; }
 var addBtn = e.target.closest('[data-add-in-cat]');
 if (addBtn) { openModal('resource', activeCategory); return; }
 var b = e.target.closest('[data-user-delete]');
 if (!b) return;
 deleteResource(b.dataset.userDelete, b.closest('.user-resource,.user-card'));
});
quickLinks.addEventListener('mouseenter',()=>quickLinks.classList.add('manage-mode')); quickLinks.addEventListener('mouseleave',()=>quickLinks.classList.remove('manage-mode')); $('#manageLinks').addEventListener('click',()=>{quickLinks.classList.toggle('manage-mode');toast('Режим настройки переключён');});
$('.right-rail blockquote').addEventListener('click',(e)=>{if(e.target.id==='quotePrev')quoteIndex=(quoteIndex+quotes.length-1)%quotes.length;if(e.target.id==='quoteNext')quoteIndex=(quoteIndex+1)%quotes.length;if(e.target.id==='quoteEdit'){const q=quotes[quoteIndex];$('.right-rail blockquote').innerHTML=`<textarea class="quote-edit" id="quoteText">${escapeHTML(q[0])}</textarea><input class="quote-edit" id="quoteAuthor" value="${escapeHTML(q[1])}"><div class="quote-controls"><button id="quoteCancel">отмена</button><button id="quoteSave">сохранить</button></div>`;return;}if(e.target.id==='quoteSave'){quotes[quoteIndex]=[$('#quoteText').value.trim()||quotes[quoteIndex][0],$('#quoteAuthor').value.trim()||'Kew'];save('quotes',quotes);}if(e.target.id==='quoteCancel'||e.target.id==='quoteSave')renderQuote();else renderQuote();});
document.body.addEventListener('click', function(e) { if (e.target.id === 'addProfile') { if (!isPro() && personalProfiles().length >= myLimits().personalProfiles) { openProModal('Больше одного личного профиля — это тариф PRO'); return; } openProfileModal(); } var logoutBtn = e.target.closest('[data-logout]'); if (logoutBtn) { logout(); return; } var proBtn = e.target.closest('[data-pro]'); if (proBtn) { openProModal('Сравнение тарифов'); return; } var adminBtn = e.target.closest('[data-view="admin"]:not(body)'); if (adminBtn) { showView('admin', 'Админка'); return; } if (e.target.closest('[data-profile]') && !e.target.closest('[data-profile-del]')) {  var p = profiles.find(function(x) { return x.id === e.target.closest('[data-profile]').dataset.profile; });  if (p && p.id !== activeProfileId) { activeProfileId = p.id; var svA = saveGlobal('active-profile', activeProfileId); try { sessionStorage.setItem('kewbox:pending-toast', 'Активен профиль: ' + p.name); } catch (ex) {} svA.then(function() { location.reload(); }, function() { location.reload(); }); return; } } var delBtn = e.target.closest('[data-profile-del]'); if (delBtn) { e.stopPropagation(); deleteProfile(delBtn.dataset.profileDel, delBtn.closest('.profile-card-wrap')); return; } var exp = e.target.closest('[data-export]'); if (exp) {  e.preventDefault();  var data = { version: 2, profile: activeProfileId, popular: popular, resources: resources, categories: categories, collections: collections, favorites: [].concat(Array.from(favorites)), links: links, quotes: quotes, hidden: [].concat(Array.from(hiddenCategories)), tasks: isReadonlyProfile() ? [] : tasks, boards: isReadonlyProfile() ? [] : boards, 'custom-statuses': customStatuses, 'category-order': categoryDirectoryOrder, exportedAt: new Date().toISOString() };  var blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });  var a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = 'kewbox-' + activeProfileId + '.json'; document.body.appendChild(a); a.click(); document.body.removeChild(a);  toast('Экспорт готов'); } var rst = e.target.closest('[data-reset]'); if (rst) {  e.preventDefault();  if (!window.confirm('Сбросить ВСЕ данные активного профиля? Категории останутся.')) return;  ['popular','resources','favorites','links','quotes','hidden-categories'].forEach(function(k) { try { localStorage.removeItem(ns(k)); } catch(e) {} });  location.reload(); } if (e.target.id === 'newCollection') toast('Форма новой коллекции скоро появится');});function hasUnsafeScheme(u) { if (u == null || u === '') return false; if (typeof u !== 'string') return true; try { var p = new URL(u).protocol; return p !== 'http:' && p !== 'https:'; } catch (e) { return false; } }
function handleImport(file) {
 if (!guardWrite()) return;
 if (file.size > 5 * 1024 * 1024) { toast('Файл слишком большой (максимум 5 МБ)'); return; }
 var r = new FileReader();
 r.onload = function() {
  var data;
  try { data = JSON.parse(r.result); } catch (e) { toast('Это не JSON-файл'); return; }
  if (!data || typeof data !== 'object' || Array.isArray(data)) { toast('Неверный формат файла'); return; }
  var keys = ['popular', 'resources', 'categories', 'collections', 'favorites', 'links', 'quotes', 'hidden', 'tasks', 'boards', 'custom-statuses', 'category-order'];
  if (!keys.some(function(k) { return Array.isArray(data[k]); })) { toast('В файле нет данных Kewbox'); return; }
  var pName = (activeProfile() && activeProfile().name) || activeProfileId;
  if (!window.confirm('Импорт в профиль «' + pName + '». Данные в нём будут заменены. Продолжить?')) return;
  var jobs = [], quotaCut = 0, urlCut = 0, MAX_POPULAR = 500, MAX_ITEMS = 5000, t0 = Date.now();
  try {
   if (Array.isArray(data.categories)) {
    var seenSlugs = {};
    var cats = data.categories.filter(function(c) { return c && typeof c === 'object' && isStr(c.slug) && /^[A-Za-z0-9_-]{1,80}$/.test(c.slug) && isStr(c.title) && !seenSlugs[c.slug] && (seenSlugs[c.slug] = true); }).slice(0, MAX_ITEMS).map(function(c) { return Object.assign({}, c, { count: Math.max(0, Math.floor(+c.count) || 0) }); });
    jobs.push(save('categories', cats));
   }
   if (Array.isArray(data.popular)) jobs.push(save('popular', cleanPopularList(data.popular).slice(0, MAX_POPULAR)));
   if (Array.isArray(data.resources)) {
    var rs = cleanResourceList(data.resources).filter(function(x) { var bad = hasUnsafeScheme(x.url); if (bad) urlCut++; return !bad; }).slice(0, MAX_ITEMS);
    var lim = myLimits().resources;
    if (!isPro() && !isReadonlyProfile() && lim != null && rs.length > lim) { quotaCut = rs.length - lim; rs = rs.slice(0, lim); }
    jobs.push(save('resources', rs));
   }
   if (Array.isArray(data.collections)) jobs.push(save('collections', data.collections.filter(function(c) { return c && typeof c === 'object' && !Array.isArray(c) && isStr(c.id) && /^[A-Za-z0-9_-]{1,80}$/.test(c.id); }).slice(0, MAX_ITEMS)));
   if (Array.isArray(data.favorites)) jobs.push(save('favorites', data.favorites.filter(isStr).slice(0, MAX_ITEMS)));
   if (Array.isArray(data.links)) jobs.push(save('links', cleanLinkList(data.links).slice(0, 200)));
   if (Array.isArray(data.quotes)) jobs.push(save('quotes', cleanQuoteList(data.quotes).slice(0, 500)));
   if (Array.isArray(data['category-order'])) jobs.push(save('category-directory-order', data['category-order'].filter(isStr).slice(0, MAX_ITEMS)));
   if (Array.isArray(data.hidden)) jobs.push(save('hidden-categories', data.hidden.filter(isStr)));
   if (Array.isArray(data['custom-statuses'])) jobs.push(save('custom-statuses', data['custom-statuses'].filter(isStr).slice(0, 100)));
   if (!isReadonlyProfile()) {
    if (Array.isArray(data.boards)) jobs.push(save('boards', data.boards.filter(function(b) { return b && typeof b === 'object' && isStr(b.id) && isStr(b.name); }).slice(0, 100)));
    if (Array.isArray(data.tasks)) jobs.push(save('tasks', data.tasks.filter(function(t) { return t && typeof t === 'object' && !Array.isArray(t); }).slice(0, MAX_ITEMS)));
   }
  } catch (e) { console.error(e); toast('Не удалось импортировать'); return; }
  var msg = quotaCut ? 'Импортировано не всё: лимит FREE — ' + myLimits().resources + ' ресурсов, не поместилось ' + quotaCut : urlCut ? 'Импорт выполнен · пропущено ссылок с небезопасным адресом: ' + urlCut : 'Импорт в профиль «' + pName + '» выполнен';
  try { sessionStorage.setItem('kewbox:pending-toast', msg); } catch (e) {}
  function done() {
   if (lastQuotaAt >= t0) try { sessionStorage.setItem('kewbox:pending-toast', 'Импорт выполнен не полностью: часть данных не помещается в лимиты FREE'); } catch (e) {}
   location.reload();
  }
  Promise.all(jobs).then(done, done);
 };
 r.readAsText(file);
}document.addEventListener('change', function(e) { if (e.target && e.target.id === 'importFile' && e.target.files && e.target.files[0]) { handleImport(e.target.files[0]); e.target.value = ''; } });
function applyTheme(dark) {
 document.body.classList.toggle('dark-theme', !!dark);
 var tb = document.getElementById('themeToggle');
 if (tb) tb.textContent = dark ? '☾' : '☼';
 updateThemeColorMeta();
 if (typeof refreshStyleMenu === 'function') refreshStyleMenu();
}
function setTheme(dark, silent) {
 applyTheme(dark);
 saveGlobal('theme', dark ? 'dark' : 'light');
 if (!silent) toast('Тема переключена');
}
$('#themeToggle').addEventListener('click', function() { setTheme(!document.body.classList.contains('dark-theme')); });
var INTERFACE_STYLES = [
 { id:'classic',   name:'Классика',  desc:'бумага и шалфей',  light:['#e7e4dc','#4f7a62'], dark:['#101512','#9eb9aa'] },
 { id:'reference', name:'Океан',     desc:'бирюза и градиент', light:['#e4eeec','#17807c'], dark:['#071315','#4fc3b8'] },
 { id:'midnight',  name:'Индиго',    desc:'сумерки и фиолет',  light:['#ebe9f4','#5b50d6'], dark:['#0e0d1c','#8f84ff'] },
 { id:'sunset',    name:'Закат',     desc:'тёплая терракота',  light:['#f5ebe2','#c9532f'], dark:['#1b1210','#ff8a5c'] },
 { id:'rose',      name:'Сакура',    desc:'розовый и сирень',  light:['#f7ecef','#bf3f6f'], dark:['#1a1015','#ff7fa8'] },
 { id:'graphite',  name:'Графит',    desc:'строгий монохром',  light:['#f1f1ef','#151515'], dark:['#0e0e0e','#f2f2f2'] },
 { id:'forest',    name:'Лес',       desc:'мох и зелень',      light:['#e6ede3','#2e7d4f'], dark:['#0d1510','#5fd08a'] },
 { id:'azure',     name:'Лазурь',    desc:'холодный синий',    light:['#e6eff7','#1b6fb8'], dark:['#08131d','#5aa9ff'] },
 { id:'lemon',     name:'Лимон',     desc:'солнечный жёлтый',  light:['#f6f3dd','#a58b00'], dark:['#151408','#f2d84a'] },
 { id:'coffee',    name:'Кофе',      desc:'тёплая корица',     light:['#efe6dc','#8a5230'], dark:['#150f0b','#d49a6a'] },
 { id:'cherry',    name:'Вишня',     desc:'насыщенный красный',light:['#f7e8e8','#c0262d'], dark:['#1b0d0e','#ff5d66'] },
 { id:'neon',      name:'Неон',      desc:'маджента и циан',   light:['#efecf8','#c4168f'], dark:['#090511','#00f0ff'] },
 { id:'cats',      name:'Лапки',     desc:'тёплые лапки',      light:['#f8eddc','#e07a2f'], dark:['#1a1410','#ffb066'] }
];
var INTERFACE_DESIGNS = [
 { id:'classic',  name:'Классика',   desc:'как было',                 g:'Aa' },
 { id:'bubble',   name:'Пузырь',     desc:'мягкие формы и пружинки',  g:'●' },
 { id:'glass',    name:'Стекло',     desc:'blur, аврора, блики',      g:'◇' },
 { id:'brutal',   name:'Брутализм',  desc:'жирные рамки и тени',      g:'■' },
 { id:'terminal', name:'Консоль',    desc:'моно, свечение, курсор',   g:'>_' },
 { id:'news',     name:'Газета',     desc:'антиква и линейки',        g:'Аа' },
 { id:'neo',      name:'Нео',        desc:'выпуклый мягкий UI',       g:'◐' },
 { id:'pixel',    name:'Пиксель',    desc:'8-бит и ступенчатость',    g:'▦' },
 { id:'bento',    name:'Бенто',      desc:'плитки и подсветка',       g:'▥' },
 { id:'minimal',  name:'Минимал',    desc:'воздух и тонкие линии',    g:'—' },
 { id:'sketch',   name:'Скетч',      desc:'от руки, в тетради',       g:'✎' },
 { id:'cats',     name:'Котики',     desc:'фото котиков и уют',       g:'🐱' }
];
function normalizeDesignId(id) {
 return INTERFACE_DESIGNS.some(function(x) { return x.id === id; }) ? id : 'classic';
}
function normalizeStyleId(id) {
 if (id === 'current') return 'classic';
 return INTERFACE_STYLES.some(function(x) { return x.id === id; }) ? id : 'classic';
}
function updateThemeColorMeta() {
 var meta = document.querySelector('meta[name="theme-color"]');
 if (!meta) return;
 var st = INTERFACE_STYLES.find(function(x) { return x.id === document.body.dataset.style; }) || INTERFACE_STYLES[0];
 meta.setAttribute('content', document.body.classList.contains('dark-theme') ? st.dark[0] : st.light[0]);
}
function applyInterfaceStyle(style) {
 var id = normalizeStyleId(style);
 document.body.dataset.style = id;
 document.body.classList.remove('reference-style');
 var st = INTERFACE_STYLES.find(function(x) { return x.id === id; });
 var control = document.getElementById('styleToggle');
 if (control) {
  control.textContent = '◈';
  var dz = INTERFACE_DESIGNS.find(function(x) { return x.id === document.body.dataset.design; }) || INTERFACE_DESIGNS[0];
  control.title = 'Оформление: ' + dz.name + ' · ' + st.name;
  control.setAttribute('aria-label', control.title);
  control.setAttribute('aria-haspopup', 'true');
 }
 updateThemeColorMeta();
 refreshStyleMenu();
}
function setInterfaceStyle(id) {
 id = normalizeStyleId(id);
 // Защита не только в меню: авто-смена оформления тоже не должна уводить на платную тему.
 var idx = INTERFACE_STYLES.findIndex(function(x) { return x.id === id; });
 if (!isPro() && idx >= myLimits().themes) {
  var free = INTERFACE_STYLES[0];
  saveGlobal('theme-style', free.id);
  applyInterfaceStyle(free.id);
  toast('Эта тема доступна на тарифе PRO');
  return;
 }
 if (typeof fadeLook === 'function') fadeLook();
 saveGlobal('theme-style', id);
 applyInterfaceStyle(id);
 var st = INTERFACE_STYLES.find(function(x) { return x.id === id; });
 toast('Стиль: ' + st.name);
}
function applyInterfaceDesign(design) {
 document.body.dataset.design = normalizeDesignId(design);
 applyInterfaceStyle(document.body.dataset.style || 'classic');
}
// На FREE открыты только первые дизайны из списка.
function designLimit() { return isPro() ? INTERFACE_DESIGNS.length : Math.max(1, myLimits().designs || 2); }
function setInterfaceDesign(id) {
 id = normalizeDesignId(id);
 if (INTERFACE_DESIGNS.findIndex(function(x) { return x.id === id; }) >= designLimit()) {
  toggleStyleMenu(false); openProModal('Этот дизайн доступен на тарифе PRO'); return;
 }
 if (typeof fadeLook === 'function') fadeLook();
 saveGlobal('theme-design', id);
 applyInterfaceDesign(id);
 var d = INTERFACE_DESIGNS.find(function(x) { return x.id === id; });
 toast('Дизайн: ' + d.name);
}
var styleMenu = document.createElement('div');
styleMenu.className = 'style-menu';
styleMenu.id = 'styleMenu';
styleMenu.setAttribute('role', 'menu');
document.body.appendChild(styleMenu);
function refreshStyleMenu() {
 var dark = document.body.classList.contains('dark-theme');
 var cur = document.body.dataset.style || 'classic';
 var curD = document.body.dataset.design || 'classic';
 var html = '<h4>Дизайн</h4><div class="style-grid cols3">';
 INTERFACE_DESIGNS.forEach(function(d, di) {
  var dLocked = di >= designLimit();
  html += '<button class="style-opt' + (d.id === curD ? ' active' : '') + (dLocked ? ' locked' : '') + '" data-design-id="' + esc(d.id) + '" title="' + (dLocked ? 'Тариф PRO' : d.desc) + '" role="menuitem">' +
   '<span class="dz dz-' + d.id + '" data-g="' + d.g + '"></span><span><b>' + d.name + '</b></span>' + (dLocked ? '<span class="style-lock">🔒</span>' : '') + '</button>';
 });
 html += '</div><h4>Цвета</h4><div class="style-grid cols3">';
 var freeThemes = isPro() ? INTERFACE_STYLES.length : myLimits().themes;
 INTERFACE_STYLES.forEach(function(st, si) {
  var c = dark ? st.dark : st.light;
  // На бесплатном тарифе открыты только первые темы — остальные показываем, но с замком.
  var locked = si >= freeThemes;
  var lockBadge = locked ? '<span class="style-lock">🔒</span>' : '';
  html += '<button class="style-opt' + (st.id === cur ? ' active' : '') + (locked ? ' locked' : '') + '" data-style-id="' + esc(st.id) + '" data-locked="' + (locked ? '1' : '0') + '" title="' + (locked ? 'Тариф PRO' : st.desc) + '" role="menuitem">' +
   '<span class="sw" style="background:' + c[0] + '"><i style="background:' + c[1] + '"></i></span>' +
   '<span><b>' + st.name + '</b></span>' + lockBadge + '</button>';
 });
 html += '</div><div class="style-mode"><button data-mode="light" class="' + (dark ? '' : 'active') + '">☼ Светлая</button><button data-mode="dark" class="' + (dark ? 'active' : '') + '">☾ Тёмная</button></div>';
 var a = (typeof autoCfg !== 'undefined') ? autoCfg : { on: false, minutes: 5, color: true, design: false, mode: false };
 var mins = [1, 2, 5, 10, 15, 30, 60].map(function(m) { return '<option value="' + m + '"' + (a.minutes === m ? ' selected' : '') + '>' + m + ' мин</option>'; }).join('');
 html += '<div class="auto-box"><label class="auto-head"><span>⟳ Авто-смена оформления</span><span class="tgl"><input type="checkbox" data-auto="on"' + (a.on ? ' checked' : '') + '><i></i></span></label>' +
  '<div class="auto-opts' + (a.on ? '' : ' off') + '"><label class="auto-line">Менять каждые <select data-auto="minutes">' + mins + '</select></label>' +
  '<div class="auto-checks"><label><input type="checkbox" data-auto="color"' + (a.color ? ' checked' : '') + '><span>цвет</span></label><label><input type="checkbox" data-auto="design"' + (a.design ? ' checked' : '') + '><span>дизайн</span></label><label><input type="checkbox" data-auto="mode"' + (a.mode ? ' checked' : '') + '><span>светлая/тёмная</span></label></div>' +
  '<button type="button" class="auto-now" data-auto-now>🎲 Сменить сейчас</button></div></div>';
 html += '<div class="auto-box"><label class="auto-head"><span>🌐 Значки сайтов (favicon)</span><span class="tgl"><input type="checkbox" data-fav' + ((typeof faviconsOn === 'undefined' || faviconsOn) ? ' checked' : '') + '><i></i></span></label>' + (isStandaloneApp() ? '' : '<button type="button" class="auto-now" style="margin-top:10px;width:100%" data-install>⤓ Установить как приложение</button>') + '</div>';
 styleMenu.innerHTML = html;
}
function positionStyleMenu() {
 var btn = document.getElementById('styleToggle');
 if (!btn) return;
 var r = btn.getBoundingClientRect();
 var w = styleMenu.offsetWidth || 372;
 styleMenu.style.top = (r.bottom + 8) + 'px';
 styleMenu.style.left = Math.max(8, Math.min(window.innerWidth - w - 8, r.right - w)) + 'px';
}
function toggleStyleMenu(open) {
 var willOpen = typeof open === 'boolean' ? open : !styleMenu.classList.contains('open');
 styleMenu.classList.toggle('open', willOpen);
 if (willOpen) positionStyleMenu();
}
styleMenu.addEventListener('click', function(e) {
 var dOpt = e.target.closest('[data-design-id]');
 if (dOpt) { setInterfaceDesign(dOpt.dataset.designId); return; }
 var opt = e.target.closest('[data-style-id]');
 if (opt) {
  if (opt.dataset.locked === '1') { toggleStyleMenu(false); openProModal('Тема оформления доступна на тарифе PRO'); return; }
  setInterfaceStyle(opt.dataset.styleId); return;
 }
 var mode = e.target.closest('[data-mode]');
 if (mode) setTheme(mode.dataset.mode === 'dark', true);
});
document.addEventListener('click', function(e) {
 if (!styleMenu.classList.contains('open')) return;
 var path = e.composedPath ? e.composedPath() : [];
 if (path.indexOf(styleMenu) !== -1 || e.target.closest('#styleToggle')) return;
 toggleStyleMenu(false);
});
document.addEventListener('keydown', function(e) { if (e.key === 'Escape') toggleStyleMenu(false); });
window.addEventListener('resize', function() { if (styleMenu.classList.contains('open')) positionStyleMenu(); });
var styleToggle = document.getElementById('styleToggle');
if (styleToggle) styleToggle.addEventListener('click', function() { toggleStyleMenu(); });
var savedTheme = loadGlobal('theme', null);
applyTheme(savedTheme === null ? !!(window.matchMedia && matchMedia('(prefers-color-scheme: dark)').matches) : savedTheme === 'dark');
document.body.dataset.design = normalizeDesignId(loadGlobal('theme-design', 'classic'));
if (INTERFACE_DESIGNS.findIndex(function(x) { return x.id === document.body.dataset.design; }) >= designLimit()) document.body.dataset.design = INTERFACE_DESIGNS[0].id;
(function() {
 var id = normalizeStyleId(loadGlobal('theme-style', 'classic'));
 var i = INTERFACE_STYLES.findIndex(function(x) { return x.id === id; });
 applyInterfaceStyle(!isPro() && i >= myLimits().themes ? INTERFACE_STYLES[0].id : id);
})();

// Sidebar edit mode
restorePinnedCategories();

var navEl = document.querySelector('.category-nav');
if (navEl) {
  navEl.addEventListener('click', function(e) {
   if (!document.body.classList.contains('sidebar-editing')) return;
   var btn = e.target.closest('button[data-filter]');
   if (!btn || btn.id === 'addSide') return;
   var del = e.target.closest('[data-sidebar-del]');
   if (del) { e.preventDefault(); e.stopPropagation(); deleteCategory(del.dataset.sidebarDel, btn); return; }
   var ed = e.target.closest('[data-sidebar-edit]');
   if (ed) { e.preventDefault(); e.stopPropagation(); openCategoryModal({ edit: btn.dataset.filter }); return; }
   var pin = e.target.closest('[data-sidebar-pin]');
   if (pin) { e.preventDefault(); e.stopPropagation(); var pinCat = categories.find(function(c) { return c.slug === btn.dataset.filter; }); if (pinCat) { pinCat.pin = false; saveCategories(); flipAll(function() { btn.remove(); renderCategories(); }); toast('Категория откреплена'); } return; }
  });
}
document.addEventListener('click', function(e) {
 if (e.target.closest('#sidebarEditToggle')) { applySidebarEditMode(!document.body.classList.contains('sidebar-editing')); }
});
// Инициализация кнопок редактирования при включении
function persistSidebarOrder() {
 var order = Array.from(document.querySelectorAll('.category-nav button[data-filter]')).map(function(b) { return b.dataset.filter; });
 // Переставляем только пункты сайдбара на их же местах: порядок остальных категорий и карточек на главной не трогаем.
 var by = {}; categories.forEach(function(c) { by[c.slug] = c; });
 var slugs = order.filter(function(x) { return by[x]; });
 var pos = []; categories.forEach(function(c, i) { if (slugs.indexOf(c.slug) !== -1) pos.push(i); });
 var arr = categories.slice(); pos.forEach(function(p, k) { arr[p] = by[slugs[k]]; });
 categories = arr;
 saveCategories();
}
// Reset both the browser cache and the JSON backend before reloading.
document.addEventListener('click', function(e) {
 var reset = e.target.closest('[data-reset]');
 if (!reset) return;
 e.preventDefault();
 e.stopImmediatePropagation();
 if (!reset.dataset.armed) {
  reset.dataset.armed = '1'; reset.dataset.label = reset.textContent; reset.textContent = 'Нажми ещё раз — удалить всё'; reset.classList.add('armed');
  setTimeout(function() { delete reset.dataset.armed; reset.textContent = reset.dataset.label; reset.classList.remove('armed'); }, 4000);
  return;
 }
 var emptyP = !!(activeProfile() && activeProfile().empty);
 var requests = [
  save('categories', emptyP ? [] : defaultCategories.map(function(c) { return Object.assign({}, c); })),
  save('category-directory-order', emptyP ? [] : defaultCategories.map(function(c) { return c.slug; })),
  save('popular', emptyP ? [] : defaultPopular.map(function(p) { return Object.assign({}, p); })),
  save('resources', []),
  save('favorites', []),
  save('collections', []),
  save('recent-categories', []),
  save('links', emptyP ? [] : defaultLinks.map(function(x) { return x.slice(); })),
  save('quotes', [['Лучшее время для создания чего-то нового — сейчас.','Kew'],['Сначала сделай рабочим, потом красивым.','Kew'],['Хорошие инструменты освобождают мысли.','Kew']]),
  save('hidden-categories', [])
 ];
 if (!isReadonlyProfile()) requests.push(save('tasks', []));
 Promise.all(requests).then(function() { location.reload(); }).catch(function() { location.reload(); });
}, true);
// Перерисовываем при любом renderCategories и applySidebarEditMode
var _origRender = renderCategories;
renderCategories = function() { _origRender(); refreshSidebarEditButtons(); };
var _origApply = applySidebarEditMode;
applySidebarEditMode = function(on) { _origApply(on); refreshSidebarEditButtons(); };
var CYRILLIC_TO_LATIN = {'а':'a','б':'b','в':'v','г':'g','д':'d','е':'e','ё':'e','ж':'zh','з':'z','и':'i','й':'i','к':'k','л':'l','м':'m','н':'n','о':'o','п':'p','р':'r','с':'s','т':'t','у':'u','ф':'f','х':'h','ц':'c','ч':'ch','ш':'sh','щ':'sch','ъ':'','ы':'y','ь':'','э':'e','ю':'yu','я':'ya'};
function slugify(value) {
 var s = String(value || '').toLowerCase().trim();
 var out = '';
 for (var i = 0; i < s.length; i++) {
  var ch = s[i];
  if (CYRILLIC_TO_LATIN[ch] != null) { out += CYRILLIC_TO_LATIN[ch]; continue; }
  if (/[a-z0-9]/.test(ch)) { out += ch; continue; }
  out += '-';
 }
 return out.replace(/-+/g, '-').replace(/^-+|-+$/g, '').slice(0, 32);
}
function uniqueSlug(base) {
 if (!base) base = 'cat';
 var slug = base;
 var n = 2;
 while (categories.some(function(c) { return c.slug === slug; })) { slug = base + '-' + n; n++; }
 return slug;
}

// Keep navigation views separate from the home quick-access grid.
var _renderView = showView;
showView = function(view, title) {
 _renderView(view, title);
 if (view === 'recent') {
  $('#categoriesSection').hidden = true;
  $('#popularSection').hidden = true;
  $('#viewMessage').hidden = false;
  renderRecent();
 }
 if (view === 'collections') {
  $('#categoriesSection').hidden = true;
  $('#popularSection').hidden = true;
  $('#viewMessage').hidden = false;
  renderCollections();
 }
};
document.body.addEventListener('click', function(e) {
 var newCollection = e.target.closest('[data-new-collection]');
 if (newCollection) { e.preventDefault(); openCollectionModal(); return; }
 var editCollection = e.target.closest('[data-collection-edit]');
 if (editCollection) { e.preventDefault(); openCollectionModal(editCollection.dataset.collectionEdit); return; }
 var deleteCollection = e.target.closest('[data-collection-delete]');
 if (deleteCollection) {
  e.preventDefault();
  removeCollection(deleteCollection.dataset.collectionDelete, deleteCollection.closest('.collection-card')); return;
 }
 var collectionCategory = e.target.closest('[data-coll-category]');
 if (collectionCategory) {
  e.preventDefault();
  var collectionCat = categories.find(function(c) { return c.slug === collectionCategory.dataset.collCategory; });
  if (collectionCat) { activeCategory = collectionCat.slug; rememberCategory(collectionCat.slug); showView('categories', collectionCat.title); }
  return;
 }
 var collRemove = e.target.closest('[data-coll-remove]');
 var collUp = e.target.closest('[data-coll-up]');
 var collDown = e.target.closest('[data-coll-down]');
 if (collRemove || collUp || collDown) {
  e.preventDefault();
  if (!guardWrite()) return;
  var control = collRemove || collUp || collDown;
  var collection = collections.find(function(c) { return c.id === control.dataset.collRemove || c.id === control.dataset.collUp || c.id === control.dataset.collDown; });
  if (!collection) return;
  var index = Number(control.dataset.collIndex);
  if (collRemove) collection.categorySlugs.splice(index, 1);
  if (collUp && index > 0) { var above = collection.categorySlugs[index - 1]; collection.categorySlugs[index - 1] = collection.categorySlugs[index]; collection.categorySlugs[index] = above; }
  if (collDown && index < collection.categorySlugs.length - 1) { var below = collection.categorySlugs[index + 1]; collection.categorySlugs[index + 1] = collection.categorySlugs[index]; collection.categorySlugs[index] = below; }
  save('collections', collections); renderCollections(); return;
 }
});
document.addEventListener('click', function(e) {
 var navCategory = e.target.closest('.category-nav button[data-filter]');
 if (navCategory && !e.target.closest('[data-sidebar-up],[data-sidebar-down],[data-sidebar-pin],[data-sidebar-del]')) {
  rememberCategory(navCategory.dataset.filter);
 }
 var subCategory = e.target.closest('.subcat-item[data-category]');
 if (subCategory) rememberCategory(subCategory.dataset.category);
}, true);



// Бенто: подсветка карточек следует за курсором
document.addEventListener('mousemove', function(e) {
 if (document.body.dataset.design !== 'bento') return;
 var el = e.target.closest ? e.target.closest('.category-card,.popular-card,.rail-box,.right-rail blockquote') : null;
 if (!el) return;
 var r = el.getBoundingClientRect();
 el.style.setProperty('--mx', (e.clientX - r.left) + 'px');
 el.style.setProperty('--my', (e.clientY - r.top) + 'px');
});

/* =====================================================================
   v4: плавные анимации, удаление без confirm (с «Отменить»), drag-and-drop,
   редактирование, новые иконки, авто-смена оформления
   ===================================================================== */

// ---------- иконки ----------
var ICON_SET = ['💻','🧑‍💻','📚','🎓','✏️','📝','🗂️','📌','🔖','🔗','🌐','🧭','🗺️','🤖','🧠','💡','⚡','🔥','🚀','🛠️','🧰','⚙️','🔐','🛡️','🕵️','☁️','🖥️','📱','⌨️','🎨','🖌️','📐','🎬','🎞️','🎧','🎵','🎮','📷','📰','✉️','💬','📊','📈','🗓️','⏱️','💼','💰','🛒','✈️','🏠','🍳','🏋️','🩺','🧪','🔬','🎯','🧩','⭐','❤️','🧾','📦'];
function isImageIcon(icon) { return String(icon || '').indexOf('data:image') === 0; }
function iconHTML(icon) {
 var s = String(icon || '■');
 if (isImageIcon(s)) return '<img class="cat-icon-img" src="' + escapeHTML(s) + '" alt="" draggable="false">';
 return escapeHTML(s);
}

// ---------- модальные окна ----------
var _closeTimer = null;
function showModal() { clearTimeout(_closeTimer); modal.classList.remove('closing'); modal.classList.add('open'); }
function closeModal() {
 if (!modal.classList.contains('open')) return;
 modal.classList.add('closing');
 clearTimeout(_closeTimer);
 _closeTimer = setTimeout(function() { modal.classList.remove('open', 'closing'); }, 200);
}
function isCoarsePointer() { return !!(window.matchMedia && window.matchMedia('(pointer: coarse)').matches); }
function openFormModal(o) {
 modal.innerHTML = '<div class="modal" role="dialog" aria-modal="true"><button class="modal-close" id="fmClose" aria-label="Закрыть">×</button><div class="modal-kicker">' + o.kicker + '</div><h2>' + o.title + '</h2><form id="fmForm">' + o.body + '<div class="modal-actions"><button type="button" class="cancel" id="fmCancel">Отмена</button><button class="submit" type="submit">' + (o.submit || 'Сохранить') + '</button></div></form></div>';
 showModal();
 var form = document.getElementById('fmForm');
 document.getElementById('fmClose').addEventListener('click', closeModal);
 document.getElementById('fmCancel').addEventListener('click', closeModal);
 form.addEventListener('submit', function(e) { e.preventDefault(); o.onSubmit(new FormData(form), form); });
 if (o.onOpen) o.onOpen(form);
 setTimeout(function() { var f = form.querySelector('input:not([type=hidden]):not([type=checkbox]):not([type=file])'); if (!f) return; /* на тач-экранах автофокус открывает клавиатуру и закрывает форму — только для форм из одного поля */ if (isCoarsePointer() && form.querySelectorAll('input:not([type=hidden]):not([type=checkbox]):not([type=file]):not([type=radio]),textarea,select').length > 1) return; f.focus(); }, 60);
 return form;
}

// ---------- тост (с кнопкой «Отменить») ----------
var _toastTimer = null;
function toast(message, undo) {
 var t = $('#toast');
 clearTimeout(_toastTimer);
 t.textContent = message;
 t.classList.toggle('has-undo', !!undo);
 if (undo) {
  var b = document.createElement('button');
  b.type = 'button'; b.className = 'toast-undo'; b.textContent = 'Отменить';
  b.addEventListener('click', function() { clearTimeout(_toastTimer); t.classList.remove('show'); undo(); });
  t.appendChild(b);
 }
 t.classList.add('show');
 _toastTimer = setTimeout(function() { t.classList.remove('show'); }, undo ? 6500 : 1800);
}

// ---------- плавное удаление / перестановка (FLIP) ----------
var FLIP_SEL = '.category-card,.popular-card,.user-resource,.subcat-item,.quick-row,.collection-card,.collection-category,.profile-card-wrap,.category-nav button[data-filter]';
function flipKey(el) { return (el.dataset.category || el.dataset.id || el.dataset.slug || el.dataset.filter || '') + '|' + el.className.split(' ')[0] + '|' + (el.textContent || '').trim().slice(0, 48); }
function flipAll(mutate) {
 var first = new Map();
 document.querySelectorAll(FLIP_SEL).forEach(function(el) { var r = el.getBoundingClientRect(); if (r.width) first.set(flipKey(el), r); });
 mutate();
 document.querySelectorAll(FLIP_SEL).forEach(function(el) {
  var f = first.get(flipKey(el)); if (!f) return;
  var l = el.getBoundingClientRect(); var dx = f.left - l.left, dy = f.top - l.top;
  if (!dx && !dy) return;
  el.animate([{ transform: 'translate(' + dx + 'px,' + dy + 'px)' }, { transform: 'none' }], { duration: 340, easing: 'cubic-bezier(.2,.8,.2,1)' });
 });
}
function smoothRemove(el, doRemove) {
 if (!el || !el.animate) { doRemove(); return; }
 el.style.pointerEvents = 'none';
 var a = el.animate([{ opacity: 1, transform: 'scale(1)', filter: 'blur(0)' }, { opacity: 0, transform: 'scale(.9) translateY(-6px)', filter: 'blur(3px)' }], { duration: 210, easing: 'ease-in', fill: 'forwards' });
 var done = false;
 function go() { if (done) return; done = true; flipAll(doRemove); }
 a.onfinish = go; setTimeout(go, 320);
}

// ---------- состояние / отмена ----------
function snapState() {
 return JSON.parse(JSON.stringify({ categories: categories, resources: resources, favorites: Array.from(favorites), popular: popular, links: links, collections: collections, hidden: Array.from(hiddenCategories), order: categoryDirectoryOrder, recent: recentCategories, tasks: (typeof tasks !== 'undefined' ? tasks : []) }));
}
function restoreState(s) {
 categories = s.categories; resources = s.resources; favorites = new Set(s.favorites); popular = s.popular; links = s.links; collections = s.collections;
 hiddenCategories = new Set(s.hidden); categoryDirectoryOrder = s.order; recentCategories = s.recent; if (s.tasks && typeof tasks !== 'undefined') { tasks = s.tasks; save('tasks', tasks); }
 save('categories', categories); save('resources', resources); save('favorites', Array.from(favorites)); save('popular', popular); save('links', links);
 save('collections', collections); save('hidden-categories', Array.from(hiddenCategories)); save('category-directory-order', categoryDirectoryOrder); save('recent-categories', recentCategories);
 refreshAll();
}
function undoFor(snap) { return function() { flipAll(function() { restoreState(snap); }); toast('Восстановлено'); }; }

var lastView = { view: 'home', title: 'Главная' };
// ---------- удаление ----------
function deleteCategory(slug, el) {
 var cat = categories.find(function(c) { return c.slug === slug; });
 if (!cat) return;
 var snap = snapState();
 function run() {
  var gone = getDescendantSlugs(slug);
  var fallback = cat.parent || null;
  if (!fallback) { var t = categories.find(function(c) { return c.slug === 'tools' && gone.indexOf('tools') === -1; }); fallback = t ? t.slug : null; }
  if (!fallback) { var f = categories.find(function(c) { return !c.parent && gone.indexOf(c.slug) === -1; }); fallback = f ? f.slug : null; }
  categories = categories.filter(function(c) { return gone.indexOf(c.slug) === -1; });
  Object.keys(autoCatRedirect).forEach(function(k) { if (gone.indexOf(autoCatRedirect[k]) !== -1) { if (fallback) autoCatRedirect[k] = fallback; else delete autoCatRedirect[k]; } });
  ['telegram', 'imported'].forEach(function(a) { if (gone.indexOf(a) !== -1 && fallback) autoCatRedirect[a] = fallback; });
  save('auto-cat-redirect', autoCatRedirect);
  resources = resources.map(function(r) { return gone.indexOf(r.cat) !== -1 && fallback ? Object.assign({}, r, { cat: fallback }) : r; });
  gone.forEach(function(s) { hiddenCategories.delete(s); });
  categoryDirectoryOrder = categoryDirectoryOrder.filter(function(s) { return gone.indexOf(s) === -1; });
  recentCategories = recentCategories.filter(function(s) { return gone.indexOf(s) === -1; });
  collections.forEach(function(col) { col.categorySlugs = (col.categorySlugs || []).filter(function(s) { return gone.indexOf(s) === -1; }); });
  saveCategories(); save('resources', resources); save('hidden-categories', Array.from(hiddenCategories));
  save('category-directory-order', categoryDirectoryOrder); save('recent-categories', recentCategories); save('collections', collections);
  var viewing = activeCategory && gone.indexOf(activeCategory) !== -1;
  if (viewing) {
   activeCategory = cat.parent && categories.some(function(c) { return c.slug === cat.parent; }) ? cat.parent : null;
   var pc = activeCategory ? categories.find(function(c) { return c.slug === activeCategory; }) : null;
   refreshAll();
   showView('categories', pc ? pc.title : 'Категории');
  } else refreshAll();
  toast('Категория «' + cat.title + '» удалена', undoFor(snap));
 }
 smoothRemove(el, run);
}
function deleteResource(id, el) {
 var snap = snapState();
 smoothRemove(el, function() {
  resources = resources.filter(function(r) { return r.id !== id; }); favorites.delete(id);
  save('resources', resources); save('favorites', Array.from(favorites)); refreshAll();
  toast('Ресурс удалён', undoFor(snap));
 });
}
function deletePopular(id, el) {
 var snap = snapState();
 smoothRemove(el, function() {
  popular = popular.filter(function(p) { return p.id !== id; }); favorites.delete(id);
  save('popular', popular); save('favorites', Array.from(favorites)); refreshAll();
  toast('Ресурс удалён', undoFor(snap));
 });
}
function deleteLink(index, el) {
 var snap = snapState();
 smoothRemove(el, function() { links.splice(index, 1); save('links', links); refreshAll(); toast('Ссылка удалена', undoFor(snap)); });
}
function removeCollection(id, el) {
 var snap = snapState();
 smoothRemove(el, function() { collections = collections.filter(function(c) { return c.id !== id; }); save('collections', collections); refreshAll(); toast('Коллекция удалена', undoFor(snap)); });
}
// Удалённый профиль стираем и на сервере (файлы уходят в .orphan, id больше не занять). Пока висит «Отменить» —
// только в очереди: если вкладку закроют раньше, удаление допишется при следующем запуске.
function pendingProfileDeletes() { var v = cacheGlobalGet('pending-profile-delete', []); return Array.isArray(v) ? v.filter(isStr) : []; }
function setPendingProfileDelete(id, on) {
 var list = pendingProfileDeletes().filter(function(x) { return x !== id; });
 if (on) list.push(id);
 cacheGlobalSet('pending-profile-delete', list);
}
function serverDeleteProfile(id) {
 return fetch(API_BASE + '/profile/' + encodeURIComponent(id), { method: 'DELETE' }).then(function(r) {
  if (r.ok || r.status === 404 || r.status === 400 || r.status === 403) setPendingProfileDelete(id, false); // 4xx — повторять бессмысленно
 }).catch(function() { /* нет связи — останется в очереди */ });
}
setTimeout(function() {
 pendingProfileDeletes().forEach(function(id) {
  if (profiles.some(function(p) { return p.id === id; })) setPendingProfileDelete(id, false); // профиль вернули — не трогаем
  else serverDeleteProfile(id);
 });
}, 3000);
function deleteProfile(id, el) {
 var p = profiles.find(function(x) { return x.id === id; });
 if (!p) return;
 // Общий профиль принадлежит сайту, а не пользователю: удалить его нельзя.
 if (p.shared) { toast('Общий профиль удалить нельзя'); return; }
 var oldProfiles = profiles.slice(), oldActive = activeProfileId;
 if (!p.shared && personalProfiles().length <= 1) { toast('Нельзя удалить единственный личный профиль'); return; }
 function dropLocal() {
  var prefix = 'kewbox:' + id + ':', rm = [];
  for (var i = 0; i < localStorage.length; i++) { var k = localStorage.key(i); if (k && (k.indexOf(prefix) === 0 || k === 'kewbox:seen:' + id || k === 'kewbox:resdel:' + id || k.indexOf('kewbox:dirty:' + id + ':') === 0 || k.indexOf('kewbox:rev:' + id + ':') === 0)) rm.push(k); }
  rm.forEach(function(k) { localStorage.removeItem(k); });
 }
 setPendingProfileDelete(id, true);
 var timer = setTimeout(function() { dropLocal(); serverDeleteProfile(id); }, 8000);
 smoothRemove(el, function() {
  profiles = profiles.filter(function(x) { return x.id !== id; });
  if (activeProfileId === id) {
   // В памяти — данные удалённого профиля: без перезагрузки первое же сохранение записало бы их в другой профиль.
   var nextP = personalProfiles()[0] || profiles[0];
   activeProfileId = nextP ? nextP.id : 'kew';
   clearTimeout(timer); dropLocal();
   try { sessionStorage.setItem('kewbox:pending-toast', 'Профиль «' + p.name + '» удалён'); } catch (e) {}
   Promise.all([saveGlobal('profiles', profiles), saveGlobal('active-profile', activeProfileId), serverDeleteProfile(id)]).then(function() { location.reload(); }, function() { location.reload(); });
   return;
  }
  saveGlobal('profiles', profiles);
  showView('profile', 'Профили');
  toast('Профиль «' + p.name + '» удалён', function() { clearTimeout(timer); setPendingProfileDelete(id, false); profiles = oldProfiles; activeProfileId = oldActive; saveGlobal('profiles', profiles); saveGlobal('active-profile', activeProfileId); showView('profile', 'Профили'); toast('Профиль восстановлен'); });
 });
}

// ---------- боковое меню категорий ----------
function rootOf(slug) {
 var c, n = 0;
 while (slug && n++ < 10 && (c = categories.find(function(x) { return x.slug === slug; })) && c.parent) slug = c.parent;
 return slug;
}
function renderSidebarNav() {
 var nav = document.querySelector('.category-nav');
 if (!nav) return;
 var addBtn = document.getElementById('addSide');
 Array.from(nav.querySelectorAll('button[data-filter]')).forEach(function(b) { b.remove(); });
 categories.filter(function(c) { return isSidebarPinned(c) && !c.parent; }).forEach(function(c) {
  var btn = document.createElement('button');
  btn.setAttribute('data-filter', c.slug);
  if (activeCategory && rootOf(activeCategory) === c.slug && lastView && lastView.view === 'categories') btn.classList.add('active');
  btn.innerHTML = iconHTML(c.icon || '⌗') + ' <span>' + escapeHTML(c.title) + '</span>';
  btn.addEventListener('click', function(e) {
   if (e.target.closest('.sb-edit-btn')) return;
   try { activeCategory = c.slug; rememberCategory(c.slug); showView('categories', c.title); } catch (err) { console.error(err); }
  });
  if (addBtn && addBtn.parentElement === nav) nav.insertBefore(btn, addBtn); else nav.appendChild(btn);
 });
 refreshSidebarEditButtons();
}
function restorePinnedCategories() { renderSidebarNav(); }
function refreshSidebarEditButtons() {
 document.querySelectorAll('.category-nav button[data-filter]').forEach(function(b) {
  b.querySelectorAll('.sb-edit-btn').forEach(function(x) { x.remove(); });
  if (!document.body.classList.contains('sidebar-editing')) return;
  var wrap = document.createElement('span');
  wrap.className = 'sb-edit-btn';
  wrap.innerHTML = '<span class="sb-grip" title="Перетащи, чтобы поменять порядок">⋮⋮</span><span data-sidebar-edit role="button" tabindex="0" aria-label="Изменить">✎</span><span data-sidebar-pin role="button" tabindex="0" aria-label="Открепить">⌃</span><span data-sidebar-del="' + escapeHTML(b.dataset.filter) + '" role="button" tabindex="0" aria-label="Удалить">🗑</span>';
  b.appendChild(wrap);
 });
}
function applySidebarEditMode(on) {
 document.body.classList.toggle('sidebar-editing', !!on);
 var btn = document.getElementById('sidebarEditToggle');
 if (btn) btn.textContent = on ? '✕ Готово' : '⚙ Настроить';
 var nav = document.querySelector('.category-nav');
 if (nav) { if (on) nav.setAttribute('data-sortable', 'side'); else nav.removeAttribute('data-sortable'); }
 refreshSidebarEditButtons();
}

// ---------- разметка ----------
function categoryMarkup(c, directory) {
 var allSlugs = getDescendantSlugs(c.slug);
 var total = countInCats(allSlugs);
 var hidden = hiddenCategories.has(c.slug);
 var subCount = categories.filter(function(x) { return x.parent === c.slug; }).length;
 var subBadge = subCount > 0 ? '<span class="sub-badge">' + subCount + ' подкат.</span>' : '';
 var pinLabel = isSidebarPinned(c) ? 'Открепить из сайдбара' : 'Закрепить в сайдбаре';
 var hideLabel = hidden ? 'Добавить в быстрый доступ' : 'Убрать из быстрого доступа';
 var slug = escapeHTML(c.slug);
 var moveBtns = (directory && !c.parent) ? '<button class="category-manage cat-move" data-cat-up="' + slug + '" aria-label="Выше" title="Выше">↑</button><button class="category-manage cat-move" data-cat-down="' + slug + '" aria-label="Ниже" title="Ниже">↓</button>' : '';
 var bar = '<div class="category-manage-bar">' + moveBtns + '<button class="category-manage" data-editcat="' + slug + '" aria-label="Изменить" title="Изменить">✎</button><button class="category-manage" data-pincat="' + slug + '" aria-label="' + pinLabel + '" title="' + pinLabel + '">' + (isSidebarPinned(c) ? '⌃' : '⌄') + '</button><button class="category-manage" data-cattoggle="' + slug + '" aria-label="' + hideLabel + '" title="' + hideLabel + '">' + (hidden ? '+' : '–') + '</button><button class="category-manage danger" data-deletecat="' + slug + '" aria-label="Удалить категорию" title="Удалить категорию">🗑</button></div>';
 return '<article class="category-card' + (hidden ? ' is-hidden' : '') + '" data-category="' + slug + '"' + (directory && !c.parent ? ' data-root="1"' : '') + '><span class="category-icon ' + escapeHTML(c.tone) + '">' + iconHTML(c.icon) + '</span><h3>' + escapeHTML(c.title) + subBadge + '</h3><p>' + escapeHTML(c.desc) + '</p><footer><span>' + total + ' ' + ruPlural(total, 'ресурс', 'ресурса', 'ресурсов') + '</span><b>→</b></footer>' + bar + '</article>';
}
function renderAllCategories() {
 var cards = orderedDirectoryCategories().map(function(c) { return categoryMarkup(c, true); }).join('');
 $('#viewMessage').innerHTML = '<div class="category-header"><h2>Категории</h2><button class="view-action" data-add-category>＋ Добавить категорию</button></div><p class="cat-count"><span class="hint-fine">Перетаскивай карточки, чтобы поменять порядок. </span><span class="hint-touch">Удерживай карточку и перетаскивай или жми ↑/↓. </span>✎ — изменить, 🗑 — удалить, – — убрать из быстрого доступа.</p><div class="category-grid category-directory-grid" data-sortable="dir-cats">' + cards + '</div>';
}
// ---------- иконка: загрузка с автоуменьшением ----------
function readIconFile(file, cb) {
 if (!file) return;
 if (!/^image\//.test(file.type)) { toast('Нужна картинка (PNG, JPG, SVG, WebP…)'); return; }
 if (file.size > 12 * 1024 * 1024) { toast('Файл слишком большой (максимум 12 МБ)'); return; }
 var url = URL.createObjectURL(file);
 var img = new Image();
 img.onload = function() {
  var S = 160, c = document.createElement('canvas'); c.width = S; c.height = S;
  var ctx = c.getContext('2d');
  var w = img.naturalWidth || img.width, h = img.naturalHeight || img.height, m = Math.min(w, h);
  ctx.drawImage(img, (w - m) / 2, (h - m) / 2, m, m, 0, 0, S, S);
  var out = c.toDataURL('image/webp', 0.9);
  if (out.indexOf('data:image/webp') !== 0) out = c.toDataURL('image/png');
  URL.revokeObjectURL(url);
  cb(out);
 };
 img.onerror = function() { URL.revokeObjectURL(url); toast('Не удалось прочитать картинку'); };
 img.src = url;
}

// ---------- модалка категории: создание и редактирование ----------
function openNewCategoryModal() { openCategoryModal({}); }
function openNewCategoryModalWithParent(parentSlug) { openCategoryModal({ parent: parentSlug }); }
function openCategoryModal(opts) {
 opts = opts || {};
 var edit = opts.edit ? categories.find(function(c) { return c.slug === opts.edit; }) : null;
 var cur = edit || { title: '', slug: '', desc: '', icon: '💡', tone: 'lavender', parent: opts.parent || null, pin: true };
 var tones = ['mint', 'lavender', 'peach', 'powder', 'gold', 'green'];
 var banned = edit ? getDescendantSlugs(edit.slug) : [];
 var parentOptions = '<option value="">— корневая категория —</option>' + categories.filter(function(c) { return !c.parent && banned.indexOf(c.slug) === -1; }).map(function(c) { return '<option value="' + escapeHTML(c.slug) + '"' + (cur.parent === c.slug ? ' selected' : '') + '>' + escapeHTML(c.title) + '</option>'; }).join('');
 var iconTiles = function(current) {
  var list = ICON_SET.slice();
  var extra = list.indexOf(current) === -1 ? '<button type="button" class="icon-pick custom" data-icon="' + escapeHTML(current) + '" title="Текущая">' + iconHTML(current) + '</button>' : '';
  return extra + list.map(function(i) { return '<button type="button" class="icon-pick" data-icon="' + i + '">' + i + '</button>'; }).join('');
 };
 var body = '<label>Название<input name="title" required maxlength="40" placeholder="Например, Книги" value="' + escapeHTML(cur.title) + '"></label>' +
  '<label>Slug (id)<input name="slug" pattern="[a-z0-9\\-]+" maxlength="32" placeholder="books" value="' + escapeHTML(cur.slug) + '"' + (edit ? ' disabled' : '') + '></label>' +
  '<label>Описание<textarea name="desc" rows="2" maxlength="120" placeholder="Зачем эта категория">' + escapeHTML(edit ? cur.desc : '') + '</textarea></label>' +
  '<label class="checkbox-row"><input type="checkbox" name="pin" id="catPin"' + (isSidebarPinned(cur) ? ' checked' : '') + '> <span>Показывать в сайдбаре</span></label>' +
  '<label>Родитель (необязательно)<select name="parent">' + parentOptions + '</select></label>' +
  '<label>Иконка<div class="icon-grid" id="iconGrid">' + iconTiles(cur.icon) + '</div><div class="icon-upload"><button type="button" class="view-action" id="uploadIconBtn">↑ Загрузить своё фото</button><input type="file" id="uploadIconFile" accept="image/*" hidden><span class="icon-hint">PNG, JPG, SVG, WebP до 12 МБ — уменьшится автоматически</span></div><input type="hidden" name="icon" id="catIcon" value=""></label>' +
  '<label>Тон<div class="tone-grid">' + tones.map(function(t) { return '<button type="button" class="tone-pick ' + t + '" data-tone="' + t + '" aria-label="' + t + '"></button>'; }).join('') + '</div><input type="hidden" name="tone" id="catTone" value=""></label>';
 openFormModal({
  kicker: 'KEWBOX / ' + (edit ? 'ИЗМЕНИТЬ КАТЕГОРИЮ' : (cur.parent ? 'НОВАЯ ПОДКАТЕГОРИЯ' : 'НОВАЯ КАТЕГОРИЯ')),
  title: edit ? 'Изменить «' + escapeHTML(edit.title) + '»' : 'Добавить категорию',
  submit: edit ? 'Сохранить →' : 'Создать категорию →',
  body: body,
  onOpen: function(form) {
   var iconInput = form.querySelector('#catIcon'), toneInput = form.querySelector('#catTone'), grid = form.querySelector('#iconGrid');
   function markIcon(v) { iconInput.value = v; grid.querySelectorAll('.icon-pick').forEach(function(p) { p.classList.toggle('selected', p.dataset.icon === v); }); }
   function markTone(v) { toneInput.value = v; form.querySelectorAll('.tone-pick').forEach(function(p) { p.classList.toggle('selected', p.dataset.tone === v); }); }
   markIcon(cur.icon); markTone(cur.tone || 'lavender');
   grid.addEventListener('click', function(e) { var b = e.target.closest('.icon-pick'); if (b) markIcon(b.dataset.icon); });
   form.querySelectorAll('.tone-pick').forEach(function(b) { b.addEventListener('click', function() { markTone(b.dataset.tone); }); });
   var upBtn = form.querySelector('#uploadIconBtn'), upFile = form.querySelector('#uploadIconFile');
   upBtn.addEventListener('click', function() { upFile.click(); });
   upFile.addEventListener('change', function(ev) {
    readIconFile(ev.target.files && ev.target.files[0], function(dataUrl) {
     var old = grid.querySelector('.icon-pick.uploaded'); if (old) old.remove();
     var tile = document.createElement('button'); tile.type = 'button'; tile.className = 'icon-pick uploaded'; tile.dataset.icon = dataUrl; tile.title = 'Моё фото';
     tile.innerHTML = '<img class="cat-icon-img" src="' + dataUrl + '" alt="" draggable="false">';
     grid.insertBefore(tile, grid.firstChild); markIcon(dataUrl); grid.scrollTop = 0; toast('Фото загружено');
    });
    ev.target.value = '';
   });
   var titleInput = form.querySelector('input[name="title"]'), slugInput = form.querySelector('input[name="slug"]'), pinInput = form.querySelector('#catPin'), parentSel = form.querySelector('select[name="parent"]');
   if (!edit) {
    var touched = false;
    titleInput.addEventListener('input', function() { if (!touched) slugInput.value = slugify(titleInput.value); });
    slugInput.addEventListener('input', function() { touched = slugInput.value.trim() !== slugify(titleInput.value); });
   }
   function syncPin() { var has = !!parentSel.value; pinInput.disabled = has; if (has) pinInput.checked = false; else if (!edit && !pinInput.checked) pinInput.checked = true; }
   syncPin(); parentSel.addEventListener('change', syncPin);
  },
  onSubmit: function(f) {
   var title = (f.get('title') || '').trim(); if (!title) return;
   var desc = (f.get('desc') || '').trim();
   var icon = f.get('icon') || cur.icon, tone = f.get('tone') || 'lavender';
   var parent = (f.get('parent') || '').trim() || null;
   var pin = parent ? false : f.get('pin') === 'on';
   if (edit) {
    var aliases = String(edit.aliases || '');
    if (aliases.toLowerCase().indexOf(title.toLowerCase()) === -1) aliases = (title.toLowerCase() + ' ' + aliases).trim();
    Object.assign(edit, { title: title, desc: desc || edit.desc, icon: icon, tone: tone, parent: parent, pin: pin, aliases: aliases });
    saveCategories(); closeModal(); refreshAll(); toast('Категория сохранена');
   } else {
    var rawSlug = (f.get('slug') || '').trim().toLowerCase();
    var slug = rawSlug || slugify(title);
    if (!slug || !/^[a-z0-9-]+$/.test(slug)) return toast('Slug: только a-z, 0-9, -');
    if (categories.some(function(c) { return c.slug === slug; })) slug = uniqueSlug(slug);
    if (customLimitHit('customCategories', customCatSlugs(), DEFAULT_CAT_SLUGS.indexOf(slug) === -1 ? [slug] : [])) { closeModal(); openProModal(customLimitMsg('категорий', 'customCategories')); return; }
    categories.push({ title: title, slug: slug, desc: desc || 'Моя новая категория.', count: 0, icon: icon, tone: tone, parent: parent, aliases: title.toLowerCase(), pin: pin });
    saveCategories(); closeModal(); refreshAll(); toast('Категория добавлена');
   }
  }
 });
}

// ---------- редактирование ресурсов и ссылок ----------
function openLinkEditModal(index) {
 var l = links[index]; if (!l) return;
 openFormModal({
  kicker: 'KEWBOX / БЫСТРАЯ ССЫЛКА', title: 'Изменить ссылку',
  body: '<label>Название<input name="title" required maxlength="40" value="' + escapeHTML(l[0]) + '"></label><label>Ссылка<input name="url" type="url" required value="' + escapeHTML(l[1]) + '"></label><label>Значок (символ или эмодзи)<input name="icon" maxlength="4" value="' + escapeHTML(l[2] || '') + '"></label>',
  onSubmit: function(f) {
   var url = safeURL(String(f.get('url') || '').trim());
   if (url === '#') return toast('Нужна ссылка http:// или https://');
   var title = String(f.get('title') || '').trim() || l[0];
   links[index] = [title, url, String(f.get('icon') || '').trim() || title[0] || '◉'];
   save('links', links); closeModal(); renderLinks(); toast('Ссылка сохранена');
  }
 });
}

// ---------- перетаскивание (мышь и касание) ----------
var dragEl = null, dragCont = null, dragSnapshot = '';
function sortableOK(cont, item) {
 if (isReadonlyView()) return false;
 var t = cont && cont.dataset.sortable;
 if (!t || !item) return false;
 if (t === 'side') return !!item.dataset.filter;
 if (t === 'dir-cats') return item.dataset.root === '1';
 if (t === 'home-cats') return item.classList.contains('category-card');
 if (t === 'links') return item.classList.contains('quick-row');
 if (t === 'coll') return item.classList.contains('collection-category');
 if (t === 'cat-res' || t === 'cat-pop') return item.classList.contains('popular-card') && !!item.dataset.id;
 return false;
}
function orderSig(cont) { return Array.from(cont.children).map(function(k) { return k.dataset.category || k.dataset.filter || k.dataset.idx || k.dataset.slug || k.dataset.id || ''; }).join(','); }
function flipLocal(cont, mutate) {
 var kids = Array.from(cont.children), first = kids.map(function(k) { return k.getBoundingClientRect(); });
 mutate();
 kids.forEach(function(k, i) {
  var l = k.getBoundingClientRect(), dx = first[i].left - l.left, dy = first[i].top - l.top;
  if (dx || dy) k.animate([{ transform: 'translate(' + dx + 'px,' + dy + 'px)' }, { transform: 'none' }], { duration: 240, easing: 'cubic-bezier(.2,.8,.2,1)' });
 });
}
// Сортировка на pointer-событиях: мышью — сразу после сдвига на пару пикселей,
// пальцем/пером — после долгого нажатия (~300 мс), чтобы не мешать прокрутке.
var SORT_HOLD_MS = 300, SORT_SLOP = 8, sortP = null, sortSuppressClick = false;
function sortScrollParent(el) {
 for (var n = el && el.parentElement; n && n !== document.body; n = n.parentElement) {
  var oy = getComputedStyle(n).overflowY;
  if ((oy === 'auto' || oy === 'scroll') && n.scrollHeight > n.clientHeight) return n;
 }
 return null;
}
function sortCancelPending() { if (sortP) { clearTimeout(sortP.timer); if (sortP.item) sortP.item.classList.remove('sort-armed'); } sortP = null; }
function sortActivate() {
 var p = sortP, item = p.item, r = item.getBoundingClientRect();
 p.active = true; item.classList.remove('sort-armed');
 dragEl = item; dragCont = item.parentElement; dragSnapshot = orderSig(dragCont);
 p.dx = p.x - r.left; p.dy = p.y - r.top; p.scroller = sortScrollParent(dragCont);
 var g = item.cloneNode(true);
 g.removeAttribute('id'); g.classList.add('sort-ghost'); g.setAttribute('aria-hidden', 'true');
 g.style.width = r.width + 'px'; g.style.height = r.height + 'px';
 g.style.transform = 'translate(' + r.left + 'px,' + r.top + 'px)';
 document.body.appendChild(g); p.ghost = g;
 item.classList.add('is-dragging'); document.body.classList.add('is-sorting');
 try { item.setPointerCapture(p.id); } catch (err) {}
 if (p.type !== 'mouse' && navigator.vibrate) { try { navigator.vibrate(12); } catch (err) {} }
 var sel = window.getSelection && window.getSelection(); if (sel && sel.removeAllRanges) sel.removeAllRanges();
 sortAutoScroll();
}
function sortMoveTo(x, y) {
 var p = sortP; p.x = x; p.y = y;
 if (p.ghost) p.ghost.style.transform = 'translate(' + (x - p.dx) + 'px,' + (y - p.dy) + 'px) scale(1.03)';
 var hit = document.elementFromPoint(x, y);
 var over = hit && hit.closest && hit.closest('[data-sortable] > *');
 if (!over || over === dragEl || over.parentElement !== dragCont || !sortableOK(dragCont, over)) return;
 if (over.getAnimations && over.getAnimations().some(function(a) { return a.playState === 'running' && !(window.CSSTransition && a instanceof CSSTransition) && !(window.CSSAnimation && a instanceof CSSAnimation); })) return;
 var r = over.getBoundingClientRect(), d = dragEl.getBoundingClientRect();
 var sameRow = Math.abs(d.top - r.top) < r.height / 2;
 var before = sameRow ? (x < r.left + r.width / 2) : (y < r.top + r.height / 2);
 if (sameRow && Math.abs(d.left - r.left) > r.width * 1.5) before = d.left > r.left;
 var ref = before ? over : over.nextElementSibling;
 if (ref === dragEl || (ref === null && dragEl.nextElementSibling === null)) return;
 flipLocal(dragCont, function() { dragCont.insertBefore(dragEl, ref); });
}
// у края экрана (или прокручиваемой панели) список подъезжает сам
function sortAutoScroll() {
 if (!sortP || !sortP.active) return;
 var p = sortP, edge = 56, top = 0, bottom = window.innerHeight, sc = p.scroller;
 if (sc) { var sr = sc.getBoundingClientRect(); top = Math.max(top, sr.top); bottom = Math.min(bottom, sr.bottom); }
 var v = p.y < top + edge ? -Math.ceil((top + edge - p.y) / 4) : p.y > bottom - edge ? Math.ceil((p.y - bottom + edge) / 4) : 0;
 if (v) { if (sc) sc.scrollTop += v; else window.scrollBy(0, v); sortMoveTo(p.x, p.y); }
 p.raf = requestAnimationFrame(sortAutoScroll);
}
function sortFinish(commit) {
 var p = sortP; if (!p) return;
 clearTimeout(p.timer); cancelAnimationFrame(p.raf); sortP = null;
 p.item.classList.remove('sort-armed');
 if (!p.active) return;
 if (p.ghost) p.ghost.remove();
 var cont = dragCont, el = dragEl, changed = cont && orderSig(cont) !== dragSnapshot;
 el.classList.remove('is-dragging'); document.body.classList.remove('is-sorting');
 dragEl = null; dragCont = null;
 // после перетаскивания не открываем ссылку/карточку, на которой отпустили
 sortSuppressClick = true; setTimeout(function() { sortSuppressClick = false; }, 0);
 if (commit && changed) persistSort(cont);
}
document.addEventListener('pointerdown', function(e) {
 if (sortP || !e.isPrimary || (e.pointerType === 'mouse' && e.button !== 0) || !e.target.closest) return;
 var item = e.target.closest('[data-sortable] > *');
 if (!item || !sortableOK(item.parentElement, item)) return;
 var inner = e.target.closest('button,input,select,textarea,.status-badge,.category-manage-bar,.quick-tools,.subcat-tools,[data-sidebar-edit],[data-sidebar-pin],[data-sidebar-del]');
 if (inner && inner !== item) return;
 sortP = { item: item, id: e.pointerId, type: e.pointerType, sx: e.clientX, sy: e.clientY, x: e.clientX, y: e.clientY, active: false };
 if (e.pointerType !== 'mouse') {
  item.classList.add('sort-armed');
  sortP.timer = setTimeout(function() { if (sortP && !sortP.active) sortActivate(); }, SORT_HOLD_MS);
 }
});
document.addEventListener('pointermove', function(e) {
 if (!sortP || e.pointerId !== sortP.id) return;
 if (!sortP.active) {
  var moved = Math.abs(e.clientX - sortP.sx) + Math.abs(e.clientY - sortP.sy) > (sortP.type === 'mouse' ? 4 : SORT_SLOP);
  if (!moved) return;
  if (sortP.type !== 'mouse') return sortCancelPending(); // палец поехал раньше времени — это прокрутка
  sortP.x = e.clientX; sortP.y = e.clientY; sortActivate();
 }
 e.preventDefault();
 sortMoveTo(e.clientX, e.clientY);
});
document.addEventListener('pointerup', function(e) { if (sortP && e.pointerId === sortP.id) sortFinish(true); });
document.addEventListener('pointercancel', function(e) { if (sortP && e.pointerId === sortP.id) sortFinish(true); });
// пока карточка «в руке», страница не прокручивается пальцем
document.addEventListener('touchmove', function(e) { if (sortP && sortP.active) e.preventDefault(); }, { passive: false });
// долгое нажатие не должно открывать системное меню ссылки/картинки
document.addEventListener('contextmenu', function(e) { if (sortP && sortP.type !== 'mouse') e.preventDefault(); });
// нативный drag ссылок и картинок мешает своему перетаскиванию
document.addEventListener('dragstart', function(e) { var it = e.target.closest && e.target.closest('[data-sortable] > *'); if (sortP || (it && sortableOK(it.parentElement, it))) e.preventDefault(); });
document.addEventListener('click', function(e) { if (sortSuppressClick) { e.preventDefault(); e.stopPropagation(); sortSuppressClick = false; } }, true);
document.addEventListener('selectstart', function(e) { if (sortP && sortP.active) e.preventDefault(); });
function persistSort(cont) {
 if (!guardWrite()) return;
 var t = cont.dataset.sortable, kids = Array.from(cont.children);
 if (t === 'links') {
  var nl = kids.filter(function(k) { return k.classList.contains('quick-row'); }).map(function(k) { return links[+k.dataset.idx]; }).filter(Boolean);
  if (nl.length === links.length) { links = nl; save('links', links); renderLinks(); }
 } else if (t === 'dir-cats') {
  var roots = kids.filter(function(k) { return k.dataset.root === '1'; }).map(function(k) { return k.dataset.category; });
  categoryDirectoryOrder = roots; save('category-directory-order', categoryDirectoryOrder);
 } else if (t === 'home-cats') {
  var slugs = kids.filter(function(k) { return k.classList.contains('category-card'); }).map(function(k) { return k.dataset.category; });
  var by = {}; categories.forEach(function(c) { by[c.slug] = c; });
  var pos = []; categories.forEach(function(c, i) { if (slugs.indexOf(c.slug) !== -1) pos.push(i); });
  var arr = categories.slice(); pos.forEach(function(p, k) { arr[p] = by[slugs[k]]; });
  categories = arr; saveCategories(); renderSidebarNav();
 } else if (t === 'side') {
  persistSidebarOrder();
 } else if (t === 'coll') {
  var col = collections.find(function(c) { return c.id === cont.dataset.collId; });
  if (col) { col.categorySlugs = kids.map(function(k) { return k.dataset.slug; }).filter(Boolean); save('collections', collections); }
 } else if (t === 'cat-res' || t === 'cat-pop') {
  // Меняем местами только элементы этой категории, остальные остаются на своих позициях в общем списке.
  var ids = kids.map(function(k) { return k.dataset.id; }).filter(Boolean), list = t === 'cat-res' ? resources : popular;
  var byId = {}; list.forEach(function(x) { byId[x.id] = x; });
  var slots = []; list.forEach(function(x, i) { if (ids.indexOf(x.id) !== -1) slots.push(i); });
  if (slots.length !== ids.length) return;
  var next = list.slice(); slots.forEach(function(p, k) { next[p] = byId[ids[k]]; });
  if (t === 'cat-res') { resources = next; save('resources', resources); } else { popular = next; save('popular', popular); }
 }
 toast('Порядок сохранён');
}

// ---------- авто-смена оформления ----------
var AUTO_MINUTES = [1, 2, 5, 10, 15, 30, 60];
var autoCfg = Object.assign({ on: false, minutes: 5, color: true, design: false, mode: false, nextAt: 0 }, loadGlobal('auto-theme', null) || {});
function saveAuto() { saveGlobal('auto-theme', autoCfg); }
function scheduleAuto() { autoCfg.nextAt = autoCfg.on ? Date.now() + autoCfg.minutes * 60000 : 0; saveAuto(); }
function pickOther(list, cur) { var pool = list.filter(function(x) { return x.id !== cur; }); return pool[Math.floor(Math.random() * pool.length)].id; }
function fadeLook() { document.body.classList.add('look-fade'); clearTimeout(fadeLook.t); fadeLook.t = setTimeout(function() { document.body.classList.remove('look-fade'); }, 700); }
function shuffleLook() {
 fadeLook();
 if (autoCfg.mode) setTheme(!document.body.classList.contains('dark-theme'), true);
 if (autoCfg.design) { var d = pickOther(INTERFACE_DESIGNS.slice(0, designLimit()), document.body.dataset.design); saveGlobal('theme-design', d); document.body.dataset.design = d; }
 if (autoCfg.color) { var s = pickOther(isPro() ? INTERFACE_STYLES : INTERFACE_STYLES.slice(0, Math.max(2, myLimits().themes)), document.body.dataset.style); saveGlobal('theme-style', s); applyInterfaceStyle(s); }
 else applyInterfaceStyle(document.body.dataset.style);
}
setInterval(function() { if (autoCfg.on && autoCfg.nextAt && Date.now() >= autoCfg.nextAt) { shuffleLook(); scheduleAuto(); } }, 4000);
if (autoCfg.on && autoCfg.nextAt < Date.now()) scheduleAuto();
styleMenu.addEventListener('change', function(e) {
 var a = e.target.dataset && e.target.dataset.auto;
 if (!a) return;
 if (a === 'minutes') autoCfg.minutes = +e.target.value; else autoCfg[a] = e.target.checked;
 if (!autoCfg.color && !autoCfg.design && !autoCfg.mode) autoCfg.color = true;
 if (a === 'on' || a === 'minutes') scheduleAuto(); else saveAuto();
 if (a === 'on') toast(autoCfg.on ? 'Авто-смена включена: каждые ' + autoCfg.minutes + ' мин' : 'Авто-смена выключена');
 refreshStyleMenu();
});
styleMenu.addEventListener('click', function(e) {
 if (e.target.closest('[data-auto-now]')) { shuffleLook(); if (autoCfg.on) scheduleAuto(); }
});


// ---------- анимации переходов между разделами ----------
function pageTurn() { popularGrid.classList.remove('page-turn'); void popularGrid.offsetWidth; popularGrid.classList.add('page-turn'); }
var _showViewV3 = showView;
showView = function(view, title) {
 lastView = { view: view, title: title };
 _showViewV3(view, title);
 var c = document.querySelector('.content');
 if (c) { c.classList.remove('view-anim'); void c.offsetWidth; c.classList.add('view-anim'); clearTimeout(showView.t); showView.t = setTimeout(function() { c.classList.remove('view-anim'); }, 900); }
 var crumb = $('#crumbTitle'); if (crumb) { crumb.classList.remove('crumb-in'); void crumb.offsetWidth; crumb.classList.add('crumb-in'); }
 document.querySelectorAll('.category-nav button[data-filter]').forEach(function(b) { b.classList.toggle('active', view === 'categories' && !!activeCategory && b.dataset.filter === rootOf(activeCategory)); });
 window.scrollTo({ top: 0, behavior: 'smooth' });
};
renderSidebarNav();

/* =====================================================================
   v5: favicon, теги, статусы, поиск с фильтрами, статистика, задачи,
   часы, «Мне повезёт», синхронизация GitHub, PWA
   ===================================================================== */
function esc(s) { return escapeHTML(s); }
function normQ(s) { return String(s == null ? '' : s).toLowerCase().replace(/ё/g, 'е'); }
function hostOf(url) { try { return new URL(url).hostname.replace(/^www\./, ''); } catch (e) { return ''; } }
function pad2(n) { return (n < 10 ? '0' : '') + n; }
function dayKey(ms) { var d = new Date(ms); return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()); }
function startOfDay(ms) { var d = new Date(ms); return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime(); }

// ---------- favicon ----------
var faviconsOn = loadGlobal('favicons', true) !== false;
function faviconImg(url) {
 var h = hostOf(url);
 if (!h || !faviconsOn || h.indexOf('.') === -1) return '';
 return '<img class="fav" src="/api/favicon?d=' + encodeURIComponent(h) + '" data-host="' + esc(h) + '" data-stage="0" alt="" loading="lazy" draggable="false">';
}
function setFavicons(on) { faviconsOn = !!on; saveGlobal('favicons', faviconsOn); refreshAll(); }
// если наш сервер не отдал значок — остаётся буква (напрямую к Google браузер не ходит: иначе домены закладок уходят третьей стороне)
document.addEventListener('error', function(e) {
 var im = e.target;
 if (!im || im.tagName !== 'IMG' || !im.classList || !im.classList.contains('fav')) return;
 im.remove();
}, true);

// ---------- теги ----------
function isCatSlug(t) { return categories.some(function(c) { return c.slug === t; }); }
function parseTags(str) {
 var seen = {}, out = [];
 String(str || '').split(/[,;\n]+/).forEach(function(x) {
  x = x.trim().replace(/^#+/, '').toLowerCase();
  if (x && x.length <= 30 && !seen[x]) { seen[x] = 1; out.push(x); }
 });
 return out.slice(0, 12);
}
function customTagsOf(list, skipItem) {
 var seen = {}, out = [];
 list.forEach(function(r) { if (r === skipItem) return; (r.tags || []).forEach(function(tg) { var k = String(tg).toLowerCase(); if (BASE_TAGS.indexOf(k) === -1 && !seen[k]) { seen[k] = 1; out.push(k); } }); });
 return out;
}
function customCatSlugs() { return categories.map(function(c) { return c.slug; }).filter(function(s) { return DEFAULT_CAT_SLUGS.indexOf(s) === -1; }); }
function tagCounts() {
 var m = {};
 resources.forEach(function(r) { (r.tags || []).forEach(function(t) { m[t] = (m[t] || 0) + 1; }); });
 popular.forEach(function(r) { (r.tags || []).forEach(function(t) { if (!isCatSlug(t)) m[t] = (m[t] || 0) + 1; }); });
 return m;
}
function topTags(n) { var m = tagCounts(); return Object.keys(m).sort(function(a, b) { return m[b] - m[a] || a.localeCompare(b); }).slice(0, n); }
function tagPill(t, el, free) {
 // у твоих ресурсов все теги свободные; у каталога теги-слаги означают категорию
 var c = free ? null : categories.find(function(x) { return x.slug === t; });
 if (c) return '<' + el + ' class="tag-pill is-cat" data-cat-filter="' + esc(t) + '" title="Категория">' + esc(c.title) + '</' + el + '>';
 return '<' + el + ' class="tag-pill" data-tag="' + esc(t) + '" title="Показать всё с тегом">#' + esc(t) + '</' + el + '>';
}
function suggestChips(selected) {
 return topTags(14).map(function(t) { return '<button type="button" class="tag-chip' + (selected.indexOf(t) !== -1 ? ' on' : '') + '" data-add-tag="' + esc(t) + '">#' + esc(t) + '</button>'; }).join('') || '<span class="muted">Теги появятся здесь по мере использования</span>';
}
function tagFieldHTML(val) {
 return '<label>Теги (через запятую)<input name="tags" maxlength="120" autocomplete="off" placeholder="дизайн, бесплатно, ai" value="' + esc((val || []).join(', ')) + '"></label><div class="tag-suggest">' + suggestChips(val || []) + '</div>';
}
function bindTagField(root) {
 root.addEventListener('click', function(e) {
  var b = e.target.closest('[data-add-tag]'); if (!b) return;
  var inp = root.querySelector('input[name="tags"]'), cur = parseTags(inp.value), t = b.dataset.addTag, i = cur.indexOf(t);
  if (i === -1) cur.push(t); else cur.splice(i, 1);
  inp.value = cur.join(', '); b.classList.toggle('on', i === -1);
 });
 root.addEventListener('input', function(e) {
  if (e.target.name !== 'tags') return;
  var cur = parseTags(e.target.value);
  root.querySelectorAll('[data-add-tag]').forEach(function(b) { b.classList.toggle('on', cur.indexOf(b.dataset.addTag) !== -1); });
 });
}
// клик по тегу/категории-пилюле открывает поиск с этим фильтром
document.addEventListener('click', function(e) {
 var t = e.target.closest && e.target.closest('[data-tag],[data-cat-filter]');
 if (!t || t.closest('.search-filters')) return;
 e.preventDefault(); e.stopPropagation();
 if (t.dataset.tag !== undefined) openSearch('', { tags: [t.dataset.tag] }); else openSearch('', { cat: t.dataset.catFilter });
}, true);

// форма «Добавить ресурс»: поле тегов
var _openModalV4 = openModal;
openModal = function(mode, preferredCat) {
 _openModalV4(mode, preferredCat);
 var form = $('#resourceForm'); if (!form) return;
 var quick = mode === 'quick', tl = form.querySelector('.tags-label'), ts = form.querySelector('#addTagSuggest');
 if (tl) tl.hidden = quick;
 if (ts) { ts.hidden = quick; ts.innerHTML = suggestChips([]); }
 if (!form.dataset.tagBound) { form.dataset.tagBound = '1'; bindTagField(form); }
 if (!form.dataset.metaBound) { form.dataset.metaBound = '1'; bindMetaAutofill(form); }
 metaReset(form);
};

// ---------- автозаполнение названия и описания по ссылке ----------
// Пользователь вводит ссылку, сервер (/api/metadata) достаёт название и описание страницы.
// Заполняем только пустые поля или те, что сами заполнили раньше; ручной ввод не трогаем.
// Любые ошибки — мягкий статус под полем, без тостов, сохранение не блокируется.

// Приводит ввод к адресу https://… или возвращает '' (не похоже на адрес сайта — запрос не нужен).
function normalizeMetaUrl(raw) {
 var s = String(raw == null ? '' : raw).trim();
 if (!s || s.length > 2048 || /\s/.test(s)) return '';
 if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(s)) {
  // javascript:, mailto: и подобное отбрасываем, а «host:8080/путь» пропускаем
  if (/^[a-z][a-z0-9+.-]*:/i.test(s) && !/^[^\/?#:]+:\d+(\/|\?|#|$)/.test(s)) return '';
  s = 'https://' + s;
 }
 var u;
 try { u = new URL(s); } catch (e) { return ''; }
 if (u.protocol !== 'http:' && u.protocol !== 'https:') return '';
 if (u.username || u.password) return '';
 var h = u.hostname.toLowerCase().replace(/\.+$/, '');
 if (!h || h.indexOf(':') !== -1 || h.indexOf('.') === -1) return '';
 if (h === 'localhost' || /\.(localhost|local|internal)$/.test(h)) return '';
 if (/^[\d.]+$/.test(h)) return ''; // голый IP
 var last = h.split('.').pop();
 if (last.length < 2) return '';
 return u.href;
}

// Запрос к серверу. Сетевые ошибки не бросает: { ok, status, data, aborted }.
function fetchMetadata(href, signal) {
 return fetch('/api/metadata?url=' + encodeURIComponent(href), { signal: signal, credentials: 'same-origin' }).then(function(r) {
  return r.json().then(function(j) {
   return { ok: r.ok && !!j && j.success !== false, status: r.status, data: (j && j.data) || null, aborted: false };
  }, function() { return { ok: false, status: r.status, data: null, aborted: false }; });
 }, function(err) {
  return { ok: false, status: 0, data: null, aborted: !!(err && err.name === 'AbortError') };
 });
}

var META_MSG_FAIL = 'Не удалось определить название — введите вручную';

function metaSetStatus(form, text, state) {
 var m = form.__meta; if (!m || !m.statusEl) return;
 m.statusEl.textContent = text || '';
 if (text) m.statusEl.dataset.state = state || ''; else delete m.statusEl.dataset.state;
}

function metaAbort(form) {
 var m = form.__meta; if (!m) return;
 clearTimeout(m.timer); clearTimeout(m.limit);
 if (m.ctrl) { try { m.ctrl.abort(); } catch (e) {} m.ctrl = null; }
 m.pendingHref = '';
}

// Сбрасывает состояние при каждом открытии формы: старые ответы и значения больше ничего не значат.
function metaReset(form) {
 var m = form && form.__meta; if (!m) return;
 metaAbort(form);
 m.seq++;
 m.lastHref = ''; m.lastFilled = { title: '', desc: '' }; m.touched = { title: false, desc: false };
 m.initialUrl = '';
 metaSetStatus(form, '', '');
}

function bindMetaAutofill(form, opts) {
 if (!form) return;
 if (form.__meta) { if (opts && opts.initialUrl) form.__meta.initialUrl = normalizeMetaUrl(opts.initialUrl); return; }
 var urlI = form.querySelector('[name=url]'), titleI = form.querySelector('[name=title]'), descI = form.querySelector('[name=desc]');
 if (!urlI) return;
 var m = form.__meta = {
  seq: 0, ctrl: null, timer: null, limit: null, lastHref: '',
  lastFilled: { title: '', desc: '' }, touched: { title: false, desc: false },
  cache: {}, pendingHref: '', initialUrl: opts && opts.initialUrl ? normalizeMetaUrl(opts.initialUrl) : '', statusEl: null
 };
 var st = document.createElement('span');
 st.className = 'meta-status'; st.setAttribute('role', 'status'); st.setAttribute('aria-live', 'polite');
 st.id = 'metaStatus' + Math.random().toString(36).slice(2, 8);
 urlI.setAttribute('aria-describedby', st.id);
 var ul = urlI.closest('label');
 if (ul && ul.parentNode) ul.parentNode.insertBefore(st, ul.nextSibling); else urlI.parentNode.appendChild(st);
 m.statusEl = st;

 function hidden(input) { var l = input && input.closest('label'); return !input || !!(l && l.hidden); }
 // true — поле не наше: скрыто или заполнено вручную
 function manual(input, key) {
  if (hidden(input)) return true;
  return !!input.value && !(input.value === m.lastFilled[key] && !m.touched[key]);
 }
 function fill(input, key, val) {
  if (!val || manual(input, key)) return false;
  val = String(val);
  if (input.maxLength > 0 && val.length > input.maxLength) val = val.slice(0, input.maxLength).replace(/\s+$/, '');
  if (!val) return false;
  input.value = val; // только value, никакого innerHTML
  m.lastFilled[key] = input.value; m.touched[key] = false;
  return true;
 }
 function clearAuto() { // авто-значения от прошлой ссылки убираем, ручной ввод не трогаем
  [[titleI, 'title'], [descI, 'desc']].forEach(function(p) {
   if (p[0] && p[0].value && p[0].value === m.lastFilled[p[1]] && !m.touched[p[1]]) { p[0].value = ''; m.lastFilled[p[1]] = ''; }
  });
 }
 function apply(data) {
  clearAuto();
  var a = fill(titleI, 'title', data && data.title), b = fill(descI, 'desc', data && data.description);
  if (a || b) metaSetStatus(form, 'Подставлено с сайта', 'ok');
  else if (data && (data.title || data.description)) metaSetStatus(form, '', ''); // всё уже заполнено вами
  else metaSetStatus(form, META_MSG_FAIL, 'error');
 }
 function run() {
  if (!form.isConnected || !modal.classList.contains('open') || modal.classList.contains('closing')) return;
  var href = normalizeMetaUrl(urlI.value);
  if (!href) { metaAbort(form); m.seq++; m.lastHref = ''; metaSetStatus(form, '', ''); return; }
  if (href === m.lastHref || href === m.pendingHref) return;
  if (m.initialUrl && href === m.initialUrl) { metaAbort(form); m.seq++; metaSetStatus(form, '', ''); return; }
  if (manual(titleI, 'title') && manual(descI, 'desc')) { metaAbort(form); m.seq++; metaSetStatus(form, '', ''); return; }
  if (m.cache[href]) { metaAbort(form); m.seq++; m.lastHref = href; apply(m.cache[href]); return; }
  metaAbort(form);
  var ctrl = new AbortController(), my = ++m.seq, timedOut = false;
  m.ctrl = ctrl; m.pendingHref = href;
  m.limit = setTimeout(function() { timedOut = true; try { ctrl.abort(); } catch (e) {} }, 9000);
  metaSetStatus(form, 'Ищу название…', 'loading');
  fetchMetadata(href, ctrl.signal).then(function(r) {
   if (my !== m.seq) return; // пришёл устаревший ответ
   clearTimeout(m.limit); m.ctrl = null; m.pendingHref = '';
   if (!form.isConnected || !modal.classList.contains('open') || modal.classList.contains('closing')) return;
   if (normalizeMetaUrl(urlI.value) !== href) return;
   if (r.aborted && !timedOut) return;
   if (r.ok && r.data) { m.cache[href] = r.data; m.lastHref = href; apply(r.data); return; }
   if (r.status === 401) metaSetStatus(form, 'Войдите заново — автозаполнение недоступно', 'error');
   else if (r.status === 429) metaSetStatus(form, 'Слишком часто — подождите немного', 'error');
   else metaSetStatus(form, META_MSG_FAIL, 'error');
  });
 }
 function later(ms) { clearTimeout(m.timer); m.timer = setTimeout(run, ms); }

 urlI.addEventListener('input', function() { later(1200); });
 urlI.addEventListener('paste', function() { later(120); });
 function settle() {
  clearTimeout(m.timer);
  // type=url + required не пропустит «github.com», поэтому дописываем схему в поле
  var raw = urlI.value.trim(), norm = normalizeMetaUrl(raw);
  if (norm) { var fixed = /^https?:\/\//i.test(raw) ? raw : norm; if (urlI.value !== fixed) urlI.value = fixed; }
  run();
 }
 urlI.addEventListener('blur', settle);
 urlI.addEventListener('change', settle);
 [[titleI, 'title'], [descI, 'desc']].forEach(function(p) {
  if (!p[0]) return;
  p[0].addEventListener('input', function() {
   if (!p[0].value) m.touched[p[1]] = false;
   else if (p[0].value !== m.lastFilled[p[1]]) m.touched[p[1]] = true;
  });
 });
 form.addEventListener('submit', function() { clearTimeout(m.timer); metaAbort(form); m.seq++; metaSetStatus(form, '', ''); });
 form.addEventListener('reset', function() { setTimeout(function() { metaReset(form); }, 0); });
}

// ---------- статусы ----------
var BASE_STATUSES = ['Изучено', 'В планах', 'Устарело'];
var customStatuses = load('custom-statuses', []);
function allStatuses() { return BASE_STATUSES.concat(customStatuses.filter(function(s) { return BASE_STATUSES.indexOf(s) === -1; })); }
function statusClass(s) { return s === 'Изучено' ? 'st-done' : s === 'В планах' ? 'st-plan' : s === 'Устарело' ? 'st-old' : 'st-custom'; }
function statusBadge(kind, id, status) {
 return '<button type="button" class="status-badge ' + (status ? statusClass(status) : 'st-empty') + '" data-status-of="' + kind + ':' + esc(id) + '" title="Статус ресурса">' + (status ? esc(status) : '＋ статус') + '</button>';
}
function findItem(ref) {
 var i = ref.indexOf(':'), kind = ref.slice(0, i), id = ref.slice(i + 1);
 return { kind: kind, item: kind === 'pop' ? popular.find(function(x) { return x.id === id; }) : resources.find(function(x) { return x.id === id; }) };
}
function setStatus(ref, status) {
 var f = findItem(ref); if (!f.item) return;
 if (status && allStatuses().indexOf(status) === -1 && customLimitHit('customStatuses', customStatuses, [status])) { openProModal(customLimitMsg('статусов', 'customStatuses')); return; }
 f.item.status = status || '';
 if (status && allStatuses().indexOf(status) === -1) { customStatuses.push(status); save('custom-statuses', customStatuses); }
 if (f.kind === 'pop') save('popular', popular); else save('resources', resources);
 document.querySelectorAll('[data-status-of]').forEach(function(b) {
  if (b.dataset.statusOf !== ref) return;
  b.className = 'status-badge ' + (status ? statusClass(status) : 'st-empty'); b.textContent = status || '＋ статус';
 });
 refreshStatusFilter();
}
var statusMenu = document.createElement('div');
statusMenu.className = 'status-menu'; statusMenu.setAttribute('role', 'menu');
document.body.appendChild(statusMenu);
function closeStatusMenu() { statusMenu.classList.remove('open'); }
function openStatusMenu(btn) {
 var ref = btn.dataset.statusOf, f = findItem(ref); if (!f.item) return;
 var cur = f.item.status || '';
 statusMenu.innerHTML = allStatuses().map(function(s) { return '<button type="button" class="' + statusClass(s) + (s === cur ? ' cur' : '') + '" data-set-status="' + esc(s) + '">' + esc(s) + (s === cur ? ' ✓' : '') + '</button>'; }).join('') +
  (cur ? '<button type="button" class="st-clear" data-set-status="">Снять статус</button>' : '') +
  '<div class="st-custom-row"><input maxlength="24" placeholder="Свой статус…" data-custom-status><button type="button" data-add-status aria-label="Добавить">＋</button></div>';
 statusMenu.dataset.ref = ref; statusMenu.classList.add('open');
 var r = btn.getBoundingClientRect(), w = statusMenu.offsetWidth || 190, h = statusMenu.offsetHeight || 180;
 statusMenu.style.left = Math.max(8, Math.min(window.innerWidth - w - 8, r.left)) + 'px';
 statusMenu.style.top = (r.bottom + h + 12 > window.innerHeight ? Math.max(8, r.top - h - 6) : r.bottom + 6) + 'px';
}
document.addEventListener('click', function(e) {
 var badge = e.target.closest && e.target.closest('[data-status-of]');
 if (badge) { e.preventDefault(); e.stopPropagation(); if (statusMenu.classList.contains('open') && statusMenu.dataset.ref === badge.dataset.statusOf) closeStatusMenu(); else openStatusMenu(badge); return; }
 if (e.target.closest('.status-menu')) {
  var set = e.target.closest('[data-set-status]');
  if (set) { setStatus(statusMenu.dataset.ref, set.dataset.setStatus); closeStatusMenu(); toast(set.dataset.setStatus ? 'Статус: ' + set.dataset.setStatus : 'Статус снят'); }
  var add = e.target.closest('[data-add-status]');
  if (add) { var inp = statusMenu.querySelector('[data-custom-status]'), v = inp.value.trim(); if (v) { setStatus(statusMenu.dataset.ref, v); closeStatusMenu(); toast('Статус: ' + v); } }
  return;
 }
 closeStatusMenu();
}, true);
statusMenu.addEventListener('keydown', function(e) { if (e.key === 'Enter' && e.target.matches('[data-custom-status]')) { e.preventDefault(); statusMenu.querySelector('[data-add-status]').click(); } });
document.addEventListener('keydown', function(e) { if (e.key === 'Escape') closeStatusMenu(); });
window.addEventListener('scroll', closeStatusMenu, true);

// ---------- карточки ----------
function popularCardHTML(p) {
 var fav = favorites.has(p.id);
 return '<article class="popular-card" data-id="' + esc(p.id) + '"><a class="popular-open" href="' + esc(safeURL(p.url)) + '" target="_blank" rel="noopener noreferrer"><span class="category-icon ' + esc(p.tone) + '">' + esc((p.title || '?')[0]) + faviconImg(p.url) + '</span><h3>' + esc(p.title) + '</h3><span class="card-link">↗</span><p>' + esc(p.desc) + '</p><div class="pills">' + (p.tags || []).map(function(t) { return tagPill(t, 'span'); }).join('') + '</div></a>' +
  '<button class="popular-star ' + (fav ? 'active' : '') + '" data-favorite="' + esc(p.id) + '" aria-label="' + (fav ? 'Убрать из избранного' : 'Добавить в избранное') + '">★</button>' +
  '<button class="popular-edit" data-popedit="' + esc(p.id) + '" aria-label="Изменить ресурс">✎</button><button class="popular-delete" data-popdelete="' + esc(p.id) + '" aria-label="Удалить ресурс">×</button>' + statusBadge('pop', p.id, p.status) + '</article>';
}
function userRowHTML(r, opts) {
 opts = opts || {};
 var fav = favorites.has(r.id), tags = (r.tags || []).map(function(t) { return tagPill(t, 'i', true); }).join('');
 return '<div class="user-resource' + (fav ? ' is-fav' : '') + '" data-id="' + esc(r.id) + '"><a href="' + esc(safeURL(r.url)) + '" target="_blank" rel="noopener noreferrer"><i class="fav-dot">' + esc((r.title || '?')[0]) + faviconImg(r.url) + '</i><b>' + esc(r.title) + '</b>' + (tags ? '<em class="ur-tags">' + tags + '</em>' : '') + '<span>' + esc(r.desc) + '</span>' + (opts.crumb ? '<em class="ur-cat">' + esc(opts.crumb) + '</em>' : '') + '↗</a>' +
  '<button class="fav-toggle" data-user-fav="' + esc(r.id) + '" aria-label="' + (fav ? 'Убрать из избранного' : 'В избранное') + '">' + (fav ? '★' : '☆') + '</button>' + statusBadge('user', r.id, r.status) +
  '<button data-user-edit="' + esc(r.id) + '" aria-label="Изменить">✎</button><button data-user-delete="' + esc(r.id) + '" aria-label="Удалить">×</button></div>';
}
function userCardHTML(r) {
 var fav = favorites.has(r.id), cat = categories.find(function(c) { return c.slug === r.cat; });
 var tags = (r.tags || []).map(function(t) { return tagPill(t, 'span'); }).join('');
 return '<article class="popular-card user-card' + (fav ? ' is-fav' : '') + '" data-id="' + esc(r.id) + '"><a class="popular-open" href="' + esc(safeURL(r.url)) + '" target="_blank" rel="noopener noreferrer"><span class="category-icon ' + esc((cat && cat.tone) || 'mint') + '">' + esc((r.title || '?')[0]) + faviconImg(r.url) + '</span><h3>' + esc(r.title) + '</h3><span class="card-link">↗</span><p>' + esc(r.desc || hostOf(r.url)) + '</p><div class="pills">' + tags + '</div></a>' +
  '<button class="popular-star ' + (fav ? 'active' : '') + '" data-user-fav="' + esc(r.id) + '" aria-label="' + (fav ? 'Убрать из избранного' : 'В избранное') + '">★</button>' +
  '<button class="popular-edit" data-user-edit="' + esc(r.id) + '" aria-label="Изменить">✎</button><button class="popular-delete" data-user-delete="' + esc(r.id) + '" aria-label="Удалить">×</button>' + statusBadge('user', r.id, r.status) + '</article>';
}
function renderPopular(list) {
 list = list || popular;
 var total = list.length, pages = Math.max(1, Math.ceil(total / POPULAR_PAGE_SIZE));
 if (popularPage >= pages) popularPage = pages - 1; if (popularPage < 0) popularPage = 0;
 var start = popularPage * POPULAR_PAGE_SIZE, slice = list.slice(start, start + POPULAR_PAGE_SIZE);
 var nav = pages > 1 ? '<div class="popular-pager"><button class="popular-prev" ' + (popularPage === 0 ? 'disabled' : '') + '>←</button><span class="popular-info">' + (popularPage + 1) + ' / ' + pages + '</span><button class="popular-next" ' + (popularPage >= pages - 1 ? 'disabled' : '') + '>→</button></div>' : '';
 popularGrid.innerHTML = slice.map(popularCardHTML).join('') + nav;
}
function renderFavorites() {
 var favPopular = popular.filter(function(p) { return favorites.has(p.id); });
 var favUser = resources.filter(function(r) { return favorites.has(r.id); });
 var pop = favPopular.length ? '<div class="popular-grid fav-grid">' + favPopular.map(popularCardHTML).join('') + '</div>' : '';
 var usr = favUser.length ? '<div class="popular-grid fav-grid">' + favUser.map(userCardHTML).join('') + '</div>' : '';
 var popHead = favPopular.length ? '<h3 class="resources-head">Из каталога (' + favPopular.length + ')</h3>' : '';
 var usrHead = favUser.length ? '<h3 class="resources-head">Мои ресурсы (' + favUser.length + ')</h3>' : '';
 var empty = favPopular.length + favUser.length === 0 ? '<div class="empty-category">Пока пусто. Нажми ☆ или ★ на любом ресурсе, чтобы добавить его в избранное.</div>' : '';
 var tools = '<div class="cat-actions" style="margin-bottom:18px"><button class="view-action" data-fav-pick>＋ Выбрать из каталога</button><button class="view-action secondary" data-fav-add>＋ Добавить новый</button></div>';
 $('#viewMessage').innerHTML = '<div class="category-header"><h2>Избранное</h2></div>' + tools + popHead + pop + usrHead + usr + empty;
}
function renderLinks() {
 quickLinks.innerHTML = links.map(function(x, i) {
  return '<div class="quick-row" data-idx="' + i + '"><a href="' + esc(safeURL(x[1])) + '" target="_blank" rel="noopener noreferrer"><i class="fav-dot">' + esc(x[2]) + faviconImg(x[1]) + '</i>&nbsp;' + esc(x[0]) + ' <span>↗</span></a><div class="quick-tools"><button data-link-edit="' + i + '" aria-label="Изменить ссылку">✎</button><button data-delete="' + i + '" aria-label="Удалить ссылку">×</button></div></div>';
 }).join('') || '<span class="muted">Пока нет ссылок</span>';
 quickLinks.setAttribute('data-sortable', 'links');
}
function renderCategory(slug, title) {
 var cat = categories.find(function(c) { return c.slug === slug; });
 var found = resources.filter(function(r) { return r.cat === slug; });
 var fromCatalog = popular.filter(function(p) { return (p.tags || []).indexOf(slug) !== -1; });
 var subs = categories.filter(function(c) { return c.parent === slug; });
 var emptyMsg = (slug === 'langs-study') ? '<div class="empty-category">Скоро здесь появится твой учебный план. А пока добавь первый ресурс — книгу, статью или курс.</div>' : '<div class="empty-category">Пока пусто. Добавь сюда первый ресурс — сборник, сервис или ссылку.</div>';
 var header = '<div class="category-header"><h2>' + esc(title) + '</h2><div class="cat-actions"><button class="view-action" data-add-in-cat>＋ Ресурс</button><button class="view-action secondary" data-add-subcat>＋ Подкатегорию</button>' + ((found.length || fromCatalog.length) ? '<button class="view-action secondary" data-move-res="' + esc(slug) + '">⇄ Перенести</button>' : '') + (cat ? '<button class="view-action secondary" data-editcat="' + esc(slug) + '">✎ Изменить</button><button class="view-action danger" data-deletecat="' + esc(slug) + '" aria-label="Удалить категорию">🗑</button>' : '') + '</div></div>';
 var subSection = '';
 if (subs.length) {
  var subItems = subs.map(function(sub) {
   var subRes = countInCats(getDescendantSlugs(sub.slug));
   return '<div class="subcat-item" data-category="' + esc(sub.slug) + '"><span class="category-icon ' + esc(sub.tone) + '">' + iconHTML(sub.icon) + '</span><div class="subcat-info"><b>' + esc(sub.title) + '</b><span>' + subRes + ' ' + ruPlural(subRes, 'ресурс', 'ресурса', 'ресурсов') + '</span></div><span class="subcat-tools"><button data-editcat="' + esc(sub.slug) + '" aria-label="Изменить подкатегорию" title="Изменить">✎</button><button data-deletecat="' + esc(sub.slug) + '" aria-label="Удалить подкатегорию" title="Удалить">🗑</button></span><b class="arrow">→</b></div>';
  }).join('');
  subSection = '<h3 class="subcat-head">Подкатегории (' + subs.length + ')</h3><div class="subcat-list">' + subItems + '</div>';
 }
 var catalogSection = fromCatalog.length ? '<h3 class="resources-head">Из каталога (' + fromCatalog.length + ')</h3><div class="popular-grid cat-pop-grid" data-sortable="cat-pop">' + fromCatalog.map(popularCardHTML).join('') + '</div>' : '';
 var rows = '<div class="popular-grid cat-pop-grid user-grid" data-sortable="cat-res">' + found.map(userCardHTML).join('') + '</div>';
 var chain = [];
 for (var pp = cat && cat.parent, n = 0; pp && n < 10; n++) { var pc = categories.find(function(x) { return x.slug === pp; }); if (!pc) break; chain.unshift(pc); pp = pc.parent; }
 var crumbs = '<nav class="cat-crumbs" aria-label="Путь"><button type="button" data-cat-root>Категории</button>' + chain.map(function(c) { return ' <span>›</span> <button type="button" data-cat-go="' + esc(c.slug) + '">' + esc(c.title) + '</button>'; }).join('') + ' <span>›</span> <b>' + esc(title) + '</b></nav>' +
  '<button type="button" class="view-action secondary cat-back" ' + (cat && cat.parent ? 'data-cat-go="' + esc(cat.parent) + '"' : 'data-cat-root') + '>← Назад</button>';
 $('#viewMessage').innerHTML = crumbs + header + subSection + catalogSection + '<h3 class="resources-head">' + (fromCatalog.length ? 'Мои ресурсы' : 'Ресурсы') + ' (' + found.length + ')</h3>' + (found.length ? rows : (fromCatalog.length ? '<div class="empty-category small">Своих ресурсов пока нет — добавь первый кнопкой «＋ Ресурс».</div>' : emptyMsg));
}

// ---------- редактирование ресурса: теги и статус ----------
function openResourceEditModal(kind, id) {
 var item = kind === 'pop' ? popular.find(function(p) { return p.id === id; }) : resources.find(function(r) { return r.id === id; });
 if (!item) return;
 var catField = '';
 if (kind === 'user') {
  var opts = '';
  (function walk(parent, depth) { categories.filter(function(c) { return parent == null ? !c.parent : c.parent === parent; }).forEach(function(c) { opts += '<option value="' + esc(c.slug) + '"' + (item.cat === c.slug ? ' selected' : '') + '>' + (depth ? new Array(depth + 1).join('— ') + ' ' : '') + esc(c.title) + '</option>'; walk(c.slug, depth + 1); }); })(null, 0);
  catField = '<label>Категория<select name="cat">' + opts + '</select></label>';
 }
 var statusOpts = '<option value="">— без статуса —</option>' + allStatuses().map(function(s) { return '<option' + (item.status === s ? ' selected' : '') + '>' + esc(s) + '</option>'; }).join('');
 openFormModal({
  kicker: 'KEWBOX / ИЗМЕНИТЬ РЕСУРС', title: 'Изменить ресурс',
  body: '<label>Название<input name="title" required maxlength="80" value="' + esc(item.title) + '"></label><label>Ссылка<input name="url" type="url" required value="' + esc(item.url) + '"></label><label>Описание<textarea name="desc" rows="3" maxlength="200">' + esc(item.desc) + '</textarea></label>' + catField + tagFieldHTML(item.tags || []) + '<label>Статус<select name="status">' + statusOpts + '</select></label>',
  onOpen: function(form) { bindTagField(form); bindMetaAutofill(form, { initialUrl: item.url }); },
  onSubmit: function(f) {
   var url = safeURL(String(f.get('url') || '').trim());
   if (url === '#') return toast('Нужна ссылка http:// или https://');
   item.title = String(f.get('title') || '').trim() || item.title; item.url = url; item.desc = String(f.get('desc') || '').trim() || item.desc;
   var editTags = parseTags(f.get('tags'));
   if (kind !== 'pop' && customLimitHit('customTags', customTagsOf(resources, item), editTags.filter(function(x) { return BASE_TAGS.indexOf(x) === -1; }))) { closeModal(); openProModal(customLimitMsg('тегов', 'customTags')); return; }
   var editStatus = f.get('status') || '';
   if (editStatus && allStatuses().indexOf(editStatus) === -1 && customLimitHit('customStatuses', customStatuses, [editStatus])) { closeModal(); openProModal(customLimitMsg('статусов', 'customStatuses')); return; }
   item.tags = editTags; item.status = editStatus;
   if (kind === 'pop') save('popular', popular); else { item.cat = f.get('cat') || item.cat; save('resources', resources); }
   closeModal(); refreshAll(); toast('Ресурс сохранён');
  }
 });
}

// ---------- перенос ссылок из одной категории в другую ----------
function openMoveResourcesModal(fromSlug) {
 var from = categories.find(function(c) { return c.slug === fromSlug; });
 var list = resources.filter(function(r) { return r.cat === fromSlug; }).map(function(r) { return { key: 'u:' + r.id, title: r.title, url: r.url }; });
 // «Из каталога» привязаны к категории тегом-слагом: перенос меняет этот тег.
 popular.filter(function(p) { return (p.tags || []).indexOf(fromSlug) !== -1; }).forEach(function(p) { list.push({ key: 'p:' + p.id, title: p.title, url: p.url }); });
 if (!list.length) { toast('В этой категории нет ссылок для переноса'); return; }
 var opts = '';
 (function walk(parent, depth) { categories.filter(function(c) { return parent == null ? !c.parent : c.parent === parent; }).forEach(function(c) { if (c.slug !== fromSlug) opts += '<option value="' + esc(c.slug) + '">' + (depth ? new Array(depth + 1).join('— ') + ' ' : '') + esc(c.title) + '</option>'; walk(c.slug, depth + 1); }); })(null, 0);
 if (!opts) { toast('Нет другой категории, куда переносить'); return; }
 var rows = list.map(function(r) { return '<label class="fav-pick-row"><input type="checkbox" name="mv" value="' + esc(r.key) + '" checked><span><b>' + esc(r.title) + '</b><small>' + esc(r.url) + '</small></span></label>'; }).join('');
 openFormModal({
  kicker: 'KEWBOX / ПЕРЕНОС', title: 'Перенести из «' + esc(from ? from.title : fromSlug) + '»', submit: 'Перенести',
  body: '<label>Куда перенести<select name="to">' + opts + '</select></label><label class="mv-all"><input type="checkbox" id="mvAll" checked> Выбрать все (' + list.length + ')</label><div class="mv-list">' + rows + '</div>',
  onOpen: function(form) {
   var all = form.querySelector('#mvAll'), boxes = Array.prototype.slice.call(form.querySelectorAll('input[name="mv"]'));
   all.addEventListener('change', function() { boxes.forEach(function(b) { b.checked = all.checked; }); });
   boxes.forEach(function(b) { b.addEventListener('change', function() { all.checked = boxes.every(function(x) { return x.checked; }); }); });
  },
  onSubmit: function(f) {
   var ids = f.getAll('mv'), to = f.get('to');
   if (!ids.length) return toast('Отметьте хотя бы одну ссылку');
   if (!categories.some(function(c) { return c.slug === to; })) return toast('Выберите категорию');
   var snap = snapState(), n = 0;
   var movedPop = false;
   resources.forEach(function(r) { if (ids.indexOf('u:' + r.id) !== -1 && r.cat === fromSlug) { r.cat = to; n++; } });
   popular.forEach(function(p) { if (ids.indexOf('p:' + p.id) === -1 || (p.tags || []).indexOf(fromSlug) === -1) return; p.tags = p.tags.filter(function(t) { return t !== fromSlug; }); if (p.tags.indexOf(to) === -1) p.tags.push(to); n++; movedPop = true; });
   save('resources', resources); if (movedPop) save('popular', popular);
   closeModal(); refreshAll();
   var dest = categories.find(function(c) { return c.slug === to; });
   toast('Перенесено ' + n + ' → «' + (dest ? dest.title : to) + '»', undoFor(snap));
  }
 });
}

// ---------- поиск с фильтрами ----------
var searchState = { q: '', cat: '', tags: [], date: 'any', status: 'any', sort: 'rel' };
function resetSearchState() { searchState = { q: '', cat: '', tags: [], date: 'any', status: 'any', sort: 'rel' }; }
function searchFiltersActive() { var s = searchState; return !!(s.cat || s.tags.length || s.date !== 'any' || s.status !== 'any'); }
function openSearch(q, patch) {
 resetSearchState(); Object.assign(searchState, patch || {}); searchState.q = q == null ? '' : q;
 var gs = $('#globalSearch'), hs = $('#search');
 if (gs) gs.value = searchState.q; if (hs) hs.value = searchState.q;
 showView('search', 'Поиск');
}
function syncSearch(value) {
 var gs = $('#globalSearch'), hs = $('#search');
 if (gs.value !== value) gs.value = value; if (hs && hs.value !== value) hs.value = value;
 var v = String(value || '').trim();
 if (v) {
  searchState.q = value;
  if (lastView.view !== 'search') { var keep = searchState; resetSearchState(); searchState.q = value; showView('search', 'Поиск'); }
  else renderSearchResults();
  if (document.activeElement === hs && gs) { gs.focus(); try { gs.setSelectionRange(gs.value.length, gs.value.length); } catch (e) {} }
 } else if (lastView.view === 'search') {
  searchState.q = '';
  if (searchFiltersActive()) renderSearchResults(); else showView('home', 'Главная');
 }
}
function catTitleOf(slug) { var c = categories.find(function(x) { return x.slug === slug; }); return c ? c.title : slug; }
function dateCutoff(kind) { var s = startOfDay(Date.now()); return kind === 'today' ? s : kind === 'week' ? s - 6 * 864e5 : kind === 'month' ? s - 29 * 864e5 : 0; }
function tokenMatch(hay, tags, tokens) {
 for (var i = 0; i < tokens.length; i++) {
  var tk = tokens[i];
  if (tk.charAt(0) === '#') { var tg = tk.slice(1); if (tg && !tags.some(function(t) { return t.indexOf(tg) === 0; })) return false; }
  else if (hay.indexOf(tk) === -1) return false;
 }
 return true;
}
function scoreOf(title, desc, tokens) {
 var t = normQ(title), d = normQ(desc), s = 0;
 tokens.forEach(function(k) { if (k.charAt(0) === '#') return; var i = t.indexOf(k); s += i === 0 ? 4 : i > 0 ? 3 : d.indexOf(k) >= 0 ? 1 : 0; });
 return s;
}
function runSearch() {
 var st = searchState, tokens = normQ(st.q).split(/\s+/).filter(Boolean);
 var catSet = st.cat ? getDescendantSlugs(st.cat) : null, cut = st.date !== 'any' ? dateCutoff(st.date) : 0;
 function filtersOK(item, itemCats) {
  if (catSet && !itemCats.some(function(c) { return catSet.indexOf(c) !== -1; })) return false;
  var tg = item.tags || [];
  if (!st.tags.every(function(t) { return tg.indexOf(t) !== -1; })) return false;
  if (cut && !(item.added && item.added >= cut)) return false;
  if (st.status === 'none' && item.status) return false;
  if (st.status !== 'any' && st.status !== 'none' && item.status !== st.status) return false;
  return true;
 }
 function hay(item, cats) { return normQ([item.title, item.desc, item.url, (item.tags || []).join(' '), item.status || '', cats.map(catTitleOf).join(' ')].join(' ')); }
 var users = resources.filter(function(r) { var cs = [r.cat]; return filtersOK(r, cs) && tokenMatch(hay(r, cs), r.tags || [], tokens); }).map(function(r) { return { kind: 'user', item: r, score: scoreOf(r.title, r.desc, tokens) }; });
 var pops = popular.filter(function(p) { var cs = (p.tags || []).filter(isCatSlug); return filtersOK(p, cs) && tokenMatch(hay(p, cs), p.tags || [], tokens); }).map(function(p) { return { kind: 'pop', item: p, score: scoreOf(p.title, p.desc, tokens) }; });
 var plain = !st.cat && !st.tags.length && st.date === 'any' && st.status === 'any';
 var lk = [], cats = [];
 if (plain && tokens.length) {
  lk = links.map(function(l, i) { return { kind: 'link', item: { title: l[0], url: l[1], icon: l[2], tags: [] }, score: scoreOf(l[0], l[1], tokens) }; }).filter(function(x) { return tokenMatch(normQ(x.item.title + ' ' + x.item.url), [], tokens); });
  cats = categories.filter(function(c) { return tokenMatch(normQ(c.title + ' ' + c.desc + ' ' + (c.aliases || '')), [], tokens); });
 }
 function sorter(a, b) {
  if (st.sort === 'new') return (b.item.added || 0) - (a.item.added || 0);
  if (st.sort === 'az') return String(a.item.title).localeCompare(String(b.item.title), 'ru');
  return b.score - a.score || (b.item.added || 0) - (a.item.added || 0);
 }
 users.sort(sorter); pops.sort(sorter); lk.sort(sorter);
 return { cats: cats, pops: pops, users: users, links: lk, total: cats.length + pops.length + users.length + lk.length };
}
function renderSearch() {
 var st = searchState, catOpts = '<option value="">Все категории</option>';
 (function walk(parent, depth) { categories.filter(function(c) { return parent == null ? !c.parent : c.parent === parent; }).forEach(function(c) { catOpts += '<option value="' + esc(c.slug) + '">' + (depth ? new Array(depth + 1).join('— ') + ' ' : '') + esc(c.title) + '</option>'; walk(c.slug, depth + 1); }); })(null, 0);
 var statusOpts = '<option value="any">Любой статус</option><option value="none">Без статуса</option>' + allStatuses().map(function(s) { return '<option>' + esc(s) + '</option>'; }).join('');
 $('#viewMessage').innerHTML = '<div class="category-header"><h2>Поиск</h2><span class="search-count" id="searchCount"></span></div>' +
  '<div class="search-filters">' +
  '<label>Категория<select id="fCat">' + catOpts + '</select></label>' +
  '<label>Добавлено<select id="fDate"><option value="any">За всё время</option><option value="today">Сегодня</option><option value="week">За 7 дней</option><option value="month">За 30 дней</option></select></label>' +
  '<label>Статус<select id="fStatus">' + statusOpts + '</select></label>' +
  '<label>Сортировка<select id="fSort"><option value="rel">По релевантности</option><option value="new">Сначала новые</option><option value="az">А → Я</option></select></label>' +
  '<button type="button" class="view-action secondary" id="fReset">Сбросить</button></div>' +
  '<div class="tag-filter" id="fTags"></div><p class="search-hint">Ищу по названиям, описаниям, ссылкам, тегам, категориям и подкатегориям. Теги пересекаются: выбери несколько — останутся ресурсы, у которых есть <b>все</b>. Можно писать <code>#ai</code> прямо в поиске.</p><div id="searchResults"></div>';
 $('#fCat').value = st.cat; $('#fDate').value = st.date; $('#fStatus').value = st.status; $('#fSort').value = st.sort;
 renderSearchTags(); renderSearchResults();
}
function refreshStatusFilter() {
 var sel = document.getElementById('fStatus'); if (!sel) return;
 var cur = searchState.status;
 sel.innerHTML = '<option value="any">Любой статус</option><option value="none">Без статуса</option>' + allStatuses().map(function(s) { return '<option>' + esc(s) + '</option>'; }).join('');
 sel.value = cur;
}
function renderSearchTags() {
 var host = document.getElementById('fTags'); if (!host) return;
 var list = topTags(24); searchState.tags.forEach(function(t) { if (list.indexOf(t) === -1) list.unshift(t); });
 host.innerHTML = list.length ? '<span class="tf-label">Теги:</span>' + list.map(function(t) { return '<button type="button" class="tag-chip' + (searchState.tags.indexOf(t) !== -1 ? ' on' : '') + '" data-sf-tag="' + esc(t) + '">#' + esc(t) + '</button>'; }).join('') : '<span class="muted">Тегов пока нет — добавляй их в форме ресурса или кнопкой ✎.</span>';
}
function renderSearchResults() {
 var host = document.getElementById('searchResults'); if (!host) return;
 var st = searchState, noQuery = !String(st.q).trim() && !searchFiltersActive();
 var counter = document.getElementById('searchCount');
 if (noQuery) {
  var fresh = resources.filter(function(r) { return r.added; }).sort(function(a, b) { return b.added - a.added; }).slice(0, 10);
  if (counter) counter.textContent = '';
  host.innerHTML = fresh.length ? '<h3 class="resources-head">Недавно добавленные</h3>' + fresh.map(function(r) { return userRowHTML(r, { crumb: catTitleOf(r.cat) }); }).join('') : '<div class="empty-category">Начни вводить запрос в строке поиска или выбери фильтр — например, тег.</div>';
  return;
 }
 var res = runSearch(), CAP = 60, html = '';
 if (counter) counter.textContent = 'Найдено: ' + res.total;
 if (res.cats.length) html += '<h3 class="resources-head">Категории и подкатегории (' + res.cats.length + ')</h3><div class="subcat-list">' + res.cats.slice(0, CAP).map(function(c) {
  var parent = c.parent ? '<span class="sc-parent">в «' + esc(catTitleOf(c.parent)) + '»</span>' : '';
  var n = countInCats(getDescendantSlugs(c.slug));
  return '<div class="subcat-item" data-category="' + esc(c.slug) + '"><span class="category-icon ' + esc(c.tone) + '">' + iconHTML(c.icon) + '</span><div class="subcat-info"><b>' + esc(c.title) + '</b><span>' + (c.parent ? 'подкатегория · ' : '') + n + ' ' + ruPlural(n, 'ресурс', 'ресурса', 'ресурсов') + parent + '</span></div><b class="arrow">→</b></div>';
 }).join('') + '</div>';
 if (res.pops.length) html += '<h3 class="resources-head">Из каталога (' + res.pops.length + ')</h3><div class="popular-grid search-grid">' + res.pops.slice(0, CAP).map(function(x) { return popularCardHTML(x.item); }).join('') + '</div>';
 if (res.users.length) html += '<h3 class="resources-head">Мои ресурсы (' + res.users.length + ')</h3>' + res.users.slice(0, CAP).map(function(x) { return userRowHTML(x.item, { crumb: catTitleOf(x.item.cat) }); }).join('');
 if (res.links.length) html += '<h3 class="resources-head">Быстрые ссылки (' + res.links.length + ')</h3>' + res.links.map(function(x) { return '<div class="user-resource" data-id="link"><a href="' + esc(safeURL(x.item.url)) + '" target="_blank" rel="noopener noreferrer"><i class="fav-dot">' + esc(x.item.icon || '◉') + faviconImg(x.item.url) + '</i><b>' + esc(x.item.title) + '</b><span>' + esc(hostOf(x.item.url)) + '</span>↗</a></div>'; }).join('');
 host.innerHTML = html || '<div class="empty-category">Ничего не нашлось. Попробуй другое слово или сбрось фильтры.</div>';
}
$('#viewMessage').addEventListener('change', function(e) {
 if (!document.getElementById('searchResults')) return;
 var id = e.target.id, map = { fCat: 'cat', fDate: 'date', fStatus: 'status', fSort: 'sort' };
 if (!map[id]) return;
 searchState[map[id]] = e.target.value; renderSearchResults();
});
$('#viewMessage').addEventListener('click', function(e) {
 if (!document.getElementById('searchResults')) return;
 var chip = e.target.closest('[data-sf-tag]');
 if (chip) { var t = chip.dataset.sfTag, i = searchState.tags.indexOf(t); if (i === -1) searchState.tags.push(t); else searchState.tags.splice(i, 1); renderSearchTags(); renderSearchResults(); return; }
 if (e.target.closest('#fReset')) { var q = searchState.q; resetSearchState(); searchState.q = q; renderSearch(); }
});

// ---------- статистика ----------
var statsRange = +loadGlobal('stats-range', 7) || 7, statsMetric = loadGlobal('stats-metric', 'res');
var MONTHS_RU = ['янв', 'фев', 'мар', 'апр', 'мая', 'июн', 'июл', 'авг', 'сен', 'окт', 'ноя', 'дек'], WD_RU = ['вс', 'пн', 'вт', 'ср', 'чт', 'пт', 'сб'];
function seriesFor(metric, n) {
 var today = startOfDay(Date.now()), counts = {}, field = metric === 'tasks' ? 'doneAt' : 'added', src = metric === 'tasks' ? tasks.filter(function(t) { return t.done; }) : resources;
 src.forEach(function(r) { if (r[field]) { var k = dayKey(r[field]); counts[k] = (counts[k] || 0) + 1; } });
 var out = [];
 for (var i = n - 1; i >= 0; i--) { var ms = today - i * 864e5, d = new Date(ms); out.push({ key: dayKey(ms), n: counts[dayKey(ms)] || 0, d: d, today: i === 0 }); }
 return out;
}
function barChart(series) {
 var W = 760, H = 240, ml = 30, mr = 8, mt = 14, mb = 32, n = series.length;
 var max = Math.max.apply(null, series.map(function(s) { return s.n; }).concat([3])), step = max <= 6 ? 1 : Math.ceil(max / 5), top = Math.ceil(max / step) * step;
 var ih = H - mt - mb, band = (W - ml - mr) / n, bw = Math.min(34, band * 0.62), svg = '<svg class="bar-chart" viewBox="0 0 ' + W + ' ' + H + '" role="img" aria-label="График добавлений по дням">';
 for (var v = 0; v <= top; v += step) { var y = mt + ih * (1 - v / top); svg += '<line class="grid" x1="' + ml + '" x2="' + (W - mr) + '" y1="' + y + '" y2="' + y + '"/><text class="ax" x="' + (ml - 6) + '" y="' + (y + 4) + '" text-anchor="end">' + v + '</text>'; }
 series.forEach(function(s, i) {
  var h = s.n ? Math.max(3, ih * s.n / top) : 2, x = ml + band * i + (band - bw) / 2, y2 = mt + ih - h;
  var label = (statsRange === 7 || i % 5 === 0 || i === n - 1) ? (statsRange === 7 ? WD_RU[s.d.getDay()] + ' ' + s.d.getDate() : s.d.getDate() + ' ' + MONTHS_RU[s.d.getMonth()]) : '';
  svg += '<rect class="bar' + (s.today ? ' is-today' : '') + (s.n ? '' : ' zero') + '" x="' + x.toFixed(1) + '" y="' + y2.toFixed(1) + '" width="' + bw.toFixed(1) + '" height="' + h.toFixed(1) + '" rx="3" style="animation-delay:' + (i * 18) + 'ms"><title>' + s.d.getDate() + ' ' + MONTHS_RU[s.d.getMonth()] + ': ' + s.n + '</title></rect>';
  if (s.n) svg += '<text class="val" x="' + (x + bw / 2).toFixed(1) + '" y="' + (y2 - 5).toFixed(1) + '" text-anchor="middle">' + s.n + '</text>';
  if (label) svg += '<text class="ax" x="' + (x + bw / 2).toFixed(1) + '" y="' + (H - 10) + '" text-anchor="middle">' + label + '</text>';
 });
 return svg + '</svg>';
}
function proLock(title) { return '<div class="stat-card pro-lock" data-pro role="button" tabindex="0"><h3>' + esc(title) + '</h3><p class="muted">🔒 Доступно в тарифе PRO</p></div>'; }
function renderStats() {
 var series = seriesFor(statsMetric, statsRange), total = series.reduce(function(a, s) { return a + s.n; }, 0);
 var best = series.reduce(function(a, s) { return s.n > a.n ? s : a; }, { n: 0 }), avg = (total / statsRange).toFixed(1).replace(/\.0$/, '');
 var undated = resources.filter(function(r) { return !r.added; }).length;
 var allRes = resources.length + popular.length;
 var doneTasks = tasks.filter(function(t) { return t.done; }).length, openTasks = tasks.length - doneTasks;
 var kpis = [['Всего ресурсов', allRes], [statsMetric === 'tasks' ? 'Выполнено за период' : 'Добавлено за период', total], ['Лучший день', best.n ? best.n + ' · ' + best.d.getDate() + ' ' + MONTHS_RU[best.d.getMonth()] : '—'], ['В среднем в день', avg], ['Избранных', favorites.size]];
 if (!isReadonlyProfile()) kpis.push(['Задач открыто', openTasks]);
 var catRows = categories.filter(function(c) { return !c.parent; }).map(function(c) { var n = countInCats(getDescendantSlugs(c.slug)); return { t: c.title, n: n }; }).sort(function(a, b) { return b.n - a.n; }).slice(0, 8), maxC = Math.max.apply(null, catRows.map(function(r) { return r.n; }).concat([1]));
 var tm = tagCounts(), tagList = Object.keys(tm).sort(function(a, b) { return tm[b] - tm[a]; }).slice(0, 16);
 var stCount = {}, stTotal = 0; resources.concat(popular).forEach(function(r) { if (r.status) { stCount[r.status] = (stCount[r.status] || 0) + 1; stTotal++; } });
 var stKeys = Object.keys(stCount).sort(function(a, b) { return stCount[b] - stCount[a]; });
 if (!isPro()) {
  var freeK = [kpis[0], kpis[4]].concat(isReadonlyProfile() ? [] : [kpis[5]]);
  $('#viewMessage').innerHTML = '<div class="category-header"><h2>Статистика</h2></div><div class="kpi-grid">' + freeK.map(function(k) { return '<div class="kpi"><span>' + k[0] + '</span><b>' + k[1] + '</b></div>'; }).join('') + '</div>' +
   proLock('График по дням и выбор периода') + proLock('Лучший день и среднее в день') +
   '<div class="stat-cols"><div class="stat-card"><h3>Ресурсы по категориям</h3>' + catRows.map(function(r) { return '<div class="hbar"><span>' + esc(r.t) + '</span><i><b style="width:' + Math.round(r.n / maxC * 100) + '%"></b></i><em>' + r.n + '</em></div>'; }).join('') + '</div>' + proLock('Теги и статусы') + '</div>';
  return;
 }
 $('#viewMessage').innerHTML = '<div class="category-header"><h2>Статистика</h2><div class="seg"><button data-stats-range="7" class="' + (statsRange === 7 ? 'on' : '') + '">Неделя</button><button data-stats-range="30" class="' + (statsRange === 30 ? 'on' : '') + '">Месяц</button></div></div>' +
  '<div class="kpi-grid">' + kpis.map(function(k) { return '<div class="kpi"><span>' + k[0] + '</span><b>' + k[1] + '</b></div>'; }).join('') + '</div>' +
  '<div class="stat-card"><div class="stat-head"><h3>' + (statsMetric === 'tasks' ? 'Выполненные задачи' : 'Добавленные ресурсы') + ' · ' + (statsRange === 7 ? 'последние 7 дней' : 'последние 30 дней') + '</h3><div class="seg small"><button data-stats-metric="res" class="' + (statsMetric === 'res' ? 'on' : '') + '">Ресурсы</button><button data-stats-metric="tasks" class="' + (statsMetric === 'tasks' ? 'on' : '') + '">Задачи</button></div></div>' + barChart(series) + (statsMetric === 'res' && undated ? '<p class="stat-note">У ' + undated + ' ресурсов нет даты добавления (они были созданы до появления статистики) — в графике их нет. Новые считаются автоматически.</p>' : '') + '</div>' +
  '<div class="stat-cols"><div class="stat-card"><h3>Ресурсы по категориям</h3>' + catRows.map(function(r) { return '<div class="hbar"><span>' + esc(r.t) + '</span><i><b style="width:' + Math.round(r.n / maxC * 100) + '%"></b></i><em>' + r.n + '</em></div>'; }).join('') + '</div>' +
  '<div class="stat-card"><h3>Теги</h3>' + (tagList.length ? '<div class="tag-cloud">' + tagList.map(function(t) { return '<button type="button" class="tag-chip" data-tag="' + esc(t) + '">#' + esc(t) + ' <small>' + tm[t] + '</small></button>'; }).join('') + '</div>' : '<p class="muted">Тегов пока нет.</p>') +
  '<h3 style="margin-top:20px">Статусы</h3>' + (stKeys.length ? '<div class="st-stack">' + stKeys.map(function(s) { return '<i class="' + statusClass(s) + '" style="flex:' + stCount[s] + '" title="' + esc(s) + ': ' + stCount[s] + '"></i>'; }).join('') + '</div><div class="st-legend">' + stKeys.map(function(s) { return '<span class="status-badge ' + statusClass(s) + '">' + esc(s) + ' · ' + stCount[s] + '</span>'; }).join('') + '</div>' : '<p class="muted">Пометь ресурсы статусами «Изучено», «В планах», «Устарело» — они появятся здесь.</p>') + '</div></div>';
}
$('#viewMessage').addEventListener('click', function(e) {
 var r = e.target.closest('[data-stats-range]'), m = e.target.closest('[data-stats-metric]');
 if (r) { statsRange = +r.dataset.statsRange; saveGlobal('stats-range', statsRange); renderStats(); }
 else if (m) { statsMetric = m.dataset.statsMetric; saveGlobal('stats-metric', statsMetric); renderStats(); }
});

// ---------- задачи: список + доска (мини-Miro) ----------
var tasks = load('tasks', []);
// Доски задач. «Основная» есть всегда и не удаляется — в неё попадают задачи без поля board.
// Остальные доски ограничены тарифом (проверяет сервер при сохранении ключа boards).
var MAIN_BOARD = 'main';
function normalizeBoards(list) {
 var out = [], seen = {};
 function add(id, name) {
  id = String(id || '').trim();
  if (!id || id === MAIN_BOARD || seen[id]) return;
  seen[id] = 1;
  out.push({ id: id, name: String(name || 'Доска').slice(0, 40) });
 }
 (Array.isArray(list) ? list : []).forEach(function(b) { if (b) add(b.id, b.name); });
 return [{ id: MAIN_BOARD, name: 'Основная', main: true }].concat(out);
}
var boards = normalizeBoards(load('boards', null));
var activeBoardId = boards.some(function(b) { return b.id === load('active-board', MAIN_BOARD); }) ? load('active-board', MAIN_BOARD) : MAIN_BOARD;
function saveBoards() { save('boards', boards); }
// Задачи текущей доски. Задачи без board считаются принадлежащими основной.
function boardTasks() { return tasks.filter(function(t) { return (t.board || MAIN_BOARD) === activeBoardId; }); }
function activeBoard() { return boards.find(function(b) { return b.id === activeBoardId; }) || boards[0]; }
function boardName(id) { var b = boards.find(function(x) { return x.id === id; }); return b ? b.name : 'Основная'; }
var taskMode = loadGlobal('task-mode', 'list'), taskHideDone = !!loadGlobal('task-hide-done', false);
var IMP = { 4: 'Критично', 3: 'Высокая', 2: 'Средняя', 1: 'Низкая' };
var EST = [[5, '5 мин'], [15, '15 мин'], [30, '30 мин'], [60, '1 час'], [120, '2 часа'], [240, '4 часа'], [480, '1 день']];
var NOTE_W = 190, LANE = 206, zTop = 10;
function estLabel(m) { m = +m || 0; if (!m) return ''; if (m < 60) return m + ' мин'; if (m >= 480 && m % 480 === 0) return (m / 480) + ' дн'; var h = Math.floor(m / 60), r = m % 60; return h + ' ч' + (r ? ' ' + r + ' мин' : ''); }
function dueDiff(d) { if (!d) return null; return Math.round((new Date(d + 'T00:00:00') - startOfDay(Date.now())) / 864e5); }
function dueLabel(d) { var x = dueDiff(d); if (x === null) return ''; if (x === 0) return 'сегодня'; if (x === 1) return 'завтра'; if (x === -1) return 'вчера'; return new Date(d + 'T00:00:00').toLocaleDateString('ru-RU', { day: 'numeric', month: 'short' }); }
function dueClass(t) { var x = dueDiff(t.due); return !t.due || t.done ? '' : x < 0 ? 'overdue' : x === 0 ? 'today' : ''; }
function saveTasks() { save('tasks', tasks); updateTaskBadge(); }
function updateTaskBadge() { var n = tasks.filter(function(t) { return !t.done; }).length, b = document.getElementById('taskBadge'); if (!b) return; b.hidden = !n; b.textContent = n; }
function taskSort(a, b) { return b.imp - a.imp || (a.due ? (b.due ? (a.due < b.due ? -1 : a.due > b.due ? 1 : 0) : -1) : (b.due ? 1 : 0)) || (a.created || 0) - (b.created || 0); }
// Важность из импортированного файла может быть чем угодно, а попадает в class — пропускаем только 1..4.
function impOf(t) { var n = +t.imp; return n >= 1 && n <= 4 && n === Math.floor(n) ? n : 2; }
function taskChips(t) {
 return '<i class="chip imp-chip imp-' + impOf(t) + '">' + IMP[impOf(t)] + '</i>' + (t.est ? '<i class="chip">⏱ ' + estLabel(t.est) + '</i>' : '') + (t.due ? '<i class="chip due ' + dueClass(t) + '">📅 ' + dueLabel(t.due) + '</i>' : '');
}
function taskRowHTML(t) {
 return '<div class="task-row imp-' + impOf(t) + (t.done ? ' done' : '') + '" data-task="' + esc(t.id) + '"><button class="task-check" data-task-toggle="' + esc(t.id) + '" aria-label="' + (t.done ? 'Вернуть в работу' : 'Готово') + '"><span>✓</span></button><div class="task-main"><b>' + esc(t.text) + '</b><div class="task-chips">' + taskChips(t) + '</div></div><div class="task-tools"><button data-task-edit="' + esc(t.id) + '" aria-label="Изменить">✎</button><button data-task-del="' + esc(t.id) + '" aria-label="Удалить">×</button></div></div>';
}
function autoPlace(t, idx) { t.x = (4 - t.imp) * LANE + 16; t.y = 44 + idx * 172; }
function arrangeBoard() {
 var counts = { 1: 0, 2: 0, 3: 0, 4: 0 };
 boardTasks().slice().sort(taskSort).forEach(function(t) { autoPlace(t, counts[t.imp]++); });
 saveTasks();
}
function taskNoteHTML(t) {
 return '<div class="task-note imp-' + impOf(t) + (t.done ? ' done' : '') + '" data-task="' + esc(t.id) + '" style="left:' + (Math.round(+t.x) || 0) + 'px;top:' + (Math.round(+t.y) || 0) + 'px;width:' + NOTE_W + 'px"><button class="task-check" data-task-toggle="' + esc(t.id) + '" aria-label="Готово"><span>✓</span></button><div class="tn-text">' + esc(t.text) + '</div><div class="task-chips">' + taskChips(t) + '</div><div class="tn-tools"><button data-task-edit="' + esc(t.id) + '" aria-label="Изменить">✎</button><button data-task-del="' + esc(t.id) + '" aria-label="Удалить">×</button></div></div>';
}
function fitBoard() {
 var host = document.getElementById('viewMessage'), cw = (host ? host.clientWidth : 800) - 44;
 LANE = Math.max(160, Math.min(206, Math.floor((cw - 16) / 4))); NOTE_W = LANE - 16;
}
function renderTasks() {
 if (taskMode === 'board') fitBoard();
 var mine = boardTasks();
 var open = mine.filter(function(t) { return !t.done; }), done = mine.filter(function(t) { return t.done; });
 var mins = open.reduce(function(a, t) { return a + (+t.est || 0); }, 0), overdue = open.filter(function(t) { return dueClass(t) === 'overdue'; }).length;
 var impOpts = [4, 3, 2, 1].map(function(i) { return '<option value="' + i + '"' + (i === 2 ? ' selected' : '') + '>' + IMP[i] + '</option>'; }).join('');
 var estOpts = EST.map(function(e) { return '<option value="' + e[0] + '"' + (e[0] === 30 ? ' selected' : '') + '>' + e[1] + '</option>'; }).join('');
 var boardTabs = '<div class="board-tabs">' + boards.map(function(b) {
   var n = tasks.filter(function(t) { return (t.board || MAIN_BOARD) === b.id && !t.done; }).length;
   return '<span class="board-tab-wrap' + (b.id === activeBoardId ? ' on' : '') + '"><button class="board-tab' + (b.id === activeBoardId ? ' on' : '') + '" data-board="' + esc(b.id) + '">' + esc(b.name) + (n ? '<small>' + n + '</small>' : '') + '</button>' +
    (b.main ? '' : '<button class="board-x" data-board-del="' + esc(b.id) + '" aria-label="Удалить доску">×</button>') + '</span>';
 }).join('') + '<button class="board-tab add" data-board-new title="Новая доска">＋</button></div>';
 var head = '<div class="category-header"><h2>Задачи</h2><div class="seg"><button data-task-mode="list" class="' + (taskMode === 'list' ? 'on' : '') + '">☰ Список</button><button data-task-mode="board" class="' + (taskMode === 'board' ? 'on' : '') + '">▦ Доска</button></div></div>' + boardTabs +
  '<div class="task-summary"><span><b>' + open.length + '</b> в работе</span><span><b>' + (mins ? estLabel(mins) : '0') + '</b> по времени</span>' + (overdue ? '<span class="warn"><b>' + overdue + '</b> просрочено</span>' : '') + '<span><b>' + done.length + '</b> готово</span></div>';
 var add = '<div class="task-add"><input id="taskText" maxlength="160" placeholder="Новая задача… (Enter — добавить)" autocomplete="off"><select id="taskImp" title="Важность">' + impOpts + '</select><select id="taskEst" title="Сколько займёт">' + estOpts + '</select><input id="taskDue" type="date" title="Срок"><button class="view-action" data-task-add>＋ Добавить</button></div>';
 var body = '';
 if (taskMode === 'list') {
  [4, 3, 2, 1].forEach(function(i) {
   var g = open.filter(function(t) { return t.imp === i; }).sort(taskSort);
   if (g.length) body += '<h3 class="task-group imp-' + i + '"><i></i>' + IMP[i] + ' <small>' + g.length + '</small></h3>' + g.map(taskRowHTML).join('');
  });
  if (!open.length) body += '<div class="empty-category">Задач нет. Запиши первую — укажи важность и сколько времени она займёт.</div>';
  if (done.length) body += '<h3 class="task-group done-head"><i></i>Готово <small>' + done.length + '</small><button class="link-btn" data-task-hide-done>' + (taskHideDone ? 'показать' : 'скрыть') + '</button><button class="link-btn" data-task-clear-done>очистить</button></h3>' + (taskHideDone ? '' : done.sort(function(a, b) { return (b.doneAt || 0) - (a.doneAt || 0); }).map(taskRowHTML).join(''));
 } else {
  var placeIdx = { 1: 0, 2: 0, 3: 0, 4: 0 }, changed = false;
  mine.forEach(function(t) { if (typeof t.x !== 'number' || typeof t.y !== 'number') { autoPlace(t, placeIdx[t.imp]++); changed = true; } });
  if (changed) saveTasks();
  var vis = mine.filter(function(t) { return !(taskHideDone && t.done); });
  body = '<div class="board-bar"><button class="view-action" data-task-new>＋ Стикер</button><button class="view-action secondary" data-task-arrange>⊞ Разложить по важности</button><button class="view-action secondary" data-task-hide-done>' + (taskHideDone ? '☐ Показать готовые' : '☑ Скрыть готовые') + '</button><span class="board-hint"><span class="hint-fine">Тащи стикеры мышью · двойной клик по полю — новый стикер</span><span class="hint-touch">Тащи стикер пальцем · ＋ Стикер — новый</span></span></div>' +
   '<div class="task-board" id="taskBoard"><div class="board-surface" id="boardSurface"><div class="lane-labels">' + [4, 3, 2, 1].map(function(i) { return '<span class="lane imp-' + i + '" style="left:' + ((4 - i) * LANE + 16) + 'px">' + IMP[i] + '</span>'; }).join('') + '</div>' + vis.map(taskNoteHTML).join('') + '</div></div>';
 }
 $('#viewMessage').innerHTML = head + (taskMode === 'list' ? add : '') + body;
 updateTaskBadge();
}
function openTaskModal(id, pos) {
 var t = id ? tasks.find(function(x) { return x.id === id; }) : null;
 var cur = t || { text: '', imp: 2, est: 30, due: '' };
 var estList = EST.slice(); if (cur.est && !estList.some(function(e) { return e[0] === +cur.est; })) estList.push([+cur.est, estLabel(cur.est)]);
 estList.sort(function(a, b) { return a[0] - b[0]; });
 openFormModal({
  kicker: 'KEWBOX / ЗАДАЧА', title: t ? 'Изменить задачу' : 'Новая задача', submit: t ? 'Сохранить →' : 'Добавить →',
  body: '<label>Что нужно сделать<textarea name="text" rows="3" required maxlength="300" placeholder="Например: разобрать закладки по тегам">' + esc(cur.text) + '</textarea></label>' +
   '<label>Важность<select name="imp">' + [4, 3, 2, 1].map(function(i) { return '<option value="' + i + '"' + (+cur.imp === i ? ' selected' : '') + '>' + IMP[i] + '</option>'; }).join('') + '</select></label>' +
   '<label>Сколько времени займёт<select name="est">' + estList.map(function(e) { return '<option value="' + e[0] + '"' + (+cur.est === e[0] ? ' selected' : '') + '>' + e[1] + '</option>'; }).join('') + '</select></label>' +
   '<label>Срок (необязательно)<input name="due" type="date" value="' + esc(cur.due || '') + '"></label>',
  onSubmit: function(f) {
   var text = String(f.get('text') || '').trim(); if (!text) return;
   var data = { text: text, imp: +f.get('imp') || 2, est: +f.get('est') || 0, due: f.get('due') || '' };
   if (t) Object.assign(t, data);
   else { var nt = Object.assign({ id: 't' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6), board: activeBoardId, done: false, created: Date.now() }, data); if (pos) { nt.x = Math.max(0, Math.round(pos.x)); nt.y = Math.max(0, Math.round(pos.y)); } tasks.push(nt); }
   saveTasks(); closeModal(); flipAll(renderTasks); toast(t ? 'Задача сохранена' : 'Задача добавлена');
  }
 });
}
function addQuickTask() {
 if (!guardWrite()) return;
 var inp = document.getElementById('taskText'); if (!inp) return;
 var text = inp.value.trim(); if (!text) { inp.focus(); return; }
 tasks.push({ id: 't' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6), text: text, board: activeBoardId, imp: +$('#taskImp').value || 2, est: +$('#taskEst').value || 0, due: $('#taskDue').value || '', done: false, created: Date.now() });
 saveTasks(); flipAll(renderTasks); var again = document.getElementById('taskText'); if (again) again.focus();
}
$('#viewMessage').addEventListener('keydown', function(e) { if (e.key === 'Enter' && e.target.id === 'taskText') { e.preventDefault(); addQuickTask(); } });
$('#viewMessage').addEventListener('click', function(e) {
 if (lastView.view !== 'tasks') return;
 var m = e.target.closest('[data-task-mode]');
 if (m) { taskMode = m.dataset.taskMode; saveGlobal('task-mode', taskMode); renderTasks(); return; }
 if (e.target.closest('[data-task-add]')) { addQuickTask(); return; }
 var tg = e.target.closest('[data-task-toggle]');
 if (tg) { var t = tasks.find(function(x) { return x.id === tg.dataset.taskToggle; }); if (t) { t.done = !t.done; t.doneAt = t.done ? Date.now() : null; saveTasks(); flipAll(renderTasks); } return; }
 var ed = e.target.closest('[data-task-edit]'); if (ed) { openTaskModal(ed.dataset.taskEdit); return; }
 var del = e.target.closest('[data-task-del]');
 if (del) {
  var snap = snapState(), tid = del.dataset.taskDel;
  smoothRemove(del.closest('.task-row,.task-note'), function() { tasks = tasks.filter(function(x) { return x.id !== tid; }); saveTasks(); renderTasks(); toast('Задача удалена', undoFor(snap)); });
  return;
 }
 if (e.target.closest('[data-task-hide-done]')) { taskHideDone = !taskHideDone; saveGlobal('task-hide-done', taskHideDone); flipAll(renderTasks); return; }
 if (e.target.closest('[data-task-clear-done]')) { var s2 = snapState(), ids = {}; boardTasks().forEach(function(x) { if (x.done) ids[x.id] = 1; }); tasks = tasks.filter(function(x) { return !ids[x.id]; }); saveTasks(); flipAll(renderTasks); toast('Готовые задачи очищены', undoFor(s2)); return; }
 if (e.target.closest('[data-task-new]')) { var b = document.getElementById('taskBoard'); openTaskModal(null, { x: (b ? b.scrollLeft : 0) + 30, y: (b ? b.scrollTop : 0) + 30 }); return; }
 if (e.target.closest('[data-task-arrange]')) { arrangeBoard(); flipBoard(); return; }
 var boardBtn = e.target.closest('[data-board]');
 if (boardBtn) { activeBoardId = boardBtn.dataset.board; save('active-board', activeBoardId); renderTasks(); return; }
 if (e.target.closest('[data-board-new]')) { openBoardModal(); return; }
 if (e.target.closest('[data-board-del]')) { deleteBoard(e.target.closest('[data-board-del]').dataset.boardDel); return; }
});
function openBoardModal() {
 // «Основная» уже есть всегда, поэтому лимитом считаются только добавленные доски.
 if (!isPro() && boards.length - 1 >= myLimits().boards - 1) { openProModal('Больше досок — это тариф PRO'); return; }
 openFormModal({
  kicker: 'KEWBOX / НОВАЯ ДОСКА', title: 'Добавить доску', submit: 'Создать доску →',
  body: '<label>Название доски<input name="name" required maxlength="40" placeholder="Например, Работа, Учёба, Покупки"></label>',
  onSubmit: function(f) {
   var name = String(f.get('name') || '').trim();
   if (!name) return;
   var id = 'b' + Date.now().toString(36) + Math.random().toString(36).slice(2, 4);
   boards.push({ id: id, name: name });
   saveBoards();
   activeBoardId = id; save('active-board', activeBoardId);
   closeModal(); renderTasks(); toast('Доска создана');
  }
 });
}
function deleteBoard(id) {
 var b = boards.find(function(x) { return x.id === id; });
 if (!b || b.main) return;
 var n = tasks.filter(function(t) { return (t.board || MAIN_BOARD) === id; }).length;
 var msg = n ? ('В доске «' + b.name + '» ' + n + ' задач. Они переедут в «Основную». Удалить доску?') : ('Удалить доску «' + b.name + '»?');
 if (!window.confirm(msg)) return;
 boards = boards.filter(function(x) { return x.id !== id; });
 tasks.forEach(function(t) { if (t.board === id) delete t.board; });
 if (activeBoardId === id) activeBoardId = MAIN_BOARD;
 saveBoards(); saveTasks(); save('active-board', activeBoardId);
 renderTasks(); toast('Доска удалена');
}
function flipBoard() {
 var notes = Array.from(document.querySelectorAll('.task-note')), first = notes.map(function(n) { return [n.offsetLeft, n.offsetTop]; });
 notes.forEach(function(n) { var t = tasks.find(function(x) { return x.id === n.dataset.task; }); if (t) { n.style.left = t.x + 'px'; n.style.top = t.y + 'px'; } });
 notes.forEach(function(n, i) { var dx = first[i][0] - n.offsetLeft, dy = first[i][1] - n.offsetTop; if (dx || dy) n.animate([{ transform: 'translate(' + dx + 'px,' + dy + 'px)' }, { transform: 'none' }], { duration: 480, easing: 'cubic-bezier(.2,.8,.2,1)' }); });
}
// двойной клик по пустому месту доски — новый стикер
$('#viewMessage').addEventListener('dblclick', function(e) {
 var surf = e.target.closest && e.target.closest('#boardSurface');
 if (!surf || e.target.closest('.task-note')) return;
 var r = surf.getBoundingClientRect(); openTaskModal(null, { x: e.clientX - r.left - NOTE_W / 2, y: e.clientY - r.top - 30 });
});
// перетаскивание стикеров
var noteDrag = null;
document.addEventListener('pointerdown', function(e) {
 var note = e.target.closest && e.target.closest('.task-note');
 if (!note || isReadonlyView() || (e.button != null && e.button > 0) || e.target.closest('button')) return;
 var t = tasks.find(function(x) { return x.id === note.dataset.task; }); if (!t) return;
 noteDrag = { note: note, t: t, sx: e.clientX, sy: e.clientY, ox: note.offsetLeft, oy: note.offsetTop, moved: false, surf: note.parentElement };
 try { note.setPointerCapture(e.pointerId); } catch (err) {}
 note.classList.add('dragging'); note.style.zIndex = ++zTop; e.preventDefault();
});
document.addEventListener('pointermove', function(e) {
 if (!noteDrag) return;
 var dx = e.clientX - noteDrag.sx, dy = e.clientY - noteDrag.sy;
 if (Math.abs(dx) + Math.abs(dy) > 3) noteDrag.moved = true;
 var maxX = noteDrag.surf.clientWidth - NOTE_W, maxY = noteDrag.surf.clientHeight - 60;
 var x = Math.min(Math.max(0, noteDrag.ox + dx), maxX), y = Math.min(Math.max(0, noteDrag.oy + dy), maxY);
 noteDrag.t.x = Math.round(x); noteDrag.t.y = Math.round(y); noteDrag.note.style.left = x + 'px'; noteDrag.note.style.top = y + 'px';
});
function endNoteDrag() { if (!noteDrag) return; noteDrag.note.classList.remove('dragging'); if (noteDrag.moved) saveTasks(); noteDrag = null; }
document.addEventListener('pointerup', endNoteDrag);
document.addEventListener('pointercancel', endNoteDrag);

// ---------- часы на главной ----------
var WEEKDAYS_FULL = ['воскресенье', 'понедельник', 'вторник', 'среда', 'четверг', 'пятница', 'суббота'];
var MONTHS_FULL = ['января', 'февраля', 'марта', 'апреля', 'мая', 'июня', 'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря'];
function tickClock() {
 var el = document.getElementById('heroClock'); if (!el) return;
 var d = new Date(), h = pad2(d.getHours()), m = pad2(d.getMinutes()), s = pad2(d.getSeconds());
 var H = el.querySelector('.hc-h'), M = el.querySelector('.hc-m'), S = el.querySelector('.hc-s');
 if (H.textContent !== h) H.textContent = h; if (M.textContent !== m) M.textContent = m; S.textContent = s;
 var wd = el.querySelector('.hc-wd'), dm = el.querySelector('.hc-dm'), w = WEEKDAYS_FULL[d.getDay()], dd = d.getDate() + ' ' + MONTHS_FULL[d.getMonth()];
 if (wd.textContent !== w) wd.textContent = w; if (dm.textContent !== dd) dm.textContent = dd;
 var bar = el.querySelector('.hc-bar b'); if (bar) bar.style.width = ((d.getHours() * 3600 + d.getMinutes() * 60 + d.getSeconds()) / 864) + '%';
}
tickClock(); setInterval(tickClock, 1000);

// ---------- «Мне повезёт» ----------
function luckyPick() {
 var pool = [], seen = {};
 function add(title, url) { var u = safeURL(url); if (u === '#' || seen[u]) return; seen[u] = 1; pool.push({ title: title, url: u }); }
 popular.forEach(function(p) { if (p.status !== 'Устарело') add(p.title, p.url); });
 resources.forEach(function(r) { if (r.status !== 'Устарело') add(r.title, r.url); });
 links.forEach(function(l) { add(l[0], l[1]); });
 document.querySelectorAll('[data-lucky]').forEach(function(b) { b.classList.remove('rolling'); void b.offsetWidth; b.classList.add('rolling'); });
 if (!pool.length) return toast('В базе пока нет ссылок');
 var pick = pool[Math.floor(Math.random() * pool.length)];
 var w = window.open(pick.url, '_blank', 'noopener,noreferrer');
 toast(w ? '🎲 Повезло: ' + pick.title : '🎲 ' + pick.title + ' — разреши всплывающие окна для этого сайта');
 return pick;
}
document.addEventListener('click', function(e) { if (e.target.closest && e.target.closest('[data-lucky]')) { e.preventDefault(); luckyPick(); } });

// ---------- синхронизация GitHub (панель в «Профиле») ----------
// Автобэкап JSON-данных: настраивает только админ (сервер отвечает 403 остальным).
function renderBackupPanel() {
 var host = document.getElementById('backupPanel');
 if (!isAdmin()) { if (host) host.remove(); return; }
 if (!host) { host = document.createElement('section'); host.id = 'backupPanel'; host.className = 'sync-panel'; $('#viewMessage').appendChild(host); }
 fetch('/api/backup/status', { headers: { Accept: 'application/json' } }).then(function(r) { return r.ok ? r.json() : null; }).then(function(st) {
  if (!st || !st.success) { host.remove(); return; }
  var opts = [[60, 'час'], [360, '6 часов'], [1440, 'сутки'], [10080, 'неделю']].concat([60, 360, 1440, 10080].indexOf(st.intervalMin) < 0 ? [[st.intervalMin, st.intervalMin + ' мин']] : []).map(function(o) { return '<option value="' + o[0] + '"' + (st.intervalMin === o[0] ? ' selected' : '') + '>' + o[1] + '</option>'; }).join('');
  host.innerHTML = '<h3>🗂 Бэкап всего сервера</h3>' +
   '<p class="sync-status">Копий: <b>' + st.count + '</b> · последняя: <b>' + (st.last ? esc(new Date(st.last).toLocaleString('ru-RU')) : 'ещё не было') + '</b> · хранить: ' + st.keep + (st.lastError ? ' · <span class="bad">' + esc(st.lastError) + '</span>' : '') + '</p>' +
   '<div class="sync-actions"><button class="view-action" data-backup-run>Бэкап сейчас</button>' +
   '<label class="sync-auto"><input type="checkbox" data-backup-on' + (st.enabled ? ' checked' : '') + '> автоматически раз в <select data-backup-min>' + opts + '</select></label></div>' +
   '<div class="sync-actions"><label class="sync-auto"><input type="checkbox" data-gitauto-on' + (st.gitAuto ? ' checked' : '') + '> отправлять на GitHub в фоне после каждого изменения</label></div>' +
   (st.gitAuto ? '<p class="sync-status">Последняя отправка: <b>' + (st.gitLast ? esc(new Date(st.gitLast).toLocaleString('ru-RU')) : 'ещё не было') + '</b>' + (st.gitError ? ' · <span class="bad">' + esc(st.gitError) + '</span>' : '') + '</p>' : '') +
   '<p class="sync-status">Каждая копия делается дважды: в папке данных (только JSON) и отдельно в <code>' + esc(st.extDir || '') + '</code> (JSON + база аккаунтов, ' + st.extCount + ' шт.). Для надёжности укажи другой диск через <code>KEWBOX_BACKUP_DIR</code>. В GitHub база с паролями не отправляется.</p>';
 }).catch(function() { host.remove(); });
}
// Личный бэкап PRO: копии только своих данных на сервере + восстановление (чужое не затрагивается).
function fmtSnap(n) { var m = /^(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})/.exec(n); return m ? m[3] + '.' + m[2] + '.' + m[1] + ' ' + m[4] + ':' + m[5] + ':' + m[6] : n; }
function renderMyBackup() {
 var host = document.getElementById('myBackupPanel');
 if (!isPro()) { if (host) host.remove(); return; }
 if (!host) { host = document.createElement('section'); host.id = 'myBackupPanel'; host.className = 'sync-panel'; $('#viewMessage').appendChild(host); }
 fetch('/api/mybackup', { headers: { Accept: 'application/json' } }).then(function(r) { return r.ok ? r.json() : null; }).then(function(st) {
  if (!st || !st.success) { host.remove(); return; }
  var list = st.snaps.length ? '<ul class="mb-list">' + st.snaps.map(function(n) { return '<li><span>' + esc(fmtSnap(n)) + '</span><button class="view-action secondary" data-mb-restore="' + esc(n) + '">Восстановить</button></li>'; }).join('') + '</ul>' : '<p class="sync-status">Копий пока нет.</p>';
  host.innerHTML = '<h3>🗂 Бэкап моих данных</h3>' +
   '<p class="sync-status">Копии твоих ресурсов, задач и настроек лежат на сервере (последние ' + st.keep + '). Последняя: <b>' + (st.last ? esc(new Date(st.last).toLocaleString('ru-RU')) : 'ещё не было') + '</b>. Чужие данные в копию не попадают.</p>' +
   '<div class="sync-actions"><button class="view-action" data-mb-run>Создать копию сейчас</button>' +
   '<label class="sync-auto"><input type="checkbox" data-mb-auto' + (st.auto ? ' checked' : '') + '> автоматически раз в сутки</label></div>' + list +
   '<p class="sync-status">Перед восстановлением текущее состояние тоже сохраняется как копия, так что откатить можно.</p>';
 }).catch(function() { host.remove(); });
}
function renderSyncPanel() {
 renderMyBackup();
 renderBackupPanel();
 var host = document.getElementById('syncPanel');
 if (!host) { host = document.createElement('section'); host.id = 'syncPanel'; host.className = 'sync-panel'; $('#viewMessage').appendChild(host); }
 // Синхронизация забирает всю папку data/ в Git, поэтому это PRO. Показываем замок,
 // а не прячем: так понятно, что функция есть и что она стоит денег.
 if (!isPro()) {
  host.innerHTML = '<h3>🗂 Бэкап</h3>' +
   '<p class="sync-locked">Личные резервные копии с восстановлением в один клик доступны на тарифе <b>PRO</b>.</p>' +
   '<button class="view-action" data-pro>Что даёт PRO</button>';
  return;
 }
 // Git забирает данные всех аккаунтов сервера, поэтому запускает его только администратор (сервер проверяет сам).
 if (!isAdmin()) { host.remove(); return; }
 host.innerHTML = '<h3>☁ Бэкап на GitHub (весь сервер)</h3><p class="sync-status" id="syncStatus">Проверяю…</p><div class="sync-actions" id="syncActions"></div>';
 fetch('/api/sync/status').then(function(r) { return r.json(); }).then(function(st) {
  var s = document.getElementById('syncStatus'), a = document.getElementById('syncActions'); if (!s) return;
  if (!st.git) { s.innerHTML = 'Git не найден. ' + esc(st.hint || ''); return; }
  if (!st.repo) { s.innerHTML = 'Не настроено. ' + esc(st.hint || '') + ' Подробности — в файле <code>SYNC-GITHUB.md</code>.'; return; }
  s.innerHTML = 'Репозиторий: <b>' + esc(st.remote || '—') + '</b> · ветка <b>' + esc(st.branch || '—') + '</b> · не отправлено изменений: <b>' + st.dirty + '</b>' + (st.last ? ' · последний коммит: ' + esc(new Date(st.last).toLocaleString('ru-RU')) : '');
  a.innerHTML = '<button class="view-action" data-sync-run>⇅ Синхронизировать сейчас</button><label class="sync-auto"><input type="checkbox" data-sync-auto' + (syncAuto.on ? ' checked' : '') + '> авто каждые <select data-sync-min>' + [5, 15, 30, 60].map(function(m) { return '<option value="' + m + '"' + (syncAuto.minutes === m ? ' selected' : '') + '>' + m + ' мин</option>'; }).join('') + '</select></label>';
 }).catch(function() { var s = document.getElementById('syncStatus'); if (s) s.textContent = 'Сервер не отвечает (синхронизация доступна только при запущенном Kewbox).'; });
}
var syncAuto = Object.assign({ on: false, minutes: 15 }, loadGlobal('sync-auto', null) || {}), syncBusyClient = false, syncNext = Date.now() + syncAuto.minutes * 60000;
function runSync(silent) {
 if (!isPro()) { if (!silent) toast('Синхронизация доступна на тарифе PRO'); return Promise.resolve(); }
 if (syncBusyClient) return Promise.resolve();
 syncBusyClient = true;
 var btn = document.querySelector('[data-sync-run]'); if (btn) { btn.disabled = true; btn.textContent = '⟳ Синхронизирую…'; btn.classList.add('spin'); }
 return fetch('/api/sync', { method: 'POST' }).then(function(r) { return r.json().then(function(j) { return { ok: r.ok, j: j }; }); }).then(function(x) {
  syncBusyClient = false;
  if (x.ok && x.j.success) {
   if (x.j.pulled) { toast('Получены изменения с GitHub — обновляю…'); setTimeout(function() { location.reload(); }, 900); }
   else if (!silent) toast('Синхронизировано ✓');
   if (!x.j.pulled) renderSyncPanel();
  } else if (x.j && x.j.conflict) {
   var s = document.getElementById('syncStatus'), a = document.getElementById('syncActions');
   if (s && a) { s.innerHTML = '<span class="bad">' + esc(x.j.error) + '</span>'; a.innerHTML = '<button class="view-action" data-sync-resolve="local">Оставить мои данные</button><button class="view-action secondary" data-sync-resolve="remote">Взять данные с GitHub</button>'; }
   else toast('Конфликт синхронизации — открой «Профиль»');
  } else toast((x.j && x.j.error) || 'Не удалось синхронизировать');
 }).catch(function() { syncBusyClient = false; toast('Сервер не отвечает'); renderSyncPanel(); });
}
function backupPost(url, body) {
 return fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) }).then(function(r) { return r.json(); });
}
$('#viewMessage').addEventListener('click', function(e) {
 if (e.target.closest('[data-backup-run]')) {
  var b = e.target.closest('[data-backup-run]'); b.disabled = true;
  backupPost('/api/backup/run').then(function(j) { toast(j.success ? 'Копия создана: ' + j.dir : (j.error || 'Не получилось')); renderBackupPanel(); }).catch(function() { b.disabled = false; toast('Сервер не отвечает'); });
  return;
 }
 var mbRun = e.target.closest('[data-mb-run]');
 if (mbRun) { mbRun.disabled = true; backupPost('/api/mybackup').then(function(j) { toast(j.success ? (j.unchanged ? 'Изменений нет — последняя копия актуальна' : 'Копия создана') : (j.error || 'Не получилось')); renderMyBackup(); }).catch(function() { mbRun.disabled = false; toast('Сервер не отвечает'); }); return; }
 var mbRes = e.target.closest('[data-mb-restore]');
 if (mbRes) {
  if (!mbRes.dataset.armed) { mbRes.dataset.armed = '1'; mbRes.dataset.label = mbRes.textContent; mbRes.textContent = 'Точно? Текущее заменится'; mbRes.classList.add('armed'); setTimeout(function() { if (mbRes.isConnected) { delete mbRes.dataset.armed; mbRes.textContent = mbRes.dataset.label; mbRes.classList.remove('armed'); } }, 4000); return; }
  savesFrozen = true;
  backupPost('/api/mybackup/restore', { name: mbRes.dataset.mbRestore }).then(function(j) {
   if (!j.success) savesFrozen = false;
   if (j.success) {
    freezeAfterRestore();
    try { localStorage.setItem('kewbox:restored', String(Date.now())); } catch (e) {}
    toast('Восстановлено — обновляю…'); setTimeout(function() { location.reload(); }, 900);
   } else toast(j.error || 'Не получилось');
  }).catch(function() { savesFrozen = false; toast('Сервер не отвечает'); });
  return;
 }
 if (e.target.closest('[data-sync-run]')) { runSync(false); return; }
 var res = e.target.closest('[data-sync-resolve]');
 if (res) {
  if (!res.dataset.armed) { res.dataset.armed = '1'; res.dataset.label = res.textContent; res.textContent = res.dataset.syncResolve === 'local' ? 'Точно? Перезапишу GitHub' : 'Точно? Мои правки пропадут'; res.classList.add('armed'); setTimeout(function() { if (res.isConnected) { delete res.dataset.armed; res.textContent = res.dataset.label; res.classList.remove('armed'); } }, 4000); return; }
  fetch('/api/sync/resolve', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ strategy: res.dataset.syncResolve }) }).then(function(r) { return r.json(); }).then(function(j) {
   if (j.success) { toast('Готово'); if (j.pulled) setTimeout(function() { location.reload(); }, 700); else renderSyncPanel(); } else toast(j.error || 'Не получилось');
  }).catch(function() { toast('Сервер не отвечает'); });
 }
});
$('#viewMessage').addEventListener('change', function(e) {
 if (e.target.matches('[data-mb-auto]')) { backupPost('/api/mybackup/config', { auto: e.target.checked }).then(function(j) { toast(j.success ? (j.auto ? 'Автокопия раз в сутки включена' : 'Автокопия выключена') : (j.error || 'Не получилось')); }).catch(function() { toast('Сервер не отвечает'); renderMyBackup(); }); return; }
 if (e.target.matches('[data-backup-on]')) backupPost('/api/backup/config', { enabled: e.target.checked }).then(function(j) { toast(j.success ? (j.enabled ? 'Автобэкап включён' : 'Автобэкап выключен') : (j.error || 'Не получилось')); }).catch(function() { toast('Сервер не отвечает'); renderBackupPanel(); });
 if (e.target.matches('[data-backup-min]')) backupPost('/api/backup/config', { intervalMin: +e.target.value }).then(function(j) { if (!j.success) toast(j.error || 'Не получилось'); }).catch(function() { toast('Сервер не отвечает'); });
 if (e.target.matches('[data-gitauto-on]')) { backupPost('/api/backup/config', { gitAuto: e.target.checked }).then(function(j) { toast(j.success ? (j.gitAuto ? 'Фоновая отправка на GitHub включена' : 'Фоновая отправка выключена') : (j.error || 'Не получилось')); renderBackupPanel(); }).catch(function() { toast('Сервер не отвечает'); renderBackupPanel(); }); return; }
 if (e.target.matches('[data-sync-auto]')) { syncAuto.on = e.target.checked; saveGlobal('sync-auto', syncAuto); syncNext = Date.now() + syncAuto.minutes * 60000; toast(syncAuto.on ? 'Автосинхронизация включена' : 'Автосинхронизация выключена'); }
 if (e.target.matches('[data-sync-min]')) { syncAuto.minutes = +e.target.value; saveGlobal('sync-auto', syncAuto); syncNext = Date.now() + syncAuto.minutes * 60000; }
});
setInterval(function() { if (syncAuto.on && isPro() && Date.now() >= syncNext) { syncNext = Date.now() + syncAuto.minutes * 60000; runSync(true); } }, 20000);

// ---------- PWA ----------
if ('serviceWorker' in navigator && /^https?:$/.test(location.protocol)) window.addEventListener('load', function() { navigator.serviceWorker.register('/sw.js').catch(function() {}); });
window.__installEvt = null;
// Кнопка установки видна всегда, кроме уже запущенного приложения: событие beforeinstallprompt браузер присылает
// не всегда (Firefox и Safari — никогда, Chrome — не сразу после удаления или отказа). Без события — подсказка, где установить.
function isStandaloneApp() {
 try { return window.matchMedia('(display-mode: standalone)').matches || window.matchMedia('(display-mode: window-controls-overlay)').matches || navigator.standalone === true; } catch (e) { return false; }
}
function showInstallHelp() {
 var ua = navigator.userAgent, ios = /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1);
 var how = ios ? 'В Safari нажми «Поделиться» (квадрат со стрелкой) → «На экран „Домой“».'
  : /Firefox\//.test(ua) ? 'Firefox не умеет ставить сайты как приложения. Открой Kewbox в Chrome, Edge или Яндекс Браузере и нажми эту кнопку там.'
  : /Android/.test(ua) ? 'Открой меню браузера (⋮) → «Установить приложение» или «Добавить на главный экран».'
  : 'Нажми значок установки в правой части адресной строки (монитор со стрелкой) или открой меню браузера (⋮) → «Установить Kewbox» / «Приложения» → «Установить этот сайт как приложение». Если Kewbox уже установлен, он есть в меню «Пуск» и в chrome://apps — удали его там, чтобы поставить заново.';
 toggleStyleMenu(false);
 openFormModal({ kicker: 'KEWBOX / ПРИЛОЖЕНИЕ', title: 'Установить как приложение', submit: 'Понятно', body: '<p class="sync-status">' + esc(how) + '</p>', onSubmit: function() { closeModal(); } });
}
window.addEventListener('beforeinstallprompt', function(e) { e.preventDefault(); window.__installEvt = e; refreshStyleMenu(); });
window.addEventListener('appinstalled', function() { window.__installEvt = null; refreshStyleMenu(); toast('Kewbox установлен как приложение'); });
styleMenu.addEventListener('click', function(e) {
 if (!e.target.closest('[data-install]')) return;
 if (!window.__installEvt) { showInstallHelp(); return; }
 window.__installEvt.prompt(); window.__installEvt.userChoice.then(function() { window.__installEvt = null; refreshStyleMenu(); });
});
styleMenu.addEventListener('change', function(e) { if (e.target.matches && e.target.matches('[data-fav]')) { setFavicons(e.target.checked); refreshStyleMenu(); } });

// ---------- подключение новых разделов ----------
function rerenderCurrentView() {
 var v = lastView.view;
 if (v === 'categories') {
  var c = activeCategory ? categories.find(function(x) { return x.slug === activeCategory; }) : null;
  if (c) { renderCategory(c.slug, c.title); $('#crumbTitle').textContent = String(c.title).toUpperCase(); }
  else { activeCategory = null; renderAllCategories(); $('#crumbTitle').textContent = 'КАТЕГОРИИ'; }
 } else if (v === 'favorites') renderFavorites();
 else if (v === 'recent') renderRecent();
 else if (v === 'collections') renderCollections();
 else if (v === 'search') renderSearch();
 else if (v === 'tasks') renderTasks();
 else if (v === 'stats') renderStats();
 else if (v === 'admin') renderAdmin();
}
function refreshAll() {
 renderSidebarNav(); renderCategories(); renderPopular(); renderLinks(); updateStats();
 if (!$('#viewMessage').hidden) rerenderCurrentView();
 refreshSidebarEditButtons(); updateTaskBadge();
 try { refreshCategorySelect(); } catch (e) {}
}
var _showViewV4 = showView;
showView = function(view, title) {
 _showViewV4(view, title);
 if (view === 'search' || view === 'tasks' || view === 'stats' || view === 'admin') {
  ['#categoriesSection', '#popularSection', '.hero', '.search-box'].forEach(function(s) { var el = $(s); if (el) el.hidden = true; });
  $('#viewMessage').hidden = false;
  $('#crumbTitle').textContent = String(title).toUpperCase();
  if (view === 'search') renderSearch(); else if (view === 'tasks') renderTasks(); else if (view === 'stats') renderStats(); else renderAdmin();
 }
 if (view === 'profile') renderSyncPanel();
 if (view !== 'search') { var gs = $('#globalSearch'), hs = $('#search'); if (gs && gs.value) gs.value = ''; if (hs && hs.value) hs.value = ''; }
 document.body.dataset.view = view;
};
// ---------- админка ----------
function renderAdmin() {
 var box = $('#viewMessage');
 if (!isAdmin()) { box.innerHTML = '<h2>Админка</h2><p>Раздел доступен только администратору.</p>'; return; }
 box.innerHTML = '<h2>Админка</h2><p>Пользователи и тарифы. PRO выдаётся здесь вручную — оплата пока не подключена.</p>' +
  '<div id="adminBody"><p class="admin-loading">Загружаем…</p></div>';
 fetch('/api/admin/users').then(function(r) { return r.json(); }).then(function(j) {
  var body = $('#adminBody');
  if (!body) return;
  if (!j || !j.success) { body.innerHTML = '<p class="admin-loading">Не удалось загрузить список</p>'; return; }
  var s = j.stats;
  var rows = j.users.map(function(u) {
   return '<tr class="' + (u.disabled ? 'is-off' : '') + '">' +
    '<td><b>' + escapeHTML(u.username) + '</b><small>' + new Date(u.createdAt).toLocaleDateString('ru-RU') + '</small></td>' +
    '<td>' + (u.role === 'admin' ? '<span class="badge badge-admin">админ</span>' : '<span class="badge">пользователь</span>') + '</td>' +
    '<td><span class="badge ' + (u.plan === 'pro' ? 'badge-pro' : '') + '">' + (u.plan === 'pro' ? 'PRO' : 'FREE') + '</span></td>' +
    '<td class="admin-ops">' +
    '<button class="view-action" data-plan="' + escapeHTML(u.id) + '" data-to="' + (u.plan === 'pro' ? 'free' : 'pro') + '">' + (u.plan === 'pro' ? 'Снять PRO' : 'Выдать PRO') + '</button>' +
    '<button class="view-action" data-toggle-role="' + escapeHTML(u.id) + '" data-to="' + (u.role === 'admin' ? 'user' : 'admin') + '">' + (u.role === 'admin' ? 'Сделать пользователем' : 'Сделать админом') + '</button>' +
    '<button class="view-action" data-block="' + escapeHTML(u.id) + '" data-to="' + (u.disabled ? '0' : '1') + '">' + (u.disabled ? 'Разблокировать' : 'Заблокировать') + '</button>' +
    (u.id === me.id ? '' : '<button class="view-action danger" data-rmuser="' + escapeHTML(u.id) + '">Удалить</button>') +
    '</td></tr>';
  }).join('');
  body.innerHTML =
   '<div class="admin-stats">' +
   '<div class="admin-stat"><b>' + s.users + '</b><small>всего</small></div>' +
   '<div class="admin-stat"><b>' + s.pro + '</b><small>PRO</small></div>' +
   '<div class="admin-stat"><b>' + (s.users - s.pro) + '</b><small>FREE</small></div>' +
   '<div class="admin-stat"><b>' + s.profiles + '</b><small>профилей</small></div>' +
   '</div>' +
   '<div class="admin-table-wrap"><table class="admin-table"><thead><tr><th>Пользователь</th><th>Роль</th><th>Тариф</th><th>Действия</th></tr></thead><tbody>' + rows + '</tbody></table></div>';
 }).catch(function() { var b = $('#adminBody'); if (b) b.innerHTML = '<p class="admin-loading">Сервер недоступен</p>'; });
}

function adminAction(patch) {
 return fetch('/api/admin/users/' + patch.id, {
  method: patch.method || 'PATCH',
  headers: { 'Content-Type': 'application/json' },
  body: patch.method === 'DELETE' ? undefined : JSON.stringify(patch.body || {})
 }).then(function(r) { return r.json().then(function(j) { return { ok: r.ok, body: j }; }); })
  .then(function(out) {
   if (!out.ok) { toast((out.body && out.body.error) || 'Не получилось'); return; }
   toast('Готово');
   renderAdmin();
  }).catch(function() { toast('Сервер недоступен'); });
}

document.body.addEventListener('click', function(e) {
 var plan = e.target.closest('[data-plan]');
 if (plan) { adminAction({ id: plan.dataset.plan, body: { plan: plan.dataset.to } }); return; }
 var role = e.target.closest('[data-toggle-role]');
 if (role) { adminAction({ id: role.dataset.toggleRole, body: { role: role.dataset.to } }); return; }
 var block = e.target.closest('[data-block]');
 if (block) { adminAction({ id: block.dataset.block, body: { disabled: block.dataset.to === '1' } }); return; }
 var rm = e.target.closest('[data-rmuser]');
 if (rm) {
  if (!window.confirm('Удалить аккаунт? Его файлы уйдут из обращения, восстановить их будет нельзя.')) return;
  adminAction({ id: rm.dataset.rmuser, method: 'DELETE' });
  return;
 }
});

if (isAdmin()) {
 var nav = document.querySelector('.primary-nav');
 if (nav && !document.querySelector('[data-view="admin"]')) {
  var btn = document.createElement('button');
  btn.className = 'nav-item';
  btn.dataset.view = 'admin';
  btn.innerHTML = '🛡 <span>Админка</span>';
  nav.appendChild(btn);
  btn.addEventListener('click', function() { showView('admin', 'Админка'); });
 }
}

// Профиль мог смениться при перезагрузке — показываем сохранённый тост.
(function showPendingToast() {
 try {
  var t = sessionStorage.getItem('kewbox:pending-toast');
  if (t) { sessionStorage.removeItem('kewbox:pending-toast'); setTimeout(function() { toast(t); }, 300); }
 } catch (e) {}
})();

// ---------- меню аккаунта в шапке ----------
// Раньше аватар был просто буквой и ничего не делал: выйти и войти в другой аккаунт
// было негде. Теперь по клику открывается меню с профилем, тарифами и выходом.
var accountMenu = document.createElement('div');
accountMenu.className = 'style-menu account-menu';
accountMenu.id = 'accountMenu';
accountMenu.setAttribute('role', 'menu');
document.body.appendChild(accountMenu);
var avatarBtn = document.querySelector('.topbar .avatar');
if (avatarBtn) {
 avatarBtn.setAttribute('role', 'button');
 avatarBtn.setAttribute('tabindex', '0');
 avatarBtn.setAttribute('aria-haspopup', 'true');
 avatarBtn.setAttribute('aria-label', 'Аккаунт: меню');
 avatarBtn.title = 'Аккаунт: ' + me.username;
 avatarBtn.textContent = String(me.username || '?').slice(0, 1).toUpperCase();
 avatarBtn.classList.add('is-' + (isPro() ? 'pro' : 'free'));
}
// Пункт «Telegram-бот» показываем, только если администратор включил бота на сервере.
var tgBotOn = false, tgBotAsked = false;
function refreshAccountMenu() {
 if (!tgBotAsked) {
  tgBotAsked = true;
  fetch('/api/account/telegram', { headers: { Accept: 'application/json' } }).then(function(r) { return r.ok ? r.json() : null; }).then(function(j) {
   if (j && j.enabled) { tgBotOn = true; if (accountMenu.classList.contains('open')) refreshAccountMenu(); }
  }).catch(function() { tgBotAsked = false; });
 }
 var mine = personalProfiles().length;
 accountMenu.innerHTML =
  '<div class="acc-head"><span class="avatar is-' + (isPro() ? 'pro' : 'free') + '">' + escapeHTML(String(me.username || '?').slice(0, 1).toUpperCase()) + '</span>' +
  '<div><b>' + escapeHTML(me.username) + '</b><small>' + (isPro() ? 'PRO' : 'FREE') + ' · ' + mine + ' ' + plural(mine, 'профиль', 'профиля', 'профилей') + '</small></div></div>' +
  '<button class="acc-item" data-acc="profile"><span>👤</span>Профиль и коллекции</button>' +
  '<button class="acc-item" data-acc="account"><span>🔑</span>Почта и пароль</button>' +
  '<button class="acc-item" data-acc="extension"><span>🧩</span>Расширение' + (isPro() ? '' : ' <b class="acc-badge">🔒 PRO</b>') + '</button>' +
  (tgBotOn ? '<button class="acc-item" data-acc="telegram"><span>➤</span>Telegram-бот' + (isPro() ? '' : ' <b class="acc-badge">🔒 PRO</b>') + '</button>' : '') +
  '<button class="acc-item" data-acc="plans"><span>✦</span>Тарифы' + (isPro() ? '' : ' <b class="acc-badge">FREE</b>') + '</button>' +
  (isAdmin() ? '<button class="acc-item" data-acc="admin"><span>🛡</span>Админка</button>' : '') +
  (isReadonlyView() ? '<button class="acc-item" data-acc="shared"><span>🔒</span>Общий профиль — только чтение</button>' : '') +
  '<button class="acc-item" data-acc="contact"><span>✉</span>Написать нам</button>' +
  '<button class="acc-item danger" data-acc="logout"><span>→</span>Выйти</button>';
}
function plural(n, one, few, many) {
 var m10 = n % 10, m100 = n % 100;
 if (m10 === 1 && m100 !== 11) return one;
 if (m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14)) return few;
 return many;
}
function positionAccountMenu() {
 if (!avatarBtn) return;
 var r = avatarBtn.getBoundingClientRect();
 var w = accountMenu.offsetWidth || 260;
 accountMenu.style.top = (r.bottom + 8) + 'px';
 accountMenu.style.left = Math.max(8, Math.min(window.innerWidth - w - 8, r.right - w)) + 'px';
}
function toggleAccountMenu(open) {
 var willOpen = typeof open === 'boolean' ? open : !accountMenu.classList.contains('open');
 if (willOpen) refreshAccountMenu();
 accountMenu.classList.toggle('open', willOpen);
 if (willOpen) positionAccountMenu();
}
if (avatarBtn) {
 avatarBtn.addEventListener('click', function(e) { e.stopPropagation(); toggleAccountMenu(); });
 avatarBtn.addEventListener('keydown', function(e) { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggleAccountMenu(); } });
}
accountMenu.addEventListener('click', function(e) {
 var item = e.target.closest('[data-acc]');
 if (!item) return;
 var acc = item.dataset.acc;
 toggleAccountMenu(false);
 if (acc === 'profile') showView('profile', 'Профили');
 else if (acc === 'account') openAccountModal();
 else if (acc === 'extension') openExtensionModal();
 else if (acc === 'telegram') openTelegramModal();
 else if (acc === 'plans') openProModal('Тарифы Kewbox');
 else if (acc === 'admin') showView('admin', 'Админка');
 else if (acc === 'shared') toast('Общий профиль наполняет администратор');
 else if (acc === 'contact') openContactModal();
 else if (acc === 'logout') logout();
});
function logout() {
 var dirty = 0; try { for (var i = 0; i < localStorage.length; i++) if (String(localStorage.key(i)).indexOf('kewbox:dirty:') === 0) dirty++; } catch (e) {}
 if (!window.confirm('Выйти из аккаунта ' + me.username + '?' + (dirty ? ' Есть неотправленные на сервер изменения (' + dirty + ') — после выхода они пропадут.' : ''))) return;
 fetch('/api/auth/logout', { method: 'POST' }).then(function() {
  // На общем устройстве следующий человек не должен видеть чужие данные: убираем кэш профилей,
  // неотправленные правки и значки посещённых сайтов. Тему (kewbox-theme и т.п.) оставляем.
  try { var rm = []; for (var j = 0; j < localStorage.length; j++) { var k = String(localStorage.key(j)); if (k.indexOf('kewbox:') === 0) rm.push(k); } rm.forEach(function(k2) { localStorage.removeItem(k2); }); } catch (e) {}
  try { sessionStorage.clear(); } catch (e) {}
  var wipe = (window.caches && caches.keys) ? caches.keys().then(function(names) { return Promise.all(names.map(function(n) { return caches.open(n).then(function(c) { return c.keys().then(function(reqs) { return Promise.all(reqs.filter(function(r) { return r.url.indexOf('/api/favicon') !== -1; }).map(function(r) { return c.delete(r); })); }); }); })); }).catch(function() {}) : Promise.resolve();
  return wipe;
 }).then(function() { location.href = location.pathname; });
}
document.addEventListener('click', function(e) {
 if (!accountMenu.classList.contains('open')) return;
 var path = e.composedPath ? e.composedPath() : [];
 if (path.indexOf(accountMenu) !== -1 || e.target.closest('.topbar .avatar')) return;
 toggleAccountMenu(false);
});
document.addEventListener('keydown', function(e) { if (e.key === 'Escape') toggleAccountMenu(false); });
window.addEventListener('resize', function() { if (accountMenu.classList.contains('open')) positionAccountMenu(); });

// Ссылки могут появиться с другого устройства (расширение, второй компьютер). Вернувшись на вкладку после перерыва,
// перечитываем данные — иначе устаревший список в памяти перезаписал бы новые ссылки при следующем сохранении.
(function() {
 var hiddenAt = 0;
 document.addEventListener('visibilitychange', function() {
  if (document.hidden) { hiddenAt = Date.now(); return; }
  if (!hiddenAt || Date.now() - hiddenAt < 60000) return;
  hiddenAt = 0;
  var dirty = false; try { for (var i = 0; i < localStorage.length; i++) if (String(localStorage.key(i)).indexOf('kewbox:dirty:') === 0) { dirty = true; break; } } catch (e) {}
  if (dirty || (modal && modal.classList.contains('open'))) return;
  location.reload();
 });
})();

// Плашка тарифа на главной: чтобы о тарифах было известно, но без навязчивого «купить».
var planBadge = document.createElement('button');
planBadge.className = 'plan-badge ' + (isPro() ? 'pro' : 'free');
planBadge.textContent = isPro() ? '✦ PRO' : 'FREE';
planBadge.title = isPro() ? 'Тариф PRO: без ограничений' : 'Тариф FREE: ' + myLimits().resources + ' ' + ruPlural(myLimits().resources, 'ресурс', 'ресурса', 'ресурсов') + ', ' + myLimits().themes + ' ' + ruPlural(myLimits().themes, 'тема', 'темы', 'тем') + ', ' + myLimits().boards + ' ' + ruPlural(myLimits().boards, 'доска', 'доски', 'досок') + '. Подробности — по клику';
planBadge.addEventListener('click', function(e) { e.stopPropagation(); openProModal('Что входит в тарифы'); });
var topMeta = document.querySelector('.top-meta');
if (topMeta && avatarBtn) topMeta.insertBefore(planBadge, avatarBtn);

// Индикатор и барьер режима «только чтение» для общего профиля.
var roChip = document.createElement('span');
roChip.className = 'ro-chip';
roChip.textContent = '🔒 Общее — только чтение';
roChip.title = 'Общий профиль наполняет администратор';
roChip.hidden = true;
if (topMeta && avatarBtn) topMeta.insertBefore(roChip, planBadge);
// На телефоне плашка «Общее» уезжает в отдельную полосу под шапкой, чтобы не раздувать её и не обрезаться.
var roStrip = document.createElement('div');
roStrip.className = 'ro-strip';
var topbarEl = document.querySelector('.topbar');
if (topbarEl) topbarEl.insertAdjacentElement('afterend', roStrip);
function placeRoChip() {
  var mobile = window.matchMedia('(max-width: 1100px)').matches;
  if (mobile) { if (roChip.parentNode !== roStrip) roStrip.appendChild(roChip); }
  else if (topMeta && avatarBtn && roChip.parentNode !== topMeta) topMeta.insertBefore(roChip, planBadge);
}
placeRoChip();
window.matchMedia('(max-width: 1100px)').addEventListener('change', placeRoChip);
var RO_WRITE_SELECTOR = '#quoteEdit,[data-fav-pick],#addSide,#addQuick,#manageLinks,#sidebarEditToggle,#newCollection,#importFile,#importBookmarks,#importBookmarksLabel,[data-dupes],[data-linkcheck],[data-reset],' +
  '[data-add-category],[data-add-in-cat],[data-add-status],[data-add-subcat],[data-move-res],[data-add-tag],[data-board-del],[data-board-new],' +
  '[data-cat-down],[data-cat-up],[data-coll-down],[data-coll-up],[data-coll-remove],[data-collection-delete],[data-collection-edit],[data-new-collection],' +
  '[data-delete],[data-deletecat],[data-editcat],[data-pincat],[data-popdelete],[data-popedit],[data-link-edit],[data-fav-add],[data-user-fav],[data-favpick-id],[data-favorite],[data-set-status],' +
  '[data-sidebar-del],[data-sidebar-edit],[data-sidebar-pin],[data-sidebar-up],[data-sidebar-down],[data-quick-up],[data-quick-down],[data-restore-all],' +
  '[data-task-add],[data-task-arrange],[data-task-clear-done],[data-task-del],[data-task-edit],[data-task-new],[data-task-toggle]';
['click', 'dblclick'].forEach(function(ev) {
  document.addEventListener(ev, function(e) {
    if (!isReadonlyView() || !e.target.closest) return;
    var hit = e.target.closest(RO_WRITE_SELECTOR) || (ev === 'dblclick' && e.target.closest('#viewMessage'));
    if (!hit) return;
    e.preventDefault(); e.stopImmediatePropagation();
    if (ev === 'click') toast('Общий профиль — только чтение');
  }, true);
});
document.addEventListener('submit', function(e) {
  if (!isReadonlyView()) return;
  if (e.target && e.target.id === 'profileForm') return;
  e.preventDefault(); e.stopImmediatePropagation(); closeModal(); toast('Общий профиль — только чтение');
}, true);
applyReadonlyClass();


// ---------- мобильное меню: сайдбар как выезжающая панель (≤800px) ----------
(function mobileDrawer() {
  var mq = window.matchMedia('(max-width: 800px)');
  var btn = document.getElementById('menuToggle'), side = document.getElementById('sidebar'), back = document.getElementById('drawerBackdrop'), ws = document.querySelector('.workspace');
  if (!btn || !side || !back) return;
  function isOpen() { return document.body.classList.contains('nav-open'); }
  function setOpen(on, restoreFocus) {
    on = !!on && mq.matches;
    if (on === isOpen()) return;
    document.body.classList.toggle('nav-open', on);
    btn.setAttribute('aria-expanded', on ? 'true' : 'false');
    btn.setAttribute('aria-label', on ? 'Закрыть меню' : 'Открыть меню');
    if (ws) { if (on) ws.setAttribute('inert', ''); else ws.removeAttribute('inert'); }
    if (on) { var f = side.querySelector('.nav-item.active') || side.querySelector('button'); if (f) f.focus({ preventScroll: true }); }
    else if (restoreFocus) btn.focus({ preventScroll: true });
  }
  btn.addEventListener('click', function() { setOpen(!isOpen(), true); });
  back.addEventListener('click', function() { setOpen(false, true); });
  side.addEventListener('click', function(e) {
    if (!isOpen() || !e.target.closest) return;
    if (e.target.closest('#sidebarEditToggle, .sb-edit-btn, .sb-grip')) return;
    var hit = e.target.closest('.nav-item, .category-nav button[data-filter], #addSide');
    if (hit) setOpen(false, !hit.matches('#addSide'));
  });
  // Escape: один слой за нажатие — сначала модалка или меню (их закрывают свои обработчики), потом панель.
  document.addEventListener('keydown', function(e) {
    if (e.key !== 'Escape' || !isOpen()) return;
    if (modal.classList.contains('open') || document.querySelector('.style-menu.open, .status-menu.open')) return;
    setOpen(false, true);
  }, true);
  var onChange = function(e) { if (!e.matches) setOpen(false); };
  if (mq.addEventListener) mq.addEventListener('change', onChange); else mq.addListener(onChange);
})();

renderLinks(); renderPopular(); updateTaskBadge();
// В общем профиле задач нет: вход в них перенаправляем на главную. Обёртка внешняя (после всех остальных).
var _showViewTasksGuard = showView;
showView = function(view, title) { if (view === 'tasks' && isReadonlyProfile()) { view = 'home'; title = 'Главная'; } return _showViewTasksGuard(view, title); };
// История: «Назад» браузера и телефона возвращает по категориям и разделам.
var _histSkip = false;
var _showViewHist = showView;
showView = function(view, title) {
 var r = _showViewHist(view, title);
 if (!_histSkip) {
  var st = { view: lastView.view, title: lastView.title, cat: activeCategory || null, profile: activeProfileId };
  var cur = history.state;
  try {
   if (cur && cur.view === st.view && cur.cat === st.cat) history.replaceState(st, '');
   else if (st.view === 'search' && cur && cur.view === 'search') history.replaceState(st, '');
   else history.pushState(st, '');
  } catch (e) {}
 }
 return r;
};
window.addEventListener('popstate', function(e) {
 var s = e.state;
 if (!s || !s.view) s = { view: 'home', title: 'Главная', cat: null };
 if (s.cat) {
  var hc = categories.find(function(c) { return c.slug === s.cat; });
  s = hc ? Object.assign({}, s, { title: hc.title }) : { view: 'categories', title: 'Категории', cat: null };
 }
 try { closeModal(); } catch (err) {}
 _histSkip = true;
 try { activeCategory = s.cat || null; showView(s.view, s.title); } finally { _histSkip = false; }
});
// history.state переживает F5: открываем тот раздел, где были (если он есть в этом профиле).
(function restoreView() {
 var s = null; try { s = history.state; } catch (e) {}
 var ok = s && s.view && s.view !== 'home' && s.view !== 'search' && s.profile === activeProfileId && !new URLSearchParams(location.search).get('view') &&
  (!s.cat || categories.some(function(c) { return c.slug === s.cat; }));
 if (!ok) { try { history.replaceState({ view: 'home', title: 'Главная', cat: null, profile: activeProfileId }, ''); } catch (e) {} return; }
 var c = s.cat && categories.find(function(x) { return x.slug === s.cat; });
 _histSkip = true;
 try { activeCategory = s.cat || null; showView(s.view, c ? c.title : s.title); } catch (e) { activeCategory = null; showView('home', 'Главная'); } finally { _histSkip = false; }
})();
(function openFromUrl() {
 var qv = new URLSearchParams(location.search).get('view'), names = { tasks: 'Задачи', stats: 'Статистика', search: 'Поиск', favorites: 'Избранное', categories: 'Категории', collections: 'Коллекции' };
 if (qv && names[qv]) { if (qv === 'search') openSearch(''); else showView(qv, names[qv]); }
})();
// ---------- импорт закладок из bookmarks.html ----------
// Файл недоверенный: читаем его DOMParser'ом (в живой документ не вставляется, скрипты не выполняются),
// берём только textContent/href, в интерфейс данные попадают через textContent. Логика разбора — в bookmarks.js.
var BM = window.KewBookmarks;
function bmEl(tag, cls, text) { var e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; }
// Сколько ресурсов ещё поместится: Infinity — без ограничений (PRO, админ в общем профиле).
function bmRemaining() {
  if (isPro() || isReadonlyProfile()) return Infinity;
  var lim = myLimits().resources;
  return lim == null ? Infinity : Math.max(0, lim - resources.length);
}
function handleBookmarksFile(file) {
  if (!guardWrite()) return;
  if (!BM) { toast('Модуль импорта не загрузился — обновите страницу'); return; }
  if (file.size > BM.LIMITS.bytes) { toast('Файл больше 5 МБ — импорт отменён'); return; }
  if (!file.size) { toast('Файл пустой'); return; }
  file.arrayBuffer().then(function(buf) {
    var dec = BM.decodeBuffer(buf);
    var doc = new DOMParser().parseFromString(dec.text, 'text/html');
    var parsed = BM.parseNetscape(doc.body || doc.documentElement);
    if (!parsed.items.length) { toast(parsed.stats.found ? 'В файле нет ссылок http/https' : 'В файле не найдено закладок'); return; }
    openBookmarkPreview(parsed, dec);
  }).catch(function(err) { console.error(err); toast('Не удалось прочитать файл'); });
}
document.addEventListener('change', function(e) {
  if (e.target && e.target.id === 'importBookmarks') { var f = e.target.files && e.target.files[0]; e.target.value = ''; if (f) handleBookmarksFile(f); }
});

// Поиск и слияние дубликатов: ресурсы с одной и той же ссылкой (без www, #, utm_*, хвостового «/»).
function openDupesModal() {
  if (!guardWrite()) return;
  if (!BM) { toast('Модуль не загрузился — обновите страницу'); return; }
  var groups = BM.findDuplicateGroups(resources);
  var extra = groups.reduce(function(n, g) { return n + g.length - 1; }, 0);
  var rows = groups.map(function(g, gi) {
    return '<li class="dupe-group"><div class="dupe-head"><b>' + esc(g[0].title) + '</b><small>' + esc(BM.urlKey(g[0].url)) + '</small></div>' +
      '<ul class="dupe-items">' + g.map(function(r, i) { return '<li>' + (i === 0 ? '<i>останется</i> ' : '<i class="gone">удалится</i> ') + esc(r.title) + ' · ' + esc(catTitleOf(r.cat) || r.cat) + (r.status ? ' · ' + esc(r.status) : '') + '</li>'; }).join('') + '</ul>' +
      '<button type="button" class="view-action secondary" data-dupe-merge="' + gi + '">Объединить</button></li>';
  }).join('');
  modal.innerHTML = '<div class="modal import-modal" role="dialog" aria-modal="true" aria-labelledby="dupTitle">' +
    '<button class="modal-close" id="dupClose" aria-label="Закрыть">×</button>' +
    '<div class="modal-kicker">KEWBOX / ДУБЛИКАТЫ</div><h2 id="dupTitle">Дубликаты ссылок</h2>' +
    (groups.length
      ? '<p class="imp-summary">Нашлось групп: <b>' + groups.length + '</b>, лишних ресурсов: <b>' + extra + '</b>. При объединении теги складываются, пустые описание и статус добираются у остальных. Это можно отменить.</p><ul class="dupe-list">' + rows + '</ul>' +
        '<div class="modal-actions"><button type="button" class="cancel" id="dupCancel">Закрыть</button><button type="button" class="submit" id="dupAll">Объединить все</button></div>'
      : '<p class="imp-summary">Дубликатов нет — все ссылки уникальны.</p>') + '</div>';
  showModal();
  document.getElementById('dupClose').addEventListener('click', closeModal);
  var dupCancel = document.getElementById('dupCancel'); if (dupCancel) dupCancel.addEventListener('click', closeModal);
  function apply(list) {
    var snap = snapState(), drop = new Set(), keepMap = {};
    list.forEach(function(g) { var m = BM.mergeGroup(g); keepMap[m.keep.id] = m.keep; m.dropIds.forEach(function(id) { drop.add(id); if (favorites.has(id)) favorites.add(m.keep.id); }); });
    resources = resources.filter(function(r) { return !drop.has(r.id); }).map(function(r) { return keepMap[r.id] || r; });
    drop.forEach(function(id) { favorites.delete(id); });
    save('resources', resources); save('favorites', Array.from(favorites));
    refreshAll();
    toast('Объединено, удалено лишних: ' + drop.size, undoFor(snap));
  }
  modal.querySelectorAll('[data-dupe-merge]').forEach(function(b) {
    b.addEventListener('click', function() { apply([groups[+b.dataset.dupeMerge]]); openDupesModal(); });
  });
  var all = document.getElementById('dupAll');
  if (all) all.addEventListener('click', function() { apply(groups); closeModal(); });
}
document.addEventListener('click', function(e) { if (e.target.closest && e.target.closest('[data-dupes]')) openDupesModal(); });

// Проверка мёртвых ссылок (PRO): сервер проверяет пачками по 5, мёртвыми считаются только подтверждённые 404/410/несуществующий домен.
var linkcheckRun = null;
function openLinkcheckModal() {
  if (!guardWrite()) return;
  if (!isPro()) { openProModal('Проверка мёртвых ссылок — это тариф PRO'); return; }
  var list = resources.filter(function(r) { return r.status !== 'Устарело' && /^https?:\/\//i.test(r.url || ''); });
  if (!list.length) { toast('Нет ресурсов для проверки'); return; }
  if (linkcheckRun) linkcheckRun.cancel = true;
  var run = linkcheckRun = { cancel: false };
  var dead = [], doubt = [], done = 0;
  modal.innerHTML = '<div class="modal import-modal" role="dialog" aria-modal="true" aria-labelledby="lcTitle">' +
    '<button class="modal-close" id="lcClose" aria-label="Закрыть">×</button>' +
    '<div class="modal-kicker">KEWBOX / ПРОВЕРКА ССЫЛОК</div><h2 id="lcTitle">Проверка ссылок</h2>' +
    '<p class="imp-summary" id="lcSummary"></p><div class="lc-bar"><i id="lcFill"></i></div><div id="lcResult"></div>' +
    '<div class="modal-actions"><button type="button" class="cancel" id="lcCancel">Остановить</button></div></div>';
  showModal();
  function stop() { run.cancel = true; }
  document.getElementById('lcClose').addEventListener('click', function() { stop(); closeModal(); });
  document.getElementById('lcCancel').addEventListener('click', function() { if (run.finished) closeModal(); else stop(); });
  function progress() {
    if (run !== linkcheckRun || !document.getElementById('lcSummary')) return;
    document.getElementById('lcSummary').textContent = 'Проверено ' + done + ' из ' + list.length + '. Мёртвых: ' + dead.length + ', сомнительных: ' + doubt.length + '.';
    document.getElementById('lcFill').style.width = Math.round(done / list.length * 100) + '%';
  }
  function finish(msg) {
    run.finished = true;
    document.getElementById('lcCancel').textContent = 'Закрыть';
    if (msg) document.getElementById('lcSummary').textContent = msg;
    var host = document.getElementById('lcResult');
    if (!host) return;
    function rows(arr, checked) { return arr.map(function(x) { return '<label class="lc-row"><input type="checkbox" data-lc="' + esc(x.r.id) + '"' + (checked ? ' checked' : '') + '><span><b>' + esc(x.r.title) + '</b><small>' + esc(x.r.url) + ' — ' + esc(x.reason || '') + '</small></span></label>'; }).join(''); }
    host.innerHTML = (dead.length ? '<h3 class="lc-h">Мёртвые (' + dead.length + ')</h3><div class="lc-list">' + rows(dead, true) + '</div>' : '') +
      (doubt.length ? '<h3 class="lc-h">Сомнительные (' + doubt.length + ')</h3><p class="sync-status">Сайт мог просто не ответить. По умолчанию не отмечены.</p><div class="lc-list">' + rows(doubt, false) + '</div>' : '') +
      (!dead.length && !doubt.length ? '<p class="imp-summary">Все проверенные ссылки живы.</p>' : '<button type="button" class="view-action" id="lcApply">Пометить «Устарело»</button>');
    var ap = document.getElementById('lcApply');
    if (ap) ap.addEventListener('click', function() {
      var ids = {}; host.querySelectorAll('[data-lc]:checked').forEach(function(c) { ids[c.dataset.lc] = 1; });
      var n = Object.keys(ids).length; if (!n) { toast('Ничего не отмечено'); return; }
      var snap = snapState();
      resources = resources.map(function(r) { return ids[r.id] ? Object.assign({}, r, { status: 'Устарело' }) : r; });
      save('resources', resources); refreshAll(); closeModal();
      toast('Помечено «Устарело»: ' + n, undoFor(snap));
    });
  }
  progress();
  (function next(i) {
    if (run !== linkcheckRun || !document.getElementById('lcSummary')) { run.cancel = true; return; }
    if (run.cancel || !modal.classList.contains('open')) { if (modal.classList.contains('open')) finish('Остановлено. Проверено ' + done + ' из ' + list.length + '.'); return; }
    if (i >= list.length) { finish('Готово. Проверено ' + list.length + '.'); return; }
    var batch = list.slice(i, i + 5);
    fetch('/api/linkcheck', { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' }, body: JSON.stringify({ urls: batch.map(function(r) { return r.url; }) }) })
      .then(function(r) {
        if (r.status === 429) return new Promise(function(ok) { setTimeout(ok, 5000); }).then(function() { return 'retry'; });
        return r.json().then(function(j) { if (!r.ok || !j.success) throw new Error(j.error || 'Ошибка'); return j; });
      }).then(function(j) {
        if (j === 'retry') return next(i);
        batch.forEach(function(r, k) {
          var x = (j.results || [])[k] || {};
          if (x.state === 'dead') dead.push({ r: r, reason: x.reason }); else if (x.state === 'doubt') doubt.push({ r: r, reason: x.reason });
        });
        done += batch.length; progress(); next(i + batch.length);
      }).catch(function(err) { if (run !== linkcheckRun || !document.getElementById('lcSummary')) return; finish('Проверка прервана: ' + (err && err.message ? err.message : 'нет связи с сервером')); });
  })(0);
}
document.addEventListener('click', function(e) { if (e.target.closest && e.target.closest('[data-linkcheck]')) openLinkcheckModal(); });

function openBookmarkPreview(parsed, dec) {
  var existing = new Set();
  resources.forEach(function(r) { var k = BM.urlKey(r.url); if (k) existing.add(k); });
  var dd = BM.dedupe(parsed.items, existing);
  var items = dd.items;
  var invalid = parsed.stats.skipped, fileDups = dd.fileDups;
  var existsCount = items.filter(function(it) { return it.exists; }).length;
  var newCount = items.length - existsCount;
  var selected = items.map(function(it) { return !it.exists; });
  var mode = 'folders', limit = 200, STEP = 200;
  var groups = [], gmap = Object.create(null);
  items.forEach(function(it, i) {
    var name = it.folder.join(' / ');
    var g = gmap[name]; if (!g) { g = gmap[name] = { name: name, idx: [] }; groups.push(g); }
    g.idx.push(i);
  });

  modal.innerHTML = '<div class="modal import-modal" role="dialog" aria-modal="true" aria-labelledby="impTitle">' +
    '<button class="modal-close" id="impClose" aria-label="Закрыть">×</button>' +
    '<div class="modal-kicker">KEWBOX / ИМПОРТ ЗАКЛАДОК</div><h2 id="impTitle">Импорт закладок</h2>' +
    '<p class="imp-summary" id="impSummary"></p><div class="imp-notes" id="impNotes"></div>' +
    '<label class="imp-mode">Куда сложить<select id="impMode"><option value="folders">Папки как категории</option><option value="single">Всё в одну категорию «Импорт»</option></select></label>' +
    '<div class="imp-list" id="impList" role="list"></div>' +
    '<div class="imp-bar"><div class="imp-bar-top"><span class="imp-count" id="impCount"></span><span class="imp-bar-btns"><button type="button" class="imp-link" id="impAll">Выбрать все</button><button type="button" class="imp-link" id="impNone">Снять все</button></span></div>' +
    '<div class="imp-warn" id="impWarn" hidden></div>' +
    '<div class="modal-actions"><button type="button" class="cancel" id="impCancel">Отмена</button><button type="button" class="submit" id="impGo"></button></div></div></div>';
  showModal();
  var list = $('#impList'), goBtn = $('#impGo'), warn = $('#impWarn');

  $('#impSummary').textContent = 'Найдено ' + (items.length + invalid + fileDups) + ' · новых ' + newCount + ' · уже есть ' + existsCount + ' · пропущено ' + (invalid + fileDups);
  var notes = $('#impNotes');
  if (invalid) notes.appendChild(bmEl('p', 'imp-note', 'Не импортированы ссылки не http/https (javascript:, file:, ftp: и т.п.): ' + invalid + '.'));
  if (fileDups) notes.appendChild(bmEl('p', 'imp-note', 'Повторы внутри файла убраны: ' + fileDups + '.'));
  if (parsed.stats.truncated) notes.appendChild(bmEl('p', 'imp-note imp-note-warn', 'Файл очень большой или слишком вложенный — прочитана только часть (до ' + BM.LIMITS.bookmarks + ' закладок, глубина папок до ' + BM.LIMITS.depth + ').'));
  if (dec.replaced) notes.appendChild(bmEl('p', 'imp-note imp-note-warn', 'Часть символов не распознана (кодировка «' + dec.charset + '») — названия могут отображаться с «�».'));

  function selectedItems() { var out = []; items.forEach(function(it, i) { if (selected[i]) out.push(it); }); return out; }

  function renderList() {
    var st = list.scrollTop; list.textContent = '';
    var shown = 0, total = items.length;
    for (var gi = 0; gi < groups.length && shown < limit; gi++) {
      (function(g) {
        var selectable = g.idx.filter(function(i) { return !items[i].exists; });
        var on = selectable.filter(function(i) { return selected[i]; }).length;
        var head = bmEl('label', 'imp-group');
        var cb = document.createElement('input'); cb.type = 'checkbox'; cb.setAttribute('aria-label', 'Выбрать всё в папке');
        cb.checked = selectable.length > 0 && on === selectable.length; cb.indeterminate = on > 0 && on < selectable.length; cb.disabled = !selectable.length;
        cb.addEventListener('change', function() { selectable.forEach(function(i) { selected[i] = cb.checked; }); renderList(); update(); });
        head.appendChild(cb); head.appendChild(bmEl('span', 'imp-group-name', g.name || 'Без папки')); head.appendChild(bmEl('span', 'imp-group-n', String(g.idx.length)));
        list.appendChild(head);
        for (var k = 0; k < g.idx.length && shown < limit; k++, shown++) (function(i) {
          var it = items[i];
          var row = bmEl('label', 'imp-row' + (it.exists ? ' is-exists' : '')); row.setAttribute('role', 'listitem');
          var c2 = document.createElement('input'); c2.type = 'checkbox'; c2.checked = !!selected[i]; c2.disabled = !!it.exists;
          c2.addEventListener('change', function() { selected[i] = c2.checked; renderList(); update(); });
          var txt = bmEl('span', 'imp-text');
          txt.appendChild(bmEl('b', 'imp-title', it.title));
          txt.appendChild(bmEl('span', 'imp-url', it.url));
          row.appendChild(c2); row.appendChild(txt);
          if (it.exists) row.appendChild(bmEl('i', 'imp-badge', 'уже есть'));
          list.appendChild(row);
        })(g.idx[k]);
      })(groups[gi]);
    }
    if (shown < total) {
      var more = bmEl('button', 'imp-more', 'Показать ещё (' + (total - shown) + ')'); more.type = 'button';
      more.addEventListener('click', function() { limit += STEP; renderList(); });
      list.appendChild(more);
    }
    list.scrollTop = st;
  }

  function update() {
    var sel = selectedItems(), X = sel.length, rem = bmRemaining();
    var plan = BM.planCategories(BM.applyQuota(sel, rem).take, categories, { mode: mode, slugify: slugify });
    $('#impCount').textContent = 'Выбрано ' + X + ' из ' + newCount + (plan.newCats.length ? ' · новых категорий: ' + plan.newCats.length : '');
    var limited = rem !== Infinity, over = limited && X > rem;
    warn.textContent = ''; warn.hidden = !over;
    if (over) {
      warn.appendChild(bmEl('span', null, 'Бесплатно можно хранить ' + myLimits().resources + ' ресурсов. Свободно ' + rem + '. ' + (rem ? 'Будут добавлены первые ' + rem + '.' : 'Ничего не будет добавлено.')));
      var pro = bmEl('button', 'imp-link', 'Тарифы PRO'); pro.type = 'button';
      pro.addEventListener('click', function() { openProModal('Больше ' + myLimits().resources + ' ресурсов — это тариф PRO'); });
      warn.appendChild(pro);
    }
    goBtn.textContent = 'Импортировать (' + (over ? rem + ' из ' + X : X) + ')';
    goBtn.disabled = X === 0 || (limited && rem === 0);
  }

  $('#impMode').addEventListener('change', function() { mode = this.value === 'single' ? 'single' : 'folders'; update(); });
  $('#impAll').addEventListener('click', function() { items.forEach(function(it, i) { selected[i] = !it.exists; }); renderList(); update(); });
  $('#impNone').addEventListener('click', function() { selected = items.map(function() { return false; }); renderList(); update(); });
  $('#impClose').addEventListener('click', closeModal);
  $('#impCancel').addEventListener('click', closeModal);
  goBtn.addEventListener('click', function() { commitBookmarkImport(selectedItems(), mode, invalid + fileDups + existsCount); });
  renderList(); update();
}

function commitBookmarkImport(chosen, mode, preSkipped) {
  if (!guardWrite()) return;
  var rem = bmRemaining();
  var q = BM.applyQuota(chosen, rem);
  var keys = new Set();
  resources.forEach(function(r) { var k = BM.urlKey(r.url); if (k) keys.add(k); });
  var take = q.take.filter(function(it) { return !keys.has(it.key); });
  if (!take.length) { closeModal(); toast(rem === 0 ? 'Лимит FREE исчерпан — ничего не добавлено' : 'Нечего импортировать'); return; }
  var snap = snapState();
  var plan = BM.planCategories(take, categories, { mode: mode, slugify: slugify });
  if (customLimitHit('customCategories', customCatSlugs(), plan.newCats.map(function(c) { return c.slug; }).filter(function(s) { return DEFAULT_CAT_SLUGS.indexOf(s) === -1; }))) { closeModal(); openProModal(customLimitMsg('категорий', 'customCategories') + '. Импортируйте в одну категорию «Импорт»'); return; }
  plan.newCats.forEach(function(c) { categories.push(c); });
  if (plan.newCats.length) saveCategories();
  take.forEach(function(it, i) {
    resources.push({ id: uid(), title: it.title, url: it.url, desc: '', cat: plan.slugs[i], tags: [BM.IMPORT_TAG], status: '', added: it.added });
  });
  save('resources', resources);
  closeModal(); refreshAll();
  var skipped = preSkipped + q.dropped + (q.take.length - take.length);
  toast('Импортировано ' + take.length + ' · пропущено ' + skipped + (q.dropped ? ' (лимит FREE)' : ''), function() {
    flipAll(function() { restoreState(snap); }); toast('Импорт отменён');
  });
}

 if (meOffline) setTimeout(function() { toast('Нет связи с сервером — открыта копия из браузера. Изменения отправятся, когда связь вернётся.'); }, 400);
} else {
 showAuthScreen();
}

// ---------- Obsidian: папка заметок аккаунта ----------
function vaultForm(prefill) {
 return '<label class="contact-field">Путь к папке Obsidian<input id="vaultPath" placeholder="E:\\obsidian\\vault" autocomplete="off" value="' + esc(prefill || '') + '"></label>' +
  '<div class="sync-actions"><button class="view-action" data-vault-check>Проверить</button>' +
  '<button class="view-action" data-vault-bind>Подключить</button></div>' +
  '<p class="sync-status" id="vaultCheck"></p>';
}

function renderVaultPanel() {
 var box = document.getElementById('viewMessage');
 if (!box) return;
 var host = document.getElementById('vaultPanel');
 if (!host) {
  host = document.createElement('section');
  host.id = 'vaultPanel';
  host.className = 'sync-panel';
  box.appendChild(host);
 }
 host.innerHTML = '<h3>✎ Заметки Obsidian</h3><p class="sync-status" id="vaultStatus">Проверяю…</p><div id="vaultBody"></div>';
 fetch('/api/vault').then(function(r) { return r.json(); }).then(function(j) {
  var st = document.getElementById('vaultStatus'), body = document.getElementById('vaultBody');
  if (!st || !body) return;
  if (!j || !j.success) { st.textContent = (j && j.error) || 'Не удалось загрузить'; return; }
  var v = j.vault;
  if (!v) {
   st.textContent = 'Папка с заметками не подключена. Файлы читаются только на этом компьютере.';
   body.innerHTML = vaultForm('');
   return;
  }
  st.innerHTML = 'Папка: <b>' + esc(v.path) + '</b>';
  body.innerHTML = '<p class="sync-status">Заметок: <b>' + (v.notes == null ? '—' : v.notes) + '</b> · ' + (v.online ? 'папка на связи' : 'папка недоступна') + '</p>' +
   '<div class="sync-actions"><button class="view-action secondary" data-vault-rebind>Сменить папку</button><button class="view-action secondary" data-vault-drop>Отключить</button></div>';
 }).catch(function() { var st = document.getElementById('vaultStatus'); if (st) st.textContent = 'Сервер не отвечает'; });
}

function vaultPathValue() { var i = document.getElementById('vaultPath'); return i ? i.value.trim() : ''; }
function vaultCheckMsg(text, bad) { var p = document.getElementById('vaultCheck'); if (p) { p.textContent = text; p.style.color = bad ? '#b23b3b' : ''; } }

document.addEventListener('click', function(e) {
 if (e.target.closest('[data-vault-check]')) {
  var path = vaultPathValue();
  if (!path) { vaultCheckMsg('Укажите папку', true); return; }
  fetch('/api/vault/check', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ path: path }) })
   .then(function(r) { return r.json(); })
   .then(function(j) { if (j.success) vaultCheckMsg('Найдено заметок: ' + j.notes); else vaultCheckMsg(j.error || 'Не получилось', true); })
   .catch(function() { vaultCheckMsg('Сервер не отвечает', true); });
  return;
 }
 if (e.target.closest('[data-vault-bind]')) {
  var bindPath = vaultPathValue();
  if (!bindPath) { vaultCheckMsg('Укажите папку', true); return; }
  fetch('/api/vault', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ path: bindPath }) })
   .then(function(r) { return r.json(); })
   .then(function(j) {
    if (j.success) { toast('Заметки подключены: ' + j.vault.notes); renderVaultPanel(); }
    else vaultCheckMsg(j.error || 'Не получилось', true);
   })
   .catch(function() { vaultCheckMsg('Сервер не отвечает', true); });
  return;
 }
 if (e.target.closest('[data-vault-drop]')) {
  fetch('/api/vault', { method: 'DELETE' }).then(function(r) { return r.json(); }).then(function(j) {
   if (j.success) { toast('Заметки отключены'); renderVaultPanel(); }
  }).catch(function() { toast('Сервер не отвечает'); });
  return;
 }
 if (e.target.closest('[data-vault-rebind]')) {
  var st = document.getElementById('vaultStatus'), body = document.getElementById('vaultBody');
  if (!body) return;
  var current = st ? st.textContent.replace(/^Папка:\s*/, '') : '';
  if (st) st.textContent = 'Выберите другую папку — текущая заменится.';
  body.innerHTML = vaultForm(current);
 }
});

var _showViewVault = showView;
showView = function(view, title) {
 _showViewVault(view, title);
 var old = document.getElementById('vaultPanel');
 if (old) old.remove();
 if (view === 'profile') setTimeout(renderVaultPanel, 0);
};

// ---------- Заметки Obsidian: вид, карточки, экран заметки ----------
var kbNotes = { loaded: false, total: 0, notes: [], folders: [], folder: '', error: '' };

function kbLoadNotes(done) {
 fetch('/api/notes/tree').then(function(r) { return r.json(); }).then(function(j) {
  if (!j || !j.success) { kbNotes.error = (j && j.error) || 'Не удалось загрузить'; kbNotes.loaded = true; if (done) done(); return; }
  kbNotes.error = '';
  kbNotes.total = j.data.total || 0;
  kbNotes.notes = j.data.notes || [];
  kbNotes.folders = j.data.folders || [];
  kbNotes.loaded = true;
  if (done) done();
 }).catch(function() { kbNotes.error = 'Сервер не отвечает'; kbNotes.loaded = true; if (done) done(); });
}

function kbDate(sec) { return sec ? new Date(sec * 1000).toLocaleDateString('ru-RU', { day: '2-digit', month: 'short' }) : ''; }

function kbNoteCard(n) {
 var ex = String(n.excerpt || '').replace(/^\uFEFF/, '').trim();
 var title = String(n.title || '');
 if (title && ex.toLowerCase().indexOf(title.toLowerCase()) === 0) ex = ex.slice(title.length).replace(/^[\s:–—-]+/, '');
 return '<article class="kb-card" data-kb-note="' + esc(n.path) + '">' +
  '<div class="kb-meta"><span>' + esc(n.folder || 'корень') + '</span><span>' + esc(kbDate(n.mtime)) + '</span></div>' +
  '<h3>' + esc(title) + '</h3>' +
  '<p>' + esc(ex.slice(0, 170)) + '</p>' +
  '<div class="kb-tags"><span class="kb-tag">md · vault</span></div></article>';
}

function kbRoots() {
 var used = {};
 kbNotes.notes.forEach(function(n) { var f = n.folder || ''; if (f) used[f.split('/')[0]] = 1; });
 return Object.keys(used).sort();
}

function renderNotes() {
 var box = document.getElementById('viewMessage');
 var head = '<div class="category-header"><h2>✎ Заметки</h2><span class="search-count">' + (kbNotes.error ? '' : kbNotes.total + ' заметок') + '</span></div>';
 if (kbNotes.error) {
  box.innerHTML = head + '<p class="sync-status">' + esc(kbNotes.error) + '</p><div class="sync-actions"><button class="view-action" id="kbToProfile">Подключить папку</button></div>';
  return;
 }
 var chips = '<div class="kb-filters"><button class="kb-chip' + (kbNotes.folder ? '' : ' on') + '" data-kb-folder="">Все</button>' +
  kbRoots().map(function(f) { return '<button class="kb-chip' + (kbNotes.folder === f ? ' on' : '') + '" data-kb-folder="' + esc(f) + '">' + esc(f) + '</button>'; }).join('') + '</div>';
 var list = kbNotes.notes.filter(function(n) { return !kbNotes.folder || String(n.folder || '').split('/')[0] === kbNotes.folder; });
 box.innerHTML = head + chips + (list.length ? '<div class="kb-grid">' + list.map(kbNoteCard).join('') + '</div>' : '<div class="empty-category">В этой папке пусто</div>');
}

function openKbNote(rel) {
 var box = document.getElementById('viewMessage');
 box.innerHTML = '<p class="sync-status">Открываю заметку…</p>';
 fetch('/api/notes/note?path=' + encodeURIComponent(rel)).then(function(r) { return r.json(); }).then(function(j) {
  if (!j || !j.success) {
   box.innerHTML = '<p class="sync-status">' + esc((j && j.error) || 'Не удалось открыть заметку') + '</p><div class="sync-actions"><button class="view-action" data-kb-back>← все заметки</button></div>';
   return;
  }
  var n = j.data;
  var body = String(n.html || '').replace(/^\uFEFF/, '').replace(/^\s*<h1[^>]*>[\s\S]*?<\/h1>\s*/, '');
  var back = (n.backlinks || []).map(function(b) { return '<button class="kb-chip" data-kb-note="' + esc(b.path) + '">' + esc(b.title) + '</button>'; }).join(' ');
  box.innerHTML = '<div class="kb-note">' +
   '<div class="sync-status">' + esc(n.folder || 'корень') + ' · ' + esc(kbDate(n.mtime)) + ' · md из vault</div>' +
   '<h1>' + esc(n.title) + '</h1>' +
   '<div class="kb-note-md">' + body + '</div>' +
   (back ? '<div class="kb-back"><span class="sync-status">Ссылаются сюда:</span>' + back + '</div>' : '') +
   '<div class="sync-actions" style="margin-top:18px"><button class="view-action secondary" data-kb-back>← все заметки</button></div>' +
  '</div>';
  var crumb = document.getElementById('crumbTitle');
  if (crumb) crumb.textContent = String(n.title).toUpperCase();
 }).catch(function() { box.innerHTML = '<p class="sync-status">Сервер не отвечает</p>'; });
}

document.addEventListener('click', function(e) {
 var card = e.target.closest('[data-kb-note]');
 if (card) { e.preventDefault(); e.stopPropagation(); openKbNote(card.getAttribute('data-kb-note')); return; }
 var chip = e.target.closest('[data-kb-folder]');
 if (chip) { e.preventDefault(); e.stopPropagation(); kbNotes.folder = chip.getAttribute('data-kb-folder'); renderNotes(); return; }
 if (e.target.closest('[data-kb-back]')) { e.preventDefault(); e.stopPropagation(); showView('notes', 'Заметки'); return; }
 if (e.target.closest('#kbToProfile')) { e.preventDefault(); e.stopPropagation(); showView('profile', 'Профили'); return; }
 var a = e.target.closest('.kb-note-md a[href^="#/n/"]');
 if (a) { e.preventDefault(); e.stopPropagation(); openKbNote(decodeURIComponent(a.getAttribute('href').slice(4))); }
}, true);

var _showViewNotes = showView;
showView = function(view, title) {
 if (view === 'notes') {
  document.querySelectorAll('.nav-item').forEach(function(n) { n.classList.toggle('active', n.dataset.view === 'notes'); });
  var hero = document.querySelector('.hero'); if (hero) hero.hidden = true;
  var sb = document.querySelector('.search-box'); if (sb) sb.hidden = true;
  var cs = document.getElementById('categoriesSection'); if (cs) cs.hidden = true;
  var ps = document.getElementById('popularSection'); if (ps) ps.hidden = true;
  var vm = document.getElementById('viewMessage'); vm.hidden = false;
  var crumb = document.getElementById('crumbTitle'); if (crumb) crumb.textContent = 'ЗАМЕТКИ';
  document.body.dataset.view = 'notes';
  var panel = document.getElementById('vaultPanel'); if (panel) panel.remove();
  vm.innerHTML = '<p class="sync-status">Загружаю заметки…</p>';
  kbLoadNotes(renderNotes);
  return;
 }
 _showViewNotes(view, title);
 if (view === 'search') setTimeout(kbSearchSync, 30);
};

['globalSearch', 'search'].forEach(function(id) {
 var el = document.getElementById(id);
 if (el) el.addEventListener('input', function() { setTimeout(kbSearchSync, 200); });
});

var _renderSearchResults = renderSearchResults;
renderSearchResults = function() {
 _renderSearchResults.apply(this, arguments);
 setTimeout(kbSearchSync, 0);
};

var _renderSearchView = renderSearch;
renderSearch = function() {
 _renderSearchView.apply(this, arguments);
 setTimeout(kbSearchSync, 0);
};

function kbSearchSync() {
 var q = String((window.searchState || {}).q || '').trim();
 var group = document.getElementById('kbSearchGroup');
 if (!q) { if (group) group.remove(); return; }
 var host = document.getElementById('searchResults');
 if (!host) { if (group) group.remove(); return; }
 if (!group) {
  group = document.createElement('div');
  group.id = 'kbSearchGroup';
  host.parentNode.insertBefore(group, host.nextSibling);
 }
 fetch('/api/notes/search?q=' + encodeURIComponent(q)).then(function(r) { return r.json(); }).then(function(j) {
  if (String((window.searchState || {}).q || '').trim() !== q) return;
  if (!j || !j.success || !j.data || !j.data.items.length) { group.remove(); return; }
  group.innerHTML = '<h3 class="resources-head">Заметки (' + j.data.total + ')</h3><div class="kb-grid">' + j.data.items.slice(0, 12).map(kbNoteCard).join('') + '</div>';
 }).catch(function() { group.remove(); });
}

// Вид «Заметки»: восстановление после перезагрузки и клик по пункту меню
(function () {
 var saved = null;
 try { saved = history.state; } catch (e) {}
 if (saved && saved.view === 'notes') showView('notes', 'Заметки');
})();

document.addEventListener('click', function (e) {
 var nav = e.target && e.target.closest ? e.target.closest('[data-view="notes"]') : null;
 if (!nav) return;
 e.preventDefault();
 e.stopPropagation();
 showView('notes', 'Заметки');
}, true);
