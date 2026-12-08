// 小米官网「物料价格查询」DOM 抓取（无 JSON 接口，走页面渲染结果）
// 用法：node tools/scrape-xiaomi.js [模型数=20] [--write]
const fs = require('fs');
const path = require('path');

const LIMIT = Number(process.argv[2]) || 20;
const TAB = process.argv[3] || '电脑办公';
const CATEGORY = /平板/.test(TAB) ? '平板' : '笔记本';
const WRITE = process.argv.includes('--write');
const DB = process.env.FIREBASE_DB_URL || 'https://pc-ai-insights-default-rtdb.asia-southeast1.firebasedatabase.app';
const APP_ID = process.env.SAFE_APP_ID || '1_676319801033_web_fe725fd11529ebef886718';
const PAGE = 'https://www.mi.com/service/materialprice';
const today = new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10);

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
function mapPart(name) {
  for (const [re, part] of PART_MAP) if (re.test(name)) return part;
  return name.slice(0, 24);
}

async function main() {
  let chromium;
  try { ({ chromium } = require('playwright')); } catch (_) {
    console.error('需要 playwright：npm i -D playwright && npx playwright install chromium');
    process.exit(2);
  }
  const browser = await chromium.launch({ headless: true, executablePath: process.env.PW_EXECUTABLE || undefined, args: ['--no-sandbox'] });
  const page = await (await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'zh-CN' })).newPage();
  await page.goto(PAGE, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForTimeout(6000);
  // 切到目标品类（手机/电脑办公/平板…）
  const tab = page.locator(`text=${TAB}`).first();
  if (await tab.count()) { await tab.click({ timeout: 5000 }).catch(()=>{}); await page.waitForTimeout(3500); }

  const names = await page.evaluate(() => {
    const set = new Set();
    document.querySelectorAll('li,a,div,span').forEach(el => {
      const t = (el.innerText || '').trim();
      if (!t || t.length > 60) return;
      if (!/\d+GB/.test(t)) return;
      if (/^Xiaomi|^Redmi|^小米/.test(t)) set.add(t);
    });
    return Array.from(set).slice(0, 200);
  });
  console.log(`找到候选机型 ${names.length} 个，取前 ${LIMIT} 个抓取`);

  const rows = [];
  for (const name of names.slice(0, LIMIT)) {
    // 每次回到列表后品类 tab 可能重置，重新点一次
    await page.locator(`text=${TAB}`).first().click({ timeout: 4000 }).catch(() => {});
    await page.waitForTimeout(1200);
    const item = page.locator(`text=${name}`).first();
    if (!(await item.count())) continue;
    await item.click({ timeout: 5000 }).catch(() => {});
    await page.waitForTimeout(2600);
    const text = (await page.locator('body').innerText()).replace(/\u00a0/g, ' ');
    const seg = text.split('备件名称')[1] || '';
    const body = seg.split('申请售后服务')[0];
    let count = 0;
    for (const line of body.split(/\r?\n/)) {
      const m = line.trim().match(/^(.{2,30}?)\s+(\d{1,6})\s+(\d{1,6})$/);
      if (!m) continue;
      const partName = m[1].trim();
      const price = Number(m[2]);
      const labor = Number(m[3]);
      if (!price) continue;
      rows.push({
        model: name,
        part: mapPart(partName),
        rawPart: partName,
        price,
        labor: labor || null
      });
      count++;
    }
    console.log(`  ${name} -> ${count} 条`);
    // 返回列表
    await page.locator('text=重新选择产品').first().click({ timeout: 4000 }).catch(() => {});
    await page.waitForTimeout(1500);
  }
  await browser.close();
  console.log(`\n共解析 ${rows.length} 条`);

  const out = path.join(__dirname, '..', 'test-artifacts', `xiaomi-rows-${Date.now()}.json`);
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, JSON.stringify(rows, null, 1), 'utf8');
  console.log('明细：' + path.relative(path.join(__dirname, '..'), out));

  if (!WRITE) { console.log('演练模式（加 --write 写入云端）'); return; }
  if (!rows.length) return;

  const url = `${DB}/artifacts/${APP_ID}/priceMonitor.json`;
  const res = await fetch(url);
  const state = await res.json();
  const map = state.calibratedMap || {};
  const models = Array.isArray(state.customModels) ? state.customModels : [];
  let changed = 0;
  for (const r of rows) {
    const key = `小米__${r.model}__中国__${r.part}`.replace(/[.#$\[\]/]/g, '_');
    const prev = map[key];
    const anchors = Array.isArray(prev?.historyAnchors) ? [...prev.historyAnchors] : [];
    if (!prev || Number(prev.priceCny) !== r.price) {
      anchors.push({ date: today, quarter: '2026Q4', priceCny: r.price, origPrice: r.price, currency: 'CNY', note: prev ? `价格变动 (${prev.priceCny} -> ${r.price})` : '小米官网物料价首次归档' });
      changed++;
    }
    map[key] = {
      category: CATEGORY, model: r.model, part: r.part, rawPartName: r.rawPart,
      priceCny: r.price, origPrice: r.price, currency: 'CNY', taxIncluded: true,
      laborFee: r.labor, doorFee: null, sourceUrl: PAGE,
      note: `小米官网物料价（${r.rawPart}）`, lastCheckedAt: today,
      historyAnchors: anchors.length > 12 ? [anchors[0], ...anchors.slice(-11)] : anchors
    };
    if (!models.some(m => m.brand === '小米' && m.name === r.model)) {
      models.push({ id: `mi_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`, brand: '小米', category: CATEGORY, name: r.model, availableCountries: ['中国'], parts: [], source: 'official-dom', isOffline: false });
    }
  }
  let ok = false;
  for (let i = 0; i < 4 && !ok; i++) {
    try {
      const put = await fetch(url, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...state, calibratedMap: map, customModels: models, lastSyncAt: Date.now() }) });
      if (!put.ok) throw new Error(`HTTP ${put.status}`);
      ok = true;
    } catch (e) { console.log(`写入重试 ${i + 1}: ${e.message}`); await new Promise(r => setTimeout(r, 5000)); }
  }
  if (!ok) throw new Error('写入云端失败');
  console.log(`✅ 已写入云端：变动 ${changed} 条，小米机型 ${models.filter(m => m.brand === '小米').length} 个`);
}

main().catch(e => { console.error('❌', e.message); process.exit(1); });
