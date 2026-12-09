const { chromium } = require('playwright');
(async () => {
  const browser = await chromium.launch({ headless: true, executablePath: process.env.PW_EXECUTABLE, args: ['--no-sandbox'] });
  const page = await (await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'zh-CN' })).newPage();
  const hits = [];
  page.on('request', r => { if (['xhr','fetch'].includes(r.resourceType())) hits.push(r.method()+' '+r.url().slice(0,200)); });
  await page.goto('https://www.honor.com/cn/support/sparepart-price/', { waitUntil: 'domcontentloaded', timeout: 45000 });
  await page.waitForTimeout(9000);
  const inputs = await page.evaluate(() => Array.from(document.querySelectorAll('input')).map(i => ({ ph: i.placeholder, type: i.type, id: i.id, cls: i.className })));
  console.log('inputs:', JSON.stringify(inputs).slice(0, 500));
  const sn = 'ANBX026911001926';
  const filled = await page.evaluate((v) => {
    const inp = Array.from(document.querySelectorAll('input')).find(i => /序列号|SN|设备/i.test(i.placeholder || '') || i.type === 'text');
    if (!inp) return false;
    inp.focus(); inp.value = v; inp.dispatchEvent(new Event('input', { bubbles: true })); return true;
  }, sn);
  console.log('filled:', filled);
  await page.waitForTimeout(1000);
  const btn = await page.evaluate(() => { const b = Array.from(document.querySelectorAll('button,a,div,span')).filter(e => /查询|确定|搜索/.test((e.textContent||'').trim()) && e.children.length===0).pop(); if (b) { b.click(); return (b.textContent||'').trim(); } return null; });
  console.log('btn:', btn);
  await page.waitForTimeout(6000);
  console.log('xhr:', hits.filter(u => /honor|ccpcmd|cspm/i.test(u)).slice(-8).join('\n'));
  const txt = (await page.locator('body').innerText()).replace(/\s+/g,' ');
  console.log('¥:', txt.includes('¥'), '| tail:', txt.slice(0, 200));
  await browser.close();
})();
