// Фоновый сервис-воркер: пункт меню правой кнопки и горячая клавиша Alt+Shift+K — сохраняют без окна.
import { getConfig, saveLink } from './api.js';

const MENU_ID = 'kewbox-save';

chrome.runtime.onInstalled.addListener(() => {
  chrome.contextMenus.create({ id: MENU_ID, title: 'Сохранить в Kewbox', contexts: ['page', 'link'] }, () => void chrome.runtime.lastError);
  getConfig().then((c) => { if (!c.server || !c.token) chrome.runtime.openOptionsPage(); });
});

// Значок на кнопке: ✓ сохранено, = уже было, ! ошибка (текст ошибки — в подсказке кнопки).
function flash(tabId, text, color, title) {
  chrome.action.setBadgeBackgroundColor({ color });
  chrome.action.setBadgeText({ text });
  chrome.action.setTitle({ title: title || 'Сохранить в Kewbox' });
  setTimeout(() => {
    chrome.action.setBadgeText({ text: '' });
    chrome.action.setTitle({ title: 'Сохранить в Kewbox' });
  }, 3500);
}

async function quickSave(tabId, page) {
  try {
    const cfg = await getConfig();
    const out = await saveLink(cfg, page);
    if (out.duplicate) flash(tabId, '=', '#8a6d1a', 'Уже в коллекции: ' + (out.link.title || out.link.url));
    else flash(tabId, '✓', '#2f6b4a', 'Сохранено: ' + (out.link.title || out.link.url));
  } catch (e) {
    flash(tabId, '!', '#b03022', e.message);
  }
}

chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (info.menuItemId !== MENU_ID) return;
  // По ссылке — сохраняем её адрес (название подтянется из текста ссылки, если оно есть), иначе — страницу.
  const page = info.linkUrl ? { url: info.linkUrl, title: info.selectionText || '' } : { url: info.pageUrl || (tab && tab.url), title: tab && tab.title };
  quickSave(tab && tab.id, page);
});

chrome.commands.onCommand.addListener((cmd, tab) => {
  if (cmd !== 'save-page') return;
  const go = (t) => quickSave(t && t.id, { url: t && t.url, title: t && t.title });
  if (tab && tab.url) go(tab);
  else chrome.tabs.query({ active: true, currentWindow: true }).then((tabs) => go(tabs[0]));
});
