const { chromium } = require('playwright');
(async () => {
  const browser = await chromium.launch({ headless: true, executablePath: process.env.PW_EXECUTABLE, args: ['--no-sandbox'] });
  const page = await (await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'en-US' })).newPage();
  const urls = [
    'https://www.mi.com/ae/service/spareparts',
    'https://www.mi.com/ae/service/materialprice',
    'https://www.mi.com/global/service/spareparts',
    'https://www.mi.com/in/service/spareparts'
  ];
  for (const u of urls) {
    const caps = [];
    page.removeAllListeners('response');
    page.on('response', async r => { if (/json/.test((r.headers()['content-type']||''))) { try { const t=await r.text(); if (/price|part|spare/i.test(t) && t.length>300) caps.push(r.url().slice(0,120)); } catch(_){} } });
    try { const resp = await page.goto(u, { waitUntil: 'domcontentloaded', timeout: 30000 }); await page.waitForTimeout(4000);
      const body=(await page.locator('body').innerText()).replace(/\s+/g,' ');
      console.log(u, '|', resp && resp.status(), '|', (await page.title()).slice(0,40), '| 价格:', /¥|€|\$|AED/.test(body), '| api:', caps.slice(0,2).join(','));
    } catch(e){ console.log(u,'ERR',e.message.slice(0,50)); }
  }
  await browser.close();
})();
