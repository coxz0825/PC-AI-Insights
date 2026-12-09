const { chromium } = require('playwright');
(async () => {
  const browser = await chromium.launch({ headless: true, executablePath: process.env.PW_EXECUTABLE, args: ['--no-sandbox'] });
  const page = await (await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'zh-CN' })).newPage();
  await page.goto('https://www.honor.com/cn/support/sparepart-price/', { waitUntil: 'domcontentloaded', timeout: 45000 });
  await page.waitForTimeout(8000);
  const clickExact = (t) => page.evaluate((x) => { const el = Array.from(document.querySelectorAll('*')).filter(e => e.children.length===0 && (e.textContent||'').trim()===x).pop(); if(el){el.click();return true;} return false; }, t);
  console.log('按设备序列号查询:', await clickExact('按设备序列号查询'));
  await page.waitForTimeout(3000);
  const inputs = await page.evaluate(() => Array.from(document.querySelectorAll('input')).filter(i=>i.type!=='hidden').map(i => ({ ph: i.placeholder, cls: i.className })));
  console.log('inputs:', JSON.stringify(inputs));
  const body = (await page.locator('body').innerText()).replace(/\s+/g,' ');
  console.log('body:', body.slice(0, 260));
  await browser.close();
})();
