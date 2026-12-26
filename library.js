'use strict';
// 設定、線上字幕、封面與介紹：把 opensubs / tmdb 與本機檔案接起來
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const crypto = require('crypto');
const jsonFile = require('./jsonfile');
const { parse, norm } = require('./naming');
const opensubs = require('./opensubs');
const tmdbClient = require('./tmdb');
const subsLib = require('./subs');
const I18N = require('./public/i18n');
const { t } = I18N;

const LANGS = { 'zh-tw': '繁體中文', 'zh-cn': '簡體中文', en: '英文', ja: '日文', ko: '韓文' };
// 音軌偏好可選的語言；orig 是影片的原始語言（由 TMDB 得知）
const AUDIO_LANGS = ['orig', 'zh', 'yue', 'en', 'ja', 'ko', 'fr', 'de', 'es', 'it', 'th'];
const TAG = { 'zh-tw': 'zh-TW', 'zh-cn': 'zh-CN' };
const RETRY = 7 * 24 * 3600000; // 找不到時，隔多久才自動再查一次
const DEFAULTS = { osKey: '', osAuto: true, osLangs: null, // null：依介面語言
  tmdbKey: '', tmdbAuto: true, thumbs: true, audioLangs: [] };

module.exports = function library({ dir, version, grabFrame }) {
  const cfg = jsonFile(path.join(dir, 'settings.json'), DEFAULTS);
  const db = jsonFile(path.join(dir, 'library.json'), { items: {}, alias: {}, noSubs: {} });
  const covers = path.join(dir, 'covers');
  const os = opensubs(() => cfg.data.osKey, version);
  const tmdb = tmdbClient(() => cfg.data.tmdbKey);
  const keyOf = (file) => crypto.createHash('sha1').update(file.toLowerCase()).digest('hex').slice(0, 16);

  // ---------- 設定 ----------
  const subLangs = () => cfg.data.osLangs || (I18N.lang === 'en' ? ['en'] : ['zh-tw', 'zh-cn', 'en']);
  const mask = (k) => (k ? '••••' + k.slice(-4) : '');
  const settings = () => ({ osKey: mask(cfg.data.osKey), osAuto: cfg.data.osAuto, osLangs: subLangs(), tmdbKey: mask(cfg.data.tmdbKey), tmdbAuto: cfg.data.tmdbAuto, thumbs: cfg.data.thumbs, langs: LANGS, audioLangs: cfg.data.audioLangs, audioChoices: AUDIO_LANGS });
  async function setSettings(o) {
    for (const k of ['osAuto', 'tmdbAuto', 'thumbs']) if (typeof o[k] === 'boolean') cfg.data[k] = o[k];
    if (Array.isArray(o.osLangs)) { const l = [...new Set(o.osLangs.filter((x) => LANGS[x]))]; if (l.length) cfg.data.osLangs = l; }
    if (Array.isArray(o.audioLangs)) cfg.data.audioLangs = [...new Set(o.audioLangs.filter((x) => AUDIO_LANGS.includes(x)))];
    // 金鑰先試用過才儲存；空字串代表移除
    if (typeof o.osKey === 'string') { const k = o.osKey.trim(); if (k) await os.test(k); cfg.data.osKey = k; db.data.noSubs = {}; }
    if (typeof o.tmdbKey === 'string') {
      const k = o.tmdbKey.trim();
      if (k) await tmdb.test(k);
      cfg.data.tmdbKey = k;
      for (const [id, m] of Object.entries(db.data.items)) if (m.state === 'none' && !m.manual) delete db.data.items[id];
    }
    cfg.flush(); db.save();
    return settings();
  }

  // ---------- 字幕 ----------
  const fallbackDir = (file) => path.join(dir, 'subs', keyOf(file));
  async function saveSub(file, lang, body) {
    const text = subsLib.decode(body).text;
    if (!subsLib.parse(text).cues.length) throw new Error(t('下載的字幕是空的或格式不正確'));
    const base = `${path.basename(file, path.extname(file))}.${TAG[lang] || lang}`;
    for (const d of [path.dirname(file), fallbackDir(file)]) {
      try {
        if (d !== path.dirname(file)) await fsp.mkdir(d, { recursive: true });
        for (let i = 1; i < 100; i++) {
          const f = path.join(d, `${base}${i > 1 ? '.' + i : ''}.srt`);
          try { await fsp.writeFile(f, text, { encoding: 'utf8', flag: 'wx' }); return f; } // wx：絕不覆蓋既有檔案
          catch (e) { if (e.code !== 'EEXIST') throw e; }
        }
      } catch (e) { if (d !== path.dirname(file)) throw e; console.error('[字幕改存到程式資料夾]', e.code || e.message); }
    }
    throw new Error(t('字幕無法儲存'));
  }
  const context = (file) => { const m = db.data.items[keyOf(file)]; return { p: parse(file), meta: m && m.state === 'ok' ? m : null }; };
  async function subsSearch(file, query, lang) {
    const { p, meta } = context(file);
    const languages = lang ? [lang] : subLangs();
    const list = await os.find(p, { hash: query === undefined ? await os.movieHash(file).catch(() => null) : null, languages, meta, query });
    return { query: query ?? (p.title || (meta && meta.original) || ''), list: opensubs.rank(list, languages, path.basename(file)).slice(0, 60) };
  }
  async function subsDownload(file, fileId, lang) {
    const r = await os.download(fileId);
    const f = await saveSub(file, lang, r.body);
    delete db.data.noSubs[keyOf(file)]; db.save();
    return { sub: { id: 'file:' + f, label: path.basename(f), match: true, ass: false }, remaining: r.remaining, elsewhere: path.dirname(f) !== path.dirname(file) };
  }
  async function subsAuto(file) {
    if (!cfg.data.osKey || !cfg.data.osAuto) return { skipped: true };
    const k = keyOf(file), last = db.data.noSubs[k];
    if (last && Date.now() - last < RETRY) return { skipped: true };
    const { p, meta } = context(file);
    const languages = subLangs();
    const list = await os.find(p, { hash: await os.movieHash(file).catch(() => null), languages, meta });
    const best = opensubs.rank(list.filter((s) => opensubs.sure(s, p) && s.parts === 1 && !s.machine), languages, path.basename(file))[0];
    if (!best) { db.data.noSubs[k] = Date.now(); db.save(); return { found: false }; }
    return { found: true, exact: best.hash, lang: LANGS[best.lang] || best.lang, ...(await subsDownload(file, best.fileId, best.lang)) };
  }

  // ---------- 封面與介紹 ----------
  const pub = (file, m) => (m ? { file, state: m.state, lang: m.lang || '', cover: m.cover || null, title: m.title, original: m.original, year: m.year, runtime: m.runtime, genres: m.genres, overview: m.overview, season: m.season, episode: m.episode, episodeTitle: m.episodeTitle, type: m.type } : { file });
  async function thumb(file, k) {
    if (!cfg.data.thumbs) return null;
    const name = `t-${k}.jpg`, f = path.join(covers, name);
    if (!fs.existsSync(f)) { await fsp.mkdir(covers, { recursive: true }); await grabFrame(file, f).catch((e) => console.error('[縮圖]', e.message)); }
    return fs.existsSync(f) ? name : null;
  }
  async function apply(file, type, id, extra = {}) {
    const m = await tmdb.details(type, id, parse(file));
    if (m.poster) {
      const name = `${type}-${id}.jpg`, f = path.join(covers, name);
      try {
        if (!fs.existsSync(f)) { await fsp.mkdir(covers, { recursive: true }); await fsp.writeFile(f, await tmdb.poster(m.poster)); }
        m.cover = name;
      } catch (e) { console.error('[封面]', e.message); }
    }
    const k = keyOf(file);
    if (!m.cover) m.cover = await thumb(file, k);
    db.data.items[k] = { ...m, state: 'ok', ui: I18N.lang, at: Date.now(), ...extra };
    db.save();
    return pub(file, db.data.items[k]);
  }
  const running = new Map(); // 同一個檔案不重複處理
  function metaFetch(file) {
    const k = keyOf(file);
    if (!running.has(k)) running.set(k, metaInner(file, k).finally(() => running.delete(k)));
    return running.get(k);
  }
  async function metaInner(file, k) {
    const old = db.data.items[k];
    if (old && old.state === 'ok') {
      // 換了介面語言，或 1.6.0 以前存的資料沒有原始語言，重抓一次
      if ((old.lang === undefined || (old.ui || 'zh-TW') !== I18N.lang) && cfg.data.tmdbKey) { try { return await apply(file, old.type, old.id, { manual: old.manual }); } catch { /* 連不上就先用舊的 */ } }
      return pub(file, old);
    }
    let state = 'none', error;
    const due = !old || (!old.manual && Date.now() - old.at > RETRY) || old.state === 'local';
    if (cfg.data.tmdbKey && cfg.data.tmdbAuto && due) {
      const p = parse(file);
      try {
        const hit = (p.title && db.data.alias[norm(p.title) + (p.tv ? '|tv' : '|' + (p.year || ''))]) || (await tmdb.match(p));
        if (hit) return await apply(file, hit.type, hit.id);
      } catch (e) { if (!e.temporary) console.error('[影片資料]', e.message); state = 'local'; error = e.message; } // 暫時性錯誤，下次再試
    } else if (!old) state = 'local';
    else state = old.state;
    db.data.items[k] = { ...(old || {}), state, at: due || !old ? Date.now() : old.at, cover: await thumb(file, k) };
    db.save();
    return { ...pub(file, db.data.items[k]), error };
  }

  return {
    settings, setSettings, subsSearch, subsDownload, subsAuto, fallbackDir, metaFetch,
    known: (files) => files.map((f) => pub(f, db.data.items[keyOf(f)])),
    // 影集各集共用的識別名稱，用來沿用音軌語言
    series: (file) => { const p = parse(file); return p.tv && p.title ? norm(p.title) : null; },
    parse: (file) => { const p = parse(file); return { title: p.title, tv: p.tv, year: p.year }; },
    metaSearch: async (query, type) => tmdb.search(type === 'tv' ? 'tv' : 'movie', query),
    async metaSet(file, type, id) {
      if (!['tv', 'movie'].includes(type) || !Number.isInteger(id)) throw new Error(t('參數錯誤'));
      const p = parse(file);
      if (p.title) db.data.alias[norm(p.title) + (p.tv ? '|tv' : '|' + (p.year || ''))] = { type, id }; // 同一部影集的其他集數跟著套用
      return apply(file, type, id, { manual: true });
    },
    async metaClear(file) {
      const k = keyOf(file), p = parse(file);
      delete db.data.alias[norm(p.title) + (p.tv ? '|tv' : '|' + (p.year || ''))];
      db.data.items[k] = { state: 'none', manual: true, at: Date.now(), cover: await thumb(file, k) };
      db.save();
      return pub(file, db.data.items[k]);
    },
    coverPath: (name) => (/^[a-z0-9-]+\.jpg$/.test(name) ? path.join(covers, name) : null),
    coverOf: (file) => { const m = db.data.items[keyOf(file)]; return m && m.cover ? path.join(covers, m.cover) : null; },
    flush: () => { db.flush(); },
  };
};
module.exports.LANGS = LANGS;
