// 產生發布說明：CHANGELOG 中比上次發布新的每一版。用法：node notes.mjs CHANGELOG.md 1.7.0 v1.5.2
import fs from 'node:fs';
const [file, version, last] = process.argv.slice(2);
const num = (v) => v.replace(/^v/, '').split('.').map(Number);
const newer = (a, b) => { const x = num(a), y = num(b); for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] > y[i]; return false; };
const all = fs.readFileSync(file, 'utf8').split(/^## /m).slice(1).map((s) => ({ v: s.split('\n')[0].trim(), text: s.slice(s.indexOf('\n')).trim() }));
const picked = all.filter((s) => s.v === version || (last && newer(s.v, last) && newer(version, s.v)));
if (!picked.some((s) => s.v === version && s.text)) { console.error(`::error::${file} 沒有 ${version} 的說明`); process.exit(1); }
console.log(picked.length === 1 ? picked[0].text : picked.map((s) => `## ${s.v}\n\n${s.text}`).join('\n\n'));
