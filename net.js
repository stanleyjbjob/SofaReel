'use strict';
// 對外連線：只允許 https 與指定網域，會跟隨轉址。測試時用環境變數改連本機的假伺服器
const http = require('http');
const https = require('https');
const { t } = require('./public/i18n');

function open(url, { method = 'GET', headers = {}, body, hosts, test = false, timeout = 30000, hops = 5 } = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    if (!test && (u.protocol !== 'https:' || !hosts.test(u.hostname))) return reject(new Error(t('不允許的網址：') + u.hostname));
    const h = { ...headers };
    if (body !== undefined) h['Content-Length'] = Buffer.byteLength(body);
    const req = (u.protocol === 'https:' ? https : http).request(u, { method, headers: h }, (res) => {
      if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location) {
        res.resume();
        if (!hops) return reject(new Error(t('轉址次數過多')));
        const next = new URL(res.headers.location, u);
        // 換了主機就不帶金鑰過去
        const keep = next.host === u.host ? headers : Object.fromEntries(Object.entries(headers).filter(([k]) => !/^(api-key|authorization)$/i.test(k)));
        const same = [307, 308].includes(res.statusCode);
        return resolve(open(next.href, { method: same ? method : 'GET', headers: keep, body: same ? body : undefined, hosts, test, timeout, hops: hops - 1 }));
      }
      resolve(res);
    });
    req.setTimeout(timeout, () => req.destroy(new Error(t('連線逾時'))));
    req.on('error', reject);
    req.end(body);
  });
}

async function fetchAll(url, opts = {}, limit = 10e6) {
  const res = await open(url, opts);
  const chunks = [];
  let n = 0;
  for await (const c of res) { n += c.length; if (n > limit) { res.destroy(); throw new Error(t('回應過大')); } chunks.push(c); }
  return { status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) };
}

module.exports = { open, fetchAll };
