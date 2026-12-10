// 把"媒体写法的机型 + 首发价"映射到机型库并写入 devicePrices
// 用法：node tools/link-launch-prices.js <json文件> [--write]
// JSON: [{brand, query, price, source, title, kind?}]
const fs = require('fs');
const DB = process.env.FIREBASE_DB_URL || 'https://pc-ai-insights-default-rtdb.asia-southeast1.firebasedatabase.app';
const APP_ID = process.env.SAFE_APP_ID || '1_676319801033_web_fe725fd11529ebef886718';
const BASE = `${DB}/artifacts/${APP_ID}/priceMonitor`;
const file = process.argv[2];
const WRITE = process.argv.includes('--write');
if (!file) { console.error('用法：node tools/link-launch-prices.js <json文件> [--write]'); process.exit(1); }
const items = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
const today = new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10);
const norm = (s) => String(s || '').toLowerCase();
const tokens = (s) => (norm(s).match(/[a-z0-9]{3,}|[\u4e00-\u9fa5]{2,}/g) || []).filter(t => !/^(the|and|pro|plus|max|gb|tb|wifi|lte|5g|4g|gen)$/.test(t));

(async () => {
  const cm = await (await fetch(`${BASE}/customModels.json`)).json();
  const models = (Array.isArray(cm) ? cm : Object.values(cm || {}));
  const results = [];
  for (const it of items) {
    const ts = tokens(it.query);
    const key = ts.filter(t => /[a-z0-9]/i.test(t) || t.length >= 2);
    const hits = models.filter(m => {
      if (m.brand !== it.brand) return false;
      const nm = norm(m.name);
      return key.every(t => nm.includes(t));
    });
    // 严格化：数字型号必须一致，且命中数不超过 3，避免把 Pad 7 匹配到 Pad 6
    const digits = (String(it.query).match(/\d{1,4}/g) || []);
    const strict = hits.filter(m => digits.every(d => norm(m.name).includes(d)));
    const finalHits = strict.length <= 3 ? strict : [];
    results.push({ ...it, matched: finalHits.map(m => m.name) });
    console.log(it.brand, it.query, '→ strict', strict.length, '写入', finalHits.length, finalHits.slice(0,3).map(m=>m.name.slice(0,40)).join(' | '));
  }
  if (!WRITE) return;
  let ok = 0;
  for (const r of results) {
    for (const name of r.matched) {
      const k = encodeURIComponent(`${r.brand}__${name}`.replace(/[.#$\[\]\/]/g, '_'));
      const body = { priceCny: r.price, source: r.source, kind: r.kind || 'media-launch', checkedAt: today, title: r.title || r.query };
      for (let i = 0; i < 2; i++) {
        try { const res = await fetch(`${BASE}/devicePrices/${k}.json`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }); if (res.ok) { ok++; break; } } catch (_) { await new Promise(x => setTimeout(x, 800)); }
      }
    }
  }
  console.log('已写入', ok);
})();
