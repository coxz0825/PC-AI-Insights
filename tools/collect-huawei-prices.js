// 采集华为官网当前售价（sitemap 产品页），写入 priceMonitor/devicePrices
// 用法：node tools/collect-huawei-prices.js [--write]
const fs = require('fs');
const path = require('path');
const DB = process.env.FIREBASE_DB_URL || 'https://pc-ai-insights-default-rtdb.asia-southeast1.firebasedatabase.app';
const APP_ID = process.env.SAFE_APP_ID || '1_676319801033_web_fe725fd11529ebef886718';
const BASE = `${DB}/artifacts/${APP_ID}/priceMonitor`;
const H = { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/126', 'Accept-Language': 'zh-CN,zh;q=0.9' };
const WRITE = process.argv.includes('--write');
const today = new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10);

const norm = (s) => String(s || '').toLowerCase().replace(/huawei|华为|英寸|寸|款|版|wifi|wi-fi|lte|5g|4g|gb|tb|[\s\-_()（）\[\]，,、+./\\"']/g, '');

(async () => {
  const sm = await (await fetch('https://consumer.huawei.com/cn/sitemap.xml', { headers: H })).text();
  const urls = [...new Set([...sm.matchAll(/<loc>([^<]+)<\/loc>/g)].map(m => m[1]))]
    .filter(u => /\/(tablets|laptops|monitors|printers|desktops|2in1)\/[a-z0-9-]+\/?$/.test(u));
  console.log('产品页候选', urls.length);
  const items = [];
  for (const u of urls) {
    try {
      const html = await (await fetch(u, { headers: H })).text();
      const title = (html.match(/<title[^>]*>([^<]*)</) || [])[1] || '';
      const prices = [...html.matchAll(/(?:¥|￥|RMB\s*)([\d,]{3,7})/g)].map(m => Number(m[1].replace(/,/g, ''))).filter(v => v >= 300 && v <= 60000);
      const decoded = html.replace(/&#34;|&quot;/g, '"').replace(/&amp;/g, '&');
      const ld = [...decoded.matchAll(/"price"\s*:\s*"?(\d{3,6})"?/g)].map(m => Number(m[1])).filter(v => v >= 300);
      const all = [...prices, ...ld].sort((a, b) => a - b);
      if (!all.length) { console.log('  no price', u); continue; }
      const price = all[0];
      items.push({ url: u, title: title.replace(/[-_|].*$/, '').trim(), price, checkedAt: today });
      console.log('  ', price, title.slice(0, 40), u.split('/cn/')[1]);
    } catch (e) { console.log('  ERR', u.slice(0, 60), e.message.slice(0, 40)); }
  }
  fs.mkdirSync(path.join(__dirname, '..', 'test-artifacts'), { recursive: true });
  fs.writeFileSync(path.join(__dirname, '..', 'test-artifacts', 'hw-device-prices.json'), JSON.stringify(items, null, 1), 'utf8');
  console.log('采集到', items.length, '个价格');

  // 与机型库匹配
  const cm = await (await fetch(`${BASE}/customModels.json`)).json();
  const models = (Array.isArray(cm) ? cm : Object.values(cm || {})).filter(m => m.brand === '华为');
  const out = {};
  for (const it of items) {
    const key = norm(it.title);
    if (key.length < 4) continue;
    const hits = models.filter(m => {
      const nm = norm(m.name);
      return nm.includes(key) || key.includes(nm.slice(0, 12));
    });
    for (const m of hits) out[`华为__${m.name}`] = { priceCny: it.price, source: it.url, kind: 'official-current', checkedAt: today, title: it.title };
  }
  console.log('匹配到机型', Object.keys(out).length);
  if (WRITE && Object.keys(out).length) {
    for (const [k, v] of Object.entries(out)) {
      try { await fetch(`${BASE}/devicePrices/${encodeURIComponent(k.replace(/[.#$\[\]\/]/g, '_'))}.json`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(v) }); } catch (_) {}
    }
    await fetch(`${DB}/artifacts/${APP_ID}/opLog/${Date.now()}.json`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ts: new Date().toISOString(), action: 'collect_device_prices', detail: `华为官网价采集 ${Object.keys(out).length} 个机型`, actor: 'agent' }) });
    console.log('已写入云端 devicePrices');
  }
})();
