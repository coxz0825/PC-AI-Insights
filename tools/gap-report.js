// 真实缺口报告：按"品牌在该国实际公布过的部件"口径，统计机型缺价
// 用法：node tools/gap-report.js [--top 20] [--json]
const DB = process.env.FIREBASE_DB_URL || 'https://pc-ai-insights-default-rtdb.asia-southeast1.firebasedatabase.app';
const APP_ID = process.env.SAFE_APP_ID || '1_676319801033_web_fe725fd11529ebef886718';
const BASE = `${DB}/artifacts/${APP_ID}/priceMonitor`;
const BRANDS = ['华为', 'Apple', '小米', '联想', '荣耀', 'OPPO', 'vivo', '一加', 'realme', '华硕'];
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const L10N = [
  [/batter|bater[ií]a|pila|batterie|akku|batarya|аккумулятор|батарея|バッテリー/i, '电池'],
  [/pantalla|écran|ecran|bildschirm|schermo|экран|画面|ディスプレイ|ekran/i, '屏幕总成'],
  [/tarjeta principal|carte mère|carte mere|hauptplatine|scheda madre|материнская плата|anakart|mainboard/i, '主板'],
  [/tapa trasera|capot|gehäuse|gehause|cover posteriore|задняя панель|arka kapak/i, '后盖/外壳'],
  [/cámara|camara|caméra|fotocamera|камера|カメラ/i, '摄像头'],
  [/clavier|tastatur|tastiera|клавиатура|klavye/i, '键盘/C壳'],
  [/ventilateur|lüfter|lifter|ventola|вентилятор|soğutma|sogutma/i, '风扇/散热模组'],
  [/altavoz|haut-parleur|lautsprecher|altoparlante|динамик|hoparlör|hoparlor/i, '扬声器/麦克风'],
  [/adaptateur|netzteil|alimentatore|блок питания|adaptör|adapter|charger/i, '电源适配器'],
  [/almacenamiento|stockage|festplatte|накопитель|depolama/i, '硬盘(SSD)'],
  [/memoria|mémoire|memoire|arbeitsspeicher|оперативная память|bellek/i, '内存'],
  [/huella|empreinte|fingerabdruck|impronta|отпечаток|parmak izi/i, '指纹识别模组']
];
const canonPart = (part) => {
  if (!part || part.startsWith('AppleCare+·')) return part;
  for (const [re, val] of L10N) if (re.test(part)) return val;
  return part;
};
const topN = Number((process.argv.find(a => a.startsWith('--top=')) || '').split('=')[1]) || 20;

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
  const models = new Map();       // brand|model|country -> {category, parts:Set}
  const published = new Map();    // brand|category -> Set(part)
  let failed = [];
  for (const brand of BRANDS) {
    const part = await fetchBrand(brand);
    if (!part) { failed.push(brand); continue; }
    for (const [k, v] of Object.entries(part)) {
      if (!v || (v.priceStatus && v.priceStatus !== 'active')) continue;
      if (!(Number(v.priceCny) > 0)) continue;
      const p = k.split('__');
      if (p.length < 4) continue;
      const mk = p[0] + '|' + p[1] + '|' + p[2];
      if (!models.has(mk)) models.set(mk, { category: v.category || '', parts: new Set() });
      models.get(mk).parts.add(canonPart(p.slice(3).join('__')));
      const uk = p[0] + '|' + p[2] + '|' + (v.category || '');
      if (!published.has(uk)) published.set(uk, new Set());
      published.get(uk).add(canonPart(p.slice(3).join('__')));
    }
  }

  const gaps = new Map(); // brand|country|part -> count
  let totalRows = 0, filled = 0;
  for (const [mk, info] of models.entries()) {
    const [brand, model, country] = mk.split('|');
    const universe = published.get(brand + '|' + country + '|' + info.category) || new Set();
    for (const part of universe) {
      totalRows++;
      if (info.parts.has(part)) { filled++; continue; }
      const gk = brand + '|' + country + '|' + part;
      gaps.set(gk, (gaps.get(gk) || 0) + 1);
    }
  }

  const list = [...gaps.entries()].sort((a, b) => b[1] - a[1]);
  console.log(`读取失败品牌：${failed.length ? failed.join(',') : '无'}`);
  console.log(`应有槽位 ${totalRows}，已填 ${filled}，缺口 ${totalRows - filled}（填充率 ${(filled / totalRows * 100).toFixed(1)}%）`);
  console.log(`\nTop ${topN} 缺口（品牌 | 国家 | 部件 → 缺多少机型）:`);
  list.slice(0, topN).forEach(([k, n]) => {
    const [b, c, p] = k.split('|');
    console.log(`  ${b.padEnd(6)} ${c.padEnd(5)} ${p.padEnd(12)} ${n}`);
  });
  if (process.argv.includes('--json')) {
    console.log(JSON.stringify({ failed, totalRows, filled, gaps: list }, null, 1));
  }
})();
