// realme 印度官方备件价格（独立 API，无需 SN）
// 官方页面：https://www.realme.com/in/support/spare-parts-price
// 用法：node tools/scrape-realme-in.js [--write]
// 默认演练模式，只写 test-artifacts/*.json；加 --write 才写入 Firebase priceMonitor。
const fs = require('fs');
const path = require('path');
const { logOp } = require('./oplog');
const { toCny } = require('./fx-rates');

const WRITE = process.argv.includes('--write');
const DB = process.env.FIREBASE_DB_URL || 'https://pc-ai-insights-default-rtdb.asia-southeast1.firebasedatabase.app';
const APP_ID = process.env.SAFE_APP_ID || '1_676319801033_web_fe725fd11529ebef886718';
const today = new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10);
const SOURCE_PAGE = 'https://www.realme.com/in/support/spare-parts-price';
const PRODUCTS_API = 'https://customer-api.realme.com/in/gcsm/spare-parts/products';
const PRICES_API = 'https://customer-api.realme.com/in/gcsm/spare-parts/prices?marketingModelCode=';
const HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
  'Accept': 'application/json',
  'Referer': SOURCE_PAGE
};

const PART_MAP = [
  [/screen|display|屏幕|螢幕/i, '屏幕总成'],
  [/battery|电池|電池/i, '电池'],
  [/mainboard|motherboard|主板/i, '主板'],
  [/camera|摄像头|鏡頭/i, '摄像头'],
  [/power\s*adapter|adapter|充电器|充電器/i, '电源适配器'],
  [/usb.*cable|data\s*cable|数据线|線纜/i, '接收器/线缆']
];
function mapPart(name) {
  for (const [re, part] of PART_MAP) if (re.test(String(name || ''))) return part;
  return String(name || '').slice(0, 24);
}

async function getJson(url, tries = 4) {
  let lastErr;
  for (let i = 1; i <= tries; i++) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 30000);
    try {
      const r = await fetch(url, { headers: HEADERS, signal: ctrl.signal });
      const text = await r.text();
      if (!r.ok) throw new Error(`HTTP ${r.status}: ${text.slice(0, 100)}`);
      return JSON.parse(text);
    } catch (e) {
      lastErr = e;
      if (i < tries) await new Promise(r => setTimeout(r, 1500 * i));
    } finally { clearTimeout(timer); }
  }
  throw lastErr;
}

function pickRows(model, category, rawItems) {
  // 同一标准部件可能有多规格/前后摄像头：主板取最低配价，摄像头取最高价（主摄），其余取最后一条
  const chosen = new Map();
  for (const it of rawItems) {
    const raw = it.partName || it.lv3ClassificationName || it.displayName || '';
    const part = mapPart(raw + ' ' + (it.lv3ClassificationName || ''));
    const price = Number(it.retailPrice);
    if (!(price > 0)) continue;
    const cur = String(it.retailPriceCurrency || 'INR').toUpperCase();
    const row = { brand: 'realme', category, model, country: '印度', currency: cur, part, rawPart: raw, price, priceCny: toCny(price, cur) };
    const prev = chosen.get(part);
    if (!prev) { chosen.set(part, row); continue; }
    if (part === '主板' && row.price < prev.price) chosen.set(part, row);
    if (part === '摄像头' && row.price > prev.price) chosen.set(part, row);
  }
  return [...chosen.values()];
}

async function flush(rows, state, url, counters) {
  if (!rows.length) return;
  const map = state.calibratedMap || {};
  const models = Array.isArray(state.customModels) ? state.customModels : [];
  const byKey = new Map();
  for (const r of rows) {
    const kk = `${r.brand}__${r.model}__${r.country}__${r.part}`;
    if (!byKey.has(kk)) byKey.set(kk, []);
    byKey.get(kk).push(r);
  }
  for (const [rawKey, list] of byKey) {
    const r = list[list.length - 1];
    const key = rawKey.replace(/[.#$/\[\]]/g, '_');
    const prev = map[key];
    const anchors = Array.isArray(prev?.historyAnchors) ? [...prev.historyAnchors] : (Array.isArray(prev?.h) ? prev.h.map(pair => ({ date: pair[0], priceCny: pair[1] })) : []);
    const sameDay = anchors.find(a => a.date === today);
    if (sameDay) {
      if (Number(sameDay.priceCny) !== r.priceCny) { sameDay.priceCny = r.priceCny; sameDay.origPrice = r.price; counters.changed++; }
    } else if (!prev || Number(prev.priceCny) !== r.priceCny) {
      anchors.push({ date: today, quarter: `2026Q${Math.ceil((new Date(today + 'T00:00:00+08:00').getMonth() + 1) / 3)}`, priceCny: r.priceCny, origPrice: r.price, currency: r.currency, note: prev ? `价格变动 (${prev.priceCny} -> ${r.priceCny})` : 'realme 印度官网备件价首次归档' });
      counters.changed++;
    }
    map[key] = {
      category: r.category, model: r.model, part: r.part, rawPartName: r.rawPart,
      priceCny: r.priceCny, origPrice: r.price, currency: r.currency, taxIncluded: false,
      laborFee: null, doorFee: null, sourceUrl: SOURCE_PAGE,
      note: `realme 印度官网备件参考价（${r.rawPart}）`, lastCheckedAt: today,
      h: (anchors.length > 12 ? [anchors[0], ...anchors.slice(-11)] : anchors).map(a => [a.date, a.priceCny])
    };
    const m = models.find(x => x.brand === 'realme' && x.name === r.model);
    if (m) {
      if (!Array.isArray(m.availableCountries)) m.availableCountries = [];
      if (!m.availableCountries.includes(r.country)) m.availableCountries.push(r.country);
      if (!Array.isArray(m.parts)) m.parts = [];
      if (!m.parts.includes(r.part)) m.parts.push(r.part);
    } else {
      models.push({ id: `rm_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`, brand: 'realme', category: r.category, name: r.model, availableCountries: [r.country], parts: [r.part], source: 'official-json-in', isOffline: false });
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
      logOp('price_write', 'realme(印度) 写入 ' + rows.length + ' 条，变动 ' + counters.changed);
      return;
    } catch (e) { console.log(`  写入重试 ${i + 1}: ${e.message}`); await new Promise(r => setTimeout(r, 5000)); }
  }
  throw new Error('写入云端失败');
}

(async () => {
  const j = await getJson(PRODUCTS_API);
  if (j.code !== 200 || !Array.isArray(j.data)) throw new Error('realme 印度 products API 返回异常: ' + String(j.msg || '').slice(0, 80));
  const allModels = j.data.flatMap(cat => (cat.seriesList || []).flatMap(s => (s.models || []).map(m => ({ ...m, categoryName: cat.categoryName }))));
  const targets = allModels.filter(m => /^(tablet|laptop)$/i.test(m.categoryName || '') && !/keyboard|pen$|pencil|stylus/i.test(m.marketingModelName || ''));
  console.log(`realme 印度：全部型号 ${allModels.length}，平板/笔记本目标 ${targets.length}`);
  const rawAll = [];
  const finalRows = [];
  for (let i = 0; i < targets.length; i++) {
    const m = targets[i];
    const category = /laptop/i.test(m.categoryName) ? '笔记本' : '平板';
    try {
      const pr = await getJson(PRICES_API + encodeURIComponent(m.marketingModelCode));
      const items = (pr.data || []).map(x => ({ ...x, modelName: m.marketingModelName, categoryName: m.categoryName }));
      const picked = pickRows(m.marketingModelName, category, items);
      rawAll.push(...picked);
      const rows = picked;
      finalRows.push(...rows);
      console.log(`  ${m.marketingModelName} [${m.categoryName}] -> ${items.length} 原始 / ${rows.length} 标准部件: ${rows.map(r => r.part + '=' + r.currency + r.price).join(', ') || '（无价）'}`);
    } catch (e) {
      console.log(`  ${m.marketingModelName} 读取失败: ${e.message}`);
    }
    if (i < targets.length - 1) await new Promise(r => setTimeout(r, 250));
  }
  console.log(`\n共解析 ${finalRows.length} 条标准部件价格（目标覆盖 ${new Set(finalRows.map(r => r.model)).size} 款）`);
  const out = path.join(__dirname, '..', 'test-artifacts', `realme-in-rows-${Date.now()}.json`);
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, JSON.stringify(finalRows, null, 1), 'utf8');
  console.log('明细：' + path.relative(path.join(__dirname, '..'), out));
  if (!WRITE) { console.log('演练模式（加 --write 写入云端）'); return; }
  if (!finalRows.length) { console.log('无有效行，跳过写入'); return; }
  const url = `${DB}/artifacts/${APP_ID}/priceMonitor.json`;
  let state = null;
  for (let i = 0; i < 5; i++) {
    try { const r = await fetch(url); if (!r.ok) throw new Error('HTTP ' + r.status); state = await r.json(); break; }
    catch (e) { console.log('  读取云端重试 ' + (i + 1) + ': ' + e.message); await new Promise(res => setTimeout(res, 5000)); }
  }
  if (!state) { console.log('⚠ 云端读取失败，本轮跳过写入'); return; }
  const counters = { changed: 0 };
  await flush(finalRows, state, url, counters);
  console.log(`✅ 已写入云端：变动 ${counters.changed} 条`);
})().catch(e => { console.error('❌', e.message); process.exit(1); });
