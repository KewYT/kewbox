// Минимальный markdown для заметок: заголовки, списки, код, таблицы, цитаты, ссылки.
const HTML_ESCAPE = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };

function esc(value) {
  return String(value).replace(/[&<>"']/g, (ch) => HTML_ESCAPE[ch]);
}

function slug(text) {
  return String(text).toLowerCase().replace(/[^\wа-яё\- ]+/giu, '').trim().replace(/\s+/g, '-');
}

function wikiHref(target) {
  const clean = String(target).trim().replace(/\\/g, '/');
  return '#/n/' + encodeURI(clean.toLowerCase().endsWith('.md') ? clean : clean + '.md');
}

function inline(text, opts) {
  let out = esc(text);
  out = out.replace(/`([^`]+)`/g, (_, code) => '<code>' + code + '</code>');
  out = out.replace(/!\[([^\]]*)\]\(([^)\s]+)\)/g, (_, alt, src) => '<img src="' + esc(src) + '" alt="' + esc(alt) + '">');
  out = out.replace(/\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g, (_, target, label) =>
    '<a href="' + wikiHref(target) + '">' + esc(label || target) + '</a>');
  out = out.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_, label, href) => {
    const url = /^(https?:|mailto:|#|\/)/i.test(href) ? href : '#';
    return '<a href="' + esc(url) + '"' + (url.startsWith('http') ? ' target="_blank" rel="noopener noreferrer"' : '') + '>' + label + '</a>';
  });
  out = out.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  out = out.replace(/(^|[^*])\*([^*\n]+)\*/g, '$1<em>$2</em>');
  out = out.replace(/~~([^~]+)~~/g, '<del>$1</del>');
  out = out.replace(/(^|\s)#([\wа-яё][\wа-яё\-/]*)/giu, '$1<span class="tag">#$2</span>');
  return out;
}

function tableBlock(lines, opts) {
  if (lines.length < 2 || !/^\s*\|?[\s:|-]+\|[\s:|-]*$/.test(lines[1])) return null;
  const cells = (row) => row.replace(/^\s*\|/, '').replace(/\|\s*$/, '').split('|').map((c) => c.trim());
  const head = cells(lines[0]);
  const body = lines.slice(2).map(cells);
  let html = '<table><thead><tr>' + head.map((c) => '<th>' + inline(c, opts) + '</th>').join('') + '</tr></thead><tbody>';
  for (const row of body) {
    html += '<tr>' + head.map((_, i) => '<td>' + inline(row[i] || '', opts) + '</td>').join('') + '</tr>';
  }
  return html + '</tbody></table>';
}

function renderMarkdown(source, opts = {}) {
  let text = String(source || '').replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  text = text.replace(/^---\n[\s\S]*?\n---\n/, '');
  const lines = text.split('\n');
  const html = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];

    if (/^```/.test(line)) {
      const lang = line.replace(/^```\s*/, '');
      const buf = [];
      i += 1;
      while (i < lines.length && !/^```/.test(lines[i])) { buf.push(lines[i]); i += 1; }
      i += 1;
      html.push('<pre><code' + (lang ? ' class="language-' + esc(lang) + '"' : '') + '>' + esc(buf.join('\n')) + '</code></pre>');
      continue;
    }

    if (!line.trim()) { i += 1; continue; }

    const heading = /^(#{1,6})\s+(.*)$/.exec(line);
    if (heading) {
      const level = heading[1].length;
      html.push('<h' + level + ' id="' + slug(heading[2]) + '">' + inline(heading[2], opts) + '</h' + level + '>');
      i += 1;
      continue;
    }

    if (/^\s*([-*_])\s*\1\s*\1[\s-]*$/.test(line)) { html.push('<hr>'); i += 1; continue; }

    if (/^\s*>/.test(line)) {
      const buf = [];
      while (i < lines.length && /^\s*>/.test(lines[i])) { buf.push(lines[i].replace(/^\s*>\s?/, '')); i += 1; }
      html.push('<blockquote>' + renderMarkdown(buf.join('\n'), opts) + '</blockquote>');
      continue;
    }

    if (/^\s*\|/.test(line)) {
      const buf = [];
      while (i < lines.length && /^\s*\|/.test(lines[i])) { buf.push(lines[i]); i += 1; }
      const table = tableBlock(buf, opts);
      if (table) { html.push(table); continue; }
      html.push('<p>' + inline(buf.join(' '), opts) + '</p>');
      continue;
    }

    if (/^\s*([-*+]|\d+\.)\s+/.test(line)) {
      const ordered = /^\s*\d+\.\s+/.test(line);
      const items = [];
      while (i < lines.length && /^\s*([-*+]|\d+\.)\s+/.test(lines[i])) {
        let item = lines[i].replace(/^\s*([-*+]|\d+\.)\s+/, '');
        let checkbox = '';
        const box = /^\[([ xX])\]\s+(.*)$/.exec(item);
        if (box) {
          checkbox = '<input type="checkbox" disabled' + (box[1].toLowerCase() === 'x' ? ' checked' : '') + '> ';
          item = box[2];
        }
        items.push('<li>' + checkbox + inline(item, opts) + '</li>');
        i += 1;
      }
      html.push('<' + (ordered ? 'ol' : 'ul') + '>' + items.join('') + '</' + (ordered ? 'ol' : 'ul') + '>');
      continue;
    }

    const para = [];
    while (i < lines.length && lines[i].trim() && !/^(#{1,6}\s|```|\s*>|\s*\||\s*([-*+]|\d+\.)\s+)/.test(lines[i])) {
      para.push(lines[i]);
      i += 1;
    }
    if (para.length) html.push('<p>' + inline(para.join(' '), opts) + '</p>');
  }

  return html.join('\n');
}

function plainText(source) {
  return String(source || '')
    .replace(/^\uFEFF/, '')
    .replace(/^---\n[\s\S]*?\n---\n/, '')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g, '$2$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/^\s*([-*+]|\d+\.)\s+/gm, '')
    .replace(/\[[ xX]\]\s*/g, '')
    .replace(/^\s*\|?[\s:|-]*-{3,}[\s:|-]*\|?\s*$/gm, ' ')
    .replace(/^\s*(-{3,}|\*{3,}|_{3,})\s*$/gm, ' ')
    .replace(/[*_~`>|]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

module.exports = { renderMarkdown, plainText, esc };
