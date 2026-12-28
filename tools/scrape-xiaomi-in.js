// 小米印度官方备件价格（公开 JSON，无需 SN）
// 官方页面：https://www.mi.com/in/support/spare-part-prices/
// 数据接口：https://in-go.buy.mi.com/in/serviceplus/api/fos/public/v1/mi-store/spare-part?sort=id&order=DESC
// 用法：node tools/scrape-xiaomi-in.js [--write]
// 默认演练模式，只写 test-artifacts/*.json；加 --write 才写入 Firebase priceMonitor。
const fs = require('fs');
const path = require('path');
const { logOp } = require('./oplog');
const { toCny } = require('./fx-rates');

const WRITE = process.argv.includes('--write');
const DB = process.env.FIREBASE_DB_URL || 'https://pc-ai-insights-default-rtdb.asia-southeast1.firebasedatabase.app';
const APP_ID = process.env.SAFE_APP_ID || '1_676319801033_web_fe725fd11529ebef886718';
const today = new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10);
const SOURCE_PAGE = 'https://www.mi.com/in/support/spare-part-prices/';
const API = 'https://in-go.buy.mi.com/in/serviceplus/api/fos/public/v1/mi-store/spare-part?sort=id&order=DESC';
const HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
  'Accept': 'application/json',
  'Referer': SOURCE_PAGE
};
const SKIP_MODELS = new Set(['laptop', 'tablet', '']);

function mapPart(raw, group) {
  const s = String(raw || '') + ' ' + String(group || '');
  if (/back cover|cover back|後蓋|后盖/i.test(s)) return '后盖/外壳';
  if (/display|lcd module|\blcm\b/i.test(s)) return '屏幕总成';
  if (/camera/i.test(s)) return '摄像头';
  if (/battery/i.test(s)) return '电池';
  if (/sub board|pcb-sb|daughter\s*board/i.test(s)) return '充电口/小板';
  if (/mother\s*board|motherboard|mainboard/i.test(s)) return '主板';
  if (/speaker|microphone|mic\b/i.test(s)) return '扬声器/麦克风';
  return null;
}

async function getJson(url, tries = 4) {
  let lastErr;
  for (let i = 1; i <= tries; i++) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 45000);
    try {
      const r = await fetch(url, { headers: HEADERS, signal: ctrl.signal });
      const text = await r.text();
      if (!r.ok) throw new Error(`HTTP ${r.status}: ${text.slice(0, 100)}`);
      return JSON.parse(text);
    } catch (e) {
      lastErr = e;
      if (i < tries) await new Promise(r => setTimeout(r, 2000 * i));
    } finally { clearTimeout(timer); }
  }
  throw lastErr;
}

function pickRows(payload) {
  const results = Array.isArray(payload.results) ? payload.results : [];
  const grouped = new Map();
  for (const it of results) {
    if (!['Tablet', 'Laptop'].includes(it.productCategory)) continue;
    const model = String(it.modelName || '').trim();
    if (SKIP_MODELS.has(model.toLowerCase())) continue;
    const part = mapPart(it.sparePartDetails, it.category);
    if (!part) continue;
    const price = Number(it.partPrice);
    if (!(price > 0)) continue;
    const category = it.productCategory === 'Laptop' ? '笔记本' : '平板';
    const row = { brand: '小米', category, model, country: '印度', currency: 'INR', part, rawPart: String(it.sparePartDetails || it.category || ''), price, priceCny: toCny(price, 'INR') };
    const k = `${model}__${part}`;
    const prev = grouped.get(k);
    if (!prev) { grouped.set(k, row); continue; }
    if (part === '主板' && row.price < prev.price) grouped.set(k, row);
    if (part === '摄像头' && row.price > prev.price) grouped.set(k, row);
  }
  return [...grouped.values()];
}

async function flush(rows, state, url, counters) {
  if (!rows.length) return;
  const map = state.calibratedMap || {};
  const models = Array.isArray(state.customModels) ? state.customModels : [];
  for (const r of rows) {
    const key = `小米__${r.model}__印度__${r.part}`.replace(/[.#$/\[\]]/g, '_');
    const prev = map[key];
    const anchors = Array.isArray(prev?.historyAnchors) ? [...prev.historyAnchors] : (Array.isArray(prev?.h) ? prev.h.map(pair => ({ date: pair[0], priceCny: pair[1] })) : []);
    const sameDay = anchors.find(a => a.date === today);
    if (sameDay) {
      if (Number(sameDay.priceCny) !== r.priceCny) { sameDay.priceCny = r.priceCny; sameDay.origPrice = r.price; counters.changed++; }
    } else if (!prev || Number(prev.priceCny) !== r.priceCny) {
      anchors.push({ date: today, quarter: `2026Q${Math.ceil((new Date(today + 'T00:00:00+08:00').getMonth() + 1) / 3)}`, priceCny: r.priceCny, origPrice: r.price, currency: r.currency, note: prev ? `价格变动 (${prev.priceCny} -> ${r.priceCny})` : '小米印度官网备件价首次归档' });
      counters.changed++;
    }
    map[key] = {
      category: r.category, model: r.model, part: r.part, rawPartName: r.rawPart,
      priceCny: r.priceCny, origPrice: r.price, currency: r.currency, taxIncluded: true,
      laborFee: null, doorFee: null, sourceUrl: SOURCE_PAGE,
      note: `小米印度官网备件价（${r.rawPart}）`, lastCheckedAt: today,
      h: (anchors.length > 12 ? [anchors[0], ...anchors.slice(-11)] : anchors).map(a => [a.date, a.priceCny])
    };
    const m = models.find(x => x.brand === '小米' && x.name === r.model);
    if (m) {
      if (!Array.isArray(m.availableCountries)) m.availableCountries = [];
      if (!m.availableCountries.includes(r.country)) m.availableCountries.push(r.country);
      if (!Array.isArray(m.parts)) m.parts = [];
      if (!m.parts.includes(r.part)) m.parts.push(r.part);
    } else {
      models.push({ id: `miin_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`, brand: '小米', category: r.category, name: r.model, availableCountries: [r.country], parts: [r.part], source: 'official-json-in', isOffline: false });
    }
  }
  state.calibratedMap = map;
  state.customModels = models;
  state.lastSyncAt = Date.now();
  for (let i = 0; i < 4; i++) {
    try {
      const put = await fetch(url, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(state) });
      if (!put.ok) throw new Error(`HTTP ${put.status}`);
      console.log(`  [落盘] +${rows.length} 条（累计变动 ${counters.changed}）`);
      logOp('price_write', '小米(印度) 写入 ' + rows.length + ' 条，变动 ' + counters.changed);
      return;
    } catch (e) { console.log(`  写入重试 ${i + 1}: ${e.message}`); await new Promise(r => setTimeout(r, 5000)); }
  }
  throw new Error('写入云端失败');
}

(async () => {
  const payload = await getJson(API);
  const results = Array.isArray(payload.results) ? payload.results : [];
  const rows = pickRows(payload);
  const byCat = {};
  for (const r of rows) byCat[r.category] = (byCat[r.category] || 0) + 1;
  console.log(`小米印度：接口返回 ${results.length} 条（count=${payload.count}）；标准部件行 ${rows.length} 条，覆盖 ${new Set(rows.map(r => r.model)).size} 款：`, JSON.stringify(byCat));
  const models = [...new Set(rows.map(r => r.model))];
  for (const model of models) {
    const rr = rows.filter(r => r.model === model);
    console.log(`  ${model} [${rr[0].category}] -> ${rr.map(x => x.part + '=₹' + x.price).join(', ')}`);
  }
  const out = path.join(__dirname, '..', 'test-artifacts', `xiaomi-in-rows-${Date.now()}.json`);
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, JSON.stringify(rows, null, 1), 'utf8');
  console.log('明细：' + path.relative(path.join(__dirname, '..'), out));
  if (!WRITE) { console.log('演练模式（加 --write 写入云端）'); return; }
  if (!rows.length) { console.log('无有效行，跳过写入'); return; }
  const url = `${DB}/artifacts/${APP_ID}/priceMonitor.json`;
  let state = null;
  for (let i = 0; i < 5; i++) {
    try { const r = await fetch(url); if (!r.ok) throw new Error('HTTP ' + r.status); state = await r.json(); break; }
    catch (e) { console.log('  读取云端重试 ' + (i + 1) + ': ' + e.message); await new Promise(res => setTimeout(res, 5000)); }
  }
  if (!state) { console.log('⚠ 云端读取失败，本轮跳过写入'); return; }
  const counters = { changed: 0 };
  await flush(rows, state, url, counters);
  console.log(`✅ 已写入云端：变动 ${counters.changed} 条`);
})().catch(e => { console.error('❌', e.message); process.exit(1); });
