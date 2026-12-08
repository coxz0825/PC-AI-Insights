// 批量导入联想主机编号（SN）：校验有效性、反查机型，并写入 config/xhr_endpoints.json
// 用法：
//   node tools/import-lenovo-sns.js sns.txt            # 只校验，输出报告
//   node tools/import-lenovo-sns.js sns.txt --write    # 校验后写入 skuCatalog
const fs = require('fs');
const path = require('path');

const file = process.argv[2];
const WRITE = process.argv.includes('--write');
if (!file) {
  console.error('用法: node tools/import-lenovo-sns.js <sn列表文件> [--write]');
  process.exit(1);
}

const root = path.resolve(__dirname, '..');
const cfgPath = path.join(root, 'config', 'xhr_endpoints.json');
const CONCURRENCY = 4;
const HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
  'Accept': 'application/json, text/plain, */*',
  'Referer': 'https://newsupport.lenovo.com.cn/pricesearchpc-search.html'
};

// 把 OCR/表格里的脏值转成候选 SN：去连字符与空格；超长串尝试首/尾截取
function snCandidates(token) {
  const base = String(token).toUpperCase().replace(/[^A-Z0-9]/g, '');
  const out = [];
  const push = (s) => { if (s && s.length >= 6 && s.length <= 24 && !out.includes(s)) out.push(s); };
  push(base);
  if (base.length > 8) { push(base.slice(0, 8)); push(base.slice(-8)); }
  if (base.length > 10) { push(base.slice(0, 10)); push(base.slice(-10)); }
  return out;
}

function normalizeList(text) {
  const out = [];
  const seen = new Set();
  for (const rawLine of text.split(/\r?\n/)) {
    for (const token of rawLine.split(/[\/,，;；\s]+/)) {
      if (!token.trim()) continue;
      for (const sn of snCandidates(token.trim())) {
        if (seen.has(sn)) continue;
        seen.add(sn);
        out.push(sn);
      }
    }
  }
  return out;
}

async function fetchJson(url, timeoutMs = 20000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, { headers: HEADERS, signal: ctrl.signal });
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch (_) {}
    return { ok: res.ok, status: res.status, json, text };
  } finally {
    clearTimeout(timer);
  }
}

async function probe(sn) {
  const info = { sku: sn, model: '', category: '', parts: 0, ok: false, reason: '' };
  try {
    const drive = await fetchJson(`https://newsupport.lenovo.com.cn/api/drive/drive_query?searchKey=${encodeURIComponent(sn)}`);
    const d = drive.json && Array.isArray(drive.json.data) ? drive.json.data[0] : null;
    if (d) {
      info.model = d.codeName || d.nodeName || d.machinename || d.productmodel || '';
      info.category = /平板|PAD|TAB/i.test(`${d.productbigclass || ''} ${d.productsmallclass || ''} ${d.productmodel || ''}`) ? '平板' : '笔记本';
    }
    const price = await fetchJson(`https://newsupport.lenovo.com.cn/api/SmartFault/getSmartFaultPrice?machineNo=${encodeURIComponent(sn)}`);
    const pj = price.json || {};
    const data = pj.data && typeof pj.data === 'object' && !Array.isArray(pj.data) ? pj.data : null;
    if (pj.statusCode === 200 && data) {
      info.parts = Object.keys(data).length;
      info.ok = info.parts > 0;
      info.reason = info.ok ? 'ok' : '无价目';
    } else {
      info.reason = pj.message || `HTTP ${price.status}`;
    }
  } catch (e) {
    info.reason = e.message.slice(0, 80);
  }
  return info;
}

(async () => {
  const text = fs.readFileSync(path.resolve(file), 'utf8');
  const sns = normalizeList(text);
  console.log(`读取到 ${sns.length} 个去重后的 SN，开始校验（并发 ${CONCURRENCY}）...`);

  const results = [];
  let cursor = 0;
  let done = 0;
  async function worker() {
    while (cursor < sns.length) {
      const sn = sns[cursor++];
      const r = await probe(sn);
      results.push(r);
      done++;
      if (done % 20 === 0) console.log(`  进度 ${done}/${sns.length}`);
    }
  }
  await Promise.all(Array.from({ length: CONCURRENCY }, worker));

  const ok = results.filter(r => r.ok);
  const bad = results.filter(r => !r.ok);
  const byCat = ok.reduce((acc, r) => { acc[r.category] = (acc[r.category] || 0) + 1; return acc; }, {});
  console.log(`\n✅ 有效 ${ok.length} 个（${JSON.stringify(byCat)}），❌ 无效/无价 ${bad.length} 个`);
  if (bad.length) {
    console.log('无效样例（前 15 个）：');
    bad.slice(0, 15).forEach(r => console.log(`  ${r.sku}  ${r.reason}`));
  }

  fs.mkdirSync(path.join(root, 'test-artifacts'), { recursive: true });
  const reportPath = path.join(root, 'test-artifacts', 'lenovo-sn-report.json');
  fs.writeFileSync(reportPath, JSON.stringify(results, null, 1), 'utf8');
  console.log(`报告：${path.relative(root, reportPath)}`);

  if (!WRITE) {
    console.log('\n演练模式。确认有效 SN 数量后加 --write 写入 config/xhr_endpoints.json');
    return;
  }
  const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
  const entry = cfg['联想__中国'] || (cfg['联想__中国'] = {});
  const prev = Array.isArray(entry.skuCatalog) ? entry.skuCatalog : [];
  const map = new Map(prev.filter(e => e && e.sku).map(e => [e.sku, e]));
  ok.forEach(r => map.set(r.sku, { sku: r.sku, model: r.model || r.sku, category: r.category || '笔记本' }));
  entry.skuCatalog = Array.from(map.values());
  entry.catalogUpdatedAt = new Date().toISOString().slice(0, 10);
  fs.writeFileSync(cfgPath, JSON.stringify(cfg, null, 2) + '\n', 'utf8');
  console.log(`已写入 config/xhr_endpoints.json：联想 SKU 共 ${entry.skuCatalog.length} 个`);
})().catch(e => { console.error('❌', e.message); process.exit(1); });
