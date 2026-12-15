import { getConfig, setConfig, saveLink, listProfiles, parseTags, isSavable } from './api.js';

const $ = (id) => document.getElementById(id);
const msg = (text, kind) => { $('msg').textContent = text; $('msg').className = 'msg' + (kind ? ' ' + kind : ''); };
const openSettings = (e) => { if (e) e.preventDefault(); chrome.runtime.openOptionsPage(); window.close(); };
$('openSettings').addEventListener('click', openSettings);
$('setupBtn').addEventListener('click', openSettings);

(async function init() {
  const cfg = await getConfig();
  if (!cfg.server || !cfg.token) { $('setup').hidden = false; return; }

  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab || !isSavable(tab.url)) { msg('Эту страницу сохранить нельзя: нужна обычная страница http или https.', 'err'); return; }

  $('form').hidden = false;
  $('title').value = tab.title || '';
  $('url').textContent = tab.url;
  $('tags').value = cfg.tags || '';
  $('title').select();

  // Профили подгружаем в фоне: если не получилось — сохраняем в профиль по умолчанию.
  listProfiles(cfg).then((out) => {
    if (!out.profiles || out.profiles.length < 2) return;
    const sel = $('profile');
    out.profiles.forEach((p) => { const o = document.createElement('option'); o.value = p.id; o.textContent = p.name; sel.appendChild(o); });
    sel.value = out.profiles.some((p) => p.id === cfg.profile) ? cfg.profile : out.defaultProfile;
    $('profileLbl').hidden = false;
  }).catch((e) => msg(e.message, 'err'));

  $('form').addEventListener('submit', async (e) => {
    e.preventDefault();
    $('save').disabled = true;
    msg('Сохраняем…');
    try {
      const profile = $('profileLbl').hidden ? '' : $('profile').value;
      const out = await saveLink(cfg, { url: tab.url, title: $('title').value }, { tags: parseTags($('tags').value), profile });
      if (profile) setConfig({ profile });
      msg(out.duplicate ? 'Уже в коллекции — второй раз не добавляем.' : 'Сохранено ✓', out.duplicate ? '' : 'ok');
      setTimeout(() => window.close(), 1100);
    } catch (err) {
      msg(err.message, 'err');
      $('save').disabled = false;
    }
  });
})();
