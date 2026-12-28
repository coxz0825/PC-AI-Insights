#!/usr/bin/env node
'use strict';
// 在线平台巡检：GitHub Actions / Vercel / Firebase → docs/ops/status.json + STATUS-LATEST.md
// 用法：node tools/refresh-status.js            （写文件；发现关键异常时退出码 1）
//       node tools/refresh-status.js --no-write （只巡检，不写文件）
// Actions 中由 GITHUB_TOKEN 提供只读 API 权限；本地可不带 token（公共 API 限额较低）。
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ROOT = path.resolve(__dirname, '..');
const REPO = process.env.GITHUB_REPOSITORY || 'coxz0825/PC-AI-Insights';
const SITE = (process.env.SITE_URL || 'https://pc-ai-insights.vercel.app').replace(/\/+$/, '');
const FIREBASE = process.env.FIREBASE_DB_URL || 'https://pc-ai-insights-default-rtdb.asia-southeast1.firebasedatabase.app';
const APP_ID = process.env.SAFE_APP_ID || '1_676319801033_web_fe725fd11529ebef886718';
const DB = `${FIREBASE}/artifacts/${APP_ID}`;
const TOKEN = process.env.GITHUB_TOKEN || process.env.GH_TOKEN || '';
const WRITE = !process.argv.includes('--no-write');
const OUT_DIR = path.join(ROOT, 'docs', 'ops');
const now = new Date();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
const round = (n, d = 1) => Math.round(n * 10 ** d) / 10 ** d;

async function fetchBuffer(url, opts = {}, { tries = 4, timeoutMs = 25000, delayMs = 2000 } = {}) {
  let lastErr;
  for (let i = 1; i <= tries; i++) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const r = await fetch(url, { ...opts, signal: ctrl.signal, redirect: 'follow' });
      const buf = Buffer.from(await r.arrayBuffer());
      const headers = {};
      r.headers.forEach((v, k) => { headers[k] = v; });
      return { ok: r.ok, status: r.status, headers, buffer: buf, text: buf.toString('utf8') };
    } catch (e) {
      lastErr = e;
      if (i < tries) await sleep(delayMs * i);
    } finally {
      clearTimeout(timer);
    }
  }
  throw new Error(`请求失败 ${url}: ${lastErr && lastErr.message}`);
}

async function fetchJson(url, opts = {}, retry) {
  const r = await fetchBuffer(url, opts, retry);
  if (!r.ok) throw new Error(`HTTP ${r.status} ${url}`);
  return JSON.parse(r.text);
}

const ghHeaders = { 'User-Agent': `${REPO}-online-status`, Accept: 'application/vnd.github+json' };
if (TOKEN) ghHeaders.Authorization = `Bearer ${TOKEN}`;
const gh = (p) => fetchJson(`https://api.github.com/repos/${REPO}${p}`, { headers: ghHeaders }, { tries: 3, timeoutMs: 25000 });

const TARGETS = [
  { key: 'daily_report', file: 'daily_report.yml', label: '晨间宏观研报', maxAgeH: 36 },
  { key: 'price_sync', file: 'price_sync.yml', label: '备件价格采集与校准', maxAgeH: 36 },
  { key: 'overseas_weekly', file: 'overseas_weekly.yml', label: '海外备件价周更', maxAgeH: 216 },
];

async function checkGitHub() {
  const out = { repo: null, commit: null, workflows: [], runs: {}, errors: [] };
  try {
    const r = await gh('');
    out.repo = {
      fullName: r.full_name, private: r.private, archived: r.archived, disabled: r.disabled,
      defaultBranch: r.default_branch, pushedAt: r.pushed_at, htmlUrl: r.html_url,
    };
    try {
      const c = await gh(`/commits/${r.default_branch}`);
      out.commit = {
        sha: c.sha, shortSha: c.sha.slice(0, 7), date: c.commit.committer.date,
        author: c.commit.author && c.commit.author.name, message: String(c.commit.message || '').split('\n')[0],
        htmlUrl: c.html_url,
      };
    } catch (e) { out.errors.push(`commit: ${e.message}`); }
  } catch (e) { out.errors.push(`repo: ${e.message}`); }
  try {
    const w = await gh('/actions/workflows?per_page=100');
    out.workflows = (w.workflows || []).map((x) => ({ id: x.id, name: x.name, path: x.path, state: x.state }));
  } catch (e) { out.errors.push(`workflows: ${e.message}`); }
  try {
    const r = await gh('/actions/runs?per_page=100');
    const all = r.workflow_runs || [];
    for (const t of TARGETS) {
      const mine = all.filter((x) => String(x.path || '').endsWith('/' + t.file));
      const completed = mine.filter((x) => x.status === 'completed');
      const success = completed.filter((x) => x.conclusion === 'success');
      const latest = completed[0] || null;
      const ok = success[0] || null;
      const ageH = ok ? round((now.getTime() - new Date(ok.updated_at || ok.created_at).getTime()) / 3600000) : null;
      out.runs[t.key] = {
        label: t.label, file: t.file, maxAgeHours: t.maxAgeH,
        latestRun: latest && { conclusion: latest.conclusion, event: latest.event, createdAt: latest.created_at, updatedAt: latest.updated_at, url: latest.html_url },
        latestSuccess: ok && { event: ok.event, runStartedAt: ok.run_started_at, updatedAt: ok.updated_at, url: ok.html_url },
        latestSuccessAgeHours: ageH,
        fresh: ageH !== null && ageH <= t.maxAgeH,
      };
    }
    out.totalRunsInspected = all.length;
    out.latestAnyRunAt = all[0] ? all[0].created_at : null;
  } catch (e) { out.errors.push(`runs: ${e.message}`); }
  return out;
}

async function checkVercel() {
  const out = { site: { url: SITE, ok: false }, trigger: { url: `${SITE}/api/trigger`, ok: false } };
  try {
    const r = await fetchBuffer(`${SITE}/`, {}, { tries: 4, timeoutMs: 30000 });
    const localHash = sha256(fs.readFileSync(path.join(ROOT, 'index.html')));
    const liveHash = sha256(r.buffer);
    Object.assign(out.site, {
      ok: r.status === 200, httpStatus: r.status, bytes: r.buffer.length, sha256: liveHash,
      localIndexSha256: localHash, matchesLocalIndex: r.status === 200 && liveHash === localHash,
      vercelId: r.headers['x-vercel-id'] || null, cache: r.headers['x-vercel-cache'] || null,
    });
  } catch (e) { out.site.error = e.message; }
  try {
    const r = await fetchBuffer(`${SITE}/api/trigger`, {}, { tries: 4, timeoutMs: 20000 });
    let body = null;
    try { body = JSON.parse(r.text); } catch (_) { /* 非 JSON 响应 */ }
    Object.assign(out.trigger, {
      httpStatus: r.status,
      ok: r.status === 401 || (r.status === 200 && body && body.ok === true),
      body,
    });
  } catch (e) { out.trigger.error = e.message; }
  return out;
}

async function checkFirebase() {
  const f = async (p, shallow = true) => {
    const r = await fetchBuffer(`${DB}${p}.json${shallow ? '?shallow=true' : ''}`, {}, { tries: 4, timeoutMs: 30000 });
    if (!r.ok) throw new Error(`HTTP ${r.status} ${p}`);
    return JSON.parse(r.text);
  };
  const out = { db: DB };
  const errors = [];
  const keys = (obj) => (obj && typeof obj === 'object' ? Object.keys(obj) : []);
  try { out.lastSyncAtMs = await f('/priceMonitor/lastSyncAt', false); out.lastSyncAt = new Date(Number(out.lastSyncAtMs)).toISOString(); out.lastSyncAgeHours = round((now - new Date(out.lastSyncAt).getTime()) / 3600000); } catch (e) { errors.push('lastSyncAt: ' + e.message); }
  try { out.calibratedMapRows = keys(await f('/priceMonitor/calibratedMap')).length; } catch (e) { errors.push('calibratedMap: ' + e.message); }
  try { out.customModels = keys(await f('/priceMonitor/customModels')).length; } catch (e) { errors.push('customModels: ' + e.message); }
  try { out.devicePrices = keys(await f('/priceMonitor/devicePrices')).length; } catch (e) { errors.push('devicePrices: ' + e.message); }
  try {
    const bk = keys(await f('/backups')).sort();
    out.backupsCount = bk.length;
    out.backups = bk;
    out.latestBackup = bk[bk.length - 1] || null;
    if (out.latestBackup) {
      const enc = encodeURIComponent(out.latestBackup);
      try { out.latestBackupCreatedAt = await f(`/backups/${enc}/createdAt`, false); } catch (_) {}
      try { out.latestBackupNote = await f(`/backups/${enc}/note`, false); } catch (_) {}
      try { out.latestBackupRows = await f(`/backups/${enc}/rows`, false); } catch (_) {}
      try { out.latestBackupModels = await f(`/backups/${enc}/models`, false); } catch (_) {}
      const t = out.latestBackupCreatedAt || (out.latestBackup.match(/^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}/) || [''])[0].replace(/T(\d{2})-(\d{2})-(\d{2})/, 'T$1:$2:$3Z');
      if (t) { out.latestBackupAgeHours = round((now - new Date(t).getTime()) / 3600000); }
    }
  } catch (e) { errors.push('backups: ' + e.message); }
  try {
    const rk = keys(await f('/reports')).sort();
    out.reportsCount = rk.length;
    out.latestReportDate = rk[rk.length - 1] || null;
    if (out.latestReportDate) {
      // 日期按北京时间归属；以当日结束前 24 小时估算新鲜度
      const d = new Date(out.latestReportDate + 'T00:00:00+08:00');
      out.latestReportAgeHours = round((now - d.getTime()) / 3600000);
    }
  } catch (e) { errors.push('reports: ' + e.message); }
  if (errors.length) out.errors = errors;
  return out;
}

function buildChecks(gh, v, fb) {
  const checks = [];
  const add = (name, ok, detail) => checks.push({ name, ok: !!ok, detail });
  add('GitHub 仓库可访问且未归档/未禁用', gh.repo && !gh.repo.archived && !gh.repo.disabled, gh.repo ? `${gh.repo.fullName}（${gh.repo.private ? 'private' : 'public'}），默认分支 ${gh.repo.defaultBranch}` : (gh.errors || []).join('; '));
  for (const t of TARGETS) {
    const r = gh.runs && gh.runs[t.key];
    add(`${t.label}最近一次成功运行在 ${t.maxAgeH}h 内`, r && r.fresh, r && r.latestSuccess ? `${r.latestSuccess.event}，完成于 ${r.latestSuccess.updatedAt}（距今 ${r.latestSuccessAgeHours}h）` : '未查到成功运行');
  }
  add('Vercel 首页 HTTP 200', v.site.httpStatus === 200, v.site.error || `HTTP ${v.site.httpStatus}，${v.site.bytes ?? '?'} 字节`);
  add('Vercel 线上 HTML 与仓库 index.html 的 SHA-256 一致', v.site.matchesLocalIndex, v.site.error || (v.site.matchesLocalIndex ? v.site.sha256 : `线上 ${v.site.sha256} ≠ 本地 ${v.site.localIndexSha256}`));
  add('Vercel 触发函数在线（未授权 GET 返回 401）', v.trigger.ok, v.trigger.error || `HTTP ${v.trigger.httpStatus}`);
  add('Firebase 数据有最近同步时间', Number(fb.lastSyncAtMs) > 0, fb.lastSyncAt ? `${fb.lastSyncAt}（距今 ${fb.lastSyncAgeHours}h）` : (fb.errors || []).join('; '));
  add('Firebase 最近同步在 36h 内', fb.lastSyncAgeHours !== undefined && fb.lastSyncAgeHours <= 36, fb.lastSyncAgeHours !== undefined ? `${fb.lastSyncAgeHours}h` : '缺数据');
  add('Firebase 云端快照存在且最新一份在 48h 内', fb.backupsCount > 0 && fb.latestBackupAgeHours !== undefined && fb.latestBackupAgeHours <= 48, fb.latestBackup ? `${fb.latestBackup}（${fb.latestBackupRows ?? '?'} 行 / ${fb.latestBackupModels ?? '?'} 机型）` : '无备份');
  add('Firebase 最新研报在 36h 内', fb.latestReportAgeHours !== undefined && fb.latestReportAgeHours <= 36, fb.latestReportDate ? `${fb.latestReportDate}（按当日 00:00 北京时间距今 ${fb.latestReportAgeHours}h）` : '无研报');
  return checks;
}

function renderMarkdown(status) {
  const L = [];
  const g = status.github; const v = status.vercel; const f = status.firebase;
  L.push('# 在线平台最新巡检快照');
  L.push('');
  L.push(`> 由 \`.github/workflows/status_refresh.yml\` 自动生成，请勿手工编辑。生成时间：${status.generatedAtUTC}（北京时间 ${status.generatedAtBeijing}）。`);
  L.push('');
  L.push(`**总体状态：${status.overallOk ? '✅ 正常' : '❌ 存在异常，请查看下方检查项'}**`);
  L.push('');
  L.push('## 1. GitHub 仓库与工作流');
  L.push('');
  if (g.repo) {
    L.push(`- 仓库：[\`${g.repo.fullName}\`](${g.repo.htmlUrl})（${g.repo.private ? '私有' : '公开'}，默认分支 \`${g.repo.defaultBranch}\`，最近 push ${g.repo.pushedAt}）`);
    if (g.commit) L.push(`- 最新提交：\`${g.commit.shortSha}\` ${g.commit.date} · ${g.commit.author} · ${g.commit.message}`);
  } else L.push('- 仓库信息获取失败');
  if (g.workflows && g.workflows.length) {
    L.push('');
    L.push('| 工作流 | 文件 | 状态 |');
    L.push('|---|---|---|');
    for (const w of g.workflows) L.push(`| ${w.name} | \`${w.path}\` | ${w.state} |`);
  }
  if (g.runs && Object.keys(g.runs).length) {
    L.push('');
    L.push('| 关键任务 | 最近成功完成（UTC） | 结论 | 触发 | 距今天数 | 链接 |');
    L.push('|---|---|---|---|---|---|');
    for (const t of TARGETS) {
      const r = g.runs[t.key];
      if (!r || !r.latestSuccess) { L.push(`| ${t.label} | 未查到 | - | - | - | - |`); continue; }
      L.push(`| ${t.label} | ${r.latestSuccess.updatedAt} | ${r.fresh ? '✅ 新鲜' : '❌ 过期'} | ${r.latestSuccess.event} | ${round(r.latestSuccessAgeHours / 24, 2)} | [run](${r.latestSuccess.url}) |`);
    }
  }
  if (g.errors && g.errors.length) L.push(`\nGitHub API 错误：${g.errors.join(' ; ')}`);
  L.push('');
  L.push('## 2. Vercel 线上站点');
  L.push('');
  L.push(`- 站点：<${v.site.url}>`);
  if (v.site.httpStatus) {
    L.push(`- 首页 HTTP ${v.site.httpStatus}，${v.site.bytes} 字节；SHA-256 \`${v.site.sha256}\``);
    L.push(`- 与本地 \`index.html\` 比对：${v.site.matchesLocalIndex ? '✅ 完全一致' : '❌ 不一致'}（本地 SHA-256 \`${v.site.localIndexSha256}\`）`);
  }
  L.push(`- 触发函数 \`/api/trigger\`：HTTP ${v.trigger.httpStatus ?? '无响应'} → ${v.trigger.ok ? '✅ 在线' : '❌ 异常'}`);
  L.push('');
  L.push('## 3. Firebase Realtime Database（价格数据）');
  L.push('');
  if (f.lastSyncAt || f.calibratedMapRows !== undefined) {
    L.push(`- \`lastSyncAt\`：${f.lastSyncAt || '未知'}（距今 ${f.lastSyncAgeHours ?? '?'}h）`);
    L.push(`- \`calibratedMap\`：${f.calibratedMapRows ?? '?'} 行；\`customModels\`：${f.customModels ?? '?'} 个；\`devicePrices\`（官网设备价）：${f.devicePrices ?? '?'} 个`);
    L.push(`- 云快照：${f.backupsCount ?? '?'} 份；最新 \`${f.latestBackup ?? '无'}\`（${f.latestBackupRows ?? '?'} 行 / ${f.latestBackupModels ?? '?'} 机型，${f.latestBackupNote || ''}）`);
    L.push(`- 研报：${f.reportsCount ?? '?'} 份；最新日期 ${f.latestReportDate ?? '无'}`);
  } else L.push('- Firebase 数据读取失败');
  if (f.errors && f.errors.length) L.push(`\nFirebase 读取错误：${f.errors.join(' ; ')}`);
  L.push('');
  L.push('## 4. 自动检查项');
  L.push('');
  L.push('| 结果 | 检查项 | 实测值 |');
  L.push('|---|---|---|');
  for (const c of status.checks) L.push(`| ${c.ok ? '✅' : '❌'} | ${c.name} | ${String(c.detail).replace(/\|/g, '\\|')} |`);
  L.push('');
  L.push('---');
  L.push('');
  L.push('说明：本快照只读巡检，不会修改 Firebase 数据。`lastSyncAt` 由价格采集任务写入；快照由任务末尾的 `cloud-ops.js backup` 生成。');
  L.push('运维手册与恢复步骤见 [MAINTENANCE.md](MAINTENANCE.md)。');
  L.push('');
  return L.join('\n');
}

(async () => {
  const github = await checkGitHub();
  const vercel = await checkVercel();
  const firebase = await checkFirebase();
  const checks = buildChecks(github, vercel, firebase);
  const overallOk = checks.every((c) => c.ok);
  const beijing = new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false }).format(now);
  const status = {
    generatedAtUTC: now.toISOString(), generatedAtBeijing: beijing, overallOk,
    github: { repo: github.repo, commit: github.commit, workflows: github.workflows, runs: github.runs, errors: github.errors },
    vercel, firebase, checks,
  };
  const md = renderMarkdown(status);
  if (WRITE) {
    fs.mkdirSync(OUT_DIR, { recursive: true });
    fs.writeFileSync(path.join(OUT_DIR, 'status.json'), JSON.stringify(status, null, 2) + '\n', 'utf8');
    fs.writeFileSync(path.join(OUT_DIR, 'STATUS-LATEST.md'), md, 'utf8');
  }
  console.log(md);
  console.log(`\n==> 总结：${checks.filter((c) => c.ok).length}/${checks.length} 项检查通过，overallOk=${overallOk}`);
  process.exit(overallOk ? 0 : 1);
})().catch((e) => {
  console.error('巡检脚本异常：', e);
  process.exit(2);
});
