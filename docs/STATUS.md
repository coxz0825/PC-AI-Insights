# 系统状态与数据说明（2026-12-10；2026-12-28 扩国扩品更新）

> 给后续维护者/合作方看的“当前事实”，不含计划性承诺。
>
> 在线平台（GitHub Actions / Vercel / Firebase）的实时巡检快照见 [docs/ops/STATUS-LATEST.md](ops/STATUS-LATEST.md)，运维与防丢失约定见 [docs/ops/MAINTENANCE.md](ops/MAINTENANCE.md)。
>
> **2026-12-28 最新状态（16:55 刷新后）**：Firebase `calibratedMap` 共 **28,173 行**（较 12-10 的 25,207 增加 2,966 行）；有实价品牌 **13** 个（新增三星、Surface、MSI）；前端国家/地区 **43** 个（新增 29 个）。Apple 23 国、华为 14 国、荣耀 10 国、OPPO 22 国、一加 15 国、realme 3 国（中国/印度/埃及）、小米 2 国（中国/印度）、三星 1 国（印度 Galaxy Tab）、Surface/MSI 法国官方样本。采集器与定时任务已在 `price_sync.yml` 6.6–6.9 以及 `tools/scrape-*.js` 接入；2026-12-28 16:55 刷新后前端已核验槽位 **19,401 / 19,720**，仍有 **319** 个待抓取/未公开槽位（集中在华为中国摄像头、Apple 日本屏幕等），待抓取清单自动结案 unresolved 7 条、gapIssues 1 条，余 84 条 unresolved 为官网未公开/动态页。详见 [README](../README.md) 与 [price-sources 扫描报告](price-sources/SCAN-2026-12-28.md)。

## 1. 数据规模

| 指标 | 数值 |
|---|---|
| 价格键总数 | 28,173 |
| 活跃（有实价可展示，2026-12-28 16:55 刷新后） | 24,861 |
| 历史/隐藏/未售（merged/legacy/superseded/unavailable/notSold） | 3,312 |
| 有实价品牌 | 13（华为、Apple、荣耀、小米、联想、OPPO、一加、三星、vivo、realme、华硕、Surface、MSI） |
| 国家/地区 | 前端 43 个；Firebase 键空间 43 个均有价格/归档记录 |
| 跨国品牌 | 华为 14、Apple 23、荣耀 10、OPPO 22、一加 15、小米 2、realme 3、三星 1（印度）等 |
| 官网价（售价区间数据） | 约 1,700 台 |

## 2. 数据来源（可公开访问）

| 品牌 | 备件价来源 | 官网价来源 |
|---|---|---|
| 华为 | CCPC 接口（14 国） | 官网产品页内嵌价格 |
| Apple | OLS 估价接口（10 国） | 购买页首屏价（9 条产品线） |
| 荣耀 | 荣耀目录接口（国内 + 欧洲 4 国） | 官网列表卡片 |
| OPPO / 一加 / realme | 分区 JSON 接口（法/西/德/意/马/阿联酋/菲/日/墨等） | 无（商城接口非公开） |
| 小米 | 官网物料价 DOM（国内） | 少量媒体/官方首发价 |
| vivo | 官网接口（国内） | 少量官网上市价 |
| 联想 / 华硕 | 官方 SN 查询（需整机号） | 少量媒体首发价 |

无公开价源的：小米海外、OPPO/vivo 海外、联想/华硕海外、三星。

## 3. 数据规则

- 价格变动写入历史锚点（同日只保留一条，最多 12 条）；
- 改名/合并保留旧行并标记 `merged`，不删除；
- 官网明确“未公布/下架”的，标记 `unavailable` 或机型 `isOffline`，不展示；
- 售价区间按“中国首发价（缺失用官网当前价）”，每 1000 元一档；未知则不参与分档。

## 4. 自动化

- GitHub Actions（`.github/workflows/price_sync.yml`）：每日采集 → 体检 → 覆盖率 → 官网价（华为/Apple/荣耀）→ 快照 → 研报兜底；各数据步骤 `continue-on-error`。
- Vercel Cron（`api/trigger.js` + `vercel.json`）：UTC 20:30 触发研报、21:45 触发价格，解决 GitHub 定时丢窗口。
- 海外周任务（`overseas_weekly.yml`）：华为 13 国 + Apple 10 国 + OPPO/一加 6 国 + 荣耀 4 国。

## 5. 运维工具

| 命令 | 作用 |
|---|---|
| `npm run audit` | 数据体检（结构/价格/重复/官网价） |
| `npm run coverage:dashboard` | 品牌×国家×品类覆盖率与真实缺口 |
| `npm run list:gaps` | 逐台列出完全无记录的机型 |
| `npm run merge:dups` | 合并仅大小写/空白差异的重复机型 |
| `npm run coverage` | 品牌×国家价格键矩阵 |
| `node tools/cloud-ops.js backup/list/restore/log` | 快照、回滚、操作日志 |
| `node tools/backfill-hw.js <国家>` | 华为缺口机型补抓 |
| `node tools/mark-unpublished-hw.js <国家>` | 标记官网未公布价 |
| `node tools/link-launch-prices.js <json>` | 媒体首发价 → 机型库匹配写入 |

## 6. 已知边界

- 前端整包约 12MB，冷启动 40–60 秒（缓存后约 3 秒）；
- GitHub 定时不可靠，已由 Vercel Cron 兜底；
- 售价区间仅覆盖约 1,700 台（其余显示“未知”，不编造）；
- 联想/华硕机型覆盖受限于已收集的 SN 数量。
