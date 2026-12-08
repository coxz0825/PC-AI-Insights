const { chromium } = require('playwright');
(async () => {
  const browser = await chromium.launch({ headless: true, executablePath: process.env.PW_EXECUTABLE, args: ['--no-sandbox'] });
  const page = await (await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'zh-CN' })).newPage();
  const urls = [];
  page.on('request', r => { if (r.url().includes('pricing-estimate')) urls.push({ u: r.url(), h: r.headers() }); });
  await page.goto('https://support.apple.com/zh-cn/mac-laptops/repair', { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForTimeout(9000);
  console.log('count', urls.length);
  urls.slice(0,4).forEach(x => { console.log(x.u); console.log('  headers:', JSON.stringify(x.h).slice(0,300)); });
  await browser.close();
})();
