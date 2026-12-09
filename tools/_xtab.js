const { chromium } = require('playwright');
(async () => {
  const browser = await chromium.launch({ headless: true, executablePath: process.env.PW_EXECUTABLE, args: ['--no-sandbox'] });
  const page = await (await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'zh-CN' })).newPage();
  await page.goto('https://www.mi.com/service/materialprice', { waitUntil: 'domcontentloaded', timeout: 45000 });
  await page.waitForTimeout(7000);
  const info = await page.evaluate(() => {
    const out = [];
    for (const txt of ['电脑办公','平板','小米手机']) {
      const els = Array.from(document.querySelectorAll('*')).filter(e => (e.textContent||'').trim() === txt);
      out.push({ txt, count: els.length, samples: els.slice(0,4).map(e => ({ tag: e.tagName, cls: (e.className||'').toString().slice(0,50), parent: e.parentElement ? e.parentElement.className.toString().slice(0,40) : '' })) });
    }
    return out;
  });
  console.log(JSON.stringify(info, null, 1));
  await browser.close();
})();
