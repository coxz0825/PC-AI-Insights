// 机型库与官网目录对齐：华为某国，库中不在目录且无价的机型标记为已下架（isOffline）
// 用法：node tools/reconcile-hw.js <国家> [--write]
const fs = require('fs');
const path = require('path');
const cfgAll = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'config', 'xhr_endpoints.json'), 'utf8'));
const DB = process.env.FIREBASE_DB_URL || 'https://pc-ai-insights-default-rtdb.asia-southeast1.firebasedatabase.app';
const APP_ID = process.env.SAFE_APP_ID || '1_676319801033_web_fe725fd11529ebef886718';
const BASE = `${DB}/artifacts/${APP_ID}/priceMonitor`;
const country = process.argv[2];
const WRITE = process.argv.includes('--write');
if (!country) { console.error('用法：node tools/reconcile-hw.js <国家> [--write]'); process.exit(1); }
const cfg = cfgAll['华为__' + country];
if (!cfg) { console.error('配置缺失'); process.exit(1); }
const H = Object.assign({ 'User-Agent': 'Mozilla/5.0', 'Accept': 'application/json', 'Content-Type': 'application/json' }, cfg.headers || {});
const sanitize = (s) => String(s).replace(/[.#$\[\]\/]/g, '_');
const today = new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10);
const parseResp = async (r) => { let t = await r.text(); const i = t.indexOf('('), j = t.lastIndexOf(')'); if (i >= 0 && j > i) t = t.slice(i + 1, j); return JSON.parse(t); };
const list = async (level, pid) => {
  const u = `${cfg.catalog.baseUrl}/queryNewCommodityList/1000?productLevel=${level}${pid ? '&productId=' + pid : ''}&${cfg.catalog.query}`;
  try { const j = await parseResp(await fetch(u, { headers: H })); return (j.responseData && j.responseData.productList) || []; } catch (_) { return []; }
};
(async () => {
  const cats = cfg.catalog.categories || [];
  const lv2 = await list('lv2', cfg.catalog.rootProductId);
  const roots = (lv2.length ? lv2 : [{ productId: '' }]).filter(x => !cats.length || cats.some(c => String(x.displayName || '').includes(c)));
  const inCatalog = new Set();
  for (const c of roots) for (const s of await list('lv3', c.productId)) for (const p of await list('lv4', s.productId)) for (const v of await list('lv5', p.productId)) for (const it of await list('lv6', v.productId)) if (it.displayName) inCatalog.add(sanitize(it.displayName));
  console.log(`${country}: 目录机型 ${inCatalog.size}`);

  const keys = Object.keys(await (await fetch(`${BASE}/calibratedMap.json?shallow=true`)).json() || {});
  const priced = new Set();
  for (const k of keys) {
    const s = String(k).split('__');
    if (s.length >= 4 && s[0] === '华为' && String(s[2] || '').replace(/^_+/, '') === country) priced.add(sanitize(s[1]));
  }

  const cm = await (await fetch(`${BASE}/customModels.json`)).json();
  const list0 = Array.isArray(cm) ? cm : Object.values(cm || {});
  let stale = 0;
  for (const m of list0) {
    if (!m || m.brand !== '华为' || !(m.availableCountries || []).includes(country) || m.isOffline) continue;
    const sn = sanitize(m.name);
    if (inCatalog.has(sn) || priced.has(sn)) continue;
    stale++;
    m.isOffline = true;
    m.offlineSince = today;
    m.offlineNote = '官网目录未找到（疑似下架）';
  }
  console.log(`${country}: 疑似下架 ${stale} 台${WRITE ? '' : '（演练）'}`);
  if (WRITE && stale) {
    await fetch(`${BASE}/customModels.json`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(list0) });
    await fetch(`${DB}/artifacts/${APP_ID}/opLog/${Date.now()}.json`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ts: new Date().toISOString(), action: 'reconcile_models', detail: `${country}: ${stale} 台机型标记为已下架（目录未找到且无价）`, actor: 'agent' }) });
    console.log('已写回机型库');
  }
})();
