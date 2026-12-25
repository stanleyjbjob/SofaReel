'use strict';
// 音軌名稱與自動選擇。瀏覽器與測試共用
(function (root) {
  // 影片檔常用的 ISO 639-2/B 代碼，瀏覽器只認得 /T 那一組
  const B = { chi: 'zh', cmn: 'zh', ger: 'de', fre: 'fr', dut: 'nl', cze: 'cs', gre: 'el', per: 'fa', rum: 'ro', slo: 'sk', may: 'ms', ice: 'is', bur: 'my', geo: 'ka', mac: 'mk', tib: 'bo', wel: 'cy', alb: 'sq', arm: 'hy', baq: 'eu', mao: 'mi' };
  function langCode(tag) {
    const t = String(tag || '').toLowerCase().split(/[-_]/)[0];
    if (!/^[a-z]{2,3}$/.test(t) || ['und', 'unk', 'mis', 'zxx', 'mul'].includes(t)) return '';
    if (B[t]) return B[t];
    try { return Intl.getCanonicalLocales(t)[0].toLowerCase(); } catch { return ''; }
  }
  const FIX = { zh: '中文', yue: '粵語', en: '英文', ja: '日文', ko: '韓文' };
  let names = null;
  function langName(code) {
    if (!code) return '';
    if (FIX[code]) return FIX[code];
    try { names = names || new Intl.DisplayNames(['zh-Hant-TW'], { type: 'language' }); return names.of(code); } catch { return code; }
  }
  const CH = { 1: '單聲道', 2: '雙聲道', 6: '5.1 聲道', 7: '6.1 聲道', 8: '7.1 聲道' };
  const CODEC = { eac3: 'E-AC3', truehd: 'TrueHD', opus: 'Opus', vorbis: 'Vorbis' };
  const isAside = (a) => !!a.aside || /comment|導評|评论|評論|導演講評|descri|口述/i.test(a.title || '');
  function trackName(a, i) {
    const lang = langName(langCode(a.lang)), title = String(a.title || '').trim();
    const head = [lang, title && title !== lang && title].filter(Boolean).join('・') || `第 ${i + 1} 軌`;
    return head + (isAside(a) && !/導評|評論|评论|口述/.test(title) ? '（講評或口述）' : '');
  }
  const trackInfo = (a) => [CH[a.channels] || `${a.channels} 聲道`, CODEC[a.codec] || String(a.codec || '').replace(/^pcm_.*/, 'pcm').toUpperCase()].join('・');

  // 這部片選過的 → 同一部影集選過的語言 → 偏好的語言順序 → 檔案標示的預設音軌 → 第一軌
  function pickAudio(tracks, { saved, series, prefs = [], original } = {}) {
    if (saved && tracks[saved.i] && langCode(tracks[saved.i].lang) === saved.lang) return saved.i;
    const main = tracks.map((a, i) => ({ a, i, lang: langCode(a.lang) })).filter((x) => !isAside(x.a));
    if (series) {
      const same = tracks.map((a, i) => ({ a, i })).filter((x) => langCode(x.a.lang) === series.lang && (series.lang || series.title));
      const hit = same.find((x) => (x.a.title || '') === series.title) || same.find((x) => !isAside(x.a));
      if (hit) return hit.i;
    }
    for (const p of prefs) {
      const want = p === 'orig' ? langCode(original) : p;
      const hit = want && main.find((x) => x.lang === want);
      if (hit) return hit.i;
    }
    const def = main.find((x) => x.a.default) || main[0];
    return def ? def.i : 0;
  }
  const api = { langCode, langName, trackName, trackInfo, pickAudio, isAside };
  if (typeof module !== 'undefined') module.exports = api; else root.AudioTracks = api;
})(this);
