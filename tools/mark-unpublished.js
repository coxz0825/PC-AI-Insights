const DB = 'https://pc-ai-insights-default-rtdb.asia-southeast1.firebasedatabase.app';
const APP = '1_676319801033_web_fe725fd11529ebef886718';
const BASE = `${DB}/artifacts/${APP}/priceMonitor`;
const sanitize = (s) => String(s).replace(/[.#$\[\]\/]/g, '_');
const parseKey = (k) => {
  const s = k.split('__');
  if (s.length < 4) return null;
  return { brand: s[0], model: s[1], country: String(s[2] || '').replace(/^_+/, ''), part: s.slice(3).join('__') };
};
(async () => {
  const cm = await (await fetch(`${BASE}/customModels.json`)).json();
  const list = Array.isArray(cm) ? cm : Object.values(cm || {});
  const keys = Object.keys(await (await fetch(`${BASE}/calibratedMap.json?shallow=true`)).json() || {});
  const have = new Set();
  for (const k of keys) { const p = parseKey(k); if (p && p.country === '中国' && p.brand === '华为') have.add(p.model); }
  const missing = list.filter(m => m.brand === '华为' && m.category === '平板' && (m.availableCountries || []).includes('中国') && !have.has(m.name));
  console.log('missing', missing.length);
  let done = 0, fail = 0;
  for (const m of missing) {
    const key = encodeURIComponent(sanitize(`华为__${m.name}__中国`));
    try {
      const r = await fetch(`${BASE}/unavailableModels/${key}.json`, {
        method: 'PUT', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ brand: '华为', model: m.name, country: '中国', reason: '官网备件价接口返回空（未公布该机型备件价）', checkedAt: new Date().toISOString() })
      });
      r.ok ? done++ : fail++;
    } catch (_) { fail++; }
  }
  console.log('done', done, 'fail', fail);
})();
