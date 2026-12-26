'use strict';
const $ = (id) => document.getElementById(id);
const v = $('v');
// 歷史、收藏與每部影片的選擇由伺服器保管（上鎖的部分不會送過來），其餘設定存在瀏覽器
let shelf = { recent: [], favs: [] };
const SHELF = /^(recent|favs)$|^(pos|subs|audio|aseries)\./;
const put = (o) => fetch('/api/shelfPut', { method: 'POST', keepalive: true, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(o) }).catch(() => {});
const store = {
  get(k, d) { if (SHELF.test(k)) return k in shelf ? shelf[k] : d; try { const x = localStorage.getItem('cp.' + k); return x === null ? d : JSON.parse(x); } catch { return d; } },
  del(k) { try { localStorage.removeItem('cp.' + k); } catch { /* 略過 */ } },
  set(k, x) { if (SHELF.test(k)) { if (JSON.stringify(shelf[k]) !== JSON.stringify(x)) { shelf[k] = x; put({ kv: { [k]: x } }); } return; } try { localStorage.setItem('cp.' + k, JSON.stringify(x)); } catch { /* 無痕模式等 */ } },
};
// ---------- 語言 ----------
const { t, sep, paren } = I18N;
I18N.lang = I18N.resolve(store.get('lang', 'auto'), navigator.language);
I18N.applyTo(document);
const NAME = I18N.lang === 'zh-TW' ? 'SofaReel 沙發放映室' : 'SofaReel';
const BAR = I18N.lang === 'zh-TW' ? '｜' : ' | ';
document.title = NAME;
async function api(name, data) {
  let r;
  try { r = await fetch('/api/' + name, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Lang': I18N.lang }, body: JSON.stringify(data || {}) }); }
  catch { throw new Error(t('播放器已經關閉，請從桌面重新開啟「沙發放映室」')); }
  const j = await r.json();
  if (!r.ok) throw Object.assign(new Error(j.error || t('發生錯誤')), { locked: !!j.locked });
  return j;
}
function toast(text) { $('msg').hidden = !text; $('msg').firstElementChild.textContent = text || ''; }
$('msg').querySelector('button').onclick = () => toast('');
const fmt = (s) => { s = Math.max(0, Math.floor(s || 0)); const h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60, x = String(s % 60).padStart(2, '0'); return h ? `${h}:${String(m).padStart(2, '0')}:${x}` : `${m}:${x}`; };

let server = null;       // 伺服器狀態
let cur = null;          // 目前影片（/api/open 的結果）
let source = null;       // 目前播放來源（/api/prepare 的結果）
let gen = 0;             // 每次重新載入就加一，讓過期的非同步結果作廢
let hls = null;
let seeking = false;
const slots = [
  { name: t('主字幕'), id: '', enc: 'auto', offset: 0, cues: [], burn: false },
  { name: t('第二字幕'), id: '', enc: 'auto', offset: 0, cues: [], burn: false },
];

// ---------- 圖示與說明 ----------
const icon = (n) => `<svg class="i" aria-hidden="true"><use href="#i-${n}"/></svg>`;
const setIcon = (b, n) => { const u = b.querySelector('use'); if (u.getAttribute('href') !== '#i-' + n) u.setAttribute('href', '#i-' + n); };
// 說明文字同時給滑鼠、鍵盤與螢幕閱讀器用；括號裡的快速鍵不唸出來
function tipOn(el, text, label = true) {
  if (el.dataset.tip === text) return;
  el.dataset.tip = text;
  if (label) el.setAttribute('aria-label', text.replace(/（[^）]*）$| \([^)]*\)$/, ''));
  if (tipFor === el) showTip(el);
}
let tipFor = null, tipTimer = 0;
function showTip(el) {
  const t = $('tip');
  tipFor = el; t.textContent = el.dataset.tip;
  if (t.matches(':popover-open')) t.hidePopover();
  try { t.showPopover(); } catch { return; } // 放在最上層，對話框和全螢幕時也看得到；選單正在開啟時就不顯示
  const r = el.getBoundingClientRect(), w = t.offsetWidth, h = t.offsetHeight;
  if (el.matches('.main')) { // 清單的列：放在右側，不要蓋住隔壁的影片
    t.style.left = Math.min(innerWidth - w - 6, r.right + 42) + 'px'; t.style.top = r.top + r.height / 2 - h / 2 + 'px';
    return;
  }
  t.style.left = Math.max(6, Math.min(innerWidth - w - 6, r.left + r.width / 2 - w / 2)) + 'px';
  t.style.top = (r.top - h - 7 > 0 ? r.top - h - 7 : r.bottom + 7) + 'px';
}
function hideTip() { clearTimeout(tipTimer); tipFor = null; if ($('tip').matches(':popover-open')) $('tip').hidePopover(); }
document.addEventListener('pointerover', (e) => {
  const el = e.target.closest && e.target.closest('[data-tip]');
  if (el === tipFor) return;
  hideTip();
  if (el && el.dataset.tip) tipTimer = setTimeout(() => { if (el.isConnected) showTip(el); }, 400);
});
document.addEventListener('focusin', (e) => { const el = e.target.closest('[data-tip]'); hideTip(); if (el && el.matches(':focus-visible')) showTip(el); });
for (const ev of ['focusout', 'pointerdown', 'scroll', 'keydown']) document.addEventListener(ev, (e) => { if (ev !== 'keydown' || e.key === 'Escape') hideTip(); }, true);

function actButton(name, text, onclick, cls = '') {
  const b = document.createElement('button');
  b.className = ('act ' + cls).trim(); b.innerHTML = icon(name);
  tipOn(b, text); b.onclick = onclick;
  return b;
}
// ---------- 選單 ----------
function openMenu(items, at) {
  if (!items.length) return;
  const m = $('menu');
  m.replaceChildren(...items.filter(Boolean).map(([ic, text, fn, checked]) => {
    const b = document.createElement('button');
    b.setAttribute('role', checked === undefined ? 'menuitem' : 'menuitemradio'); if (checked !== undefined) b.setAttribute('aria-checked', checked);
    b.innerHTML = icon(ic); b.append(text);
    b.onclick = () => { m.hidePopover(); fn(); };
    return b;
  }));
  hideTip();
  if (m.matches(':popover-open')) m.hidePopover();
  m.showPopover();
  m.style.left = Math.max(6, Math.min(innerWidth - m.offsetWidth - 6, at.x)) + 'px';
  m.style.top = Math.max(6, Math.min(innerHeight - m.offsetHeight - 6, at.up ? at.y - m.offsetHeight : at.y)) + 'px';
  (m.querySelector('[aria-checked=true]') || m.firstElementChild).focus();
}
$('menu').onkeydown = (e) => {
  const d = { ArrowDown: 1, ArrowUp: -1 }[e.key];
  if (!d) return;
  e.preventDefault(); e.stopPropagation();
  const bs = [...$('menu').children]; bs[(bs.indexOf(document.activeElement) + d + bs.length) % bs.length].focus();
};
// 「更多」按鈕與右鍵共用同一個選單
function withMenu(row, b, items) {
  b.setAttribute('aria-haspopup', 'menu');
  b.onclick = () => { const r = b.getBoundingClientRect(); openMenu(items(), { x: r.right - 190, y: r.bottom + 4 }); };
  row.oncontextmenu = (e) => { e.preventDefault(); openMenu(items(), { x: e.clientX, y: e.clientY }); };
}
async function copyPath(p) {
  try { await navigator.clipboard.writeText(p); toast(t('已複製路徑：\n') + p); } catch { toast(t('無法複製，路徑是：\n') + p); }
}
async function reveal(p) {
  try { if (!(await api('reveal', { path: p })).opened) await copyPath(p); } // 沒有圖示程式（開發模式）時改為複製
  catch (e) { toast(`${e.message}\n${p}\n${t('檔案可能已移動，或磁碟沒有連上。')}`); }
}

// ---------- 遮罩訊息 ----------
function cover(title, detail = '', { progress = null, action = null, action2 = null, cast = false } = {}) {
  const c = $('cover');
  c.hidden = !title;
  $('steps').hidden = true;
  if (!title) return;
  c.classList.toggle('cast', cast);
  const [t, d] = c.querySelectorAll('p'), p = c.querySelector('progress'), bs = c.querySelectorAll('button');
  t.textContent = title; d.textContent = detail; d.hidden = !detail;
  p.hidden = progress === null; if (progress !== null) p.value = progress;
  [action, action2].forEach((x, i) => { bs[i].hidden = !x; if (x) { bs[i].textContent = x[0]; bs[i].onclick = x[1]; } });
}

// ---------- 檔案清單 ----------
let parentDir = null;
const emptyBox = (text) => `<div class="empty">${text}</div>`;
// 清單的一列：[縮圖] 文字 [動作…]
function item({ name, sub, tip, cls = '', onclick, thumb = null, file = null, actions = [], menu = null }) {
  const row = document.createElement('div'), b = document.createElement('button'), txt = document.createElement('span');
  row.className = ('item ' + cls).trim(); b.className = 'main'; txt.className = 'txt';
  const n = document.createElement('span'); n.className = 'n'; n.textContent = name;
  const s = document.createElement('small'); s.textContent = sub || ''; s.hidden = !sub;
  txt.append(n, s);
  if (thumb) b.append(thumb);
  b.append(txt); b.onclick = onclick;
  if (tip) tipOn(b, tip, false);
  if (file) { b.dataset.file = file; b.setAttribute('aria-current', !!cur && cur.file === file); }
  row.append(b, ...actions);
  if (menu && menu().length) { const m = actButton('more', t('更多'), null); m.setAttribute('aria-label', t('{name}的更多動作', { name })); row.append(m); withMenu(row, m, menu); }
  return Object.assign(row, { nameEl: n, subEl: s, textEl: txt });
}
const kidsNow = () => guard.kids && !guard.unlocked;
const fileMenu = (file, extra = []) => (kidsNow() ? extra : [
  ['reveal', t('開啟所在資料夾'), () => reveal(file)], ['copy', t('複製路徑'), () => copyPath(file)],
  ['edit', t('更正影片資料'), () => openMeta(file)], ...extra,
]);
// e 是伺服器給的資料夾標示；收藏清單沒有標示，就不提供上鎖
const dirMenu = (p, e) => (kidsNow() ? [] : [
  ['reveal', t('在檔案總管開啟'), () => reveal(p)], ['copy', t('複製路徑'), () => copyPath(p)],
  e && e.lock !== 'in' && (e.lock ? ['unlock', t('解除上鎖'), () => markFolder('guardFolder', p, false)] : ['lock', t('上鎖這個資料夾'), () => markFolder('guardFolder', p, true)]),
  e && e.kid !== 'in' && (e.kid ? ['kids', t('從兒童模式移除'), () => markFolder('guardKidsFolder', p, false)] : ['kids', t('兒童模式可以看'), () => markFolder('guardKidsFolder', p, true)]),
].filter(Boolean));

// ---------- 封面：只處理畫面上看得到的，一次一部 ----------
const metas = new Map();
let wanted = [], working = false, watcher = null;
function posterBox() { const d = document.createElement('span'); d.className = 'thumb'; d.innerHTML = icon('film'); return d; }
const epText = (m) => (m.type === 'tv' && m.episode != null ? t('第 {s} 季第 {e} 集', { s: m.season, e: m.episode }) : '');
function showMeta(row, m) {
  if (m.cover) {
    const img = document.createElement('img'); img.src = '/cover/' + m.cover; img.alt = ''; img.loading = 'lazy';
    row.querySelector('.thumb').replaceChildren(img);
  } else row.querySelector('.thumb').innerHTML = icon('film');
  const ok = m.state === 'ok';
  row.nameEl.textContent = ok ? m.title + (epText(m) ? '　' + epText(m) : m.year ? paren(m.year) : '') : row.plain.name;
  row.subEl.textContent = ok ? [row.plain.name, row.plain.sub].filter(Boolean).join('・') : row.plain.sub;
  if (row.showExtra) row.subEl.textContent = row.plain.sub;
}
async function watchMeta(rows) {
  if (watcher) watcher.disconnect();
  wanted = [];
  if (!rows.length) return;
  watcher = new IntersectionObserver((es) => {
    for (const e of es) {
      const r = e.target;
      if (!e.isIntersecting) wanted = wanted.filter((x) => x !== r);
      else if (!r.done && !wanted.includes(r)) wanted.push(r);
    }
    pump();
  }, { root: $('list'), rootMargin: '80px' });
  const mine = watcher;
  const { items } = await api('metaKnown', { files: rows.map((r) => r.file) }).catch(() => ({ items: [] }));
  if (mine !== watcher) return;
  items.forEach((m, i) => { if (m.state) { metas.set(m.file, m); showMeta(rows[i], m); if (m.state === 'ok') rows[i].done = true; } });
  rows.forEach((r) => mine.observe(r));
}
async function pump() {
  if (working) return;
  working = true;
  while (wanted.length) {
    const r = wanted.shift();
    r.done = true;
    try { const m = await api('metaFetch', { file: r.file }); metaChanged(m); } catch { /* 檔案已移走等，維持檔名 */ }
  }
  working = false;
}
function metaChanged(m) {
  metas.set(m.file, m);
  for (const r of $('list').querySelectorAll('.video')) if (r.file === m.file) showMeta(r, m);
  if (cur && cur.file === m.file) renderInfo();
}
function videoItem(file, name, sub, o = {}) {
  const row = item({ name, sub, tip: file, cls: 'video', thumb: posterBox(), file, onclick: () => openFile(file), menu: () => fileMenu(file, o.extra), actions: o.actions });
  row.file = file; row.plain = { name, sub }; row.showExtra = !!o.keepSub;
  return row;
}

// ---------- 歷史紀錄（只存在這台電腦的瀏覽器裡） ----------
const history_ = () => store.get('recent', []);
// 剩不到 5%（最多 3 分鐘，通常是片尾名單）就算看完，下次從頭播
const watched = (t, d) => t > d - Math.min(180, d * 0.05);
const inHistory = (key) => history_().some((r) => r.key === key);
const TABS = { files: 'tabf', fav: 'tabstar', history: 'tabh' };
let tab = 'files';
function showTab(t) {
  tab = t;
  showTabState();
  if (t === 'history') renderHistory();
  else if (t === 'fav') renderFavs();
  else browse(dirNow ?? store.get('dir', '')).then((ok) => { if (!ok && tab === 'files') browse(''); }); // 上次的資料夾不在了或已上鎖，就回首頁
}
function showTabState() {
  const t = tab;
  for (const k in TABS) $(TABS[k]).setAttribute('aria-selected', t === k);
  $('path').hidden = t !== 'files'; $('histbar').hidden = t !== 'history';
}
for (const k in TABS) $(TABS[k]).onclick = () => showTab(k);
$('tabs').onkeydown = (e) => {
  if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
  const ks = Object.keys(TABS), n = ks.length;
  e.stopPropagation(); showTab(ks[(ks.indexOf(tab) + (e.key === 'ArrowRight' ? 1 : n - 1)) % n]); $(TABS[tab]).focus();
};
function whenText(at) {
  if (!at) return '';
  const d = new Date(at), day = (x) => new Date(x).setHours(0, 0, 0, 0), n = Math.round((day(Date.now()) - day(d)) / 864e5);
  return n === 0 ? t('今天') : n === 1 ? t('昨天') : d.toLocaleDateString(I18N.lang, { month: I18N.lang === 'zh-TW' ? 'numeric' : 'short', day: 'numeric', ...(d.getFullYear() === new Date().getFullYear() ? {} : { year: 'numeric' }) });
}
function renderHistory() {
  const rs = history_(), list = $('list');
  $('histn').textContent = t('{n} 部影片', { n: rs.length });
  $('histclear').disabled = !rs.length;
  if (!rs.length) { watchMeta([]); list.innerHTML = emptyBox(t('還沒有看過影片。看過的會列在這裡，可以從上次的位置繼續。')); return; }
  const rows = rs.map((r, i) => {
    const at = store.get('pos.' + r.key, 0);
    const del = () => {
      forget([r]); renderHistory();
      const next = list.querySelectorAll('.danger'); (next[Math.min(i, next.length - 1)] || $('tabh')).focus();
    };
    const row = videoItem(r.file, r.name, [whenText(r.at), watched(at, r.duration) ? t('已看完') : t('看到 {at}／{all}', { at: fmt(at), all: fmt(r.duration) })].filter(Boolean).join(sep()), {
      keepSub: true, actions: [actButton('trash', t('從歷史紀錄刪除（不會刪除影片檔）'), del, 'danger')],
    });
    row.subEl.className = 'wrap';
    const p = document.createElement('span'); p.className = 'resume';
    const bar = document.createElement('i'); bar.style.width = Math.min(100, at / r.duration * 100) + '%';
    p.append(bar); row.textEl.append(p);
    return row;
  });
  list.replaceChildren(...rows);
  watchMeta(rows);
}
// 連同觀看位置與字幕選擇一起刪除
function forget(rs) {
  const files = new Set(rs.map((r) => r.file));
  shelf.recent = history_().filter((r) => !files.has(r.file));
  for (const r of rs) for (const k of ['pos.', 'subs.', 'audio.']) delete shelf[k + r.key];
  if (!shelf.recent.length) for (const k in shelf) if (k.startsWith('aseries.')) delete shelf[k];
  put({ forget: [...files] });
}
$('histclear').onclick = async () => {
  const rs = history_();
  if (await askBox(t('清除全部歷史紀錄？'), t('會刪除 {n} 部影片的觀看位置、字幕與聲音設定，無法復原。影片檔案不會被刪除。', { n: rs.length }), t('全部清除'))) { forget(rs); renderHistory(); }
};

// ---------- 收藏資料夾 ----------
const favs = () => store.get('favs', []);
const isFav = (p) => favs().some((f) => f.path === p);
function toggleFav(p) {
  if (isFav(p)) { shelf.favs = favs().filter((f) => f.path !== p); return put({ unfav: p }); }
  const fav = { path: p, name: p.split(/[\\/]/).filter(Boolean).pop() || p };
  shelf.favs = [...favs(), fav]; put({ fav });
}
function starState(b, p) {
  const on = isFav(p);
  b.setAttribute('aria-pressed', on);
  tipOn(b, on ? t('取消收藏') : t('收藏這個資料夾'));
}
function starButton(b, p, after) {
  b.innerHTML = icon('star');
  b.classList.add('star');
  starState(b, p);
  b.onclick = () => { toggleFav(p); starState(b, p); if (after) after(); };
  return b;
}
function renderFavs() {
  const fs = favs(), list = $('list');
  watchMeta([]);
  if (!fs.length) { list.innerHTML = emptyBox(t('還沒有收藏。在「資料夾」分頁按星號，就能把常用的影片資料夾放在這裡。')); return; }
  list.replaceChildren(...fs.map((f, i) => {
    const row = item({
      name: f.name, sub: '\u200e' + f.path, tip: f.path, cls: 'folder', menu: () => dirMenu(f.path),
      onclick: async () => {
        tab = 'files'; showTabState();
        if (!(await browse(f.path, true)) && tab === 'files') showTab('fav'); // 例如外接硬碟沒接上，收藏先留著
      },
      actions: [starButton(document.createElement('button'), f.path, () => {
        renderFavs();
        const next = list.querySelectorAll('.star'); (next[Math.min(i, next.length - 1)] || $('tabstar')).focus();
      })],
    });
    row.subEl.className = 'path_';
    return row;
  }));
}

// 成功回傳 true。ask：使用者自己點的，遇到上鎖就問 PIN 碼
let browsing = 0, dirNow = null;
async function browse(dir, ask = false) {
  const n = ++browsing;
  try {
    const r = await api('browse', { dir });
    if (tab !== 'files' || n !== browsing) return true;
    dirNow = r.dir;
    store.set('dir', r.private ? '' : r.dir); // 上鎖的路徑不留在瀏覽器裡
    parentDir = r.parent;
    $('up').disabled = r.parent === null;
    // 路徑用 rtl 讓開頭省略，前面加上 LRM 避免斜線跑位
    $('dir').textContent = '\u200e' + (r.dir || t('這台電腦'));
    tipOn($('dir'), r.dir, false);
    const list = $('list');
    $('home').hidden = !r.dir; $('up').hidden = !r.dir; $('favdir').hidden = !r.dir; $('dirmore').hidden = !r.dir || kidsNow();
    if (r.dir) withMenu($('path'), $('dirmore'), () => dirMenu(r.dir, r));
    else $('path').oncontextmenu = null;
    if (r.dir) starButton($('favdir'), r.dir, () => { for (const s of list.querySelectorAll('.star')) starState(s, s.dataset.path); });
    const rows = r.entries.map((e) => {
      if (!e.dir) return videoItem(e.path, e.name, e.size ? (e.size > 1e9 ? (e.size / 1e9).toFixed(1) + ' GB' : Math.max(1, Math.round(e.size / 1e6)) + ' MB') : '');
      const s = document.createElement('button'); s.dataset.path = e.path;
      const ic = document.createElement('span'); ic.innerHTML = icon(e.locked ? 'lock' : e.lock ? 'unlock' : 'folder'); ic.style.cssText = 'color:var(--dim);display:grid';
      if (e.locked) return item({ name: e.name, sub: t('已上鎖'), cls: 'folder', thumb: ic, onclick: () => browse(e.path, true) });
      return item({ name: e.name, sub: [e.lock && t('鎖定後需要 PIN 碼'), e.kid === 'self' && t('兒童模式可以看')].filter(Boolean).join(sep()), cls: 'folder', thumb: ic, onclick: () => browse(e.path, true), actions: [starButton(s, e.path)], menu: () => dirMenu(e.path, e) });
    });
    list.replaceChildren(...rows);
    watchMeta(rows.filter((x) => x.file));
    if (!r.entries.length) list.innerHTML = emptyBox(t('這個資料夾沒有影片'));
    list.scrollTop = 0;
    return true;
  } catch (e) {
    if (e.locked) return ask && (await askPin()) ? browse(dir) : null;
    toast(dir ? `${e.message}：${dir}` : e.message); return false;
  }
}
$('up').onclick = () => browse(parentDir);
$('home').onclick = () => browse('');

// ---------- 開啟影片 ----------
async function openFile(file, adopt) {
  toast('');
  const g = ++gen;
  savePos();
  const wasCasting = casting();
  stopLocal();
  cur = null; source = null;
  $('info').hidden = $('reveal').hidden = true;
  if (!adopt) cover(t('讀取影片資訊…'));
  try {
    const info = await api('open', { file });
    if (g !== gen) return;
    cur = info;
    const recent = { file, name: info.name, key: info.key, duration: info.duration || 1, at: Date.now() };
    shelf.recent = [recent, ...history_().filter((r) => r.file !== file)].slice(0, 200);
    put({ recent });
    if (tab === 'history') renderHistory();
    for (const b of $('list').querySelectorAll('[data-file]')) b.setAttribute('aria-current', b.dataset.file === file);
    $('title').textContent = info.name; tipOn($('title'), info.path || file, false);
    $('reveal').hidden = kidsNow();
    renderInfo();
    api('metaFetch', { file }).then(metaChanged).catch(() => {});
    document.title = info.name + BAR + NAME;
    $('seek').max = info.duration || 1;
    $('seek').disabled = $('play').disabled = false;
    slots.forEach((s) => Object.assign(s, { id: '', enc: 'auto', offset: 0, cues: [], burn: false }));
    const saved = store.get('subs.' + info.key, null);
    const has = (id) => info.subs.some((x) => x.id === id && !x.disabled);
    if (saved) saved.forEach((x, i) => { if (!x.id || has(x.id)) Object.assign(slots[i], x); });
    else { const m = info.subs.find((x) => x.match) || (info.subs.filter((x) => x.id.startsWith('file:')).length === 1 && info.subs[0]); if (m) slots[0].id = m.id; }
    if (adopt) Object.assign(slots[0], adopt.subs[0]), Object.assign(slots[1], adopt.subs[1]);
    slots.forEach(renderSlot);
    $('d1').open = !!slots[1].id;
    await Promise.all(slots.map(loadCues));
    if (g !== gen) return;
    await setupAudio(info, adopt);
    if (g !== gen) return;
    if (adopt) { source = adopt.source; showCasting(); return; }
    const pos = store.get('pos.' + info.key, 0);
    const noSubs = !saved && !info.subs.some((x) => !x.disabled && (x.match || x.id.startsWith('embed:')));
    await start(pos > 10 && !watched(pos, info.duration) ? pos : 0, wasCasting);
    if (noSubs && !slots[0].id) autoSub(info);
  } catch (e) {
    if (g !== gen) return;
    cur = null;
    if (!e.locked) return cover(t('無法開啟影片'), e.message);
    startCover();
    if (await askPin()) { showTab(tab); return openFile(file, adopt); }
  }
}
// 還沒選影片時的畫面
function startCover() { cover(t('三個步驟，在電視上看電影')); $('steps').hidden = false; }

// ---------- 準備來源並播放 ----------
async function prepare(target, g, force) {
  const burn = slots[0].burn && slots[0].id ? { id: slots[0].id, enc: slots[0].enc, offset: slots[0].offset } : null;
  const localHevc = !!v.canPlayType('video/mp4; codecs="hvc1.1.6.L120.B0"');
  let r = await api('prepare', { file: cur.file, audio, hevc: target === 'cast' ? $('hevc').checked : localHevc, force: force || $('force').checked, burn });
  if (r.mode === 'remux') {
    const why = r.why, id = r.job;
    let skip = false;
    for (;;) {
      const j = await api('job', { id });
      if (g !== gen) return null;
      if (j.done) { r = { ...j, why }; break; }
      cover(switching ? t('正在換成{name}', switching) : t('正在準備影片'), t('{why}，畫質不變，只需做一次。', { why }), {
        progress: j.progress, action: [t('不等了，直接轉碼播放'), () => { skip = true; }],
        action2: switching && [t('取消，回到原本的聲音'), () => { const s = switching; api('cancel', { id }).catch(() => {}); audio = s.from; showAudio(); rememberAudio(); start(s.at, undefined, { paused: s.paused }); }],
      });
      await new Promise((ok) => setTimeout(ok, 400));
      if (skip) { await api('cancel', { id }); return prepare(target, g, true); }
    }
  }
  r.forced = !!force;
  return r;
}
let loading = null;   // 準備期間記住要從哪裡、以什麼狀態繼續
let switching = null; // 正在換音軌：{ from, name, at, paused }
async function start(at, onTv, { force = false, paused = false, change = null } = {}) {
  if (!cur) return;
  loading = { at, paused }; switching = change;
  const g = ++gen;
  onTv = onTv ?? casting();
  stopLocal();
  if (casting()) { castTime = at; }
  cover(change ? t('正在換成{name}', change) + '…' : onTv ? t('正在送到電視…') : t('載入中…'));
  try {
    const s = await prepare(onTv ? 'cast' : 'local', g, force);
    if (!s || g !== gen) return;
    source = s;
    $('how').textContent = t('目前：') + { direct: t('原檔直接播放'), remux: t('換成 MP4 容器，畫質不變'), hls: t('即時轉碼') }[s.mode] + (s.why ? paren(s.why) : '');
    if (onTv && casting()) await castLoad(at, g, paused); else await playLocal(at, g, paused);
    if (g === gen) loading = switching = null;
  } catch (e) { if (g === gen) cover(t('無法播放'), e.message, { action: [t('再試一次'), () => start(at)] }); }
}
function stopLocal() {
  if (hls) { hls.destroy(); hls = null; }
  v.pause(); v.removeAttribute('src'); v.load();
}
async function playLocal(at, g, paused) {
  const url = `/m/${source.token}/${source.name}`;
  if (source.mode === 'hls') {
    hls = new Hls({ startPosition: at, maxBufferLength: 40, fragLoadPolicy: { default: { maxTimeToFirstByteMs: 60000, maxLoadTimeMs: 90000, timeoutRetry: { maxNumRetry: 2, retryDelayMs: 0, maxRetryDelayMs: 0 }, errorRetry: { maxNumRetry: 2, retryDelayMs: 500, maxRetryDelayMs: 2000 } } } });
    hls.on(Hls.Events.ERROR, (_, d) => { if (d.fatal && g === gen) cover(t('播放中斷'), d.response && d.response.text || d.details, { action: [t('從這裡繼續'), () => start(now())] }); });
    hls.loadSource(url); hls.attachMedia(v);
  } else {
    v.src = url;
    v.addEventListener('loadedmetadata', () => { if (at) v.currentTime = at; }, { once: true });
  }
  lastLocal = at;
  cover('');
  if (!paused) v.play().catch((e) => { if (e.name === 'NotAllowedError') toast(t('按「播放」開始')); });
}
let lastLocal = 0;
v.addEventListener('error', () => {
  if (!v.getAttribute('src') || !source || source.mode === 'hls' || casting()) return;
  start(lastLocal, false, { force: true }); // 瀏覽器解不開原檔就改用轉碼
});
v.addEventListener('timeupdate', () => { if (v.currentTime > 0) lastLocal = v.currentTime; });

// ---------- 字幕 ----------
const ENCS = [['auto', t('自動判斷')], ['utf-8', 'UTF-8'], ['big5', t('繁體 Big5')], ['gb18030', t('簡體 GB18030')], ['euc-kr', t('韓文 EUC-KR')], ['shift_jis', t('日文 Shift_JIS')]];
function renderSlot(s) {
  const i = slots.indexOf(s), box = $('s' + i);
  const h = box.querySelector('h2');
  const el = document.createElement('div');
  const opt = (cur ? cur.subs : []).filter((x) => x.id);
  const sel = document.createElement('select');
  sel.setAttribute('aria-label', s.name);
  sel.append(new Option(t('不顯示'), ''), ...opt.map((x) => { const o = new Option(x.disabled ? x.label + ' ' + t('圖片字幕，不支援') : x.label, x.id); o.disabled = !!x.disabled; return o; }));
  sel.value = s.id;
  sel.onchange = async () => { Object.assign(s, { id: sel.value, enc: 'auto', offset: 0, burn: false }); renderSlot(s); await loadCues(s); changed(); };
  el.append(sel);
  if (s.id) {
    const o = document.createElement('div');
    o.className = 'field';
    o.innerHTML = `<span>${t('時間微調（秒，負數＝提前）')}</span><div class="step"><button data-tip="${t('提前 0.1 秒（G）')}" aria-label="${t('提前 0.1 秒')}">−</button><input inputmode="decimal" aria-label="${t('時間微調秒數')}"><button data-tip="${t('延後 0.1 秒（H）')}" aria-label="${t('延後 0.1 秒')}">+</button></div>`;
    const [minus, plus] = o.querySelectorAll('button'), inp = o.querySelector('input');
    const show = () => { inp.value = (s.offset > 0 ? '+' : '') + s.offset.toFixed(1); };
    const set = (x) => { s.offset = Math.round(x * 10) / 10; show(); changed(); };
    minus.onclick = () => set(s.offset - 0.1); plus.onclick = () => set(s.offset + 0.1);
    inp.onchange = () => { const n = parseFloat(inp.value); if (Number.isFinite(n)) set(n); else show(); };
    s.nudge = (d) => set(s.offset + d);
    show();
    const e = document.createElement('label');
    e.className = 'field';
    e.innerHTML = `<span>${t('文字編碼')}</span>`;
    const es = document.createElement('select');
    es.append(...ENCS.map(([k, n]) => new Option(n, k)));
    es.value = s.enc;
    es.onchange = async () => { s.enc = es.value; await loadCues(s); changed(); };
    e.append(es);
    s.encNote = es.options[0];
    const det = document.createElement('details');
    det.className = 'sub'; det.open = s.enc !== 'auto';
    det.innerHTML = `<summary>${t('字幕是亂碼？')}</summary>`;
    det.append(e);
    el.append(o, det);
    if (i === 0 && (opt.find((x) => x.id === s.id) || {}).ass) {
      const c = document.createElement('label');
      c.className = 'check';
      c.innerHTML = `<input type="checkbox"><span>${t('保留 ASS 特效與字型（需轉碼，大小與顏色依字幕檔）')}</span>`;
      c.firstChild.checked = s.burn;
      c.firstChild.onchange = (ev) => { s.burn = ev.target.checked; changed(true); };
      el.append(c);
    }
  }
  box.replaceChildren(h, el);
}
async function loadCues(s) {
  s.cues = [];
  if (!s.id || !cur) return;
  const id = s.id;
  if (id.startsWith('embed:')) toast(t('正在取出內嵌字幕，大檔案需要一點時間…'));
  try {
    const r = await api('cues', { file: cur.file, id, enc: s.enc });
    if (s.id !== id) return;
    s.cues = r.cues;
    if (s.enc === 'auto' && s.encNote) s.encNote.textContent = t('自動判斷') + paren(r.encoding);
    toast(r.cues.length ? '' : t('這個字幕檔裡讀不到任何字幕'));
  } catch (e) { if (s.id === id) toast(t('字幕讀取失敗：') + e.message); }
}
let changeTimer = 0;
function changed(burnToggled) {
  if (!cur) return;
  if (inHistory(cur.key) && !slots.some((s) => s.id.startsWith('up:'))) store.set('subs.' + cur.key, slots.map(({ id, enc, offset, burn }) => ({ id, enc, offset, burn })));
  clearTimeout(changeTimer);
  const reprep = burnToggled || slots[0].burn || (source && source.burned);
  if (source) source.burned = slots[0].burn;
  if (!reprep && !casting()) return; // 本機預覽即時生效
  const g = gen;
  changeTimer = setTimeout(() => {
    if (g !== gen || !source) return;
    const paused = casting() ? rp.isPaused : v.paused;
    if (reprep) start(now(), undefined, { paused }); else castLoad(now(), ++gen, paused).catch((e) => toast(e.message));
  }, 900);
}
const activeText = (s, t) => (s.id && !s.burn ? s.cues.filter((c) => c.s + s.offset <= t && t < c.e + s.offset).map((c) => c.t).join('\n') : '');
setInterval(() => {
  const t = casting() || !source ? '' : slots.map((s) => activeText(s, v.currentTime)).filter(Boolean).join('\n');
  if ($('subs').textContent !== t) $('subs').textContent = t;
}, 40);
// ---------- 影片資訊 ----------
function renderInfo() {
  const box = $('info');
  if (!cur) { box.hidden = true; return; }
  const m = metas.get(cur.file) || {}, ok = m.state === 'ok';
  const el = (tag, cls, text) => { const x = document.createElement(tag); if (cls) x.className = cls; if (text) x.textContent = text; return x; };
  const parts = [];
  if (m.cover) { const img = el('img', 'poster' + (ok && !m.cover.startsWith('t-') ? '' : ' still')); img.src = '/cover/' + m.cover; img.alt = ''; parts.push(img); }
  else { const d = el('span', 'poster still thumb'); d.innerHTML = icon('film'); d.style.width = '92px'; parts.push(d); }
  const head = el('div');
  head.append(el('h2', '', ok ? m.title : cur.name.replace(/\.[^.]+$/, '')));
  if (ok) {
    if (m.original && m.original !== m.title) head.append(el('p', 'm', m.original));
    if (epText(m)) head.append(el('p', 'm', epText(m) + (m.episodeTitle ? '　' + m.episodeTitle : '')));
  }
  head.append(el('p', 'm', [ok && m.year, fmt(cur.duration), ...(ok ? m.genres || [] : [])].filter(Boolean).join(sep())));
  const acts = el('div', 'acts');
  acts.append(actButton('edit', ok ? t('更正影片資料') : t('搜尋影片資料'), () => openMeta(cur.file)), actButton('reveal', t('開啟所在資料夾'), () => reveal(cur.file)), actButton('copy', t('複製路徑'), () => copyPath(cur.file)));
  parts.push(head, kidsNow() ? '' : acts);
  if (ok && m.overview) { const p = el('p', 'ov cut', m.overview); p.onclick = () => p.classList.toggle('cut'); parts.push(p); }
  box.replaceChildren(...parts);
  box.hidden = false;
}

// ---------- 對話框共用 ----------
const say = (id, text, kind = '') => { $(id).textContent = text; $(id).className = 'state ' + kind; };
function needKey(id, what, dlg) {
  const b = document.createElement('button'); b.textContent = t('前往設定');
  b.onclick = () => { $(dlg).close(); openSettings(); };
  say(id, t('還沒設定 {what} 的 API key，免費註冊後就能使用。', { what }) + ' '); $(id).append(b);
}
for (const [x, d] of [['setx', 'setdlg'], ['subx', 'subdlg'], ['metax', 'metadlg']]) $(x).onclick = () => $(d).close();

// ---------- 設定 ----------
let conf = null;
const loadConf = async () => (conf = await api('settings'));
function showConf() {
  $('oskey').value = ''; $('oskey').placeholder = conf.osKey ? t('已設定（{key}），輸入新的可更換', { key: conf.osKey }) : t('貼上 API key');
  $('tmkey').value = ''; $('tmkey').placeholder = conf.tmdbKey ? t('已設定（{key}），輸入新的可更換', { key: conf.tmdbKey }) : t('貼上 API key');
  $('osauto').checked = conf.osAuto; $('tmauto').checked = conf.tmdbAuto; $('thumbs').checked = conf.thumbs;
  showAudioConf();
  $('oslangs').replaceChildren(...[0, 1, 2].map((i) => {
    const s = document.createElement('select'); s.setAttribute('aria-label', t('第 {n} 順位語言', { n: i + 1 }));
    s.append(...(i ? [new Option(t('（無）'), '')] : []), ...Object.entries(conf.langs).map(([k, n]) => new Option(t(n), k)));
    s.value = conf.osLangs[i] || '';
    s.onchange = () => saveConf({ osLangs: [...$('oslangs').children].map((x) => x.value).filter(Boolean) }, 'osstate');
    return s;
  }));
}
function showAudioConf() {
  const name = (k) => (k === 'orig' ? t('原音') : AudioTracks.langName(k));
  $('aulangs').replaceChildren(...[0, 1, 2].map((i) => {
    const s = document.createElement('select'); s.setAttribute('aria-label', t('第 {n} 順位聲音語言', { n: i + 1 }));
    s.append(new Option(i ? t('（無）') : t('影片預設'), ''), ...conf.audioChoices.map((k) => new Option(name(k), k)));
    s.value = conf.audioLangs[i] || '';
    s.onchange = () => saveConf({ audioLangs: [...$('aulangs').children].map((x) => x.value).filter(Boolean) }, 'austate');
    return s;
  }));
}
async function saveConf(o, id) {
  try { conf = await api('setSettings', o); showConf(); return true; } catch (e) { say(id, e.message, 'bad'); return false; }
}
// 換語言：重新載入頁面，正在看的影片會從原處繼續
$('uilang').replaceChildren(new Option(t('依系統語言'), 'auto'), ...Object.entries(I18N.NAMES).map(([k, n]) => new Option(n, k)));
$('uilang').value = store.get('lang', 'auto');
$('uilang').onchange = () => {
  store.set('lang', $('uilang').value);
  savePos();
  try { if (cur && !casting()) sessionStorage.setItem('cp.reopen', cur.file); } catch { /* 略過 */ }
  location.reload();
};
async function openSettings() {
  try { await loadConf(); } catch (e) { return toast(e.message); }
  showConf(); say('austate', ''); say('osstate', ''); say('tmstate', '');
  $('setdlg').showModal();
}
$('setb').onclick = openSettings;
$('lockset').onclick = () => { $('setdlg').close(); openLock(); };
$('osauto').onchange = () => saveConf({ osAuto: $('osauto').checked }, 'osstate');
$('tmauto').onchange = () => saveConf({ tmdbAuto: $('tmauto').checked }, 'tmstate');
$('thumbs').onchange = () => saveConf({ thumbs: $('thumbs').checked }, 'tmstate');
for (const [form, input, state, key, name] of [['osform', 'oskey', 'osstate', 'osKey', 'OpenSubtitles'], ['tmform', 'tmkey', 'tmstate', 'tmdbKey', 'TMDB']]) {
  $(form).onsubmit = async (e) => {
    e.preventDefault();
    const k = $(input).value.trim();
    if (!k && !conf[key]) return say(state, t('請先貼上 API key'), 'bad');
    if (!k && !(await askBox(t('移除 {name} 的 API key？', { name }), t('移除後就不能再下載，已經下載的會保留。'), t('移除')))) return;
    say(state, t('測試中…'));
    if (await saveConf({ [key]: k }, state)) {
      say(state, k ? t('可以使用，已儲存') : t('已移除'), 'ok');
      if (key === 'tmdbKey' && k) { showTab(tab); if (cur) api('metaFetch', { file: cur.file }).then(metaChanged).catch(() => {}); }
    }
  };
}

// ---------- PIN 碼、上鎖、兒童模式 ----------
let guard = { rev: 0, pin: false, unlocked: true, kids: false };
async function loadShelf() { try { shelf = await api('shelf'); } catch { /* 伺服器結束中 */ } }
function showGuard() {
  $('lockb').hidden = !guard.pin;
  $('setb').hidden = kidsNow();
  setIcon($('lockb'), guard.unlocked ? 'unlock' : 'lock');
  tipOn($('lockb'), !guard.unlocked ? t('輸入 PIN 碼解鎖') : guard.kids ? t('回到兒童模式') : t('立即鎖定'));
  if (cur) $('reveal').hidden = kidsNow();
}
// 同一個變動會從 API 回應和伺服器通知各來一次，只處理先到的，後到的等它做完
let applying = Promise.resolve();
function applyGuard(g, render) {
  if (g.rev !== guard.rev) applying = guardChanged(g, render && !pinDone); // 正在輸入 PIN 碼時，由問的人決定接下來去哪裡
  return applying;
}
async function guardChanged(g, render) {
  const was = guard; guard = g;
  showGuard();
  if (was.unlocked && !g.unlocked) {
    metas.clear();
    for (const d of document.querySelectorAll('dialog[open]')) if (d.id !== 'pindlg') d.close();
    if ($('menu').matches(':popover-open')) $('menu').hidePopover();
    if (cur && cur.private) {
      savePos(); gen++;
      if (casting()) cast.framework.CastContext.getInstance().endCurrentSession(true);
      stopLocal(); cur = null; source = null; loading = switching = null;
      slots.forEach((s) => { Object.assign(s, { id: '', cues: [], burn: false }); renderSlot(s); });
      $('title').textContent = ''; $('title').dataset.tip = ''; document.title = NAME; toast('');
      $('info').hidden = $('reveal').hidden = $('track').hidden = $('audiosec').hidden = true;
      setIcon($('play'), 'play'); $('seek').disabled = $('play').disabled = true; $('seek').value = 0; $('time').textContent = '0:00 / 0:00';
      startCover();
    }
  }
  await loadShelf();
  if (cur) renderInfo();
  if ($('lockdlg').open) showLock();
  if (render) showTab(tab);
}
// 一個對話框處理四種情況：解鎖、建立、變更、移除
let pinDone = null;
function pinBox(kind) {
  const f = $('pinform'), all = { old: $('pinold'), pin: $('pinnew'), again: $('pinagain') };
  const use = { unlock: ['old'], create: ['pin', 'again'], change: ['old', 'pin', 'again'], remove: ['old'] }[kind];
  if (pinDone) pinDone(false);
  $('pint').textContent = { unlock: t('輸入 PIN 碼'), create: t('建立 PIN 碼'), change: t('變更 PIN 碼'), remove: t('移除 PIN 碼') }[kind];
  $('pinp').textContent = { unlock: '', create: t('4 到 12 個數字。用來解鎖資料夾，以及離開兒童模式。'), change: '', remove: t('所有上鎖的資料夾都會解除，兒童模式也會關閉。') }[kind];
  $('piny').textContent = { unlock: t('解鎖'), create: t('建立'), change: t('變更'), remove: t('移除') }[kind];
  for (const k in all) { all[k].value = ''; all[k].parentElement.hidden = !use.includes(k); }
  $('pinforgot').hidden = kind === 'create';
  say('pinstate', '');
  if (!$('pindlg').open) $('pindlg').showModal();
  all[use[0]].focus();
  return new Promise((done) => {
    const end = (ok) => { pinDone = null; if ($('pindlg').open) $('pindlg').close(); for (const k in all) all[k].value = ''; done(ok); };
    pinDone = end;
    $('pinn').onclick = () => end(false); $('pindlg').oncancel = () => end(false);
    f.onsubmit = async (e) => {
      e.preventDefault();
      if (use.includes('pin') && all.pin.value !== all.again.value) return say('pinstate', t('兩次輸入的 PIN 碼不一樣'), 'bad');
      $('piny').disabled = true;
      try {
        const call = { unlock: 'guardUnlock', create: 'guardCreate', change: 'guardChange', remove: 'guardRemove' }[kind];
        const g = await api(call, kind === 'unlock' ? { pin: all.old.value } : { old: all.old.value, pin: all.pin.value });
        await applyGuard(g, false);
        end(true);
      } catch (x) { say('pinstate', x.message, 'bad'); all[use[0]].select(); } finally { $('piny').disabled = false; }
    };
  });
}
const askPin = async () => guard.unlocked || pinBox('unlock');
$('lockb').onclick = async () => {
  if (!guard.unlocked) { if (await askPin()) showTab(tab); return; }
  lockNow('guardLock');
};
// 鎖上會停掉正在播放的上鎖影片，先問過
async function lockNow(name, data) {
  let stop = cur && cur.private;
  if (cur && !stop && name === 'guardKids') stop = !(await api('guardWouldHide', { file: cur.file }).catch(() => ({}))).ok;
  if (stop && !(await askBox(t('停止播放並鎖定？'), t('正在播放的影片鎖定後就不能看了。'), t('停止並鎖定')))) return false;
  if (stop) cur.private = true;
  try { await applyGuard(await api(name, data), true); return true; } catch (e) { toast(e.message); return false; }
}
async function markFolder(name, p, on) {
  const first = !guard.pin;
  if (first ? !(await pinBox('create')) : !(await askPin())) return;
  try {
    const g = await api(name, { path: p, on });
    if (cur) cur.private = (await api('open', { file: cur.file })).private;
    await applyGuard(g, true);
    if (name === 'guardFolder') toast(on ? t('已設定上鎖。現在是解鎖狀態，按左下角的鎖頭或關閉播放器後就會鎖定。') : t('已解除上鎖'));
    else toast(on ? t('已加入。到「設定」的「上鎖與兒童模式」開啟兒童模式。') : t('已從兒童模式移除'));
  } catch (e) { toast(e.message); }
}
function folderRows(id, list, name, empty) {
  $(id).replaceChildren(...(list || []).map((p) => {
    const row = document.createElement('div'), n = document.createElement('span'); row.className = 'res'; n.className = 'b'; n.textContent = p;
    row.append(n, actButton('x', t('移除 {path}', { path: p }), async () => { try { await applyGuard(await api(name, { path: p, on: false }), true); } catch (e) { say('lockstate', e.message, 'bad'); } }));
    return row;
  }));
  if (!(list || []).length) { const e = document.createElement('p'); e.className = 'note'; e.textContent = empty; $(id).append(e); }
}
function showLock() {
  $('lockoff').hidden = guard.pin; $('lockon').hidden = !guard.pin;
  folderRows('locklist', guard.locks, 'guardFolder', t('還沒有。在資料夾按右鍵或「更多」，選「上鎖這個資料夾」。'));
  folderRows('kidslist', guard.dirs, 'guardKidsFolder', t('還沒有。在資料夾按右鍵或「更多」，選「兒童模式可以看」。'));
  $('lockhide').checked = !!guard.hide;
  $('lockidle').replaceChildren(...(guard.idles || []).map((n) => new Option(n ? t('閒置 {n} 分鐘後', { n }) : t('關閉播放器時'), n)));
  $('lockidle').value = guard.idle;
  $('kidsgo').textContent = guard.kids ? t('關閉兒童模式') : t('開啟兒童模式');
  $('kidsgo').disabled = !guard.kids && !(guard.dirs || []).length;
}
async function openLock() {
  if (!(await askPin())) return;
  showTab(tab); say('lockstate', ''); showLock(); $('lockdlg').showModal();
}
const saveLock = async (o) => { try { await applyGuard(await api('guardConfig', o), false); } catch (e) { say('lockstate', e.message, 'bad'); } };
$('lockhide').onchange = () => saveLock({ hide: $('lockhide').checked });
$('lockidle').onchange = () => saveLock({ idle: +$('lockidle').value });
$('lockmake').onclick = async () => { if (await pinBox('create')) showLock(); };
$('lockchange').onclick = async () => { if (await pinBox('change')) say('lockstate', t('已變更 PIN 碼'), 'ok'); };
$('lockremove').onclick = async () => { if (await pinBox('remove')) { showLock(); showTab(tab); } };
$('lockx').onclick = () => $('lockdlg').close();
$('kidsgo').onclick = () => (guard.kids ? api('guardKids', { on: false }).then((g) => applyGuard(g, true), (e) => say('lockstate', e.message, 'bad')) : lockNow('guardKids', { on: true }));
// 有在操作或播放就不算閒置
let touched = 0;
function touch() { if (guard.pin && guard.unlocked && guard.idle && Date.now() - touched > 15000) { touched = Date.now(); api('guardTouch').catch(() => {}); } }
for (const ev of ['pointerdown', 'pointermove', 'keydown', 'wheel']) addEventListener(ev, touch, { capture: true, passive: true });
setInterval(() => { if (cur && (casting() || !v.paused)) touch(); }, 5000);

// ---------- 下載字幕 ----------
async function useSub(r, slot) {
  if (!cur.subs.some((x) => x.id === r.sub.id)) cur.subs.unshift(r.sub);
  Object.assign(slot, { id: r.sub.id, enc: 'auto', offset: 0, burn: false });
  if (slot === slots[1]) $('d1').open = true;
  slots.forEach(renderSlot);
  await loadCues(slot);
  changed();
}
async function autoSub(info) {
  try {
    const r = await api('subsAuto', { file: info.file });
    if (!r.found || cur !== info || slots[0].id) return;
    await useSub(r, slots[0]);
    toast([t('已自動下載{lang}字幕', { lang: t(r.lang) }), !r.exact && t('如果時間對不上，可以按「搜尋字幕」換一份。'), r.elsewhere && t('影片資料夾不能寫入，字幕存在程式的資料夾。')].filter(Boolean).join('\n'));
  } catch (e) { if (cur === info) toast(t('自動下載字幕失敗：') + e.message); }
}
let subGen = 0;
async function findSubs(query) {
  const g = ++subGen, file = cur.file;
  say('substate', t('搜尋中…')); $('sublist').replaceChildren();
  try {
    const r = await api('subsSearch', { file, query, lang: $('sublang').value || undefined });
    if (g !== subGen) return;
    if (query === undefined) $('subq').value = r.query;
    say('substate', r.list.length ? t('找到 {n} 份，最符合的排在前面', { n: r.list.length }) : t('找不到字幕。試試原文片名，或換一種語言'));
    $('sublist').replaceChildren(...r.list.map((s) => {
      const row = document.createElement('div'); row.className = 'res';
      const b = document.createElement('div'); b.className = 'b';
      const head = document.createElement('b'); head.textContent = s.release || s.title;
      const m = document.createElement('small');
      const tag = (text, hit) => { const x = document.createElement('span'); x.className = 'tag' + (hit ? ' hit' : ''); x.textContent = text; return x; };
      m.append(tag(conf.langs[s.lang] ? t(conf.langs[s.lang]) : s.lang));
      if (s.hash) m.append(tag(t('與影片檔完全相符'), true));
      if (s.machine) m.append(tag(t('機器翻譯')));
      if (s.hearing) m.append(tag(t('聽障字幕')));
      if (s.parts > 1) m.append(tag(t('分成 {n} 段', { n: s.parts })));
      m.append([s.title && s.title + (s.year ? paren(s.year) : ''), s.episode ? `S${s.season}E${s.episode}` : '', t('下載 {n} 次', { n: s.downloads.toLocaleString() })].filter(Boolean).join(sep()));
      b.append(head, m);
      const get = async (slot) => {
        const my = cur;
        for (const x of $('sublist').querySelectorAll('button')) x.disabled = true;
        say('substate', t('下載中…'));
        try {
          const d = await api('subsDownload', { file, fileId: s.fileId, lang: s.lang });
          if (cur !== my) return;
          await useSub(d, slot);
          say('substate', [t('已套用到{slot}：{file}', { slot: slot.name, file: d.sub.label }), d.elsewhere && t('影片資料夾不能寫入，字幕存在程式的資料夾。'), d.remaining !== null && t('今天還能下載 {n} 份。', { n: d.remaining })].filter(Boolean).join('\n'), 'ok');
        } catch (e) { say('substate', e.message, 'bad'); }
        for (const x of $('sublist').querySelectorAll('button')) x.disabled = false;
      };
      const one = document.createElement('button'); one.innerHTML = icon('download'); one.append(t('主字幕')); tipOn(one, t('下載並設為主字幕')); one.onclick = () => get(slots[0]);
      const two = document.createElement('button'); two.innerHTML = icon('download'); two.append(t('第二字幕')); tipOn(two, t('下載並設為第二字幕')); two.onclick = () => get(slots[1]);
      row.append(b, one, two);
      return row;
    }));
  } catch (e) { if (g === subGen) say('substate', e.message, 'bad'); }
}
$('subfind').onclick = async () => {
  if (!cur) return toast(t('請先選一部影片'));
  try { await loadConf(); } catch (e) { return toast(e.message); }
  $('sublang').replaceChildren(new Option(t('依設定的語言'), ''), ...Object.entries(conf.langs).map(([k, n]) => new Option(t(n), k)));
  $('subq').value = ''; $('sublist').replaceChildren();
  $('subdlg').showModal();
  if (conf.osKey) findSubs(); else needKey('substate', 'OpenSubtitles', 'subdlg');
};
$('subform').onsubmit = (e) => { e.preventDefault(); if (conf.osKey) findSubs($('subq').value.trim() || undefined); };
$('sublang').onchange = () => $('subform').requestSubmit();

// ---------- 更正影片資料 ----------
let metaFile = null, metaGen = 0;
async function openMeta(file) {
  metaFile = file;
  try {
    await loadConf();
    const p = await api('metaGuess', { file });
    $('metaq').value = p.title; $('metatype').value = p.tv ? 'tv' : 'movie';
  } catch (e) { return toast(e.message); }
  $('metalist').replaceChildren(); say('metastate', '');
  $('metaclear').hidden = (metas.get(file) || {}).state !== 'ok';
  $('metadlg').showModal();
  if (!conf.tmdbKey) needKey('metastate', 'TMDB', 'metadlg'); else if ($('metaq').value) findMeta();
}
async function findMeta() {
  const g = ++metaGen, file = metaFile, q = $('metaq').value.trim();
  if (!q) return;
  say('metastate', t('搜尋中…')); $('metalist').replaceChildren();
  try {
    const { list } = await api('metaSearch', { query: q, type: $('metatype').value });
    if (g !== metaGen) return;
    say('metastate', list.length ? '' : t('找不到。試試原文片名，或切換電影／影集'));
    $('metalist').replaceChildren(...list.map((x) => {
      const row = document.createElement('div'); row.className = 'res';
      const th = posterBox(); if (x.poster) { const i = document.createElement('img'); i.src = x.poster; i.alt = ''; i.referrerPolicy = 'no-referrer'; th.replaceChildren(i); }
      const b = document.createElement('div'); b.className = 'b';
      const head = document.createElement('b'); head.textContent = x.title + (x.year ? paren(x.year) : '');
      const m = document.createElement('small'); m.textContent = x.original !== x.title ? x.original : '';
      b.append(head, m);
      const use = document.createElement('button'); use.textContent = t('就是這部');
      use.onclick = async () => {
        say('metastate', t('下載資料中…'));
        try { metaChanged(await api('metaSet', { file, type: x.type, id: x.id })); $('metadlg').close(); } catch (e) { say('metastate', e.message, 'bad'); }
      };
      row.append(th, b, use);
      return row;
    }));
  } catch (e) { if (g === metaGen) say('metastate', e.message, 'bad'); }
}
$('metaform').onsubmit = (e) => { e.preventDefault(); if (conf.tmdbKey) findMeta(); };
$('metatype').onchange = () => $('metaform').requestSubmit();
$('metaclear').onclick = async () => { try { metaChanged(await api('metaClear', { file: metaFile })); $('metadlg').close(); } catch (e) { say('metastate', e.message, 'bad'); } };

$('addsub').onclick = () => { if (cur) $('subfile').click(); else toast(t('請先選一部影片')); };
$('subfile').onchange = (e) => { const f = e.target.files[0]; e.target.value = ''; if (f) addSub(f); };
async function addSub(f) {
  if (!cur) return toast(t('請先選一部影片'));
  const g = cur;
  try {
    const data = await new Promise((ok, no) => { const r = new FileReader(); r.onload = () => ok(r.result.split(',')[1] || ''); r.onerror = () => no(new Error(t('讀不到這個檔案'))); r.readAsDataURL(f); });
    const s = await api('upload', { name: f.name, data });
    if (cur !== g) return;
    cur.subs.unshift(s);
    // 換掉主字幕；已打開第二字幕區而且還空著時才放那裡
    const slot = slots[0].id && $('d1').open && !slots[1].id ? slots[1] : slots[0];
    Object.assign(slot, { id: s.id, enc: 'auto', offset: 0, burn: false });
    slots.forEach(renderSlot);
    await loadCues(slot);
    changed();
  } catch (err) { toast(err.message); }
}
let dragOut = 0;
addEventListener('dragover', (e) => { e.preventDefault(); document.body.classList.add('drop'); clearTimeout(dragOut); dragOut = setTimeout(() => document.body.classList.remove('drop'), 200); });
addEventListener('drop', (e) => {
  e.preventDefault();
  const f = e.dataTransfer.files[0];
  if (!f) return;
  if (/\.(srt|ass|ssa|vtt)$/i.test(f.name)) addSub(f); else toast(t('只能拖入字幕檔。影片請從左邊清單選，或在檔案總管對影片按右鍵 →「用沙發放映室播放」。'));
});

// ---------- 外觀 ----------
const style = store.get('style', { size: 1, color: '#FFFFFF' });
const COLORS = [['#FFFFFF', t('白')], ['#FFE45C', t('黃')], ['#9BE7FF', t('淺藍')], ['#A8F0A0', t('淺綠')], ['#C8C8C8', t('灰')]];
$('colors').append(...COLORS.map(([c, n]) => { const b = document.createElement('button'); b.style.background = c; tipOn(b, n); b.dataset.c = c; b.onclick = () => { style.color = c; applyStyle(); }; return b; }));
$('size').oninput = () => { style.size = +$('size').value; applyStyle(); };
let styleTimer = 0;
function applyStyle() {
  store.set('style', style);
  $('size').value = style.size; $('sizev').textContent = Math.round(style.size * 100) + '%';
  document.documentElement.style.setProperty('--sub-size', style.size);
  document.documentElement.style.setProperty('--sub-color', style.color);
  for (const b of $('colors').children) b.setAttribute('aria-pressed', b.dataset.c === style.color);
  clearTimeout(styleTimer);
  styleTimer = setTimeout(() => {
    const m = casting() && castSession().getMediaSession();
    if (m && m.activeTrackIds && m.activeTrackIds.length) m.editTracksInfo(new chrome.cast.media.EditTracksInfoRequest(m.activeTrackIds, castStyle()), () => {}, () => toast(t('電視沒有套用字幕外觀')));
  }, 250);
}

// ---------- Chromecast ----------
let rp = null, rc = null, castTime = 0, castReady = false;
const castSession = () => cast.framework.CastContext.getInstance().getCurrentSession();
const casting = () => !!(rp && rp.isConnected);
window.__onGCastApiAvailable = (ok) => {
  if (!ok) return;
  castReady = true;
  const F = cast.framework, ctx = F.CastContext.getInstance();
  ctx.setOptions({ receiverApplicationId: chrome.cast.media.DEFAULT_MEDIA_RECEIVER_APP_ID, autoJoinPolicy: chrome.cast.AutoJoinPolicy.ORIGIN_SCOPED });
  rp = new F.RemotePlayer(); rc = new F.RemotePlayerController(rp);
  const E = F.RemotePlayerEventType;
  rc.addEventListener(E.CURRENT_TIME_CHANGED, () => { if (rp.isMediaLoaded && rp.currentTime > 0) castTime = rp.currentTime; });
  rc.addEventListener(E.VOLUME_LEVEL_CHANGED, () => showVolume(rp.volumeLevel));
  rc.addEventListener(E.PLAYER_STATE_CHANGED, () => {
    const m = casting() && castSession() && castSession().getMediaSession();
    if (m && m.playerState === 'IDLE' && m.idleReason === 'ERROR' && source && m.media && m.media.contentId.includes(source.token)) castFailed(gen);
  });
  ctx.addEventListener(F.CastContextEventType.SESSION_STATE_CHANGED, (e) => {
    const S = F.SessionState;
    if (e.sessionState === S.SESSION_STARTED) { castButton(); if (cur) start(lastLocal, true); }
    else if (e.sessionState === S.SESSION_RESUMED) {
      castButton();
      const m = e.session.getMediaSession(), d = m && m.media && m.media.customData;
      if (d && d.file && !cur) openFile(d.file, d); else if (cur && !m) start(lastLocal, true);
    } else if (e.sessionState === S.SESSION_ENDED) {
      if (ended) return;
      castButton();
      if (cur && source) { lastLocal = castTime; savePos(castTime); start(castTime, false, { paused: true }); }
    }
  });
};
function castButton() {
  const on = casting();
  tipOn($('cast'), on ? t('停止投影') : t('投影到電視'));
  setIcon($('cast'), on ? 'casting' : 'cast');
  $('cast').classList.toggle('on', on);
}
$('cast').onclick = async () => {
  if (!castReady) return toast(t('無法使用投影。請確認用的是 Chrome 或 Edge，而且電腦有連上網路（投影元件由 Google 提供），然後重新整理。'));
  if (casting()) return cast.framework.CastContext.getInstance().endCurrentSession(true);
  toast('');
  try { await cast.framework.CastContext.getInstance().requestSession(); }
  catch (e) { if (e !== 'cancel') toast(t('沒有連上電視。請確認電腦和電視在同一個 Wi-Fi 或區網。')); }
};
const host = () => `http://${$('lan').value}:${server.port}`;
function castStyle() {
  const M = chrome.cast.media, s = new M.TextTrackStyle();
  s.foregroundColor = style.color + 'FF';
  s.backgroundColor = '#00000000';
  s.edgeType = M.TextTrackEdgeType.OUTLINE; s.edgeColor = '#000000FF';
  s.fontScale = style.size; s.fontGenericFamily = M.TextTrackFontGenericFamily.SANS_SERIF;
  return s;
}
function showCasting() { cover(t('正在電視上播放'), castSession() ? castSession().getCastDevice().friendlyName : '', { cast: true }); }
async function castLoad(at, g, paused) {
  const M = chrome.cast.media;
  const mi = new M.MediaInfo(`${host()}/m/${source.token}/${source.name}`, source.type);
  mi.streamType = M.StreamType.BUFFERED;
  mi.duration = cur.duration;
  mi.metadata = new M.GenericMediaMetadata();
  const info = metas.get(cur.file);
  mi.metadata.title = info && info.state === 'ok' ? info.title : cur.name.replace(/\.[^.]+$/, '');
  if (info && info.state === 'ok') mi.metadata.subtitle = [epText(info), info.episodeTitle || info.year].filter(Boolean).join('　');
  const art = await api('castCover', { file: cur.file }).catch(() => ({}));
  if (g !== gen) return;
  if (art.token && chrome.cast.Image) mi.metadata.images = [new chrome.cast.Image(`${host()}/m/${art.token}/${art.name}`)];
  if (source.mode === 'hls') { mi.hlsSegmentFormat = M.HlsSegmentFormat.TS; mi.hlsVideoSegmentFormat = M.HlsVideoSegmentFormat.MPEG2_TS; }
  const pick = (s) => (s.id && !s.burn ? { id: s.id, enc: s.enc, offset: s.offset } : null);
  const [primary, secondary] = slots.map(pick);
  const active = [];
  if (primary || secondary) {
    const file = await api('vtt', { file: cur.file, primary, secondary });
    if (g !== gen) return;
    const tr = new M.Track(1, M.TrackType.TEXT);
    tr.trackContentId = `${host()}/m/${file.token}/${file.name}`; tr.trackContentType = 'text/vtt';
    tr.subtype = M.TextTrackType.SUBTITLES; tr.name = t('字幕'); tr.language = I18N.lang;
    mi.tracks = [tr]; active.push(1);
  }
  mi.textTrackStyle = castStyle();
  mi.customData = { file: cur.file, source, audio, subs: slots.map(({ id, enc, offset, burn }) => ({ id, enc, offset, burn })) };
  const rq = new M.LoadRequest(mi);
  rq.currentTime = at; rq.autoplay = !paused; rq.activeTrackIds = active;
  castTime = at;
  let err;
  try { err = await castSession().loadMedia(rq); } catch (e) { err = e || 'unknown'; }
  if (g !== gen) return;
  if (err) return castFailed(g);
  showCasting();
}
async function castFailed(g) {
  if (g !== gen) return;
  const { hits } = await api('reach', { token: source.token }).catch(() => ({ hits: 0 }));
  if (g !== gen) return;
  if (hits && source.mode !== 'hls') { toast(t('電視不支援這個檔案的格式，改用即時轉碼。')); return start(castTime, true, { force: true }); }
  if (hits) return cover(t('電視無法播放這部影片'), t('電視讀得到影片，但解碼失敗。'), { action: [t('再試一次'), () => start(castTime, true)] });
  cover(t('電視連不到這台電腦'), t('請依序檢查：\n1. 電腦與電視連到同一個 Wi-Fi 或分享器，VPN 先關閉\n2. 重新執行安裝程式，修復防火牆設定\n3. 到「進階設定」換一個網路位址'), { action: [t('再試一次'), () => start(castTime, true)] });
}

// ---------- 控制列 ----------
const now = () => (casting() ? castTime : (v.currentTime || lastLocal));
function toggle() {
  if (!cur) return;
  if (casting()) { if (rp.isMediaLoaded) rc.playOrPause(); else start(castTime, true); }
  else if (v.paused) { toast(''); v.play().catch(() => {}); } else v.pause();
}
function seekTo(t) {
  if (!cur) return;
  t = Math.min(Math.max(0, t), Math.max(0, cur.duration - 0.5));
  if (casting()) { castTime = t; rp.currentTime = t; rc.seek(); } else { lastLocal = t; v.currentTime = t; }
}
$('play').onclick = toggle; v.onclick = toggle;
$('back').onclick = () => seekTo(now() - 10); $('fwd').onclick = () => seekTo(now() + 10);
$('seek').oninput = () => { seeking = true; $('time').textContent = `${fmt(+$('seek').value)} / ${fmt(cur && cur.duration)}`; };
$('seek').onchange = () => { seeking = false; seekTo(+$('seek').value); $('seek').blur(); };
let muted = false, before = 1;
function showVolume(x) { muted = x === 0; $('vol').value = x; setIcon($('mute'), muted ? 'mute' : 'vol'); tipOn($('mute'), muted ? t('取消靜音（M）') : t('靜音（M）')); }
function setVolume(x) { if (casting()) { rp.volumeLevel = x; rc.setVolumeLevel(); } else v.volume = x; showVolume(x); }
$('vol').oninput = () => setVolume(+$('vol').value);
$('mute').onclick = () => { if (muted) setVolume(before || 1); else { before = +$('vol').value; setVolume(0); } };
$('reveal').onclick = () => { if (cur) reveal(cur.file); };
$('full').onclick = () => (document.fullscreenElement ? document.exitFullscreen() : $('stagewrap').requestFullscreen());
document.addEventListener('fullscreenchange', () => {
  const on = !!document.fullscreenElement;
  tipOn($('full'), on ? t('離開全螢幕（F）') : t('全螢幕（F）'));
  setIcon($('full'), on ? 'exit' : 'full');
  hideTip(); wakeBar();
  // 全螢幕時，外面的元素點不到也看不到，所以把選單和通知搬進去
  (document.fullscreenElement || document.body).append($('menu'), $('msg'));
});
v.ondblclick = () => $('full').click();
let idle = 0;
// 顯示控制列，2.5 秒沒有動作就隱藏（只在全螢幕時有作用）
function wakeBar() {
  $('stagewrap').classList.remove('idle');
  clearTimeout(idle);
  idle = setTimeout(() => { $('stagewrap').classList.add('idle'); if (document.fullscreenElement) hideTip(); }, 2500);
}
// 版面變動時瀏覽器會補送沒有位移的 mousemove，不算使用者的動作
$('stagewrap').onmousemove = (e) => { if (e.movementX || e.movementY) wakeBar(); };
addEventListener('keydown', () => { if (document.fullscreenElement) wakeBar(); }, true);
new ResizeObserver(() => document.documentElement.style.setProperty('--barh', $('bar').offsetHeight + 'px')).observe($('bar'));
document.onkeydown = (e) => {
  if (document.querySelector('dialog[open]') || (e.target.type !== 'range' && /^(INPUT|SELECT|TEXTAREA)$/.test(e.target.tagName)) || e.ctrlKey || e.altKey || e.metaKey) return;
  if (e.key === ' ' && e.target.tagName === 'BUTTON') return;
  const f = { ' ': toggle, ArrowLeft: () => seekTo(now() - 10), ArrowRight: () => seekTo(now() + 10), f: () => $('full').click(), m: () => $('mute').click(), a: () => cur && cur.audio.length > 1 && changeAudio((audio + 1) % cur.audio.length), g: () => slots[0].id && slots[0].nudge(-0.1), h: () => slots[0].id && slots[0].nudge(0.1) }[e.key];
  if (f) { e.preventDefault(); f(); }
};
setInterval(() => {
  if (!cur) return;
  const paused = casting() ? rp.isPaused || !rp.isMediaLoaded : v.paused;
  setIcon($('play'), paused ? 'play' : 'pause'); tipOn($('play'), paused ? t('播放（空白鍵）') : t('暫停（空白鍵）'));
  if (!seeking) { $('seek').value = now(); $('time').textContent = `${fmt(now())} / ${fmt(cur.duration)}`; }
}, 250);
// 播放中的影片若已從歷史紀錄刪除，就不再記錄
function savePos(t) { if (cur && source && inHistory(cur.key)) store.set('pos.' + cur.key, Math.floor(t ?? now())); }
setInterval(savePos0, 5000); function savePos0() { savePos(); }
addEventListener('pagehide', savePos0);
const restart = () => { if (cur && source) start(now()); };
// ---------- 聲音語言 ----------
let audio = 0;
const { trackName, trackInfo, langCode, pickAudio } = AudioTracks;
async function setupAudio(info, adopt) {
  const many = info.audio.length > 1;
  $('track').hidden = $('audiosec').hidden = !many;
  $('audio').replaceChildren(...info.audio.map((a, i) => new Option(trackName(a, i) + paren(trackInfo(a)), i)));
  audio = 0;
  if (!many) return;
  if (adopt && Number.isInteger(adopt.audio)) audio = adopt.audio;
  else {
    if (!conf) await loadConf().catch(() => {});
    const prefs = (conf && conf.audioLangs) || [];
    // 偏好原音時要知道原始語言，最多等 2 秒
    if (prefs.includes('orig') && !(metas.get(info.file) || {}).lang) await Promise.race([api('metaFetch', { file: info.file }).then(metaChanged).catch(() => {}), new Promise((r) => setTimeout(r, 2000))]);
    audio = pickAudio(info.audio, { saved: store.get('audio.' + info.key, null), series: info.series && store.get('aseries.' + info.series, null), prefs, original: (metas.get(info.file) || {}).lang });
  }
  showAudio();
}
function showAudio() {
  $('audio').value = audio;
  tipOn($('track'), t('聲音語言：{name}（A）', { name: trackName(cur.audio[audio], audio) }));
}
function rememberAudio() {
  if (!inHistory(cur.key)) return;
  const a = cur.audio[audio], lang = langCode(a.lang);
  store.set('audio.' + cur.key, { i: audio, lang });
  if (cur.series) store.set('aseries.' + cur.series, { lang, title: a.title || '' });
}
function changeAudio(i) {
  if (!cur || i === audio || !cur.audio[i]) return;
  // 連續切換時，取消會回到最初那一軌
  const at = loading ? loading.at : now(), paused = loading ? loading.paused : casting() ? rp.isPaused : v.paused;
  const from = switching ? switching.from : audio;
  audio = i; showAudio(); rememberAudio();
  start(at, undefined, { paused, change: from === i ? null : { from, name: trackName(cur.audio[i], i), at, paused } });
}
$('audio').onchange = () => changeAudio(+$('audio').value);
$('track').onclick = () => {
  const r = $('track').getBoundingClientRect();
  openMenu(cur.audio.map((a, i) => [i === audio ? 'check' : 'blank', `${trackName(a, i)}　${trackInfo(a)}`, () => changeAudio(i), i === audio]), { x: r.right - 220, y: r.top - 8, up: true });
};
$('force').onchange = restart;
$('hevc').onchange = () => { store.set('hevc', $('hevc').checked); if (casting()) restart(); };
$('lan').onchange = () => { store.set('lan', $('lan').value); if (casting()) restart(); };

// ---------- 說明、診斷、結束 ----------
async function openPath(file) {
  gen++; // 讓首頁清單不要蓋過來
  while (!server) await new Promise((r) => setTimeout(r, 50));
  tab = 'files'; showTabState();
  const dir = file.replace(/[\\/][^\\/]*$/, '') + (/^[a-z]:[\\/][^\\/]*$/i.test(file) ? '\\' : '');
  if ((await browse(dir, true)) === null && !(await api('open', { file }).then(() => true, () => false))) return showTab('files'); // 不解鎖就不透露是哪部影片
  return openFile(file);
}
let ended = false;
$('helpb').onclick = () => $('help').showModal();
$('helpx').onclick = () => $('help').close();
$('diag').onclick = async () => {
  try { await navigator.clipboard.writeText((await api('diag')).text); $('diagn').textContent = t('已複製，直接貼上即可'); } catch (e) { $('diagn').textContent = t('複製失敗：') + e.message; }
};
// 目前狀態一直顯示在左下角
let alive = false, trayMode = false, restarting = false;
function status() {
  const s = $('status'), tv = casting();
  s.className = ended || !alive ? 'off' : tv ? 'tv' : 'on';
  s.querySelector('b').textContent = restarting ? t('重新啟動中…') : ended ? t('已結束') : !alive ? t('沒有連線') : tv ? t('正在投影到電視') : kidsNow() ? t('兒童模式') : t('執行中');
  s.querySelector('span').textContent = ended || !alive || !trayMode ? '' : tv ? t('關閉視窗後，電視會繼續播放') : t('關閉這個視窗就會結束');
  $('restart').disabled = $('quit').disabled = ended || !alive;
  $('restart').hidden = !trayMode;
}
setInterval(status, 500);
const reopen = [t('重新開啟播放器'), () => { location.href = 'sofareel://start'; }];
// 伺服器結束或重啟時的畫面；重啟後網頁會自動重新整理
function onEnd(kind) {
  if (!ended) savePos();
  ended = true; restarting = kind !== 'quit';
  if (casting()) cast.framework.CastContext.getInstance().endCurrentSession(true);
  gen++; stopLocal(); cur = null; source = null; toast('');
  if ($('updlg').open) $('updlg').close();
  if (kind === 'restart') cover(t('正在重新啟動…'), t('完成後會自動回到這裡。'));
  else if (kind === 'update') {
    cover(t('正在更新…'), t('完成後會自動重新開啟並回到這裡，大約需要一分鐘。'));
    setTimeout(() => cover(t('更新還沒完成'), t('如果等了很久，請重新開啟播放器；仍是舊版的話，請到 GitHub 下載安裝程式。'), { action: reopen }), 180000);
  } else { cover(t('播放器已結束'), t('可以關閉這個視窗。'), { action: trayMode ? reopen : null }); document.title = t('已結束') + BAR + NAME; window.close(); }
  status();
}
async function ask(title, yes, name) {
  if (!(await confirmTv(title, yes))) return;
  try { await api(name); } catch (e) { toast(e.message); }
}
const confirmTv = async (title, yes) => !casting() || askBox(title, t('電視正在播放，會跟著停止。'), yes);
async function askBox(title, text, yes) {
  $('askt').textContent = title; $('askp').textContent = text; $('asky').textContent = yes;
  $('ask').showModal();
  const ok = await new Promise((r) => { $('asky').onclick = () => r(true); $('askn').onclick = () => r(false); $('ask').oncancel = () => r(false); });
  $('ask').close();
  return ok;
}
$('quit').onclick = () => ask(t('確定要結束程式嗎？'), t('結束程式'), 'quit');
$('restart').onclick = () => ask(t('確定要重新啟動嗎？'), t('重新啟動'), 'restart');
addEventListener('pagehide', () => { if (!ended) fetch('/api/bye', { method: 'POST', keepalive: true, headers: { 'Content-Type': 'application/json' }, body: '{}' }).catch(() => {}); });
let castTold = false;
setInterval(() => { if (casting() !== castTold && !ended) { castTold = casting(); api('cast', { on: castTold }).catch(() => {}); } }, 300);
// ---------- 更新 ----------
let upd = null;
function showUpdate(s) {
  upd = s;
  const has = !!s.latest && s.newer;
  $('upbar').hidden = !has || store.get('skip', '') === s.latest.version;
  $('ver').textContent = t('版本 {v}', { v: s.current });
  $('upauto').checked = s.auto;
  if (!has) return;
  $('upbar').firstElementChild.textContent = t('有新版本 {v}', { v: s.latest.version });
  $('upt').textContent = t('更新到 {v}', { v: s.latest.version });
  $('upnotes').textContent = s.latest.notes || t('這一版沒有附上說明。');
  $('uplink').href = s.latest.page;
  $('upgo').hidden = !s.canInstall || !s.latest.url;
}
$('upview').onclick = () => { $('help').close(); $('updlg').showModal(); };
$('uplater').onclick = () => $('updlg').close();
$('upskip').onclick = () => { store.set('skip', upd.latest.version); $('upbar').hidden = true; $('updlg').close(); };
$('upauto').onchange = () => api('updateAuto', { on: $('upauto').checked }).then(showUpdate, (e) => toast(e.message));
$('upcheck').onclick = async () => {
  $('upmsg').textContent = t('檢查中…');
  try {
    const s = await api('updateCheck', { manual: true });
    store.set('skip', '');
    showUpdate(s);
    $('upmsg').textContent = s.newer ? '' : s.latest ? t('已經是最新版本') : t('目前還沒有發布版本');
    if (s.newer) $('upview').click();
  } catch (e) { $('upmsg').textContent = e.message; }
};
$('upgo').onclick = async () => {
  if (!(await confirmTv(t('確定要更新嗎？'), t('立即更新')))) return;
  const busy = (on) => { for (const b of ['upgo', 'uplater', 'upskip']) $(b).disabled = on; $('upprog').hidden = !on; };
  busy(true);
  try {
    await api('updateStart');
    for (;;) {
      const s = await api('updateStatus');
      if (ended) return $('updlg').close();
      if (s.error) throw new Error(s.error);
      $('upprog').value = s.progress;
      $('upstate').textContent = s.stage === 'install' ? t('下載完成。Windows 詢問是否允許變更時，請按「是」。') : t('正在下載…') + ` ${Math.round(s.progress * 100)}%`;
      await new Promise((r) => setTimeout(r, 400));
    }
  } catch (e) { if (ended) $('updlg').close(); else { $('upstate').textContent = e.message; busy(false); } }
};

// 投影時避免電腦閒置睡眠（視窗要看得見才有效）
let wake = null;
setInterval(async () => {
  try {
    if (casting() && document.visibilityState === 'visible' && (!wake || wake.released)) wake = await navigator.wakeLock.request('screen');
    else if (!casting() && wake) { wake.release(); wake = null; }
  } catch { /* 瀏覽器不支援 */ }
}, 5000);

(async () => {
  applyStyle();
  // 維持一條連線：伺服器靠它知道視窗還開著，網頁靠它知道伺服器還在
  const es = new EventSource('/events');
  let boot = null, lost = 0;
  es.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.boot) {
      if (boot && boot !== m.boot) return location.reload(); // 播放器重新啟動過
      boot = m.boot; trayMode = m.tray; alive = true;
      clearTimeout(lost); lost = 0;
      status();
    }
    if (m.guard) applyGuard(m.guard, true);
    if (m.end) onEnd(m.end);
    if (m.open) openPath(m.open);
  };
  es.onerror = () => {
    alive = false;
    if (!lost && !ended) lost = setTimeout(() => { if (ended) return; if (!casting()) v.pause(); cover(t('播放器沒有在執行'), t('重新開啟後，這個畫面會自動恢復。'), { action: trayMode ? reopen : null }); }, 4000);
  };
  $('hevc').checked = store.get('hevc', true);
  slots.forEach(renderSlot);
  try {
    const st = await api('state');
    server = st;
    $('lan').append(...server.lan.list.map((a) => new Option(a.address + paren(a.name), a.address)));
    const saved = store.get('lan', null);
    $('lan').value = server.lan.list.some((a) => a.address === saved) ? saved : server.lan.best || '';
    if (!server.ffmpeg) cover(t('缺少影片元件'), t('請重新安裝沙發放映室。'));
  } catch (e) { return cover(t('無法啟動'), e.message); }
  // 開啟時檢查一次，之後開著就每 3 小時再查；失敗不打擾使用者
  const autoCheck = () => api('updateCheck').then(showUpdate).catch(() => {});
  api('updateStatus').then(showUpdate).catch(() => {}).then(autoCheck);
  setInterval(() => { if (!ended && alive) autoCheck(); }, 3 * 3600000);
  try {
    // 1.7.0 以前的紀錄存在瀏覽器，搬到伺服器後就從這裡刪除
    const old = Object.keys(localStorage).filter((k) => k.startsWith('cp.') && SHELF.test(k.slice(3)));
    if (old.length) {
      const o = { kv: {} };
      for (const k of old) { const n = k.slice(3); try { const x = JSON.parse(localStorage.getItem(k)); if (n === 'recent' || n === 'favs') o[n] = x; else o.kv[n] = x; } catch { /* 壞掉的就不要了 */ } }
      await api('shelfPut', { old: o });
      for (const k of old) localStorage.removeItem(k);
    }
  } catch (e) { console.error(e); }
  await loadShelf();
  try { await applyGuard(await api('guard'), false); } catch { /* 伺服器結束中 */ }
  let again = null;
  try { again = sessionStorage.getItem('cp.reopen'); sessionStorage.removeItem('cp.reopen'); } catch { /* 略過 */ }
  if (again) return openPath(again);
  const h = new URLSearchParams(location.search).get('h');
  if (h) {
    history.replaceState(null, '', '/');
    const { file } = await api('take', { id: h });
    if (file) return openPath(file);
  }
  if (!cur && !gen) showTab(history_().length ? 'history' : 'files');
})();
