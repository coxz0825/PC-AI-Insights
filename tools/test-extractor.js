// 采集解析器冒烟测试：不启动浏览器、不联网，验证「官网 JSON -> 标准部件名」这条最容易出错的链路
// 用法：node tools/test-extractor.js
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const root = path.resolve(__dirname, '..');
const file = path.join(root, 'price_scraper.js');
const src = fs.readFileSync(file, 'utf8');
const cut = src.indexOf('async function main()');
if (cut < 0) throw new Error('未找到 main()');

const code = src.slice(0, cut) + `
;globalThis.__api = { normalizePartName, extractRecordsFromJsonPayload, inferCategory, CATEGORY_PARTS, categoryParts, makeRowKey, loadBaseModels, loadLocalXhrEndpoints };
`;

const sandbox = {
  require: (m) => (m === 'playwright' ? { chromium: {} } : require(m)),
  console,
  process,
  __dirname: root,
  fetch: () => { throw new Error('smoke test 不允许联网'); }
};
vm.createContext(sandbox);
vm.runInContext(code, sandbox, { filename: 'price_scraper.head.js' });

const api = sandbox.__api;
const errors = [];
const check = (cond, msg) => { if (!cond) errors.push(msg); };

const dateInfo = { dateStr: '2026-11-30', quarter: '2026Q4', timestamp: Date.now() };
const ctx = {
  brand: '华为', country: '中国', currency: 'CNY', fxRate: 1,
  portalUrl: 'https://consumer.huawei.com/cn/support/sparepart-price/',
  xhrUrl: 'https://consumer.huawei.com/api/sparePart/query',
  defaultDoorFee: 99, fallbackModel: '', fallbackCategory: '平板'
};

// 模拟官网常见嵌套结构：data.list[] 里既有备件名也有价格，机型字段叫 productName
const payload = {
  code: 0,
  data: {
    list: [
      { productName: 'MateBook X Pro 2024', sparePartName: '1TB 固态硬盘', sparePartPrice: '699' },
      { productName: 'MateBook X Pro 2024', partName: 'LPDDR5 内存 16G', price: 1299 },
      { productName: 'MateBook X Pro 2024', partName: '底壳总成', price: '¥ 459' },
      { productName: 'MatePad Pro 13.2英寸 2025', sparePartName: '电池', price: 299 },
      { productName: 'MatePad Pro 13.2英寸 2025', sparePartName: 'WLAN 网卡', price: 199 },
      { productName: 'MateView GT 34', partName: '驱动主板', price: 1200 },
      { productName: 'MateView GT 34', partName: '底座支架', price: 299 },
      { productName: 'PixLab X1', partName: '定影组件', price: 480 }
    ]
  }
};

const rows = api.extractRecordsFromJsonPayload(payload, ctx, dateInfo);
check(rows.length === 8, `应解析 8 条，实际 ${rows.length}`);

const expects = {
  'MateBook X Pro 2024|硬盘(SSD)': true,
  'MateBook X Pro 2024|内存': true,
  'MateBook X Pro 2024|后壳/D壳': true,
  'MatePad Pro 13.2英寸 2025|电池': true,
  'MatePad Pro 13.2英寸 2025|主板': true,
  'MateView GT 34|驱动主板': true,
  'MateView GT 34|底座支架': true,
  'PixLab X1|定影组件': true
};
for (const r of rows) {
  const key = `${r.model}|${r.part}`;
  if (!expects[key]) errors.push(`出现非预期归档: ${key} (${r.category})`);
  const parts = api.categoryParts(r.category);
  if (!parts.includes(r.part)) errors.push(`部件「${r.part}」不在品类 ${r.category} 的部件表中`);
  if (!(r.priceCny > 0)) errors.push(`价格解析异常: ${key} = ${r.priceCny}`);
  if (!r.sourceUrl || !r.xhrEndpoint) errors.push(`缺少溯源字段: ${key}`);
}

// 同一部件重复出现时只保留一条
const dup = api.extractRecordsFromJsonPayload({ list: [
  { productName: 'MatePad Pro 13.2英寸 2025', sparePartName: '电池', price: 299 },
  { productName: 'MatePad Pro 13.2英寸 2025', sparePartName: '电池', price: 299 }
] }, ctx, dateInfo);
check(dup.length === 1, `重复价目应去重为 1 条，实际 ${dup.length}`);

// 机型缺失时不应写入脏数据
const noModel = api.extractRecordsFromJsonPayload({ list: [{ sparePartName: '电池', price: 299 }] }, ctx, dateInfo);
check(noModel.length === 0, `无机型时不应入库，实际 ${noModel.length}`);

// 机型库与本地接口配置加载
const baseModels = api.loadBaseModels();
check(baseModels.length === 39, `基础机型库应加载 39 款，实际 ${baseModels.length}`);
check(baseModels.every(m => api.CATEGORY_PARTS[m.category]), '基础机型库存在未知品类');
const localEndpoints = api.loadLocalXhrEndpoints();
check(Object.keys(localEndpoints).length === 0, '仓库内不应存在 config/xhr_endpoints.json（示例文件里的 _ 键必须被忽略）');

if (errors.length) {
  console.error('❌ 冒烟测试失败:');
  errors.forEach(e => console.error('  ✘ ' + e));
  process.exit(1);
}
console.log(`✅ 解析器冒烟测试通过：${rows.length} 条价目全部落到标准部件名`);
console.log(rows.map(r => `  ${r.category} | ${r.model} | ${r.part} | ¥${r.priceCny}`).join('\n'));
