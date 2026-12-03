# 本地测试流程

> 目标：改完页面先在本地跑通、点完，再推 GitHub / Vercel。
> 本地预览读取的是**线上 Firebase 的真实数据**（只读）；测试期间不要点任何「保存 / 同步」按钮。

## 0. 前置

```powershell
node -v      # 需要 >= 18（推荐 20/22）
git status   # 确认改动都在工作区
```

## 1. 一键自检（30 秒，不联网）

```powershell
npm test
```

会依次检查：

| 项 | 内容 |
|---|---|
| 关键文件完整性 | index.html / config.js / 两个 workflow / base_models.json / 示例配置 / README |
| index.html 内联模块语法 | 抽取 `<script type="module">` 交给 `node --check` |
| price_scraper.js 语法 | `node --check` |
| 部件体系与机型库一致性 | 7 品类部件表前后端逐项比对、别名可解析、色板容量、39 款机型同步 |
| 解析器冒烟 | 官网 JSON → 标准部件名（8 条样例 + 去重 + 无机型拦截） |
| 工作流结构 | 防止 `price_sync.yml` 缩进再次被吞（上次 9 次运行全失败就是它） |

全绿再往下走。

## 2. 本地预览（手动点测）

```powershell
npm run serve
# 打开 http://127.0.0.1:5173/index.html
```

零依赖静态服务器，不做任何构建；改完 `index.html` 直接刷新即可（`Cache-Control: no-store`）。

**手动检查清单**

| 位置 | 看什么 |
|---|---|
| 宏观研报看板 | 能载入历史研报、日期前后切换、摘要/模块/生态三块有内容、意图分布图 |
| 价格监控 › 总览 | 12 厂商 × 13 国覆盖矩阵，颜色分级正常 |
| 价格监控 › 比价矩阵 | 选机型后跨国价格、价差、跨境到手估算 |
| 价格监控 › 价格走势 | **11 条部件曲线不撞色**、整机参考价虚线、下方锚点表 |
| 价格监控 › 调价记录 | 分页、涨跌颜色 |
| 价格监控 › 清单浏览 | 分页、官网实价链接 |
| 价格监控 › 全量价格总表 | 新增部件（硬盘/内存/后壳/摄像头/显卡）能筛出来；「扩展」标签；⚠遗留面板 |
| 价格监控 › 官网网址与技术库 | 12 × 13 = 156 行、可筛选 |
| 行业日历归档 | 月份切换、有研报的日期可点、备注 |
| 研报模型配置 | 只检查渲染；**不要点 Deploy Changes** |
| 审计安全日志 | 分页正常 |

**测试期间不要点**：`保存云端`、`全部同步云端`、`Deploy Changes`、`批量 SN 查价`、`AI 新增机型`、`启动遍历查找`、`API 校准`、`补齐`、`Playwright 调度` —— 这些都会写线上数据库或调用付费 API。

## 3. 自动点测（可选，推荐）

一次性安装：

```powershell
npm i -D playwright
npx playwright install chromium
```

然后：

```powershell
npm run smoke            # 无头模式
npm run smoke -- --headed  # 可视化看着它点
```

脚本会：起本地服务 → 注入登录态（跳过登录，不写审计日志）→ 依次点 5 个主页签 + 10 个价格子页签 →
校验走势图 canvas、部件下拉包含新增部件 → 收集 JS 异常 → 截图到 `test-artifacts/`。

有页面异常或未捕获报错就以非 0 退出；网络类报错（Firebase 权限、CDN）会被忽略。

## 4. 采集脚本 dry-run（不写云端）

```powershell
npm run scrape:dry -- --brands 华为
# 或
$env:DRY_RUN='1'; $env:TARGET_BRANDS='华为'; $env:MAX_API_PER_RUN='3'; node price_scraper.js
```

- `--dry-run` / `DRY_RUN=1`：照常抓取、解析、合并，最后**跳过写回 Firebase**，只打印统计；
- `MAX_API_PER_RUN=3`：把大模型核验压到 3 条，方便几分钟内跑完；
- `RUN_BUDGET_MS=600000`：单轮总预算（默认 45 分钟）。到点不再开新任务，**先把已有结果增量写回云端再退出**；
- `SNIFF_TIMEOUT_MS` / `MAX_MODELS_PER_CATEGORY` / `MAX_CLICK_CATEGORIES`：单站点嗅探上限与每类点选数量（默认 120s / 4 / 4）；
- `HEADLESS=false`：开真浏览器，肉眼观察它在点哪个品类/机型（调试 XHR 接口时最有用）；
- 需要 Playwright（与第 3 步同一份依赖）。

想验证「方案一：直连 XHR」，把 F12 抄到的接口填进 `config/xhr_endpoints.json`（从 `.example.json` 复制），
再 dry-run 一次，日志里应出现 `[XHR直连成功]`。

## 5. 测试通过后上线

```powershell
git add -A
git commit -m "feat: ..."
git push origin main
```

- Vercel：push 后自动重新部署静态页面；
- GitHub Actions：用同一份 `price_scraper.js`，先在 Actions 页面手动 `Run workflow`（`scrape_mode=monthly_full`）跑一次，确认变绿再交给 cron；
- 记得仓库 Secrets 里要有 `DEEPSEEK_API_KEY` / `GEMINI_API_KEY`。

## 6. 常见问题

| 现象 | 处理 |
|---|---|
| `npm run smoke` 报未安装 playwright | 按第 3 步装依赖；CI 不需要它 |
| 页面停在登录界面 | 未注入登录态（如手动打开），直接用口令登录即可；smoke 脚本会自动注入 |
| 页面底部显示「DB: 仅本地缓存」 | Firebase 权限/网络问题，页面仍可看本地缓存数据 |
| 端口 5173 被占用 | `$env:PORT=8080; npm run serve` |
| 部件下拉没有新部件 | 跑 `npm test`，确认部件表一致；浏览器强刷（Ctrl+F5） |
