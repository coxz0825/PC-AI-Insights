const { chromium } = require('playwright');
(async () => {
  const browser = await chromium.launch({ headless: true, executablePath: process.env.PW_EXECUTABLE, args: ['--no-sandbox'] });
  const page = await (await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'zh-CN' })).newPage();
  await page.goto('https://www.mi.com/service/materialprice', { waitUntil: 'domcontentloaded', timeout: 60000 }).catch(()=>{});
  await page.waitForTimeout(9000);
  const txt = (await page.locator('body').innerText()).replace(/\s+/g,' ');
  console.log('body:', txt.slice(0, 500));
  const links = await page.evaluate(() => Array.from(document.querySelectorAll('a')).slice(0,20).map(a => ({t:(a.innerText||'').trim().slice(0,30), h:a.getAttribute('href')})));
  console.log('links:', JSON.stringify(links, null, 1).slice(0, 1200));
  console.log('has ¥:', txt.includes('¥'));
  await browser.close();
})();
