#!/usr/bin/env node
// Восстановление из копии, сделанной Kewbox (папка kewbox-ГГГГММДД-ЧЧММСС в KEWBOX_BACKUP_DIR).
//   node restore.js <папка-копии> [--to <папка-данных>] [--yes]
// Сервер перед этим нужно остановить. Текущее содержимое не удаляется: оно переезжает в _before-restore-<время>/.
const fs = require('fs');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');

const args = process.argv.slice(2);
const yes = args.includes('--yes');
const toIdx = args.indexOf('--to');
const die = (m) => { console.error('Ошибка: ' + m); process.exit(1); };
// «--to» без папки раньше означал текущую папку: восстановление разложило бы файлы куда попало.
if (toIdx >= 0 && (!args[toIdx + 1] || args[toIdx + 1].startsWith('--'))) die('после --to укажи папку данных');
const target = path.resolve(toIdx >= 0 ? args[toIdx + 1] : process.env.KEWBOX_DATA_DIR || path.join(__dirname, 'data'));
const src = args.find((a, i) => !a.startsWith('--') && args[i - 1] !== '--to');

if (!src) die('укажи папку копии: node restore.js <папка-копии> [--to <папка-данных>] [--yes]');
const from = path.resolve(src);
if (from.toLowerCase() === target.toLowerCase()) die('копия и папка данных совпадают');
if (!fs.existsSync(path.join(from, 'kewbox.db'))) die('в ' + from + ' нет kewbox.db — это не копия Kewbox');

// Копия должна открываться и быть целой ещё до того, как мы тронем рабочие данные.
function check(dbFile) {
  const db = new DatabaseSync(dbFile, { readOnly: true });
  try {
    const ok = db.prepare('PRAGMA integrity_check').get();
    if (!ok || Object.values(ok)[0] !== 'ok') die('kewbox.db в копии повреждён');
    return db.prepare('SELECT COUNT(*) AS n FROM users').get().n;
  } finally { db.close(); }
}
const users = check(path.join(from, 'kewbox.db'));

fs.mkdirSync(target, { recursive: true });
const jsons = (d) => fs.readdirSync(d, { withFileTypes: true }).filter((e) => e.isFile() && e.name.endsWith('.json')).map((e) => e.name);
const hasData = fs.existsSync(path.join(target, 'kewbox.db')) || jsons(target).length > 0;
if (hasData && !yes) die('в ' + target + ' уже есть данные. Остановите сервер и добавьте --yes: текущее будет сохранено в _before-restore-*');

// Сначала копируем во временную папку рядом с данными и проверяем базу: если копирование сорвётся,
// рабочие данные останутся на месте.
const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
const stage = path.join(target, '_restoring-' + stamp);
fs.mkdirSync(stage, { recursive: true });
let n = 0;
try {
  for (const f of jsons(from)) { fs.copyFileSync(path.join(from, f), path.join(stage, f)); n++; }
  fs.copyFileSync(path.join(from, 'kewbox.db'), path.join(stage, 'kewbox.db'));
  check(path.join(stage, 'kewbox.db'));
} catch (e) {
  fs.rmSync(stage, { recursive: true, force: true });
  die('не удалось скопировать копию (' + e.message + '). Рабочие данные не тронуты.');
}

if (hasData) {
  const safe = path.join(target, '_before-restore-' + stamp);
  fs.mkdirSync(safe, { recursive: true });
  // База — первой: если сервер ещё работает, Windows не даст её переместить, и мы остановимся,
  // не тронув остальное. При любой ошибке уже перенесённое возвращаем на место.
  const names = fs.readdirSync(target, { withFileTypes: true })
    .filter((e) => e.isFile() && (e.name.endsWith('.json') || /^kewbox\.db(-wal|-shm)?$/.test(e.name))).map((e) => e.name)
    .sort((x, y) => (/^kewbox\.db/.test(y) ? 1 : 0) - (/^kewbox\.db/.test(x) ? 1 : 0));
  const moved = [];
  try {
    for (const f of names) { fs.renameSync(path.join(target, f), path.join(safe, f)); moved.push(f); }
  } catch (e) {
    for (const f of moved.reverse()) { try { fs.renameSync(path.join(safe, f), path.join(target, f)); } catch (e2) {} }
    fs.rmSync(stage, { recursive: true, force: true });
    try { fs.rmdirSync(safe); } catch (e2) {}
    die('не удалось переместить ' + (names[moved.length] || '') + ' (' + e.code + '). Похоже, сервер ещё работает — остановите его и повторите. Рабочие данные не тронуты.');
  }
  console.log('Прежнее содержимое сохранено в ' + safe);
}
for (const f of fs.readdirSync(stage)) fs.renameSync(path.join(stage, f), path.join(target, f));
fs.rmSync(stage, { recursive: true, force: true });
console.log('Готово: восстановлено ' + n + ' JSON-файлов и база аккаунтов (' + users + ' польз.) в ' + target + '. Запустите сервер.');
