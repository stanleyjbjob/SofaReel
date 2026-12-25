'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { langCode, langName, trackName, trackInfo, pickAudio } = require('../public/audio');

test('語言代碼轉中文名稱', () => {
  assert.deepEqual(['kor', 'eng', 'jpn', 'chi', 'zho', 'zh-TW', 'yue', 'und', '', 'xx1'].map((c) => langName(langCode(c))), ['韓文', '英文', '日文', '中文', '中文', '中文', '粵語', '', '', '']);
  for (const c of ['fre', 'fra', 'fr']) assert.equal(langCode(c), 'fr');
  assert.match(langName(langCode('ger')), /德/);
});
test('音軌名稱', () => {
  assert.equal(trackName({ lang: 'kor' }, 0), '韓文');
  assert.equal(trackName({ lang: 'chi', title: '國語' }, 0), '中文・國語');
  assert.equal(trackName({}, 1), '第 2 軌');
  assert.equal(trackName({ lang: 'eng', title: 'Commentary' }, 1), '英文・Commentary（講評或口述）');
  assert.equal(trackInfo({ channels: 6, codec: 'ac3' }), '5.1 聲道・AC3');
});
const T = [{ lang: 'eng', title: 'Commentary' }, { lang: 'eng' }, { lang: 'kor', default: 1 }, { lang: 'chi' }];
test('自動選擇', () => {
  assert.equal(pickAudio(T), 2);
  assert.equal(pickAudio(T, { prefs: ['en'] }), 1, '避開講評音軌');
  assert.equal(pickAudio(T, { prefs: ['ja', 'zh'] }), 3);
  assert.equal(pickAudio(T, { prefs: ['orig', 'zh'], original: 'ko' }), 2);
  assert.equal(pickAudio(T, { prefs: ['orig', 'zh'] }), 3, '不知道原音時用下一順位');
  assert.equal(pickAudio(T, { series: { lang: 'zh', title: '' }, prefs: ['en'] }), 3);
  assert.equal(pickAudio(T, { saved: { i: 0, lang: 'en' }, series: { lang: 'zh', title: '' } }), 0, '使用者選過的優先');
  assert.equal(pickAudio(T, { saved: { i: 9, lang: 'en' } }), 2);
  assert.equal(pickAudio([]), 0);
  assert.equal(pickAudio([{}, {}], { series: { lang: '', title: '' } }), 0, '沒有語言標示時不亂套用');
});
