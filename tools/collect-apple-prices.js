// 采集 Apple 中国官网各产品线起售价（Playwright 渲染后取“RMB x,xxx 起”）
// 用法：node tools/collect-apple-prices.js [--write]
const { chromium } = require('playwright');
const DB = process.env.FIREBASE_DB_URL || 'https://pc-ai-insights-default-rtdb.asia-southeast1.firebasedatabase.app';
const APP_ID = process.env.SAFE_APP_ID || '1_676319801033_web_fe725fd11529ebef886718';
const BASE = `${DB}/artifacts/${APP_ID}/priceMonitor`;
const WRITE = process.argv.includes('--write');
const today = new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10);

const PAGES = [
  ['ipad-pro', '/shop/buy-ipad/ipad-pro', 'iPad Pro'],
  ['ipad-air', '/shop/buy-ipad/ipad-air', 'iPad Air'],
  ['ipad', '/shop/buy-ipad/ipad', 'iPad'],
  ['ipad-mini', '/shop/buy-ipad/ipad-mini', 'iPad mini'],
  ['macbook-pro', '/shop/buy-mac/macbook-pro', 'MacBook Pro'],
  ['macbook-air', '/shop/buy-mac/macbook-air', 'MacBook Air'],
  ['mac-mini', '/shop/buy-mac/mac-mini', 'Mac mini'],
  ['imac', '/shop/buy-mac/imac', 'iMac'],
  ['mac-studio', '/shop/buy-mac/mac-studio', 'Mac Studio']
];

(async () => {
  const browser = await chromium.launch({ headless: true, executablePath: process.env.PW_EXECUTABLE || undefined, args: ['--no-sandbox'] });
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'zh-CN' });
  const page = await ctx.newPage();
  const items = [];
  for (const [slug, path, line] of PAGES) {
    try {
      let text = '';
      for (let attempt = 0; attempt < 2 && !text.match(/RMB\s*[\d,]+\s*起/); attempt++) {
        await page.goto('https://www.apple.com.cn' + path, { waitUntil: 'domcontentloaded', timeout: 45000 });
        await page.waitForTimeout(6000);
        text = (await page.locator('body').innerText()).replace(/\s+/g, ' ');
      }
      const starts = [...text.matchAll(/RMB\s*([\d,]+)\s*起/g)].map(m => Number(m[1].replace(/,/g, ''))).filter(v => v > 1000);
      const anyAll = [...text.matchAll(/RMB\s*([\d,]+)/g)].map(m => Number(m[1].replace(/,/g, ''))).filter(v => v > 1000);
      // 商品购买页首屏第一个 “RMB x 起” 即该产品线起售价
      const price = starts.length ? starts[0] : (anyAll.length ? anyAll[0] : 0);
      if (!price) { console.log('  无价格', slug); continue; }
      items.push({ brand: 'Apple', line, slug, priceCny: price, source: 'https://www.apple.com.cn' + path, kind: 'official-current', checkedAt: today });
      console.log('  ', line, price);
    } catch (e) { console.log('  ERR', slug, e.message.slice(0, 50)); }
  }
  await browser.close();

  const cm = await (await fetch(`${BASE}/customModels.json`)).json();
  const models = (Array.isArray(cm) ? cm : Object.values(cm || {})).filter(m => m.brand === 'Apple');
  const out = {};
  for (const m of models) {
    const nm = String(m.name).toLowerCase();
    let best = null;
    for (const it of items) {
      if (nm.startsWith(it.line.toLowerCase()) && (!best || it.line.length > best.line.length)) best = it;
    }
    if (best) out[`Apple__${m.name}`] = { priceCny: best.priceCny, source: best.source, kind: 'official-current', checkedAt: today, title: best.line };
  }
  console.log('匹配 Apple 机型', Object.keys(out).length);
  if (WRITE && Object.keys(out).length) {
    for (const [k, v] of Object.entries(out)) {
      try { await fetch(`${BASE}/devicePrices/${encodeURIComponent(k.replace(/[.#$\[\]\/]/g, '_'))}.json`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(v) }); } catch (_) {}
    }
    await fetch(`${DB}/artifacts/${APP_ID}/opLog/${Date.now()}.json`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ts: new Date().toISOString(), action: 'collect_apple_prices', detail: `Apple 官网起售价采集，匹配 ${Object.keys(out).length} 个机型`, actor: 'agent' }) });
    console.log('已写入 devicePrices');
  }
})();
