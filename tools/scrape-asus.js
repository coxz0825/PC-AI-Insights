// 华硕官方「保修外维修零件费用查询」：SN → 机型 → 零件报价
// 用法：node tools/scrape-asus.js <sn文件> [--write]
const fs = require('fs');
const normModelName = (s) => String(s || '').replace(/\u00a0/g, ' ').replace(/[\u200b-\u200d\uFEFF]/g, '').replace(/\s+/g, ' ').trim();
const path = require('path');
const { logOp } = require('./oplog');

const DB = process.env.FIREBASE_DB_URL || 'https://pc-ai-insights-default-rtdb.asia-southeast1.firebasedatabase.app';
const APP_ID = process.env.SAFE_APP_ID || '1_676319801033_web_fe725fd11529ebef886718';
const today = new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10);
const H = {
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
  'Referer': 'https://www.asus.com.cn/support/parts-quotation/',
  'Origin': 'https://www.asus.com.cn'
};
const PART_MAP = [
  [/屏幕|面板|LCD|显示/, '屏幕总成'],
  [/键盘/, '键盘/C壳'],
  [/主板|MB/, '主板'],
  [/电池/, '电池'],
  [/风扇|散热|散热器/, '风扇/散热模组'],
  [/硬盘|SSD|存储/, '硬盘(SSD/存储)'],
  [/内存|RAM/, '内存'],
  [/外壳|上盖|下盖|底壳/, '后壳/D壳'],
  [/摄像头/, '摄像头'],
  [/电源|适配器/, '电源适配器'],
  [/扬声器|喇叭/, '扬声器/麦克风']
];
const mapPart = (name) => {
  for (const [re, part] of PART_MAP) if (re.test(name)) return part;
  return String(name || '').slice(0, 24);
};

async function getToken() {
  const r = await fetch('https://nomos.asus.com.cn/api/v1/Token/Get?api_key=So29Uor01Pt', { method: 'POST', headers: { ...H, 'Content-Type': 'text/plain' }, body: '' });
  const j = await r.json();
  return j && j.Result && j.Result.Obj && j.Result.Obj[0] ? j.Result.Obj[0].Token : '';
}

async function flush(rows, state, url, counters) {
  if (!rows.length) return;
  const map = state.calibratedMap || {};
  const models = Array.isArray(state.customModels) ? state.customModels : [];
  for (const r of rows) {
    const key = `华硕__${r.model}__中国__${r.part}`.replace(/[.#$\[\]/]/g, '_');
    const prev = map[key];
    const anchors = Array.isArray(prev?.historyAnchors) ? [...prev.historyAnchors] : (Array.isArray(prev?.h) ? prev.h.map(pair => ({ date: pair[0], priceCny: pair[1] })) : []);
    if (!prev || Number(prev.priceCny) !== r.price) {
      anchors.push({ date: today, quarter: '2026Q4', priceCny: r.price, origPrice: r.price, currency: 'CNY', note: prev ? `价格变动 (${prev.priceCny} -> ${r.price})` : '华硕官网零件价首次归档' });
      counters.changed++;
    }
    map[key] = {
      category: '笔记本', model: r.model, part: r.part, rawPartName: r.rawPart,
      priceCny: r.price, origPrice: r.price, currency: 'CNY', taxIncluded: true,
      laborFee: null, doorFee: null, note: `华硕官网零件价（${r.rawPart}）`, lastCheckedAt: today,
      h: (anchors.length > 12 ? [anchors[0], ...anchors.slice(-11)] : anchors).map(a => [a.date, a.priceCny])
    };
    const m = models.find(x => x.brand === '华硕' && x.name === r.model);
    if (m) { if (!Array.isArray(m.parts)) m.parts = []; if (!m.parts.includes(r.part)) m.parts.push(r.part); }
    else models.push({ id: `as_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`, brand: '华硕', category: '笔记本', name: r.model, availableCountries: ['中国'], parts: [r.part], source: 'official-sn', isOffline: false });
  }
  state.calibratedMap = map;
  state.customModels = models;
  state.lastSyncAt = Date.now();
  for (let i = 0; i < 4; i++) {
    try {
      const put = await fetch(url, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(state) });
      if (!put.ok) throw new Error(`HTTP ${put.status}`);
      console.log(`  [落盘] +${rows.length} 条（累计变动 ${counters.changed}）`);
      logOp('price_write', '华硕 写入 ' + rows.length + ' 条，变动 ' + counters.changed);
      return;
    } catch (e) { console.log(`  写入重试 ${i + 1}: ${e.message}`); await new Promise(r => setTimeout(r, 5000)); }
  }
}

(async () => {
  const file = process.argv[2];
  if (!file) { console.error('用法: node tools/scrape-asus.js <sn文件> [--write]'); process.exit(1); }
  const WRITE = process.argv.includes('--write');
  const sns = [...new Set(fs.readFileSync(file, 'utf8').split(/\r?\n/).map(s => s.trim().toUpperCase()).filter(s => s.length >= 8))];
  const token = await getToken();
  if (!token) { console.error('取 token 失败'); process.exit(1); }
  console.log(`华硕 SN ${sns.length} 个，token 获取成功`);

  const rows = [];
  for (const sn of sns) {
    const info = await (await fetch(`https://www.asus.com.cn/support/webapi/PreQuotation/GetSNInfo?website=cn&systemCode=ASUS_SUPPORT&SN=${encodeURIComponent(sn)}&token=${token}&gtid=`, { headers: H })).json();
    const r0 = info && info.result;
    if (!r0 || !r0.isSupported) { console.log(`  ${sn} -> 不支持/无效 ${r0 ? r0.modelName || '' : ''}`); continue; }
    const model = r0.modelName || sn;
    const quote = await (await fetch('https://www.asus.com.cn/support/webapi/PreQuotation/GetPartPrice', {
      method: 'POST', headers: { ...H, 'Content-Type': 'application/json' },
      body: JSON.stringify({ website: 'cn', systemCode: 'ASUS_SUPPORT', SerialNumber: sn, Description: model, token, gtid: crypto.randomUUID() })
    })).json();
    const groups = (quote && quote.result && quote.result.claimCodeList) || [];
    let n = 0;
    for (const g of groups) for (const p of (g.partList || [])) {
      const val = Number(p.unitPrice || p.totalPrice);
      if (!val) continue;
      rows.push({ model, part: mapPart(p.partGroup), rawPart: p.partGroup, price: Math.round(val * 100) / 100 });
      n++;
    }
    console.log(`  ${sn} -> ${model} | ${n} 条`);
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
