'use strict';
// 用真的 Chrome 檢查全螢幕時字幕與控制列不重疊。沒有安裝 Chrome 就略過
const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('fs'), os = require('os'), path = require('path');

const chrome = [process.env.CHROME, '/usr/bin/google-chrome', '/usr/bin/chromium', 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'].find((p) => p && fs.existsSync(p));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test('全螢幕時字幕不被控制列蓋住', { skip: !chrome || typeof WebSocket === 'undefined', timeout: 60000 }, async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sofareel-test-'));
  const PORT = 8391, DEBUG = 9391;
  const server = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], { env: { ...process.env, PORT, NO_OPEN: '1', LOCALAPPDATA: tmp, SOFAREEL_UPDATE_API: 'http://127.0.0.1:1/' }, stdio: 'ignore' });
  const browser = spawn(chrome, ['--headless=new', '--no-sandbox', '--no-first-run', `--remote-debugging-port=${DEBUG}`, `--user-data-dir=${path.join(tmp, 'chrome')}`, '--window-size=1280,720', `http://localhost:${PORT}/`], { stdio: 'ignore' });
  t.after(async () => { browser.kill('SIGKILL'); server.kill('SIGKILL'); await sleep(300); fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); });

  let page;
  for (let i = 0; i < 100 && !page; i++) { await sleep(200); page = await fetch(`http://127.0.0.1:${DEBUG}/json`).then((r) => r.json()).then((l) => l.find((x) => x.type === 'page'), () => null); }
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((r) => { ws.onopen = r; });
  let id = 0;
  const waiting = new Map();
  ws.onmessage = (e) => { const m = JSON.parse(e.data); if (waiting.has(m.id)) { waiting.get(m.id)(m); waiting.delete(m.id); } };
  const send = (method, params = {}) => new Promise((r) => { waiting.set(++id, r); ws.send(JSON.stringify({ id, method, params })); });
  const run = async (expression) => {
    const { result } = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: true });
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception.description);
    return result.result.value;
  };
  await send('Page.navigate', { url: `http://localhost:${PORT}/` });
  for (let i = 0; i < 50 && !(await run("typeof server !== 'undefined' && !!server").catch(() => false)); i++) await sleep(200);

  // 不需要真的影片：放一段雙字幕、最大字級的假字幕
  await run(`cur = { key: 'x', duration: 100, subs: [], name: 'x', file: 'x' }; source = {}; cover('');
    slots.forEach((s, i) => Object.assign(s, { id: 'x' + i, cues: [{ s: 0, e: 100, t: '第一行\\n第二行' }] })); style.size = 2; applyStyle()`);
  const state = () => run("(() => { const s = $('subs').getBoundingClientRect(), b = $('bar').getBoundingClientRect(); return { text: $('subs').textContent, idle: $('stagewrap').classList.contains('idle'), subs: s.bottom, top: s.top, bar: b.top, height: innerHeight, full: !!document.fullscreenElement, tip: $('tip').matches(':popover-open') }; })()");

  await run("$('stagewrap').requestFullscreen()");
  await sleep(600);
  let s = await state();
  assert.ok(s.full && s.text.length > 0 && !s.idle);
  assert.ok(s.subs <= s.bar, `字幕底部 ${s.subs} 應在控制列頂端 ${s.bar} 之上`);
  assert.ok(s.top >= 0, '放大的雙字幕仍在畫面內');
  // Windows 的硬體疊加層會蓋掉黑邊上的字幕，這層不能少（見 index.html 的 #veil）
  assert.ok(await run("(() => { const e = $('veil'), a = e.getBoundingClientRect(), b = v.getBoundingClientRect(), c = getComputedStyle(e); return parseFloat(c.backgroundColor.split(',')[3]) > 0 && c.opacity === '1' && a.width >= b.width && a.height >= b.height && !!(v.compareDocumentPosition(e) & 4); })()"), '影片上要有一層幾乎透明的遮罩');

  // 選單在全螢幕裡要點得到
  assert.ok(await run("(() => { openMenu([['check', '測試', () => {}]], { x: 300, y: 300 }); const b = $('menu').firstElementChild, r = b.getBoundingClientRect(), hit = document.elementFromPoint(r.x + 5, r.y + 5); $('menu').hidePopover(); return b.contains(hit); })()"), '全螢幕時選單點不到');

  await run("showTip($('title')); 0");
  await sleep(3000); // 沒有移動滑鼠也要自動隱藏
  s = await state();
  assert.ok(s.idle && !s.tip, '控制列與說明框應已隱藏');
  assert.ok(s.subs > s.bar, '控制列隱藏後字幕回到底部');

  await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'ArrowRight', code: 'ArrowRight' });
  await sleep(500);
  s = await state();
  assert.ok(!s.idle && s.subs <= s.bar, '按鍵後控制列出現，字幕再次上移');
});
