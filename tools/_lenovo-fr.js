const { chromium } = require('playwright');
(async () => {
  const browser = await chromium.launch({ headless: true, executablePath: process.env.PW_EXECUTABLE, args: ['--no-sandbox'] });
  const page = await (await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'fr-FR' })).newPage();
  const urls = [
    'https://www.lenovo.com/fr/fr/laptops/',
    'https://support.lenovo.com/fr/fr/partslookup',
    'https://www.lenovo.com/fr/fr/support/parts/'
  ];
  for (const u of urls) {
    try { const resp = await page.goto(u, { waitUntil: 'domcontentloaded', timeout: 35000 }); await page.waitForTimeout(4000);
      const body=(await page.locator('body').innerText()).replace(/\s+/g,' ');
      console.log(u, '|', resp && resp.status(), '|', (await page.title()).slice(0,45), '| 有价格字样:', /€|prix|tarif/i.test(body), '| 长度', body.length);
    } catch(e){ console.log(u,'ERR',e.message.slice(0,60)); }
  }
  await browser.close();
})();
