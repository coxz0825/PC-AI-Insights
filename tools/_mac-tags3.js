const { chromium } = require('playwright');
(async () => {
  const browser = await chromium.launch({ headless: true, executablePath: process.env.PW_EXECUTABLE, args: ['--no-sandbox'] });
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'zh-CN' });
  for (const path of ['/zh-cn/mac-desktops/repair', '/zh-cn/displays/repair']) {
    const page = await ctx.newPage();
    const seen = [];
    page.on('response', res => { if (res.url().includes('pricing-estimate')) seen.push({ u: res.url(), s: res.status() }); });
    await page.goto('https://support.apple.com' + path, { waitUntil: 'domcontentloaded', timeout: 60000 }).catch(()=>{});
    await page.waitForTimeout(9000);
    // 点第一个设备大类
    const first = page.locator('text=/iMac|Mac mini|Studio Display|Pro Display/').first();
    if (await first.count()) { await first.click({ timeout: 4000 }).catch(()=>{}); await page.waitForTimeout(4000); }
    console.log(path, JSON.stringify(seen, null, 1));
    await page.close();
  }
  await browser.close();
})();
