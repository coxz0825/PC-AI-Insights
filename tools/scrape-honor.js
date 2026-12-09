// 荣耀官方备件价（SN → 设备 → SKU → servicePrice）
// 用法：node tools/scrape-honor.js <sn文件> [--write]
const fs = require('fs');
const normModelName = (s) => String(s || '').replace(/\u00a0/g, ' ').replace(/[\u200b-\u200d\uFEFF]/g, '').replace(/\s+/g, ' ').trim();
const { logOp } = require('./oplog');
const path = require('path');

const DB = process.env.FIREBASE_DB_URL || 'https://pc-ai-insights-default-rtdb.asia-southeast1.firebasedatabase.app';
const APP_ID = process.env.SAFE_APP_ID || '1_676319801033_web_fe725fd11529ebef886718';
const today = new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10);
const H = {
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
  'Accept': 'application/json',
  'Content-Type': 'application/json',
  'Referer': 'https://www.honor.com/cn/support/sparepart-price/',
  'Origin': 'https://www.honor.com'
};
const BASE = 'https://selfservice-cn.honor.com/ccpcmd/services/dispatch/secured/CCPC/EN';
const CTX = { channelCode: 'MYHONORWEB', countryCode: 'CN', langCode: 'zh-cn', country: 'CN', language: 'zh-cn', siteCode: 'zh_CN_X' };

const PART_MAP = [
  [/屏幕|显示屏/, '屏幕总成'],
  [/后壳|后盖|外壳/, '后盖/外壳'],
  [/主板/, '主板'],
  [/电池/, '电池'],
  [/摄像头/, '摄像头'],
  [/扬声器|听筒|麦克风/, '扬声器/麦克风'],
  [/键盘/, '键盘/C壳'],
  [/风扇|散热/, '散热模组'],
  [/充电|尾插|副板|数据线/, '充电口/小板']
];
const mapPart = (name) => {
  for (const [re, part] of PART_MAP) if (re.test(name)) return part;
  return String(name || '').slice(0, 24);
};
const post = async (p, body) => {
  const r = await fetch(BASE + p, { method: 'POST', headers: H, body: JSON.stringify(body) });
  const t = await r.text();
  try { return JSON.parse(t); } catch (_) { return null; }
};

async function flush(rows, state, url, counters) {
  if (!rows.length) return;
  const map = state.calibratedMap || {};
  const models = Array.isArray(state.customModels) ? state.customModels : [];
  for (const r of rows) {
    const key = `荣耀__${r.model}__中国__${r.part}`.replace(/[.#$\[\]/]/g, '_');
    const prev = map[key];
    const anchors = Array.isArray(prev?.historyAnchors) ? [...prev.historyAnchors] : (Array.isArray(prev?.h) ? prev.h.map(pair => ({ date: pair[0], priceCny: pair[1] })) : []);
    if (!prev || Number(prev.priceCny) !== r.price) {
      anchors.push({ date: today, quarter: '2026Q4', priceCny: r.price, origPrice: r.price, currency: 'CNY', note: prev ? `价格变动 (${prev.priceCny} -> ${r.price})` : '荣耀官网备件价首次归档' });
      counters.changed++;
    }
    map[key] = {
      category: r.category, model: r.model, part: r.part, rawPartName: r.rawPart,
      priceCny: r.price, origPrice: r.price, currency: 'CNY', taxIncluded: true,
      laborFee: r.labor, doorFee: null, note: `荣耀官网备件价（${r.rawPart}）`, lastCheckedAt: today,
      h: (anchors.length > 12 ? [anchors[0], ...anchors.slice(-11)] : anchors).map(a => [a.date, a.priceCny])
    };
    const m = models.find(x => x.brand === '荣耀' && x.name === r.model);
    if (m) { if (!Array.isArray(m.parts)) m.parts = []; if (!m.parts.includes(r.part)) m.parts.push(r.part); }
    else models.push({ id: `hn_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`, brand: '荣耀', category: r.category, name: r.model, availableCountries: ['中国'], parts: [r.part], source: 'official-sn', isOffline: false });
  }
  state.calibratedMap = map;
  state.customModels = models;
  state.lastSyncAt = Date.now();
  for (let i = 0; i < 4; i++) {
    try {
      const put = await fetch(url, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(state) });
      if (!put.ok) throw new Error(`HTTP ${put.status}`);
      console.log(`  [落盘] +${rows.length} 条（累计变动 ${counters.changed}）`);
      logOp('price_write', '荣耀 写入 ' + rows.length + ' 条，变动 ' + counters.changed);
      return;
    } catch (e) { console.log(`  写入重试 ${i + 1}: ${e.message}`); await new Promise(r => setTimeout(r, 5000)); }
  }
}

(async () => {
  const file = process.argv[2];
  if (!file) { console.error('用法: node tools/scrape-honor.js <sn文件> [--write]'); process.exit(1); }
  const WRITE = process.argv.includes('--write');
  const sns = [...new Set(fs.readFileSync(file, 'utf8').split(/\r?\n/).map(s => s.trim().toUpperCase()).filter(s => s.length >= 8))];
  console.log(`荣耀 SN ${sns.length} 个`);

  const rows = [];
  for (const sn of sns) {
    const dev = await post('/ccps/getDeviceV5/1000', { sn, ...CTX });
    const d = dev && dev.responseData && dev.responseData.device;
    if (!d) { console.log(`  ${sn} -> 设备不存在`); continue; }
    const sku = d.skuItemCode || d.itemCode;
    const name = d.skuName || d.productType || sn;
    const price = await post('/cspm/servicePrice/1000', { countryCode: 'CN', languageCode: 'zh-cn', timeZone: 'GMT+08:00', skuCode: sku });
    const list = (price && price.responseData && price.responseData.itemTypeInfoList) || [];
    const category = /Pad|平板/i.test(name) ? '平板' : (/MagicBook|笔记本|Book/i.test(name) ? '笔记本' : '配件类');
    let n = 0;
    for (const it of list) {
      const p = (it.itemPriceList || [])[0] || {};
      const val = Number(p.price || p.totalPrice);
      if (!val) continue;
      rows.push({
        model: name, category,
        part: mapPart(it.sparePartTypeLocalDesc),
        rawPart: it.sparePartTypeLocalDesc,
        price: val,
        labor: p.labourCost ? Number(p.labourCost) : null
      });
      n++;
    }
    console.log(`  ${sn} -> ${name.slice(0, 30)} | ${n} 条`);
  }
  console.log(`\n共解析 ${rows.length} 条`);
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
