'use strict';
// 資料夾上鎖與兒童模式。只管控這個程式，不處理實體檔案，也不是加密
// - 上鎖：列在 locks 的資料夾（含子資料夾）要輸入 PIN 碼才能看
// - 兒童模式：反過來，只看得到 dirs 裡的資料夾
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { promisify } = require('util');
const jsonFile = require('./jsonfile');
const { t } = require('./public/i18n');

const scrypt = promisify(crypto.scrypt);
const COST = { N: 32768, r: 8, p: 1, maxmem: 64 << 20 };
const FREE = 3, MAX_WAIT = 15 * 60000; // 前幾次錯誤不用等，之後 10、20、40 秒…最多 15 分鐘
const IDLES = [0, 5, 15, 30, 60];
const WIN = process.platform === 'win32';
const lockedError = () => Object.assign(new Error(t('已上鎖，請先輸入 PIN 碼')), { locked: true });
const fold = (p) => (WIN ? p.toLowerCase() : p);
const within = (p, dir) => { const a = fold(p), b = fold(dir); return a === b || a.startsWith(b.endsWith(path.sep) ? b : b + path.sep); };
// 轉成實際路徑，避免用捷徑（junction）、短檔名、大小寫或 .. 繞過。不存在的檔案用最近的上層資料夾推算
function realPath(p) {
  p = path.resolve(p);
  const rest = [];
  for (let d = p; ; ) {
    try { return path.join(fs.realpathSync.native(d), ...rest); } catch { /* 往上一層找 */ }
    const up = path.dirname(d);
    if (up === d) return p;
    rest.unshift(path.basename(d)); d = up;
  }
}

module.exports = function guard({ dir, onChange = () => {}, minute = 60000 }) {
  const db = jsonFile(path.join(dir, 'lock.json'), { pin: null, locks: [], hide: false, idle: 0, kids: false, dirs: [], fails: 0, until: 0 });
  const d = db.data;
  let unlocked = false, last = Date.now(), rev = 1, queue = Promise.resolve();
  const open = () => !d.pin || unlocked;
  const changed = (wasOpen) => { rev++; db.flush(); onChange(status(), wasOpen && !open()); return status(); };
  const status = () => ({ rev, pin: !!d.pin, unlocked: open(), kids: d.kids, hide: d.hide, idle: d.idle, idles: IDLES, ...(open() ? { locks: d.locks.map((x) => x.path), dirs: d.dirs.map((x) => x.path) } : {}) });
  const need = () => { if (!open()) throw lockedError(); };

  const inLocks = (p, real) => d.locks.some((l) => within(real, l.real) || within(p, l.path));
  const inDirs = (real) => d.dirs.some((l) => within(real, l.real));
  // 上鎖時會不會被擋下來（與目前是否解鎖無關）
  const isPrivate = (p, real = realPath(p)) => !!d.pin && (inLocks(path.resolve(p), real) || (d.kids && !inDirs(real)));
  const can = (p, real) => open() || !isPrivate(p, real);

  async function hash(pin, salt) { return (await scrypt(String(pin), Buffer.from(salt, 'hex'), 32, COST)).toString('hex'); }
  async function newPin(pin) {
    if (!/^\d{4,12}$/.test(String(pin))) throw new Error(t('PIN 碼要 4 到 12 個數字'));
    const salt = crypto.randomBytes(16).toString('hex');
    d.pin = { salt, hash: await hash(pin, salt) };
  }
  // 一次只驗一個，避免同時送出大量猜測；錯誤次數存檔，重新啟動也不會歸零
  function verify(pin) {
    const job = queue.then(async () => {
      if (!d.pin) throw new Error(t('還沒設定 PIN 碼'));
      const wait = Math.min(d.until - Date.now(), MAX_WAIT);
      if (wait > 0) throw new Error(t('輸入錯誤太多次，請等 {n} 秒再試', { n: Math.ceil(wait / 1000) }));
      const ok = crypto.timingSafeEqual(Buffer.from(await hash(pin, d.pin.salt), 'hex'), Buffer.from(d.pin.hash, 'hex'));
      d.fails = ok ? 0 : d.fails + 1;
      d.until = d.fails >= FREE ? Date.now() + Math.min(MAX_WAIT, 10000 * 2 ** (d.fails - FREE)) : 0;
      db.flush();
      if (!ok) throw new Error(d.until ? t('PIN 碼不正確，請等 {n} 秒再試', { n: Math.ceil((d.until - Date.now()) / 1000) }) : t('PIN 碼不正確'));
    });
    queue = job.catch(() => {});
    return job;
  }
  function edit(list, p, on) {
    need();
    if (!d.pin) throw new Error(t('還沒設定 PIN 碼'));
    if (typeof p !== 'string' || !path.isAbsolute(p)) throw new Error(t('路徑不正確'));
    p = path.resolve(p);
    const rest = d[list].filter((x) => fold(x.path) !== fold(p));
    if (on) { if (!fs.statSync(p).isDirectory()) throw new Error(t('路徑不正確')); rest.push({ path: p, real: realPath(p) }); }
    d[list] = rest;
    if (!d.dirs.length) d.kids = false;
    return changed(open());
  }

  return {
    status, open, isPrivate, can,
    check(p, real) { if (!can(p, real)) throw lockedError(); },
    // 兒童模式中，不讓人改設定或跳到檔案總管
    checkAdult() { if (d.kids) need(); },
    inKids: (p) => inDirs(realPath(p)) && !inLocks(path.resolve(p), realPath(p)),
    hides: () => d.hide || d.kids,
    kidsView: () => (d.kids && !open() ? d.dirs.map((x) => x.path) : null),
    // 給清單標示用：self 是這個資料夾本身，in 是因為上層資料夾
    mark(p) {
      const at = (l, w) => (l.some((x) => fold(x.path) === fold(p)) ? 'self' : w ? 'in' : '');
      return d.pin && open() ? { lock: at(d.locks, inLocks(p, realPath(p))), kid: at(d.dirs, inDirs(realPath(p))) } : {};
    },
    async create(pin) { if (d.pin) throw lockedError(); await newPin(pin); unlocked = true; last = Date.now(); return changed(true); },
    async change(old, pin) { await verify(old); await newPin(pin); return changed(open()); },
    async remove(old) { await verify(old); Object.assign(d, { pin: null, locks: [], dirs: [], kids: false }); unlocked = false; return changed(true); },
    async unlock(pin) { await verify(pin); unlocked = true; last = Date.now(); return changed(false); },
    lock() { const was = open(); unlocked = false; return changed(was); },
    setLock: (p, on) => edit('locks', p, on),
    setDir: (p, on) => edit('dirs', p, on),
    config({ hide, idle }) {
      need();
      if (typeof hide === 'boolean') d.hide = hide;
      if (IDLES.includes(idle)) d.idle = idle;
      last = Date.now();
      return changed(open());
    },
    // 開啟兒童模式會立刻上鎖
    setKids(on) {
      need();
      if (on && !d.dirs.length) throw new Error(t('請先加入至少一個可以看的資料夾'));
      const was = open();
      d.kids = !!on; if (on) unlocked = false;
      return changed(was);
    },
    touch() { last = Date.now(); },
    tick() { if (d.pin && unlocked && d.idle && Date.now() - last > d.idle * minute) { unlocked = false; changed(true); } },
  };
};
module.exports.realPath = realPath;
module.exports.lockedError = lockedError;
