const { chromium } = require('playwright');
(async () => {
  const browser = await chromium.launch({ headless: true, executablePath: process.env.PW_EXECUTABLE, args: ['--no-sandbox'] });
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'zh-CN' });
  for (const path of ['/zh-cn/mac-desktops/repair', '/zh-cn/displays/repair']) {
    const page = await ctx.newPage();
    const tags = new Set();
    page.on('request', r => { const m = r.url().match(/parent_tag_id=([^&]+)/); if (m) tags.add(decodeURIComponent(m[1])); });
    await page.goto('https://support.apple.com' + path, { waitUntil: 'domcontentloaded', timeout: 60000 }).catch(()=>{});
    await page.waitForTimeout(8000);
    console.log(path, '|', (await page.title()).slice(0,40), '| tags:', [...tags].join(', '));
    await page.close();
  }
  await browser.close();
})();
