'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs'), os = require('os'), path = require('path');
const { sure, rank, movieHash } = require('../opensubs');
const { parse } = require('../naming');

const s = (o) => ({ fileId: 1, lang: 'en', release: '', names: [], year: null, season: null, episode: null, downloads: 0, parts: 1, ...o });
test('自動套用的把握', () => {
  const m = parse('/x/Parasite.2019.1080p.mkv'), t = parse('/x/Dark.S01E02.mkv');
  assert.ok(sure(s({ hash: true }), m));
  assert.ok(sure(s({ names: ['Parasite'], year: 2019 }), m));
  assert.ok(!sure(s({ names: ['Parasite'], year: 1982 }), m));
  assert.ok(!sure(s({ names: ['Parasite Doll'], year: 2019 }), m));
  assert.ok(sure(s({ names: ['Dark'], season: 1, episode: 2 }), t));
  assert.ok(!sure(s({ names: ['Dark'], season: 1, episode: 3 }), t));
});
test('排序：語言優先，再看雜湊與版本', () => {
  const r = rank([s({ fileId: 1, downloads: 9999 }), s({ fileId: 2, lang: 'zh-tw', release: 'Parasite 720p WEB' }), s({ fileId: 3, lang: 'zh-tw', release: 'Parasite 2019 1080p BluRay' }), s({ fileId: 4, lang: 'zh-tw', hash: true })], ['zh-tw', 'en'], 'Parasite.2019.1080p.BluRay.mkv');
  assert.deepEqual(r.map((x) => x.fileId), [4, 3, 2, 1]);
});
test('檔案雜湊', async () => {
  const f = path.join(os.tmpdir(), 'sofareel-hash-test');
  const b = Buffer.alloc(200000); b.writeBigUInt64LE(5n, 0); b.writeBigUInt64LE(0xffffffffffffffffn, 199992);
  fs.writeFileSync(f, b);
  assert.equal(await movieHash(f), (200000n + 5n - 1n).toString(16).padStart(16, '0'));
  fs.rmSync(f);
});
