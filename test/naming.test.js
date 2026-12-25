'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { parse, specific } = require('../naming');

const cases = {
  'Parasite.2019.1080p.BluRay.x264-GRP.mkv': ['Parasite', 2019, null, null],
  '寄生上流 Parasite (2019) [1080p].mkv': ['寄生上流 Parasite', 2019, null, null],
  '1917.2019.2160p.mkv': ['1917', 2019, null, null],
  '2012 (2009).mp4': ['2012', 2009, null, null],
  'Blade.Runner.2049.2017.mkv': ['Blade Runner 2049', 2017, null, null],
  'Breaking.Bad.S02E05.720p.mkv': ['Breaking Bad', null, 2, 5],
  '魷魚遊戲 第二季 第三集.mp4': ['魷魚遊戲', null, 2, 3],
  '孤單又燦爛的神 E07.mkv': ['孤單又燦爛的神', null, 1, 7],
  '[Group][葬送的芙莉蓮][05][1080p][繁中].mp4': ['葬送的芙莉蓮', null, 1, 5],
  '[SubsPlease] Sousou no Frieren - 05 (1080p) [ABCD1234].mkv': ['Sousou no Frieren', null, 1, 5],
};
for (const [f, want] of Object.entries(cases)) test(f, () => {
  const p = parse('/影片/' + f);
  assert.deepEqual([p.title, p.year, p.season, p.episode], want);
  assert.ok(specific(p));
});
test('檔名沒有片名時看資料夾', () => {
  let p = parse('/影集/Dark (2017)/Season 2/S02E03.mkv');
  assert.deepEqual([p.title, p.season, p.episode], ['Dark', 2, 3]);
  p = parse('/影集/機智醫生生活/第二季/04.mp4');
  assert.deepEqual([p.title, p.season, p.episode], ['機智醫生生活', 2, 4]);
});
test('不夠明確的檔名不自動比對', () => {
  for (const f of ['test.mp4', 'IMG_1234.mov', 'a.mkv']) assert.equal(specific(parse('/x/' + f)), false, f);
  assert.deepEqual(parse('/x/寄生上流 Parasite 2019.mkv').queries, ['寄生上流 Parasite', '寄生上流', 'Parasite']);
});
