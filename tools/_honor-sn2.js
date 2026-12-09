const { chromium } = require('playwright');
(async () => {
  const browser = await chromium.launch({ headless: true, executablePath: process.env.PW_EXECUTABLE, args: ['--no-sandbox'] });
  const page = await (await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'zh-CN' })).newPage();
  await page.goto('https://www.honor.com/cn/support/sparepart-price/', { waitUntil: 'domcontentloaded', timeout: 45000 });
  await page.waitForTimeout(9000);
  const info = await page.evaluate(() => {
    const t = document.body.innerText.replace(/\s+/g,' ');
    const i = t.indexOf('序列号');
    const links = Array.from(document.querySelectorAll('a')).map(a => (a.innerText||'').trim()+' '+(a.getAttribute('href')||'')).filter(x => /序列号|SN|备件|价格/.test(x)).slice(0,8);
    return { around: t.slice(Math.max(0,i-200), i+300), links };
  });
  console.log(info.around);
  console.log('links:', JSON.stringify(info.links));
  await browser.close();
})();
