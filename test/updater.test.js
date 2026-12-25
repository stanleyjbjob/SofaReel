'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { compare, parseRelease, REPO } = require('../updater');

test('版本比較', () => {
  assert.ok(compare('1.10.0', '1.9.9') > 0);
  assert.ok(compare('v2.0.0', '1.9.9') > 0);
  assert.equal(compare('1.2.0', 'v1.2'), 0);
  assert.ok(compare('1.2.0', '1.2.1') < 0);
});

const release = (over) => ({ tag_name: 'v1.3.0', body: '說明', assets: [{ name: 'SofaReel-Setup.exe', size: 5, digest: 'sha256:' + 'a'.repeat(64), browser_download_url: `https://github.com/${REPO}/releases/download/v1.3.0/SofaReel-Setup.exe`, ...over }] });

test('只接受本專案、附有雜湊的安裝檔', () => {
  assert.equal(parseRelease(release()).sha256, 'a'.repeat(64));
  assert.ok(parseRelease(release()).url);
  assert.equal(parseRelease(release({ digest: null })).url, null);
  assert.equal(parseRelease(release({ browser_download_url: 'https://example.com/SofaReel-Setup.exe' })).url, null);
  assert.equal(parseRelease({ tag_name: 'v1.3.0', assets: [] }).url, null);
  assert.throws(() => parseRelease({ tag_name: '../x' }));
});
