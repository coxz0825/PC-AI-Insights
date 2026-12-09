const { chromium } = require('playwright');
(async () => {
  const browser = await chromium.launch({ headless: true, executablePath: process.env.PW_EXECUTABLE, args: ['--no-sandbox'] });
  const page = await (await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'fr-FR' })).newPage();
  const caps = [];
  page.on('request', r => { if (/queryNewCommodityList|servicePrice/i.test(r.url())) caps.push(r.url().slice(0,300)); });
  await page.goto('https://www.honor.com/fr/support/sparepart-price/', { waitUntil: 'domcontentloaded', timeout: 45000 });
  await page.waitForTimeout(8000);
  // 点击一个品类
  const clicked = await page.evaluate(() => {
    const el = Array.from(document.querySelectorAll('*')).filter(e => e.children.length===0 && /Tablette|Ordinateur|Smartphone/i.test((e.textContent||'').trim())).pop();
    if (el) { el.click(); return (el.textContent||'').trim(); } return null;
  });
  await page.waitForTimeout(5000);
  console.log('clicked', clicked);
  console.log(caps.slice(-4).join('\n'));
  await browser.close();
})();
