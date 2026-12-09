const { chromium } = require('playwright');
(async () => {
  const browser = await chromium.launch({ headless: true, executablePath: process.env.PW_EXECUTABLE, args: ['--no-sandbox'] });
  const page = await (await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'zh-CN' })).newPage();
  await page.goto('https://www.honor.com/cn/support/sparepart-price/', { waitUntil: 'domcontentloaded', timeout: 45000 });
  await page.waitForTimeout(8000);
  await page.getByText('按设备序列号查询', { exact: true }).first().click({ timeout: 6000 }).catch(()=>{});
  await page.waitForTimeout(1500);
  await page.locator('input[placeholder="输入设备序列号"]').first().fill('ANBX026911001926');
  await page.getByText('确认', { exact: true }).first().click({ force: true, timeout: 6000 }).catch(()=>{});
  await page.waitForTimeout(10000);
  const body = (await page.locator('body').innerText()).replace(/\s+/g,' ');
  console.log(body.slice(0, 1200));
  await page.screenshot({ path: 'test-artifacts/_honor-device.png' });
  await browser.close();
})();
