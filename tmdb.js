'use strict';
// TMDB：影片封面與介紹。使用者自行填入 API key（v3 key 或 v4 權杖都可以）
const net = require('./net');
const { norm, specific } = require('./naming');
const I18N = require('./public/i18n');
const { t } = I18N;
// 主要語言跟著介面，另一種用來比對片名與補足缺少的簡介
const MAIN = () => (I18N.lang === 'en' ? 'en-US' : 'zh-TW');
const OTHER = () => (I18N.lang === 'en' ? 'zh-TW' : 'en-US');

const TEST = process.env.SOFAREEL_TEST_API;
const BASE = TEST ? TEST + '/tmdb' : 'https://api.themoviedb.org/3';
const IMG = TEST ? TEST + '/img' : 'https://image.tmdb.org/t/p';
const HOSTS = /^(api\.themoviedb\.org|image\.tmdb\.org)$/;

async function request(key, route, params = {}) {
  if (!key) throw new Error(t('還沒設定 {name} 的 API key', { name: 'TMDB' }));
  const v4 = key.startsWith('eyJ');
  const q = new URLSearchParams(Object.entries(params).filter(([, v]) => v !== undefined && v !== null));
  if (!v4) q.set('api_key', key);
  let r;
  try { r = await net.fetchAll(`${BASE}${route}?${q}`, { hosts: HOSTS, test: !!TEST, headers: { Accept: 'application/json', ...(v4 ? { Authorization: 'Bearer ' + key } : {}) } }); }
  catch (e) { console.error('[TMDB]', e.message); throw Object.assign(new Error(t('連不上 {name}，請檢查網路後再試', { name: 'TMDB' })), { temporary: true }); }
  if (r.status === 401) throw Object.assign(new Error(t('{name} 不接受這個 API key', { name: 'TMDB' })), { temporary: true });
  if (r.status === 404) return null;
  if (r.status !== 200) throw Object.assign(new Error(t('{name} 回應錯誤（{code}）', { name: 'TMDB', code: r.status })), { temporary: true });
  return JSON.parse(r.body.toString('utf8'));
}
const yearOf = (d) => +String(d || '').slice(0, 4) || null;

module.exports = function (getKey) {
  const call = (route, params) => request(getKey(), route, params);
  const brief = (type) => (x) => ({ type, id: x.id, title: x.title || x.name, original: x.original_title || x.original_name, year: yearOf(x.release_date || x.first_air_date), poster: x.poster_path ? `${IMG}/w92${x.poster_path}` : null, popularity: x.popularity || 0 });

  async function search(type, query, year) {
    const j = await call('/search/' + type, { query, language: MAIN(), include_adult: false, [type === 'tv' ? 'first_air_date_year' : 'year']: year || undefined });
    return ((j && j.results) || []).map(brief(type));
  }

  // 有把握才回傳，否則 null
  async function match(p) {
    if (!specific(p)) return null;
    const type = p.tv ? 'tv' : 'movie';
    const want = p.queries.map(norm);
    for (const q of p.queries) {
      const found = await search(type, q);
      if (!found.length) continue;
      // 結果只有一種語言的片名，用另一種語言補查一次，中英文檔名才都比對得到
      const en = await call('/search/' + type, { query: q, language: OTHER(), include_adult: false });
      const alt = new Map(((en && en.results) || []).map((x) => [x.id, x.title || x.name]));
      const ok = found.filter((f) => [f.title, f.original, alt.get(f.id)].some((n) => want.includes(norm(n))) && (!p.year || p.tv || (f.year && Math.abs(f.year - p.year) <= 1)));
      if (ok.length) return ok.sort((a, b) => (p.year ? Math.abs(a.year - p.year) - Math.abs(b.year - p.year) : 0) || b.popularity - a.popularity)[0];
    }
    return null;
  }

  async function details(type, id, p) {
    const get = (language) => call(`/${type}/${id}`, { language });
    const main = await get(MAIN());
    if (!main) throw new Error(t('TMDB 找不到這部影片'));
    const alt = main.overview ? null : await get(OTHER());
    const out = {
      type, id, lang: main.original_language || '', title: main.title || main.name, original: main.original_title || main.original_name, year: yearOf(main.release_date || main.first_air_date),
      runtime: main.runtime || null, genres: (main.genres || []).map((g) => g.name), overview: main.overview || (alt && alt.overview) || '', poster: main.poster_path || null,
    };
    if (type === 'tv' && p.episode !== null) {
      const e = await call(`/tv/${id}/season/${p.season}/episode/${p.episode}`, { language: MAIN() });
      Object.assign(out, { season: p.season, episode: p.episode, episodeTitle: (e && e.name) || '', runtime: (e && e.runtime) || null });
      if (e && e.overview) out.overview = e.overview;
    }
    return out;
  }

  return {
    search, match, details,
    test: (key) => request(key, '/configuration'),
    async poster(p) {
      const r = await net.fetchAll(`${IMG}/w342${p}`, { hosts: HOSTS, test: !!TEST });
      if (r.status !== 200) throw new Error(t('封面下載失敗'));
      return r.body;
    },
  };
};
