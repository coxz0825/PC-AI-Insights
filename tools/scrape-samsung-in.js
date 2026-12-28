// 三星印度官方备件参考价（Galaxy Tab 系列；页面内嵌 myProducts 数据集）
// 入口：https://www.samsung.com/in/support/sparepartcost/ -> Mobile Devices -> 备件价表页
// 用法：node tools/scrape-samsung-in.js [--write]
// 默认演练模式；加 --write 才写入 Firebase priceMonitor。
// 口径：页面展示的零件参考价（INR），不含 GST 与人工；主板取最低容量价，摄像头取最高单项（主摄），完整多规格原始价保留在证据 JSON：
// docs/price-sources/evidence/2026-12-28/samsung-in-galaxy-tab-parts.json
const fs = require('fs');
const path = require('path');
const { logOp } = require('./oplog');
const { toCny } = require('./fx-rates');

const WRITE = process.argv.includes('--write');
const DB = process.env.FIREBASE_DB_URL || 'https://pc-ai-insights-default-rtdb.asia-southeast1.firebasedatabase.app';
const APP_ID = process.env.SAFE_APP_ID || '1_676319801033_web_fe725fd11529ebef886718';
const today = new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10);
const SOURCE_PAGE = 'https://www.samsung.com/in/support/spare-part-pricing-list-for-repair/';
const HEADERS = { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36', 'Accept': 'text/html,application/xhtml+xml' };

function num(v) {
  if (typeof v === 'number') return Number.isFinite(v) && v > 0 ? v : null;
  const s = String(v == null ? '' : v).replace(/,/g, '').trim();
  if (!s) return null;
  const n = Number(s);
  return Number.isFinite(n) && n > 0 ? n : null;
}
function extractProducts(html) {
  const k = html.indexOf('var myProducts=');
  if (k < 0) throw new Error('页面中未找到 var myProducts 数据');
  const start = html.indexOf('[', k);
  const end = html.indexOf('];', start);
  if (start < 0 || end < 0) throw new Error('myProducts 数组边界解析失败');
  const raw = html.slice(start, end + 1).replace(/,\s*([}\]])/g, '$1');
  const arr = JSON.parse(raw);
  if (!Array.isArray(arr) || !arr.length) throw new Error('myProducts 解析为空');
  return arr;
}
function buildRows(products) {
  const rows = [];
  for (const p of products) {
    if (p.Series !== 'Galaxy Tab') continue;
    const model = String(p.Product || '').trim();
    if (!model) continue;
    const add = (part, price, rawPart) => { if (price > 0) rows.push({ brand: '三星', category: '平板', model, country: '印度', currency: 'INR', part, rawPart, price, priceCny: toCny(price, 'INR') }); };
    const display = num(p.Display) || num(p.DisplayRepair) || num(p.LCD);
    if (display) add('屏幕总成', display, 'Display');
    const battery = num(p.MainBattery) || num(p.SubBattery);
    if (battery) add('电池', battery, 'MainBattery');
    const back = num(p.BackGlass) || num(p.BackGlassCeramic);
    if (back) add('后盖/外壳', back, 'BackGlass');
    let bestMb = null;
    for (const obj of Array.isArray(p.MotherBoard) ? p.MotherBoard : []) {
      for (const [k, v] of Object.entries(obj || {})) { const n = num(v); if (n && (!bestMb || n < bestMb.price)) bestMb = { price: n, raw: 'MotherBoard ' + k }; }
    }
    if (bestMb) add('主板', bestMb.price, bestMb.raw);
    let bestCam = null;
    for (const obj of Array.isArray(p.Camera) ? p.Camera : []) {
      for (const [k, v] of Object.entries(obj || {})) { const n = num(v); if (n && (!bestCam || n > bestCam.price)) bestCam = { price: n, raw: 'Camera ' + k }; }
    }
    if (bestCam) add('摄像头', bestCam.price, bestCam.raw);
    const pen = num(p.SPenKit);
    if (pen) add('配件本体换新', pen, 'SPenKit');
  }
  return rows;
}

async function fetchPage(tries = 4) {
  let lastErr;
  for (let i = 1; i <= tries; i++) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 60000);
    try {
      const r = await fetch(SOURCE_PAGE, { headers: HEADERS, signal: ctrl.signal });
      const text = await r.text();
      if (!r.ok) throw new Error('HTTP ' + r.status);
      if (!/var myProducts=/.test(text)) throw new Error('返回页面不含 myProducts（可能被 CDN 精简或页面改版）');
      return text;
    } catch (e) { lastErr = e; if (i < tries) await new Promise(r => setTimeout(r, 2500 * i)); }
    finally { clearTimeout(timer); }
  }
  throw lastErr;
}

async function flush(rows, state, url, counters) {
  if (!rows.length) return;
  const map = state.calibratedMap || {};
  const models = Array.isArray(state.customModels) ? state.customModels : [];
  for (const r of rows) {
    const key = `三星__${r.model}__${r.country}__${r.part}`.replace(/[.#$/\[\]]/g, '_');
    const prev = map[key];
    const anchors = Array.isArray(prev?.historyAnchors) ? [...prev.historyAnchors] : (Array.isArray(prev?.h) ? prev.h.map(pair => ({ date: pair[0], priceCny: pair[1] })) : []);
    const sameDay = anchors.find(a => a.date === today);
    if (sameDay) {
      if (Number(sameDay.priceCny) !== r.priceCny) { sameDay.priceCny = r.priceCny; sameDay.origPrice = r.price; counters.changed++; }
    } else if (!prev || Number(prev.priceCny) !== r.priceCny) {
      anchors.push({ date: today, quarter: `2026Q${Math.ceil((new Date(today + 'T00:00:00+08:00').getMonth() + 1) / 3)}`, priceCny: r.priceCny, origPrice: r.price, currency: r.currency, note: prev ? `价格变动 (${prev.priceCny} -> ${r.priceCny})` : '三星印度官网备件参考价首次归档' });
      counters.changed++;
    }
    map[key] = {
      category: r.category, model: r.model, part: r.part, rawPartName: r.rawPart,
      priceCny: r.priceCny, origPrice: r.price, currency: r.currency, taxIncluded: false,
      laborFee: null, doorFee: null, sourceUrl: SOURCE_PAGE,
      note: `三星印度官方备件参考价（${r.rawPart}；不含 GST 与人工）`, lastCheckedAt: today,
      h: (anchors.length > 12 ? [anchors[0], ...anchors.slice(-11)] : anchors).map(a => [a.date, a.priceCny])
    };
    const m = models.find(x => x.brand === '三星' && x.name === r.model);
    if (m) {
      if (!Array.isArray(m.availableCountries)) m.availableCountries = [];
      if (!m.availableCountries.includes(r.country)) m.availableCountries.push(r.country);
      if (!Array.isArray(m.parts)) m.parts = [];
      if (!m.parts.includes(r.part)) m.parts.push(r.part);
    } else {
      models.push({ id: `smin_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`, brand: '三星', category: r.category, name: r.model, availableCountries: [r.country], parts: [r.part], source: 'official-embedded-in', isOffline: false });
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
      logOp('price_write', '三星(印度) 写入 ' + rows.length + ' 条，变动 ' + counters.changed);
      return;
    } catch (e) { console.log(`  写入重试 ${i + 1}: ${e.message}`); await new Promise(r => setTimeout(r, 5000)); }
  }
  throw new Error('写入云端失败');
}

(async () => {
  const html = await fetchPage();
  const products = extractProducts(html);
  const tabs = products.filter(p => p.Series === 'Galaxy Tab');
  const rows = buildRows(products);
  console.log(`三星印度：myProducts ${products.length} 款，Galaxy Tab ${tabs.length} 款；标准部件行 ${rows.length} 条，覆盖 ${new Set(rows.map(r => r.model)).size} 款`);
  for (const model of [...new Set(rows.map(r => r.model))]) {
    const rr = rows.filter(r => r.model === model);
    console.log(`  ${model} -> ${rr.map(x => x.part + '=₹' + x.price).join(', ')}`);
  }
  const out = path.join(__dirname, '..', 'test-artifacts', `samsung-in-rows-${Date.now()}.json`);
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
