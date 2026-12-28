// 一键本地自检：语法 / 部件一致性 / 解析器 / 工作流结构 / 配置样例
// 用法：npm test
const { spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const root = path.resolve(__dirname, '..');
process.chdir(root);

const results = [];
const t0 = Date.now();

function step(name, fn) {
  const started = Date.now();
  let ok = true;
  let detail = '';
  try {
    detail = fn() || '';
  } catch (e) {
    ok = false;
    detail = e.message;
  }
  results.push({ name, ok, detail, ms: Date.now() - started });
  console.log(`${ok ? '✔' : '✘'} ${name}${detail ? ` · ${detail}` : ''}`);
}

function runNode(args) {
  const r = spawnSync(process.execPath, args, { cwd: root, encoding: 'utf8' });
  const out = (r.stdout || '').trim();
  const err = (r.stderr || '').trim();
  if (r.status !== 0) throw new Error(err.split('\n').slice(-3).join(' ') || out || `退出码 ${r.status}`);
  const lines = out.split('\n').map(l => l.trim()).filter(Boolean);
  const summary = lines.find(l => l.startsWith('✅')) || lines.find(l => l.startsWith('✔'));
  return summary || lines[lines.length - 1] || '';
}

// 1) 关键文件在不在
step('关键文件完整性', () => {
  const need = ['index.html', 'config.js', 'price_scraper.js', 'auto_task.js',
    '.github/workflows/daily_report.yml', '.github/workflows/price_sync.yml',
    '.github/workflows/overseas_weekly.yml', '.github/workflows/status_refresh.yml',
    'tools/refresh-status.js', 'docs/ops/MAINTENANCE.md', 'docs/ops/STATUS-LATEST.md',
    'config/base_models.json', 'config/xhr_endpoints.template.json', 'README.md',
    'tools/fx-rates.js', 'tools/scrape-xiaomi-in.js', 'tools/scrape-realme-in.js',
    'tools/scrape-samsung-in.js', 'tools/apply-manual-prices.js', 'tools/reconcile-pending.js', 'config/manual_verified_prices.json'];
  const missing = need.filter(f => !fs.existsSync(path.join(root, f)));
  if (missing.length) throw new Error('缺少 ' + missing.join(', '));
  return `${need.length} 个文件`;
});

// 2) index.html 内联 module 语法（node --check 只解析，不执行）
step('index.html 内联模块语法', () => {
  const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
  const m = html.match(/<script type="module">([\s\S]*?)<\/script>/);
  if (!m) throw new Error('未找到 <script type="module">');
  const tmp = path.join(os.tmpdir(), `pcai-index-${process.pid}.mjs`);
  fs.writeFileSync(tmp, m[1], 'utf8');
  try {
    runNode(['--check', tmp]);
  } finally {
    try { fs.unlinkSync(tmp); } catch (_) {}
  }
  return `${(m[1].length / 1024).toFixed(1)} KB`;
});

// 3) 采集脚本语法
step('price_scraper.js 语法', () => {
  runNode(['--check', 'price_scraper.js']);
  return '通过';
});

// 4) 前后端部件体系 / 机型库一致性
step('部件体系与机型库一致性', () => runNode(['tools/check-consistency.js']));

// 5) 官网 JSON -> 标准部件名 的解析回归
step('解析器冒烟测试', () => runNode(['tools/test-extractor.js']));

// 6) GitHub Actions 工作流结构（防止缩进再次被吞）
step('工作流结构', () => runNode(['tools/check-workflow.js']));

// 7) 新增官方价源采集器语法
step('采集器与刷新对账脚本语法', () => {
  const files = ['tools/fx-rates.js', 'tools/scrape-xiaomi-in.js', 'tools/scrape-realme-in.js', 'tools/scrape-samsung-in.js', 'tools/scrape-apple-extra.js', 'tools/apply-manual-prices.js', 'tools/scrape-oppo.js', 'tools/scrape-honor-catalog.js', 'tools/reconcile-pending.js'];
  for (const f of files) runNode(['--check', f]);
  return `${files.length} 个脚本`;
});

const failed = results.filter(r => !r.ok);
const total = ((Date.now() - t0) / 1000).toFixed(1);
console.log('');
if (failed.length) {
  console.error(`❌ ${failed.length}/${results.length} 项失败，用时 ${total}s`);
  process.exit(1);
}
console.log(`✅ ${results.length} 项全部通过，用时 ${total}s`);
console.log('下一步：npm run serve 手动点测，或 npm run smoke 自动点测（需先装 playwright）');
