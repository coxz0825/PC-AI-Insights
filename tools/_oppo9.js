const { chromium } = require('playwright');
(async () => {
  const browser = await chromium.launch({ headless: true, executablePath: process.env.PW_EXECUTABLE, args: ['--no-sandbox'] });
  const page = await (await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'zh-CN' })).newPage();
  const hits = [];
  page.on('request', r => { if (['xhr','fetch'].includes(r.resourceType())) hits.push(r.method()+' '+r.url().slice(0,180)); });
  await page.goto('https://support.oppo.com/cn/spare-parts-price/', { waitUntil: 'domcontentloaded', timeout: 45000 });
  await page.waitForTimeout(7000);
  const click = (t) => page.evaluate((x) => { const el = Array.from(document.querySelectorAll('*')).filter(e => e.children.length===0 && (e.textContent||'').trim()===x).pop(); if(el){el.click();return true;} return false; }, t);
  await click('OPPO'); await page.waitForTimeout(2000);
  await click('Pad'); await page.waitForTimeout(2000);
  await click('OPPO Pad 5'); await page.waitForTimeout(4000);
  console.log('xhr:', hits.filter(u => /oppo|heytap|api/i.test(u)).slice(-10).join('\n'));
  await browser.close();
})();
