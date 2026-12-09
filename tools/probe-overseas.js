// 海外"是否有公开备件价源"核查：记录 URL / HTTP 状态 / 页面特征，输出证据文件
// 用法：node tools/probe-overseas.js [--write]
const fs = require('fs');
const path = require('path');

const CANDIDATES = [
  { brand: '联想', country: '法国', url: 'https://www.lenovo.com/fr/fr/laptops/', kind: 'product' },
  { brand: '联想', country: '法国', url: 'https://www.lenovo.com/fr/fr/support/parts/', kind: 'parts' },
  { brand: '联想', country: '德国', url: 'https://www.lenovo.com/de/de/support/parts/', kind: 'parts' },
  { brand: '联想', country: '日本', url: 'https://www.lenovo.com/jp/ja/support/parts/', kind: 'parts' },
  { brand: '小米', country: '阿联酋', url: 'https://www.mi.com/ae/service/spareparts', kind: 'parts' },
  { brand: '小米', country: '马来西亚', url: 'https://www.mi.com/my/service/spareparts', kind: 'parts' },
  { brand: '小米', country: '德国', url: 'https://www.mi.com/de/service/spareparts', kind: 'parts' },
  { brand: 'OPPO', country: '法国', url: 'https://support.oppo.com/fr/spare-parts-price/', kind: 'parts' },
  { brand: 'OPPO', country: '西班牙', url: 'https://support.oppo.com/es/spare-parts-price/', kind: 'parts' },
  { brand: 'vivo', country: '马来西亚', url: 'https://www.vivo.com/my/support/spareManagement', kind: 'parts' },
  { brand: '荣耀', country: '法国', url: 'https://www.honor.com/fr/support/sparepart-price/', kind: 'parts' },
  { brand: '荣耀', country: '德国', url: 'https://www.honor.com/de/support/sparepart-price/', kind: 'parts' },
  { brand: '华硕', country: '法国', url: 'https://www.asus.com/fr/support/parts-quotation/', kind: 'parts' },
  { brand: '三星', country: '法国', url: 'https://www.samsung.com/fr/support/repair/', kind: 'parts' },
  { brand: '戴尔', country: '法国', url: 'https://www.dell.com/support/home/fr-fr', kind: 'parts' }
];

const HEADERS = { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36', 'Accept-Language': 'fr-FR,fr;q=0.9,en;q=0.8' };

async function probe(c) {
  const out = { ...c, checkedAt: new Date().toISOString(), status: null, hasPriceText: false, note: '' };
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 25000);
  try {
    const r = await fetch(c.url, { headers: HEADERS, signal: ctrl.signal, redirect: 'follow' });
    out.status = r.status;
    const text = await r.text();
    out.bytes = text.length;
    out.hasPriceText = /€|\$|AED|prix|price|preis|価格/i.test(text);
    out.title = (text.match(/<title[^>]*>([^<]*)</i) || [])[1] || '';
    out.note = r.status === 200 ? (out.hasPriceText ? '页面含价格字样，需人工确认是否有备件价' : '页面可访问但未见价格') : `HTTP ${r.status}`;
  } catch (e) {
    out.note = '请求失败: ' + e.message.slice(0, 60);
  } finally { clearTimeout(timer); }
  return out;
}

(async () => {
  const results = [];
  for (const c of CANDIDATES) {
    const r = await probe(c);
    console.log(`${r.brand.padEnd(4)} ${r.country.padEnd(5)} ${String(r.status || '-').padStart(4)} ${r.url}`);
    console.log(`       ${r.note}`);
    results.push(r);
  }
  const outFile = path.join(__dirname, '..', 'config', 'overseas_coverage.json');
  if (process.argv.includes('--write')) {
    let prev = {};
    try { prev = JSON.parse(fs.readFileSync(outFile, 'utf8')); } catch (_) {}
    const merged = { ...prev, updatedAt: new Date().toISOString(), probes: results };
    fs.writeFileSync(outFile, JSON.stringify(merged, null, 2) + '\n', 'utf8');
    console.log('\n已写入 config/overseas_coverage.json');
  } else {
    console.log('\n（演练模式，加 --write 写入证据文件）');
  }
})();
