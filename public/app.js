'use strict';
const $ = (id) => document.getElementById(id);
const v = $('v');
const store = {
  get(k, d) { try { const x = localStorage.getItem('cp.' + k); return x === null ? d : JSON.parse(x); } catch { return d; } },
  del(k) { try { localStorage.removeItem('cp.' + k); } catch { /* 略過 */ } },
  set(k, x) { try { localStorage.setItem('cp.' + k, JSON.stringify(x)); } catch { /* 無痕模式等 */ } },
};
async function api(name, data) {
  let r;
  try { r = await fetch('/api/' + name, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data || {}) }); }
  catch { throw new Error('播放器已經關閉，請從桌面重新開啟「沙發放映室」'); }
  const j = await r.json();
  if (!r.ok) throw new Error(j.error || '發生錯誤');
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
  { name: '主字幕', id: '', enc: 'auto', offset: 0, cues: [], burn: false },
  { name: '第二字幕', id: '', enc: 'auto', offset: 0, cues: [], burn: false },
];

// ---------- 遮罩訊息 ----------
function cover(title, detail = '', { progress = null, action = null, cast = false } = {}) {
  const c = $('cover');
  c.hidden = !title;
  $('steps').hidden = true;
  if (!title) return;
  c.classList.toggle('cast', cast);
  const [t, d] = c.querySelectorAll('p'), p = c.querySelector('progress'), b = c.querySelector('button');
  t.textContent = title; d.textContent = detail; d.hidden = !detail;
  p.hidden = progress === null; if (progress !== null) p.value = progress;
  b.hidden = !action; if (action) { b.textContent = action[0]; b.onclick = action[1]; }
}

// ---------- 檔案清單 ----------
let parentDir = null;
const button = (e, sub) => {
  const b = document.createElement('button');
  const n = document.createElement('span'); n.className = 'n'; n.textContent = e.name;
  const s = document.createElement('small'); s.textContent = sub;
  b.append(n, s); b.title = e.name;
  return b;
};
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
  else browse(store.get('dir', '')).then((ok) => { if (!ok && tab === 'files') browse(''); }); // 上次的資料夾不在了就回首頁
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
  return n === 0 ? '今天' : n === 1 ? '昨天' : (d.getFullYear() === new Date().getFullYear() ? '' : d.getFullYear() + '/') + `${d.getMonth() + 1}/${d.getDate()}`;
}
function renderHistory() {
  const rs = history_(), list = $('list');
  $('histn').textContent = `${rs.length} 部影片`;
  $('histclear').disabled = !rs.length;
  if (!rs.length) { list.innerHTML = '<div class="empty">還沒有看過影片。看過的會列在這裡，可以從上次的位置繼續。</div>'; return; }
  list.replaceChildren(...rs.map((r, i) => {
    const t = store.get('pos.' + r.key, 0), row = document.createElement('div');
    row.className = 'hist';
    const b = button({ name: r.name }, [whenText(r.at), watched(t, r.duration) ? '已看完' : `看到 ${fmt(t)}／${fmt(r.duration)}`].filter(Boolean).join('・'));
    b.className = 'open'; b.title = r.file;
    const p = document.createElement('div'); p.className = 'resume';
    const bar = document.createElement('i'); bar.style.width = Math.min(100, t / r.duration * 100) + '%';
    p.append(bar); b.append(p);
    b.dataset.file = r.file; b.setAttribute('aria-current', !!cur && cur.file === r.file);
    b.onclick = () => openFile(r.file);
    const x = document.createElement('button');
    x.className = 'del'; x.title = '從歷史紀錄刪除（不會刪除影片檔）'; x.setAttribute('aria-label', `從歷史紀錄刪除 ${r.name}`);
    x.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h16M9 7V4h6v3M6.500 7l1 13h9l1-13M10 11v5M14 11v5"/></svg>';
    x.onclick = () => {
      forget([r]); renderHistory();
      const next = list.querySelectorAll('.del'); (next[Math.min(i, next.length - 1)] || $('tabh')).focus();
    };
    row.append(b, x);
    return row;
  }));
}
// 連同觀看位置與字幕選擇一起刪除
function forget(rs) {
  const files = new Set(rs.map((r) => r.file));
  store.set('recent', history_().filter((r) => !files.has(r.file)));
  for (const r of rs) { store.del('pos.' + r.key); store.del('subs.' + r.key); }
}
$('histclear').onclick = async () => {
  const rs = history_();
  if (await askBox('清除全部歷史紀錄？', `會刪除 ${rs.length} 部影片的觀看位置和字幕設定，無法復原。影片檔案不會被刪除。`, '全部清除')) { forget(rs); renderHistory(); }
};

// ---------- 收藏資料夾 ----------
const favs = () => store.get('favs', []);
const isFav = (p) => favs().some((f) => f.path === p);
function toggleFav(p) { store.set('favs', isFav(p) ? favs().filter((f) => f.path !== p) : [...favs(), { path: p, name: p.split(/[\\/]/).filter(Boolean).pop() || p }]); }
function starState(b, p) {
  const on = isFav(p);
  b.setAttribute('aria-pressed', on);
  b.title = on ? '取消收藏' : '收藏這個資料夾';
  b.setAttribute('aria-label', b.title);
}
function starButton(b, p, after) {
  b.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3.500l2.600 5.400 5.900.800-4.300 4.100 1 5.900-5.200-2.800-5.200 2.800 1-5.900L3.500 9.700l5.900-.800z"/></svg>';
  b.classList.add('star');
  starState(b, p);
  b.onclick = () => { toggleFav(p); starState(b, p); if (after) after(); };
  return b;
}
function renderFavs() {
  const fs = favs(), list = $('list');
  if (!fs.length) { list.innerHTML = '<div class="empty">還沒有收藏。在「資料夾」分頁按星號，就能把常用的影片資料夾放在這裡。</div>'; return; }
  list.replaceChildren(...fs.map((f, i) => {
    const row = document.createElement('div');
    row.className = 'hist';
    const b = button({ name: f.name }, '\u200e' + f.path);
    b.className = 'open'; b.title = f.path; b.lastChild.className = 'path_';
    b.onclick = async () => {
      tab = 'files'; showTabState();
      if (!(await browse(f.path)) && tab === 'files') showTab('fav'); // 例如外接硬碟沒接上，收藏先留著
    };
    row.append(b, starButton(document.createElement('button'), f.path, () => {
      renderFavs();
      const next = list.querySelectorAll('.star'); (next[Math.min(i, next.length - 1)] || $('tabstar')).focus();
    }));
    return row;
  }));
}

// 成功回傳 true
async function browse(dir) {
  try {
    const r = await api('browse', { dir });
    if (tab !== 'files') return true;
    store.set('dir', r.dir);
    parentDir = r.parent;
    $('up').disabled = r.parent === null;
    // 路徑用 rtl 讓開頭省略，前面加上 LRM 避免斜線跑位
    $('dir').textContent = '\u200e' + (r.dir || '這台電腦');
    $('dir').title = r.dir;
    const list = $('list');
    $('home').hidden = !r.dir; $('up').hidden = !r.dir; $('favdir').hidden = !r.dir;
    if (r.dir) starButton($('favdir'), r.dir, () => { for (const s of list.querySelectorAll('.star')) starState(s, s.dataset.path); });
    list.replaceChildren(...r.entries.map((e) => {
      const b = button(e, e.dir ? '›' : e.size ? (e.size > 1e9 ? (e.size / 1e9).toFixed(1) + ' GB' : Math.max(1, Math.round(e.size / 1e6)) + ' MB') : '');
      if (e.dir) b.className = 'dir'; else { b.dataset.file = e.path; b.setAttribute('aria-current', !!cur && cur.file === e.path); }
      b.onclick = () => (e.dir ? browse(e.path) : openFile(e.path));
      if (!e.dir) return b;
      const row = document.createElement('div'); row.className = 'row_';
      const s = document.createElement('button'); s.dataset.path = e.path;
      row.append(b, starButton(s, e.path));
      return row;
    }));
    if (!r.entries.length) list.innerHTML = '<div class="empty">這個資料夾沒有影片</div>';
    list.scrollTop = 0;
    return true;
  } catch (e) { toast(dir ? `${e.message}：${dir}` : e.message); return false; }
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
  if (!adopt) cover('讀取影片資訊…');
  try {
    const info = await api('open', { file });
    if (g !== gen) return;
    cur = info;
    store.set('recent', [{ file, name: info.name, key: info.key, duration: info.duration || 1, at: Date.now() }, ...history_().filter((r) => r.file !== file)].slice(0, 200));
    if (tab === 'history') renderHistory();
    for (const b of $('list').querySelectorAll('[data-file]')) b.setAttribute('aria-current', b.dataset.file === file);
    $('title').textContent = info.name; $('title').title = info.name;
    document.title = info.name + '｜SofaReel 沙發放映室';
    $('seek').max = info.duration || 1;
    $('seek').disabled = $('play').disabled = false;
    $('audio').replaceChildren(...(info.audio.length ? info.audio : [{ label: '沒有聲音', codec: '' }]).map((a, i) => new Option(a.codec ? `${a.label}（${a.codec} ${a.channels} 聲道）` : a.label, i)));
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
    if (adopt) { source = adopt.source; showCasting(); return; }
    const pos = store.get('pos.' + info.key, 0);
    await start(pos > 10 && !watched(pos, info.duration) ? pos : 0, wasCasting);
  } catch (e) { if (g === gen) { cover('無法開啟影片', e.message); cur = null; } }
}

// ---------- 準備來源並播放 ----------
async function prepare(target, g, force) {
  const burn = slots[0].burn && slots[0].id ? { id: slots[0].id, enc: slots[0].enc, offset: slots[0].offset } : null;
  const localHevc = !!v.canPlayType('video/mp4; codecs="hvc1.1.6.L120.B0"');
  let r = await api('prepare', { file: cur.file, audio: +$('audio').value || 0, hevc: target === 'cast' ? $('hevc').checked : localHevc, force: force || $('force').checked, burn });
  if (r.mode === 'remux') {
    const why = r.why, id = r.job;
    let skip = false;
    for (;;) {
      const j = await api('job', { id });
      if (g !== gen) return null;
      if (j.done) { r = { ...j, why }; break; }
      cover('正在準備影片', `${why}，畫質不變，只需做一次。`, { progress: j.progress, action: ['不等了，直接轉碼播放', () => { skip = true; }] });
      await new Promise((ok) => setTimeout(ok, 400));
      if (skip) { await api('cancel', { id }); return prepare(target, g, true); }
    }
  }
  r.forced = !!force;
  return r;
}
async function start(at, onTv, { force = false, paused = false } = {}) {
  if (!cur) return;
  const g = ++gen;
  onTv = onTv ?? casting();
  stopLocal();
  if (casting()) { castTime = at; }
  cover(onTv ? '正在送到電視…' : '載入中…');
  try {
    const s = await prepare(onTv ? 'cast' : 'local', g, force);
    if (!s || g !== gen) return;
    source = s;
    $('how').textContent = '目前：' + { direct: '原檔直接播放', remux: '換成 MP4 容器，畫質不變', hls: '即時轉碼' }[s.mode] + (s.why ? `（${s.why}）` : '');
    if (onTv && casting()) await castLoad(at, g, paused); else await playLocal(at, g, paused);
  } catch (e) { if (g === gen) cover('無法播放', e.message, { action: ['再試一次', () => start(at)] }); }
}
function stopLocal() {
  if (hls) { hls.destroy(); hls = null; }
  v.pause(); v.removeAttribute('src'); v.load();
}
async function playLocal(at, g, paused) {
  const url = `/m/${source.token}/${source.name}`;
  if (source.mode === 'hls') {
    hls = new Hls({ startPosition: at, maxBufferLength: 40, fragLoadPolicy: { default: { maxTimeToFirstByteMs: 60000, maxLoadTimeMs: 90000, timeoutRetry: { maxNumRetry: 2, retryDelayMs: 0, maxRetryDelayMs: 0 }, errorRetry: { maxNumRetry: 2, retryDelayMs: 500, maxRetryDelayMs: 2000 } } } });
    hls.on(Hls.Events.ERROR, (_, d) => { if (d.fatal && g === gen) cover('播放中斷', d.response && d.response.text || d.details, { action: ['從這裡繼續', () => start(now())] }); });
    hls.loadSource(url); hls.attachMedia(v);
  } else {
    v.src = url;
    v.addEventListener('loadedmetadata', () => { if (at) v.currentTime = at; }, { once: true });
  }
  lastLocal = at;
  cover('');
  if (!paused) v.play().catch((e) => { if (e.name === 'NotAllowedError') toast('按「播放」開始'); });
}
let lastLocal = 0;
v.addEventListener('error', () => {
  if (!v.getAttribute('src') || !source || source.mode === 'hls' || casting()) return;
  start(lastLocal, false, { force: true }); // 瀏覽器解不開原檔就改用轉碼
});
v.addEventListener('timeupdate', () => { if (v.currentTime > 0) lastLocal = v.currentTime; });

// ---------- 字幕 ----------
const ENCS = [['auto', '自動判斷'], ['utf-8', 'UTF-8'], ['big5', '繁體 Big5'], ['gb18030', '簡體 GB18030'], ['euc-kr', '韓文 EUC-KR'], ['shift_jis', '日文 Shift_JIS']];
function renderSlot(s) {
  const i = slots.indexOf(s), box = $('s' + i);
  const h = box.querySelector('h2');
  const el = document.createElement('div');
  const opt = (cur ? cur.subs : []).filter((x) => x.id);
  const sel = document.createElement('select');
  sel.setAttribute('aria-label', s.name);
  sel.append(new Option('不顯示', ''), ...opt.map((x) => { const o = new Option(x.disabled ? x.label + ' 圖片字幕，不支援' : x.label, x.id); o.disabled = !!x.disabled; return o; }));
  sel.value = s.id;
  sel.onchange = async () => { Object.assign(s, { id: sel.value, enc: 'auto', offset: 0, burn: false }); renderSlot(s); await loadCues(s); changed(); };
  el.append(sel);
  if (s.id) {
    const o = document.createElement('div');
    o.className = 'field';
    o.innerHTML = '<span>時間微調（秒，負數＝提前）</span><div class="step"><button aria-label="提前 0.1 秒">−</button><input inputmode="decimal" aria-label="時間微調秒數"><button aria-label="延後 0.1 秒">+</button></div>';
    const [minus, plus] = o.querySelectorAll('button'), inp = o.querySelector('input');
    const show = () => { inp.value = (s.offset > 0 ? '+' : '') + s.offset.toFixed(1); };
    const set = (x) => { s.offset = Math.round(x * 10) / 10; show(); changed(); };
    minus.onclick = () => set(s.offset - 0.1); plus.onclick = () => set(s.offset + 0.1);
    inp.onchange = () => { const n = parseFloat(inp.value); if (Number.isFinite(n)) set(n); else show(); };
    s.nudge = (d) => set(s.offset + d);
    show();
    const e = document.createElement('label');
    e.className = 'field';
    e.innerHTML = '<span>文字編碼</span>';
    const es = document.createElement('select');
    es.append(...ENCS.map(([k, n]) => new Option(n, k)));
    es.value = s.enc;
    es.onchange = async () => { s.enc = es.value; await loadCues(s); changed(); };
    e.append(es);
    s.encNote = es.options[0];
    const det = document.createElement('details');
    det.className = 'sub'; det.open = s.enc !== 'auto';
    det.innerHTML = '<summary>字幕是亂碼？</summary>';
    det.append(e);
    el.append(o, det);
    if (i === 0 && (opt.find((x) => x.id === s.id) || {}).ass) {
      const c = document.createElement('label');
      c.className = 'check';
      c.innerHTML = '<input type="checkbox"><span>保留 ASS 特效與字型（需轉碼，大小與顏色依字幕檔）</span>';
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
  if (id.startsWith('embed:')) toast('正在取出內嵌字幕，大檔案需要一點時間…');
  try {
    const r = await api('cues', { file: cur.file, id, enc: s.enc });
    if (s.id !== id) return;
    s.cues = r.cues;
    if (s.enc === 'auto' && s.encNote) s.encNote.textContent = `自動判斷（${r.encoding}）`;
    toast(r.cues.length ? '' : '這個字幕檔裡讀不到任何字幕');
  } catch (e) { if (s.id === id) toast('字幕讀取失敗：' + e.message); }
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
$('addsub').onclick = () => { if (cur) $('subfile').click(); else toast('請先選一部影片'); };
$('subfile').onchange = (e) => { const f = e.target.files[0]; e.target.value = ''; if (f) addSub(f); };
async function addSub(f) {
  if (!cur) return toast('請先選一部影片');
  const g = cur;
  try {
    const data = await new Promise((ok, no) => { const r = new FileReader(); r.onload = () => ok(r.result.split(',')[1] || ''); r.onerror = () => no(new Error('讀不到這個檔案')); r.readAsDataURL(f); });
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
  if (/\.(srt|ass|ssa|vtt)$/i.test(f.name)) addSub(f); else toast('只能拖入字幕檔。影片請從左邊清單選，或在檔案總管對影片按右鍵 →「用沙發放映室播放」。');
});

// ---------- 外觀 ----------
const style = store.get('style', { size: 1, color: '#FFFFFF' });
const COLORS = [['#FFFFFF', '白'], ['#FFE45C', '黃'], ['#9BE7FF', '淺藍'], ['#A8F0A0', '淺綠'], ['#C8C8C8', '灰']];
$('colors').append(...COLORS.map(([c, n]) => { const b = document.createElement('button'); b.style.background = c; b.setAttribute('aria-label', n); b.dataset.c = c; b.onclick = () => { style.color = c; applyStyle(); }; return b; }));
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
    if (m && m.activeTrackIds && m.activeTrackIds.length) m.editTracksInfo(new chrome.cast.media.EditTracksInfoRequest(m.activeTrackIds, castStyle()), () => {}, () => toast('電視沒有套用字幕外觀'));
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
  rc.addEventListener(E.VOLUME_LEVEL_CHANGED, () => { $('vol').value = rp.volumeLevel; });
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
  $('cast').title = on ? '停止投影' : '投影到電視';
  $('cast').setAttribute('aria-label', $('cast').title);
  $('cast').classList.toggle('on', on);
}
$('cast').onclick = async () => {
  if (!castReady) return toast('無法使用投影。請確認用的是 Chrome 或 Edge，而且電腦有連上網路（投影元件由 Google 提供），然後重新整理。');
  if (casting()) return cast.framework.CastContext.getInstance().endCurrentSession(true);
  toast('');
  try { await cast.framework.CastContext.getInstance().requestSession(); }
  catch (e) { if (e !== 'cancel') toast('沒有連上電視。請確認電腦和電視在同一個 Wi-Fi 或區網。'); }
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
function showCasting() { cover('正在電視上播放', castSession() ? castSession().getCastDevice().friendlyName : '', { cast: true }); }
async function castLoad(at, g, paused) {
  const M = chrome.cast.media;
  const mi = new M.MediaInfo(`${host()}/m/${source.token}/${source.name}`, source.type);
  mi.streamType = M.StreamType.BUFFERED;
  mi.duration = cur.duration;
  mi.metadata = new M.GenericMediaMetadata(); mi.metadata.title = cur.name.replace(/\.[^.]+$/, '');
  if (source.mode === 'hls') { mi.hlsSegmentFormat = M.HlsSegmentFormat.TS; mi.hlsVideoSegmentFormat = M.HlsVideoSegmentFormat.MPEG2_TS; }
  const pick = (s) => (s.id && !s.burn ? { id: s.id, enc: s.enc, offset: s.offset } : null);
  const [primary, secondary] = slots.map(pick);
  const active = [];
  if (primary || secondary) {
    const t = await api('vtt', { file: cur.file, primary, secondary });
    if (g !== gen) return;
    const tr = new M.Track(1, M.TrackType.TEXT);
    tr.trackContentId = `${host()}/m/${t.token}/${t.name}`; tr.trackContentType = 'text/vtt';
    tr.subtype = M.TextTrackType.SUBTITLES; tr.name = '字幕'; tr.language = 'zh-TW';
    mi.tracks = [tr]; active.push(1);
  }
  mi.textTrackStyle = castStyle();
  mi.customData = { file: cur.file, source, subs: slots.map(({ id, enc, offset, burn }) => ({ id, enc, offset, burn })) };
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
  if (hits && source.mode !== 'hls') { toast('電視不支援這個檔案的格式，改用即時轉碼。'); return start(castTime, true, { force: true }); }
  if (hits) return cover('電視無法播放這部影片', '電視讀得到影片，但解碼失敗。', { action: ['再試一次', () => start(castTime, true)] });
  cover('電視連不到這台電腦', `請依序檢查：\n1. 電腦與電視連到同一個 Wi-Fi 或分享器，VPN 先關閉\n2. 重新執行安裝程式，修復防火牆設定\n3. 到「進階設定」換一個網路位址`, { action: ['再試一次', () => start(castTime, true)] });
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
$('vol').oninput = () => { const x = +$('vol').value; if (casting()) { rp.volumeLevel = x; rc.setVolumeLevel(); } else v.volume = x; };
$('full').onclick = () => (document.fullscreenElement ? document.exitFullscreen() : $('stagewrap').requestFullscreen());
document.addEventListener('fullscreenchange', () => {
  const on = !!document.fullscreenElement;
  $('full').title = on ? '離開全螢幕（F）' : '全螢幕（F）';
  $('full').setAttribute('aria-label', on ? '離開全螢幕' : '全螢幕');
});
v.ondblclick = () => $('full').click();
let idle = 0;
$('stagewrap').onmousemove = () => { $('stagewrap').classList.remove('idle'); clearTimeout(idle); idle = setTimeout(() => $('stagewrap').classList.add('idle'), 2500); };
document.onkeydown = (e) => {
  if (/^(INPUT|SELECT|TEXTAREA)$/.test(e.target.tagName) || e.ctrlKey || e.altKey || e.metaKey) return;
  if (e.key === ' ' && e.target.tagName === 'BUTTON') return;
  const f = { ' ': toggle, ArrowLeft: () => seekTo(now() - 10), ArrowRight: () => seekTo(now() + 10), f: () => $('full').click(), g: () => slots[0].id && slots[0].nudge(-0.1), h: () => slots[0].id && slots[0].nudge(0.1) }[e.key];
  if (f) { e.preventDefault(); f(); }
};
setInterval(() => {
  if (!cur) return;
  const paused = casting() ? rp.isPaused || !rp.isMediaLoaded : v.paused;
  $('play').textContent = paused ? '播放' : '暫停';
  if (!seeking) { $('seek').value = now(); $('time').textContent = `${fmt(now())} / ${fmt(cur.duration)}`; }
}, 250);
// 播放中的影片若已從歷史紀錄刪除，就不再記錄
function savePos(t) { if (cur && source && inHistory(cur.key)) store.set('pos.' + cur.key, Math.floor(t ?? now())); }
setInterval(savePos0, 5000); function savePos0() { savePos(); }
addEventListener('pagehide', savePos0);
const restart = () => { if (cur && source) start(now()); };
$('audio').onchange = restart;
$('force').onchange = restart;
$('hevc').onchange = () => { store.set('hevc', $('hevc').checked); if (casting()) restart(); };
$('lan').onchange = () => { store.set('lan', $('lan').value); if (casting()) restart(); };

// ---------- 說明、診斷、結束 ----------
async function openPath(file) {
  gen++; // 讓首頁清單不要蓋過來
  while (!server) await new Promise((r) => setTimeout(r, 50));
  tab = 'files'; showTabState();
  await browse(file.replace(/[\\/][^\\/]*$/, '') + (/^[a-z]:[\\/][^\\/]*$/i.test(file) ? '\\' : ''));
  return openFile(file);
}
let ended = false;
$('helpb').onclick = () => $('help').showModal();
$('helpx').onclick = () => $('help').close();
$('diag').onclick = async () => {
  try { await navigator.clipboard.writeText((await api('diag')).text); $('diagn').textContent = '已複製，直接貼上即可'; } catch (e) { $('diagn').textContent = '複製失敗：' + e.message; }
};
// 目前狀態一直顯示在左下角
let alive = false, trayMode = false, restarting = false;
function status() {
  const s = $('status'), tv = casting();
  s.className = ended || !alive ? 'off' : tv ? 'tv' : 'on';
  s.querySelector('b').textContent = restarting ? '重新啟動中…' : ended ? '已結束' : !alive ? '沒有連線' : tv ? '正在投影到電視' : '執行中';
  s.querySelector('span').textContent = ended || !alive || !trayMode ? '' : tv ? '關閉視窗後，電視會繼續播放' : '關閉這個視窗就會結束';
  $('restart').disabled = $('quit').disabled = ended || !alive;
  $('restart').hidden = !trayMode;
}
setInterval(status, 500);
const reopen = ['重新開啟播放器', () => { location.href = 'sofareel://start'; }];
// 伺服器結束或重啟時的畫面；重啟後網頁會自動重新整理
function onEnd(kind) {
  if (!ended) savePos();
  ended = true; restarting = kind !== 'quit';
  if (casting()) cast.framework.CastContext.getInstance().endCurrentSession(true);
  gen++; stopLocal(); cur = null; source = null; toast('');
  if ($('updlg').open) $('updlg').close();
  if (kind === 'restart') cover('正在重新啟動…', '完成後會自動回到這裡。');
  else if (kind === 'update') {
    cover('正在更新…', '完成後會自動重新開啟並回到這裡，大約需要一分鐘。');
    setTimeout(() => cover('更新還沒完成', '如果等了很久，請重新開啟播放器；仍是舊版的話，請到 GitHub 下載安裝程式。', { action: reopen }), 180000);
  } else { cover('播放器已結束', '可以關閉這個視窗。', { action: trayMode ? reopen : null }); document.title = '已結束｜SofaReel 沙發放映室'; window.close(); }
  status();
}
async function ask(what, name) {
  if (!(await confirmTv(what))) return;
  try { await api(name); } catch (e) { toast(e.message); }
}
const confirmTv = async (what) => !casting() || askBox(`確定要${what}嗎？`, '電視正在播放，會跟著停止。', what);
async function askBox(title, text, yes) {
  $('askt').textContent = title; $('askp').textContent = text; $('asky').textContent = yes;
  $('ask').showModal();
  const ok = await new Promise((r) => { $('asky').onclick = () => r(true); $('askn').onclick = () => r(false); $('ask').oncancel = () => r(false); });
  $('ask').close();
  return ok;
}
$('quit').onclick = () => ask('結束程式', 'quit');
$('restart').onclick = () => ask('重新啟動', 'restart');
addEventListener('pagehide', () => { if (!ended) fetch('/api/bye', { method: 'POST', keepalive: true, headers: { 'Content-Type': 'application/json' }, body: '{}' }).catch(() => {}); });
let castTold = false;
setInterval(() => { if (casting() !== castTold && !ended) { castTold = casting(); api('cast', { on: castTold }).catch(() => {}); } }, 300);
// ---------- 更新 ----------
let upd = null;
function showUpdate(s) {
  upd = s;
  const has = !!s.latest && s.newer;
  $('upbar').hidden = !has || store.get('skip', '') === s.latest.version;
  $('ver').textContent = `版本 ${s.current}`;
  $('upauto').checked = s.auto;
  if (!has) return;
  $('upbar').firstElementChild.textContent = `有新版本 ${s.latest.version}`;
  $('upt').textContent = `更新到 ${s.latest.version}`;
  $('upnotes').textContent = s.latest.notes || '這一版沒有附上說明。';
  $('uplink').href = s.latest.page;
  $('upgo').hidden = !s.canInstall || !s.latest.url;
}
$('upview').onclick = () => { $('help').close(); $('updlg').showModal(); };
$('uplater').onclick = () => $('updlg').close();
$('upskip').onclick = () => { store.set('skip', upd.latest.version); $('upbar').hidden = true; $('updlg').close(); };
$('upauto').onchange = () => api('updateAuto', { on: $('upauto').checked }).then(showUpdate, (e) => toast(e.message));
$('upcheck').onclick = async () => {
  $('upmsg').textContent = '檢查中…';
  try {
    const s = await api('updateCheck', { manual: true });
    store.set('skip', '');
    showUpdate(s);
    $('upmsg').textContent = s.newer ? '' : s.latest ? '已經是最新版本' : '目前還沒有發布版本';
    if (s.newer) $('upview').click();
  } catch (e) { $('upmsg').textContent = e.message; }
};
$('upgo').onclick = async () => {
  if (!(await confirmTv('更新'))) return;
  const busy = (on) => { for (const b of ['upgo', 'uplater', 'upskip']) $(b).disabled = on; $('upprog').hidden = !on; };
  busy(true);
  try {
    await api('updateStart');
    for (;;) {
      const s = await api('updateStatus');
      if (ended) return $('updlg').close();
      if (s.error) throw new Error(s.error);
      $('upprog').value = s.progress;
      $('upstate').textContent = s.stage === 'install' ? '下載完成。Windows 詢問是否允許變更時，請按「是」。' : `正在下載… ${Math.round(s.progress * 100)}%`;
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
    if (m.end) onEnd(m.end);
    if (m.open) openPath(m.open);
  };
  es.onerror = () => {
    alive = false;
    if (!lost && !ended) lost = setTimeout(() => { if (ended) return; if (!casting()) v.pause(); cover('播放器沒有在執行', '重新開啟後，這個畫面會自動恢復。', { action: trayMode ? reopen : null }); }, 4000);
  };
  $('hevc').checked = store.get('hevc', true);
  slots.forEach(renderSlot);
  try {
    server = await api('state');
    $('lan').append(...server.lan.list.map((a) => new Option(`${a.address}（${a.name}）`, a.address)));
    const saved = store.get('lan', null);
    $('lan').value = server.lan.list.some((a) => a.address === saved) ? saved : server.lan.best || '';
    if (!server.ffmpeg) cover('缺少影片元件', '請重新安裝沙發放映室。');
  } catch (e) { return cover('無法啟動', e.message); }
  // 開啟時檢查一次，之後開著就每 3 小時再查；失敗不打擾使用者
  const autoCheck = () => api('updateCheck').then(showUpdate).catch(() => {});
  api('updateStatus').then(showUpdate).catch(() => {}).then(autoCheck);
  setInterval(() => { if (!ended && alive) autoCheck(); }, 3 * 3600000);
  const h = new URLSearchParams(location.search).get('h');
  if (h) {
    history.replaceState(null, '', '/');
    const { file } = await api('take', { id: h });
    if (file) return openPath(file);
  }
  if (!cur && !gen) showTab(history_().length ? 'history' : 'files');
})();
