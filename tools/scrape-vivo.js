// vivo 官方零配件价格（JSON 接口，无需 SN）
// 用法：node tools/scrape-vivo.js [机型数=40] [--write]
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
  'Referer': 'https://www.vivo.com.cn/service/accessory'
};
const PART_MAP = [
  [/屏幕|显示屏/, '屏幕总成'],
  [/电池盖|后盖|外壳/, '后盖/外壳'],
  [/主板/, '主板'],
  [/电池/, '电池'],
  [/摄像头/, '摄像头'],
  [/扬声器|听筒|麦克风/, '扬声器/麦克风'],
  [/键盘/, '键盘/C壳'],
  [/风扇|散热/, '散热模组'],
  [/充电|尾插|副板|数据线/, '充电口/小板'],
  [/指纹/, '指纹识别模组']
];
const mapPart = (name) => {
  for (const [re, part] of PART_MAP) if (re.test(name)) return part;
  return String(name || '').slice(0, 24);
};

const form = (obj) => Object.entries(obj).map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`).join('&');

async function postForm(url, body) {
  const res = await fetch(url, { method: 'POST', headers: { ...H, 'Content-Type': 'application/x-www-form-urlencoded' }, body });
  return res.json();
}

async function flush(rows, state, url, counters) {
  if (!rows.length) return;
  const map = state.calibratedMap || {};
  const models = Array.isArray(state.customModels) ? state.customModels : [];
  for (const r of rows) {
    const key = `vivo__${r.model}__中国__${r.part}`.replace(/[.#$\[\]/]/g, '_');
    const prev = map[key];
    const anchors = Array.isArray(prev?.historyAnchors) ? [...prev.historyAnchors] : (Array.isArray(prev?.h) ? prev.h.map(pair => ({ date: pair[0], priceCny: pair[1] })) : []);
    if (!prev || Number(prev.priceCny) !== r.price) {
      anchors.push({ date: today, quarter: '2026Q4', priceCny: r.price, origPrice: r.price, currency: 'CNY', note: prev ? `价格变动 (${prev.priceCny} -> ${r.price})` : 'vivo 官方零配件价首次归档' });
      counters.changed++;
    }
    map[key] = {
      category: r.category, model: r.model, part: r.part, rawPartName: r.rawPart,
      priceCny: r.price, origPrice: r.price, currency: 'CNY', taxIncluded: true,
      laborFee: r.labor, doorFee: null, note: `vivo 官方零配件价（${r.rawPart}）`, lastCheckedAt: today,
      h: (anchors.length > 12 ? [anchors[0], ...anchors.slice(-11)] : anchors).map(a => [a.date, a.priceCny])
    };
    const m = models.find(x => x.brand === 'vivo' && x.name === r.model);
    if (m) { if (!Array.isArray(m.parts)) m.parts = []; if (!m.parts.includes(r.part)) m.parts.push(r.part); }
    else models.push({ id: `vv_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`, brand: 'vivo', category: r.category, name: r.model, availableCountries: ['中国'], parts: [r.part], source: 'official-json', isOffline: false });
  }
  state.calibratedMap = map;
  state.customModels = models;
  state.lastSyncAt = Date.now();
  for (let i = 0; i < 4; i++) {
    try {
      const put = await fetch(url, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(state) });
      if (!put.ok) throw new Error(`HTTP ${put.status}`);
      console.log(`  [落盘] +${rows.length} 条（累计变动 ${counters.changed}）`);
      logOp('price_write', 'vivo 写入 ' + rows.length + ' 条，变动 ' + counters.changed);
      return;
    } catch (e) { console.log(`  写入重试 ${i + 1}: ${e.message}`); await new Promise(r => setTimeout(r, 5000)); }
  }
}

(async () => {
  const list = await postForm('https://www.vivo.com.cn/service/accessory/product/list', '');
  const series = Array.isArray(list.data) ? list.data : [];
  const products = [];
  for (const s of series) for (const p of (s.products || [])) products.push({ ...p, seriesName: s.seriesName });
  const pads = products.filter(p => (/Pad/i.test(p.name) || /平板/.test(p.seriesName)) && !/WATCH|手表/i.test(p.name));
  console.log(`vivo 全部 ${products.length} 个机型，平板 ${pads.length} 个`);
  const targets = pads.slice(0, LIMIT);

  const rows = [];
  for (const p of targets) {
    let skus = [];
    try {
      const r = await fetch(`https://cust.vivo.com.cn/commonservice/repair-component/product/sku?productId=${p.id}`, { headers: H });
      const j = await r.json();
      skus = Array.isArray(j.data) ? j.data : [];
    } catch (_) {}
    if (!skus.length) { console.log(`  ${p.name} -> 无 SKU`); continue; }
    let n = 0;
    for (const sku of skus.slice(0, 3)) {
      const q = await postForm('https://www.vivo.com.cn/service/accessory/query/v2', form({ productId: p.id, skuCode: sku.skuCode }));
      for (const cat of (q.data || [])) {
        const items = cat.items || [];
        for (const it of items) {
          const val = Number(it.promotionPrice || it.price);
          if (!val) continue;
          const dupKey = p.name + '__' + mapPart(it.componentName || cat.categoryName);
          if (rows.some(r => r.model + '__' + r.part === dupKey)) continue;
          rows.push({
            model: p.name, category: '平板',
            part: mapPart(it.componentName || cat.categoryName),
            rawPart: it.componentName || cat.categoryName,
            price: val,
            labor: it.manualFee ? Number(it.manualFee) : null
          });
          n++;
        }
      }
    }
    console.log(`  ${p.name} -> ${n} 条`);
  }
  console.log(`\n共解析 ${rows.length} 条`);
  const out = path.join(__dirname, '..', 'test-artifacts', `vivo-rows-${Date.now()}.json`);
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, JSON.stringify(rows, null, 1), 'utf8');
  console.log('明细：' + path.relative(path.join(__dirname, '..'), out));

  if (!WRITE) { console.log('演练模式（加 --write 写入云端）'); return; }
  const url = `${DB}/artifacts/${APP_ID}/priceMonitor.json`;
  let state = null;
  for (let i = 0; i < 5; i++) {
    try { const r = await fetch(url); if (!r.ok) throw new Error('HTTP ' + r.status); state = await r.json(); break; }
    catch (e) { console.log('  读取云端重试 ' + (i + 1) + ': ' + e.message); await new Promise(res => setTimeout(res, 5000)); }
  }
  if (!state) { console.log('⚠ 云端读取失败，本轮跳过写入（下次运行会补上）'); return; }
  const counters = { changed: 0 };
  await flush(rows, state, url, counters);
  console.log(`✅ 已写入云端：变动 ${counters.changed} 条`);
})().catch(e => { console.error('❌', e.message); process.exit(1); });
