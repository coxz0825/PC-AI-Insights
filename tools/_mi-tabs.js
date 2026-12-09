const { chromium } = require('playwright');
(async () => {
  const browser = await chromium.launch({ headless: true, executablePath: process.env.PW_EXECUTABLE, args: ['--no-sandbox'] });
  const page = await (await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'zh-CN' })).newPage();
  await page.goto('https://www.mi.com/service/materialprice', { waitUntil: 'domcontentloaded', timeout: 45000 });
  await page.waitForTimeout(7000);
  const tabs = await page.evaluate(() => Array.from(document.querySelectorAll('a,li,div,span')).filter(e => e.children.length===0 && (e.textContent||'').trim().length<=8 && /手机|电视|电脑|平板|显示器|家电|穿戴|家居|办公/.test((e.textContent||'').trim())).map(e=>(e.textContent||'').trim()));
  console.log('tabs:', JSON.stringify([...new Set(tabs)].slice(0,20)));
  await browser.close();
})();
