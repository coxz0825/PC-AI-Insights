// 浏览器自动点测：本地起服务 -> 打开页面 -> 逐个页签/子页签点一遍 -> 截图 + 收集 JS 报错
// 用法：npm run smoke          （首次需：npm i -D playwright && npx playwright install chromium）
//       npm run smoke -- --headed   可视化看着跑
// 只做只读操作：注入登录态跳过登录（避免写审计日志），不点任何「保存/同步」按钮。
const fs = require('fs');
const path = require('path');
const { createServer } = require('./dev-server');

const root = path.resolve(__dirname, '..');
const ARTIFACTS = path.join(root, 'test-artifacts');
const HEADED = process.argv.includes('--headed');

let chromium;
try {
  ({ chromium } = require('playwright'));
} catch (_) {
  console.error('未安装 playwright。请先执行：');
  console.error('  npm i -D playwright');
  console.error('  npx playwright install chromium');
  process.exit(2);
}

// 与 index.html 内一致的 session key / 默认超管口令无关，这里只注入已登录状态
const SAFE_APP_ID = '1_676319801033_web_fe725fd11529ebef886718';
const SESSION_KEY = `pc_ai_session_${SAFE_APP_ID}`;

const IGNORE_CONSOLE = /firebase|PERMISSION_DENIED|Failed to load resource|net::|ERR_|CORS|WebSocket|googleapis|gstatic|jsdelivr|tailwindcss|favicon/i;

const MAIN_TABS = ['宏观研报看板', '平板PC部件价格监控', '行业日历归档', '研报模型配置', '审计安全日志'];
const PM_SUBTABS = ['总览', '比价矩阵', '价格走势', '调价记录', '清单浏览', '我的关注', '隐私与数据', '运行监控', '全量价格总表', '官网网址与技术库'];
const NEW_PARTS = ['硬盘(SSD)', '内存', '后壳/D壳', '摄像头', '扬声器/网卡', '显卡/扩展卡', '机箱/后壳', '驱动主板', '底座支架', '定影组件'];

(async () => {
  fs.mkdirSync(ARTIFACTS, { recursive: true });

  // BASE_URL 存在时直接测线上地址（上线后回归用）
  const REMOTE = process.env.BASE_URL || '';
  const server = REMOTE ? null : createServer(root);
  if (server) await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = REMOTE || `http://127.0.0.1:${server.address().port}`;
  console.log(`${REMOTE ? '线上地址' : '本地服务'}: ${base}`);

  const browser = await chromium.launch({ headless: !HEADED, executablePath: process.env.PW_EXECUTABLE || undefined });
  const context = await browser.newContext({ viewport: { width: 1600, height: 1000 }, locale: 'zh-CN' });
  await context.addInitScript(([key, value]) => {
    window.localStorage.setItem(key, value);
  }, [SESSION_KEY, JSON.stringify({ role: 'admin', name: '本地测试' })]);

  const page = await context.newPage();
  page.setDefaultTimeout(30000);

  const pageErrors = [];
  const consoleErrors = [];
  page.on('pageerror', e => pageErrors.push(e.message));
  page.on('console', msg => {
    if (msg.type() !== 'error') return;
    const text = msg.text();
    if (IGNORE_CONSOLE.test(text)) return;
    consoleErrors.push(text);
  });

  const shots = [];
  async function shot(name) {
    const file = path.join(ARTIFACTS, `${String(shots.length + 1).padStart(2, '0')}-${name}.png`);
    await page.screenshot({ path: file, fullPage: false });
    shots.push(file);
  }

  console.log('打开页面...');
  await page.goto(`${base}/index.html`, { waitUntil: 'domcontentloaded' });

  // 等主框架出现（说明登录态注入成功、Vue 已挂载）
  try {
    await page.locator('button', { hasText: '宏观研报看板' }).first().waitFor({ state: 'visible', timeout: 25000 });
  } catch (e) {
    await shot('failed-to-mount');
    throw new Error('页面未进入主框架（可能停在登录页或 Firebase 初始化超时）');
  }
  console.log('✔ 主框架已渲染');
  await shot('dashboard');

  for (const tab of MAIN_TABS) {
    const btn = page.locator('button', { hasText: tab }).first();
    if (!(await btn.count())) {
      console.log(`  · 跳过「${tab}」（当前角色不可见）`);
      continue;
    }
    await btn.click();
    await page.waitForTimeout(600);
    console.log(`✔ 页签：${tab}`);
    await shot(tab);
  }

  // 价格监控下的 10 个子页签
  await page.locator('button', { hasText: '平板PC部件价格监控' }).first().click();
  await page.waitForTimeout(500);
  for (const sub of PM_SUBTABS) {
    const btn = page.locator('button', { hasText: sub }).first();
    if (!(await btn.count())) {
      console.log(`  · 跳过子页签「${sub}」`);
      continue;
    }
    await btn.click();
    await page.waitForTimeout(500);
    if (sub === '价格走势') {
      const canvas = page.locator('#pmTrendChart canvas').first();
      if (!(await canvas.count())) throw new Error('价格走势图未渲染（#pmTrendChart 无 canvas）');
      await page.waitForTimeout(700);
      const size = await canvas.evaluate(c => [c.width, c.height]);
      if (!size[1] || size[1] < 100) throw new Error(`走势图画布高度异常：${size[0]}x${size[1]}（ECharts 未自适应容器）`);
    }
    console.log(`✔ 子页签：${sub}`);
    if (['总览', '价格走势', '全量价格总表'].includes(sub)) await shot(`pm-${sub}`);
  }

  // 部件下拉是否已经包含新增部件
  const optionTexts = await page.locator('option').allInnerTexts();
  const optionBlob = optionTexts.join('|');
  const missing = NEW_PARTS.filter(p => !optionBlob.includes(p));
  if (missing.length) throw new Error(`部件下拉缺少新增部件：${missing.join('、')}`);
  console.log(`✔ 部件下拉已包含新增部件（${NEW_PARTS.length} 项抽检）`);

  // 回到全量总表看槽位规模
  await page.locator('button', { hasText: '全量价格总表' }).first().click();
  await page.waitForTimeout(800);
  const totalText = await page.locator('text=/共 \\d+ 条/').first().innerText().catch(() => '');
  const slotCount = Number((totalText.match(/共\s*(\d+)\s*条/) || [])[1] || 0);
  console.log(`ℹ 全量价格总表：${totalText || '未取到统计文本'}`);
  if (slotCount && slotCount < 1000) console.log(`  ⚠ 槽位数 ${slotCount} 偏少，检查机型库/部件表是否被裁剪`);

  await browser.close();
  if (server) await new Promise(resolve => server.close(resolve));

  const problems = [...pageErrors.map(e => `页面异常: ${e}`), ...consoleErrors.map(e => `控制台错误: ${e}`)];
  console.log('');
  if (problems.length) {
    console.error(`❌ 发现 ${problems.length} 个问题：`);
    problems.forEach(p => console.error('  - ' + p));
    console.error(`截图目录：${path.relative(root, ARTIFACTS)}`);
    process.exit(1);
  }
  console.log(`✅ 点测通过，无 JS 异常。截图 ${shots.length} 张 -> ${path.relative(root, ARTIFACTS)}`);
})().catch(async err => {
  console.error('❌ 点测失败:', err.message);
  process.exit(1);
});
