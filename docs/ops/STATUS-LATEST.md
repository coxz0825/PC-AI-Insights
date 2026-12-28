# 在线平台最新巡检快照

> 由 `.github/workflows/status_refresh.yml` 自动生成，请勿手工编辑。生成时间：2026-12-28T08:58:18.878Z（北京时间 2026/12/28 16:58:18）。

**总体状态：✅ 正常**

## 1. GitHub 仓库与工作流

- 仓库：[`coxz0825/PC-AI-Insights`](https://github.com/coxz0825/PC-AI-Insights)（公开，默认分支 `main`，最近 push 2026-12-28T08:56:40Z）
- 最新提交：`c5f7f41` 2026-12-28T08:56:37Z · coxz0825 · feat(price): 冻结总览厂商列与国家表头，紧凑排版并优化矩阵索引；刷新最新价格

| 工作流 | 文件 | 状态 |
|---|---|---|
| 晨间宏观研报自动化引擎 | `.github/workflows/daily_report.yml` | active |
| 海外备件价周更（华为 13 国 + Apple 10 国） | `.github/workflows/overseas_weekly.yml` | active |
| 备件价格采集与云端校准引擎 (月度全量 + 每日缺漏补抓) | `.github/workflows/price_sync.yml` | active |
| 在线平台巡检与状态刷新（每周） | `.github/workflows/status_refresh.yml` | active |

| 关键任务 | 最近成功完成（UTC） | 结论 | 触发 | 距今天数 | 链接 |
|---|---|---|---|---|---|
| 晨间宏观研报 | 2026-12-28T08:41:37Z | ✅ 新鲜 | schedule | 0.01 | [run](https://github.com/coxz0825/PC-AI-Insights/actions/runs/52258833843) |
| 备件价格采集与校准 | 2026-12-28T07:47:40Z | ✅ 新鲜 | schedule | 0.05 | [run](https://github.com/coxz0825/PC-AI-Insights/actions/runs/52246272573) |
| 海外备件价周更 | 2026-12-26T21:24:59Z | ✅ 新鲜 | schedule | 1.48 | [run](https://github.com/coxz0825/PC-AI-Insights/actions/runs/52009468400) |

## 2. Vercel 线上站点

- 站点：<https://pc-ai-insights.vercel.app>
- 首页 HTTP 200，306817 字节；SHA-256 `ea8471738f58cbd0caaa4a4554bb289f9af0404f8d992fd4a2f84eacee92f3ea`
- 与本地 `index.html` 比对：✅ 完全一致（本地 SHA-256 `ea8471738f58cbd0caaa4a4554bb289f9af0404f8d992fd4a2f84eacee92f3ea`）
- 触发函数 `/api/trigger`：HTTP 401 → ✅ 在线

## 3. Firebase Realtime Database（价格数据）

- `lastSyncAt`：2026-12-28T08:51:45.723Z（距今 0.1h）
- `calibratedMap`：28173 行；`customModels`：3290 个；`devicePrices`（官网设备价）：1707 个
- 云快照：5 份；最新 `2026-12-28T08-36-34`（27878 行 / 3290 机型，总览优化与待抓取刷新前-2026-12-28-1630）
- 研报：145 份；最新日期 2026-12-28

## 4. 自动检查项

| 结果 | 检查项 | 实测值 |
|---|---|---|
| ✅ | GitHub 仓库可访问且未归档/未禁用 | coxz0825/PC-AI-Insights（public），默认分支 main |
| ✅ | 晨间宏观研报最近一次成功运行在 36h 内 | schedule，完成于 2026-12-28T08:41:37Z（距今 0.3h） |
| ✅ | 备件价格采集与校准最近一次成功运行在 36h 内 | schedule，完成于 2026-12-28T07:47:40Z（距今 1.2h） |
| ✅ | 海外备件价周更最近一次成功运行在 216h 内 | schedule，完成于 2026-12-26T21:24:59Z（距今 35.6h） |
| ✅ | Vercel 首页 HTTP 200 | HTTP 200，306817 字节 |
| ✅ | Vercel 线上 HTML 与仓库 index.html 的 SHA-256 一致 | ea8471738f58cbd0caaa4a4554bb289f9af0404f8d992fd4a2f84eacee92f3ea |
| ✅ | Vercel 触发函数在线（未授权 GET 返回 401） | HTTP 401 |
| ✅ | Firebase 数据有最近同步时间 | 2026-12-28T08:51:45.723Z（距今 0.1h） |
| ✅ | Firebase 最近同步在 36h 内 | 0.1h |
| ✅ | Firebase 云端快照存在且最新一份在 48h 内 | 2026-12-28T08-36-34（27878 行 / 3290 机型） |
| ✅ | Firebase 最新研报在 36h 内 | 2026-12-28（按当日 00:00 北京时间距今 17h） |

---

说明：本快照只读巡检，不会修改 Firebase 数据。`lastSyncAt` 由价格采集任务写入；快照由任务末尾的 `cloud-ops.js backup` 生成。
运维手册与恢复步骤见 [MAINTENANCE.md](MAINTENANCE.md)。
