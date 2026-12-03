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

想验证「方案一：直连 XHR」，把 F12 抄到的接口填进 `config/xhr_endpoints.json`（从模板复制），
再 dry-run 一次，日志里应出现 `[XHR直连成功]`。抓取与填写步骤见 4.1。

## 4.1 方案一：官网 XHR 接口怎么抓、怎么填

目标：让脚本绕过 Playwright，直接请求官网后台的 JSON 接口，一次就能拉回全品类报价。

### 第 1 步：找到"带价格的那条请求"

1. Chrome 打开官网备件价页面（例：`https://consumer.huawei.com/cn/support/sparepart-price/`）；
2. `F12` → **Network** → 筛选 **Fetch/XHR** → 清空记录；
3. 在页面上正常操作一次：点品类 → 选机型 → 选颜色/配置（这一步才会触发后台查询）；
4. 在请求列表里逐条点开 **Preview / Response**，找返回 JSON、且能看到「备件名 + 价格」的那条；
   - 小技巧：`Ctrl+F` 搜一个你在页面上看到的价格数字（比如 `599`），能搜到的那条基本就是；
   - 优先选**不需要登录**就能返回数据的接口，带 Cookie/签名的接口几天就过期。

### 第 2 步：把 cURL 翻译成 JSON 配置

右键该请求 → **Copy → Copy as cURL**，然后对照下表：

| cURL 里的部分 | 填到 `xhr_endpoints.json` 的字段 |
|---|---|
| `curl 'https://...'` | `url` |
| `-X POST`（没有就是 GET） | `method` |
| `-H 'Referer: https://...'` | `headers.Referer` |
| `-H 'Content-Type: application/json'` | 脚本会自动补，可省略 |
| `--data-raw '{"pageNum":1,...}'` | `body`（JSON 对象；表单编码就原样放字符串） |

**不要**抄 `Cookie`、`Authorization`、`x-csrf-token` 这类会过期或泄露的头部。

### 配置字段说明

| 字段 | 必填 | 说明 |
|---|---|---|
| `url` | 是 | 接口地址（含 query 参数） |
| `method` | 否 | `GET` / `POST`，默认 GET |
| `body` | 否 | POST 的请求体（JSON 对象；表单编码就放字符串） |
| `headers` | 否 | 一般只需要 `Referer` |
| `fallbackModel` | **响应里没有机型时必填** | 归档用的机型名，**必须和前端机型下拉里的全名一致**（否则数据会挂到另一个 key 上、页面看不到） |
| `fallbackCategory` | 建议填 | `笔记本` / `平板` / `二合一` / `台式机` / `显示器` / `打印机` / `配件类`，决定部件归一化规则 |

> 华为这类"按机型查询"的接口，响应体里**不带机型名**，所以 `fallbackModel` 必填；一个机型一条配置。

### 自动编目：从官网目录树枚举全部 SKU

华为这类站点有「设备分类树」接口，可以自动枚举所有机型，不用手工抄 SKU：

```json
"catalog": {
  "baseUrl": "https://ccpce-cn.consumer.huawei.com/ccpcmd/services/dispatch/secured/CCPC/EN/ccpc",
  "rootProductId": "CMCG10000001",
  "categories": ["笔记本", "平板", "显示器"],
  "maxSkus": 1200,
  "maxRequests": 3500,
  "refreshDays": 7
}
```

脚本会走 lv2 品类 → lv3 系列 → lv4 产品 → lv5 配置 → lv6 具体 SKU（lv6 的 productId 就是 skuCode），
把结果写回云端 `xhrEndpoints.skuCatalog`，然后按 `{sku}` 模板批量查价。

- 编目默认 7 天刷新一次（monthly 模式强制刷新）；
- 单轮查价数量由 `maxSkusPerRun` 控制，按「最久未查」轮转，品类多也不会饿死后面的；
- 查不到的 SKU 会记进 failReasons，不会污染已有价格。

### 批量：一台接口查多台机型

很多官网的价格接口是「一个 skuCode 查一台」。把 body 里的 skuCode 写成 `{sku}` 占位符，再配 `skuCatalog`，脚本就会逐台请求、按各自机型名归档：

```json
{
  "华为__中国": {
    "url": "https://.../queryMaterialPrice/1000",
    "method": "POST",
    "body": { "countryCode": "CN", "languageCode": "zh-cn", "siteCode": "zh_CN", "skuCode": "{sku}", "timeZone": "GMT+08:00" },
    "fallbackModel": "默认机型名（catalog 条目没写 model 时用）",
    "fallbackCategory": "笔记本",
    "maxSkusPerRun": 60,
    "skuCatalog": [
      { "sku": "53014HSC", "model": "HUAWEI MateBook X Pro 微绒典藏版 Linux版 酷睿 Ultra U7 集显 16GB+1TB 触屏" }
    ]
  }
}
```

skuCatalog 不用手写也行：脚本用 Playwright 点机型时会从请求体里读到 `skuCode`，自动把「sku ↔ 机型名」写进云端 `xhrEndpoints.skuCatalog`，下一轮就能无浏览器批量直连。

### 真实样例：华为备件接口

响应是嵌套结构（部件名在父节点、价格在子数组），脚本已经能直接解析：

```json
{ "responseData": { "serviceMaClassifyList": [ {
  "classifyName": "键盘组件",
  "itemTypeInfoList": [ {
    "sparePartTypeLocalDesc": "键盘组件",
    "serviceItemPrice": [ { "price": "999", "labourCost": "80", "totalPrice": "1079" } ]
  } ]
} ] } }
```

解析结果（`npm run check:xhr -- --live` 会打印）：

```
✔ 华为__中国: HTTP 200 · 解析 13 条
    e.g. 键盘组件 | 键盘/C壳 | CNY 999 → CNY 999
```

对应配置：

```json
{
  "华为__中国": {
    "url": "https://consumer.huawei.com/cn/support/api/sparePart/query?...",
    "method": "POST",
    "body": { "modelCode": "..." },
    "headers": { "Referer": "https://consumer.huawei.com/cn/support/sparepart-price/" },
    "fallbackModel": "MateBook X Pro 2024 酷睿Ultra9 [32GB+2TB / 拂晓粉]",
    "fallbackCategory": "笔记本"
  }
}
```

价格取 `price`（备件价），`labourCost` 记为人工费，`totalPrice` 不重复计；同一部件有"优惠价/全新"两个价位时保留页面第一条。

### 第 3 步：填写并自检

```powershell
copy config\xhr_endpoints.template.json config\xhr_endpoints.json
# 编辑 config\xhr_endpoints.json，只填你抓到的站点，其余 url 留空即可
npm run check:xhr              # 只校验格式，不发请求
npm run check:xhr -- --live    # 真实请求一次，并用采集端同一套解析器数条数
```

理想输出：

```
共 12 条配置：可直连 1 条，空 url 11 条
  ✔ 华为__中国: HTTP 200 · 320ms · 812.4 KB · 解析 3261 条
      e.g. MatePad Pro 13.2英寸 2025 | 屏幕总成 | CNY 5199 → CNY 5199
✅ 全部接口可用
```

### 第 4 步：让采集脚本用上

```powershell
npm run scrape:dry -- --brands 华为
```

日志里出现 `[XHR直连成功] ... 提取 N 条真实报价` 就说明通了。

### 常见问题

| 现象 | 原因 / 处理 |
|---|---|
| 返回 HTML 而不是 JSON | 被风控或需要登录：换接口、补 `Referer`，或改本地 `HEADLESS=false` 跑 |
| 请求 403 / 412 | 需要 Cookie 或签名，不适合直连；这类站点继续用 Playwright 嗅探 |
| 解析 0 条 | 字段名不常见：把响应 JSON 前 2KB 发我，加一条字段映射即可 |
| 只能按机型查 | 一条接口对应一个机型：先填 `fallbackModel` 固定机型，或继续用嗅探自动发现 |
| 只返回第一页 | 当前实现只请求一页：把 `body` 里的 `pageSize` 调大（如 200/500） |
| 提交到仓库后 Actions 用不了 | `config/xhr_endpoints.json` 默认在 `.gitignore` 里；确认无 token 后删掉该行再提交 |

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
