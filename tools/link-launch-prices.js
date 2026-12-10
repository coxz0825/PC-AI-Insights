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
const fetchT = async (url, opts = {}, ms = 15000) => {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), ms);
  try { return await fetch(url, { ...opts, signal: ctrl.signal }); } finally { clearTimeout(timer); }
};
const norm = (s) => String(s || '').toLowerCase();
const compact = (s) => { let x = norm(s); for (const [re, rep] of SYN) x = x.replace(re, rep); return x.replace(/[^a-z0-9\u4e00-\u9fa5]/g, ''); };
const _ccCache = new Map();
const STRIP = /大陆电商版|官方版|官旗版|京东|天猫|苏宁|渠道版|\d+ghz|wifi|lte|5g|4g|cellular|全网通|插卡/g;
const compactCore = (s) => { const k = String(s || ''); if (_ccCache.has(k)) return _ccCache.get(k); const v = compact(k).replace(STRIP, ''); _ccCache.set(k, v); return v; };
const SYN = [[/拯救者/g,'legion'],[/天选/g,'tuf'],[/灵耀/g,'zenbook'],[/无畏/g,'vivobook'],[/红米/g,'redmi'],[/小米/g,'xiaomi'],[/一加/g,'oneplus'],[/荣耀/g,'honor'],[/华为/g,'huawei'],[/小新/g,'xiaoxin'],[/平板/g,'pad'],[/笔记本/g,'book']];
const tokens = (s) => {
  let x = norm(s);
  for (const [re, rep] of SYN) x = x.replace(re, rep);
  return (x.match(/[a-z0-9]{2,}|[\u4e00-\u9fa5]{2,}/g) || []).filter(t => !/^(the|and|pro|plus|max|gb|tb|wifi|lte|5g|4g|gen|款)$/.test(t));
};

(async () => {
  let cm = null;
  for (let i = 0; i < 5; i++) { try { cm = await (await fetchT(`${BASE}/customModels.json`)).json(); break; } catch (_) { await new Promise(r => setTimeout(r, 4000)); } }
  if (!cm) { console.error('读取机型库失败'); process.exit(1); }
  const models = (Array.isArray(cm) ? cm : Object.values(cm || {})).slice();
  // 价格键里存在、但机型库没登记的型号也纳入匹配（只需名字）
  try {
    const keys = Object.keys(await (await fetchT(`${BASE}/calibratedMap.json?shallow=true`)).json() || {});
    const seen = new Set(models.map(m => m.brand + '__' + m.name));
    for (const k of keys) {
      const seg = String(k).split('__');
      if (seg.length < 4) continue;
      const id = seg[0] + '__' + seg[1];
      if (seen.has(id)) continue;
      seen.add(id);
      models.push({ brand: seg[0], name: seg[1] });
    }
  } catch (_) {}
  const results = [];
  for (const it of items) {
    const ts = tokens(it.query);
    const key = ts.filter(t => /[a-z0-9]/i.test(t) || t.length >= 2);
    const hits = models.filter(m => {
      if (m.brand !== it.brand) return false;
      const nm = norm(m.name);
      const nc = compact(m.name);
      return key.every(t => nm.includes(t) || nc.includes(compact(t)));
    });
    // 严格化：数字型号必须一致，且命中数不超过 3，避免把 Pad 7 匹配到 Pad 6
    const digits = (String(it.query).match(/\d{1,4}/g) || []);
    const strict = hits.filter(m => digits.every(d => norm(m.name).includes(d)));
    const qc = compactCore(it.query);
    // 同名，或仅多了网络制式后缀（wifi/5g/全网通…）；Pro/Ultra/数字型号等一律拒绝
    const okRemainder = (rem) => rem === '' || /^[^a-z0-9]*$/.test(rem) || /^(wifi|lte|5g|4g|cellular|版|全网通|插卡|wlan)/.test(rem);
    const exact = strict.filter(m => {
      const cm = compactCore(m.name);
      if (cm === qc) return true;
      if (cm.startsWith(qc)) return okRemainder(cm.slice(qc.length));
      return false;
    });
    const finalHits = exact.length <= 6 ? exact : [];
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
