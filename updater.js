'use strict';
// 更新：向 GitHub Releases 查詢新版 → 下載安裝檔 → 核對 SHA-256 → 交給圖示程式執行
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const http = require('http');
const https = require('https');
const { pipeline } = require('stream/promises');

const REPO = 'stanleyjbjob/SofaReel';
const ASSET = 'SofaReel-Setup.exe';
const MIN_GAP = 10 * 60000; // 自動檢查的最短間隔，避免一直重開時超過 GitHub 的查詢上限
// 測試用：改向本機的假更新伺服器查詢
const TEST_API = process.env.SOFAREEL_UPDATE_API;
const API = TEST_API || `https://api.github.com/repos/${REPO}/releases/latest`;

// GET 並跟隨轉址；正式版只允許 https 且限 GitHub 的網域
const HOSTS = /^(api\.github\.com|github\.com|[a-z0-9-]+\.githubusercontent\.com)$/;
function get(url, headers, hops = 5) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    if (!TEST_API && (u.protocol !== 'https:' || !HOSTS.test(u.hostname))) return reject(new Error('不允許的下載網址：' + u.hostname));
    const req = (u.protocol === 'https:' ? https : http).get(u, { headers }, (res) => {
      if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location) {
        res.resume();
        if (!hops) return reject(new Error('轉址次數過多'));
        return resolve(get(new URL(res.headers.location, u).href, headers, hops - 1));
      }
      resolve(res);
    });
    req.setTimeout(30000, () => req.destroy(new Error('連線逾時')));
    req.on('error', reject);
  });
}

// 比較 x.y.z；a 較新回傳正數
function compare(a, b) {
  const p = (v) => String(v).replace(/^v/, '').split('-')[0].split('.').map((n) => parseInt(n, 10) || 0);
  const x = p(a), y = p(b);
  for (let i = 0; i < 3; i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) - (y[i] || 0);
  return 0;
}

// 只接受本專案 Release 裡、附有 SHA-256 的安裝檔
function parseRelease(j) {
  const version = String(j.tag_name || '').replace(/^v/, '');
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error('更新資料的版本格式不正確');
  const a = (j.assets || []).find((x) => x.name === ASSET) || {};
  const sha = /^sha256:([0-9a-f]{64})$/i.exec(a.digest || '');
  const okUrl = TEST_API ? !!a.browser_download_url : String(a.browser_download_url).startsWith(`https://github.com/${REPO}/releases/download/`);
  return {
    version, notes: String(j.body || '').slice(0, 8000),
    page: `https://github.com/${REPO}/releases/tag/v${version}`,
    url: okUrl && sha ? a.browser_download_url : null, sha256: sha ? sha[1].toLowerCase() : null, size: a.size || 0,
  };
}

module.exports = function updater({ version, dir, canInstall, install }) {
  const cfgFile = path.join(dir, 'update.json');
  const folder = path.join(dir, 'updates');
  let cfg = { auto: true, checked: 0, latest: null };
  try { cfg = { ...cfg, ...JSON.parse(fs.readFileSync(cfgFile, 'utf8')) }; } catch { /* 第一次執行 */ }
  const save = () => { try { fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(cfgFile, JSON.stringify(cfg)); } catch { /* 下次再存 */ } };
  let stage = null, progress = 0, error = null;
  if (canInstall) fs.rm(folder, { recursive: true, force: true }, () => {}); // 上次更新留下的安裝檔

  const status = () => ({ current: version, auto: cfg.auto, latest: cfg.latest, newer: !!cfg.latest && compare(cfg.latest.version, version) > 0, canInstall, stage, progress, error });

  async function check(manual) {
    if (!manual && (!cfg.auto || Math.abs(Date.now() - cfg.checked) < MIN_GAP)) return status();
    let r;
    let text = '';
    try {
      r = await get(API, { Accept: 'application/vnd.github+json', 'User-Agent': 'SofaReel/' + version });
      for await (const c of r.setEncoding('utf8')) { text += c; if (text.length > 2e6) throw new Error('回應過大'); }
    } catch (e) { console.error('[檢查更新]', e.message); throw new Error('連不上 GitHub，請檢查網路後再試'); }
    const code = r.statusCode;
    if (code === 403 || code === 429) throw new Error('GitHub 暫時限制查詢次數，請一小時後再試');
    if (code !== 404 && code !== 200) throw new Error(`GitHub 回應錯誤（${code}）`);
    cfg.latest = code === 404 ? null : parseRelease(JSON.parse(text));
    cfg.checked = Date.now();
    save();
    return status();
  }

  async function download({ url, sha256, size, version: v }) {
    fs.mkdirSync(folder, { recursive: true });
    const file = path.join(folder, `SofaReel-Setup-${v}.exe`);
    const r = await get(url, { 'User-Agent': 'SofaReel/' + version });
    if (r.statusCode !== 200) { r.resume(); throw new Error(`下載失敗（${r.statusCode}）`); }
    const total = +r.headers['content-length'] || size;
    const hash = crypto.createHash('sha256');
    let got = 0;
    r.on('data', (c) => { hash.update(c); got += c.length; if (total) progress = Math.min(1, got / total); });
    await pipeline(r, fs.createWriteStream(file));
    if (hash.digest('hex') !== sha256) { fs.rmSync(file, { force: true }); throw new Error('下載的檔案不完整或被改過，已刪除。請再試一次。'); }
    return file;
  }

  async function start() {
    if (stage) return status();
    const s = status();
    if (!canInstall) throw new Error('開發模式不能一鍵更新');
    if (!s.newer) throw new Error('已經是最新版本');
    if (!cfg.latest.url) throw new Error('這一版不能自動更新，請到 GitHub 下載');
    stage = 'download'; progress = 0; error = null;
    download(cfg.latest).then((file) => { stage = 'install'; progress = 1; install(file); }, (e) => {
      stage = null;
      console.error('[更新失敗]', e);
      error = /^下載/.test(e.message) ? e.message : '下載中斷，請檢查網路後再試一次。';
    });
    return status();
  }

  return {
    status, check, start,
    setAuto(on) { cfg.auto = on; save(); return status(); },
    cancelled() { stage = null; error = '更新已取消，目前的版本不受影響。'; },
  };
};
module.exports.compare = compare;
module.exports.parseRelease = parseRelease;
module.exports.REPO = REPO;
