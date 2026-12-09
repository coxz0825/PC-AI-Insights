const { chromium } = require('playwright');
(async () => {
  const browser = await chromium.launch({ headless: true, executablePath: process.env.PW_EXECUTABLE });
  const page = await (await browser.newContext({ viewport: { width: 1400, height: 900 } })).newPage();
  await page.addInitScript(() => { localStorage.setItem('pc_ai_session_1_676319801033_web_fe725fd11529ebef886718', JSON.stringify({ role: 'admin', name: 'perf' })); });
  const t0 = Date.now();
  await page.goto('https://pc-ai-insights.vercel.app/index.html', { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.locator('button', { hasText: '平板PC部件价格监控' }).first().click({ timeout: 40000 });
  await page.locator('button', { hasText: '全量价格总表' }).first().click({ timeout: 15000 }).catch(()=>{});
  for (let i = 0; i < 30; i++) {
    await page.waitForTimeout(1000);
    const body = await page.locator('body').innerText().catch(()=> '');
    const m = body.match(/共 ([\d,]+) 条/);
    if (m) { console.log('first rows', m[1], 'at', Date.now()-t0, 'ms'); break; }
  }
  await page.waitForTimeout(12000);
  const body2 = await page.locator('body').innerText().catch(()=> '');
  const m2 = body2.match(/共 ([\d,]+) 条/);
  console.log('after 12s rows:', m2 && m2[1], 'total ms', Date.now()-t0);
  await browser.close();
})();
