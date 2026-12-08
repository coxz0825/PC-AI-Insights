const { chromium } = require('playwright');
(async () => {
  const browser = await chromium.launch({ headless: true, executablePath: process.env.PW_EXECUTABLE, args: ['--no-sandbox'] });
  const page = await (await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'zh-CN' })).newPage();
  const hosts = new Set(); const posts = [];
  page.on('request', r => { if (!['xhr','fetch'].includes(r.resourceType())) return; const u=new URL(r.url()); hosts.add(r.method()+' '+u.host); if (r.method()==='POST') posts.push(r.url().slice(0,120)+' | '+(r.postData()||'').slice(0,120)); });
  await page.goto('https://www.vivo.com.cn/service/accessory', { waitUntil: 'domcontentloaded', timeout: 45000 });
  await page.waitForTimeout(6000);
  const js = (t) => page.evaluate((x) => { const el = Array.from(document.querySelectorAll('*')).filter(e => e.children.length===0 && (e.textContent||'').trim()===x).pop(); if(el){el.click();return true;} return false; }, t);
  await page.locator('.select_phone_model').first().click({ timeout: 5000 }).catch(()=>{});
  await page.waitForTimeout(1200);
  await page.evaluate(() => { const li = Array.from(document.querySelectorAll('.spu-wrapper li')).find(x => (x.textContent||'').trim() === '平板/手表'); if (li) li.click(); });
  await page.waitForTimeout(1500);
  await page.evaluate(() => { const li = Array.from(document.querySelectorAll('.spu-wrapper li')).find(x => (x.textContent||'').trim() === 'vivo Pad5 Pro'); if (li) li.click(); });
  await page.waitForTimeout(2500);
  await js('8GB+128GB'); await page.waitForTimeout(1500); await js('春潮蓝'); await page.waitForTimeout(3000);
  // 找“查询”按钮
  const btn = await page.evaluate(() => Array.from(document.querySelectorAll('button,a,div,span')).filter(e => /查询|确定|查看/.test((e.textContent||'').trim()) && e.children.length===0).slice(0,5).map(e=>(e.textContent||'').trim()));
  console.log('buttons:', JSON.stringify(btn));
  console.log('hosts:', [...hosts].join(' | '));
  console.log('posts:', posts.slice(0,8).join('\n'));
  await browser.close();
})();
