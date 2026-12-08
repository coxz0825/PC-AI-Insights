const { chromium } = require('playwright');
(async () => {
  const browser = await chromium.launch({ headless: true, executablePath: process.env.PW_EXECUTABLE, args: ['--no-sandbox'] });
  const page = await (await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'zh-CN' })).newPage();
  await page.goto('https://www.vivo.com.cn/service/accessory', { waitUntil: 'domcontentloaded', timeout: 45000 });
  await page.waitForTimeout(5000);
  await page.locator('.select_phone_model').first().click({ timeout: 5000 }).catch(()=>{});
  await page.waitForTimeout(1200);
  await page.locator('.spu-wrapper li', { hasText: '平板/手表' }).first().click({ timeout: 5000 }).catch(e=>console.log('series click err', e.message));
  await page.waitForTimeout(2000);
  const models = await page.evaluate(() => Array.from(document.querySelectorAll('.spu-wrapper li')).map(li => (li.textContent||'').trim()).filter(t => /Pad|平板/i.test(t)).slice(0,8));
  console.log('pad models:', JSON.stringify(models));
  if (models.length) {
    await page.locator('.spu-wrapper li', { hasText: models[0] }).first().click({ timeout: 5000 }).catch(()=>{});
    await page.waitForTimeout(4000);
    const txt = (await page.locator('body').innerText()).replace(/\s+/g,' ');
    const i = txt.indexOf('¥');
    console.log('¥:', i>=0);
    if (i>=0) console.log(txt.slice(Math.max(0,i-300), i+500));
  }
  await browser.close();
})();
