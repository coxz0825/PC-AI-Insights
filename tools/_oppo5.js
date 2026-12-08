const { chromium } = require('playwright');
(async () => {
  const browser = await chromium.launch({ headless: true, executablePath: process.env.PW_EXECUTABLE, args: ['--no-sandbox'] });
  const page = await (await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'zh-CN' })).newPage();
  await page.goto('https://support.oppo.com/cn/spare-parts-price/', { waitUntil: 'domcontentloaded', timeout: 45000 });
  await page.waitForTimeout(8000);
  const before = (await page.locator('body').innerText()).replace(/\s+/g,' ');
  console.log('before:', before.slice(0, 400));
  const clicked = await page.evaluate(() => {
    const el = Array.from(document.querySelectorAll('*')).filter(e => e.children.length===0 && (e.textContent||'').trim()==='OPPO').pop();
    if (el) { el.click(); return true; } return false;
  });
  console.log('clicked OPPO:', clicked);
  await page.waitForTimeout(4000);
  const after = (await page.locator('body').innerText()).replace(/\s+/g,' ');
  console.log('after:', after.slice(0, 500));
  console.log('has Find:', after.includes('Find'));
  await browser.close();
})();
