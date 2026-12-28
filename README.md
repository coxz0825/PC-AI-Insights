# PC-AI-Insights

平板 / PC 行业研报 + 跨国备件价格监控。纯静态前端（Vue 3 CDN）+ Firebase Realtime Database + 多个 GitHub Actions 采集/巡检任务，无构建步骤。

线上：<https://pc-ai-insights.vercel.app>

## 目录结构

| 路径 | 作用 |
|---|---|
| `index.html` | 整个前端（单文件 Vue 3）：宏观研报看板 / 部件价格监控 / 行业日历 / 管理后台 |
| `config.js` | Firebase Web 配置（缺省时前端使用内置配置） |
| `auto_task.js` | 每日研报生成（DeepSeek），写入 `reports/<日期>` |
| `price_scraper.js` | 备件价格采集：XHR 直连 → Playwright 嗅探 → 大模型联网核验 → 增量写回 |
| `.github/workflows/daily_report.yml` | 每天 08:00（北京时间）跑研报 |
| `.github/workflows/price_sync.yml` | 每天 08:30 跑价格采集（每月 1 号全量，其余补缺） |
| `config/base_models.json` | 由前端基础机型库导出，供采集端按「机型 × 国家 × 部件」排队 |
| `config/xhr_endpoints.json` | **可选**：手抄的官网 XHR 接口，填了就走方案一直连 |
| `tools/` | 一致性校验 / 机型库导出 / 解析器冒烟 / 工作流结构 / 本地服务 / 自动点测 |
| `scripts/run-local.ps1` | 本机跑采集（住宅 IP，绕开机房封锁） |
| `TESTING.md` | 本地测试流程与上线前检查清单 |

## 部件体系

前端的 `PM_CATEGORY_PARTS` 与采集端的 `CATEGORY_PARTS` 必须完全一致，由 `tools/check-consistency.js` 强制校验。

| 品类 | 部件数 | 部件 |
|---|---|---|
| 平板 | 9 | 屏幕总成、主板、电池、后盖/外壳、摄像头、充电口/小板、硬盘(SSD/存储)、内存、扬声器/麦克风 |
| 笔记本 | 11 | 屏幕总成、主板、电池、键盘/C壳、风扇/散热模组、电源适配器、硬盘(SSD)、内存、后壳/D壳、摄像头、扬声器/网卡 |
| 二合一 | 11 | 屏幕总成、主板、电池、磁吸键盘、支架/后盖、硬盘(SSD)、内存、摄像头、扬声器/麦克风、充电口/小板、电源适配器 |
| 台式机 | 8 | 主板、电源模块、散热器/风扇、内存、硬盘(SSD)、显卡/扩展卡、机箱/后壳、扬声器/网卡 |
| 显示器 | 7 | 屏幕面板、驱动主板、电源板、底座支架、后壳/外壳、摄像头、接口/线缆 |
| 打印机 | 9 | 打印头/喷头、硒鼓/粉盒、定影组件、扫描模组、进纸组件、主板、电源板、后壳/外壳、内存 |
| 配件类 | 4 | 配件本体换新、笔尖/替换头、接收器/线缆、键帽/转轴 |

改名兼容：`PM_PART_ALIASES` 把旧部件名映射到现行名字，避免历史已入库实价丢失；被"拆分"的部件（如台式机 `内存/SSD模组` → `内存` + `硬盘(SSD)`）不继承，必须重新采集。官网其他叫法会以「扩展」标签兜底展示，不会静默丢弃。

## 定时触发（Vercel Cron，兜底 GitHub 调度）

GitHub Actions 的 schedule 经常延迟/丢窗口，因此增加 Vercel Cron：

- `api/trigger.js`：受保护的服务端函数，调用 GitHub `workflow_dispatch`；
- `vercel.json`：每天 UTC 20:30 触发研报、21:45 触发价格采集。

部署前在 Vercel 项目环境变量中配置：

| 变量 | 说明 |
|---|---|
| `GITHUB_TOKEN` | 具备 repo/workflow 权限的 GitHub Token |
| `REPO` | 例如 `coxz0825/PC-AI-Insights` |
| `CRON_SECRET` | 可选，手动调用时的校验串 |

配置后即使 GitHub 定时不触发，Vercel 也会每天把任务推起来。

## 数据采集

### 方式一：GitHub Actions（默认）

仓库 Secrets 里配置 `DEEPSEEK_API_KEY`、`GEMINI_API_KEY`，`price_sync.yml` 每天自动跑；也可在 Actions 页面手动 `Run workflow`，填 `scrape_mode` / `target_brands`。

### 方式二：本机定时跑（推荐用于国内官网）

机房 IP 常被 Akamai / Cloudflare 拦，办公室/住宅网络成功率高得多：

```powershell
.\scripts\run-local.ps1 -Mode monthly_full
# 首次调接口时开真浏览器看它点了什么
.\scripts\run-local.ps1 -Headful
```

配合 Windows 任务计划程序，每月 1 号定时执行即可，结果照样写回同一个 Firebase。

### 方案一：直连官网 XHR（最稳，优先做这个）

1. 浏览器打开官网备件价页面，F12 → Network → Fetch/XHR；
2. 点一次机型，找到返回价格 JSON 的那条请求，复制 URL / Method / Body；
3. 复制 `config/xhr_endpoints.template.json` 为 `config/xhr_endpoints.json`，键名用模板里预置的 id（如 `华为__中国`）；
4. 之后脚本每次先直连该接口，失败才回退 Playwright，Playwright 失败再回退大模型核验。

探测到的接口也会自动回写云端 `xhrEndpoints`，下次无需人工再填。

采集脚本有单轮预算（默认 45 分钟，`RUN_BUDGET_MS` 可调）：到点不再开新任务，先把已抓结果增量写回云端再退出；每 10 条也会落盘一次，所以即便 Actions 被取消也不会一条不剩。

## 本地校验

```bash
npm test                          # 一键自检：语法 / 部件一致性 / 解析器 / 工作流结构
npm run serve                     # 本地预览 http://127.0.0.1:5173/index.html
npm run smoke                     # 浏览器自动点测（需 playwright），截图到 test-artifacts/
npm run scrape:dry -- --brands 华为  # 采集演练，不写云端
```

改完 `index.html` 或 `price_scraper.js` 至少跑一遍 `npm test`。完整流程见 [TESTING.md](TESTING.md)。

## 在线巡检与灾备

- `.github/workflows/status_refresh.yml`：每周一 02:15 UTC 只读巡检 GitHub Actions / Vercel / Firebase，并把结果写入 [docs/ops/STATUS-LATEST.md](docs/ops/STATUS-LATEST.md) 与 `docs/ops/status.json`（同时让仓库保持每周提交活动）；
- [docs/ops/MAINTENANCE.md](docs/ops/MAINTENANCE.md)：线上拓扑、凭据位置、防丢失铁律、每周巡检清单与恢复步骤；
- 本地复核可运行 `npm run status:refresh`（只读，不需要写权限）；
- 工作区与研究报告不要放在程序安装目录内；研究报告、数据底稿与 `_build` 源码保存在仅所有者可见的私有归档仓库，并另存本机时间戳备份。

## 海外覆盖（公开价源）

海外是否有价，取决于厂商是否公开价目，**与当地是否销售无关**。下表是经实际核查（URL/接口/状态码）的结论，证据见 `config/overseas_coverage.json`。

> 2026-12-28 已完成扩国扩品：前端国家/地区从 14 → **43**，有实价品牌从 10 → **13**（新增三星印度、Surface、MSI）。下表为当前自动采集口径。

| 品牌 | 有公开备件价的国家/地区 | 说明 |
|---|---|---|
| 华为 | 14 | 自建 CCPC 接口，按站点语言返回本地部件名 |
| Apple | 23 | OLS 估价接口（原 10 + 新增 en-gb/en-ca/en-au/en-sg/en-in/de-ch/nl-nl/sv-se/en-ie/zh-hk/zh-tw/ko-kr/en-nz） |
| 荣耀 | 10 | 中国 + 法德西意 + 比利时/波兰/捷克/匈牙利/斯洛伐克；`tools/scrape-honor-catalog.js` |
| 小米 | 中国 + 印度 | 印度官方 JSON（`tools/scrape-xiaomi-in.js`）；欧洲官方 Spare-Parts 商城（HU 等）已探测未接入自动采集 |
| OPPO | 22 | 原 9 国 + 印尼/泰国/越南/新加坡/新西兰/台湾/瑞典/波兰/罗马尼亚/希腊/葡萄牙/比利时/丹麦/芬兰等；`tools/scrape-oppo.js` |
| 一加 | 15 | 原 5 国 + 瑞典/波兰/罗马尼亚/希腊/葡萄牙/比利时/奥地利/丹麦/芬兰/挪威；与 OPPO 共用接口 |
| realme | 中国 + 印度 + 埃及 | 印度独立 API（`tools/scrape-realme-in.js`）；埃及由 OPPO 接口采集 |
| 三星 | 印度 | Galaxy Tab 45 款官方参考价（`tools/scrape-samsung-in.js`）；Galaxy Book 暂无公开价 |
| 联想 | 中国 | 另有海外 Lenovo Parts Lookup 公开价源已发现，尚未接入自动采集 |
| vivo / 华硕 | 中国 | vivo 海外只有手机；华硕海外仍需 SN |
| Surface（微软）/ MSI | 法国（官方价样本） | 新品牌对比组；Surface Laptop 13 英寸 6 项、MSI Crosshair 17 C12VG 电池 1 项，见 `config/manual_verified_prices.json` |
| 惠普 / 戴尔 / AOC / Google | 暂未自动采集 | HP Parts Store、Dell 官方店有公开价但需机型/料号映射；AOC 无公开料价；Google 无免序列号价表 |

**页面展示口径**：没有采集到数据的国家显示「未覆盖」，含义是"暂无公开备件价"，不是"未上市"。

**最新突破扫描（2026-12-28）**：用 dsh-ego-browser 实测全部厂商后找到的新官方价源见 [docs/price-sources/SCAN-2026-12-28.md](docs/price-sources/SCAN-2026-12-28.md)，证据 JSON 在 `docs/price-sources/evidence/2026-12-28/`；浏览器工具（dsh-ego-browser 与 Kimi 扩展）用法见 [docs/ops/BROWSER-TOOLS.md](docs/ops/BROWSER-TOOLS.md)。

**客户有限查询地址**：除本平台外，2026-12-28 新增第三方参考源「价格监控作战台」<http://120.76.40.182:4173/>（HTTP 明文、公开只读视图、覆盖中国及海外 5 市场全品类整机/SKU/服务/备件价）；定位、使用边界与离线归档见 [docs/ops/EXTERNAL-QUERY-SOURCES.md](docs/ops/EXTERNAL-QUERY-SOURCES.md)。

相关工具：

- `npm run coverage`：品牌 × 国家覆盖矩阵（一次 shallow 请求）
- `tools/gap-report.js`：按"该国该品牌实际公布过的部件"统计真实缺口
- `tools/probe-overseas.js`：批量核查海外页面/接口并写证据
- `npm run merge:dups`：合并仅大小写/全半角/空白差异的重复机型（默认演练）

海外定时任务：`.github/workflows/overseas_weekly.yml`（每周日 02:00，华为 13 国 + Apple + OPPO/一加 6 国 + 荣耀欧洲 + 快照）；新增的 Apple locale / OPPO / 荣耀地区 / 小米印度 / realme 印度 / 三星印度 / Surface 与 MSI 样本也由每日 `price_sync.yml` 自动刷新。

## 已知边界

- 华为 / 小米 / OPPO / vivo / Apple：有公开价目接口，XHR 直连最有效；
- 联想（需 MTM/SN）、惠普（PartSurfer 需 PN/SN）、戴尔（Service Tag）：官网不公开全量价表，只能靠补 SN + 大模型核验 + 人工录入；
- 前端登录口令、大模型 Key 目前保存在客户端/云端配置里，公网部署前建议改为后端鉴权。

## 安全配置

### 1. 登录口令

- 默认：超管 `admin123`、访客 `000000`（**首次登录后请在「研报模型配置 → 鉴权与白名单」里改掉**）；
- 前端只保存 **SHA-256 摘要**（`settings.passwords.adminHash / viewerHash`），后台页面不再显示明文；
- 旧数据里若还存着明文口令，页面加载时会自动转成摘要并丢弃明文字段。

> 这是纯前端口令，能挡住误入的访客，但挡不住会改前端代码的人；真正的权限要靠 Firebase 规则。

### 2. 收紧 Realtime Database 规则

默认测试规则允许**任何人匿名写库**。把 [firebase/database.rules.json](firebase/database.rules.json) 粘贴到：

> Firebase Console → Realtime Database → Rules → 发布

规则含义：读公开、**写必须已登录**（前端打开时会匿名登录，采集脚本会自动获取匿名令牌）。

更严格的版本（只允许指定账号写）：

```json
{
  "rules": {
    ".read": false,
    ".write": false,
    "artifacts": {
      "$appId": {
        "priceMonitor": {
          ".read": true,
          ".write": "auth != null && (auth.uid === '管理员UID' || auth.uid === '采集脚本账号UID')"
        }
      }
    }
  }
}
```

UID 在 Firebase Console → Authentication → Users 查看；采集脚本用 `FIREBASE_ID_TOKEN` 传入该账号令牌。

### 3. 采集脚本鉴权开关

| 环境变量 | 作用 |
|---|---|
| （默认） | 自动匿名登录，规则为 `auth != null` 时可直接写入 |
| `FIREBASE_AUTH=off` | 关闭自动登录（规则未收紧时用） |
| `FIREBASE_ID_TOKEN=...` | 指定现成令牌（规则改成 UID 白名单时用） |
| `FIREBASE_API_KEY=...` | 覆盖默认 Web API Key（公开信息） |

## 新增品牌（接入一个新官网）

一个品牌只需要三样东西：**机型/SKU 清单**、**SKU 标识**、**按 SKU 查价的接口**。
在 `config/xhr_endpoints.json` 里加一段即可（键名用 `品牌__国家`，需与 `price_scraper.js` 的 `XHR_SITE_PROFILES` 对齐）。

### 联想（已完成适配，等真实 SN 验证）

页面：<https://newsupport.lenovo.com.cn/pricesearchpc-search.html>（按主机编号查询）

```json
"联想__中国": {
  "url": "https://newsupport.lenovo.com.cn/api/SmartFault/getSmartFaultPrice?machineNo={sku}",
  "method": "GET",
  "adapter": "lenovo-smartfault",
  "fallbackCategory": "笔记本",
  "skuCatalog": [{ "sku": "你的机器SN", "model": "ThinkPad X1 Carbon Gen 12" }]
}
```

- `{sku}` 会被 `skuCatalog[].sku` 逐个替换；
- `adapter: lenovo-smartfault` 负责把「屏幕/电池/主板…」结构解析成标准部件；
- 用 `npm run check:xhr -- --live` 可先验证单个 SN 能解析出几条。

### 苹果（待抓接口）

苹果维修价页面是服务端渲染 HTML，优先走「粘贴官网文本 → AI 结构化」；若要自动化，再补 `mode: "html"` 通道。

### 联想：批量导入主机编号（SN）

```bash
npm run import:lenovo -- sns.txt            # 只校验（不写配置）
npm run import:lenovo -- sns.txt --write    # 校验并把有效 SN 写进 skuCatalog
```

- 一行一个 SN，支持 `A / B / C` 这种一条里写多个；
- 校验会调 `drive_query`（反查机型/品类）和 `getSmartFaultPrice`（是否有价目）；
- 无效的会注明原因（`系统忙请稍后` = SN 无效或过期，`input error` = 格式不对，`没有服务BOM信息` = 该机无服务 BOM）；
- 报告写在 `test-artifacts/lenovo-sn-report.json`，包含每个 SN 的机型、品类、部件数。

## 数据安全：备份 / 回滚 / 操作日志

云端数据不再“只写不备”。所有变更都带时间戳，并保留可回滚的快照：

```bash
node tools/cloud-ops.js backup --note "说明"   # 生成快照（默认保留最近 5 份）
node tools/cloud-ops.js list                   # 查看快照
node tools/cloud-ops.js restore <时间戳>       # 回滚到指定快照
node tools/cloud-ops.js log "操作说明"         # 记一条操作日志
```

- 快照位置：`artifacts/<appId>/backups/<时间戳>`，含 `calibratedMap`、`customModels`、`dailyChecks`；
- 操作日志：`artifacts/<appId>/opLog/<毫秒时间戳>`，记录备份、回滚、清理动作；
- 旧快照按保留策略清理时**也会写日志**（`backup_prune`），价格数据本身不会被删除；
- 删除价格行属于敏感动作：超过 10 条的删除必须说明原因并单独授权；10 条以下的错误修正可直接处理，但同样写日志。
