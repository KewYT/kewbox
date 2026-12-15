// Заметки читаются прямо из папки vault: без внешнего процесса и сетевых вызовов.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const md = require('./md');

const MAX_FILE = 2 * 1024 * 1024;
const MAX_NOTES = 5000;
const SKIP_DIRS = new Set(['.obsidian', '.trash', '.git', 'node_modules']);

function newKey() {
  return crypto.randomBytes(8).toString('hex');
}

function walk(root) {
  const out = [];
  const stack = [root];
  while (stack.length && out.length < MAX_NOTES) {
    const dir = stack.pop();
    let items;
    try { items = fs.readdirSync(dir, { withFileTypes: true }); } catch (e) { continue; }
    for (const item of items) {
      if (item.name.startsWith('.') || SKIP_DIRS.has(item.name)) continue;
      const full = path.join(dir, item.name);
      if (item.isDirectory()) { stack.push(full); continue; }
      if (!item.isFile() || !item.name.toLowerCase().endsWith('.md')) continue;
      let st;
      try { st = fs.statSync(full); } catch (e) { continue; }
      out.push({ rel: path.relative(root, full).split(path.sep).join('/'), full, mtime: Math.floor(st.mtimeMs / 1000), size: st.size });
    }
  }
  return out;
}

function countMarkdown(root) {
  return walk(root).length;
}

function validatePath(raw) {
  const value = String(raw || '').trim();
  if (!value) return { error: 'Укажите папку с заметками' };
  if (!path.isAbsolute(value)) return { error: 'Нужен полный путь, например C:\\Users\\kewne\\Documents\\KewboxVault' };
  const full = path.resolve(value);
  let st;
  try { st = fs.statSync(full); } catch (e) { return { error: 'Папка не найдена' }; }
  if (!st.isDirectory()) return { error: 'Это не папка' };
  const count = countMarkdown(full);
  if (!count) return { error: 'В этой папке нет заметок .md' };
  return { path: full, count };
}

function safeTarget(root, rel) {
  const base = path.resolve(root);
  const full = path.resolve(base, String(rel || ''));
  if (full !== base && !full.startsWith(base + path.sep)) return null;
  if (!full.toLowerCase().endsWith('.md')) return null;
  let st;
  try { st = fs.statSync(full); } catch (e) { return null; }
  if (!st.isFile() || st.size > MAX_FILE) return null;
  return { full, size: st.size, mtime: Math.floor(st.mtimeMs / 1000) };
}

function readText(full) {
  try { return fs.readFileSync(full, 'utf8').replace(/^\uFEFF/, ''); } catch (e) { return ''; }
}

function titleOf(text, rel) {
  const front = /^---\n([\s\S]*?)\n---/.exec(text);
  if (front) {
    const hit = /^title\s*:\s*(.+)$/m.exec(front[1]);
    if (hit) return hit[1].trim().replace(/^["']|["']$/g, '');
  }
  const h1 = /^#\s+(.+)$/m.exec(text);
  if (h1) return h1[1].trim();
  return path.basename(rel, '.md');
}

function tagsOf(text) {
  const set = new Set();
  const found = text.match(/(^|\s)#([\wа-яё][\wа-яё\-/]*)/giu) || [];
  for (const raw of found) set.add(raw.trim().replace(/^#/, '').toLowerCase());
  const front = /^---\n([\s\S]*?)\n---/.exec(text);
  if (front) {
    const line = /^tags\s*:\s*(.+)$/m.exec(front[1]);
    if (line) line[1].split(',').forEach((t) => set.add(t.trim().replace(/^#/, '').toLowerCase()));
  }
  return [...set].filter(Boolean);
}

function excerptOf(text) {
  return md.plainText(text).slice(0, 200);
}

function folderOf(rel) {
  const dir = path.posix.dirname(rel);
  return dir === '.' ? '' : dir;
}

function tree(root) {
  const notes = walk(root).map((f) => {
    const text = f.size <= MAX_FILE ? readText(f.full) : '';
    return {
      path: f.rel,
      title: titleOf(text, f.rel),
      folder: folderOf(f.rel),
      mtime: f.mtime,
      size: f.size,
      excerpt: excerptOf(text),
      tags: tagsOf(text),
    };
  }).sort((a, b) => b.mtime - a.mtime);
  return { data: { vault: root, total: notes.length, notes } };
}

function backlinks(root, rel) {
  const base = path.posix.basename(rel, '.md').toLowerCase();
  const full = rel.toLowerCase();
  const hits = [];
  for (const f of walk(root)) {
    if (f.rel === rel || f.size > MAX_FILE) continue;
    const text = readText(f.full);
    if (!text.includes('[[')) continue;
    const links = text.match(/\[\[([^\]|]+)(?:\|[^\]]+)?\]\]/g) || [];
    const match = links.some((raw) => {
      const target = raw.slice(2, -2).split('|')[0].trim().replace(/\\/g, '/').toLowerCase().replace(/\.md$/, '');
      return target === base || target === full.replace(/\.md$/, '') || target.endsWith('/' + base);
    });
    if (match) hits.push({ path: f.rel, title: titleOf(text, f.rel) });
  }
  return hits;
}

function note(root, rel) {
  const clean = String(rel || '').replace(/\\/g, '/').replace(/^\/+/, '');
  const target = safeTarget(root, clean);
  if (!target) return { status: 404, error: 'Заметка не найдена' };
  const text = readText(target.full);
  return {
    data: {
      path: clean,
      title: titleOf(text, clean),
      folder: folderOf(clean),
      mtime: target.mtime,
      size: target.size,
      words: md.plainText(text).split(/\s+/).filter(Boolean).length,
      tags: tagsOf(text),
      html: md.renderMarkdown(text),
      backlinks: backlinks(root, clean),
    },
  };
}

function search(root, q) {
  const query = String(q || '').trim().toLowerCase();
  const items = [];
  if (!query) return { data: { total: 0, items: [] } };
  for (const f of walk(root)) {
    if (f.size > MAX_FILE) continue;
    const text = readText(f.full);
    const title = titleOf(text, f.rel);
    const plain = md.plainText(text);
    const hay = (title + ' ' + plain).toLowerCase();
    if (!hay.includes(query)) continue;
    const at = hay.indexOf(query);
    const start = Math.max(0, at - 40);
    const snippet = (start > 0 ? '…' : '') +
      md.esc(hay.slice(start, at + query.length + 60)).replace(new RegExp(md.esc(query).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'ig'), (m) => '<mark>' + m + '</mark>');
    items.push({ path: f.rel, title, folder: folderOf(f.rel), mtime: f.mtime, score: at, snippet });
  }
  items.sort((a, b) => a.score - b.score);
  return { data: { total: items.length, items: items.slice(0, 100) } };
}

module.exports = { newKey, validatePath, countMarkdown, tree, note, search };
