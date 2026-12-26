'use strict';
// 沙發放映室：本機影片播放器伺服器（不需安裝任何 npm 套件）
// - /            介面與 /api，只接受本機連線
// - /m/<token>/  影片與字幕，給區網上的 Chromecast 讀取，網址含隨機 token
const http = require('http');
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const dgram = require('dgram');
const { spawn } = require('child_process');
const subs = require('./subs');
const I18N = require('./public/i18n');
const { t, paren, sep } = I18N;

const { version: VERSION } = require('./package.json');
const updater = require('./updater');
const library = require('./library');
const guardian = require('./guard');
const shelving = require('./shelf');
let PORT = +(process.env.PORT || 8123);
// 安裝版由右下角圖示程式（installer/launcher.c）啟動：訊息寫進記錄檔，關掉視窗後自動結束
const PACKAGED = !!process.env.SOFAREEL_TRAY;
const IDLE_MS = +(process.env.IDLE_MS || 3500);           // 使用者關掉視窗後多久結束（重新整理會在這之前連回來）
const LOST_MS = 10 * 60000;                               // 網頁無故斷線（例如分頁被瀏覽器休眠）時保留多久
const TV_IDLE_MS = +(process.env.TV_IDLE_MS || 30 * 60000); // 電視最後一次讀取後保留多久（暫停時也算）
const DATA = path.join(process.env.LOCALAPPDATA || os.tmpdir(), 'SofaReel');
const LOG = path.join(DATA, 'log.txt');
if (PACKAGED) {
  try {
    fs.mkdirSync(DATA, { recursive: true });
    if (fs.existsSync(LOG) && fs.statSync(LOG).size > 500000) fs.renameSync(LOG, LOG + '.old');
  } catch { /* 沒有記錄檔也能執行 */ }
  const w = (...a) => { try { fs.appendFileSync(LOG, `${new Date().toISOString()} ${a.map((x) => (x && x.stack) || String(x)).join(' ').trim()}\n`); } catch { /* 略過 */ } };
  console.log = w; console.error = w;
}
process.on('uncaughtException', (e) => { console.error('[未預期錯誤]', e); if (!server.listening) process.exit(1); });
process.on('unhandledRejection', (e) => console.error('[未預期錯誤]', e));
const WIN = process.platform === 'win32';
const CACHE = path.join(os.tmpdir(), 'sofareel-cache');
const SEG = 4;            // HLS 每段秒數
const AHEAD = 30;         // 最多先轉好幾段（約 2 分鐘）
const KEEP = 60;          // 播放位置前後各保留幾段
const VIDEO_EXT = new Set(['.mp4', '.m4v', '.mov', '.mkv', '.webm', '.avi', '.wmv', '.asf', '.flv', '.ts', '.m2ts', '.mts', '.mpg', '.mpeg', '.vob', '.rmvb', '.rm', '.3gp', '.ogv', '.divx']);
const SUB_EXT = new Set(['.srt', '.ass', '.ssa', '.vtt']);
const TEXT_SUBS = new Set(['subrip', 'srt', 'ass', 'ssa', 'webvtt', 'mov_text', 'text']);

// ---------- FFmpeg ----------
function findTool(name) {
  const exe = WIN ? name + '.exe' : name;
  const spots = [path.join(path.dirname(process.execPath), exe), path.join(__dirname, exe), path.join(__dirname, 'ffmpeg', 'bin', exe)];
  if (WIN && process.env.LOCALAPPDATA) spots.push(path.join(process.env.LOCALAPPDATA, 'Microsoft', 'WinGet', 'Links', exe));
  return spots.find((p) => fs.existsSync(p)) || name;
}
const FFMPEG = findTool('ffmpeg');
const FFPROBE = findTool('ffprobe');

const children = new Set();
function launch(bin, args, opts) {
  const p = spawn(bin, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], ...opts });
  children.add(p);
  p.on('close', () => children.delete(p));
  p.on('error', () => children.delete(p));
  return p;
}
function run(bin, args, opts = {}) {
  return new Promise((resolve, reject) => {
    const p = launch(bin, args, { cwd: opts.cwd });
    let out = '', err = '';
    p.stdout.setEncoding('utf8').on('data', (d) => { out += d; if (opts.onOut) opts.onOut(d); });
    p.stderr.setEncoding('utf8').on('data', (d) => { err = (err + d).slice(-4000); });
    p.on('error', (e) => reject(new Error(e.code === 'ENOENT' ? t('找不到 FFmpeg，請重新安裝播放器') : e.message)));
    p.on('close', (code) => (code === 0 ? resolve(out) : reject(new Error(err.trim().split('\n').slice(-3).join('\n') || t('FFmpeg 結束代碼 {code}', { code })))));
    if (opts.onStart) opts.onStart(p);
  });
}

const ENCODERS = {
  h264_nvenc: ['-c:v', 'h264_nvenc', '-preset', 'p4', '-cq', '23', '-b:v', '0', '-maxrate', '12M', '-bufsize', '24M', '-forced-idr', '1'],
  h264_qsv: ['-c:v', 'h264_qsv', '-global_quality', '23', '-maxrate', '12M', '-bufsize', '24M', '-forced_idr', '1'],
  h264_amf: ['-c:v', 'h264_amf', '-quality', 'balanced', '-b:v', '8M', '-maxrate', '12M', '-bufsize', '24M', '-forced_idr', '1'],
  libx264: ['-c:v', 'libx264', '-preset', 'veryfast', '-crf', '21', '-maxrate', '12M', '-bufsize', '24M'],
};
let encoder = 'libx264';
let ffmpegOk = false;
let ready;
const detected = new Promise((r) => { ready = r; });
async function detectEncoder() { try { await detectInner(); } finally { ready(); } }
async function detectInner() {
  try { await run(FFMPEG, ['-hide_banner', '-version']); await run(FFPROBE, ['-hide_banner', '-version']); ffmpegOk = true; } catch { return; }
  if (process.env.ENCODER && ENCODERS[process.env.ENCODER]) { encoder = process.env.ENCODER; return; }
  for (const e of ['h264_nvenc', 'h264_qsv', 'h264_amf']) {
    try {
      await run(FFMPEG, ['-v', 'error', '-f', 'lavfi', '-i', 'color=black:s=640x360:r=25:d=0.4', '-pix_fmt', 'yuv420p', ...ENCODERS[e], '-f', 'null', '-']);
      encoder = e;
      return;
    } catch { /* 沒有這張顯示卡 */ }
  }
}

// ---------- 影片資訊 ----------
const probeCache = new Map();
async function probe(file) {
  const st = await fsp.stat(file);
  const key = `${file}|${st.size}|${st.mtimeMs}`;
  if (probeCache.has(key)) return probeCache.get(key);
  const j = JSON.parse(await run(FFPROBE, ['-v', 'error', '-show_format', '-show_streams', '-of', 'json', file]));
  const v = j.streams.find((s) => s.codec_type === 'video' && !(s.disposition && s.disposition.attached_pic));
  if (!v) throw new Error(t('這個檔案裡沒有影像'));
  const label = (s, i) => [s.tags && s.tags.title, s.tags && s.tags.language !== 'und' && s.tags.language].filter(Boolean).join(sep()) || t('第 {n} 軌', { n: i + 1 });
  const info = {
    key: crypto.createHash('sha1').update(key).digest('hex').slice(0, 16),
    file, ext: path.extname(file).toLowerCase(),
    size: st.size,
    duration: +j.format.duration || +v.duration || 0,
    video: { index: v.index, codec: v.codec_name, pixFmt: v.pix_fmt || '', width: v.width, height: v.height },
    audio: j.streams.filter((s) => s.codec_type === 'audio').map((s, i) => ({ index: s.index, codec: s.codec_name, channels: s.channels || 2, lang: (s.tags && s.tags.language) || '', title: (s.tags && s.tags.title) || '', default: !!(s.disposition && s.disposition.default), aside: !!(s.disposition && (s.disposition.comment || s.disposition.visual_impaired || s.disposition.descriptions)) })),
    subtitles: j.streams.filter((s) => s.codec_type === 'subtitle').map((s, i) => ({ index: s.index, codec: s.codec_name, text: TEXT_SUBS.has(s.codec_name), label: label(s, i) })),
  };
  probeCache.set(key, info);
  return info;
}

// 決定怎麼播：direct 原檔直送 / remux 只換容器 / hls 即時轉碼
function plan(info, { audio = 0, hevc = true, burn = false, force = false }) {
  const v = info.video, a = info.audio[audio];
  const bit8 = /^yuvj?420p$/.test(v.pixFmt);
  const bit10 = v.pixFmt === 'yuv420p10le';
  if (force) return { mode: 'hls', why: t('使用者指定轉碼') };
  if (burn) return { mode: 'hls', why: t('把 ASS 特效畫進影像') };
  const isMp4 = ['.mp4', '.m4v', '.mov'].includes(info.ext), isWebm = info.ext === '.webm';
  if (isWebm && ['vp8', 'vp9'].includes(v.codec) && audio === 0 && (!a || ['opus', 'vorbis'].includes(a.codec))) return { mode: 'direct', type: 'video/webm' };
  const videoOk = (v.codec === 'h264' && bit8) || (v.codec === 'hevc' && (bit8 || bit10) && hevc);
  if (!videoOk) return { mode: 'hls', why: t('影像格式 {codec} 需要轉碼', { codec: v.codec + (bit10 ? ' 10-bit' : '') }) };
  // 這些舊容器沒有可靠的時間戳，只換容器容易影音不同步
  if (['.avi', '.divx', '.wmv', '.asf', '.rm', '.rmvb', '.mpg', '.mpeg', '.vob'].includes(info.ext)) return { mode: 'hls', why: t('{ext} 容器需要轉碼', { ext: info.ext.slice(1).toUpperCase() }) };
  const audioOk = !a || (a.codec === 'aac' && a.channels <= 2) || a.codec === 'mp3';
  if (isMp4 && audioOk && audio === 0) return { mode: 'direct', type: 'video/mp4' };
  return { mode: 'remux', audioOk, type: 'video/mp4', why: isMp4 ? t('音軌需要轉換') : t('{ext} 需要換成 MP4 容器', { ext: info.ext.slice(1).toUpperCase() }) };
}

// ---------- 換容器（影像不重新壓縮） ----------
const remuxes = new Map(); // id -> {file, progress, done, error, proc, used}
async function startRemux(info, audio, audioOk) {
  const id = `${info.key}-a${audio}`;
  const old = remuxes.get(id);
  if (old && !old.error) { old.used = Date.now(); return id; }
  // 一次只留最近兩部，避免塞滿硬碟
  const others = [...remuxes.entries()].sort((x, y) => y[1].used - x[1].used);
  for (const [k, r] of others.slice(1)) await dropRemux(k, r);
  for (const [k, r] of others) if (!r.done) await dropRemux(k, r);
  const st = await fsp.statfs(CACHE);
  if (st.bavail * st.bsize < info.size * 1.05) throw new Error(t('暫存磁碟空間不足，需要約 {size} GB（{dir}）', { size: (info.size / 1e9).toFixed(1), dir: CACHE }));
  const file = path.join(CACHE, `${id}.mp4`);
  const job = { file, src: info.file, progress: 0, done: false, error: null, proc: null, used: Date.now() };
  remuxes.set(id, job);
  const a = info.audio[audio];
  const args = ['-v', 'error', '-nostdin', '-y', '-progress', 'pipe:1', '-i', info.file, '-map', `0:${info.video.index}`];
  if (a) args.push('-map', `0:${a.index}`);
  args.push('-c:v', 'copy');
  if (info.video.codec === 'hevc') args.push('-tag:v', 'hvc1');
  if (a) args.push(...(audioOk ? ['-c:a', 'copy'] : ['-c:a', 'aac', '-ac', '2', '-b:a', '192k']));
  args.push('-map_metadata', '-1', '-map_chapters', '-1', '-max_muxing_queue_size', '4096', file);
  run(FFMPEG, args, {
    onStart: (p) => { job.proc = p; },
    onOut: (d) => {
      const m = [...d.matchAll(/out_time_us=(\d+)/g)].pop();
      if (m && info.duration) job.progress = Math.min(0.99, +m[1] / 1e6 / info.duration);
    },
  }).then(() => { job.done = true; job.progress = 1; }, (e) => { job.error = e.message; fsp.rm(file, { force: true }).catch(() => {}); });
  return id;
}
async function dropRemux(id, r) {
  remuxes.delete(id);
  if (r.proc && !r.done) r.proc.kill('SIGKILL');
  for (const m of media.values()) if (m.file === r.file) m.gone = true;
  await fsp.rm(r.file, { force: true, maxRetries: 5, retryDelay: 200 }).catch(() => {});
}

// ---------- 即時轉碼（HLS，播放清單一開始就是完整片長，可任意跳轉） ----------
class HlsSession {
  constructor(info, opts) {
    this.info = info;
    this.opts = opts;
    this.dir = fs.mkdtempSync(path.join(CACHE, 'hls-'));
    const d = info.duration;
    this.count = Math.max(1, Math.ceil(d / SEG - 0.15)); // 尾巴太短就不另外切一段
    this.proc = null;
    this.next = 0;      // 目前 ffmpeg 正在做的段號
    this.last = 0;      // 播放器最後要的段號
    this.error = null;
    this.ended = false;
    this.fails = 0;
  }
  playlist() {
    const L = ['#EXTM3U', '#EXT-X-VERSION:3', `#EXT-X-TARGETDURATION:${SEG + 1}`, '#EXT-X-MEDIA-SEQUENCE:0', '#EXT-X-PLAYLIST-TYPE:VOD', '#EXT-X-INDEPENDENT-SEGMENTS'];
    for (let i = 0; i < this.count; i++) {
      const dur = i === this.count - 1 ? Math.max(0.1, this.info.duration - i * SEG) : SEG;
      L.push(`#EXTINF:${dur.toFixed(3)},`, `seg${i}.ts`);
    }
    L.push('#EXT-X-ENDLIST', '');
    return L.join('\n');
  }
  seg(i) { return path.join(this.dir, `seg${i}.ts`); }
  stop() {
    const p = this.proc;
    this.proc = null;
    if (!p || p.exitCode !== null) return Promise.resolve();
    return new Promise((r) => { p.once('close', r); p.kill('SIGKILL'); });
  }
  start(n) {
    const { info, opts } = this;
    const t = n * SEG;
    const a = info.audio[opts.audio];
    const vf = [];
    if (opts.burnFile) {
      // 跳轉後影格時間從 0 起算，先平移回原始時間（含使用者微調）再畫字幕
      const shift = (t - (opts.burnOffset || 0)).toFixed(3);
      vf.push(`setpts=PTS+(${shift})/TB`, 'subtitles=burn.ass', `setpts=PTS-(${shift})/TB`);
    }
    vf.push("scale=w='trunc(min(1,min(1920/iw,1080/ih))*iw/2)*2':h='trunc(min(1,min(1920/iw,1080/ih))*ih/2)*2'", 'format=yuv420p');
    const args = ['-v', 'error', '-nostdin', '-y'];
    if (t > 0) args.push('-ss', String(t));
    args.push('-i', info.file, '-map', `0:${info.video.index}`);
    if (a) args.push('-map', `0:${a.index}`);
    args.push('-sn', '-dn', '-vf', vf.join(','), ...ENCODERS[encoder],
      '-force_key_frames', `expr:gte(t,n_forced*${SEG})`);
    if (a) args.push('-c:a', 'aac', '-ac', '2', '-ar', '48000', '-b:a', '192k', '-af', 'aresample=async=1:first_pts=0');
    args.push('-max_muxing_queue_size', '4096', '-output_ts_offset', String(t + 1), // 固定加 1 秒，避免片頭的負時間戳被另外平移
      '-muxdelay', '0', '-muxpreload', '0',
      '-f', 'hls', '-hls_time', String(SEG), '-hls_list_size', '0', '-hls_segment_type', 'mpegts',
      '-hls_flags', 'temp_file', '-start_number', String(n), '-hls_segment_filename', 'seg%d.ts', 'live.m3u8');
    const p = launch(FFMPEG, args, { cwd: this.dir });
    this.proc = p;
    this.next = n;
    this.ended = false;
    let err = '';
    p.stdout.resume();
    p.stderr.setEncoding('utf8').on('data', (d) => { err = (err + d).slice(-2000); });
    p.on('error', (e) => { if (this.proc === p) { this.proc = null; this.error = e.message; } });
    p.on('close', (code) => {
      if (this.proc !== p) return; // 我們自己停掉的
      this.proc = null;
      if (code === 0) { this.ended = true; return; }
      console.error('[轉碼失敗]', err.trim());
      if (encoder !== 'libx264' && this.fails === 0) { encoder = 'libx264'; this.fails++; console.error('改用 CPU 轉碼重試'); return; }
      this.error = err.trim().split('\n').slice(-2).join('\n') || t('FFmpeg 結束代碼 {code}', { code });
    });
  }
  async prune(i) {
    for (const f of await fsp.readdir(this.dir).catch(() => [])) {
      const m = /^seg(\d+)\.ts$/.exec(f);
      if (m && Math.abs(+m[1] - i) > KEEP) fsp.rm(path.join(this.dir, f), { force: true }).catch(() => {});
    }
  }
  has(i) { return fs.existsSync(this.seg(i)); }
  // 啟動／停止的判斷排隊執行，避免同時來的請求互相踩到
  ensure(i) {
    this.lock = (this.lock || Promise.resolve()).then(async () => {
      if (this.error || this.closed) return;
      if (this.proc) while (this.has(this.next)) this.next++;
      if (!this.has(i)) {
        if (this.proc && i >= this.next && i <= this.next + 4) return; // 馬上就會做到
        await this.stop();
        this.start(i);
        return;
      }
      let k = i;
      while (k < this.count && this.has(k)) k++;
      const ahead = k - i;
      if (this.proc && this.next > i + AHEAD) await this.stop();
      else if (!this.proc && k < this.count && ahead < AHEAD / 2 && !(this.ended && k >= this.count - 1)) this.start(k);
    }).catch((e) => { this.error = e.message; });
    return this.lock;
  }
  async get(i, aborted) {
    if (i < 0 || i >= this.count) return null;
    this.last = i;
    const until = Date.now() + 60000;
    await this.ensure(i);
    while (!this.has(i)) {
      if (this.error) throw new Error(this.error);
      if (this.closed || aborted() || Date.now() > until) return null;
      if (!this.proc) {
        if (this.ended && i >= this.count - 1) return null; // 影像比標示的片長短
        await this.ensure(i);
      }
      await new Promise((r) => setTimeout(r, 80));
    }
    const buf = await fsp.readFile(this.seg(i));
    this.prune(i);
    return buf;
  }
  async close() {
    this.closed = true;
    await this.lock;
    await this.stop();
    await fsp.rm(this.dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => {});
  }
}

// 播放中若超前太多就停下 ffmpeg；播放器再要片段時會自動接續
setInterval(() => {
  for (const m of media.values()) if (m.hls && m.hls.proc) m.hls.ensure(m.hls.last);
}, 2000).unref();

// ---------- 給電視讀取的項目 ----------
const media = new Map(); // token -> {kind:'file'|'hls'|'vtt', ...}
function publish(item) {
  const token = crypto.randomBytes(12).toString('hex');
  media.set(token, { ...item, lanHits: 0, lanOk: 0 });
  const vtts = [...media].filter(([, m]) => m.kind === 'vtt');
  for (const [t] of vtts.slice(0, -10)) media.delete(t);
  const files = [...media].filter(([, m]) => m.kind === 'file');
  for (const [t] of files.slice(0, -6)) media.delete(t);
  const imgs = [...media].filter(([, m]) => m.kind === 'img');
  for (const [t] of imgs.slice(0, -4)) media.delete(t);
  // 切換本機／電視時新舊工作階段會短暫並存，再舊的就關掉
  const hls = [...media].filter(([, m]) => m.kind === 'hls');
  for (const [t, m] of hls.slice(0, -2)) { media.delete(t); m.hls.close(); }
  return token;
}

// ---------- 字幕來源 ----------
const uploads = new Map();   // id -> {name, buf}
const extracted = new Map(); // key -> Promise<Buffer>
const SUB_EMBED = /^embed:(\d+)$/;
async function subBuffer(file, id) {
  const m = SUB_EMBED.exec(id);
  if (m) {
    const info = await probe(file);
    const s = info.subtitles.find((x) => x.index === +m[1]);
    if (!s || !s.text) throw new Error(t('這軌字幕是圖片格式，無法讀取'));
    const key = info.key + ':' + s.index;
    if (!extracted.has(key)) {
      const isAss = ['ass', 'ssa'].includes(s.codec);
      const out = path.join(CACHE, `sub-${info.key}-${s.index}.${isAss ? 'ass' : 'srt'}`);
      const job = run(FFMPEG, ['-v', 'error', '-nostdin', '-y', '-i', file, '-map', `0:${s.index}`, '-c:s', isAss ? 'copy' : 'srt', out]).then(() => fsp.readFile(out));
      extracted.set(key, job);
      job.catch(() => extracted.delete(key));
    }
    return extracted.get(key);
  }
  if (uploads.has(id)) return uploads.get(id).buf;
  if (id.startsWith('file:')) {
    const f = id.slice(5);
    if (!SUB_EXT.has(path.extname(f).toLowerCase())) throw new Error(t('不支援的字幕格式'));
    return fsp.readFile(f);
  }
  throw new Error(t('找不到字幕'));
}
async function loadSub(file, id, enc) {
  const d = subs.decode(await subBuffer(file, id), enc);
  return { text: d.text, encoding: d.encoding, ...subs.parse(d.text) };
}
async function listSubs(file) {
  const dir = path.dirname(file);
  const base = path.basename(file, path.extname(file)).toLowerCase();
  const found = [];
  const scan = async (d, prefix) => {
    for (const e of await fsp.readdir(d, { withFileTypes: true }).catch(() => [])) {
      if (e.isFile() && SUB_EXT.has(path.extname(e.name).toLowerCase())) {
        const match = e.name.toLowerCase().startsWith(base);
        found.push({ id: 'file:' + path.join(d, e.name), label: prefix + e.name, match, ass: /\.(ass|ssa)$/i.test(e.name) });
      } else if (!prefix && e.isDirectory() && /^(subs?|subtitles?|字幕)$/i.test(e.name)) await scan(path.join(d, e.name), e.name + '/');
    }
  };
  await scan(dir, '');
  const zh = (l) => (/(cht|tc|zh|chi|tw|繁|中)/i.test(l.slice(base.length)) ? 1 : 0);
  // 影片資料夾不能寫入時，下載的字幕放在程式的資料夾
  const own = lib.fallbackDir(file);
  for (const n of await fsp.readdir(own).catch(() => [])) found.push({ id: 'file:' + path.join(own, n), label: n, match: true, ass: false });
  return found.sort((a, b) => b.match - a.match || zh(b.label) - zh(a.label) || a.label.localeCompare(b.label));
}

// ---------- 網路 ----------
function addresses() {
  const list = [];
  for (const [name, arr] of Object.entries(os.networkInterfaces()))
    for (const a of arr) if (a.family === 'IPv4' && !a.internal && !a.address.startsWith('169.254.')) list.push({ name, address: a.address });
  return list;
}
// 問作業系統對外會走哪張網卡，藉此避開 Hyper-V / WSL / VirtualBox 的虛擬網卡（不會真的送出封包）
function defaultAddress() {
  return new Promise((resolve) => {
    const s = dgram.createSocket('udp4');
    const done = (v) => { try { s.close(); } catch { /* 已關閉 */ } resolve(v); };
    s.on('error', () => done(null));
    s.connect(53, '8.8.8.8', () => done(s.address().address));
  });
}
async function lanInfo() {
  const list = addresses(), d = await defaultAddress();
  return { list, best: list.some((x) => x.address === d) ? d : (list[0] || {}).address || null };
}

// ---------- 執行狀態與自動結束 ----------
const BOOT = crypto.randomBytes(6).toString('hex');
const handoffs = new Map();
const pages = new Set(); // 開著的網頁
let pendingFile = null;  // 等網頁連上後要開的影片
let lastPage = Date.now() + 120000; // 剛啟動時多等一下瀏覽器
let saidBye = false, kept = false;
let castOn = false, lastTv = 0, tvStreams = 0, tvShown = false;
const tray = (line) => { if (PACKAGED) process.stdout.write(line + '\n'); };
const push = (res, data) => res.write(`data: ${JSON.stringify(data)}\n\n`);
const tvActive = () => castOn && (tvStreams > 0 || Date.now() - lastTv < TV_IDLE_MS);
function checkTv() { const on = tvActive(); if (on !== tvShown) { tvShown = on; tray('TV ' + (on ? 1 : 0)); } return on; }
setInterval(() => {
  const tv = checkTv();
  if (!PACKAGED || pages.size) return;
  const gone = Date.now() - lastPage;
  if (tv) { if (saidBye && !kept && gone > 2500) { kept = true; tray('KEEP'); } return; }
  if (gone > (saidBye ? IDLE_MS : LOST_MS)) { console.log('視窗已關閉，自動結束'); shutdown(); }
}, 500);
function openInPage(file) {
  const page = [...pages].pop();
  if (page) push(page, { open: file }); else pendingFile = file;
}
if (PACKAGED) {
  let buf = '';
  process.stdin.setEncoding('utf8').on('data', (d) => {
    const lines = (buf + d).split('\n');
    buf = lines.pop();
    for (const l of lines) {
      if (l.startsWith('file ')) openInPage(l.slice(5));
      else if (l === 'update-started') { for (const p of pages) push(p, { end: 'update' }); }
      else if (l === 'update-cancelled') update.cancelled();
      else if (l === 'quit' || l === 'restart') shutdown(l === 'restart');
    }
  }).on('end', () => shutdown()).on('error', () => shutdown());
  process.stdout.on('error', () => {});
}

// ---------- 更新 ----------
const update = updater({ version: VERSION, dir: DATA, canInstall: PACKAGED, install: (file) => tray('UPDATE ' + file) });

// ---------- 字幕下載、封面與介紹 ----------
const lib = library({
  dir: DATA, version: VERSION,
  // 取影片 10% 處（最多第 10 分鐘）的一格當縮圖
  async grabFrame(file, out) {
    await detected;
    const { duration } = await probe(file);
    const tmp = out.replace(/\.jpg$/, '.tmp.jpg');
    await run(FFMPEG, ['-v', 'error', '-nostdin', '-y', '-ss', String(Math.min(600, duration * 0.1).toFixed(1)), '-i', file, '-frames:v', '1', '-an', '-sn', '-vf', 'scale=320:-2', '-q:v', '5', tmp]);
    await fsp.rename(tmp, out);
  },
});

// ---------- 上鎖與歷史紀錄 ----------
const guard = guardian({
  dir: DATA, minute: +(process.env.SOFAREEL_MINUTE || 60000),
  onChange(status, justLocked) {
    if (justLocked) revoke();
    for (const p of pages) push(p, { guard: status });
  },
});
const shelf = shelving({ dir: DATA, can: (f) => guard.can(f), series: (f) => lib.series(f) });
setInterval(() => { if (tvActive()) guard.touch(); guard.tick(); }, 1000).unref();
// 鎖上後，先前發出的影片網址也一起失效
function revoke() {
  for (const [id, r] of remuxes) if (guard.isPrivate(r.src)) dropRemux(id, r);
  for (const [k, m] of media) if (m.src && guard.isPrivate(m.src)) { media.delete(k); if (m.hls) m.hls.close(); }
}
const ADULT = new Set(['reveal', 'setSettings', 'metaSet', 'metaClear']);
// 所有帶有路徑的 API 都先經過這裡
function admit(name, a) {
  if (guard.open()) return;
  if (ADULT.has(name)) guard.checkAdult();
  for (const p of [a.file, a.path, a.dir]) if (typeof p === 'string' && p) guard.check(p);
  const own = typeof a.file === 'string' && a.file ? lib.fallbackDir(a.file) : null;
  for (const x of [a.id, a.primary && a.primary.id, a.secondary && a.secondary.id, a.burn && a.burn.id]) {
    if (typeof x === 'string' && x.startsWith('file:') && !(own && path.dirname(path.resolve(x.slice(5))) === own)) guard.check(x.slice(5));
  }
}

// ---------- API（只限本機） ----------
const api = {
  async state() { await detected; return { ffmpeg: ffmpegOk, encoder, version: VERSION, port: PORT, lan: await lanInfo(), home: os.homedir() }; },

  async browse({ dir }) {
    const kids = guard.kidsView();
    if (!dir && kids) return { dir: '', parent: null, entries: kids.filter((p) => guard.can(p) && fs.existsSync(p)).map((p) => ({ name: path.basename(p) || p, path: p, dir: true })) };
    if (!dir) {
      if (!WIN) return { dir: '', parent: null, entries: await readDir('/') };
      const drives = [];
      for (const c of 'CDEFGHIJKLMNOPQRSTUVWXYZAB') {
        const ok = await Promise.race([fsp.access(`${c}:\\`).then(() => true, () => false), new Promise((r) => setTimeout(r, 1500, false))]);
        if (ok) drives.push({ name: `${c}:`, path: `${c}:\\`, dir: true });
      }
      const h = os.homedir();
      const quick = [[t('下載'), 'Downloads'], [t('影片'), 'Videos'], [t('桌面'), 'Desktop']].map(([n, p]) => ({ name: n, path: path.join(h, p), dir: true })).filter((q) => fs.existsSync(q.path));
      return { dir: '', parent: null, entries: flag([...quick, ...drives]) };
    }
    dir = path.resolve(dir);
    const up = path.dirname(dir);
    return { dir, parent: up === dir || !guard.can(up) ? '' : up, private: guard.isPrivate(dir), ...guard.mark(dir), entries: await readDir(dir) };
  },

  async open({ file }) {
    const info = await probe(file);
    return {
      file, name: path.basename(file), key: info.key, duration: info.duration, video: info.video, audio: info.audio, series: lib.series(file), private: guard.isPrivate(file),
      subs: [
        ...(await listSubs(file)),
        ...info.subtitles.map((s) => ({ id: `embed:${s.index}`, label: t('內嵌：{name}（{codec}）', { name: s.label, codec: s.codec }), ass: ['ass', 'ssa'].includes(s.codec), disabled: !s.text })),
      ],
    };
  },

  async prepare({ file, audio = 0, hevc = true, force = false, burn = null }) {
    await detected;
    const info = await probe(file);
    const p = plan(info, { audio, hevc, force, burn: !!burn });
    if (p.mode === 'direct') return { mode: 'direct', type: p.type, token: publish({ kind: 'file', file, src: file, type: p.type }), name: 'video' + info.ext };
    if (p.mode === 'remux') return { mode: 'remux', why: p.why, job: await startRemux(info, audio, p.audioOk) };
    if (!info.duration) throw new Error(t('讀不到影片長度，無法轉碼'));
    const opts = { audio };
    const s = new HlsSession(info, opts);
    if (burn) {
      const sub = await loadSub(file, burn.id, burn.enc);
      if (sub.format !== 'ass') throw new Error(t('只有 ASS/SSA 字幕能保留特效'));
      await fsp.writeFile(path.join(s.dir, 'burn.ass'), sub.text, 'utf8');
      opts.burnFile = true;
      opts.burnOffset = burn.offset || 0;
    }
    return { mode: 'hls', why: p.why, type: 'application/x-mpegurl', token: publish({ kind: 'hls', hls: s, src: file }), name: 'index.m3u8' };
  },

  async job({ id }) {
    const r = remuxes.get(id);
    if (!r) throw new Error(t('轉換工作已取消'));
    guard.check(r.src);
    if (r.error) throw new Error(r.error);
    if (!r.done) return { progress: r.progress };
    r.used = Date.now();
    if (!r.token || !media.has(r.token)) r.token = publish({ kind: 'file', file: r.file, src: r.src, type: 'video/mp4' });
    return { progress: 1, done: true, mode: 'remux', type: 'video/mp4', token: r.token, name: 'video.mp4' };
  },
  async cancel({ id }) {
    const r = remuxes.get(id);
    if (r && !r.done) await dropRemux(id, r);
    return {};
  },

  async cues({ file, id, enc }) {
    const s = await loadSub(file, id, enc);
    return { encoding: s.encoding, format: s.format, cues: s.cues };
  },
  async vtt({ file, primary, secondary }) {
    const get = async (x) => (x ? (await loadSub(file, x.id, x.enc)).cues : []);
    const m = subs.merge(await get(primary), primary && primary.offset, await get(secondary), secondary && secondary.offset);
    return { token: publish({ kind: 'vtt', body: subs.toVtt(m), src: file }), name: 'sub.vtt' };
  },
  async upload({ name, data }) {
    if (!SUB_EXT.has(path.extname(name).toLowerCase())) throw new Error(t('只支援 SRT、ASS、SSA、VTT 字幕'));
    const id = 'up:' + crypto.randomBytes(6).toString('hex');
    uploads.set(id, { name, buf: Buffer.from(data, 'base64') });
    return { id, label: name, ass: /\.(ass|ssa)$/i.test(name) };
  },
  async hello() { return { app: 'sofareel' }; },
  // 第二次啟動（例如在檔案總管按右鍵）把影片交給已經在執行的這一個
  async handoff({ file }) { const id = crypto.randomBytes(9).toString('hex'); handoffs.set(id, file); return { id }; },
  async take({ id }) { const file = handoffs.get(id) || null; handoffs.delete(id); return { file }; },
  async quit() { setTimeout(shutdown, 100); return {}; },
  async restart() { if (!PACKAGED) throw new Error(t('開發模式請自行重新執行')); tray('RESTART'); return {}; },
  async updateCheck({ manual }) { return update.check(!!manual); },
  async updateStatus() { return update.status(); },
  async updateAuto({ on }) { return update.setAuto(!!on); },
  async updateStart() { return update.start(); },
  async settings() { return lib.settings(); },
  async setSettings(o) { return lib.setSettings(o); },
  async subsSearch({ file, query, lang }) { return lib.subsSearch(file, query, lang); },
  async subsDownload({ file, fileId, lang }) { return lib.subsDownload(file, fileId, lang); },
  async subsAuto({ file }) { return lib.subsAuto(file); },
  async metaKnown({ files }) { return { items: lib.known(files.map((f) => (guard.can(f) ? f : ''))) }; },
  async metaFetch({ file }) { return lib.metaFetch(file); },
  async metaGuess({ file }) { return lib.parse(file); },
  async metaSearch({ query, type }) { return { list: await lib.metaSearch(query, type) }; },
  async metaSet({ file, type, id }) { return lib.metaSet(file, type, id); },
  async metaClear({ file }) { return lib.metaClear(file); },
  // 投影時給電視顯示的封面
  async castCover({ file }) { const f = lib.coverOf(file); return f && fs.existsSync(f) ? { token: publish({ kind: 'img', file: f, src: file, type: 'image/jpeg' }), name: 'cover.jpg' } : {}; },
  // 在檔案總管顯示：影片會被選取，資料夾會直接打開。只顯示，不執行檔案
  async reveal({ path: p }) {
    if (typeof p !== 'string' || !path.isAbsolute(p) || /[\r\n]/.test(p)) throw new Error(t('路徑不正確'));
    const st = await fsp.stat(p);
    if (!PACKAGED) return { opened: false };
    tray((st.isDirectory() ? 'EXPLORE ' : 'REVEAL ') + path.normalize(p));
    return { opened: true };
  },
  async guard() { return guard.status(); },
  async guardTouch() { guard.touch(); return {}; },
  async guardCreate({ pin }) { return guard.create(pin); },
  async guardChange({ old, pin }) { return guard.change(old, pin); },
  async guardRemove({ old }) { return guard.remove(old); },
  async guardUnlock({ pin }) { return guard.unlock(pin); },
  async guardLock() { return guard.lock(); },
  async guardFolder({ path: p, on }) { return guard.setLock(p, !!on); },
  async guardKidsFolder({ path: p, on }) { return guard.setDir(p, !!on); },
  async guardKids({ on }) { return guard.setKids(!!on); },
  async guardConfig(o) { return guard.config(o); },
  // 開啟兒童模式前先問：目前這部影片之後還看得到嗎
  async guardWouldHide({ file }) { return { ok: guard.inKids(file) }; },
  async shelf() { return shelf.view(); },
  async shelfPut(o) { shelf.put(o); return {}; },
  async bye() { saidBye = true; return {}; },
  async cast({ on }) { castOn = !!on; if (on) lastTv = Date.now(); checkTv(); return {}; },
  async diag() {
    const lan = await lanInfo();
    const log = guard.open() ? await fsp.readFile(LOG, 'utf8').catch(() => '') : ''; // 記錄裡可能有上鎖的檔名
    return { text: [
      `SofaReel 沙發放映室 ${VERSION}`, `${t('系統：')}${os.type()} ${os.release()} ${os.arch()}, Node ${process.version}, ${I18N.lang}`,
      `FFmpeg: ${ffmpegOk ? 'OK' : t('找不到')}, ${encoder}`,
      `${t('位址：')}${lan.best}:${PORT} (${lan.list.map((x) => `${x.name} ${x.address}`).join(', ')})`,
      `${t('電視最後讀取：')}${lastTv ? new Date(lastTv).toLocaleString(I18N.lang) : t('從未')}`, `--- ${t('最近記錄')} ---`, log.split('\n').slice(-40).join('\n'),
    ].join('\n') };
  },
  // 投影失敗時判斷：電視到底有沒有連進來過
  async reach({ token }) { const m = media.get(token); return { hits: m ? m.lanHits : 0, ok: m ? m.lanOk : 0 }; },
};

// 標示上鎖的資料夾；設定為隱藏時直接拿掉
function flag(list, real) {
  return list.filter((e) => guard.can(e.path, real) || !guard.hides()).map((e) => (guard.can(e.path, real) ? { ...e, ...guard.mark(e.path) } : { ...e, locked: true }));
}
async function readDir(dir) {
  const out = [], base = guardian.realPath(dir);
  for (const e of await fsp.readdir(dir, { withFileTypes: true })) {
    if (e.name.startsWith('.') || e.name.startsWith('$') || e.name === 'System Volume Information') continue;
    const p = path.join(dir, e.name);
    let isDir = e.isDirectory(), isFile = e.isFile();
    const real = e.isSymbolicLink() ? guardian.realPath(p) : path.join(base, e.name);
    if (e.isSymbolicLink()) { const s = await fsp.stat(p).catch(() => null); isDir = !!s && s.isDirectory(); isFile = !!s && s.isFile(); }
    if (isDir) out.push(...flag([{ name: e.name, path: p, dir: true }], real));
    else if (isFile && guard.can(p, real) && VIDEO_EXT.has(path.extname(e.name).toLowerCase())) out.push({ name: e.name, path: p, size: (await fsp.stat(p).catch(() => ({}))).size });
  }
  const c = new Intl.Collator(I18N.lang === 'zh-TW' ? 'zh-Hant' : I18N.lang, { numeric: true });
  return out.sort((a, b) => !!b.dir - !!a.dir || c.compare(a.name, b.name));
}

// ---------- HTTP ----------
const STATIC = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/app.js': ['app.js', 'text/javascript; charset=utf-8'],
  '/i18n.js': ['i18n.js', 'text/javascript; charset=utf-8'],
  '/lang/en.js': ['lang/en.js', 'text/javascript; charset=utf-8'],
  '/audio.js': ['audio.js', 'text/javascript; charset=utf-8'],
  '/hls.min.js': ['hls.min.js', 'text/javascript; charset=utf-8'],
};
const isLocal = (req) => /^(::1|127\.|::ffff:127\.)/.test(req.socket.remoteAddress || '');
const goodHost = (req) => [`localhost:${PORT}`, `127.0.0.1:${PORT}`].includes(req.headers.host);

function send(res, code, body, type = 'text/plain; charset=utf-8', extra = {}) {
  res.writeHead(code, { 'Content-Type': type, 'Content-Length': Buffer.byteLength(body), 'Cache-Control': 'no-store', ...extra });
  res.end(body);
}

async function sendFile(req, res, file, type, headers) {
  const st = await fsp.stat(file);
  const h = { ...headers, 'Content-Type': type, 'Accept-Ranges': 'bytes' };
  let start = 0, end = st.size - 1, code = 200;
  const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
  if (m && (m[1] || m[2])) {
    if (m[1]) { start = +m[1]; if (m[2]) end = Math.min(end, +m[2]); } else start = Math.max(0, st.size - +m[2]);
    if (start > end) { res.writeHead(416, { ...h, 'Content-Range': `bytes */${st.size}` }); return res.end(); }
    code = 206;
    h['Content-Range'] = `bytes ${start}-${end}/${st.size}`;
  }
  h['Content-Length'] = end - start + 1;
  res.writeHead(code, h);
  if (req.method === 'HEAD') return res.end();
  const s = fs.createReadStream(file, { start, end, highWaterMark: 1 << 20 });
  s.on('error', () => res.destroy());
  res.on('close', () => s.destroy());
  s.pipe(res);
}

async function serveMedia(req, res, parts) {
  const cors = {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'Range, Content-Type, Accept-Encoding',
    'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
    'Access-Control-Expose-Headers': 'Content-Length, Content-Range, Accept-Ranges',
  };
  if (req.method === 'OPTIONS') { res.writeHead(204, cors); return res.end(); }
  const m = media.get(parts[0]);
  if (!m || m.gone) return send(res, 404, 'not found', undefined, cors);
  const remote = req.headers.host && !goodHost(req);
  if (remote) {
    m.lanHits++; tvStreams++; lastTv = Date.now();
    res.on('close', () => { tvStreams--; lastTv = Date.now(); });
  }
  if (m.kind === 'vtt') return send(res, 200, m.body, 'text/vtt; charset=utf-8', cors);
  if (m.kind === 'file' || m.kind === 'img') return sendFile(req, res, m.file, m.type, cors);
  if (parts[1] === 'index.m3u8') return send(res, 200, m.hls.playlist(), 'application/x-mpegurl', cors);
  const s = /^seg(\d+)\.ts$/.exec(parts[1] || '');
  if (!s) return send(res, 404, 'not found', undefined, cors);
  let gone = false;
  res.on('close', () => { gone = true; });
  const buf = await m.hls.get(+s[1], () => gone);
  if (gone) return;
  if (!buf) return send(res, 404, 'not found', undefined, cors);
  if (remote) m.lanOk++;
  send(res, 200, buf, 'video/mp2t', cors);
}

function body(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let n = 0;
    req.on('data', (d) => { n += d.length; if (n > 30e6) { reject(new Error(t('檔案太大'))); req.destroy(); } else chunks.push(d); });
    req.on('end', () => { try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')); } catch (e) { reject(e); } });
    req.on('error', reject);
  });
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://x');
    if (url.pathname.startsWith('/m/')) return await serveMedia(req, res, url.pathname.slice(3).split('/'));
    // 介面與 API 能看到硬碟內容，只給本機用；檢查 Host 可擋掉 DNS rebinding
    if (!isLocal(req) || !goodHost(req)) return send(res, 403, t('只能從執行播放器的電腦開啟，請用 {url}', { url: 'http://localhost:' + PORT }));
    if (url.pathname.startsWith('/api/')) {
      const name = url.pathname.slice(5);
      if (req.method !== 'POST' || !Object.hasOwn(api, name) || !/^application\/json/.test(req.headers['content-type'] || '')) return send(res, 404, 'not found');
      useLang(req.headers['x-lang']);
      try { const a = await body(req); admit(name, a); return send(res, 200, JSON.stringify(await api[name](a)), 'application/json; charset=utf-8'); }
      catch (e) { return send(res, 400, JSON.stringify({ error: friendly(e), locked: e.locked }), 'application/json; charset=utf-8'); }
    }
    if (url.pathname === '/events') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' });
      res.write('retry: 1000\n');
      push(res, { boot: BOOT, tray: PACKAGED, open: pendingFile });
      pendingFile = null; saidBye = kept = false;
      pages.add(res);
      tray('PAGES ' + pages.size);
      res.on('close', () => { pages.delete(res); lastPage = Date.now(); tray('PAGES ' + pages.size); });
      return;
    }
    if (url.pathname.startsWith('/cover/')) {
      const f = lib.coverPath(url.pathname.slice(7));
      if (!f || !fs.existsSync(f)) return send(res, 404, 'not found');
      return send(res, 200, await fsp.readFile(f), 'image/jpeg', { 'Cache-Control': 'private, max-age=86400' });
    }
    const s = STATIC[url.pathname];
    if (!s) return send(res, 404, 'not found');
    send(res, 200, await fsp.readFile(path.join(__dirname, 'public', s[0])), s[1]);
  } catch (e) {
    if (!res.headersSent) send(res, 500, e.message, undefined, { 'Access-Control-Allow-Origin': '*' }); else res.destroy();
  }
});
// 語言由網頁決定（使用者的設定或系統語言），右下角圖示跟著換
function useLang(want) {
  if (!I18N.NAMES[want] || want === shownLang) return;
  I18N.lang = shownLang = want;
  probeCache.clear(); // 音軌與字幕的名稱含有介面文字
  tray('LANG ' + want);
}
let shownLang = null;
function friendly(e) {
  if (e.code === 'ENOENT') return t('找不到檔案或資料夾');
  if (e.code === 'EPERM' || e.code === 'EACCES') return t('沒有權限讀取');
  return e.message;
}

function openBrowser(url) {
  if (process.env.NO_OPEN || PACKAGED) return; // 安裝版由圖示程式開啟
  if (!WIN) return;
  // 投影需要 Chrome 或 Edge，優先用 Chrome；都找不到才交給預設瀏覽器
  const roots = [process.env.ProgramFiles, process.env['ProgramFiles(x86)'], process.env.LOCALAPPDATA].filter(Boolean);
  const exe = [['Google', 'Chrome', 'Application', 'chrome.exe'], ['Microsoft', 'Edge', 'Application', 'msedge.exe']]
    .flatMap((p) => roots.map((r) => path.join(r, ...p))).find((p) => fs.existsSync(p));
  const p = spawn(exe || 'explorer.exe', exe ? ['--new-window', url] : [url], { detached: true, stdio: 'ignore' });
  p.on('error', () => {});
  p.unref();
}

let closing = false;
function shutdown(restart) {
  if (closing) return;
  closing = true;
  for (const p of pages) push(p, { end: restart === true ? 'restart' : 'quit' });
  for (const p of children) p.kill('SIGKILL');
  lib.flush(); shelf.flush();
  setTimeout(() => { try { fs.rmSync(CACHE, { recursive: true, force: true }); } catch { /* 下次啟動再清 */ } process.exit(0); }, 200);
}
for (const s of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(s, () => shutdown());

async function call(port, name, data) {
  const r = await fetch(`http://127.0.0.1:${port}/api/${name}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data || {}), signal: AbortSignal.timeout(2000) });
  return r.json();
}
const listen = (port) => new Promise((resolve, reject) => {
  server.once('error', reject);
  server.listen(port, '0.0.0.0', () => { server.removeListener('error', reject); resolve(); });
});
const pageUrl = (port, id) => `http://localhost:${port}/${id ? '?h=' + id : ''}`;

(async () => {
  const file = process.argv[2] ? path.resolve(process.argv[2]) : null;
  for (let tries = 0; ; tries++) {
    try { await listen(PORT); break; } catch (e) {
      if (!['EADDRINUSE', 'EACCES'].includes(e.code) || tries >= 9) throw e;
      const mine = await call(PORT, 'hello').then((r) => r.app === 'sofareel', () => false);
      if (mine && !PACKAGED) {
        const id = file ? (await call(PORT, 'handoff', { file })).id : null;
        console.log('播放器已經在執行，直接開啟網頁');
        openBrowser(pageUrl(PORT, id));
        setTimeout(() => process.exit(0), 500);
        return;
      }
      PORT++; // 被別的程式占用，換下一個
    }
  }
  fs.rmSync(CACHE, { recursive: true, force: true, maxRetries: 3 });
  fs.mkdirSync(CACHE, { recursive: true });
  tray('READY ' + PORT);
  const id = file ? (await api.handoff({ file })).id : null;
  openBrowser(pageUrl(PORT, id));
  await detectEncoder();
  const lan = await lanInfo();
  console.log(`SofaReel 沙發放映室 ${VERSION} 已啟動\n  介面：http://localhost:${PORT}\n  電視讀取位址：http://${lan.best || '（找不到區網 IP）'}:${PORT}`);
  console.log(ffmpegOk ? `  轉碼器：${encoder}` : '  找不到 FFmpeg');
})().catch((e) => { console.error('無法啟動', e); process.exit(1); });
