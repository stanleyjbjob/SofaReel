'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs'), os = require('os'), path = require('path');
const guardian = require('../guard');
const shelving = require('../shelf');

function setup() {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'guard-')));
  for (const d of ['data', 'v/a/sub', 'v/ab', 'v/kids']) fs.mkdirSync(path.join(root, d), { recursive: true });
  const make = (o) => guardian({ dir: path.join(root, 'data'), ...o });
  return { p: (x) => path.join(root, x), make, g: make() };
}
const locked = { locked: true };

test('沒有 PIN 碼時全部放行', () => { const { g, p } = setup(); assert.ok(g.can(p('v/a'))); assert.equal(g.status().unlocked, true); });

test('上鎖包含子資料夾，不會誤鎖名稱相近的資料夾，也不能用連結或 .. 繞過', async () => {
  const { g, p, make } = setup();
  assert.throws(() => g.setLock(p('v/a'), true));
  await g.create('1234'); g.setLock(p('v/a'), true);
  assert.ok(g.can(p('v/a/x.mp4')));
  g.lock();
  fs.symlinkSync(p('v/a'), p('v/link'));
  for (const x of ['v/a', 'v/a/sub', 'v/a/sub/no-such.mp4', 'v/link', 'v/link/sub/x.mp4']) assert.ok(!g.can(p(x)), x);
  assert.ok(!g.can(p('v/ab') + '/../a/x.mp4'));
  for (const x of ['v', 'v/ab', 'v/ab/x.mp4']) assert.ok(g.can(p(x)), x);
  assert.equal(g.status().locks, undefined);
  for (const f of [() => g.setLock(p('v/a'), false), () => g.setKids(false), () => g.config({ hide: false }), () => g.check(p('v/a'))]) assert.throws(f, locked);
  await assert.rejects(g.create('9999'), locked);
  assert.ok(!make().can(p('v/a')), '重新啟動後仍然上鎖');
  assert.ok(!fs.readFileSync(p('data/lock.json'), 'utf8').includes('1234'));
  await g.unlock('1234'); assert.ok(g.can(p('v/a')));
});

test('兒童模式只看得到允許的資料夾，上鎖優先', async () => {
  const { g, p } = setup();
  await g.create('1234');
  assert.throws(() => g.setKids(true));
  g.setDir(p('v/kids'), true); g.setDir(p('v/a'), true); g.setLock(p('v/a/sub'), true);
  fs.symlinkSync(p('v/ab'), p('v/kids/out'));
  g.setKids(true);
  assert.equal(g.status().unlocked, false);
  assert.ok(g.can(p('v/kids/x.mp4')) && g.can(p('v/a/x.mp4')));
  for (const x of ['v', 'v/ab', 'v/a/sub', 'v/kids/out/x.mp4', 'data']) assert.ok(!g.can(p(x)), x);
  assert.throws(() => g.checkAdult(), locked);
});

test('PIN 碼錯誤會越等越久，重新啟動也不歸零', async () => {
  const { g, make } = setup();
  for (const bad of ['123', 'abcd', '1234567890123', undefined]) await assert.rejects(g.create(bad));
  await g.create('1234'); g.lock();
  await Promise.all([1, 2, 3].map(() => assert.rejects(g.unlock('0000'), /不正確/)));
  await assert.rejects(g.unlock('1234'), /請等/);
  await assert.rejects(make().unlock('1234'), /請等/);
});

test('變更與移除要輸入舊的 PIN 碼', async () => {
  const { g, p } = setup();
  await g.create('1234'); g.setLock(p('v/a'), true);
  await assert.rejects(g.change('0000', '5678')); await assert.rejects(g.remove('0000'));
  await g.change('1234', '5678'); g.lock(); await g.unlock('5678');
  await g.remove('5678'); assert.ok(g.can(p('v/a'))); assert.deepEqual(g.status().locks, []);
});

test('閒置後自動鎖定並通知', async () => {
  const seen = [], { make, p } = setup(), g = make({ minute: 4, onChange: (s, now) => seen.push(now) });
  await g.create('1234'); g.setLock(p('v/a'), true); g.config({ idle: 5 });
  g.tick(); assert.ok(g.can(p('v/a')));
  await new Promise((r) => setTimeout(r, 40)); g.tick();
  assert.ok(!g.can(p('v/a'))); assert.equal(seen.pop(), true);
});

test('歷史與收藏：上鎖的看不到，也不會被網頁的操作刪掉', () => {
  let open = true;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shelf-'));
  const s = shelving({ dir, can: (f) => open || !f.startsWith('/x'), series: (f) => (f.includes('show') ? 'show' : null) });
  const r = (file, key, at) => ({ file, key, name: key, duration: 9, at });
  s.put({ old: { recent: [r('/x/show.mp4', 'k1', 1)], favs: [{ path: '/x', name: 'x' }], kv: { 'pos.k1': 5, 'aseries.show': { lang: 'en' }, 'pos.gone': 1, evil: 1 } } });
  s.put({ recent: r('/y/b.mp4', 'k2', 2), kv: { 'pos.k2': 7 } });
  assert.deepEqual(Object.keys(s.view()).sort(), ['aseries.show', 'favs', 'pos.k1', 'pos.k2', 'recent']);
  open = false;
  assert.ok(!JSON.stringify(s.view()).match(/show|k1|\/x/));
  s.put({ forget: s.view().recent.map((x) => x.file) });
  assert.equal(s.view().recent.length, 0);
  open = true;
  assert.deepEqual(s.view().recent.map((x) => x.key), ['k1']); assert.equal(s.view()['pos.k1'], 5); assert.equal(s.view()['pos.k2'], undefined);
});
