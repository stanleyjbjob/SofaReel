// 建置 Windows 安裝程式（在 Linux 上執行，需要 unzip、makensis、x86_64-w64-mingw32-gcc）
// 產出：build/SofaReel-Setup.exe 與 build/SHA256SUMS.txt
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import * as R from 'resedit';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.dirname(here);
const out = path.join(root, 'build');
const dist = path.join(out, 'dist');
const cache = path.join(out, 'cache');
const { version } = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error('package.json 的版本要是 x.y.z');
const run = (cmd, args, cwd = here) => execFileSync(cmd, args, { cwd, stdio: 'inherit' });
const sha256 = (f) => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');

// 內建元件固定版本並核對雜湊；升級時兩者一起改，並更新 licenses/README.txt
const NODE = { file: 'node-22.24.0.exe', url: 'https://nodejs.org/dist/v22.24.0/win-x64/node.exe', sha: 'f691be7921d1e32d13307f3ed4ef16958d2ea36b69586c5a51043cbd220ca825' };
const FFMPEG = { file: 'ffmpeg-7.1.1-essentials_build.zip', url: 'https://github.com/GyanD/codexffmpeg/releases/download/7.1.1/ffmpeg-7.1.1-essentials_build.zip', sha: '04861d3339c5ebe38b56c19a15cf2c0cc97f5de4fa8910e4d47e5e6404e4a2d4' };
function fetchFile({ file, url, sha }) {
  const f = path.join(cache, file);
  if (!fs.existsSync(f)) run('curl', ['-fsSL', '--retry', '3', '-o', f, url]);
  const got = sha256(f);
  if (got !== sha) { fs.rmSync(f); throw new Error(`${file} 雜湊不符：${got}`); }
  return f;
}

fs.mkdirSync(cache, { recursive: true });
fs.rmSync(dist, { recursive: true, force: true });
for (const d of ['app/public/lang', 'licenses']) fs.mkdirSync(path.join(dist, d), { recursive: true });

// 伺服器程式＝Node 換上圖示與版本資訊，並改成不開主控台視窗
{
  const exe = R.NtExecutable.from(fs.readFileSync(fetchFile(NODE)), { ignoreCert: true });
  exe.newHeader.optionalHeader.subsystem = 2;
  const res = R.NtExecutableResource.from(exe);
  const ico = R.Data.IconFile.from(fs.readFileSync(path.join(here, 'app.ico')));
  const group = R.Resource.IconGroupEntry.fromEntries(res.entries)[0];
  R.Resource.IconGroupEntry.replaceIconsForResource(res.entries, group ? group.id : 1, 1033, ico.icons.map((i) => i.data));
  const vi = R.Resource.VersionInfo.fromEntries(res.entries)[0];
  const v = version.split('.').map(Number);
  vi.setFileVersion(...v, 0, 1033);
  vi.setProductVersion(...v, 0, 1033);
  for (const l of vi.getAllLanguagesForStringValues()) vi.setStringValues(l, { ProductName: 'SofaReel', FileDescription: 'SofaReel Server', InternalName: 'SofaReelServer', OriginalFilename: 'SofaReelServer.exe', CompanyName: '' });
  vi.outputToResourceEntries(res.entries);
  res.outputResource(exe);
  fs.writeFileSync(path.join(dist, 'SofaReelServer.exe'), Buffer.from(exe.generate()));
}

// 右下角圖示程式
{
  const rc = fs.readFileSync(path.join(here, 'launcher.rc'), 'utf8').replaceAll('@VERSION4@', version.replaceAll('.', ',') + ',0').replaceAll('@VERSION@', version);
  fs.writeFileSync(path.join(out, 'launcher.rc'), rc);
  run('x86_64-w64-mingw32-windres', ['-c', '65001', '-I', here, path.join(out, 'launcher.rc'), '-O', 'coff', '-o', path.join(out, 'launcher.res')]);
  run('x86_64-w64-mingw32-gcc', ['-std=gnu11', '-O2', '-Wall', '-municode', '-mwindows', '-static', '-s', 'launcher.c', path.join(out, 'launcher.res'), '-o', path.join(dist, 'SofaReel.exe'), '-lshell32', '-lole32', '-lgdi32', '-ladvapi32']);
}

run('unzip', ['-qojd', dist, fetchFile(FFMPEG), '*/bin/ffmpeg.exe', '*/bin/ffprobe.exe']);
run('unzip', ['-qojd', path.join(dist, 'licenses'), path.join(cache, FFMPEG.file), '*/LICENSE']);
fs.renameSync(path.join(dist, 'licenses', 'LICENSE'), path.join(dist, 'licenses', 'FFmpeg-GPLv3.txt'));
for (const f of ['server.js', 'subs.js', 'updater.js', 'net.js', 'naming.js', 'opensubs.js', 'tmdb.js', 'jsonfile.js', 'library.js', 'guard.js', 'shelf.js', 'package.json']) fs.copyFileSync(path.join(root, f), path.join(dist, 'app', f));
for (const f of ['index.html', 'app.js', 'audio.js', 'i18n.js', 'lang/en.js', 'hls.min.js']) fs.copyFileSync(path.join(root, 'public', f), path.join(dist, 'app/public', f));
fs.copyFileSync(path.join(root, 'public/hls.LICENSE.txt'), path.join(dist, 'licenses/hls.js.txt'));
fs.copyFileSync(path.join(here, 'licenses/Node.txt'), path.join(dist, 'licenses/Node.txt'));
fs.copyFileSync(path.join(root, 'LICENSE'), path.join(dist, 'licenses/SofaReel.txt'));
fs.writeFileSync(path.join(dist, 'licenses/README.txt'), '\ufeff' + fs.readFileSync(path.join(here, 'licenses/README.txt'), 'utf8').replace(/\n/g, '\r\n'));
fs.copyFileSync(path.join(here, 'app.ico'), path.join(dist, 'app.ico'));

const setup = path.join(out, 'SofaReel-Setup.exe');
// FAST=1：不壓縮，開發測試用
run('makensis', ['-V2', '-INPUTCHARSET', 'UTF8', `-DVERSION=${version}`, ...(process.env.FAST ? ['-DFAST'] : []), 'setup.nsi']);
fs.writeFileSync(path.join(out, 'SHA256SUMS.txt'), `${sha256(setup)}  SofaReel-Setup.exe\n`);
console.log(`完成：${setup}（${version}，${(fs.statSync(setup).size / 1e6).toFixed(0)} MB）`);
