const { chromium } = require('playwright');
const { createServer } = require('./dev-server');
(async () => {
  const server = createServer(process.cwd()).listen(0, '127.0.0.1');
  await new Promise(r => server.on('listening', r));
  const browser = await chromium.launch({ headless: true, executablePath: process.env.PW_EXECUTABLE });
  const page = await (await browser.newContext({ viewport: { width: 1500, height: 950 } })).newPage();
  await page.addInitScript(() => { localStorage.setItem('pc_ai_session_1_676319801033_web_fe725fd11529ebef886718', JSON.stringify({ role: 'admin', name: '验收' })); });
  await page.goto(`http://127.0.0.1:${server.address().port}/index.html`, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(22000);
  await page.locator('button', { hasText: '平板PC部件价格监控' }).first().click();
  await page.waitForTimeout(3000);
  await page.locator('button', { hasText: '全量价格总表' }).first().click();
  await page.waitForTimeout(2500);
  const body = (await page.locator('body').innerText()).replace(/\s+/g,' ');
  const m = body.match(/遗留待补齐\s*\((\d+)\)/);
  console.log('gap counter:', m ? m[1] : 'not found');
  const rows = await page.locator('table tbody tr').count();
  console.log('table rows:', rows);
  console.log('has 待抓取:', body.includes('待抓取'));
  await page.screenshot({ path: 'test-artifacts/_gaps.png' });
  await browser.close(); server.close();
})();

