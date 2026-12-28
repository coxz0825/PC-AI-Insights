// 从 index.html 导出前端基础机型库到 config/base_models.json
// 用途：让 price_scraper.js 知道全部在售机型（而不是只知道云端自定义机型），从而按「机型 × 国家 × 部件」排满采集队列
// 用法：node tools/export_models.js
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');

// 从指定变量声明处截取一个配平的数组字面量（跳过字符串里的括号）
function sliceArrayLiteral(src, declName) {
  const at = src.indexOf(`const ${declName}`);
  if (at < 0) throw new Error(`未找到 ${declName}`);
  const start = src.indexOf('[', at);
  if (start < 0) throw new Error(`${declName} 不是数组字面量`);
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
    if (ch === '[') depth++;
    else if (ch === ']') {
      depth--;
      if (depth === 0) return src.slice(start, i + 1);
    }
  }
  throw new Error(`${declName} 数组未闭合`);
}

const countries = new Function(`return ${sliceArrayLiteral(html, 'PM_COUNTRIES')};`)();
const ALL_COUNTRIES = countries.map(c => c.name);
// 兼容历史基础机型库：ALL_13 代表最初确认的 14 个国家/地区，避免把旧机型可用性擅自外推到新增国家。
const ALL_13 = ['中国', '阿联酋', '沙特', '法国', '菲律宾', '德国', '日本', '墨西哥', '哥伦比亚', '意大利', '西班牙', '马来西亚', '土耳其', '俄罗斯'];
const CN_ONLY = ['中国'];
const models = new Function('ALL_COUNTRIES', 'ALL_13', 'CN_ONLY', `return ${sliceArrayLiteral(html, 'PM_BASE_MODELS')};`)(ALL_COUNTRIES, ALL_13, CN_ONLY);

const out = models.map(m => ({
  brand: m.brand,
  category: m.category,
  name: m.name,
  availableCountries: m.availableCountries
}));

const target = path.join(root, 'config', 'base_models.json');
fs.mkdirSync(path.dirname(target), { recursive: true });
fs.writeFileSync(target, JSON.stringify(out, null, 2) + '\n', 'utf8');

const byCat = out.reduce((acc, m) => { acc[m.category] = (acc[m.category] || 0) + 1; return acc; }, {});
console.log(`已导出 ${out.length} 款机型 -> ${path.relative(root, target)}`);
console.log(JSON.stringify(byCat, null, 2));
