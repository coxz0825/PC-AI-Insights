// 数据体检：部件名、历史数组、价格、新鲜度、重复机型
// 用法：node tools/audit-data.js [--json]
const DB = process.env.FIREBASE_DB_URL || 'https://pc-ai-insights-default-rtdb.asia-southeast1.firebasedatabase.app';
const APP_ID = process.env.SAFE_APP_ID || '1_676319801033_web_fe725fd11529ebef886718';
const BASE = `${DB}/artifacts/${APP_ID}/priceMonitor`;
const BRANDS = ['华为', 'Apple', '小米', '联想', '荣耀', 'OPPO', 'vivo', '一加', 'realme', '华硕', '三星', '惠普', '戴尔', 'Google', 'AOC'];

const EXPECTED = new Set([
  '屏幕总成', '屏幕面板', '主板', '电池', '后盖/外壳', '后壳/D壳', '摄像头', '充电口/小板',
  '硬盘(SSD)', '硬盘(SSD/存储)', '内存', '扬声器/麦克风', '键盘/C壳', '风扇/散热模组', '散热模组',
  '电源适配器', '指纹识别模组', '前壳（不含显示屏）', '触控板', '接收器/线缆', '显卡', '其他损坏',
  '整机置换', '底座支架', '驱动主板', '定影组件', '进纸组件', '打印头', '硒鼓/墨盒', '配件本体换新'
]);

const sleep = (ms) => new Promise(r => setTimeout(r, ms));

async function fetchBrand(brand) {
  const q = '?orderBy=%22%24key%22&startAt=' + encodeURIComponent('"' + brand + '__"') + '&endAt=' + encodeURIComponent('"' + brand + '__\uf8ff"');
  for (let i = 0; i < 3; i++) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 30000);
    try {
      const r = await fetch(`${BASE}/calibratedMap.json${q}`, { signal: ctrl.signal });
      const t = await r.text();
      if (t.trim().startsWith('{') && !t.includes('"error"')) return JSON.parse(t) || {};
    } catch (_) { await sleep(2000); } finally { clearTimeout(timer); }
  }
  return null;
}

(async () => {
  const rows = [];
  let failedBrands = [];
  for (const b of BRANDS) {
    const part = await fetchBrand(b);
    if (!part) { failedBrands.push(b); continue; }
    for (const [k, v] of Object.entries(part)) rows.push({ key: k, row: v });
    await sleep(300);
  }

  const today = new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10);
  const issues = [];
  let active = 0, hidden = 0, noH = 0, badH = 0, unsorted = 0, zero = 0, stale = 0, unknownPart = 0;
  const partCount = {};
  const modelNames = new Map(); // norm -> Set(原始写法)
  for (const { key, row } of rows) {
    if (!row) continue;
    if (row.priceStatus && row.priceStatus !== 'active') { hidden++; continue; }
    active++;
    if (!Array.isArray(row.h) && !Array.isArray(row.historyAnchors)) noH++;
    else {
      if (row.h.some(p => !Array.isArray(p) || !isFinite(Number(p[1])))) badH++;
      const ds = row.h.map(p => String(p[0]));
      if (ds.some((d, i) => i > 0 && ds[i - 1] > d)) unsorted++;
    }
    if (!Number(row.priceCny)) zero++;
    const d = row.lastCheckedAt || '';
    if (d && d < today.slice(0, 8) + '01') stale++;
    const part = key.split('__').slice(3).join('__');
    partCount[part] = (partCount[part] || 0) + 1;
    if (part && !EXPECTED.has(part) && !part.startsWith('AppleCare+·')) unknownPart++;
    const model = key.split('__')[1];
    const norm = model.toLowerCase().replace(/\s+/g, ' ');
    if (!modelNames.has(norm)) modelNames.set(norm, new Set());
    modelNames.get(norm).add(model);
  }

  const dupGroups = [...modelNames.entries()].filter(([, set]) => set.size > 1);
  const dupModels = dupGroups.length;

  if (noH || badH || unsorted) issues.push(`历史数组异常：缺 h ${noH}，坏数据 ${badH}，乱序 ${unsorted}`);
  if (zero) issues.push(`零/空价格：${zero} 行`);
  // 未登记部件名只作提示，不计为失败（厂商部件命名差异较大）


  // 官网价（售价区间数据源）体检
  let deviceCount = 0, deviceBad = 0, deviceStale = 0;
  try {
    const dp = await (await fetch(`${BASE}/devicePrices.json`)).json() || {};
    const entries = Object.entries(dp);
    deviceCount = entries.length;
    const month = new Date().toISOString().slice(0, 7);
    for (const [, v] of entries) {
      const p = Number(v && v.priceCny);
      if (!(p >= 300 && p <= 60000)) deviceBad++;
      if (v && v.checkedAt && !String(v.checkedAt).startsWith(month)) deviceStale++;
    }
  } catch (_) {}
  if (deviceBad) issues.push(`官网价异常：${deviceBad} 条（不在 300–60000）`);

  console.log(`体检范围：${rows.length} 行（active ${active}，历史/隐藏 ${hidden}），读取失败品牌 ${failedBrands.length ? failedBrands.join(',') : '无'}`);
  console.log(`历史数组：缺 ${noH} / 坏 ${badH} / 乱序 ${unsorted}`);
  console.log(`价格：零价 ${zero} 行；陈旧(<本月) ${stale} 行`);
  console.log(`未登记部件名 ${unknownPart} 行；近似重复机型组 ${dupModels}`);
  console.log(`官网价：${deviceCount} 台；异常 ${deviceBad}；超过一个月未更新 ${deviceStale}`);
  console.log(issues.length ? `⚠ ${issues.join('；')}` : '✅ 未发现结构性问题');

  if (process.argv.includes('--dups')) {
    dupGroups.slice(0, 30).forEach(([norm, set]) => console.log('DUP:', [...set].join('  ||  ')));
  }
  if (process.argv.includes('--json')) {
    console.log(JSON.stringify({ rows: rows.length, active, hidden, noH, badH, unsorted, zero, stale, unknownPart, dupModels, failedBrands, issues }));
  }
  process.exit(issues.length ? 2 : 0);
})();
