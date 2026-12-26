'use strict';
// 多語系。以繁體中文原文當索引，其他語言放在 lang/<代碼>.js；瀏覽器與伺服器共用
// 寫法：t('找到 {n} 份', { n: 3 })；譯文可用 {n:video|videos} 依數量選單複數
(function (root) {
  const DICT = typeof module !== 'undefined' ? { en: require('./lang/en') } : root.LANG_DICT || {};
  const NAMES = { 'zh-TW': '繁體中文', en: 'English' };
  let lang = 'zh-TW';
  // 'auto' 依系統語言：中文用繁體中文，其他用英文
  function resolve(want, system) {
    if (NAMES[want]) return want;
    return /^zh\b/i.test(system || '') ? 'zh-TW' : 'en';
  }
  function t(key, vars) {
    let s = key;
    if (lang !== 'zh-TW') {
      s = DICT[lang] && DICT[lang][key];
      if (s === undefined) { console.error('[缺少翻譯]', lang, key); s = key; }
    }
    if (!vars) return s;
    return s.replace(/\{(\w+)(?::([^|}]*)\|([^}]*))?\}/g, (m, k, one, many) => (vars[k] === undefined ? m : one === undefined ? vars[k] : String(vars[k]) === '1' ? one : many));
  }
  // 標點也隨語言改變
  const sep = () => (lang === 'zh-TW' ? '・' : ' · ');
  const paren = (s) => (lang === 'zh-TW' ? `（${s}）` : ` (${s})`);

  const CJK = /[\u4e00-\u9fff]/;
  const squeeze = (s) => s.replace(/\s+/g, ' ').trim();
  // 翻譯寫在 HTML 裡的文字。含有連結或 <kbd> 的整段標上 data-h，連同標籤一起翻
  function applyTo(doc) {
    doc.documentElement.lang = lang === 'zh-TW' ? 'zh-Hant' : lang;
    if (lang === 'zh-TW') return;
    for (const el of doc.querySelectorAll('[data-h]')) el.innerHTML = t(squeeze(el.innerHTML));
    for (const el of doc.querySelectorAll('*')) for (const a of ['data-tip', 'aria-label', 'placeholder']) if (CJK.test(el.getAttribute(a) || '')) el.setAttribute(a, t(el.getAttribute(a)));
    const walk = doc.createTreeWalker(doc.body, 4);
    for (let n = walk.nextNode(); n; n = walk.nextNode()) {
      if (CJK.test(n.data) && !/^(SCRIPT|STYLE)$/.test(n.parentNode.nodeName)) n.data = n.data.replace(/\S[\s\S]*\S|\S/, (s) => t(squeeze(s)));
    }
  }
  const api = { t, sep, paren, resolve, applyTo, squeeze, NAMES, get lang() { return lang; }, set lang(v) { if (NAMES[v]) lang = v; } };
  if (typeof module !== 'undefined') module.exports = api; else root.I18N = api;
})(this);
