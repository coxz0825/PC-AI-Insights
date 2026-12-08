const { chromium } = require('playwright');
(async () => {
  const browser = await chromium.launch({ headless: true, executablePath: process.env.PW_EXECUTABLE, args: ['--no-sandbox'] });
  const page = await (await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'zh-CN' })).newPage();
  await page.goto('https://support.oppo.com/cn/spare-parts-price/', { waitUntil: 'domcontentloaded', timeout: 45000 });
  await page.waitForTimeout(8000);
  const jsClickText = (text) => page.evaluate((t) => {
    const el = Array.from(document.querySelectorAll('*')).filter(e => e.children.length===0 && (e.textContent||'').trim()===t).pop();
    if (el) { el.click(); return true; } return false;
  }, text);
  console.log('OPPO:', await jsClickText('OPPO'));
  await page.waitForTimeout(2500);
  console.log('Pad:', await jsClickText('Pad'));
  await page.waitForTimeout(2500);
  const models = await page.evaluate(() => Array.from(document.querySelectorAll('*')).filter(e => e.children.length===0 && /OPPO Pad/.test(e.textContent||'')).slice(0,8).map(e=>(e.textContent||'').trim()));
  console.log('models:', JSON.stringify(models));
  if (models.length) { console.log('clicked:', await jsClickText(models[0])); }
  await page.waitForTimeout(4500);
  const txt = (await page.locator('body').innerText()).replace(/\s+/g,' ');
  const i = txt.indexOf('¥');
  console.log('¥:', i>=0);
  if (i>=0) console.log(txt.slice(Math.max(0,i-300), i+500));
  await browser.close();
})();
