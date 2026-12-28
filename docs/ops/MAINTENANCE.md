# 运维、备份与数据防丢失手册

> 最后人工核验：2026-12-28（Asia/Shanghai）。日常自动巡检结果见 [STATUS-LATEST.md](STATUS-LATEST.md)。

## 1. 线上拓扑（谁在维护谁）

| 环节 | 位置 | 维护方式 |
|---|---|---|
| 代码源 | GitHub `coxz0825/PC-AI-Insights`（public，默认分支 `main`） | 本机 git push；只有所有者 `coxz0825` 一名协作者（admin/push） |
| 前端站点 | <https://pc-ai-insights.vercel.app> | Vercel 监听 `main` 自动生产部署（GitHub deployment 状态 `Vercel: success`） |
| 价格/研报数据 | Firebase Realtime Database `pc-ai-insights-default-rtdb` → `artifacts/1_676319801033_web_fe725fd11529ebef886718` | Actions 采集脚本增量写回；只读公开 |
| 云端定时采集 | `.github/workflows/price_sync.yml`（每天两窗口）、`daily_report.yml`（每天多窗口兜底）、`overseas_weekly.yml`（每周） | GitHub Actions 原生 schedule，全部 `active` |
| 在线巡检 | `.github/workflows/status_refresh.yml`（每周一 02:15 UTC） | 只读巡检后把结果写入 `docs/ops/`，由 `github-actions[bot]` 提交，保证仓库持续有活动 |
| 定时兜底（规划） | `api/trigger.js` + `vercel.json` 的 Vercel Cron | 需要 Vercel 项目环境变量 `GITHUB_TOKEN` / `REPO`；在 Vercel 控制台确认并查看 Cron 日志 |

## 2. 凭据在哪里（不写进仓库）

- **Git 推送**：本机 Windows 凭据管理器目标 `git:https://github.com`（账号 `coxz0825`，经典 PAT，scopes：`repo`、`workflow`、`gist`）。可用 `git credential fill` 验证；不要导出到任何文件。
- **GitHub Actions**：仓库 Settings → Secrets and variables → Actions 中管理（目前仅 `DEEPSEEK_API_KEY`；`price_sync.yml` 里引用的 `GEMINI_API_KEY` 尚未配置，为空时脚本走其它回退通道）。
- **Vercel**：项目 `229745703-3866s-projects/pc-ai-insights`，登录走 GitHub 账号；项目环境变量 `GITHUB_TOKEN`、`REPO`、`CRON_SECRET` 需在控制台查看/维护。
- **Firebase**：`config.js` 里的 Web 配置是公开信息；数据库规则见 `firebase/database.rules.json`。前端只存口令摘要。

## 3. 数据防丢失铁律（2026-12-25 事故教训）

事故：工作区曾放在 `D:\DEEPSEEK\...`（DSH 安装目录）内，2026-12-25 DSH 自动更新重装安装目录，把整个工作区递归清空且不进回收站。

1. **工作区绝不能放在程序安装目录**（如 `D:\DEEPSEEK`）；当前独立位置示例：`D:\coxz\AI\001 insights`。
2. **三类副本缺一不可**：GitHub 公共仓库（代码/文档/运维脚本）、GitHub 私有归档仓库（恢复版研究报告与 `_build` 源码、文件清单）、本机独立备份目录（带时间戳 zip + git bundle）。另保留 C: 盘恢复副本。
3. **每次改动先本地 `npm test`，推送后再看线上**：Vercel 部署状态、`docs/ops/STATUS-LATEST.md` 的 `index.html` SHA-256 比对。
4. **不把本地空/旧状态整包写回 Firebase**：先用 `node tools/cloud-ops.js list` 看云快照；变更前 `node tools/cloud-ops.js backup --note "说明"`；需要回滚用 `restore`。
5. 云端快照默认只保留最近 5 份、约 1 天轮换；真正的长期留存靠私有归档仓库与本地 zip。
6. 不把 token、密码、Cookie 或包含个人路径的取证报告提交到公开仓库。

## 4. 每周巡检（本地，建议周一上午）

```powershell
cd 'D:\coxz\AI\001 insights\PC-AI-Insights'
git pull --ff-only origin main        # 取回 github-actions[bot] 的巡检快照
npm test                              # 语法/一致性/解析器/4 个工作流自检
git log -3 --oneline
Get-Content docs\ops\STATUS-LATEST.md -Encoding UTF8
```

随后确认：

1. GitHub Actions 最近成功运行时间不超过 36 小时（海外周更不超过 9 天）；
2. <https://pc-ai-insights.vercel.app> 返回 200，HTML 与仓库 `index.html` 的 SHA-256 一致；
3. Firebase `priceMonitor.lastSyncAt` 在 36 小时内、`backups` 最新一份在 48 小时内、`reports` 最新一期在 36 小时内；
4. 在独立备份目录生成新的工作区 zip 与 `git bundle`，私有归档仓库同步新资料后推送。

## 5. 恢复步骤

1. `git clone https://github.com/coxz0825/PC-AI-Insights.git`（或从私有归档的 `snapshots/*.bundle` 恢复完整历史）。
2. 研究资料从私有归档仓库的 `materials/` 取回；DOCX/XLSX 可用 `_build` 源码重新生成。
3. 前端直接读取线上 Firebase；本地不需要也不应该覆盖云端价格库。
4. 如需重新生成文档：使用带 `python-docx`、`openpyxl` 的 Python 运行 `materials/_build/build_*.py`；其中 `probe_result.json` 是 2026-12-28 重跑值，不等同于 2026-12-07 原始探测快照。
5. 核对 `SHA256SUMS.txt` 与恢复后的文件一致后再继续工作。
