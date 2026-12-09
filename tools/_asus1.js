const { chromium } = require('playwright');
(async () => {
  const browser = await chromium.launch({ headless: true, executablePath: process.env.PW_EXECUTABLE, args: ['--no-sandbox'] });
  const page = await (await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'zh-CN' })).newPage();
  const hits = [];
  page.on('request', r => { if (['xhr','fetch'].includes(r.resourceType())) hits.push(r.method()+' '+r.url().slice(0,200)); });
  await page.goto('https://www.asus.com.cn/support/parts-quotation/', { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForTimeout(9000);
  // 同意 cookie
  await page.evaluate(() => { const b = Array.from(document.querySelectorAll('button,a')).find(e => /同意Cookie|同意/.test((e.textContent||'').trim())); if (b) b.click(); });
  await page.waitForTimeout(1500);
  const inputs = await page.evaluate(() => Array.from(document.querySelectorAll('input')).filter(i=>i.type!=='hidden').map(i => ({ ph: i.placeholder, cls: i.className.slice(0,40) })));
  console.log('inputs:', JSON.stringify(inputs).slice(0,400));
  const body = (await page.locator('body').innerText()).replace(/\s+/g,' ');
  console.log('body:', body.slice(0, 300));
  await browser.close();
})();
