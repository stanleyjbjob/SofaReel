'use strict';
// 小型 JSON 設定檔：先寫暫存檔再改名，避免寫到一半斷電而損壞
const fs = require('fs');
const path = require('path');

module.exports = function jsonFile(file, defaults) {
  let data = { ...defaults };
  try { data = { ...defaults, ...JSON.parse(fs.readFileSync(file, 'utf8')) }; } catch { /* 第一次執行 */ }
  let timer = null;
  const flush = () => {
    clearTimeout(timer); timer = null;
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file + '.tmp', JSON.stringify(data));
      fs.renameSync(file + '.tmp', file);
    } catch (e) { console.error('[無法儲存]', file, e.message); }
  };
  return { data, flush, save() { if (!timer) timer = setTimeout(flush, 500); } };
};
