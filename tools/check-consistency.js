// 结构一致性校验：前端 index.html 与采集端 price_scraper.js 的部件体系/机型库必须一致
// 用法：node tools/check-consistency.js  （CI 或本地改完就跑一次）
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
const scraper = fs.readFileSync(path.join(root, 'price_scraper.js'), 'utf8');

const errors = [];
const ok = (msg) => console.log(`  ✔ ${msg}`);
const fail = (msg) => { errors.push(msg); console.log(`  ✘ ${msg}`); };

// 截取 `const X = {` / `[` 开始的配平字面量
function sliceLiteral(src, declName, open, close) {
  const at = src.indexOf(`const ${declName}`);
  if (at < 0) throw new Error(`未找到 ${declName}`);
  const start = src.indexOf(open, at);
  let depth = 0;
  let quote = null;
  for (let i = start; i < src.length; i++) {
    const ch = src[i];
    if (quote) {
      if (ch === '\\') { i++; continue; }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') { quote = ch; continue; }
    if (ch === open) depth++;
    else if (ch === close) {
      depth--;
      if (depth === 0) return src.slice(start, i + 1);
    }
  }
  throw new Error(`${declName} 未闭合`);
}

// 截取 function 定义（用于直接跑归一化函数做回归）
function sliceFunction(src, name) {
  const at = src.indexOf(`function ${name}(`);
  if (at < 0) throw new Error(`未找到函数 ${name}`);
  let depth = 0;
  let quote = null;
  const bodyAt = src.indexOf('{', at);
  for (let i = bodyAt; i < src.length; i++) {
    const ch = src[i];
    if (quote) {
      if (ch === '\\') { i++; continue; }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') { quote = ch; continue; }
    if (ch === '{') depth++;
    else if (ch === '}') {
      depth--;
      if (depth === 0) return src.slice(at, i + 1);
    }
  }
  throw new Error(`${name} 未闭合`);
}

console.log('\n[1] 部件体系一致性');
const feParts = new Function(`return ${sliceLiteral(html, 'PM_CATEGORY_PARTS', '{', '}')};`)();
const beParts = new Function(`return ${sliceLiteral(scraper, 'CATEGORY_PARTS', '{', '}')};`)();
const cats = Object.keys(feParts);
for (const c of cats) {
  const a = JSON.stringify(feParts[c]);
  const b = JSON.stringify(beParts[c]);
  if (a === b) ok(`${c}: ${feParts[c].length} 类部件，前后端一致`);
  else fail(`${c} 部件不一致\n    前端: ${a}\n    采集: ${b}`);
}
for (const c of Object.keys(beParts)) if (!feParts[c]) fail(`采集端多出品类 ${c}`);

const expectedCount = { '平板': 9, '笔记本': 11, '二合一': 11, '台式机': 8, '显示器': 7, '打印机': 9, '配件类': 4 };
for (const [c, n] of Object.entries(expectedCount)) {
  const got = (feParts[c] || []).length;
  if (got === n) ok(`${c} 数量符合预期 (${n})`);
  else fail(`${c} 数量 ${got}，预期 ${n}`);
}

console.log('\n[2] 历史部件别名可回归到现行部件');
const aliasText = sliceLiteral(html, 'PM_PART_ALIASES', '{', '}');
const aliases = new Function(`return ${aliasText};`)();
const allParts = new Set(Object.values(feParts).flat());
for (const [canonical, olds] of Object.entries(aliases)) {
  if (!allParts.has(canonical)) fail(`别名表主键 ${canonical} 不在任何品类的现行部件中`);
  for (const old of olds) {
    if (!allParts.has(old)) fail(`${canonical} 的别名 ${old} 不在任何品类的现行部件中`);
  }
}
if (!errors.length) ok(`别名表 ${Object.keys(aliases).length} 项全部可解析`);

console.log('\n[3] 走势图色板容量');
const colors = new Function(`return ${sliceLiteral(html, 'PM_SERIES_COLORS', '[', ']')};`)();
const maxParts = Math.max(...Object.values(feParts).map(a => a.length));
if (colors.length >= maxParts) ok(`色板 ${colors.length} 色 >= 最大部件数 ${maxParts}`);
else fail(`色板 ${colors.length} 色 < 最大部件数 ${maxParts}`);

console.log('\n[4] 基础机型库与 config/base_models.json 同步');
const ALL_COUNTRIES = new Function(`return ${sliceLiteral(html, 'PM_COUNTRIES', '[', ']')};`)().map(c => c.name);
// 与前端/导出脚本保持一致：ALL_13 仅代表最初确认的 14 个国家/地区
const ALL_13 = ['中国', '阿联酋', '沙特', '法国', '菲律宾', '德国', '日本', '墨西哥', '哥伦比亚', '意大利', '西班牙', '马来西亚', '土耳其', '俄罗斯'];
const CN_ONLY = ['中国'];
const feModels = new Function('ALL_COUNTRIES', 'ALL_13', 'CN_ONLY', `return ${sliceLiteral(html, 'PM_BASE_MODELS', '[', ']')};`)(ALL_COUNTRIES, ALL_13, CN_ONLY);
const jsonPath = path.join(root, 'config', 'base_models.json');
if (!fs.existsSync(jsonPath)) {
  fail('缺少 config/base_models.json（先运行 node tools/export_models.js）');
} else {
  const jsonModels = JSON.parse(fs.readFileSync(jsonPath, 'utf8'));
  const norm = (m) => `${m.brand}__${m.category}__${m.name}__${(m.availableCountries || []).join(',')}`;
  const a = new Set(feModels.map(norm));
  const b = new Set(jsonModels.map(norm));
  const missing = [...a].filter(x => !b.has(x));
  const extra = [...b].filter(x => !a.has(x));
  if (!missing.length && !extra.length) ok(`${jsonModels.length} 款机型与前端完全同步`);
  else {
    if (missing.length) fail(`base_models.json 缺少 ${missing.length} 款，例如 ${missing[0]}`);
    if (extra.length) fail(`base_models.json 多出 ${extra.length} 款，例如 ${extra[0]}`);
  }
}

console.log('\n[5] 部件归一化回归（历史写法必须落到现行部件）');
const normalizePartName = new Function(`${sliceFunction(scraper, 'normalizePartName')}; return normalizePartName;`)();
const samples = [
  ['1TB NVMe SSD', '笔记本', '硬盘(SSD)'],
  ['固态硬盘 512G', '平板', '硬盘(SSD/存储)'],
  ['内存 16GB LPDDR5', '笔记本', '内存'],
  ['底壳总成', '笔记本', '后壳/D壳'],
  ['机箱后壳', '台式机', '机箱/后壳'],
  ['前置摄像头模组', '平板', '摄像头'],
  ['扬声器', '平板', '扬声器/麦克风'],
  ['WLAN 网卡', '笔记本', '扬声器/网卡'],
  ['独立显卡 RTX4060', '台式机', '显卡/扩展卡'],
  ['驱动主板', '显示器', '驱动主板'],
  ['电源板', '显示器', '电源板'],
  ['底座支架', '显示器', '底座支架'],
  ['定影组件', '打印机', '定影组件'],
  ['笔尖', '配件类', '笔尖/替换头'],
  ['磁吸键盘', '二合一', '磁吸键盘'],
  ['屏幕总成', '二合一', '屏幕总成'],
  ['电池', '平板', '电池']
];
let sampleFail = 0;
for (const [raw, cat, expect] of samples) {
  const got = normalizePartName(raw, cat);
  if (got !== expect) { sampleFail++; fail(`"${raw}"(${cat}) -> "${got}"，期望 "${expect}"`); }
  else if (!feParts[cat].includes(got)) { sampleFail++; fail(`"${raw}"(${cat}) -> "${got}" 不在该品类部件表中`); }
}
if (!sampleFail) ok(`${samples.length} 条归一化样例全部命中现行部件`);

console.log('\n' + (errors.length ? `❌ 校验失败：${errors.length} 项` : '✅ 全部校验通过'));
process.exit(errors.length ? 1 : 0);
