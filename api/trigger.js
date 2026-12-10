// Vercel Cron → 触发 GitHub Actions 的研报/价格任务（解决 GitHub 定时不可靠）
// 需要环境变量：GITHUB_TOKEN（repo 权限）、REPO（如 coxz0825/PC-AI-Insights）
const REPO = process.env.REPO || 'coxz0825/PC-AI-Insights';
const TOKEN = process.env.GITHUB_TOKEN || process.env.GH_TOKEN || '';
const CRON_SECRET = process.env.CRON_SECRET || '';

async function dispatch(workflow) {
  const r = await fetch(`https://api.github.com/repos/${REPO}/actions/workflows/${workflow}/dispatches`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${TOKEN}`,
      Accept: 'application/vnd.github+json',
      'User-Agent': 'pc-ai-insights-cron',
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({ ref: 'main' })
  });
  return { workflow, status: r.status, body: (await r.text()).slice(0, 200) };
}

module.exports = async (req, res) => {
  const isVercelCron = req.headers['x-vercel-cron'] === '1';
  const secretOk = CRON_SECRET && (req.query.secret === CRON_SECRET);
  if (!isVercelCron && !secretOk) {
    res.status(401).json({ ok: false, error: 'unauthorized' });
    return;
  }
  if (!TOKEN) {
    res.status(500).json({ ok: false, error: 'GITHUB_TOKEN 未配置' });
    return;
  }
  const target = String(req.query.workflow || 'daily_report.yml');
  const allowed = ['daily_report.yml', 'price_sync.yml', 'overseas_weekly.yml'];
  if (!allowed.includes(target)) {
    res.status(400).json({ ok: false, error: 'workflow not allowed', allowed });
    return;
  }
  try {
    const out = await dispatch(target);
    res.status(200).json({ ok: out.status === 204, ...out });
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  }
};
