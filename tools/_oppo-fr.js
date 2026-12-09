const { chromium } = require('playwright');
(async () => {
  const browser = await chromium.launch({ headless: true, executablePath: process.env.PW_EXECUTABLE, args: ['--no-sandbox'] });
  const page = await (await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'fr-FR' })).newPage();
  const caps = [];
  page.on('request', r => { if (['xhr','fetch'].includes(r.resourceType()) && /oppo|sow-cms/i.test(r.url())) caps.push({ m: r.method(), u: r.url().slice(0,170), b: (r.postData()||'').slice(0,160) }); });
  const resp = await page.goto('https://support.oppo.com/fr/spare-parts-price/', { waitUntil: 'domcontentloaded', timeout: 45000 });
  await page.waitForTimeout(8000);
  const body = (await page.locator('body').innerText()).replace(/\s+/g,' ');
  console.log('status', resp && resp.status(), '| title', (await page.title()).slice(0,50));
  console.log('body:', body.slice(0, 260));
  console.log('caps:', JSON.stringify(caps.slice(-6), null, 1).slice(0, 900));
  await browser.close();
})();
