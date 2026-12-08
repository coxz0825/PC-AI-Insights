const { chromium } = require('playwright');
(async () => {
  const browser = await chromium.launch({ headless: true, executablePath: process.env.PW_EXECUTABLE, args: ['--no-sandbox'] });
  const page = await (await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'zh-CN' })).newPage();
  await page.goto('https://www.vivo.com.cn/service/accessory', { waitUntil: 'domcontentloaded', timeout: 45000 });
  await page.waitForTimeout(6000);
  await page.locator('.select_phone_model').first().click({ timeout: 5000 }).catch(e=>console.log('click err', e.message));
  await page.waitForTimeout(2000);
  const items = await page.evaluate(() => Array.from(document.querySelectorAll('.spu-wrapper li, .select_phone_model li, [class*=spu] li')).slice(0,10).map(el => (el.textContent||'').trim().slice(0,30)));
  console.log('items:', JSON.stringify(items));
  const all = await page.evaluate(() => Array.from(document.querySelectorAll('li')).filter(li => /X\d|S\d|Y\d|iQOO/.test(li.textContent||'')).slice(0,10).map(li => (li.textContent||'').trim().slice(0,25)));
  console.log('lis:', JSON.stringify(all));
  await browser.close();
})();
