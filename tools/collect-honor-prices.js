// 采集荣耀官网列表页机型起售价（Playwright 渲染后解析卡片）
// 用法：node tools/collect-honor-prices.js [--write]
const { chromium } = require('playwright');
const DB = process.env.FIREBASE_DB_URL || 'https://pc-ai-insights-default-rtdb.asia-southeast1.firebasedatabase.app';
const APP_ID = process.env.SAFE_APP_ID || '1_676319801033_web_fe725fd11529ebef886718';
const BASE = `${DB}/artifacts/${APP_ID}/priceMonitor`;
const WRITE = process.argv.includes('--write');
const today = new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10);
const norm = (s) => String(s || '').toLowerCase().replace(/[\s\-_()（）\[\]"，,、+./\\"'']/g, '').replace(/英寸|寸|款|版|wifi|wi-fi/g, '');

const PAGES = [
  ['https://www.honor.com/cn/tablets/', '平板'],
  ['https://www.honor.com/cn/laptops/', '笔记本']
];

(async () => {
  const browser = await chromium.launch({ headless: true, executablePath: process.env.PW_EXECUTABLE || undefined, args: ['--no-sandbox'] });
  const page = await (await browser.newContext({ viewport: { width: 1440, height: 1000 }, locale: 'zh-CN' })).newPage();
  const cards = [];
  for (const [url, cat] of PAGES) {
    try {
      await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 45000 });
      await page.waitForTimeout(6000);
      const got = await page.evaluate(() => {
        const out = [];
        const walk = (el) => {
          const t = (el.innerText || '').trim();
          if (!/^[¥￥]\s*[\d,]{3,6}$/.test(t)) return;
          let cur = el, name = '', href = '';
          for (let i = 0; i < 6 && cur; i++) {
            const a = cur.querySelector && cur.querySelector('a[href]');
            if (a) { href = a.href; name = (a.getAttribute('title') || a.innerText || '').trim(); }
            if (name) break;
            cur = cur.parentElement;
          }
          if (name) out.push({ name: name.slice(0, 80), price: Number(t.replace(/[^\d]/g, '')), href });
        };
        document.querySelectorAll('*').forEach(e => { if (e.children.length === 0) walk(e); });
        return out;
      });
      got.forEach(c => cards.push({ ...c, category: cat }));
      console.log(url, '卡片', got.length);
    } catch (e) { console.log('ERR', url, e.message.slice(0, 50)); }
  }
  await browser.close();

  // 同一产品页取最低价作为起售价
  const byHref = new Map();
  for (const c of cards) {
    if (!c.price || c.price < 300) continue;
    const cur = byHref.get(c.href);
    if (!cur || c.price < cur.price) byHref.set(c.href, c);
  }
  console.log('产品页去重后', byHref.size);

  const cm = await (await fetch(`${BASE}/customModels.json`)).json();
  const models = (Array.isArray(cm) ? cm : Object.values(cm || {})).filter(m => m.brand === '荣耀');
  const out = {};
  for (const [href, c] of byHref) {
    const key = norm(c.name);
    if (key.length < 3) continue;
    for (const m of models) {
      const nm = norm(m.name);
      if (nm.startsWith(key) || key.startsWith(nm.slice(0, 10))) {
        out[`荣耀__${m.name}`] = { priceCny: c.price, source: href, kind: 'official-current', checkedAt: today, title: c.name };
      }
    }
  }
  console.log('匹配荣耀机型', Object.keys(out).length);
  if (WRITE && Object.keys(out).length) {
    for (const [k, v] of Object.entries(out)) {
      try { await fetch(`${BASE}/devicePrices/${encodeURIComponent(k.replace(/[.#$\[\]\/]/g, '_'))}.json`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(v) }); } catch (_) {}
    }
    await fetch(`${DB}/artifacts/${APP_ID}/opLog/${Date.now()}.json`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ts: new Date().toISOString(), action: 'collect_honor_prices', detail: `荣耀官网起售价采集，匹配 ${Object.keys(out).length} 个机型`, actor: 'agent' }) });
    console.log('已写入 devicePrices');
  }
})();
