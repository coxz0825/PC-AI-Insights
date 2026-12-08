// 校验 config/xhr_endpoints.json：字段对不对 + 真实请求一次 + 用采集端的解析器数一数能提出多少条价
// 用法：npm run check:xhr        （只校验格式，不发请求）
//       npm run check:xhr -- --live   （真的发请求，验证接口是否可用、能解析出多少条）
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const root = path.resolve(__dirname, '..');
const file = path.join(root, 'config', 'xhr_endpoints.json');
const LIVE = process.argv.includes('--live');

if (!fs.existsSync(file)) {
  console.error('✘ 还没有 config/xhr_endpoints.json');
  console.error('  先复制模板：copy config\\xhr_endpoints.template.json config\\xhr_endpoints.json');
  console.error('  抓接口的步骤见 TESTING.md 的「方案一：直连官网 XHR」一节。');
  process.exit(1);
}

let raw;
try {
  raw = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
} catch (e) {
  console.error('✘ JSON 解析失败：' + e.message);
  process.exit(1);
}

const entries = Object.entries(raw).filter(([k]) => !k.startsWith('_'));
if (!entries.length) {
  console.error('✘ 文件里没有任何站点条目');
  process.exit(1);
}

const errors = [];
const warnings = [];
const usable = [];

for (const [id, cfg] of entries) {
  if (!cfg || typeof cfg !== 'object') { errors.push(`${id}: 值必须是对象`); continue; }
  if (!cfg.url) { warnings.push(`${id}: url 为空，跳过该站点`); continue; }
  if (!/^https?:\/\//i.test(cfg.url)) { errors.push(`${id}: url 必须以 http(s):// 开头`); continue; }
  if (cfg.method && !/^(GET|POST|PUT)$/i.test(cfg.method)) { errors.push(`${id}: method 只能是 GET/POST/PUT`); continue; }
  if (cfg.body && typeof cfg.body !== 'object' && typeof cfg.body !== 'string') {
    errors.push(`${id}: body 必须是对象或字符串（表单请用字符串）`);
    continue;
  }
  usable.push([id, cfg]);
}

console.log(`\n共 ${entries.length} 条配置：可直连 ${usable.length} 条，空 url ${warnings.length} 条`);
warnings.forEach(w => console.log('  · ' + w));
if (errors.length) {
  console.error('\n✘ 配置有误：');
  errors.forEach(e => console.error('  - ' + e));
  process.exit(1);
}
if (!LIVE) {
  console.log('\n✅ 格式校验通过（加 -- --live 可真实请求验证）');
  process.exit(0);
}
if (!usable.length) {
  console.log('\n没有可验证的条目（url 都是空的）');
  process.exit(0);
}

// 借采集端的解析器：确保「接口能不能直连」和「解析出多少条」都用生产同一套逻辑
const src = fs.readFileSync(path.join(root, 'price_scraper.js'), 'utf8');
const cut = src.indexOf('async function main()');
const code = src.slice(0, cut) + `
;globalThis.__api = { extractRecordsFromJsonPayload, extractLenovoSmartFault, extractApplePricing, XHR_SITE_PROFILES, OFFICIAL_PORTALS };`;
const sandbox = {
  require: (m) => (m === 'playwright' ? { chromium: {} } : require(m)),
  console, process, __dirname: root, fetch
};
vm.createContext(sandbox);
vm.runInContext(code, sandbox, { filename: 'price_scraper.head.js' });
const api = sandbox.__api;

const dateInfo = { dateStr: new Date().toISOString().slice(0, 10), quarter: '2026Q4', timestamp: Date.now() };

(async () => {
  let failed = 0;
  for (const [id, cfg] of usable) {
    const profile = api.XHR_SITE_PROFILES.find(p => p.id === id) || {
      id,
      brand: id.split('__')[0],
      country: id.split('__')[1] || '中国',
      currency: cfg.currency || 'CNY',
      fxRate: Number(cfg.fxRate) || 1,
      portalUrl: cfg.headers?.Referer || api.OFFICIAL_PORTALS[id.split('__')[0]] || '',
      defaultDoorFee: null
    };
    const method = (cfg.method || 'GET').toUpperCase();
    const headers = {
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
      'Accept': 'application/json, text/plain, */*',
      ...(cfg.headers || {})
    };
    if (!Object.keys(headers).some(h => h.toLowerCase() === 'content-type')) headers['Content-Type'] = 'application/json';

    // body 里写 {sku} 时，按 skuCatalog 逐台展开（--live 最多试前 5 台）
    const renderSkuBody = (body, sku) => {
      if (body === undefined || body === null) return body;
      if (typeof body === 'string') return body.split('{sku}').join(String(sku));
      return JSON.parse(JSON.stringify(body).split('{sku}').join(String(sku)));
    };
    const needsSku = JSON.stringify(cfg.body || '').includes('{sku}') || String(cfg.url || '').includes('{sku}');
    const cases = [];
    if (needsSku) {
      const catalog = Array.isArray(cfg.skuCatalog) ? cfg.skuCatalog.filter(e => e && e.sku) : [];
      if (!catalog.length) warnings.push(`${id}: body 含 {sku} 但 skuCatalog 为空，无法请求`);
      const types = Array.isArray(cfg.pricingTypes) ? cfg.pricingTypes : [''];
      for (const e of catalog.slice(0, 3)) {
        for (const ty of types) {
          cases.push({ sku: e.sku, pricing: ty, body: renderSkuBody(cfg.body, e.sku), fallbackModel: e.model || cfg.fallbackModel || '', label: (e.model || e.sku) + (ty ? ' · ' + ty : '') });
        }
      }
    } else {
      cases.push({ sku: '', body: cfg.body, fallbackModel: cfg.fallbackModel || '', label: cfg.fallbackModel || '默认' });
    }

    for (const c of cases) {
      const opts = { method, headers };
      if (method !== 'GET' && c.body !== undefined) {
        opts.body = typeof c.body === 'string' ? c.body : JSON.stringify(c.body);
      }
      const started = Date.now();
      try {
        const reqUrl = String(cfg.url).split('{sku}').join(encodeURIComponent(c.sku || '')).split('{pricing}').join(encodeURIComponent(c.pricing || 'OOW'));
        const res = await fetch(reqUrl, opts);
        const text = await res.text();
        const ms = Date.now() - started;
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        let json;
        try {
          json = JSON.parse(text);
        } catch (_) {
          throw new Error(`返回不是 JSON（content-type=${res.headers.get('content-type') || '?'}），前 80 字：${text.slice(0, 80).replace(/\s+/g, ' ')}`);
        }
        const rows = cfg.adapter === 'apple-pricing'
          ? api.extractApplePricing(json, { brand: profile.brand, country: profile.country, portalUrl: profile.portalUrl, fallbackCategory: cfg.fallbackCategory || '平板', currency: profile.currency, fxRate: profile.fxRate, pricePrefix: c.pricePrefix || '', priceTypeLabel: c.pricing === 'AC+' ? 'AppleCare+ 估价' : '官方保外估价' }, dateInfo)
          : cfg.adapter === 'lenovo-smartfault'
          ? api.extractLenovoSmartFault(json, { brand: profile.brand, country: profile.country, portalUrl: profile.portalUrl, fallbackModel: c.fallbackModel, fallbackCategory: cfg.fallbackCategory || '笔记本' }, dateInfo)
          : api.extractRecordsFromJsonPayload(json, {
          brand: profile.brand,
          country: profile.country,
          currency: profile.currency,
          fxRate: profile.fxRate,
          portalUrl: profile.portalUrl,
          xhrUrl: cfg.url,
          defaultDoorFee: profile.defaultDoorFee ?? null,
          fallbackModel: c.fallbackModel,
          fallbackCategory: cfg.fallbackCategory || '平板'
        }, dateInfo);
        const tag = id + (needsSku ? ' · ' + c.label : '');
        if (!rows.length) {
          if (!c.fallbackModel) warnings.push(`${tag}: 未填 fallbackModel —— 响应里若没有机型名，必然解析 0 条`);
          warnings.push(`${tag}: 请求成功但没有解析到价目（多半是 body 参数不对，或字段名不匹配）`);
          console.log(`  ⚠ ${tag}: HTTP ${res.status} · ${ms}ms · ${(text.length / 1024).toFixed(1)} KB · 解析 0 条`);
        } else {
          console.log(`  ✔ ${tag}: HTTP ${res.status} · ${ms}ms · ${(text.length / 1024).toFixed(1)} KB · 解析 ${rows.length} 条`);
          rows.slice(0, 3).forEach(r => console.log(`      e.g. ${r.model} | ${r.part} | ${r.currency} ${r.origPrice} → CNY ${r.priceCny}`));
        }
      } catch (e) {
        failed++;
        console.error(`  ✘ ${id} · ${c.label}: ${e.message}`);
      }
    }
  }
  console.log('');
  if (failed) {
    console.error(`❌ ${failed} 个接口请求失败`);
    process.exit(1);
  }
  console.log(warnings.length ? `⚠ 完成，但有 ${warnings.length} 条需要关注（见上）` : '✅ 全部接口可用');
})();
