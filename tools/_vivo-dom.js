const { chromium } = require('playwright');
(async () => {
  const browser = await chromium.launch({ headless: true, executablePath: process.env.PW_EXECUTABLE, args: ['--no-sandbox'] });
  const page = await (await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'zh-CN' })).newPage();
  await page.goto('https://www.vivo.com.cn/service/accessory', { waitUntil: 'domcontentloaded', timeout: 45000 });
  await page.waitForTimeout(7000);
  const info = await page.evaluate(() => {
    const pick = Array.from(document.querySelectorAll('*')).filter(el => /请选择|选择机型|选择产品/.test(el.textContent||'') && el.children.length < 5).slice(0,5).map(el => ({ tag: el.tagName, cls: el.className, t: (el.textContent||'').trim().slice(0,30) }));
    return pick;
  });
  console.log(JSON.stringify(info, null, 1));
  await browser.close();
})();
