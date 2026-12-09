// 华为补抓缺失机型：枚举目录 → 对库里没有的机型查价 → 写入价格行
// 用法：node tools/backfill-hw.js <国家> [--max=200] [--write]
const fs = require('fs');
const path = require('path');
const cfgAll = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'config', 'xhr_endpoints.json'), 'utf8'));
const DB = process.env.FIREBASE_DB_URL || 'https://pc-ai-insights-default-rtdb.asia-southeast1.firebasedatabase.app';
const APP_ID = process.env.SAFE_APP_ID || '1_676319801033_web_fe725fd11529ebef886718';
const BASE = `${DB}/artifacts/${APP_ID}/priceMonitor`;

const country = process.argv[2];
const MAX = Number((process.argv.find(a => a.startsWith('--max=')) || '').split('=')[1]) || 200;
const WRITE = process.argv.includes('--write');
if (!country) { console.error('用法：node tools/backfill-hw.js <国家> [--max=200] [--write]'); process.exit(1); }
const cfg = cfgAll['华为__' + country];
if (!cfg || !cfg.catalog) { console.error('配置缺失：华为__' + country); process.exit(1); }

const H = Object.assign({ 'User-Agent': 'Mozilla/5.0', 'Accept': 'application/json', 'Content-Type': 'application/json' }, cfg.headers || {});
const sanitize = (s) => String(s).replace(/[.#$\[\]\/]/g, '_');
const today = new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10);
const PART_RULES = [
  [/屏幕|显示屏|液晶|显示器面板/i, '屏幕总成'],
  [/主板|系统板/i, '主板'],
  [/电池/i, '电池'],
  [/摄像|镜头/i, '摄像头'],
  [/后盖|后壳|外壳/i, '后盖/外壳'],
  [/键盘/i, '键盘/C壳'],
  [/扬声器|喇叭|麦克风/i, '扬声器/麦克风'],
  [/风扇|散热/i, '风扇/散热模组'],
  [/硬盘|SSD|固态|存储/i, '硬盘(SSD)'],
  [/内存/i, '内存'],
  [/电源适配器|充电器/i, '电源适配器'],
  [/卡托|SIM/i, '卡托'],
  [/指纹/i, '指纹识别模组'],
  [/手写笔|触控笔/i, '手写笔'],
  [/接口|尾插|小板/i, '充电口/小板']
];
const mapPart = (n) => { for (const [re, p] of PART_RULES) if (re.test(n)) return p; return String(n || '').slice(0, 24); };
const parseKey = (k) => { const s = String(k).split('__'); if (s.length < 4) return null; return { brand: s[0], model: s[1], country: String(s[2] || '').replace(/^_+/, '') }; };
const parseResp = async (r) => { let t = await r.text(); const i = t.indexOf('('), j = t.lastIndexOf(')'); if (i >= 0 && j > i) t = t.slice(i + 1, j); return JSON.parse(t); };
const list = async (level, pid) => {
  const u = `${cfg.catalog.baseUrl}/queryNewCommodityList/1000?productLevel=${level}${pid ? '&productId=' + pid : ''}&${cfg.catalog.query}`;
  try { const j = await parseResp(await fetch(u, { headers: H })); return (j.responseData && j.responseData.productList) || []; } catch (_) { return []; }
};
const parts = (rd) => {
  const out = [];
  if (Array.isArray(rd.itemTypeInfoList)) out.push(...rd.itemTypeInfoList);
  (rd.serviceMaClassifyList || []).forEach(g => { if (Array.isArray(g.itemTypeInfoList)) out.push(...g.itemTypeInfoList); });
  return out;
};

(async () => {
  const existing = new Set();
  let shallow = {};
  for (let i = 0; i < 5; i++) {
    try { const r = await fetch(`${BASE}/calibratedMap.json?shallow=true`); shallow = await r.json() || {}; break; }
    catch (_) { await new Promise(res => setTimeout(res, 5000)); }
  }
  for (const k of Object.keys(shallow)) {
    const p = parseKey(k);
    if (p && p.brand === '华为' && p.country === country) existing.add(sanitize(p.model));
  }
  const cats = cfg.catalog.categories || [];
  const lv2 = await list('lv2', cfg.catalog.rootProductId);
  const roots = (lv2.length ? lv2 : [{ productId: '' }]).filter(x => !cats.length || cats.some(c => String(x.displayName || '').includes(c)));
  const skus = [];
  for (const cat of roots) {
    for (const s of await list('lv3', cat.productId)) {
      for (const p of await list('lv4', s.productId)) {
        for (const c of await list('lv5', p.productId)) {
          for (const it of await list('lv6', c.productId)) {
            skus.push({ sku: it.productId, model: it.displayName, category: String(cat.displayName || '') });
          }
        }
      }
    }
  }
  const missing = skus.filter(x => x.model && !existing.has(sanitize(x.model)));
  console.log(`${country}: 目录 ${skus.length} SKU，缺价机型 ${missing.length}，本轮 ${Math.min(MAX, missing.length)}`);
  let written = 0, empty = 0, zero = 0;
  for (const m of missing.slice(0, MAX)) {
    let rd = null;
    try { const j = await parseResp(await fetch(cfg.url, { method: 'POST', headers: H, body: JSON.stringify(Object.assign({}, cfg.body, { skuCode: m.sku })) })); rd = j.responseData || {}; } catch (_) { continue; }
    const list0 = parts(rd);
    if (!list0.length) { empty++; continue; }
    const priced = list0.filter(it => Number(((it.serviceItemPrice || [])[0] || (it.ServiceItemPrice || [])[0] || {}).totalPrice || ((it.serviceItemPrice || [])[0] || (it.ServiceItemPrice || [])[0] || {}).price) > 0);
    if (!priced.length && list0.length) {
      zero++;
      if (WRITE) {
        const mk = encodeURIComponent(sanitize(`华为__${m.model}__${country}`));
        try { await fetch(`${BASE}/unavailableModels/${mk}.json`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ brand: '华为', model: m.model, country, reason: '接口返回部件但报价为空（未公布价格）', checkedAt: today }) }); } catch (_) {}
      }
      continue;
    }
    const category = /笔记本/.test(m.category) ? '笔记本' : /平板/.test(m.category) ? '平板' : /显示器/.test(m.category) ? '显示器' : /台式/.test(m.category) ? '台式机' : /打印/.test(m.category) ? '打印机' : '平板';
    for (const it of list0) {
      const price0 = (it.serviceItemPrice || [])[0] || (it.ServiceItemPrice || [])[0] || {};
      const val = Number(price0.totalPrice || price0.price);
      if (!val) continue;
      const part = mapPart(it.sparePartTypeLocalDesc);
      const key = encodeURIComponent(sanitize(`华为__${m.model}__${country}__${part}`));
      const row = {
        category, model: m.model, part, rawPartName: it.sparePartTypeLocalDesc,
        priceCny: Math.round(val * 100) / 100, origPrice: Math.round(val * 100) / 100, currency: 'CNY',
        taxIncluded: true, laborFee: price0.labourCost ? Number(price0.labourCost) : null,
        note: `华为官网备件价（${it.sparePartTypeLocalDesc}）`, lastCheckedAt: today,
        minPriceCny: Math.round(val * 100) / 100, maxPriceCny: Math.round(val * 100) / 100,
        h: [[today, Math.round(val * 100) / 100]]
      };
      if (!WRITE) { written++; continue; }
      try { const r = await fetch(`${BASE}/calibratedMap/${key}.json`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(row) }); if (r.ok) written++; } catch (_) {}
    }
  }
  console.log(`${country}: 写入 ${written} 条，无部件 ${empty}，有部件无价 ${zero}${WRITE ? '' : '（演练）'}`);
  if (WRITE) {
    await fetch(`${DB}/artifacts/${APP_ID}/opLog/${Date.now()}.json`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ts: new Date().toISOString(), action: 'backfill_hw', detail: `${country}: 补抓缺口机型，写入 ${written} 条`, actor: 'agent' }) });
  }
})();
