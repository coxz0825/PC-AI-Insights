// 人工核验的官方价格样本（用于新品牌/无稳定公开接口的厂商）→ 写入 Firebase priceMonitor
// 数据文件：config/manual_verified_prices.json（每条必须带 sourceUrl / note / origPrice / currency）
// 用法：node tools/apply-manual-prices.js [--write] [--file=路径]
// 默认演练模式。
const fs = require('fs');
const path = require('path');
const { logOp } = require('./oplog');
const { toCny } = require('./fx-rates');

const WRITE = process.argv.includes('--write');
const fileArg = (process.argv.find(a => a.startsWith('--file=')) || '').split('=')[1];
const DB = process.env.FIREBASE_DB_URL || 'https://pc-ai-insights-default-rtdb.asia-southeast1.firebasedatabase.app';
const APP_ID = process.env.SAFE_APP_ID || '1_676319801033_web_fe725fd11529ebef886718';
const today = new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10);
const SRC = fileArg ? path.resolve(fileArg) : path.join(__dirname, '..', 'config', 'manual_verified_prices.json');

async function flush(rows, state, url, counters) {
  if (!rows.length) return;
  const map = state.calibratedMap || {};
  const models = Array.isArray(state.customModels) ? state.customModels : Object.values(state.customModels || {});
  for (const r of rows) {
    const key = `${r.brand}__${r.model}__${r.country}__${r.part}`.replace(/[.#$/\[\]]/g, '_');
    const prev = map[key];
    const anchors = Array.isArray(prev?.historyAnchors) ? [...prev.historyAnchors] : (Array.isArray(prev?.h) ? prev.h.map(pair => ({ date: pair[0], priceCny: pair[1] })) : []);
    const sameDay = anchors.find(a => a.date === today);
    if (sameDay) {
      if (Number(sameDay.priceCny) !== r.priceCny) { sameDay.priceCny = r.priceCny; sameDay.origPrice = r.origPrice; counters.changed++; }
    } else if (!prev || Number(prev.priceCny) !== r.priceCny) {
      anchors.push({ date: today, quarter: `2026Q${Math.ceil((new Date(today + 'T00:00:00+08:00').getMonth() + 1) / 3)}`, priceCny: r.priceCny, origPrice: r.origPrice, currency: r.currency, note: prev ? `价格变动 (${prev.priceCny} -> ${r.priceCny})` : '官方更换零件价首次归档（人工核验样本）' });
      counters.changed++;
    }
    map[key] = {
      category: r.category, model: r.model, part: r.part, rawPartName: r.rawPart,
      priceCny: r.priceCny, origPrice: r.origPrice, currency: r.currency, taxIncluded: null,
      laborFee: null, doorFee: null, sourceUrl: r.sourceUrl,
      note: r.note, lastCheckedAt: today,
      h: (anchors.length > 12 ? [anchors[0], ...anchors.slice(-11)] : anchors).map(a => [a.date, a.priceCny])
    };
    const m = models.find(x => x.brand === r.brand && x.name === r.model);
    if (m) {
      if (!Array.isArray(m.availableCountries)) m.availableCountries = [];
      if (!m.availableCountries.includes(r.country)) m.availableCountries.push(r.country);
      if (!Array.isArray(m.parts)) m.parts = [];
      if (!m.parts.includes(r.part)) m.parts.push(r.part);
    } else {
      models.push({ id: `mv_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`, brand: r.brand, category: r.category, name: r.model, availableCountries: [r.country], parts: [r.part], source: 'official-manual-verified', isOffline: false });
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
      logOp('price_write', `人工核验官方价写入 ${rows.length} 条，变动 ${counters.changed}`);
      return;
    } catch (e) { console.log(`  写入重试 ${i + 1}: ${e.message}`); await new Promise(r => setTimeout(r, 5000)); }
  }
  throw new Error('写入云端失败');
}

(async () => {
  const raw = JSON.parse(fs.readFileSync(SRC, 'utf8').replace(/^\uFEFF/, ''));
  const rows = [];
  for (const r of raw) {
    if (!r || !r.brand || !r.model || !r.country || !r.part || !(Number(r.origPrice) > 0) || !r.currency || !r.sourceUrl) { console.log('跳过不完整条目:', JSON.stringify(r).slice(0, 120)); continue; }
    rows.push({ ...r, origPrice: Number(r.origPrice), priceCny: toCny(r.origPrice, r.currency) });
  }
  console.log(`人工核验官方样本 ${rows.length} 条：`);
  for (const r of rows) console.log(`  ${r.brand} ${r.model} | ${r.country} | ${r.part} = ${r.currency} ${r.origPrice} -> CNY ${r.priceCny}`);
  if (!WRITE) { console.log('演练模式（加 --write 写入云端）'); return; }
  const url = `${DB}/artifacts/${APP_ID}/priceMonitor.json`;
  let state = null;
  for (let i = 0; i < 5; i++) {
    try { const r = await fetch(url); if (!r.ok) throw new Error('HTTP ' + r.status); state = await r.json(); break; }
    catch (e) { console.log('  读取云端重试 ' + (i + 1) + ': ' + e.message); await new Promise(res => setTimeout(res, 5000)); }
  }
  if (!state) { console.log('⚠ 云端读取失败，本轮跳过写入'); return; }
  const counters = { changed: 0 };
  await flush(rows, state, url, counters);
  console.log(`✅ 完成：变动 ${counters.changed} 条`);
})().catch(e => { console.error('❌', e.message); process.exit(1); });
