const { chromium } = require('playwright');
(async () => {
  const browser = await chromium.launch({ headless: true, executablePath: process.env.PW_EXECUTABLE, args: ['--no-sandbox'] });
  const page = await (await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'zh-CN' })).newPage();
  await page.goto('https://www.vivo.com.cn/service/accessory', { waitUntil: 'domcontentloaded', timeout: 45000 });
  await page.waitForTimeout(5000);
  await page.locator('.select_phone_model').first().click({ timeout: 5000 }).catch(()=>{});
  await page.waitForTimeout(1500);
  const series = await page.evaluate(() => Array.from(document.querySelectorAll('.spu-wrapper li')).map(li => (li.textContent||'').trim()));
  console.log('series:', JSON.stringify(series));
  await browser.close();
})();
