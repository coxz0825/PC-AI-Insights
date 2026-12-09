const { chromium } = require('playwright');
(async () => {
  const browser = await chromium.launch({ headless: true, executablePath: process.env.PW_EXECUTABLE, args: ['--no-sandbox'] });
  const page = await (await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'en-GB' })).newPage();
  const caps = [];
  page.on('request', r => { if (['xhr','fetch'].includes(r.resourceType()) && /samsung/i.test(r.url()) && /price|repair|part/i.test(r.url())) caps.push(r.url().slice(0,150)); });
  for (const u of ['https://www.samsung.com/uk/support/repair/','https://www.samsung.com/uk/support/repair/prices/']) {
    try { const resp=await page.goto(u,{waitUntil:'domcontentloaded',timeout:35000}); await page.waitForTimeout(6000);
      const b=(await page.locator('body').innerText()).replace(/\s+/g,' ');
      console.log(u,'|',resp&&resp.status(),'|',(await page.title()).slice(0,40),'| hasPrice',/£/.test(b),'| len',b.length);
    } catch(e){ console.log(u,'ERR',e.message.slice(0,40)); }
  }
  console.log('caps', caps.slice(-5).join('\n'));
  await browser.close();
})();
