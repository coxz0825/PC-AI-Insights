// Apple 新增 locale 官方保外估价快速采集器（使用与 price_scraper.js 相同的 OLS 解析口径）
// 说明：生产 price_scraper.js 已能通过 config/xhr_endpoints.json 自动采集这些 locale；
// 本脚本用于单独/快速补抓这 13 个新增国家，避免本地网络抖动时整轮 200s 预算被拖满。
// 用法：node tools/scrape-apple-extra.js [--write] [--countries=英国,印度]
const fs = require('fs');
const path = require('path');
const { logOp } = require('./oplog');
const { toCny } = require('./fx-rates');

const WRITE = process.argv.includes('--write');
const DB = process.env.FIREBASE_DB_URL || 'https://pc-ai-insights-default-rtdb.asia-southeast1.firebasedatabase.app';
const APP_ID = process.env.SAFE_APP_ID || '1_676319801033_web_fe725fd11529ebef886718';
const today = new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10);
const EXTRA_COUNTRIES = ['英国', '加拿大', '澳大利亚', '新加坡', '印度', '瑞士', '荷兰', '瑞典', '爱尔兰', '香港', '台湾', '韩国', '新西兰'];
const onlyArg = (process.argv.find(a => a.startsWith('--countries=')) || '').split('=')[1];
const wanted = onlyArg ? onlyArg.split(',').map(s => s.trim()).filter(Boolean) : EXTRA_COUNTRIES;
const ENDPOINTS = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'config', 'xhr_endpoints.json'), 'utf8').replace(/^\uFEFF/, ''));
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';

// ---- 与 price_scraper.js 一致的 Apple 解析口径 ----
function parseApplePrice(val) {
  let s = String(val || '').replace(/[^\d.,]/g, '');
  if (!s) return null;
  const lastDot = s.lastIndexOf('.'), lastComma = s.lastIndexOf(',');
  if (lastDot > -1 && lastComma > -1) s = lastDot > lastComma ? s.replace(/,/g, '') : s.replace(/\./g, '').replace(/,/g, '.');
  else if (lastDot > -1) { const parts = s.split('.'); if (parts.length > 2 || (parts[1] && parts[1].length === 3)) s = s.replace(/\./g, ''); }
  else if (lastComma > -1) { const parts = s.split(','); if (parts.length > 2 || (parts[1] && parts[1].length === 3)) s = s.replace(/,/g, ''); else s = s.replace(/,/, '.'); }
  const n = Number(s); return Number.isFinite(n) ? n : null;
}
function mapAppleService(label, category) {
  const s = String(label || '');
  if (/电池|batter|bater[ií]a|pila|pil servisi|バッテリー|batterie|accu|batterij|batteri|batarya|akku/i.test(s)) return '电池';
  if (/屏幕|显示屏|玻璃|screen|display|écran|ecran|pantalla|schermo|ekran|画面|ディスプレイ|skjerm|näyttö|naytto/i.test(s)) return category === '显示器' ? '屏幕面板' : '屏幕总成';
  if (/摄像头|camera|caméra|kamera|カメラ|cámara/i.test(s)) return '摄像头';
  if (/键盘|keyboard|clavier|tastatur|tastiera|キーボード|klavye|toetsenbord|klawiatura/i.test(s)) return '键盘/C壳';
  if (/背板|后盖|外壳|enclosure|背蓋|背面|back glass/i.test(s)) return category === '平板' ? '后盖/外壳' : '后壳/D壳';
  if (/主板|logic board|mainboard|hauptplatine|placa base|scheda madre|マザーボード/i.test(s)) return '主板';
  if (/其他损坏|其他損壞|other damage|autres dommages|otros daños|otro daño|altri danni|diğer hasar|sonstiger schaden|その他の損傷/i.test(s)) return '其他损坏';
  return s.slice(0, 24) || '其他维修';
}
function extractApplePricing(payload, ctx, dateStr) {
  const out = []; const seen = new Set();
  const walk = (node) => {
    if (!node || typeof node !== 'object') return;
    const title = String(node.product_eng_title || node.product_loc_title || '').trim();
    const localTitle = String(node.product_loc_title || '').trim();
    const services = Array.isArray(node.services) ? node.services : [];
    if (title && services.length) {
      const category = /pencil|airpods|watch|remote|adapter|case|keyboard|trackpad|magic mouse/i.test(title) ? '配件类'
        : /ipad|平板/i.test(title) ? '平板'
        : /macbook|笔记本/i.test(title) ? '笔记本'
        : /imac|mac mini|mac studio|mac pro|台式/i.test(title) ? '台式机'
        : /display|显示器/i.test(title) ? '显示器' : (ctx.fallbackCategory || '平板');
      for (const svc of services) {
        const price = parseApplePrice(svc.price);
        if (price === null || price <= 0) continue;
        const part = mapAppleService(svc.serviceLabel, category);
        const dedup = `${title}__${part}`;
        if (seen.has(dedup)) continue;
        seen.add(dedup);
        out.push({
          brand: 'Apple', country: ctx.country, category, model: title, modelLocal: localTitle || title, modelKey: node.product_tag_id || '',
          part, rawPartName: svc.serviceLabel, priceCny: toCny(price, ctx.currency, ctx.fxRate), origPrice: price, currency: ctx.currency || 'CNY',
          taxIncluded: true, laborFee: null, doorFee: null, sourceUrl: ctx.portalUrl,
          note: `Apple 官方保外估价（${svc.serviceLabel}）`, verifiedAt: dateStr
        });
      }
    }
    (node.childrenProducts || []).forEach(walk);
  };
  (payload.products || []).forEach(walk);
  return out;
}

async function getJson(url, opts = {}, tries = 3) {
  let lastErr;
  for (let i = 1; i <= tries; i++) {
    const ctrl = new AbortController(); const timer = setTimeout(() => ctrl.abort(), 40000);
    try {
      const r = await fetch(url, { ...opts, signal: ctrl.signal });
      const text = await r.text();
      if (!r.ok) throw new Error('HTTP ' + r.status + ': ' + text.slice(0, 80));
      return JSON.parse(text);
    } catch (e) { lastErr = e; if (i < tries) await new Promise(r => setTimeout(r, 1500 * i)); }
    finally { clearTimeout(timer); }
  }
  throw lastErr;
}

async function flush(rows, state, url, counters) {
  if (!rows.length) return;
  const map = state.calibratedMap || {};
  let models = Array.isArray(state.customModels) ? state.customModels : Object.values(state.customModels || {});
  for (const r of rows) {
    const key = `Apple__${r.model}__${r.country}__${r.part}`.replace(/[.#$/\[\]]/g, '_');
    const prev = map[key];
    const anchors = Array.isArray(prev?.historyAnchors) ? [...prev.historyAnchors] : (Array.isArray(prev?.h) ? prev.h.map(pair => ({ date: pair[0], priceCny: pair[1] })) : []);
    const sameDay = anchors.find(a => a.date === today);
    if (sameDay) {
      if (Number(sameDay.priceCny) !== r.priceCny) { sameDay.priceCny = r.priceCny; sameDay.origPrice = r.origPrice; counters.changed++; }
    } else if (!prev || Number(prev.priceCny) !== r.priceCny) {
      anchors.push({ date: today, quarter: `2026Q${Math.ceil((new Date(today + 'T00:00:00+08:00').getMonth() + 1) / 3)}`, priceCny: r.priceCny, origPrice: r.origPrice, currency: r.currency, note: prev ? `价格变动 (${prev.priceCny} -> ${r.priceCny})` : 'Apple 官方保外估价首次归档（新增 locale）' });
      counters.changed++;
    }
    const { verifiedAt, ...slim } = r;
    map[key] = { ...(prev || {}), ...slim, lastCheckedAt: today, minPriceCny: Math.min(...anchors.map(a => Number(a.priceCny)).filter(v => v > 0), r.priceCny), maxPriceCny: Math.max(...anchors.map(a => Number(a.priceCny)).filter(v => v > 0), r.priceCny), h: (anchors.length > 12 ? [anchors[0], ...anchors.slice(-11)] : anchors).map(a => [a.date, a.priceCny]) };
    let m = models.find(x => x.brand === 'Apple' && x.name === r.model);
    if (!m) { m = { id: `apx_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`, brand: 'Apple', category: r.category, name: r.model, availableCountries: [], parts: [], source: 'official-xhr-extra', isOffline: false }; models.push(m); }
    if (!Array.isArray(m.availableCountries)) m.availableCountries = [];
    if (!m.availableCountries.includes(r.country)) m.availableCountries.push(r.country);
    if (!Array.isArray(m.parts)) m.parts = [];
    if (!m.parts.includes(r.part)) m.parts.push(r.part);
  }
  state.calibratedMap = map; state.customModels = models; state.lastSyncAt = Date.now();
  for (let i = 0; i < 4; i++) {
    try {
      const put = await fetch(url, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(state) });
      if (!put.ok) throw new Error('HTTP ' + put.status);
      console.log(`  [落盘] +${rows.length} 条（累计变动 ${counters.changed}）`);
      logOp('price_write', 'Apple(新增 locale) 写入 ' + rows.length + ' 条，变动 ' + counters.changed);
      return;
    } catch (e) { console.log(`  写入重试 ${i + 1}: ${e.message}`); await new Promise(r => setTimeout(r, 4000)); }
  }
  throw new Error('写入云端失败');
}

(async () => {
  const allRows = [];
  for (const country of wanted) {
    const id = 'Apple__' + country;
    const cfg = ENDPOINTS[id];
    if (!cfg) { console.log('缺少配置', id); continue; }
    let countryRows = [];
    try {
      for (const pt of (cfg.pricingTypes || ['OOW'])) {
        for (const sku of (cfg.skuCatalog || [])) {
          const url = cfg.url.replace(/\{pricing\}/g, encodeURIComponent(pt)).replace(/\{sku\}/g, encodeURIComponent(sku.sku));
          const payload = await getJson(url, { headers: { ...(cfg.headers || {}), 'User-Agent': UA } });
          const ctx = { country, currency: cfg.currency, fxRate: cfg.fxRate, fallbackCategory: cfg.fallbackCategory || '平板', portalUrl: (cfg.headers && cfg.headers.Referer) || 'https://support.apple.com/repair' };
          const rows = extractApplePricing(payload, ctx, today);
          countryRows.push(...rows);
        }
      }
      // 同一国家跨 SKU 去重（模型+部件）
      const dedup = new Map(); for (const r of countryRows) dedup.set(`${r.model}__${r.part}`, r); countryRows = [...dedup.values()];
      console.log(`${country} [${cfg.currency}]: ${countryRows.length} 条（${[...new Set(countryRows.map(r => r.model))].length} 个产品名/型号标题）`);
      allRows.push(...countryRows);
    } catch (e) { console.log(`${country} 读取失败: ${e.message}`); }
  }
  console.log(`\n共解析 ${allRows.length} 条`);
  const out = path.join(__dirname, '..', 'test-artifacts', `apple-extra-rows-${Date.now()}.json`);
  fs.mkdirSync(path.dirname(out), { recursive: true }); fs.writeFileSync(out, JSON.stringify(allRows, null, 1), 'utf8');
  console.log('明细：' + path.relative(path.join(__dirname, '..'), out));
  if (!WRITE) { console.log('演练模式（加 --write 写入云端）'); return; }
  if (!allRows.length) { console.log('无有效行，跳过写入'); return; }
  const url = `${DB}/artifacts/${APP_ID}/priceMonitor.json`;
  let state = null;
  for (let i = 0; i < 5; i++) { try { const r = await fetch(url); if (!r.ok) throw new Error('HTTP ' + r.status); state = await r.json(); break; } catch (e) { console.log('  读取云端重试 ' + (i + 1) + ': ' + e.message); await new Promise(r => setTimeout(r, 5000)); } }
  if (!state) { console.log('⚠ 云端读取失败，本轮跳过写入'); return; }
  const counters = { changed: 0 }; await flush(allRows, state, url, counters);
  console.log(`✅ 已写入云端：变动 ${counters.changed} 条`);
})().catch(e => { console.error('❌', e.message); process.exit(1); });
