const { chromium } = require('playwright');
(async () => {
  const browser = await chromium.launch({ headless: true, executablePath: process.env.PW_EXECUTABLE, args: ['--no-sandbox'] });
  const page = await (await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'en-MY' })).newPage();
  const hits = [];
  page.on('response', async r => {
    const u = r.url();
    if (!/\.js(\?|$)/.test(u)) return;
    try {
      const t = await r.text();
      if (t.length < 2000) return;
      const m = t.match(/["'`](\/[a-zA-Z0-9_\/-]*(?:part|repair|spare|price)[a-zA-Z0-9_\/-]*)["'`]/gi);
      if (m) hits.push({ u: u.slice(0, 110), found: [...new Set(m.map(x => x.replace(/["'`]/g, '')))].slice(0, 5) });
    } catch (_) {}
  });
  await page.goto('https://www.vivo.com/my/support/spareManagement', { waitUntil: 'networkidle', timeout: 60000 }).catch(()=>{});
  await page.waitForTimeout(6000);
  hits.forEach(h => console.log(h.u, '=>', h.found.join(' | ')));
  console.log('total js with hits', hits.length);
  await browser.close();
})();
