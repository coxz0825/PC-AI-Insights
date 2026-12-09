// 小米官网「物料价格查询」DOM 抓取（无 JSON 接口，走页面渲染结果）
// 用法：node tools/scrape-xiaomi.js [数量=20] [品类=电脑办公] [起始序号=0] [--write]
const fs = require('fs');
const normModelName = (s) => String(s || '').replace(/\u00a0/g, ' ').replace(/[\u200b-\u200d\uFEFF]/g, '').replace(/\s+/g, ' ').trim();
const { logOp } = require('./oplog');
const path = require('path');

const LIMIT = Number(process.argv[2]) || 20;
const TAB = process.argv[3] || '电脑办公';
const START = Number(process.argv[4]) || 0;
const WRITE = process.argv.includes('--write');
const DB = process.env.FIREBASE_DB_URL || 'https://pc-ai-insights-default-rtdb.asia-southeast1.firebasedatabase.app';
const APP_ID = process.env.SAFE_APP_ID || '1_676319801033_web_fe725fd11529ebef886718';
const PAGE = 'https://www.mi.com/service/materialprice';
const today = new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10);
const FLUSH_EVERY = 15;

const PART_MAP = [
  [/显示屏|屏幕/, '屏幕总成'],
  [/电池盖|后盖|外壳/, '后盖/外壳'],
  [/主板/, '主板'],
  [/电池/, '电池'],
  [/摄像头/, '摄像头'],
  [/扬声器|听筒|麦克风/, '扬声器/麦克风'],
  [/键盘/, '键盘/C壳'],
  [/风扇|散热/, '风扇/散热模组'],
  [/充电|尾插|副板/, '充电口/小板']
];
const mapPart = (name) => {
  for (const [re, part] of PART_MAP) if (re.test(name)) return part;
  return name.slice(0, 24);
};

async function readState() {
  const url = `${DB}/artifacts/${APP_ID}/priceMonitor.json`;
  for (let i = 0; i < 4; i++) {
    try { const r = await fetch(url); return { state: await r.json(), url }; } catch (_) { await new Promise(r => setTimeout(r, 4000)); }
  }
  throw new Error('读取云端失败');
}

async function flush(rows, url, state, counters) {
  if (!rows.length) return;
  const map = state.calibratedMap || {};
  const models = Array.isArray(state.customModels) ? state.customModels : [];
  for (const r of rows) {
    const category = /平板|Pad/i.test(r.model) ? '平板' : '笔记本';
    const key = `小米__${r.model}__中国__${r.part}`.replace(/[.#$\[\]/]/g, '_');
    const prev = map[key];
    const anchors = Array.isArray(prev?.historyAnchors) ? [...prev.historyAnchors] : (Array.isArray(prev?.h) ? prev.h.map(pair => ({ date: pair[0], priceCny: pair[1] })) : []);
    if (!prev || Number(prev.priceCny) !== r.price) {
      anchors.push({ date: today, quarter: '2026Q4', priceCny: r.price, origPrice: r.price, currency: 'CNY', note: prev ? `价格变动 (${prev.priceCny} -> ${r.price})` : '小米官网物料价首次归档' });
      counters.changed++;
    }
    map[key] = {
      category, model: r.model, part: r.part, rawPartName: r.rawPart,
      priceCny: r.price, origPrice: r.price, currency: 'CNY', taxIncluded: true,
      laborFee: r.labor, doorFee: null, sourceUrl: PAGE,
      note: `小米官网物料价（${r.rawPart}）`, lastCheckedAt: today,
      h: (anchors.length > 12 ? [anchors[0], ...anchors.slice(-11)] : anchors).map(a => [a.date, a.priceCny])
    };
    const m = models.find(x => x.brand === '小米' && x.name === r.model);
    if (m) { if (!Array.isArray(m.parts)) m.parts = []; if (!m.parts.includes(r.part)) m.parts.push(r.part); }
    else models.push({ id: `mi_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`, brand: '小米', category, name: r.model, availableCountries: ['中国'], parts: [r.part], source: 'official-dom', isOffline: false });
  }
  state.calibratedMap = map;
  state.customModels = models;
  state.lastSyncAt = Date.now();
  for (let i = 0; i < 4; i++) {
    try {
      const put = await fetch(url, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(state) });
      if (!put.ok) throw new Error(`HTTP ${put.status}`);
      console.log(`  [落盘] +${rows.length} 条（累计变动 ${counters.changed}）`);
      logOp('price_write', '小米 写入 ' + rows.length + ' 条，变动 ' + counters.changed);
      return;
    } catch (e) { console.log(`  写入重试 ${i + 1}: ${e.message}`); await new Promise(r => setTimeout(r, 5000)); }
  }
  throw new Error('写入云端失败');
}

async function main() {
  const { chromium } = require('playwright');
  const browser = await chromium.launch({ headless: true, executablePath: process.env.PW_EXECUTABLE || undefined, args: ['--no-sandbox'] });
  const page = await (await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'zh-CN' })).newPage();

  const gotoList = async () => {
    await page.goto(PAGE, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForTimeout(5000);
    await page.locator('li.nav-item', { hasText: TAB }).first().click({ timeout: 5000 }).catch(() => {});
    await page.waitForTimeout(2500);
  };
  const collectNames = async () => page.evaluate(() => {
    const set = new Set();
    document.querySelectorAll('li,a,div,span').forEach(el => {
      const t = (el.innerText || '').trim();
      if (!t || t.length > 60) return;
      if (!/\d+GB/.test(t)) return;
      if (/^Xiaomi|^Redmi|^小米/.test(t)) set.add(t);
    });
    return Array.from(set);
  });

  await gotoList();
  const allNames = await collectNames();
  const names = allNames.slice(START, START + LIMIT);
  console.log(`候选 ${allNames.length} 个，本条抓取第 ${START + 1}-${START + names.length} 个`);

  let state = null, url = null;
  if (WRITE) ({ state, url } = await readState());
  const counters = { changed: 0 };
  const allRows = [];
  let pending = [];

  for (const name of names) {
    let rows = [];
    for (let attempt = 0; attempt < 2 && rows.length === 0; attempt++) {
      if (attempt) { await gotoList(); }
      const item = page.locator(`text=${name}`).first();
      if (!(await item.count())) { if (attempt) break; await gotoList(); continue; }
      await item.click({ timeout: 5000 }).catch(() => {});
      await page.waitForTimeout(2200);
      const text = (await page.locator('body').innerText()).replace(/\u00a0/g, ' ');
      const seg = text.split('备件名称')[1] || '';
      const body = seg.split('申请售后服务')[0];
      for (const line of body.split(/\r?\n/)) {
        const m = line.trim().match(/^(.{2,30}?)\s+(\d{1,6})\s+(\d{1,6})$/);
        if (!m) continue;
        const price = Number(m[2]);
        if (!price) continue;
        rows.push({ model: name, part: mapPart(m[1].trim()), rawPart: m[1].trim(), price, labor: Number(m[3]) || null });
      }
      if (!rows.length) {
        // 返回列表再试
        await page.locator('text=重新选择产品').first().click({ timeout: 4000 }).catch(() => {});
        await page.waitForTimeout(1200);
      }
    }
    console.log(`  ${name} -> ${rows.length} 条`);
    if (rows.length) {
      allRows.push(...rows);
      pending.push(...rows);
      if (WRITE && pending.length >= FLUSH_EVERY * 8) { await flush(pending, url, state, counters); pending = []; }
    }
    await page.locator('text=重新选择产品').first().click({ timeout: 4000 }).catch(() => {});
    await page.waitForTimeout(1200);
  }

  await browser.close();
  console.log(`\n共解析 ${allRows.length} 条`);

  const out = path.join(__dirname, '..', 'test-artifacts', `xiaomi-rows-${Date.now()}.json`);
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, JSON.stringify(allRows, null, 1), 'utf8');
  console.log('明细：' + path.relative(path.join(__dirname, '..'), out));

  if (!WRITE) { console.log('演练模式（加 --write 写入云端）'); return; }
  await flush(pending, url, state, counters);
  console.log(`✅ 已写入云端：变动 ${counters.changed} 条，机型 ${(state.customModels || []).filter(m => m.brand === '小米').length} 个`);
}

main().catch(e => { console.error('❌', e.message); process.exit(1); });
