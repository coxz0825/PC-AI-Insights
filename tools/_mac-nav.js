const { chromium } = require('playwright');
(async () => {
  const browser = await chromium.launch({ headless: true, executablePath: process.env.PW_EXECUTABLE, args: ['--no-sandbox'] });
  const page = await (await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'zh-CN' })).newPage();
  const tags = new Set();
  page.on('request', r => { const m = r.url().match(/parent_tag_id=([^&]+)/); if (m) tags.add(decodeURIComponent(m[1])); });
  await page.goto('https://support.apple.com/zh-cn/mac/repair', { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForTimeout(7000);
  const links = await page.evaluate(() => Array.from(document.querySelectorAll('a')).filter(a => /Mac|mac/i.test((a.innerText||'') + ' ' + (a.getAttribute('href')||''))).slice(0, 25).map(a => ({ t: (a.innerText||'').trim().replace(/\s+/g,' ').slice(0,40), h: a.getAttribute('href') })));
  console.log(JSON.stringify(links, null, 1));
  // 点“Mac 笔记本电脑”
  const laptop = page.locator('text=Mac 笔记本电脑').first();
  if (await laptop.count()) { await laptop.click({ timeout: 5000 }).catch(e=>console.log('click err', e.message)); await page.waitForTimeout(6000); }
  console.log('url now:', page.url(), '| tags:', [...tags].join(', '));
  const body = (await page.locator('body').innerText()).replace(/\s+/g,' ').slice(0, 300);
  console.log('body:', body);
  await browser.close();
})();
