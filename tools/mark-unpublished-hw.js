// 核实"官网未公布价"机型（华为某国家）：枚举目录 SKU → 对缺价机型查价 → 空则标记 unpublished
// 用法：node tools/mark-unpublished-hw.js <国家> [--max=200] [--write]
const fs = require('fs');
const path = require('path');
const cfgAll = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'config', 'xhr_endpoints.json'), 'utf8'));
const DB = process.env.FIREBASE_DB_URL || 'https://pc-ai-insights-default-rtdb.asia-southeast1.firebasedatabase.app';
const APP_ID = process.env.SAFE_APP_ID || '1_676319801033_web_fe725fd11529ebef886718';
const BASE = `${DB}/artifacts/${APP_ID}/priceMonitor`;

const country = process.argv[2];
const MAX = Number((process.argv.find(a => a.startsWith('--max=')) || '').split('=')[1]) || 200;
const WRITE = process.argv.includes('--write');
if (!country) { console.error('用法：node tools/mark-unpublished-hw.js <国家> [--max=200] [--write]'); process.exit(1); }

const cfg = cfgAll['华为__' + country];
if (!cfg || !cfg.catalog) { console.error('配置缺失：华为__' + country); process.exit(1); }

const H = Object.assign({ 'User-Agent': 'Mozilla/5.0', 'Accept': 'application/json', 'Content-Type': 'application/json' }, cfg.headers || {});
const baseUrl = cfg.catalog.baseUrl;
const query = cfg.catalog.query;
const sanitize = (s) => String(s).replace(/[.#$\[\]\/]/g, '_');
const parseKey = (k) => {
  const s = String(k).split('__');
  if (s.length < 4) return null;
  return { brand: s[0], model: s[1], country: String(s[2] || '').replace(/^_+/, ''), part: s.slice(3).join('__') };
};
const parseResp = async (r) => {
  let t = await r.text();
  const i = t.indexOf('('), j = t.lastIndexOf(')');
  if (i >= 0 && j > i) t = t.slice(i + 1, j);
  return JSON.parse(t);
};
const list = async (level, pid) => {
  const u = `${baseUrl}/queryNewCommodityList/1000?productLevel=${level}${pid ? '&productId=' + pid : ''}&${query}`;
  try { const j = await parseResp(await fetch(u, { headers: H })); return (j.responseData && j.responseData.productList) || []; } catch (_) { return []; }
};

(async () => {
  const existing = new Set();
  const keys = Object.keys(await (await fetch(`${BASE}/calibratedMap.json?shallow=true`)).json() || {});
  for (const k of keys) { const p = parseKey(k); if (p && p.brand === '华为' && p.country === country) existing.add(sanitize(p.model)); }

  // 目录遍历：lv2 → 每个分类 lv3 → lv4 → lv5 → lv6
  const skus = [];
  const lv2 = await list('lv2', cfg.catalog.rootProductId);
  const cats = Array.isArray(cfg.catalog.categories) && cfg.catalog.categories.length ? cfg.catalog.categories : null;
  const roots = (lv2.length ? lv2 : [{ productId: '' }]).filter(x => !cats || cats.some(c => String(x.displayName || '').includes(c)));
  for (const cat of roots) {
    const series = await list('lv3', cat.productId);
    for (const s of series) {
      const prods = await list('lv4', s.productId);
      for (const p of prods) {
        const cfgs = await list('lv5', p.productId);
        for (const c of cfgs) {
          const items = await list('lv6', c.productId);
          for (const it of items) skus.push({ sku: it.productId, model: it.displayName });
          if (skus.length > 3000) break;
        }
      }
    }
  }
  console.log(`${country}: 目录 SKU ${skus.length}`);

  const missing = skus.filter(x => x.model && !existing.has(sanitize(x.model)));
  console.log(`${country}: 缺价机型候选 ${missing.length}，本轮处理 ${Math.min(MAX, missing.length)}`);

  let empty = 0, priced = 0, failed = 0;
  const at = new Date().toISOString();
  for (const m of missing.slice(0, MAX)) {
    let parts = null;
    try {
      const r = await fetch(cfg.url, { method: 'POST', headers: H, body: JSON.stringify(Object.assign({}, cfg.body, { skuCode: m.sku })) });
      const j = await parseResp(r);
      const rd = j.responseData || {};
      const flat = [];
      if (Array.isArray(rd.itemTypeInfoList)) flat.push(...rd.itemTypeInfoList);
      if (Array.isArray(rd.serviceMaClassifyList)) rd.serviceMaClassifyList.forEach(g => { if (Array.isArray(g.itemTypeInfoList)) flat.push(...g.itemTypeInfoList); });
      parts = flat;
    } catch (_) { failed++; continue; }
    if (parts.length > 0) { priced++; continue; }
    empty++;
    if (!WRITE) continue;
    const key = encodeURIComponent(sanitize(`华为__${m.model}__${country}`));
    try {
      await fetch(`${BASE}/unavailableModels/${key}.json`, {
        method: 'PUT', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ brand: '华为', model: m.model, country, reason: '官网备件价接口返回空（未公布该机型备件价）', checkedAt: at })
      });
    } catch (_) {}
  }
  console.log(`${country}: 接口为空 ${empty}，实际有价 ${priced}，失败 ${failed}${WRITE ? '（已写入标记）' : '（演练）'}`);
  if (WRITE) {
    await fetch(`${DB}/artifacts/${APP_ID}/opLog/${Date.now()}.json`, {
      method: 'PUT', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ts: at, action: 'mark_unpublished_hw', detail: `${country}: 核实 ${empty} 台机型官网未公布备件价`, actor: 'agent' })
    });
  }
})();
