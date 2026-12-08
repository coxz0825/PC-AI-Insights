const { chromium } = require('playwright');
(async () => {
  const browser = await chromium.launch({ headless: true, executablePath: process.env.PW_EXECUTABLE, args: ['--no-sandbox'] });
  const page = await (await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'zh-CN' })).newPage();
  const hits = [];
  page.on('request', r => { if (/cspm|price|material|commodity/i.test(r.url())) hits.push(r.method()+' '+r.url().slice(0,200)); });
  await page.goto('https://www.honor.com/cn/support/sparepart-price/', { waitUntil: 'domcontentloaded', timeout: 45000 });
  await page.waitForTimeout(8000);
  const click = (t) => page.evaluate((x) => { const el = Array.from(document.querySelectorAll('*')).filter(e => e.children.length===0 && (e.textContent||'').trim()===x).pop(); if(el){el.click();return true;} return false; }, t);
  console.log('笔记本:', await click('笔记本'));
  await page.waitForTimeout(3000);
  const txt1 = (await page.locator('body').innerText()).replace(/\s+/g,' ');
  console.log('after 笔记本:', txt1.slice(0, 300));
  const series = await page.evaluate(() => Array.from(document.querySelectorAll('*')).filter(e => e.children.length===0 && /MagicBook|笔记本/.test(e.textContent||'')).slice(0,6).map(e=>(e.textContent||'').trim()));
  console.log('series:', JSON.stringify(series));
  if (series.length) { console.log('click series:', await click(series[0])); await page.waitForTimeout(3000); }
  const models = await page.evaluate(() => Array.from(document.querySelectorAll('*')).filter(e => e.children.length===0 && /MagicBook/.test(e.textContent||'')).slice(0,6).map(e=>(e.textContent||'').trim()));
  console.log('models:', JSON.stringify(models));
  if (models.length) { console.log('click model:', await click(models[0])); await page.waitForTimeout(4000); }
  console.log('xhr:', hits.slice(-6).join('\n'));
  const txt2 = (await page.locator('body').innerText()).replace(/\s+/g,' ');
  const i = txt2.indexOf('¥');
  console.log('¥:', i>=0);
  if (i>=0) console.log(txt2.slice(Math.max(0,i-200), i+300));
  await browser.close();
})();
