'use strict';
// 從檔名猜片名、年份、季集，給字幕與影片資料搜尋使用
const path = require('path');

const JUNK = /(?:^|[\s\[(（【-])(?:\d{3,4}[pi]|[248]k|uhd|blu-?ray|bd(?:rip|remux)?|br-?rip|web-?(?:dl|rip)?|hdtv|hd-?rip|dvd(?:rip|scr)?|remux|x\.?26[45]|h[ .]?26[45]|hevc|avc|av1|xvid|divx|10bit|8bit|hdr(?:10)?|dts|aac|ac3|flac|truehd|atmos|ddp?\d?|nf|amzn|dsnp|hmax|proper|repack|extended|unrated|imax|繁中|簡中|简中|中字|內嵌|内嵌|內封|内封|雙語|双语|國語|国语|粵語|字幕|完結|完结|cht|chs|big5|gb)(?=$|[\s\])）】.-])/i;
const CJK = /[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]/;

const cnNum = (s) => {
  if (/^\d+$/.test(s)) return +s;
  const d = '零一二三四五六七八九';
  const m = /^([一二三四五六七八九])?(十)?([一二三四五六七八九])?$/.exec(s);
  if (!m) return NaN;
  return m[2] ? (m[1] ? d.indexOf(m[1]) : 1) * 10 + (m[3] ? d.indexOf(m[3]) : 0) : d.indexOf(m[1]);
};
const norm = (s) => String(s || '').normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');

// 找出「第幾季第幾集」以及它在字串中的位置
function episode(s) {
  let m;
  if ((m = /\bs(\d{1,2})[ .]?e[p]?(\d{1,3})\b/i.exec(s))) return { season: +m[1], episode: +m[2], at: m.index };
  if ((m = /\b(\d{1,2})x(\d{2,3})\b/i.exec(s))) return { season: +m[1], episode: +m[2], at: m.index };
  if ((m = /第\s*([\d一二三四五六七八九十]+)\s*季/.exec(s))) {
    const e = /第\s*([\d一二三四五六七八九十]+)\s*[集話话回]/.exec(s) || /\be[p]?\s?(\d{1,3})\b/i.exec(s);
    return { season: cnNum(m[1]), episode: e ? cnNum(e[1]) : null, at: Math.min(m.index, e ? e.index : Infinity) };
  }
  if ((m = /第\s*([\d一二三四五六七八九十]+)\s*[集話话回]/.exec(s))) return { season: null, episode: cnNum(m[1]), at: m.index };
  if ((m = /(?:^|[\s\[-])ep?\s?(\d{1,3})\b/i.exec(s))) return { season: null, episode: +m[1], at: m.index };
  return null;
}

function parseName(name) {
  // 「[字幕組][片名][01][1080p]」這種全用括號的命名
  const parts = [...name.matchAll(/[\[【]([^\]】]*)[\]】]/g)].map((m) => m[1].trim()).filter(Boolean);
  const outside = name.replace(/[\[【][^\]】]*[\]】]/g, ' ').trim();
  if (parts.length >= 3 && !outside) {
    const ep = parts.findIndex((x, i) => i > 0 && /^\d{1,3}(?:v\d)?$/.test(x));
    if (ep > 0) name = `${parts[ep - 1] === parts[0] && ep > 1 ? parts[1] : parts[Math.min(1, ep - 1)]} E${parts[ep].replace(/v\d$/, '')} ${parts.slice(ep + 1).join(' ')}`;
    else name = parts.slice(1).join(' ');
  } else if (outside && /^[\[【]/.test(name)) name = name.replace(/^[\[【][^\]】]*[\]】]\s*/, ''); // 開頭的字幕組名稱
  let s = name.replace(/[._]+/g, ' ').replace(/\s+/g, ' ').trim();
  // 「片名 - 05 [1080p]」
  s = s.replace(/\s-\s(\d{1,3})(?:v\d)?(?=\s*(?:$|[\[(【]))/, ' E$1');
  const ep = episode(s);
  let year = null, yearAt = Infinity;
  for (const m of s.matchAll(/(?:^|[\s(（\[])((?:19|20)\d{2})(?=$|[\s)）\]])/g)) {
    if (m.index === 0 && !/^[(（\[]/.test(s)) continue; // 開頭的數字多半是片名，例如 1917
    year = +m[1]; yearAt = m.index;
  }
  const j = JUNK.exec(s);
  const tagged = !!j;
  const cut = Math.min(yearAt, ep ? ep.at : Infinity, j ? j.index : Infinity, s.length);
  const title = s.slice(0, cut).replace(/[\s\-–—(（\[【]+$/, '').trim();
  return { title, year, season: ep ? ep.season : null, episode: ep ? ep.episode : null, tagged };
}

// 中英並列的片名拆開各搜一次
function queries(title) {
  const out = [title];
  if (CJK.test(title) && /[a-z]{2}/i.test(title)) {
    const cjk = title.split(/\s+/).filter((w) => CJK.test(w)).join(' ');
    const latin = title.replace(/[^\x20-\x7e]+/g, ' ').replace(/\s+/g, ' ').trim();
    out.push(cjk, latin);
  }
  return [...new Set(out.filter((q) => norm(q).length > 0))];
}

function parse(file) {
  const base = path.basename(file, path.extname(file));
  const p = parseName(base);
  let onlyNumber = /^\s*\d{1,3}\s*$/.test(base);
  if (onlyNumber) { p.episode = +base; p.title = ''; p.year = null; }
  // 檔名沒有片名（例如 S01E02.mkv、05.mp4），往上層資料夾找
  let dir = path.dirname(file);
  for (let i = 0; i < 2 && (!norm(p.title) || (p.episode !== null && p.season === null)); i++) {
    const d = path.basename(dir);
    const sm = /^(?:season|s)\s*(\d{1,2})$/i.exec(d) || /^第\s*([\d一二三四五六七八九十]+)\s*季$/.exec(d);
    if (sm) { if (p.season === null) p.season = cnNum(sm[1]); } else if (!norm(p.title) && d) {
      const q = parseName(d);
      p.title = q.title; p.year = p.year || q.year;
      if (p.season === null && q.season !== null) p.season = q.season;
    } else break;
    dir = path.dirname(dir);
  }
  if (p.episode !== null && p.season === null) p.season = 1;
  return { ...p, tv: p.episode !== null, queries: queries(p.title) };
}

// 單看檔名就足以自動比對嗎？「test.mp4」這種不算
function specific(p) {
  const n = norm(p.title);
  if (!n) return false;
  return p.tv || !!p.year || p.tagged || (CJK.test(n) && n.length >= 2);
}

module.exports = { parse, norm, specific };
