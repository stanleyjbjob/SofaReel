'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const subs = require('../subs');

test('SRT：移除標籤、段落間缺空行也能分開', () => {
  const { cues } = subs.parse('1\r\n00:00:01,000 --> 00:00:04,000\r\n<i>第一句</i>\r\n2\r\n00:00:05,000 --> 00:00:09,500\r\n第二句\r\n第二行\r\n');
  assert.deepEqual(cues, [{ s: 1, e: 4, t: '第一句' }, { s: 5, e: 9.5, t: '第二句\n第二行' }]);
});

test('ASS：保留逗號與換行，略過繪圖與重複圖層', () => {
  const line = 'Dialogue: 0,0:00:01.00,0:00:02.50,Default,,0,0,0,,{\\pos(1,2)}你好,世界\\N第二行';
  const r = subs.parse(`[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\n${line}\n${line}\nDialogue: 0,0:00:01.00,0:00:02.00,Default,,0,0,0,,{\\p1}m 0 0 l 1 1{\\p0}`);
  assert.equal(r.format, 'ass');
  assert.deepEqual(r.cues, [{ s: 1, e: 2.5, t: '你好,世界\n第二行' }]);
});

test('自動判斷編碼', () => {
  // 「我們走吧」Big5、「我们走吧」GB18030、「안녕하세요」EUC-KR、「こんにちは」Shift_JIS
  for (const [hex, enc, text] of [
    ['a7daadcca8aba761', 'big5', '我們走吧'], ['ced2c3c7d7dfb0c9', 'gb18030', '我们走吧'],
    ['bec8b3e7c7cfbcbcbfe4', 'euc-kr', '안녕하세요'], ['82b182f182c982bf82cd', 'shift_jis', 'こんにちは'],
  ]) assert.deepEqual(subs.decode(Buffer.from(hex, 'hex')), { text, encoding: enc });
  assert.equal(subs.decode(Buffer.from('你好')).encoding, 'utf-8');
});

test('雙字幕依時間合併，主字幕在上', () => {
  const m = subs.merge([{ s: 1, e: 4, t: '主' }], 0.5, [{ s: 1, e: 3, t: '副 <b>' }], 0);
  assert.deepEqual(m, [{ s: 1, e: 1.5, p: '', q: '副 <b>' }, { s: 1.5, e: 3, p: '主', q: '副 <b>' }, { s: 3, e: 4.5, p: '主', q: '' }]);
  assert.match(subs.toVtt(m), /00:00:01\.500 --> 00:00:03\.000\n主\n副 &lt;b&gt;\n/);
});
