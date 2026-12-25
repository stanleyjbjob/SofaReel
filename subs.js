'use strict';
// 字幕：編碼判斷、SRT / VTT / ASS 解析、輸出 WebVTT

const COMMON_TRAD = new Set('的一是不了在人有我他這們來到時大地為子中你說生國年著就那和要她出也得裡後自以會家可下而過天去能對小多然於心學麼之都好看起發當沒成只如事把還用第樣道想作種開美總從無情己面最女但現前些所同日手又行意動方期它頭經長兒回位分愛老因很給名法間斯知世什兩次使身者被高已親其進此話常與活正感見明問力理爾點文幾定本公特做外孩相西果走將月十實向聲車全信重三機工物氣每並別真打太新比才便夫再書部水像眼等體卻加電主界門利海受聽表德少克代員許先口由死安寫性馬光白或住難望教命花結樂色嗎吧啊呢誰請謝喔');
const COMMON_SIMP = new Set('的一是不了在人有我他这们来到时大地为子中你说生国年着就那和要她出也得里后自以会家可下而过天去能对小多然于心学么之都好看起发当没成只如事把还用第样道想作种开美总从无情己面最女但现前些所同日手又行意动方期它头经长儿回位分爱老因很给名法间斯知世什两次使身者被高已亲其进此话常与活正感见明问力理尔点文几定本公特做外孩相西果走将月十实向声车全信重三机工物气每并别真打太新比才便夫再书部水像眼等体却加电主界门利海受听表德少克代员许先口由死安写性马光白或住难望教命花结乐色吗吧啊呢谁请谢');

function decodeWith(buf, enc) {
  return new TextDecoder(enc).decode(buf);
}

// 分數＝該語言常用字在非 ASCII 字元中的比例，再扣掉解碼錯誤
function score(text, enc) {
  let total = 0, hit = 0, bad = 0;
  for (const ch of text) {
    const c = ch.codePointAt(0);
    if (c < 0x80) continue;
    total++;
    if (c === 0xfffd || (c >= 0xe000 && c <= 0xf8ff)) { bad++; continue; }
    if (enc === 'big5') { if (COMMON_TRAD.has(ch)) hit++; }
    else if (enc === 'gb18030') { if (COMMON_SIMP.has(ch)) hit++; }
    // 韓文、日文假名幾乎整篇都是，門檻放低一點避免壓過中文
    else if (enc === 'euc-kr') { if (c >= 0xac00 && c <= 0xd7a3) hit += 0.6; else if (c >= 0x4e00 && c <= 0x9fff) hit -= 0.5; }
    else if (enc === 'shift_jis') { if (c >= 0x3041 && c <= 0x30fe) hit += 0.9; else if (c >= 0xff61 && c <= 0xff9f) hit -= 0.5; }
  }
  return total ? (hit - bad * 3) / total : 0;
}

function decode(buf, forced) {
  if (forced && forced !== 'auto') return { text: decodeWith(buf, forced), encoding: forced };
  if (buf[0] === 0xff && buf[1] === 0xfe) return { text: decodeWith(buf, 'utf-16le'), encoding: 'utf-16le' };
  if (buf[0] === 0xfe && buf[1] === 0xff) return { text: decodeWith(buf, 'utf-16be'), encoding: 'utf-16be' };
  try {
    return { text: new TextDecoder('utf-8', { fatal: true }).decode(buf), encoding: 'utf-8' };
  } catch { /* 不是 UTF-8 */ }
  let best = null;
  for (const enc of ['big5', 'gb18030', 'euc-kr', 'shift_jis']) {
    const text = decodeWith(buf, enc);
    const s = score(text, enc);
    if (!best || s > best.s) best = { s, text, encoding: enc };
  }
  return { text: best.text, encoding: best.encoding };
}

const toSec = (h, m, s, f) => (+h || 0) * 3600 + +m * 60 + +s + +('0.' + (f || '0'));

function cleanTags(s) {
  return s
    .replace(/\{\\[^}]*\}/g, '')
    .replace(/<\/?[a-zA-Z][^>]*>/g, '')
    .replace(/<\d[\d:.]*>/g, '')
    .replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')
    .split('\n').map((l) => l.trim()).filter(Boolean).join('\n');
}

function parseSrtVtt(text) {
  const lines = text.split('\n');
  const re = /^\s*(?:(\d+):)?(\d{1,2}):(\d{1,2})[.,](\d{1,3})\s*-->\s*(?:(\d+):)?(\d{1,2}):(\d{1,2})[.,](\d{1,3})/;
  const cues = [];
  let cur = null;
  const flush = (dropIndex) => {
    if (!cur) return;
    // 有些檔案段落間沒有空行，下一段的序號會黏在最後
    if (dropIndex && cur.buf.length > 1 && /^\s*\d+\s*$/.test(cur.buf[cur.buf.length - 1])) cur.buf.pop();
    const t = cleanTags(cur.buf.join('\n'));
    if (t && cur.e > cur.s) cues.push({ s: cur.s, e: cur.e, t });
    cur = null;
  };
  for (const line of lines) {
    const m = re.exec(line);
    if (m) {
      flush(true);
      cur = { s: toSec(m[1], m[2], m[3], m[4]), e: toSec(m[5], m[6], m[7], m[8]), buf: [] };
    } else if (cur) {
      if (line.trim() === '') { if (cur.buf.length) flush(false); } else cur.buf.push(line);
    }
  }
  flush(false);
  return cues;
}

function parseAss(text) {
  let fmt = ['layer', 'start', 'end', 'style', 'name', 'marginl', 'marginr', 'marginv', 'effect', 'text'];
  let inEvents = false;
  const cues = [];
  const time = (v) => {
    const m = /(\d+):(\d+):(\d+)(?:[.:](\d+))?/.exec(v || '');
    return m ? toSec(m[1], m[2], m[3], m[4]) : NaN;
  };
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (line.startsWith('[')) { inEvents = /^\[events\]/i.test(line); continue; }
    if (!inEvents) continue;
    if (/^format:/i.test(line)) {
      fmt = line.slice(7).split(',').map((x) => x.trim().toLowerCase());
    } else if (/^dialogue:/i.test(line)) {
      const parts = line.slice(9).split(',');
      const f = parts.slice(0, fmt.length - 1);
      f.push(parts.slice(fmt.length - 1).join(','));
      const get = (k) => f[fmt.indexOf(k)];
      const body = get('text') || '';
      if (/\{[^}]*\\p[1-9]/.test(body)) continue; // 向量繪圖，不是文字
      const s = time(get('start')), e = time(get('end'));
      const t = cleanTags(body.replace(/\{[^}]*\}/g, '').replace(/\\N/g, '\n').replace(/\\n/g, ' ').replace(/\\h/g, ' '));
      if (t && e > s) cues.push({ s, e, t });
    }
  }
  return cues;
}

function parse(text) {
  text = text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const isAss = /^\s*\[(script info|v4\+? styles|events)\]/im.test(text);
  const cues = (isAss ? parseAss(text) : parseSrtVtt(text)).sort((a, b) => a.s - b.s || a.e - b.e);
  // 特效字幕常把同一句疊好幾層，只留一份
  const out = [];
  const seen = new Set();
  for (const c of cues) {
    const k = c.s.toFixed(2) + '|' + c.e.toFixed(2) + '|' + c.t;
    if (!seen.has(k)) { seen.add(k); out.push(c); }
  }
  return { format: isAss ? 'ass' : 'srt', cues: out };
}

// 把（最多）兩份字幕依時間切段合併：每段只有一個 cue，主字幕在上、副字幕在下，電視上不會亂跳順序
function merge(primary, offP, secondary, offS) {
  const ev = [];
  const add = (cues, off, k) => cues.forEach((c, i) => {
    const s = Math.max(0, c.s + off), e = c.e + off;
    if (e > s) { ev.push([s, 1, k, i, c.t]); ev.push([e, 0, k, i, c.t]); }
  });
  add(primary || [], offP || 0, 0);
  add(secondary || [], offS || 0, 1);
  ev.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const active = [new Map(), new Map()];
  const out = [];
  let last = 0;
  for (const [t, on, k, i, text] of ev) {
    if (t - last > 0.001) {
      const p = [...active[0].values()].join('\n'), s = [...active[1].values()].join('\n');
      if (p || s) {
        const prev = out[out.length - 1];
        if (prev && prev.e === last && prev.p === p && prev.q === s) prev.e = t;
        else out.push({ s: last, e: t, p, q: s });
      }
      last = t;
    }
    if (on) active[k].set(i, text); else active[k].delete(i);
  }
  return out;
}

function ts(sec) {
  const ms = Math.round(sec * 1000);
  const p = (n, w = 2) => String(n).padStart(w, '0');
  return `${p(Math.floor(ms / 3600000))}:${p(Math.floor(ms / 60000) % 60)}:${p(Math.floor(ms / 1000) % 60)}.${p(ms % 1000, 3)}`;
}

function toVtt(merged) {
  const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  return 'WEBVTT\n\n' + merged
    .map((c) => `${ts(c.s)} --> ${ts(c.e)}\n${esc([c.p, c.q].filter(Boolean).join('\n'))}\n`)
    .join('\n');
}

module.exports = { decode, parse, merge, toVtt };
