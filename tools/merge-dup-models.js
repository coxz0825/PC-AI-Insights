// 合并"仅大小写/全半角/空白差异"的重复机型（默认 dry-run）
// 用法：node tools/merge-dup-models.js [品牌] [--write]
const DB = process.env.FIREBASE_DB_URL || 'https://pc-ai-insights-default-rtdb.asia-southeast1.firebasedatabase.app';
const APP_ID = process.env.SAFE_APP_ID || '1_676319801033_web_fe725fd11529ebef886718';
const BASE = `${DB}/artifacts/${APP_ID}/priceMonitor/calibratedMap`;
const BRANDS = ['华为', 'Apple', '小米', '联想', '荣耀', 'OPPO', 'vivo', '一加', 'realme', '华硕'];
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

const strong = (s) => String(s || '')
  .replace(/[\uFF01-\uFF5E]/g, c => String.fromCharCode(c.charCodeAt(0) - 0xFEE0))
  .replace(/\u3000/g, ' ')
  .replace(/\u00a0/g, ' ')
  .replace(/[\u200b-\u200d\uFEFF]/g, '')
  .replace(/\s+/g, '')
  .toLowerCase();

const brandArg = process.argv.slice(2).find(a => !a.startsWith('--'));
const WRITE = process.argv.includes('--write');
const targets = brandArg ? [brandArg] : BRANDS;

async function fetchBrand(brand) {
  const q = '?orderBy=%22%24key%22&startAt=' + encodeURIComponent('"' + brand + '__"') + '&endAt=' + encodeURIComponent('"' + brand + '__\uf8ff"');
  for (let i = 0; i < 4; i++) {
    try {
      const r = await fetch(`${BASE}.json${q}`);
      const t = await r.text();
      if (t.trim().startsWith('{') && !t.includes('"error"')) return JSON.parse(t) || {};
    } catch (_) { await sleep(4000); }
  }
  return null;
}

(async () => {
  let totalMerged = 0, totalGroups = 0;
  for (const brand of targets) {
    const part = await fetchBrand(brand);
    if (!part) { console.log(`${brand}: 读取失败`); continue; }
    const groups = new Map();
    for (const [k, row] of Object.entries(part)) {
      if (!row || (row.priceStatus && row.priceStatus !== 'active')) continue;
      const model = k.split('__')[1];
      const key = strong(model);
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push({ k, row, model });
    }
    const dups = [...groups.values()].filter(g => new Set(g.map(x => x.model)).size > 1);
    if (!dups.length) { console.log(`${brand}: 无重复`); continue; }
    totalGroups += dups.length;
    console.log(`${brand}: ${dups.length} 组`);
    for (const g of dups) {
      const count = {};
      g.forEach(x => { count[x.model] = (count[x.model] || 0) + 1; });
      const canonical = g.map(x => x.model).sort((a, b) => (count[b] - count[a]) || (b.replace(/[^A-Z]/g, '').length - a.replace(/[^A-Z]/g, '').length))[0];
      console.log(`  -> ${JSON.stringify(canonical)} (${g.length} 变体)`);
      if (!WRITE) continue;
      for (const x of g) {
        if (x.model === canonical) continue;
        const p = x.k.split('__');
        const tk = p[0] + '__' + canonical + '__' + p[2] + '__' + p.slice(3).join('__');
        const target = part[tk] || { category: x.row.category, currency: x.row.currency || 'CNY', priceCny: x.row.priceCny, origPrice: x.row.origPrice, lastCheckedAt: x.row.lastCheckedAt, model: canonical, taxIncluded: true, h: [] };
        target.h = Array.isArray(target.h) ? target.h : [];
        for (const pair of (x.row.h || [])) if (!target.h.some(y => y[0] === pair[0])) target.h.push(pair);
        target.h.sort((a, b) => String(a[0]).localeCompare(String(b[0])));
        for (let i = 0; i < 2; i++) { try { await fetch(`${BASE}/${encodeURIComponent(tk)}.json`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...target, h: target.h.slice(-12) }) }); break; } catch (_) { await sleep(1000); } }
        x.row.priceStatus = 'merged'; x.row.mergedInto = tk;
        for (let i = 0; i < 2; i++) { try { await fetch(`${BASE}/${encodeURIComponent(x.k)}.json`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(x.row) }); break; } catch (_) { await sleep(1000); } }
        totalMerged++;
      }
    }
  }
  console.log(`\n合计 ${totalGroups} 组，${WRITE ? '合并行数 ' + totalMerged : '（演练，未写入）'}`);
  if (WRITE) {
    await fetch(`${DB}/artifacts/${APP_ID}/opLog/${Date.now()}.json`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ts: new Date().toISOString(), action: 'merge_dup_models', detail: `合并 ${totalGroups} 组重复机型、${totalMerged} 行（旧行标记 merged）`, actor: 'agent' }) });
  }
})();
