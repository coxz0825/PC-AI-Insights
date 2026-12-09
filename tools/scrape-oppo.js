// OPPO / 一加 / realme 官方备件价格（JSON 接口，无需 SN）
// 用法：node tools/scrape-oppo.js [每个品牌机型数=40] [--write]
const fs = require('fs');
const normModelName = (s) => String(s || '').replace(/\u00a0/g, ' ').replace(/[\u200b-\u200d\uFEFF]/g, '').replace(/\s+/g, ' ').trim();
const { logOp } = require('./oplog');
const path = require('path');

const LIMIT = Number(process.argv[2]) || 40;
const WRITE = process.argv.includes('--write');
const DB = process.env.FIREBASE_DB_URL || 'https://pc-ai-insights-default-rtdb.asia-southeast1.firebasedatabase.app';
const APP_ID = process.env.SAFE_APP_ID || '1_676319801033_web_fe725fd11529ebef886718';
const today = new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10);

const H = {
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
  'Accept': 'application/json',
  'Content-Type': 'application/json',
  'Referer': 'https://support.oppo.com/cn/spare-parts-price/'
};
const BRANDS = [
  { code: '11', brand: 'OPPO' },
  { code: '12', brand: '一加' },
  { code: '13', brand: 'realme' }
];

const PART_MAP = [
  [/屏幕/, '屏幕总成'],
  [/电池盖|后盖|外壳/, '后盖/外壳'],
  [/主板/, '主板'],
  [/电池/, '电池'],
  [/摄像头/, '摄像头'],
  [/扬声器|听筒|麦克风/, '扬声器/麦克风'],
  [/键盘/, '键盘/C壳'],
  [/风扇|散热/, '风扇/散热模组'],
  [/充电|尾插|副板|数据线/, '充电口/小板']
];
const mapPart = (name) => {
  for (const [re, part] of PART_MAP) if (re.test(name)) return part;
  return String(name || '').slice(0, 24);
};

async function post(url, body) {
  const res = await fetch(url, { method: 'POST', headers: H, body: JSON.stringify(body) });
  const text = await res.text();
  try { return JSON.parse(text); } catch (_) { return { code: '-1', msg: text.slice(0, 80) }; }
}

async function flush(rows, state, url, counters) {
  if (!rows.length) return;
  const map = state.calibratedMap || {};
  const models = Array.isArray(state.customModels) ? state.customModels : [];
  for (const r of rows) {
    const key = `${r.brand}__${normModelName(r.model)}__中国__${r.part}`.replace(/[.#$\[\]/]/g, '_');
    const prev = map[key];
    const anchors = Array.isArray(prev?.historyAnchors) ? [...prev.historyAnchors] : (Array.isArray(prev?.h) ? prev.h.map(pair => ({ date: pair[0], priceCny: pair[1] })) : []);
    if (!prev || Number(prev.priceCny) !== r.price) {
      anchors.push({ date: today, quarter: '2026Q4', priceCny: r.price, origPrice: r.price, currency: 'CNY', note: prev ? `价格变动 (${prev.priceCny} -> ${r.price})` : 'OPPO 官方备件价首次归档' });
      counters.changed++;
    }
    map[key] = {
      category: r.category, model: r.model, part: r.part, rawPartName: r.rawPart,
      priceCny: r.price, origPrice: r.price, currency: 'CNY', taxIncluded: true,
      laborFee: r.labor, doorFee: null, note: `OPPO 官方备件价（${r.rawPart}）`, lastCheckedAt: today,
      h: (anchors.length > 12 ? [anchors[0], ...anchors.slice(-11)] : anchors).map(a => [a.date, a.priceCny])
    };
    const m = models.find(x => x.brand === r.brand && x.name === r.model);
    if (m) { if (!Array.isArray(m.parts)) m.parts = []; if (!m.parts.includes(r.part)) m.parts.push(r.part); }
    else models.push({ id: `op_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`, brand: r.brand, category: r.category, name: r.model, availableCountries: ['中国'], parts: [r.part], source: 'official-json', isOffline: false });
  }
  state.calibratedMap = map;
  state.customModels = models;
  state.lastSyncAt = Date.now();
  for (let i = 0; i < 4; i++) {
    try {
      const put = await fetch(url, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(state) });
      if (!put.ok) throw new Error(`HTTP ${put.status}`);
      console.log(`  [落盘] +${rows.length} 条（累计变动 ${counters.changed}）`);
      logOp('price_write', 'OPPO 写入 ' + rows.length + ' 条，变动 ' + counters.changed);
      return;
    } catch (e) { console.log(`  写入重试 ${i + 1}: ${e.message}`); await new Promise(r => setTimeout(r, 5000)); }
  }
}

(async () => {
  const allRows = [];
  const master = [];
  for (const b of BRANDS) {
    const j = await post('https://sow-cms.oppo.com/oppo-api/basic/v1/getProduct', { region: 'CN', regionIsoCode2: 'cn', brandCode: b.code, isoLanguageCode: 'zh-CN', sourceRoute: '1' });
    const list = Array.isArray(j.data) ? j.data : [];
    const targets = list.filter(p => /平板|笔记本|电脑/.test(p.categoryName || '')).slice(0, LIMIT);
    console.log(`${b.brand}: 全部 ${list.length} 个，平板/笔记本 ${targets.length} 个`);
    for (const p of targets) {
      const category = /笔记本|电脑/.test(p.categoryName || '') ? '笔记本' : '平板';
      const price = await post('https://sow-cms.oppo.com/oppo-api/basic/v1/getPartPriceNew', { region: 'CN', marketingModelCode: p.marketingModelCode, regionIsoCode2: 'cn', isoLanguageCode: 'zh-CN', sourceRoute: '1' });
      const parts = (price.data && price.data.partPriceList) || [];
      let n = 0;
      for (const grp of parts) {
        const items = Array.isArray(grp.childList) && grp.childList.length ? grp.childList : [grp];
        for (const it of items) {
          const val = Number(it.retailPrice);
          if (!val) continue;
          allRows.push({
            brand: b.brand, category, model: p.marketingModelName,
            part: mapPart(it.lv3ClassificationName || it.partName),
            rawPart: it.partName || it.lv3ClassificationName,
            price: Math.round(val * 100) / 100,
            labor: it.laborCostAmount ? Math.round(Number(it.laborCostAmount) * 100) / 100 : null
          });
          n++;
        }
      }
      console.log(`  ${p.marketingModelName} -> ${n} 条`);
    }
  }
  console.log(`\n共解析 ${allRows.length} 条`);
  const out = path.join(__dirname, '..', 'test-artifacts', `oppo-rows-${Date.now()}.json`);
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, JSON.stringify(allRows, null, 1), 'utf8');
  console.log('明细：' + path.relative(path.join(__dirname, '..'), out));

  if (!WRITE) { console.log('演练模式（加 --write 写入云端）'); return; }
  const url = `${DB}/artifacts/${APP_ID}/priceMonitor.json`;
  const state = await (await fetch(url)).json();
  const counters = { changed: 0 };
  await flush(allRows, state, url, counters);
  console.log(`✅ 已写入云端：变动 ${counters.changed} 条`);
})().catch(e => { console.error('❌', e.message); process.exit(1); });
