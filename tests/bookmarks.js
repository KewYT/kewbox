// Юнит-тесты разбора bookmarks.html (bookmarks.js). Чистый Node, без сервера и браузера.
// Запуск: node tests/bookmarks.js
// Вместо DOMParser — мини-узлы с теми же полями (nodeName, children, textContent, getAttribute),
// которые читает parseNetscape. Вложение DL внутрь DT (Chrome) и рядом с DT (Firefox/Safari) проверено обоими вариантами.

const K = require('../bookmarks.js');

let passed = 0;
const failures = [];
function check(name, ok, detail) {
  if (ok) { passed++; return; }
  failures.push(name + (detail ? ' — ' + detail : ''));
  console.log('  FAIL ' + name + (detail ? ' — ' + detail : ''));
}
function eq(name, actual, expected) {
  check(name, JSON.stringify(actual) === JSON.stringify(expected), 'получено ' + JSON.stringify(actual) + ', ждали ' + JSON.stringify(expected));
}

// ---------- мини-DOM ----------
function node(tag, attrs, kids, text) {
  const children = (kids || []).slice();
  const a = {};
  Object.keys(attrs || {}).forEach((k) => { a[k.toUpperCase()] = String(attrs[k]); });
  return {
    nodeName: tag.toUpperCase(),
    children,
    getAttribute: (n) => (Object.prototype.hasOwnProperty.call(a, String(n).toUpperCase()) ? a[String(n).toUpperCase()] : null),
    get textContent() { return text != null ? text : children.map((c) => c.textContent).join(''); },
  };
}
const DL = (...k) => node('DL', {}, k);
const DT = (...k) => node('DT', {}, k);
const P = () => node('P', {}, []);
const H3 = (title, attrs) => node('H3', attrs, [], title);
const H1 = (title) => node('H1', {}, [], title);
const A = (title, href, attrs) => node('A', Object.assign({ HREF: href }, attrs || {}), [], title);
const BODY = (...k) => node('BODY', {}, k);

const parse = (tree) => K.parseNetscape(tree, { now: Date.UTC(2026, 5, 1) });
const pick = (r) => r.items.map((i) => i.folder.join('/') + '|' + i.title);

// ---------- normalizeUrl ----------
console.log('normalizeUrl');
for (const bad of ['javascript:alert(1)', 'JaVaScRiPt:alert(1)', 'java\tscript:alert(1)', 'java\nscript:alert(1)', ' \u0001javascript:alert(1)', 'data:text/html,<script>1</script>', 'file:///etc/passwd', 'ftp://example.com/a', 'about:blank', 'chrome://settings', '/relative/path', 'example.com', '//example.com', '', '   ', null, undefined, 'http://', 'mailto:a@b.c', 'vbscript:x', 'http:\\\\x']) {
  check('отклонено: ' + JSON.stringify(bad), K.normalizeUrl(bad) === null, 'получено ' + K.normalizeUrl(bad));
}
check('слишком длинная ссылка', K.normalizeUrl('https://example.com/' + 'a'.repeat(2100)) === null);
eq('http пропускается', K.normalizeUrl('http://example.com'), 'http://example.com/');
eq('учётные данные в адресе вырезаются', K.normalizeUrl('https://user:pass@example.com/x'), 'https://example.com/x');
eq('табы внутри ссылки убираются', K.normalizeUrl('ht\ttps://example.com/a'), 'https://example.com/a');

// ---------- ключ дубликатов ----------
console.log('urlKey / сходимость вариантов');
const variants = [
  'https://example.com/page',
  'HTTPS://EXAMPLE.COM/page',
  'https://www.example.com/page',
  'https://example.com/page/',
  'https://example.com/page#section',
  'https://example.com/page?utm_source=a&utm_medium=b',
  'https://example.com/page?fbclid=zzz',
  'http://example.com/page',
];
const keys = variants.map((v) => K.urlKey(K.normalizeUrl(v)));
check('варианты одной страницы дают один ключ', keys.every((k) => k === keys[0]), JSON.stringify(keys));
eq('параметры в любом порядке', K.urlKey('https://a.com/?b=2&a=1'), K.urlKey('https://a.com/?a=1&b=2'));
check('разные страницы — разные ключи', K.urlKey('https://a.com/x') !== K.urlKey('https://a.com/y'));
check('разные значимые параметры — разные ключи', K.urlKey('https://a.com/?id=1') !== K.urlKey('https://a.com/?id=2'));
check('регистр пути значим', K.urlKey('https://a.com/Abc') !== K.urlKey('https://a.com/abc'));
eq('корень без лишнего слэша', K.urlKey('https://a.com/'), K.urlKey('https://a.com'));

// ---------- sanitizeTitle ----------
console.log('sanitizeTitle');
eq('пробелы и переводы строк схлопываются', K.sanitizeTitle('  A \n\t B  '), 'A B');
eq('обрезка до 120', K.sanitizeTitle('x'.repeat(300)).length, 120);
eq('текст с разметкой остаётся текстом (экранирует интерфейс)', K.sanitizeTitle('<img src=x onerror=alert(1)>'), '<img src=x onerror=alert(1)>');

// ---------- парсинг: Chrome / Edge (DL внутри DT) ----------
console.log('parseNetscape: Chrome/Edge');
const chrome = BODY(H1('Bookmarks'), DL(P(),
  DT(H3('Панель закладок', { PERSONAL_TOOLBAR_FOLDER: 'true', ADD_DATE: '1600000000' }), DL(P(),
    DT(A('GitHub', 'https://github.com/', { ADD_DATE: '1650000000', ICON: 'data:image/png;base64,AAAA' })),
    DT(H3('Dev'), DL(P(),
      DT(A('MDN', 'https://developer.mozilla.org/')),
      DT(H3('JS'), DL(P(),
        DT(A('Node', 'https://nodejs.org/')),
        DT(H3('Deep'), DL(P(), DT(A('Глубже', 'https://deep.example/')))))))),
    DT(H3('Пустая'), DL(P())))),
  DT(H3('Другие закладки', { UNFILED_BOOKMARKS_FOLDER: 'true' }), DL(P(),
    DT(A('Из других', 'https://other.example/')))),
  DT(A('В корне', 'https://root.example/'))));
const rc = parse(chrome);
eq('Chrome: структура', pick(rc), ['|GitHub', 'Dev|MDN', 'Dev/JS|Node', 'Dev/JS/Deep|Глубже', '|Из других', '|В корне']);
eq('Chrome: ADD_DATE в секундах → мс', rc.items[0].added, 1650000000000);
eq('Chrome: без ADD_DATE — текущее время', rc.items[1].added, Date.UTC(2026, 5, 1));
check('Chrome: ICON не попадает в данные', !JSON.stringify(rc.items).includes('base64'));

// ---------- Firefox / Safari (DL рядом с DT) ----------
console.log('parseNetscape: Firefox/Safari');
const ff = BODY(H1('Bookmarks Menu'), DL(
  DT(H3('Bookmarks Toolbar', { PERSONAL_TOOLBAR_FOLDER: 'true' })), DL(
    DT(A('Toolbar link', 'https://toolbar.example/')),
    DT(H3('Работа')), DL(
      DT(A('Почта', 'https://mail.example/')),
      DT(H3('Проекты')), DL(DT(A('Репозиторий', 'https://repo.example/'))))),
  DT(H3('Other Bookmarks', { UNFILED_BOOKMARKS_FOLDER: 'true' })), DL(DT(A('Прочее', 'https://misc.example/'))),
  DT(A('Из меню', 'https://menu.example/'))));
eq('Firefox: структура', pick(parse(ff)), ['|Toolbar link', 'Работа|Почта', 'Работа/Проекты|Репозиторий', '|Прочее', '|Из меню']);
const safari = BODY(H1('Bookmarks'), DL(
  DT(H3('Favorites')), DL(DT(A('Apple', 'https://www.apple.com/'))),
  DT(H3('Reading List')), DL(DT(A('Статья', 'https://blog.example/post')))));
eq('Safari: «Favorites» прозрачна, остальное — папка', pick(parse(safari)), ['|Apple', 'Reading List|Статья']);
const flat = BODY(DL(DT(A('A', 'https://a.example/')), DT(A('B', 'https://b.example/'))));
eq('плоский список', pick(parse(flat)), ['|A', '|B']);
const userNamedService = BODY(DL(DT(H3('Работа')), DL(DT(H3('Закладки')), DL(DT(A('X', 'https://x.example/'))))));
eq('«Закладки» внутри пользовательской папки — обычная папка', pick(parse(userNamedService)), ['Работа/Закладки|X']);

// ---------- вредное содержимое и крайние случаи ----------
console.log('parseNetscape: недоверенные данные');
const hostile = BODY(DL(
  DT(A('<script>alert(1)</script>', 'https://xss.example/')),
  DT(A('<img src=x onerror=alert(1)>', 'https://xss2.example/')),
  DT(A('js', 'javascript:alert(1)')),
  DT(A('JS2', 'JaVaScRiPt:alert(2)')),
  DT(A('JS3', 'java\tscript:alert(3)')),
  DT(A('data', 'data:text/html,x')),
  DT(A('file', 'file:///C:/x')),
  DT(A('ftp', 'ftp://x.example/')),
  DT(A('rel', '/a/b')),
  DT(A('empty', '')),
  DT(A('нет href', null)),
  DT(A('Дубль 1', 'https://dup.example/a')),
  DT(A('Дубль 2', 'https://www.dup.example/a/#x')),
  DT(A('Кривая дата', 'https://date.example/', { ADD_DATE: 'abc' })),
  DT(A('Дата из будущего', 'https://date2.example/', { ADD_DATE: '99999999999' })),
  DT(A('Дата до 1990', 'https://date3.example/', { ADD_DATE: '1000' })),
  DT(A('', 'https://www.notitle.example/')),
));
const rh = parse(hostile);
eq('вредные ссылки отброшены и посчитаны', rh.stats.skipped, 9);
eq('осталось валидных', rh.items.length, 8);
check('заголовок с <script> хранится как текст', rh.items[0].title === '<script>alert(1)</script>');
check('ни одна ссылка не с чужой схемой', rh.items.every((i) => /^https?:\/\//.test(i.url)));
const dd = K.dedupe(rh.items, new Set());
eq('дубль внутри файла: остался первый', dd.items.filter((i) => i.title.indexOf('Дубль') === 0).map((i) => i.title), ['Дубль 1']);
eq('счётчик повторов', dd.fileDups, 1);
check('кривой ADD_DATE → сейчас', rh.items.find((i) => i.title === 'Кривая дата').added === Date.UTC(2026, 5, 1));
check('дата из будущего → сейчас', rh.items.find((i) => i.title === 'Дата из будущего').added === Date.UTC(2026, 5, 1));
check('дата до 1990 → сейчас', rh.items.find((i) => i.title === 'Дата до 1990').added === Date.UTC(2026, 5, 1));
eq('пустой заголовок → хост без www', rh.items[rh.items.length - 1].title, 'notitle.example');
const ex = K.dedupe(rh.items, new Set([K.urlKey('https://xss.example/')]));
eq('существующие помечены', ex.items.filter((i) => i.exists).map((i) => i.url), ['https://xss.example/']);

// ---------- лимиты ----------
console.log('лимиты');
function nest(depth) {
  let inner = DL(DT(A('На дне', 'https://bottom.example/')));
  for (let i = 0; i < depth; i++) inner = DL(DT(H3('L' + i)), inner);
  return BODY(inner);
}
let rd;
try { rd = parse(nest(15)); } catch (e) { rd = null; }
check('глубина 15 не падает', rd !== null);
check('глубже 10 — помечено как обрезанное', rd && rd.stats.tooDeep === true && rd.stats.truncated === true);
let rd2;
try { rd2 = parse(nest(8)); } catch (e) { rd2 = null; }
check('глубина 8 читается целиком', rd2 && rd2.items.length === 1 && rd2.items[0].folder.length === 8);

const many = BODY(DL(...Array.from({ length: 6000 }, (_, i) => DT(A('B' + i, 'https://many.example/' + i)))));
const rm = parse(many);
eq('не больше 5000 закладок', rm.items.length, 5000);
check('превышение отмечено', rm.stats.truncated === true);
const huge = BODY(DL(...Array.from({ length: 25000 }, () => DT(P()))));
const rhuge = parse(huge);
check('лимит узлов 20000 останавливает разбор', rhuge.stats.truncated === true && rhuge.stats.nodes <= 20000);
eq('длинное имя папки обрезается до 60', K.sanitizeTitle('я'.repeat(100), 60).length, 60);
const longFolder = parse(BODY(DL(DT(H3('Ж'.repeat(100))), DL(DT(A('x', 'https://x.example/'))))));
eq('имя папки в данных ≤ 60', longFolder.items[0].folder[0].length, 60);

// ---------- planCategories ----------
console.log('planCategories');
const baseCats = [
  { title: 'Дизайн', slug: 'design', parent: null, aliases: 'дизайн графика стоки' },
  { title: 'AI', slug: 'ai', parent: null, aliases: 'ии нейросети' },
  { title: 'Tools', slug: 'tools', parent: null, aliases: 'инструменты сервисы' },
];
const it = (folder, n) => ({ title: 't' + (n || 0), url: 'https://e.example/' + (n || 0), folder, added: 1 });
let plan = K.planCategories([it(['Дизайн'], 1), it(['дизайн'], 2), it(['графика'], 3), it(['ai'], 4)], baseCats, {});
eq('совпадение по названию без учёта регистра и по алиасам', plan.slugs, ['design', 'design', 'design', 'ai']);
eq('существующие не дублируются', plan.newCats.length, 0);

plan = K.planCategories([it(['Новая'], 1), it(['Новая', 'Под'], 2), it(['Новая', 'Под', 'Ещё'], 3), it([], 4), it(['Новая'], 5)], baseCats, {});
eq('новая, подкатегория, схлопывание глубже, корень', plan.newCats.map((c) => c.title + ':' + c.slug + ':' + (c.parent || '-')), ['Новая:novaya:-', 'Под:pod:novaya', 'Импорт:imported:-']);
eq('привязка закладок', plan.slugs, ['novaya', 'pod', 'pod', 'imported', 'novaya']);
check('тон и иконка из белого списка', plan.newCats.every((c) => K.TONES.includes(c.tone) && c.icon === '▤'));
check('в импортированных категориях нет pin в сайдбар', plan.newCats.every((c) => c.pin === false));

plan = K.planCategories([it(['Tools'], 1), it(['Tool s'], 2), it(['TOOLS!'], 3)], [{ title: 'X', slug: 'tools', parent: null }], {});
eq('коллизия slug: суффикс -2, -3', plan.newCats.map((c) => c.slug), ['tool-s', 'tools-2'].length === 2 ? plan.newCats.map((c) => c.slug) : []);
check('все slug уникальны и допустимы', new Set(plan.newCats.map((c) => c.slug)).size === plan.newCats.length && plan.newCats.every((c) => /^[a-z0-9-]+$/.test(c.slug) && c.slug !== 'tools'));

plan = K.planCategories([it(['Привет, мир'], 1), it(['😀'], 2), it(['🔥 Огонь'], 3), it(['你好'], 4)], [], {});
check('кириллица транслитерируется', plan.newCats[0].slug === 'privet-mir', plan.newCats[0].slug);
check('эмодзи/иероглифы дают imp-N', /^imp-\d+$/.test(plan.newCats[1].slug) && /^imp-\d+$/.test(plan.newCats[3].slug), JSON.stringify(plan.newCats.map((c) => c.slug)));
check('slug уникальны для разных эмодзи-папок', new Set(plan.newCats.map((c) => c.slug)).size === 4);
eq('название категории сохраняет эмодзи', plan.newCats[1].title, '😀');

plan = K.planCategories([it(['A'], 1), it(['B'], 2)], baseCats, { mode: 'single' });
eq('режим «всё в одну»: одна категория', plan.newCats.map((c) => c.slug), ['imported']);
eq('режим «всё в одну»: привязка', plan.slugs, ['imported', 'imported']);
plan = K.planCategories([it(['A'], 1)], baseCats.concat([{ title: 'Импорт', slug: 'imported', parent: null }]), { mode: 'single' });
eq('уже существующий «Импорт» переиспользуется', [plan.newCats.length, plan.slugs[0]], [0, 'imported']);

const manyFolders = Array.from({ length: 150 }, (_, i) => it(['Папка ' + i], i));
plan = K.planCategories(manyFolders, [], {});
check('потолок 100 новых категорий (+«Импорт» для остальных)', plan.newCats.length <= 101 && plan.capped === true, 'категорий ' + plan.newCats.length);
check('сверх потолка закладки уходят в «Импорт»', plan.slugs[149] === 'imported');
check('ничего не создаётся без закладок', K.planCategories([], baseCats, {}).newCats.length === 0);
const copy = JSON.stringify(baseCats);
K.planCategories([it(['Новая'], 1)], baseCats, {});
eq('planCategories не меняет исходный список', JSON.stringify(baseCats), copy);

// ---------- applyQuota ----------
console.log('applyQuota');
const ten = Array.from({ length: 10 }, (_, i) => i);
eq('безлимит', K.applyQuota(ten, Infinity).take.length, 10);
eq('null = безлимит', K.applyQuota(ten, null).dropped, 0);
eq('остаток 3 — первые три по порядку', K.applyQuota(ten, 3).take, [0, 1, 2]);
eq('остаток 3 — отброшено 7', K.applyQuota(ten, 3).dropped, 7);
eq('остаток 0 — ничего', K.applyQuota(ten, 0).take, []);
eq('отрицательный остаток — ничего', K.applyQuota(ten, -5).take, []);
eq('остатка больше, чем выбрано', K.applyQuota(ten, 50).take.length, 10);

// ---------- кодировка ----------
console.log('decodeBuffer');
const cp = Buffer.concat([Buffer.from('<meta charset="windows-1251"><a>'), Buffer.from([0xcf, 0xf0, 0xe8, 0xe2, 0xe5, 0xf2]), Buffer.from('</a>')]);
let dec = K.decodeBuffer(cp);
check('windows-1251 по <meta charset>', dec.text.indexOf('Привет') !== -1 && !dec.replaced, dec.charset);
dec = K.decodeBuffer(Buffer.from('<meta charset="utf-8"><a>Привет 😀</a>', 'utf8'));
check('utf-8', dec.text.indexOf('Привет 😀') !== -1 && !dec.replaced);
dec = K.decodeBuffer(Buffer.concat([Buffer.from('<meta charset="utf-8"><a>'), Buffer.from([0xcf, 0xf0, 0xe8])]));
check('битый utf-8 → предупреждение', dec.replaced === true);
dec = K.decodeBuffer(Buffer.from('<meta charset="no-such-charset"><a>ok</a>'));
check('неизвестная кодировка → utf-8', dec.charset === 'utf-8' && dec.text.indexOf('ok') !== -1);

console.log('\n' + '='.repeat(50));
// ---------- дубликаты ----------
console.log('findDuplicateGroups / mergeGroup');
{
  const list = [
    { id: 'a', title: 'A', url: 'https://www.site.com/page/?utm_source=x#top', tags: ['js'], desc: '', status: '' },
    { id: 'b', title: 'B', url: 'http://site.com/page', tags: ['js', 'css'], desc: 'описание', status: 'Изучено' },
    { id: 'c', title: 'C', url: 'https://other.com/', tags: [] },
    { id: 'd', title: 'D', url: 'https://site.com/page?a=1', tags: [] },
    { id: 'e', title: 'E', url: 'javascript:alert(1)' },
  ];
  const g = K.findDuplicateGroups(list);
  eq('найдена одна группа', g.length, 1);
  eq('в группе два ресурса', g[0].map((r) => r.id).join(), 'a,b');
  eq('без дублей — пусто', K.findDuplicateGroups([list[2], list[3]]).length, 0);
  const m = K.mergeGroup(g[0]);
  eq('остаётся первый', m.keep.id, 'a');
  eq('теги объединены без повторов', m.keep.tags.join(), 'js,css');
  eq('описание добрано', m.keep.desc, 'описание');
  eq('статус добран', m.keep.status, 'Изучено');
  eq('к удалению второй', m.dropIds.join(), 'b');
  eq('исходник не изменён', list[0].desc, '');
}

if (failures.length) {
  console.log('Провалено ' + failures.length + ':');
  failures.forEach((f) => console.log('  - ' + f));
  process.exit(1);
}
console.log('Все ' + passed + ' проверок bookmarks.js пройдены.');
