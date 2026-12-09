const { chromium } = require('playwright');
(async () => {
  const browser = await chromium.launch({ headless: true, executablePath: process.env.PW_EXECUTABLE, args: ['--no-sandbox'] });
  const page = await (await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'fr-FR' })).newPage();
  const caps = [];
  page.on('request', r => { if (/honor|ccpcmd|selfservice/i.test(r.url()) && ['xhr','fetch'].includes(r.resourceType())) caps.push({ m: r.method(), u: r.url().slice(0,180), b: (r.postData()||'').slice(0,200) }); });
  const resp = await page.goto('https://www.honor.com/fr/support/sparepart-price/', { waitUntil: 'domcontentloaded', timeout: 45000 }).catch(()=>null);
  await page.waitForTimeout(9000);
  console.log('status', resp && resp.status(), '|', (await page.title()).slice(0,50));
  console.log('caps:', JSON.stringify(caps.filter(c=>/ccpcmd|spare|price/i.test(c.u)).slice(-6), null, 1).slice(0, 1200));
  await browser.close();
})();
