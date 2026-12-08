const { chromium } = require('playwright');
(async () => {
  const browser = await chromium.launch({ headless: true, executablePath: process.env.PW_EXECUTABLE, args: ['--no-sandbox'] });
  const page = await (await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'zh-CN' })).newPage();
  const caps = [];
  page.on('request', r => { if (/equipmentList|getProduct/.test(r.url())) caps.push({ u: r.url().slice(0,90), b: (r.postData()||'').slice(0,300) }); });
  await page.goto('https://support.oppo.com/cn/spare-parts-price/', { waitUntil: 'domcontentloaded', timeout: 45000 });
  await page.waitForTimeout(8000);
  const click = (t) => page.evaluate((x) => { const el = Array.from(document.querySelectorAll('*')).filter(e => e.children.length===0 && (e.textContent||'').trim()===x).pop(); if(el){el.click();return true;} return false; }, t);
  await click('OPPO'); await page.waitForTimeout(3000);
  console.log(JSON.stringify(caps.slice(0,6), null, 1));
  await browser.close();
})();
