const { chromium } = require('playwright');
(async () => {
  const browser = await chromium.launch({ headless: true, executablePath: process.env.PW_EXECUTABLE });
  const page = await (await browser.newContext({ viewport: { width: 1400, height: 900 } })).newPage();
  await page.addInitScript(() => { localStorage.setItem('pc_ai_session_1_676319801033_web_fe725fd11529ebef886718', JSON.stringify({ role: 'admin', name: 'perf' })); });
  const t0 = Date.now();
  await page.goto('https://pc-ai-insights.vercel.app/index.html', { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.locator('button', { hasText: '平板PC部件价格监控' }).first().click({ timeout: 40000 });
  await page.locator('button', { hasText: '全量价格总表' }).first().click({ timeout: 15000 }).catch(()=>{});
  let first=null, full=null;
  for (let i = 0; i < 60; i++) {
    await page.waitForTimeout(1000);
    const body = await page.locator('body').innerText().catch(()=> '');
    const m = body.match(/共 ([\d,]+) 条/);
    if (m && !first) { first = Date.now()-t0; console.log('first rows', m[1], 'at', first, 'ms'); }
    if (m && Number(m[1].replace(/,/g,'')) > 20000) { full = Date.now()-t0; console.log('>=20k rows at', full, 'ms'); break; }
  }
  if (!full) console.log('did not reach 20k in 60s');
  await browser.close();
})();
