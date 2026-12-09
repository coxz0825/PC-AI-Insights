// 通过 GitHub REST API 推送当前工作区（git push 被网络阻断时的备用通道）
// 用法：node tools/push-via-api.js "提交说明"
const { execSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const repo = process.env.GITHUB_REPO || 'coxz0825/PC-AI-Insights';
const message = process.argv[2] || 'chore: sync via api';

const token = (() => {
  const out = execSync('git credential fill', { input: 'protocol=https\nhost=github.com\n\n', encoding: 'utf8' });
  const m = out.match(/password=(.+)/);
  return m ? m[1].trim() : '';
})();
if (!token) { console.error('未取到 GitHub 凭据'); process.exit(1); }

const H = { Authorization: `token ${token}`, 'User-Agent': 'dsh', 'Content-Type': 'application/json' };
const api = (p, opt = {}) => fetch(`https://api.github.com${p}`, { ...opt, headers: { ...H, ...(opt.headers || {}) } }).then(async r => ({ status: r.status, body: await r.json().catch(() => null) }));

(async () => {
  const ref = await api(`/repos/${repo}/git/ref/heads/main`);
  const headSha = ref.body.object.sha;
  const commit = await api(`/repos/${repo}/git/commits/${headSha}`);
  const treeSha = commit.body.tree.sha;
  const remoteTree = await api(`/repos/${repo}/git/trees/${treeSha}?recursive=1`);
  const remoteMap = new Map((remoteTree.body.tree || []).filter(x => x.type === 'blob').map(x => [x.path, x.sha]));

  const files = execSync('git ls-files', { encoding: 'utf8', cwd: path.resolve(__dirname, '..') }).split(/\r?\n/).filter(Boolean);
  const tree = [];
  let changed = 0;
  for (const f of files) {
    const abs = path.resolve(__dirname, '..', f);
    if (!fs.existsSync(abs)) continue;
    const localSha = execSync(`git hash-object "${f}"`, { encoding: 'utf8', cwd: path.resolve(__dirname, '..') }).trim();
    if (remoteMap.get(f) === localSha) continue;
    const blob = await api(`/repos/${repo}/git/blobs`, { method: 'POST', body: JSON.stringify({ content: fs.readFileSync(abs).toString('base64'), encoding: 'base64' }) });
    if (blob.status !== 201) { console.error('blob 失败', f, blob.status); process.exit(1); }
    tree.push({ path: f, mode: '100644', type: 'blob', sha: blob.body.sha });
    changed++;
  }
  // 删除：远端有、本地已不存在
  for (const p of remoteMap.keys()) {
    if (!files.includes(p) && !fs.existsSync(path.resolve(__dirname, '..', p))) tree.push({ path: p, mode: '100644', type: 'blob', sha: null });
  }
  if (!tree.length) { console.log('没有差异，跳过'); return; }
  const newTree = await api(`/repos/${repo}/git/trees`, { method: 'POST', body: JSON.stringify({ base_tree: treeSha, tree }) });
  const newCommit = await api(`/repos/${repo}/git/commits`, { method: 'POST', body: JSON.stringify({ message, tree: newTree.body.sha, parents: [headSha] }) });
  const upd = await api(`/repos/${repo}/git/refs/heads/main`, { method: 'PATCH', body: JSON.stringify({ sha: newCommit.body.sha, force: false }) });
  console.log(`✅ 已通过 API 推送 ${changed} 个文件，commit ${newCommit.body.sha.slice(0, 8)}，ref ${upd.status}`);
})().catch(e => { console.error('❌', e.message); process.exit(1); });
