// 采集小米商城售价（搜索页取 product_id → api2.order.mi.com/product/view 取价）
// 用法：node tools/collect-xiaomi-prices.js [--write]
const { chromium } = require('playwright');
const DB = process.env.FIREBASE_DB_URL || 'https://pc-ai-insights-default-rtdb.asia-southeast1.firebasedatabase.app';
const APP_ID = process.env.SAFE_APP_ID || '1_676319801033_web_fe725fd11529ebef886718';
const BASE = `${DB}/artifacts/${APP_ID}/priceMonitor`;
const WRITE = process.argv.includes('--write');
const today = new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10);
const norm = (s) => String(s || '').toLowerCase().replace(/[\s\-_.()（）\[\]，,、+\\/"']/g, '').replace(/英寸|吋|款|版|wifi|wi-fi/g, '');
const H = { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/126', 'Referer': 'https://www.mi.com/', 'Accept': 'application/json' };
const QUERIES = ['平板', '笔记本', 'REDMI Pad', 'Xiaomi Pad', 'REDMI Book', 'Xiaomi 平板'];
const MAX = Number((process.argv.find(a => a.startsWith('--max=')) || '').split('=')[1]) || 60;
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

(async () => {
  const browser = await chromium.launch({ headless: true, executablePath: process.env.PW_EXECUTABLE || undefined, args: ['--no-sandbox'] });
  const page = await (await browser.newContext({ viewport: { width: 1440, height: 1000 }, locale: 'zh-CN' })).newPage();
  const found = new Map();
  for (const q of QUERIES) {
    try {
      await page.goto('https://www.mi.com/search?keyword=' + encodeURIComponent(q), { waitUntil: 'domcontentloaded', timeout: 45000 });
      await page.waitForTimeout(5000);
      const items = await page.evaluate(() => [...document.querySelectorAll('a[href*="product_id"]')].map(a => {
        const id = (a.href.match(/product_id=(\d+)/) || [])[1];
        const name = (a.getAttribute('title') || a.innerText || '').replace(/\s+/g, ' ').trim();
        return id && name ? { id, name: name.slice(0, 80) } : null;
      }).filter(Boolean));
      items.forEach(it => { if (!found.has(it.id)) found.set(it.id, it.name); });
      console.log(q, '→', items.length);
    } catch (e) { console.log('ERR', q, e.message.slice(0, 40)); }
  }
  await browser.close();
  console.log('候选 product_id', found.size);

  const rows = [];
  const candidates = [...found.entries()].filter(([, nm]) => /pad|平板|book|笔记本|redmibook/i.test(nm)).slice(0, MAX);
  console.log('参与取价', candidates.length);
  for (const [id, name] of candidates) {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const j = await (await fetch(`https://api2.order.mi.com/product/view?product_id=${id}&version=2`, { headers: H })).json();
        const gi = (((j.data || {}).goods_list || [])[0] || {}).goods_info || {};
        const price = Number(gi.price);
        if (price > 0) rows.push({ id, name: gi.name || name, price, url: `https://www.mi.com/shop/buy/detail?product_id=${id}` });
        break;
      } catch (_) { await sleep(2000); }
    }
    await sleep(1200);
  }
  console.log('取到价格', rows.length, rows.slice(0, 3).map(r => r.name.slice(0, 20) + '=' + r.price).join(' | '));

  const cm = await (await fetch(`${BASE}/customModels.json`)).json();
  const models = (Array.isArray(cm) ? cm : Object.values(cm || {})).filter(m => m.brand === '小米');
  const out = {};
  for (const r of rows) {
    const key = norm(r.name);
    for (const m of models) {
      const nm = norm(m.name);
      if (nm.startsWith(key.slice(0, 12)) || key.startsWith(nm.slice(0, 10))) {
        out[`小米__${m.name}`] = { priceCny: r.price, source: r.url, kind: 'official-current', checkedAt: today, title: r.name };
      }
    }
  }
  console.log('匹配小米机型', Object.keys(out).length);
  if (WRITE && Object.keys(out).length) {
    for (const [k, v] of Object.entries(out)) {
      try { await fetch(`${BASE}/devicePrices/${encodeURIComponent(k.replace(/[.#$\[\]\/]/g, '_'))}.json`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(v) }); } catch (_) {}
    }
    await fetch(`${DB}/artifacts/${APP_ID}/opLog/${Date.now()}.json`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ts: new Date().toISOString(), action: 'collect_xiaomi_prices', detail: `小米商城价采集，匹配 ${Object.keys(out).length} 个机型`, actor: 'agent' }) });
    console.log('已写入 devicePrices');
  }
})();
