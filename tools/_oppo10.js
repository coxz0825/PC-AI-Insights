const { chromium } = require('playwright');
(async () => {
  const browser = await chromium.launch({ headless: true, executablePath: process.env.PW_EXECUTABLE, args: ['--no-sandbox'] });
  const page = await (await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'zh-CN' })).newPage();
  let body=null, headers=null;
  page.on('request', r => { if (r.url().includes('getPartPriceNew')) { body=r.postData(); headers=r.headers(); } });
  await page.goto('https://support.oppo.com/cn/spare-parts-price/', { waitUntil: 'domcontentloaded', timeout: 45000 });
  await page.waitForTimeout(7000);
  const click = (t) => page.evaluate((x) => { const el = Array.from(document.querySelectorAll('*')).filter(e => e.children.length===0 && (e.textContent||'').trim()===x).pop(); if(el){el.click();return true;} return false; }, t);
  await click('OPPO'); await page.waitForTimeout(2000);
  await click('Pad'); await page.waitForTimeout(2000);
  await click('OPPO Pad 5'); await page.waitForTimeout(4000);
  console.log('body:', body);
  console.log('headers:', JSON.stringify(headers).slice(0,500));
  await browser.close();
})();
