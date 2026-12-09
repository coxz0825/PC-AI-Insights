// 列出剩余缺口的具体机型名（配合 coverage-dashboard --summary 使用）
const DB = process.env.FIREBASE_DB_URL || 'https://pc-ai-insights-default-rtdb.asia-southeast1.firebasedatabase.app';
const APP_ID = process.env.SAFE_APP_ID || '1_676319801033_web_fe725fd11529ebef886718';
const BASE = `${DB}/artifacts/${APP_ID}/priceMonitor`;
const BRANDS = ['华为', 'Apple', '小米', '联想', '荣耀', 'OPPO', 'vivo', '一加', 'realme', '华硕'];
const HIDDEN = new Set(['merged', 'legacy', 'superseded', 'unavailable', 'placeholder']);
const sanitize = (s) => String(s).replace(/[.#$\[\]\/]/g, '_');
const parseKey = (k) => { const s = String(k).split('__'); if (s.length < 4) return null; return { brand: s[0], model: s[1], country: String(s[2] || '').replace(/^_+/, '') }; };

(async () => {
  const cm = await (await fetch(`${BASE}/customModels.json`)).json();
  const list = Array.isArray(cm) ? cm : Object.values(cm || {});
  const published = {};
  try {
    const um = await (await fetch(`${BASE}/unavailableModels.json`)).json() || {};
    Object.keys(um).forEach(k => { published[k] = um[k]; });
  } catch (_) {}

  for (const brand of BRANDS) {
    const q = '?orderBy=%22%24key%22&startAt=' + encodeURIComponent('"' + brand + '__"') + '&endAt=' + encodeURIComponent('"' + brand + '__\uf8ff"');
    let part = null;
    try { part = await (await fetch(`${BASE}/calibratedMap.json${q}`)).json(); } catch (_) { continue; }
    const priced = {}; const archived = {};
    for (const [k, v] of Object.entries(part || {})) {
      const p = parseKey(k); if (!p) continue;
      const sn = sanitize(p.model);
      if (v && Number(v.priceCny) > 0 && !HIDDEN.has(v.priceStatus)) { priced[p.country] = priced[p.country] || new Set(); priced[p.country].add(sn); }
      else { archived[p.country] = archived[p.country] || new Set(); archived[p.country].add(sn); }
    }
    for (const m of list.filter(x => x && x.brand === brand)) {
      for (const c of (m.availableCountries || [])) {
        const sn = sanitize(m.name);
        if ((priced[c] && priced[c].has(sn)) || (archived[c] && archived[c].has(sn))) continue;
        if (published[sanitize(`${brand}__${m.name}__${c}`)]) continue;
        console.log(`${brand} | ${c} | ${m.category} | ${m.name}`);
      }
    }
  }
})();
