const { chromium } = require('playwright');
(async () => {
  const browser = await chromium.launch({ headless: true, executablePath: process.env.PW_EXECUTABLE, args: ['--no-sandbox'] });
  const page = await (await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'zh-CN' })).newPage();
  const caps = [];
  page.on('request', r => { if (/getDeviceV5|ccps|price|material/i.test(r.url())) caps.push({ u: r.url().slice(0,160), b: (r.postData()||'').slice(0,300) }); });
  page.on('response', async r => { if (/getDeviceV5/.test(r.url())) { try { caps.push({ resp: (await r.text()).slice(0,400) }); } catch(_){} } });
  await page.goto('https://www.honor.com/cn/support/sparepart-price/', { waitUntil: 'domcontentloaded', timeout: 45000 });
  await page.waitForTimeout(8000);
  await page.getByText('按设备序列号查询', { exact: true }).first().click({ timeout: 6000 }).catch(()=>{});
  await page.waitForTimeout(1500);
  await page.locator('input[placeholder="输入设备序列号"]').first().fill('ANBX026911001926').catch(()=>{});
  await page.getByText('确认', { exact: true }).first().click({ force: true, timeout: 6000 }).catch(()=>{});
  await page.waitForTimeout(9000);
  console.log(JSON.stringify(caps, null, 1).slice(0, 2000));
  await browser.close();
})();
