const { chromium } = require('playwright');
(async () => {
  const browser = await chromium.launch({ headless: true, executablePath: process.env.PW_EXECUTABLE, args: ['--no-sandbox'] });
  const page = await (await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'zh-CN' })).newPage();
  const hits = [];
  page.on('request', r => { if (['xhr','fetch'].includes(r.resourceType())) hits.push(r.method()+' '+r.url().slice(0,200)); });
  await page.goto('https://www.honor.com/cn/support/sparepart-price/', { waitUntil: 'domcontentloaded', timeout: 45000 });
  await page.waitForTimeout(8000);
  const clicked = await page.evaluate(() => {
    const els = Array.from(document.querySelectorAll('*')).filter(e => e.children.length===0 && (e.textContent||'').trim()==='笔记本');
    const el = els[els.length-1];
    if (el) { el.click(); return { cls: el.className, tag: el.tagName }; }
    return null;
  });
  console.log('clicked', JSON.stringify(clicked));
  await page.waitForTimeout(4000);
  const body = (await page.locator('body').innerText()).replace(/\s+/g,' ');
  console.log('body:', body.slice(0, 500));
  console.log('xhr:', hits.filter(u => /ccpcmd|cspm|query/i.test(u)).slice(-6).join('\n'));
  await browser.close();
})();
