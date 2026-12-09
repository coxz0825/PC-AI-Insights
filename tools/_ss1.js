const { chromium } = require('playwright');
(async () => {
  const browser = await chromium.launch({ headless: true, executablePath: process.env.PW_EXECUTABLE, args: ['--no-sandbox'] });
  const page = await (await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'zh-CN' })).newPage();
  const caps = [];
  page.on('request', r => { if (['xhr','fetch'].includes(r.resourceType())) caps.push(r.method()+' '+r.url().slice(0,140)); });
  const resp = await page.goto('https://support-cn.samsung.com/supportcn/support/material_price/index.aspx', { waitUntil: 'domcontentloaded', timeout: 60000 }).catch(e=>{ console.log('goto err', e.message.slice(0,60)); return null; });
  await page.waitForTimeout(6000);
  console.log('status', resp && resp.status(), '| title', (await page.title()).slice(0,50));
  const body = (await page.locator('body').innerText()).replace(/\s+/g,' ');
  console.log('body:', body.slice(0, 300));
  const inputs = await page.evaluate(() => Array.from(document.querySelectorAll('input,select')).map(i => i.tagName+' '+(i.id||i.name||'')+' '+(i.placeholder||'')).slice(0,10));
  console.log('inputs:', JSON.stringify(inputs));
  console.log('xhr:', caps.slice(0,6).join('\n'));
  await browser.close();
})();
