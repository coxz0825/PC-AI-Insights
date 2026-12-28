// OPPO / 一加 / realme 官方备件价格（多区域 JSON 接口，无需 SN）
// 用法：node tools/scrape-oppo.js [每品牌机型数=60] [--write] [--regions=cn,fr,...]
const fs = require('fs');
const path = require('path');
const { logOp } = require('./oplog');
const { fxRate, toCny } = require('./fx-rates');

const LIMIT = Number(process.argv[2]) || 60;
const WRITE = process.argv.includes('--write');
const regionArg = (process.argv.find(a => a.startsWith('--regions=')) || '').split('=')[1];
const DB = process.env.FIREBASE_DB_URL || 'https://pc-ai-insights-default-rtdb.asia-southeast1.firebasedatabase.app';
const APP_ID = process.env.SAFE_APP_ID || '1_676319801033_web_fe725fd11529ebef886718';
const today = new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10);

const H = {
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
  'Accept': 'application/json',
  'Content-Type': 'application/json'
};
const BRANDS = [
  { code: '11', brand: 'OPPO' },
  { code: '12', brand: '一加' },
  { code: '13', brand: 'realme' }
];
const REGIONS = [
  { region: 'cn', host: 'https://sow-cms.oppo.com', country: '中国', currency: 'CNY', fx: 1, iso: 'zh-CN', lang: 'zh-cn' },
  { region: 'fr', host: 'https://par-sow-cms.oppo.com', country: '法国', currency: 'EUR', fx: fxRate('EUR'), iso: 'fr-FR', lang: 'fr' },
  { region: 'es', host: 'https://par-sow-cms.oppo.com', country: '西班牙', currency: 'EUR', fx: fxRate('EUR'), iso: 'es-ES', lang: 'es' },
  { region: 'de', host: 'https://par-sow-cms.oppo.com', country: '德国', currency: 'EUR', fx: fxRate('EUR'), iso: 'de-DE', lang: 'de' },
  { region: 'it', host: 'https://par-sow-cms.oppo.com', country: '意大利', currency: 'EUR', fx: fxRate('EUR'), iso: 'it-IT', lang: 'it' },
  { region: 'my', host: 'https://sgp-sow-cms.oppo.com', country: '马来西亚', currency: 'MYR', fx: fxRate('MYR'), iso: 'en-MY', lang: 'en' },
  { region: 'ae', host: 'https://sgp-sow-cms.oppo.com', country: '阿联酋', currency: 'AED', fx: fxRate('AED'), iso: 'en-AE', lang: 'en' },
  { region: 'ph', host: 'https://sgp-sow-cms.oppo.com', country: '菲律宾', currency: 'PHP', fx: fxRate('PHP'), iso: 'en-PH', lang: 'en' },
  { region: 'sa', host: 'https://sgp-sow-cms.oppo.com', country: '沙特', currency: 'SAR', fx: fxRate('SAR'), iso: 'ar-SA', lang: 'ar' },
  { region: 'tr', host: 'https://sgp-sow-cms.oppo.com', country: '土耳其', currency: 'TRY', fx: fxRate('TRY'), iso: 'tr-TR', lang: 'tr' },
  { region: 'jp', host: 'https://sgp-sow-cms.oppo.com', country: '日本', currency: 'JPY', fx: fxRate('JPY'), iso: 'ja-JP', lang: 'ja' },
  { region: 'mx', host: 'https://sgp-sow-cms.oppo.com', country: '墨西哥', currency: 'MXN', fx: fxRate('MXN'), iso: 'es-MX', lang: 'es' },
  { region: 'co', host: 'https://sgp-sow-cms.oppo.com', country: '哥伦比亚', currency: 'COP', fx: fxRate('COP'), iso: 'es-CO', lang: 'es' },
  // ---- 2026-12-28 扩地区：OPPO/一加/realme 官方接口实测支持；实际币种以响应 retailPriceCurrency 为准 ----
  { region: 'id', host: 'https://sgp-sow-cms.oppo.com', country: '印度尼西亚', currency: 'IDR', fx: fxRate('IDR'), iso: 'id-ID', lang: 'id' },
  { region: 'th', host: 'https://sgp-sow-cms.oppo.com', country: '泰国', currency: 'THB', fx: fxRate('THB'), iso: 'th-TH', lang: 'th' },
  { region: 'vn', host: 'https://sgp-sow-cms.oppo.com', country: '越南', currency: 'VND', fx: fxRate('VND'), iso: 'vi-VN', lang: 'vi' },
  { region: 'sg', host: 'https://sgp-sow-cms.oppo.com', country: '新加坡', currency: 'SGD', fx: fxRate('SGD'), iso: 'en-SG', lang: 'en' },
  { region: 'nz', host: 'https://sgp-sow-cms.oppo.com', country: '新西兰', currency: 'NZD', fx: fxRate('NZD'), iso: 'en-NZ', lang: 'en' },
  { region: 'tw', host: 'https://sgp-sow-cms.oppo.com', country: '台湾', currency: 'TWD', fx: fxRate('TWD'), iso: 'zh-TW', lang: 'zh-tw' },
  { region: 'eg', host: 'https://sgp-sow-cms.oppo.com', country: '埃及', currency: 'EGP', fx: fxRate('EGP'), iso: 'en-EG', lang: 'en' },
  { region: 'se', host: 'https://par-sow-cms.oppo.com', country: '瑞典', currency: 'EUR', fx: fxRate('EUR'), iso: 'sv-SE', lang: 'sv' },
  { region: 'pl', host: 'https://par-sow-cms.oppo.com', country: '波兰', currency: 'PLN', fx: fxRate('PLN'), iso: 'pl-PL', lang: 'pl' },
  { region: 'ro', host: 'https://par-sow-cms.oppo.com', country: '罗马尼亚', currency: 'RON', fx: fxRate('RON'), iso: 'ro-RO', lang: 'ro' },
  { region: 'cz', host: 'https://par-sow-cms.oppo.com', country: '捷克', currency: 'CZK', fx: fxRate('CZK'), iso: 'cs-CZ', lang: 'cs' },
  { region: 'gr', host: 'https://par-sow-cms.oppo.com', country: '希腊', currency: 'EUR', fx: fxRate('EUR'), iso: 'el-GR', lang: 'el' },
  { region: 'pt', host: 'https://par-sow-cms.oppo.com', country: '葡萄牙', currency: 'EUR', fx: fxRate('EUR'), iso: 'pt-PT', lang: 'pt' },
  { region: 'be', host: 'https://par-sow-cms.oppo.com', country: '比利时', currency: 'EUR', fx: fxRate('EUR'), iso: 'nl-BE', lang: 'nl' },
  { region: 'at', host: 'https://par-sow-cms.oppo.com', country: '奥地利', currency: 'EUR', fx: fxRate('EUR'), iso: 'de-AT', lang: 'de' },
  { region: 'dk', host: 'https://par-sow-cms.oppo.com', country: '丹麦', currency: 'EUR', fx: fxRate('EUR'), iso: 'da-DK', lang: 'da' },
  { region: 'fi', host: 'https://par-sow-cms.oppo.com', country: '芬兰', currency: 'EUR', fx: fxRate('EUR'), iso: 'fi-FI', lang: 'fi' },
  { region: 'no', host: 'https://par-sow-cms.oppo.com', country: '挪威', currency: 'EUR', fx: fxRate('EUR'), iso: 'nb-NO', lang: 'no' }
];

const PART_MAP = [
  [/屏幕|assemblage de l|écran|ecran|bildschirm|pantalla|schermo|display|screen/i, '屏幕总成'],
  [/电池盖|后盖|外壳|coque|gehäuse|gehause|tapa|cover|housing/i, '后盖/外壳'],
  [/主板|carte mère|carte mere|hauptplatine|placa base|scheda madre|mainboard/i, '主板'],
  [/电池|batterie|akku|bater[ií]a|batteria|battery/i, '电池'],
  [/摄像头|caméra|camera|kamera|fotocamera/i, '摄像头'],
  [/扬声器|haut-parleur|lautsprecher|altavoz|altoparlante|speaker/i, '扬声器/麦克风'],
  [/键盘|clavier|tastatur|tastiera|keyboard/i, '键盘/C壳'],
  [/风扇|ventilateur|lüfter|ventola|fan/i, '风扇/散热模组'],
  [/plateau de carte|tiroir sim|sim tray|卡托/i, '卡托'],
  [/touches|boutons|buttons|按键/i, '按键'],
  [/carte d'antenne|antenne|antenna|天线/i, '天线板'],
  [/vitre arrière|back glass|后玻璃/i, '后盖/外壳'],
  [/middle frame|cadre central/i, '中框组件'],
  [/\\bfpc\\b|flex cable/i, '排线'],
  [/\\bkeys?\\b|touches|boutons/i, '按键'],
  [/antenna board|carte d'antenne|antenne/i, '天线板'],
  [/cato|sim tray/i, '卡托'],
  [/disque dur|disco duro|solid state drive/i, '硬盘(SSD)'],
  [/ethernet|rj45/i, '接口板'],
  [/充电|尾插|副板|数据线|connecteur|charge|conector/i, '充电口/小板']
];
const mapPart = (name) => {
  for (const [re, part] of PART_MAP) if (re.test(name)) return part;
  return String(name || '').slice(0, 24);
};

async function post(host, p, body) {
  const res = await fetch(host + p, { method: 'POST', headers: H, body: JSON.stringify(body) });
  const text = await res.text();
  try { return JSON.parse(text); } catch (_) { return { code: '-1', msg: text.slice(0, 80) }; }
}

async function flush(rows, state, url, counters) {
  if (!rows.length) return;
  const byKey = new Map();
  for (const r of rows) { const kk = r.brand + '__' + r.model + '__' + r.country + '__' + r.part; if (!byKey.has(kk)) byKey.set(kk, []); byKey.get(kk).push(r); }
  const dedupRows = [];
  for (const list of byKey.values()) dedupRows.push(list[list.length - 1]);
  rows = dedupRows;
  const map = state.calibratedMap || {};
  const models = Array.isArray(state.customModels) ? state.customModels : [];
  for (const r of rows) {
    const key = `${r.brand}__${r.model}__${r.country}__${r.part}`.replace(/[.#$\[\]/]/g, '_');
    const prev = map[key];
    const anchors = Array.isArray(prev?.historyAnchors) ? [...prev.historyAnchors] : (Array.isArray(prev?.h) ? prev.h.map(pair => ({ date: pair[0], priceCny: pair[1] })) : []);
    const sameDay = anchors.find(a => a.date === today);
    if (sameDay) {
      // 同一天多次抓取（或同部件多 SKU）只保留一条当日锚点
      if (Number(sameDay.priceCny) !== r.priceCny) { sameDay.priceCny = r.priceCny; sameDay.origPrice = r.price; counters.changed++; }
    } else if (!prev || Number(prev.priceCny) !== r.priceCny) {
      anchors.push({ date: today, quarter: '2026Q4', priceCny: r.priceCny, origPrice: r.price, currency: r.currency, note: prev ? `价格变动 (${prev.priceCny} -> ${r.priceCny})` : '官网备件价首次归档' });
      counters.changed++;
    }
    map[key] = {
      category: r.category, model: r.model, part: r.part, rawPartName: r.rawPart,
      priceCny: r.priceCny, origPrice: r.price, currency: r.currency, taxIncluded: true,
      laborFee: r.labor, doorFee: null, note: `OPPO 官网备件价（${r.rawPart}）`, lastCheckedAt: today,
      h: (anchors.length > 12 ? [anchors[0], ...anchors.slice(-11)] : anchors).map(a => [a.date, a.priceCny])
    };
    const m = models.find(x => x.brand === r.brand && x.name === r.model);
    if (m) { if (!Array.isArray(m.availableCountries)) m.availableCountries = []; if (!m.availableCountries.includes(r.country)) m.availableCountries.push(r.country); if (!Array.isArray(m.parts)) m.parts = []; if (!m.parts.includes(r.part)) m.parts.push(r.part); }
    else models.push({ id: `op_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`, brand: r.brand, category: r.category, name: r.model, availableCountries: [r.country], parts: [r.part], source: 'official-json', isOffline: false });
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
  const regions = regionArg ? REGIONS.filter(r => regionArg.split(',').includes(r.region)) : REGIONS;
  const allRows = [];
  for (const reg of regions) {
    for (const b of BRANDS) {
      let list = [];
      try {
        const j = await post(reg.host, '/oppo-api/basic/v1/getProduct', { region: reg.region, regionIsoCode2: reg.region, brandCode: b.code, isoLanguageCode: reg.iso, sourceRoute: '1' });
        list = Array.isArray(j.data) ? j.data : [];
      } catch (_) { console.log(`${reg.country}/${b.brand} 读取失败`); continue; }
      const targets = list.filter(p => /平板|tablette|tablet|tableta|pad|notebook|laptop|ordinateur|portable/i.test(p.categoryName || '')).slice(0, LIMIT);
      if (!targets.length) { console.log(`${reg.country}/${b.brand}: 无平板/笔记本（共 ${list.length}）`); continue; }
      console.log(`${reg.country}/${b.brand}: 共 ${list.length}，平板/笔记本 ${targets.length}`);
      for (const p of targets) {
        const category = /notebook|laptop|ordinateur|portable/i.test(p.categoryName || '') ? '笔记本' : '平板';
        const price = await post(reg.host, '/oppo-api/basic/v1/getPartPriceNew', { region: reg.region, marketingModelCode: p.marketingModelCode, regionIsoCode2: reg.region, isoLanguageCode: reg.iso, sourceRoute: '1' });
        const parts = (price.data && price.data.partPriceList) || [];
        let n = 0;
        for (const grp of parts) {
          const items = Array.isArray(grp.childList) && grp.childList.length ? grp.childList : [grp];
          for (const it of items) {
            const val = Number(it.retailPrice);
            if (!val) continue;
            const cur = String(it.retailPriceCurrency || reg.currency || 'CNY').toUpperCase();
            allRows.push({
              brand: b.brand, category, model: p.marketingModelName, country: reg.country, currency: cur,
              part: mapPart(it.lv3ClassificationName || it.partName),
              rawPart: it.partName || it.lv3ClassificationName,
              price: Math.round(val * 100) / 100,
              priceCny: toCny(val, cur, reg.fx),
              labor: it.laborCostAmount ? Math.round(Number(it.laborCostAmount) * 100) / 100 : null
            });
            n++;
          }
        }
        console.log(`  ${p.marketingModelName} -> ${n} 条`);
      }
    }
  }
  console.log(`\n共解析 ${allRows.length} 条`);
  const out = path.join(__dirname, '..', 'test-artifacts', `oppo-rows-${Date.now()}.json`);
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, JSON.stringify(allRows, null, 1), 'utf8');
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
  await flush(allRows, state, url, counters);
  console.log(`✅ 已写入云端：变动 ${counters.changed} 条`);
})().catch(e => { console.error('❌', e.message); process.exit(1); });
