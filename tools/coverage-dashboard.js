// 覆盖率看板：按 品牌 × 国家 统计"已核验 / 未采集 / 未公布"的真实构成
// 用法：node tools/coverage-dashboard.js [--json]
const DB = process.env.FIREBASE_DB_URL || 'https://pc-ai-insights-default-rtdb.asia-southeast1.firebasedatabase.app';
const APP_ID = process.env.SAFE_APP_ID || '1_676319801033_web_fe725fd11529ebef886718';
const BASE = `${DB}/artifacts/${APP_ID}/priceMonitor`;
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const BRANDS = ['华为', 'Apple', '小米', '联想', '荣耀', 'OPPO', 'vivo', '一加', 'realme', '华硕'];
const sanitize = (s) => String(s).replace(/[.#$\[\]\/]/g, '_');
const HIDDEN = new Set(['merged', 'legacy', 'superseded', 'unavailable', 'placeholder']);

const parseKey = (k) => {
  const s = String(k).split('__');
  if (s.length < 4) return null;
  return { brand: s[0], model: s[1], country: String(s[2] || '').replace(/^_+/, ''), part: s.slice(3).join('__') };
};

async function fetchBrand(brand) {
  const q = '?orderBy=%22%24key%22&startAt=' + encodeURIComponent('"' + brand + '__"') + '&endAt=' + encodeURIComponent('"' + brand + '__\uf8ff"');
  for (let i = 0; i < 3; i++) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 30000);
    try {
      const r = await fetch(`${BASE}/calibratedMap.json${q}`, { signal: ctrl.signal });
      const t = await r.text();
      if (t.trim().startsWith('{')) return JSON.parse(t) || {};
    } catch (_) { await sleep(2000); } finally { clearTimeout(timer); }
  }
  return null;
}

(async () => {
  const unpublished = new Set();
  try {
    const um = await (await fetch(`${BASE}/unavailableModels.json?shallow=true`)).json() || {};
    Object.keys(um).forEach(k => unpublished.add(k));
  } catch (_) {}
  const modelsByBrandCat = {};
  try {
    const cm = await (await fetch(`${BASE}/customModels.json`)).json();
    const list = Array.isArray(cm) ? cm : Object.values(cm || {});
    for (const m of list) {
      if (!m || !m.brand) continue;
      const bk = m.brand + '|' + (m.category || '');
      modelsByBrandCat[bk] = modelsByBrandCat[bk] || [];
      modelsByBrandCat[bk].push({ name: m.name, countries: m.availableCountries || [] });
    }
  } catch (_) {}

  const rows = [];
  for (const brand of BRANDS) {
    const part = await fetchBrand(brand);
    if (!part) { console.log(`${brand}: 读取失败`); continue; }
    // 聚合：国家 → 部件集合 / 机型集合 / 已核验键
    const byCountry = {};
    const byCountryPriced = {};
    const anyKey = {};
    const archivedByKey = {};
    for (const [k, v] of Object.entries(part)) {
      const p = parseKey(k);
      if (!p || !v) continue;
      const hidden = HIDDEN.has(v.priceStatus);
      anyKey[p.country] = anyKey[p.country] || new Set();
      anyKey[p.country].add(p.model);
      const ck = p.country + '|' + (v.category || '');
      archivedByKey[ck] = archivedByKey[ck] || new Set();
      if (hidden) { archivedByKey[ck].add(p.model); continue; }
      const c = byCountry[ck] = byCountry[ck] || { country: p.country, category: v.category || '', parts: new Set(), models: new Set(), priced: 0, pricedModels: new Set() };
      c.parts.add(p.part);
      c.models.add(p.model);
      if (Number(v.priceCny) > 0) { c.priced++; c.pricedModels.add(p.model); byCountryPriced[p.country] = byCountryPriced[p.country] || new Set(); byCountryPriced[p.country].add(p.model); }
    }
    const knownModels = 0;
    for (const [ck, c] of Object.entries(byCountry)) {
      const expected = c.models.size * c.parts.size;
      const archSet = archivedByKey[ck] || new Set();
      rows.push({
        brand, country: c.country, category: c.category,
        models: c.models.size,
        uncoveredModels: (() => {
            const known = modelsByBrandCat[brand + '|' + c.category] || [];
            const soldHere = known.filter(x => (x.countries || []).includes(c.country));
            const countrySet = anyKey[c.country] || new Set();
            const missing = soldHere.filter(x => {
                const sn = x.name.replace(/[.#$\[\]\/]/g, '_');
                if (countrySet.has(sn)) return false;
                if (archSet.has(sn)) return false;
                if (unpublished.has(sanitize(`${brand}__${x.name}__${c.country}`))) return false;
                return true;
            });
            return missing.length;
        })(),
        parts: c.parts.size,
        expected,
        priced: c.priced,
        fillPct: expected ? Math.round((c.priced / expected) * 100) : 0,
        archivedOnly: (() => {
            const known = modelsByBrandCat[brand + '|' + c.category] || [];
            const soldHere = known.filter(x => (x.countries || []).includes(c.country));
            return soldHere.filter(x => archSet.has(x.name.replace(/[.#$\[\]\/]/g, '_')) && !c.pricedModels.has(x.name.replace(/[.#$\[\]\/]/g, '_'))).length;
        })()
      });
    }
  }

  if (process.argv.includes('--summary')) {
    const bad = rows.filter(r => r.uncoveredModels > 0);
    const total = rows.reduce((s, r) => s + r.expected, 0);
    const filled = rows.reduce((s, r) => s + r.priced, 0);
    console.log('nonzero gaps:', bad.length, '| uncovered total:', bad.reduce((s, r) => s + r.uncoveredModels, 0));
    bad.forEach(r => console.log(`${r.brand} ${r.country} ${r.category} 未采集=${r.uncoveredModels} 填充率=${r.fillPct}%`));
    console.log('整体填充率', (filled / total * 100).toFixed(1) + '%');
    return;
  }
  rows.sort((a, b) => (a.brand === b.brand ? b.priced - a.priced : a.brand.localeCompare(b.brand)));
  if (process.argv.includes('--json')) { console.log(JSON.stringify(rows)); return; }

  console.log('品牌    国家        品类    机型  未采集 已归档  部件  应有槽位  已核验   填充率');
  for (const r of rows) {
    console.log(
      r.brand.padEnd(6) + r.country.padEnd(10) + r.category.padEnd(6) +
      String(r.models).padStart(4) + String(r.uncoveredModels).padStart(7) + String(r.archivedOnly).padStart(7) +
      String(r.parts).padStart(6) + String(r.expected).padStart(10) +
      String(r.priced).padStart(8) + (r.fillPct + '%').padStart(8)
    );
  }
  const totalExpected = rows.reduce((s, r) => s + r.expected, 0);
  const totalPriced = rows.reduce((s, r) => s + r.priced, 0);
  console.log(`\n合计：应有槽位 ${totalExpected}，已核验 ${totalPriced}，整体填充率 ${(totalPriced / totalExpected * 100).toFixed(1)}%`);
})();
