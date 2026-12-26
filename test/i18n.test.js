'use strict';
// 確認每一段顯示給使用者的文字都有英文，而且沒有漏掉沒包 t() 的中文
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs'), path = require('path');
const I18N = require('../public/i18n');
const en = require('../public/lang/en');
const audio = require('../public/audio');
const library = require('../library');

const root = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');
const CJK = /[\u4e00-\u9fff]/;
const FILES = ['public/app.js', 'public/audio.js', 'server.js', 'library.js', 'guard.js', 'updater.js', 'opensubs.js', 'tmdb.js', 'net.js'];
const T = /\bt\('((?:[^'\\]|\\.)*)'/g;
const unescape = (s) => s.replace(/\\n/g, '\n').replace(/\\'/g, "'");

function keys() {
  const out = new Set();
  for (const f of FILES) for (const m of read(f).matchAll(T)) if (CJK.test(m[1])) out.add(unescape(m[1]));
  for (const o of [audio.FIX, audio.CH, library.LANGS]) for (const v of Object.values(o)) if (CJK.test(v)) out.add(v);
  let h = read('public/index.html').replace(/<!--[\s\S]*?-->|<style>[\s\S]*?<\/style>|<script[\s\S]*?<\/script>/g, '');
  h = h.replace(/<(\w+)([^>]*) data-h>([\s\S]*?)<\/\1>/g, (_, tag, a, inner) => { out.add(I18N.squeeze(inner)); return ''; });
  for (const m of h.matchAll(/(?:data-tip|aria-label|placeholder)="([^"]*)"/g)) if (CJK.test(m[1])) out.add(m[1]);
  for (const m of h.matchAll(/>([^<]+)</g)) if (CJK.test(m[1])) out.add(I18N.squeeze(m[1]));
  return out;
}
const vars = (s) => [...s.matchAll(/\{(\w+)/g)].map((m) => m[1]).sort();

test('每段文字都有英文', () => {
  assert.deepEqual([...keys()].filter((k) => !en[k]), []);
});
test('字典沒有多餘或參數不符的項目', () => {
  const k = keys();
  assert.deepEqual(Object.keys(en).filter((x) => !k.has(x)), []);
  for (const [zh, e] of Object.entries(en)) {
    assert.ok(!CJK.test(e), `譯文裡有中文：${e}`);
    assert.deepEqual([...new Set(vars(e))], [...new Set(vars(zh))], zh);
  }
});
test('程式裡沒有漏包 t() 的中文', () => {
  const allow = /console\.|SofaReel 沙發放映室|subs\?\|subtitles|cht\|tc\|zh|isAside|導評\|評論|'zh-tw': |FIX = |CH = |未預期錯誤|播放器已經在執行|找不到區網|轉碼器：|無法啟動/;
  const bad = [];
  for (const f of FILES) read(f).split('\n').forEach((line, i) => {
    const code = line.replace(/\/\*.*?\*\//g, '').replace(/(^|\s)\/\/\s.*$/, '').replace(T, '').replace(/\/\/ .*$/, '');
    if (CJK.test(code) && !allow.test(line)) bad.push(`${f}:${i + 1} ${line.trim().slice(0, 100)}`);
  });
  assert.deepEqual(bad, []);
});
test('參數與複數', () => {
  const old = I18N.lang;
  I18N.lang = 'en';
  assert.equal(I18N.t('{n} 部影片', { n: 1 }), '1 video');
  assert.equal(I18N.t('{n} 部影片', { n: 0 }), '0 videos');
  assert.equal(audio.trackName({ lang: 'kor' }, 0), 'Korean');
  I18N.lang = old;
  assert.equal(I18N.t('{n} 部影片', { n: 2 }), '2 部影片');
  assert.equal(I18N.resolve('auto', 'zh-HK'), 'zh-TW');
  assert.equal(I18N.resolve('auto', 'ja-JP'), 'en');
  assert.equal(I18N.resolve('en', 'zh-TW'), 'en');
});
if (process.env.LIST) console.log([...keys()].filter((k) => !en[k]).map((k) => JSON.stringify(k)).join('\n'));
test('更新說明依語言分開', () => {
  const { notesFor } = require('../updater');
  assert.equal(notesFor('- 甲\n\n### English\n\n- A', 'en'), '- A');
  assert.equal(notesFor('- 甲\n\n### English\n\n- A', 'zh-TW'), '- 甲');
  assert.equal(notesFor('- 甲', 'en'), '- 甲');
  const two = '## 2.0.0\n\n- 乙\n\n### English\n\n- B\n\n## 1.9.0\n\n- 甲\n\n### English\n\n- A';
  assert.equal(notesFor(two, 'en'), '2.0.0\n\n- B\n\n1.9.0\n\n- A');
  assert.equal(notesFor(two, 'zh-TW'), '2.0.0\n\n- 乙\n\n1.9.0\n\n- 甲');
});
