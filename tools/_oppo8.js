const { chromium } = require('playwright');
(async () => {
  const browser = await chromium.launch({ headless: true, executablePath: process.env.PW_EXECUTABLE, args: ['--no-sandbox'] });
  const page = await (await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'zh-CN' })).newPage();
  await page.goto('https://support.oppo.com/cn/spare-parts-price/', { waitUntil: 'domcontentloaded', timeout: 45000 });
  await page.waitForTimeout(8000);
  const keys = await page.evaluate(() => Object.keys(window).filter(k => /INITIAL|__DATA|STATE|NUXT|__APP/i.test(k)).slice(0,10));
  console.log('globals:', JSON.stringify(keys));
  const size = await page.evaluate(() => {
    for (const k of Object.keys(window)) { if (/INITIAL|__DATA|STATE/i.test(k)) { try { return k + ':' + JSON.stringify(window[k]).length; } catch(e){} } }
    return 'none';
  });
  console.log('size:', size);
  await browser.close();
})();
