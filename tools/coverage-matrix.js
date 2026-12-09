// 覆盖率矩阵：品牌 × 国家 的价格键数量（基于 shallow keys，单请求）
// 用法：node tools/coverage-matrix.js [--json]
const DB = process.env.FIREBASE_DB_URL || 'https://pc-ai-insights-default-rtdb.asia-southeast1.firebasedatabase.app';
const APP_ID = process.env.SAFE_APP_ID || '1_676319801033_web_fe725fd11529ebef886718';
const COUNTRIES = ['中国', '阿联酋', '沙特', '法国', '菲律宾', '德国', '日本', '墨西哥', '哥伦比亚', '意大利', '西班牙', '马来西亚', '土耳其', '俄罗斯'];
const URL_ = `${DB}/artifacts/${APP_ID}/priceMonitor/calibratedMap.json?shallow=true`;

const sleep = (ms) => new Promise(r => setTimeout(r, ms));

(async () => {
  let keys = null;
  for (let i = 0; i < 4; i++) {
    try { keys = Object.keys(await (await fetch(URL_)).json() || {}); break; } catch (_) { await sleep(4000); }
  }
  if (!keys) { console.error('读取失败'); process.exit(2); }

  const matrix = {};
  for (const k of keys) {
    const p = k.split('__');
    if (p.length < 4) continue;
    matrix[p[0]] = matrix[p[0]] || { total: 0, countries: {} };
    matrix[p[0]].total++;
    matrix[p[0]].countries[p[2]] = (matrix[p[0]].countries[p[2]] || 0) + 1;
  }

  if (process.argv.includes('--json')) {
    console.log(JSON.stringify({ generatedAt: new Date().toISOString(), countries: COUNTRIES, matrix }));
    return;
  }

  const head = ['品牌'.padEnd(8), ...COUNTRIES.map(c => c.slice(0, 3).padStart(4))].join(' ');
  console.log(head);
  for (const [brand, v] of Object.entries(matrix).sort((a, b) => b[1].total - a[1].total)) {
    console.log([brand.padEnd(8), ...COUNTRIES.map(c => String(v.countries[c] || 0).padStart(4))].join(' '));
  }
  const covered = Object.values(matrix).filter(v => COUNTRIES.filter(c => v.countries[c]).length > 1).length;
  console.log(`\n品牌 ${Object.keys(matrix).length} 个，跨国覆盖（>1 国）${covered} 个，价格键 ${keys.length} 个`);
})();
