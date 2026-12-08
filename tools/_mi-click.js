const { chromium } = require('playwright');
(async () => {
  const browser = await chromium.launch({ headless: true, executablePath: process.env.PW_EXECUTABLE, args: ['--no-sandbox'] });
  const page = await (await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'zh-CN' })).newPage();
  await page.goto('https://www.mi.com/service/materialprice', { waitUntil: 'domcontentloaded', timeout: 60000 }).catch(()=>{});
  await page.waitForTimeout(8000);
  const item = page.locator('text=/Xiaomi 13 Pro 8GB内存 陶瓷黑 128GB/').first();
  console.log('found:', await item.count());
  await item.click({ timeout: 6000 }).catch(e=>console.log('click err', e.message));
  await page.waitForTimeout(6000);
  const txt = (await page.locator('body').innerText()).replace(/\s+/g,' ');
  const idx = txt.indexOf('¥');
  console.log('has ¥:', idx >= 0);
  console.log(txt.slice(Math.max(0, idx-300), idx+500));
  await page.screenshot({ path: 'test-artifacts/_mi-detail.png' });
  await browser.close();
})();
