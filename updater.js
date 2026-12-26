'use strict';
// 更新：向 GitHub Releases 查詢新版 → 下載安裝檔 → 核對 SHA-256 → 交給圖示程式執行
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { pipeline } = require('stream/promises');
const net = require('./net');
const I18N = require('./public/i18n');
const { t } = I18N;

const REPO = 'stanleyjbjob/SofaReel';
const ASSET = 'SofaReel-Setup.exe';
const MIN_GAP = 10 * 60000; // 自動檢查的最短間隔，避免一直重開時超過 GitHub 的查詢上限
// 測試用：改向本機的假更新伺服器查詢
const TEST_API = process.env.SOFAREEL_UPDATE_API;
const API = TEST_API || `https://api.github.com/repos/${REPO}/releases/latest`;

const HOSTS = /^(api\.github\.com|github\.com|[a-z0-9-]+\.githubusercontent\.com)$/;
const get = (url, headers) => net.open(url, { headers, hosts: HOSTS, test: !!TEST_API });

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
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error(t('更新資料的版本格式不正確'));
  const a = (j.assets || []).find((x) => x.name === ASSET) || {};
  const sha = /^sha256:([0-9a-f]{64})$/i.exec(a.digest || '');
  const okUrl = TEST_API ? !!a.browser_download_url : String(a.browser_download_url).startsWith(`https://github.com/${REPO}/releases/download/`);
  return {
    version, notes: String(j.body || '').slice(0, 8000),
    page: `https://github.com/${REPO}/releases/tag/v${version}`,
    url: okUrl && sha ? a.browser_download_url : null, sha256: sha ? sha[1].toLowerCase() : null, size: a.size || 0,
  };
}

// 可以直接顯示給使用者的錯誤
const shown = (message) => Object.assign(new Error(message), { shown: true });
// 更新說明每一版（## 開頭）都是中文在前，「### English」之後是英文；沒有英文就顯示中文
function notesFor(notes, lang) {
  const zh = [], en = [];
  let to = [zh], any = false;
  for (const line of String(notes || '').split(/\r?\n/)) {
    if (/^### English\s*$/.test(line)) { to = [en]; any = true; continue; }
    if (/^## /.test(line)) { zh.push(line.slice(3)); en.push(line.slice(3)); to = [zh]; continue; }
    to[0].push(line);
  }
  return (lang === 'en' && any ? en : zh).join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

module.exports = function updater({ version, dir, canInstall, install }) {
  const cfgFile = path.join(dir, 'update.json');
  const folder = path.join(dir, 'updates');
  let cfg = { auto: true, checked: 0, latest: null };
  try { cfg = { ...cfg, ...JSON.parse(fs.readFileSync(cfgFile, 'utf8')) }; } catch { /* 第一次執行 */ }
  const save = () => { try { fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(cfgFile, JSON.stringify(cfg)); } catch { /* 下次再存 */ } };
  let stage = null, progress = 0, error = null;
  if (canInstall) fs.rm(folder, { recursive: true, force: true }, () => {}); // 上次更新留下的安裝檔

  const status = () => ({ current: version, auto: cfg.auto, latest: cfg.latest && { ...cfg.latest, notes: notesFor(cfg.latest.notes, I18N.lang) }, newer: !!cfg.latest && compare(cfg.latest.version, version) > 0, canInstall, stage, progress, error });

  async function check(manual) {
    if (!manual && (!cfg.auto || Math.abs(Date.now() - cfg.checked) < MIN_GAP)) return status();
    let r;
    let text = '';
    try {
      r = await get(API, { Accept: 'application/vnd.github+json', 'User-Agent': 'SofaReel/' + version });
      for await (const c of r.setEncoding('utf8')) { text += c; if (text.length > 2e6) throw new Error(t('回應過大')); }
    } catch (e) { console.error('[檢查更新]', e.message); throw new Error(t('連不上 GitHub，請檢查網路後再試')); }
    const code = r.statusCode;
    if (code === 403 || code === 429) throw new Error(t('GitHub 暫時限制查詢次數，請一小時後再試'));
    if (code !== 404 && code !== 200) throw new Error(t('{name} 回應錯誤（{code}）', { name: 'GitHub', code }));
    cfg.latest = code === 404 ? null : parseRelease(JSON.parse(text));
    cfg.checked = Date.now();
    save();
    return status();
  }

  async function download({ url, sha256, size, version: v }) {
    fs.mkdirSync(folder, { recursive: true });
    const file = path.join(folder, `SofaReel-Setup-${v}.exe`);
    const r = await get(url, { 'User-Agent': 'SofaReel/' + version });
    if (r.statusCode !== 200) { r.resume(); throw shown(t('下載失敗（{code}）', { code: r.statusCode })); }
    const total = +r.headers['content-length'] || size;
    const hash = crypto.createHash('sha256');
    let got = 0;
    r.on('data', (c) => { hash.update(c); got += c.length; if (total) progress = Math.min(1, got / total); });
    await pipeline(r, fs.createWriteStream(file));
    if (hash.digest('hex') !== sha256) { fs.rmSync(file, { force: true }); throw shown(t('下載的檔案不完整或被改過，已刪除。請再試一次。')); }
    return file;
  }

  async function start() {
    if (stage) return status();
    const s = status();
    if (!canInstall) throw new Error(t('開發模式不能一鍵更新'));
    if (!s.newer) throw new Error(t('已經是最新版本'));
    if (!cfg.latest.url) throw new Error(t('這一版不能自動更新，請到 GitHub 下載'));
    stage = 'download'; progress = 0; error = null;
    download(cfg.latest).then((file) => { stage = 'install'; progress = 1; install(file); }, (e) => {
      stage = null;
      console.error('[更新失敗]', e);
      error = e.shown ? e.message : t('下載中斷，請檢查網路後再試一次。');
    });
    return status();
  }

  return {
    status, check, start,
    setAuto(on) { cfg.auto = on; save(); return status(); },
    cancelled() { stage = null; error = t('更新已取消，目前的版本不受影響。'); },
  };
};
module.exports.compare = compare;
module.exports.parseRelease = parseRelease;
module.exports.REPO = REPO;
module.exports.notesFor = notesFor;
