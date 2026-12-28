// GitHub Actions 工作流结构自检（零依赖，不解析 YAML，只守 4 个约定）
// 背景：price_sync.yml 曾因网页编辑器吞掉缩进、`schedule:` 顶到第 0 列，导致 9 次运行全部 0 秒失败。
// 用法：node tools/check-workflow.js [文件路径...]
const fs = require('fs');
const path = require('path');

const DEFAULT_FILES = [
  '.github/workflows/daily_report.yml',
  '.github/workflows/price_sync.yml',
  '.github/workflows/overseas_weekly.yml',
  '.github/workflows/status_refresh.yml',
];
const TOP_LEVEL_KEYS = new Set(['name', 'on', 'jobs', 'concurrency', 'permissions', 'env', 'run-name', 'defaults']);

function checkFile(file) {
  const errors = [];
  const text = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '');
  const lines = text.split(/\r?\n/);

  const rows = [];
  lines.forEach((raw, i) => {
    const line = raw.replace(/\s+$/, '');
    if (!line || /^\s*#/.test(line)) return;
    const indent = line.match(/^\s*/)[0].length;
    rows.push({ no: i + 1, indent, text: line.trim() });
  });

  if (!rows.length) return { file, errors: ['文件为空'] };

  // 1) 第 0 列只允许出现有限几个顶层键，且必须是 key: 形式
  for (const r of rows) {
    if (r.indent !== 0) continue;
    const m = r.text.match(/^([A-Za-z0-9_-]+):/);
    if (!m) {
      errors.push(`第 ${r.no} 行：顶层出现非 key: 内容「${r.text}」——多半是缩进被吞了`);
    } else if (!TOP_LEVEL_KEYS.has(m[1])) {
      errors.push(`第 ${r.no} 行：未知顶层键「${m[1]}」——该键应缩进在 on:/jobs: 之下`);
    }
  }

  // 2) on: 之下必须有缩进的 schedule / workflow_dispatch
  const onIdx = rows.findIndex(r => r.indent === 0 && /^on:/.test(r.text));
  if (onIdx < 0) {
    errors.push('缺少顶层 on:');
  } else {
    const children = [];
    for (let i = onIdx + 1; i < rows.length && rows[i].indent > 0; i++) children.push(rows[i]);
    if (!children.length) errors.push('on: 之下没有任何触发条件（缩进丢失）');
    if (!children.some(c => c.indent === 2 && /^schedule:/.test(c.text))) {
      errors.push('on: 之下缺少 2 空格缩进的 schedule:');
    }
    if (children.some(c => /^- /.test(c.text) && c.indent < 4)) {
      errors.push('cron 条目缩进不足（应为 4 空格，形如「    - cron: ...」）');
    }
    if (!children.some(c => c.indent === 2 && /^workflow_dispatch:/.test(c.text))) {
      errors.push('on: 之下缺少 2 空格缩进的 workflow_dispatch:');
    }
  }

  // 3) jobs: 之下 job id 缩进 2，runs-on / steps 缩进 4，步骤条目缩进 6
  const jobsIdx = rows.findIndex(r => r.indent === 0 && /^jobs:/.test(r.text));
  if (jobsIdx < 0) {
    errors.push('缺少顶层 jobs:');
  } else {
    const jobRows = [];
    for (let i = jobsIdx + 1; i < rows.length && rows[i].indent > 0; i++) jobRows.push(rows[i]);
    const jobIds = jobRows.filter(r => r.indent === 2 && /^[A-Za-z0-9_-]+:/.test(r.text));
    if (!jobIds.length) errors.push('jobs: 之下没有 2 空格缩进的 job id');
    for (const job of jobIds) {
      const start = jobRows.indexOf(job);
      let hasRunsOn = false;
      let hasSteps = false;
      for (let i = start + 1; i < jobRows.length && jobRows[i].indent > 2; i++) {
        const r = jobRows[i];
        if (r.indent === 4 && /^runs-on:/.test(r.text)) hasRunsOn = true;
        if (r.indent === 4 && /^steps:/.test(r.text)) hasSteps = true;
        if (r.indent === 6 && /^- /.test(r.text) && !hasSteps) {
          errors.push(`第 ${r.no} 行：步骤出现在 steps: 之前`);
        }
      }
      if (!hasRunsOn) errors.push(`job「${job.text.replace(':', '')}」缺少 4 空格缩进的 runs-on:`);
      if (!hasSteps) errors.push(`job「${job.text.replace(':', '')}」缺少 4 空格缩进的 steps:`);
    }
  }

  // 4) cron 校验：缩进一致、引号包裹、5 段表达式
  const schedIdx = rows.findIndex(r => r.indent === 2 && /^schedule:/.test(r.text));
  if (schedIdx >= 0) {
    const crons = [];
    for (let i = schedIdx + 1; i < rows.length && rows[i].indent > 2; i++) {
      if (/^- cron:/.test(rows[i].text)) crons.push(rows[i]);
    }
    if (!crons.length) errors.push('schedule: 下没有 cron 条目');
    const indents = new Set(crons.map(c => c.indent));
    if (indents.size > 1) errors.push('cron 条目缩进不一致：' + [...indents].join('/') + '（应全部为 4 空格）');
    for (const c of crons) {
      const m = c.text.match(/^- cron:\s*['"]([^'"]+)['"]/);
      if (!m) { errors.push('第 ' + c.no + ' 行：cron 未用引号包裹'); continue; }
      const fields = m[1].trim().split(/\s+/);
      if (fields.length !== 5) errors.push('第 ' + c.no + ' 行：cron 应为 5 段，实际 ' + fields.length + ' 段（' + m[1] + '）');
    }
  }

  return { file, errors };
}

const files = process.argv.slice(2).length ? process.argv.slice(2) : DEFAULT_FILES;
let failed = 0;
for (const f of files) {
  const full = path.resolve(__dirname, '..', f);
  if (!fs.existsSync(full)) {
    console.error(`✘ 找不到工作流文件: ${f}`);
    failed++;
    continue;
  }
  const { errors } = checkFile(full);
  if (errors.length) {
    failed++;
    console.error(`✘ ${f}`);
    errors.forEach(e => console.error(`    - ${e}`));
  } else {
    console.log(`✔ ${f}`);
  }
}

if (!failed && files.length > 1) console.log(`✅ ${files.length} 个工作流结构正常`);
process.exit(failed ? 1 : 0);
