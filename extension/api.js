// Общий код расширения: запросы к серверу Kewbox по личному токену (/api/v1).
// Модуль не трогает chrome.* при загрузке, поэтому его можно проверять автотестами в Node.

export const DEFAULTS = { server: '', token: '', profile: '', tags: '' };

export async function getConfig() {
  return Object.assign({}, DEFAULTS, await chrome.storage.local.get(DEFAULTS));
}
export function setConfig(patch) {
  return chrome.storage.local.set(patch);
}

// Домашние адреса без схемы (localhost, 192.168.x, 10.x, 172.16–31.x, *.local, *.lan, *.home.arpa, *.internal) — http,
// всё остальное — https. Хвостовые «/» убираем.
const HOME_RE = /^(localhost|127\.|192\.168\.|10\.|172\.(1[6-9]|2\d|3[01])\.|\[::1\]|[^/:]+\.(local|lan|home\.arpa|internal|localhost)(:|$))/i;
export function normServer(raw) {
  let s = String(raw || '').trim().replace(/\/+$/, '');
  if (!s) return '';
  if (!/^https?:\/\//i.test(s)) s = (HOME_RE.test(s) ? 'http://' : 'https://') + s;
  try { const u = new URL(s); return u.origin; } catch (e) { return ''; }
}

export function isSavable(url) {
  return /^https?:\/\//i.test(String(url || ''));
}

export function parseTags(text) {
  return String(text || '').split(/[,;\n]/).map((t) => t.trim()).filter(Boolean).slice(0, 5);
}

// Ошибки отдаём людям на русском: «что делать», а не код ответа.
export async function call(cfg, method, path, body) {
  const server = normServer(cfg.server);
  if (!server || !cfg.token) throw new Error('Сначала укажите адрес сервера и токен в настройках');
  let res;
  try {
    res = await fetch(server + path, {
      method,
      headers: Object.assign({ Authorization: 'Bearer ' + cfg.token }, body ? { 'Content-Type': 'application/json' } : {}),
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(10000),
    });
  } catch (e) {
    throw new Error('Сервер недоступен. Проверьте адрес и что Kewbox запущен.');
  }
  let json = null;
  try { json = await res.json(); } catch (e) { /* не JSON */ }
  if (!res.ok || !json || json.success === false) {
    if (res.status === 401) throw new Error('Токен не подошёл. Создайте новый в Kewbox и вставьте в настройках.');
    if (res.status === 429) throw new Error('Слишком много попыток. Подождите немного.');
    if (res.status === 403 && json && json.code === 'quota') throw new Error(json.error || 'Достигнут лимит тарифа');
    throw new Error((json && json.error) || 'Ошибка сервера (' + res.status + ')');
  }
  return json;
}

export function whoAmI(cfg) { return call(cfg, 'GET', '/api/v1/me'); }
export function listProfiles(cfg) { return call(cfg, 'GET', '/api/v1/profiles'); }

// page: { url, title }, extra: { tags: [..], profile, desc }
export async function saveLink(cfg, page, extra) {
  if (!isSavable(page && page.url)) throw new Error('Эту страницу сохранить нельзя: нужна ссылка http или https');
  extra = extra || {};
  const tags = extra.tags || parseTags(cfg.tags);
  const body = { url: page.url, title: page.title || '', tags };
  const profile = extra.profile || cfg.profile;
  if (profile) body.profile = profile;
  if (extra.desc) body.desc = extra.desc;
  const out = await call(cfg, 'POST', '/api/v1/links', body);
  return { duplicate: !!out.duplicate, link: out.link };
}
