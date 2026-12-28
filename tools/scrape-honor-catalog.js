// 荣耀官方备件价（机型目录模式，多区域，无需 SN）
// 用法：node tools/scrape-honor-catalog.js [每区域SKU上限=80] [--write] [--regions=cn,fr,...]
const fs = require('fs');
const path = require('path');
const { logOp } = require('./oplog');
const { fxRate, toCny } = require('./fx-rates');

const LIMIT = Number(process.argv[2]) || 80;
const WRITE = process.argv.includes('--write');
const regionArg = (process.argv.find(a => a.startsWith('--regions=')) || '').split('=')[1];
const DB = process.env.FIREBASE_DB_URL || 'https://pc-ai-insights-default-rtdb.asia-southeast1.firebasedatabase.app';
const APP_ID = process.env.SAFE_APP_ID || '1_676319801033_web_fe725fd11529ebef886718';
const today = new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10);

const H = {
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
  'Accept': 'application/json', 'Content-Type': 'application/json'
};
const REGIONS = [
  { key: 'cn', host: 'https://selfservice-cn.honor.com', country: '中国', currency: 'CNY', fx: 1, lang: 'zh-cn', site: 'zh_CN_X', tz: 'GMT+08:00', startLevel: 'lv3', root: '', cats: /平板|笔记本|MagicBook|MateBook|Tablet/i },
  { key: 'fr', host: 'https://selfservice-eu.honor.com', country: '法国', currency: 'EUR', fx: fxRate('EUR'), lang: 'fr', site: 'fr_FR_X', tz: 'GMT+01:00', startLevel: 'lv3', root: '', cats: /Tablette|MagicBook|Ordinateur|Laptop|Notebook/i },
  { key: 'de', host: 'https://selfservice-eu.honor.com', country: '德国', currency: 'EUR', fx: fxRate('EUR'), lang: 'de', site: 'de_DE_X', tz: 'GMT+01:00', startLevel: 'lv3', root: '', cats: /Tablet|MagicBook|Notebook|Laptop/i },
  { key: 'es', host: 'https://selfservice-eu.honor.com', country: '西班牙', currency: 'EUR', fx: fxRate('EUR'), lang: 'es', site: 'es_ES_X', tz: 'GMT+01:00', startLevel: 'lv3', root: '', cats: /Tableta|Tablet|MagicBook|Ordenador/i },
  { key: 'it', host: 'https://selfservice-eu.honor.com', country: '意大利', currency: 'EUR', fx: fxRate('EUR'), lang: 'it', site: 'it_IT_X', tz: 'GMT+01:00', startLevel: 'lv3', root: '', cats: /Tablet|MagicBook|Notebook/i },
  // ---- 2026-12-28 扩国：同一 selfservice-eu 接口，以下 5 国抽样已确认有价 ----
  { key: 'be', host: 'https://selfservice-eu.honor.com', country: '比利时', currency: 'EUR', fx: fxRate('EUR'), lang: 'nl', site: 'nl_BE_X', tz: 'GMT+01:00', startLevel: 'lv3', root: '', cats: /Pad|MagicPad|MagicBook|Tablet|Laptop|Notebook/i },
  { key: 'pl', host: 'https://selfservice-eu.honor.com', country: '波兰', currency: 'PLN', fx: fxRate('PLN'), lang: 'pl', site: 'pl_PL_X', tz: 'GMT+01:00', startLevel: 'lv3', root: '', cats: /Pad|MagicPad|MagicBook|Tablet|Laptop|Notebook/i },
  { key: 'cz', host: 'https://selfservice-eu.honor.com', country: '捷克', currency: 'CZK', fx: fxRate('CZK'), lang: 'cs', site: 'cs_CZ_X', tz: 'GMT+01:00', startLevel: 'lv3', root: '', cats: /Pad|MagicPad|MagicBook|Tablet|Laptop|Notebook/i },
  { key: 'hu', host: 'https://selfservice-eu.honor.com', country: '匈牙利', currency: 'HUF', fx: fxRate('HUF'), lang: 'hu', site: 'hu_HU_X', tz: 'GMT+01:00', startLevel: 'lv3', root: '', cats: /Pad|MagicPad|MagicBook|Tablet|Laptop|Notebook/i },
  { key: 'sk', host: 'https://selfservice-eu.honor.com', country: '斯洛伐克', currency: 'EUR', fx: fxRate('EUR'), lang: 'sk', site: 'sk_SK_X', tz: 'GMT+01:00', startLevel: 'lv3', root: '', cats: /Pad|MagicPad|MagicBook|Tablet|Laptop|Notebook/i }
];

const CTX = (reg) => `sparePartFlag=Y&channelCode=MYHONORWEB&countryCode=${reg.key.toUpperCase()}&langCode=${reg.lang}&country=${reg.key.toUpperCase()}&language=${reg.lang}&siteCode=${reg.site}`;
const PART_MAP = [
  [/屏幕|écran|ecran|bildschirm|pantalla|schermo|display|screen|scherm|ekran|displej|obrazovk|kijelz|螢幕|顯示/i, '屏幕总成'],
  [/后壳|后盖|外壳|coque|gehäuse|gehause|tapa|cover|housing/i, '后盖/外壳'],
  [/主板|carte mère|carte mere|hauptplatine|placa base|scheda madre|mainboard/i, '主板'],
  [/电池|batterie|akku|bater[ií]a|batteria|battery|baterie|bateria|batéria|batterij|akkumulátor/i, '电池'],
  [/摄像头|caméra|camera|kamera|fotocamera/i, '摄像头'],
  [/扬声器|haut-parleur|lautsprecher|altavoz|altoparlante|speaker|haut parleur|hangszóró|reproduktor|luidspreker|głośnik|glosnik/i, '扬声器/麦克风'],
  [/键盘|clavier|tastatur|tastiera|keyboard|klawiatura|toetsenbord|klávesnice|klavesnice|billentyűzet/i, '键盘/C壳'],
  [/风扇|ventilateur|lüfter|ventola|fan/i, '散热模组'],
  [/scheda logica|placa base|hauptplatine|mainboard/i, '主板'],
  [/teclado|tastatur|clavier|tastiera|keyboard/i, '键盘/C壳'],
  [/capot arrière|capot arriere|tapa trasera|gehäuse|gehause|back cover/i, '后盖/外壳'],
  [/disque dur|disco duro|solid state drive|festplatte/i, '硬盘(SSD)'],
  [/\bkeys?\b|touches|boutons/i, '按键'],
  [/antenna board|carte d'antenne|antenne/i, '天线板'],
  [/充电|尾插|副板|数据线|connecteur|charge|conector/i, '充电口/小板']
];
const mapPart = (name) => {
  for (const [re, part] of PART_MAP) if (re.test(name)) return part;
  return String(name || '').slice(0, 24);
};
const get = async (u) => { const r = await fetch(u, { headers: H }); const t = await r.text(); const i = t.indexOf('('), j = t.lastIndexOf(')'); return JSON.parse(i >= 0 && j > i ? t.slice(i + 1, j) : t); };
const list = async (reg, level, pid) => {
  const u = `${reg.host}/ccpcmd/services/dispatch/secured/CCPC/EN/ccpc/queryNewCommodityList/1000?productLevel=${level}${pid ? '&productId=' + pid : ''}&${CTX(reg)}`;
  const j = await get(u);
  return (j.responseData && j.responseData.productList) || [];
};
const price = async (reg, sku) => {
  const r = await fetch(`${reg.host}/ccpcmd/services/dispatch/secured/CCPC/EN/cspm/servicePrice/1000`, {
    method: 'POST', headers: H,
    body: JSON.stringify({ countryCode: reg.key.toUpperCase(), languageCode: reg.lang, timeZone: reg.tz || 'GMT+01:00', skuCode: sku })
  });
  const j = await r.json();
  return (j.responseData && j.responseData.itemTypeInfoList) || [];
};

async function flush(rows, state, url, counters) {
  if (!rows.length) return;
  const map = state.calibratedMap || {};
  const models = Array.isArray(state.customModels) ? state.customModels : [];
  for (const r of rows) {
    const key = `荣耀__${r.model}__${r.country}__${r.part}`.replace(/[.#$\[\]/]/g, '_');
    const prev = map[key];
    const anchors = Array.isArray(prev?.historyAnchors) ? [...prev.historyAnchors] : (Array.isArray(prev?.h) ? prev.h.map(pair => ({ date: pair[0], priceCny: pair[1] })) : []);
    const sameDay = anchors.find(a => a.date === today);
    if (sameDay) {
      if (Number(sameDay.priceCny) !== r.priceCny) { sameDay.priceCny = r.priceCny; sameDay.origPrice = r.price; counters.changed++; }
    } else if (!prev || Number(prev.priceCny) !== r.priceCny) {
      anchors.push({ date: today, quarter: '2026Q4', priceCny: r.priceCny, origPrice: r.price, currency: r.currency, note: prev ? `价格变动 (${prev.priceCny} -> ${r.priceCny})` : '荣耀官网备件价首次归档' });
      counters.changed++;
    }
    map[key] = {
      category: r.category, model: r.model, part: r.part, rawPartName: r.rawPart,
      priceCny: r.priceCny, origPrice: r.price, currency: r.currency, taxIncluded: true,
      laborFee: r.labor, doorFee: null, note: `荣耀官网备件价（${r.rawPart}）`, lastCheckedAt: today,
      h: (anchors.length > 12 ? [anchors[0], ...anchors.slice(-11)] : anchors).map(a => [a.date, a.priceCny])
    };
    const m = models.find(x => x.brand === '荣耀' && x.name === r.model);
    if (m) {
      if (!Array.isArray(m.availableCountries)) m.availableCountries = [];
      if (!m.availableCountries.includes(r.country)) m.availableCountries.push(r.country);
      if (!Array.isArray(m.parts)) m.parts = [];
      if (!m.parts.includes(r.part)) m.parts.push(r.part);
    } else models.push({ id: `hn_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`, brand: '荣耀', category: r.category, name: r.model, availableCountries: [r.country], parts: [r.part], source: 'official-catalog', isOffline: false });
  }
  state.calibratedMap = map;
  state.customModels = models;
  state.lastSyncAt = Date.now();
  for (let i = 0; i < 4; i++) {
    try {
      const put = await fetch(url, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(state) });
      if (!put.ok) throw new Error(`HTTP ${put.status}`);
      console.log(`  [落盘] +${rows.length} 条（累计变动 ${counters.changed}）`);
      logOp('price_write', '荣耀(目录) 写入 ' + rows.length + ' 条，变动 ' + counters.changed);
      return;
    } catch (e) { console.log(`  写入重试 ${i + 1}: ${e.message}`); await new Promise(r => setTimeout(r, 5000)); }
  }
}

(async () => {
  const regions = regionArg ? REGIONS.filter(r => regionArg.split(',').includes(r.key)) : REGIONS;
  const rows = [];
  const seen = new Set();
  for (const reg of regions) {
    const series = reg.startLevel === 'lv2' ? await list(reg, 'lv3', reg.root).catch(() => []) : await list(reg, 'lv3', '').catch(() => []);
    const picked = series.filter(s => reg.cats.test(s.displayName || ''));
    console.log(`${reg.country}: 品类 ${series.length}，命中 ${picked.length}`);
    let count = 0;
    for (const s of picked) {
      if (count >= LIMIT) break;
      const products = await list(reg, 'lv4', s.productId);
      for (const p of products) {
        if (count >= LIMIT) break;
        const configs = await list(reg, 'lv5', p.productId);
        for (const cfg of configs.slice(0, 4)) {
          if (count >= LIMIT) break;
          const skus = await list(reg, 'lv6', cfg.productId);
          for (const sku of skus.slice(0, 2)) {
            if (count >= LIMIT) break;
            const parts = await price(reg, sku.productId);
            const model = sku.displayName.replace(/\s*\([^)]*\)\s*$/, '').trim();
            const category = /MagicBook|Notebook|Ordinateur|Laptop/i.test(model) ? '笔记本' : '平板';
            let n = 0;
            for (const it of parts) {
              const p = (it.itemPriceList || [])[0] || {};
              const val = Number(p.price || p.totalPrice);
              if (!val) continue;
              const part = mapPart(it.sparePartTypeLocalDesc);
              const dedup = `${reg.country}__${model}__${part}`;
              if (seen.has(dedup)) continue;
              seen.add(dedup);
              rows.push({ model, category, country: reg.country, currency: reg.currency, part, rawPart: it.sparePartTypeLocalDesc, price: val, priceCny: toCny(val, reg.currency, reg.fx), labor: p.labourCost ? Number(p.labourCost) : null });
              n++;
            }
            count++;
          }
        }
      }
    }
    console.log(`${reg.country}: 完成 ${count} 个 SKU`);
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
