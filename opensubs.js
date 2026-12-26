'use strict';
// OpenSubtitles.com：搜尋與下載字幕。使用者自行填入 API key
const fsp = require('fs').promises;
const net = require('./net');
const { norm } = require('./naming');
const { t, paren } = require('./public/i18n');

const TEST = process.env.SOFAREEL_TEST_API;
const BASE = TEST ? TEST + '/os' : 'https://api.opensubtitles.com/api/v1';
const HOSTS = /^([a-z0-9-]+\.)*opensubtitles\.(com|org)$/;

// 檔案雜湊：大小＋頭尾各 64 KB 的 64 位元加總
async function movieHash(file) {
  const f = await fsp.open(file, 'r');
  try {
    const { size } = await f.stat();
    if (size < 131072) return null;
    const buf = Buffer.alloc(131072);
    await f.read(buf, 0, 65536, 0);
    await f.read(buf, 65536, 65536, size - 65536);
    let h = BigInt(size);
    for (let i = 0; i < buf.length; i += 8) h = (h + buf.readBigUInt64LE(i)) & 0xffffffffffffffffn;
    return h.toString(16).padStart(16, '0');
  } finally { await f.close(); }
}

async function request(key, version, method, route, body) {
  if (!key) throw new Error(t('還沒設定 {name} 的 API key', { name: 'OpenSubtitles' }));
  let r;
  try {
    r = await net.fetchAll(BASE + route, {
      method, hosts: HOSTS, test: !!TEST,
      headers: { 'Api-Key': key, 'User-Agent': `SofaReel v${version}`, Accept: 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body && JSON.stringify(body),
    });
  } catch (e) { console.error('[OpenSubtitles]', e.message); throw new Error(t('連不上 {name}，請檢查網路後再試', { name: 'OpenSubtitles' })); }
  let j = {};
  try { j = JSON.parse(r.body.toString('utf8')); } catch { /* 錯誤頁不是 JSON */ }
  if (r.status === 401 || r.status === 403) throw new Error(t('{name} 不接受這個 API key', { name: 'OpenSubtitles' }));
  if (r.status === 406) throw Object.assign(new Error(t('今天的字幕下載額度用完了') + (j.reset_time ? paren(t('{time} 後重置', { time: j.reset_time })) : '')), { quota: true });
  if (r.status === 429) throw new Error(t('OpenSubtitles 請求太頻繁，請稍後再試'));
  if (r.status !== 200) throw new Error(t('{name} 回應錯誤（{code}）', { name: 'OpenSubtitles', code: r.status }));
  return j;
}

// 參數要小寫並依字母排序，否則伺服器會轉址
const qs = (o) => Object.keys(o).filter((k) => o[k] !== undefined && o[k] !== null && o[k] !== '').sort().map((k) => `${k}=${encodeURIComponent(String(o[k]).toLowerCase()).replace(/%2C/g, ',').replace(/%20/g, '+')}`).join('&');

function simplify(j) {
  return (j.data || []).map((d) => {
    const a = d.attributes || {}, f = a.feature_details || {}, file = (a.files || [])[0];
    return file && {
      fileId: file.file_id, lang: String(a.language || '').toLowerCase(), release: a.release || file.file_name || '',
      title: f.parent_title || f.title || f.movie_name || '', names: [f.parent_title, f.title, f.movie_name].filter(Boolean),
      year: f.year || null, season: f.season_number ?? null, episode: f.episode_number ?? null,
      downloads: a.download_count || 0, hash: !!a.moviehash_match, trusted: !!a.from_trusted,
      machine: !!(a.machine_translated || a.ai_translated), hearing: !!a.hearing_impaired, parts: (a.files || []).length,
    };
  }).filter(Boolean);
}

module.exports = function (getKey, version) {
  const call = (...a) => request(getKey(), version, ...a);
  const search = async (o) => simplify(await call('GET', '/subtitles?' + qs(o)));
  return {
    movieHash,
    test: (key) => request(key, version, 'GET', '/subtitles?' + qs({ query: 'sofareel', languages: 'en' })),
    // 有 TMDB 編號就用編號找，否則用片名；雜湊相符的會標示出來
    async find(p, { hash, languages, meta, query } = {}) {
      const langs = [...languages].sort().join(',');
      const ep = p.tv ? { season_number: p.season, episode_number: p.episode } : {};
      const seen = new Set(), out = [];
      const add = (list) => { for (const s of list) if (!seen.has(s.fileId)) { seen.add(s.fileId); out.push(s); } };
      if (query !== undefined) { add(await search({ query, languages: langs, ...ep })); return out; }
      if (hash) add((await search({ moviehash: hash, languages: langs })).filter((s) => s.hash));
      if (meta && meta.id) add((await search({ [p.tv ? 'parent_tmdb_id' : 'tmdb_id']: meta.id, languages: langs, moviehash: hash, ...ep })).map((s) => ({ ...s, byId: true })));
      else for (const q of p.queries) {
        add(await search({ query: q, languages: langs, year: p.tv ? undefined : p.year, ...ep }));
        if (out.length) break;
      }
      return out;
    },
    async download(fileId) {
      const j = await call('POST', '/download', { file_id: fileId, sub_format: 'srt' });
      if (!j.link) throw new Error(j.message || t('沒有取得字幕下載連結'));
      const r = await net.fetchAll(j.link, { hosts: HOSTS, test: !!TEST, headers: { 'User-Agent': `SofaReel v${version}` } });
      if (r.status !== 200) throw new Error(t('下載失敗（{code}）', { code: r.status }));
      return { body: r.body, remaining: j.remaining ?? null };
    },
  };
};

// 夠不夠把握可以自動套用
function sure(s, p) {
  if (s.hash || s.byId) return true;
  const qs_ = p.queries.map(norm);
  if (!s.names.some((n) => qs_.includes(norm(n)))) return false;
  if (p.tv) return s.season === p.season && s.episode === p.episode;
  return !!p.year && !!s.year && Math.abs(s.year - p.year) <= 1;
}
// 版本名稱與檔名重疊越多，時間軸越可能對得上
function overlap(a, b) {
  const words = (s) => new Set(String(s).toLowerCase().split(/[^a-z0-9]+/).filter((x) => x.length > 1));
  const x = words(a), y = words(b);
  return x.size ? [...x].filter((w) => y.has(w)).length / x.size : 0;
}
function rank(list, languages, name) {
  const s = (x) => (x.hash ? 100 : 0) + overlap(name, x.release) * 20 + (x.trusted ? 3 : 0) + Math.min(5, Math.log10(1 + x.downloads)) - (x.machine ? 40 : 0) - (x.parts > 1 ? 60 : 0);
  const l = (x) => { const i = languages.indexOf(x.lang); return i < 0 ? 99 : i; };
  return [...list].sort((a, b) => l(a) - l(b) || s(b) - s(a));
}
Object.assign(module.exports, { sure, rank, movieHash });
