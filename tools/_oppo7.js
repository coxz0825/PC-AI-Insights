const { chromium } = require('playwright');
(async () => {
  const browser = await chromium.launch({ headless: true, executablePath: process.env.PW_EXECUTABLE, args: ['--no-sandbox'] });
  const page = await (await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'zh-CN' })).newPage();
  await page.goto('https://support.oppo.com/cn/spare-parts-price/', { waitUntil: 'domcontentloaded', timeout: 45000 });
  await page.waitForTimeout(8000);
  const click = (t) => page.evaluate((x) => { const el = Array.from(document.querySelectorAll('*')).filter(e => e.children.length===0 && (e.textContent||'').trim()===x).pop(); if(el){el.click();return true;} return false; }, t);
  await click('OPPO'); await page.waitForTimeout(2000); await click('Pad'); await page.waitForTimeout(2000); await click('OPPO Pad 5'); await page.waitForTimeout(4000);
  const html = await page.evaluate(() => {
    const el = Array.from(document.querySelectorAll('*')).find(e => /屏幕组件/.test(e.textContent||'') && e.children.length < 6);
    return el ? el.outerHTML.slice(0, 900) : 'none';
  });
  console.log(html.replace(/\s+/g,' '));
  await browser.close();
})();
