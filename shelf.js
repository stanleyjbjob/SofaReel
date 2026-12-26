'use strict';
// 歷史紀錄、收藏與每部影片的位置和選擇。放在伺服器，上鎖的部分才不會留在網頁裡
const path = require('path');
const jsonFile = require('./jsonfile');

const KV = /^(pos|subs|audio|aseries)\.\S/;
const MAX = 200;
module.exports = function shelf({ dir, can, series }) {
  const db = jsonFile(path.join(dir, 'shelf.json'), { recent: [], favs: [], kv: {} });
  const d = db.data;
  const okRecent = (r) => r && typeof r.file === 'string' && typeof r.key === 'string' && typeof r.name === 'string';
  const okFav = (f) => f && typeof f.path === 'string' && typeof f.name === 'string';
  const clean = (r) => ({ file: r.file, name: r.name, key: r.key, duration: +r.duration || 1, at: +r.at || 0 });
  // 清掉沒有對應影片的項目；影集語言只要還看過其中一集就留著
  function tidy() {
    d.recent.sort((a, b) => b.at - a.at); d.recent.length = Math.min(d.recent.length, MAX);
    const keys = new Set(d.recent.map((r) => r.key)), names = new Set(d.recent.map((r) => series(r.file)));
    for (const k of Object.keys(d.kv)) { const i = k.indexOf('.'), id = k.slice(i + 1); if (!(k.startsWith('aseries.') ? names : keys).has(id)) delete d.kv[k]; }
  }
  return {
    view() {
      const recent = d.recent.filter((r) => can(r.file)), out = { recent, favs: d.favs.filter((f) => can(f.path)) };
      const keys = new Set(recent.map((r) => r.key)), names = new Set(recent.map((r) => series(r.file)));
      for (const [k, x] of Object.entries(d.kv)) { const i = k.indexOf('.'); if ((k.startsWith('aseries.') ? names : keys).has(k.slice(i + 1))) out[k] = x; }
      return out;
    },
    // 只送有變動的部分，網頁看不到的上鎖項目不會被蓋掉
    put({ recent, forget, fav, unfav, kv, old }) {
      if (okRecent(recent)) d.recent = [clean(recent), ...d.recent.filter((r) => r.file !== recent.file)];
      if (okFav(fav) && !d.favs.some((f) => f.path === fav.path)) d.favs.push({ path: fav.path, name: fav.name });
      if (typeof unfav === 'string') d.favs = d.favs.filter((f) => f.path !== unfav);
      if (kv) for (const [k, x] of Object.entries(kv)) if (KV.test(k) && k.length < 400) d.kv[k] = x;
      if (old) { // 1.7.0 以前存在瀏覽器裡的紀錄
        for (const r of (old.recent || []).filter(okRecent)) if (!d.recent.some((x) => x.file === r.file)) d.recent.push(clean(r));
        for (const f of (old.favs || []).filter(okFav)) if (!d.favs.some((x) => x.path === f.path)) d.favs.push({ path: f.path, name: f.name });
        for (const [k, x] of Object.entries(old.kv || {})) if (KV.test(k) && !(k in d.kv)) d.kv[k] = x;
      }
      if (Array.isArray(forget)) { const s = new Set(forget); d.recent = d.recent.filter((r) => !s.has(r.file)); }
      if (recent || forget || old) tidy();
      if (forget) db.flush(); else db.save();
    },
    flush: () => db.flush(),
  };
};
