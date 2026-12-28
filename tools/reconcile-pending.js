// 刷新后对账：把“待抓取/遗留”清单里已经拿到官方实价的条目自动结案，保留仍未公开的条目。
// 用法：node tools/reconcile-pending.js [--write]
const { logOp } = require('./oplog');
const WRITE = process.argv.includes('--write');
const DB = process.env.FIREBASE_DB_URL || 'https://pc-ai-insights-default-rtdb.asia-southeast1.firebasedatabase.app';
const APP_ID = process.env.SAFE_APP_ID || '1_676319801033_web_fe725fd11529ebef886718';
const URL_ = `${DB}/artifacts/${APP_ID}/priceMonitor.json`;
const beijing = new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 16).replace('T', ' ');

(async () => {
  let state = null;
  for (let i = 0; i < 5; i++) {
    try { const r = await fetch(URL_, { signal: AbortSignal.timeout(120000) }); if (!r.ok) throw new Error('HTTP ' + r.status); state = await r.json(); break; }
    catch (e) { console.log(`读取重试 ${i + 1}: ${e.message}`); await new Promise(r => setTimeout(r, 4000)); }
  }
  if (!state) { console.log('⚠ 云端读取失败，放弃本轮对账'); process.exit(1); }
  const map = state.calibratedMap || {};
  const hasPrice = (rowKey) => { const v = map[rowKey]; return !!(v && Number(v.priceCny) > 0); };

  let unresolvedResolved = 0, unresolvedStill = 0, gapsResolved = 0, gapsStill = 0;
  if (Array.isArray(state.unresolvedIssues)) {
    for (const it of state.unresolvedIssues) {
      if (!it || it.status !== 'open') continue;
      if (hasPrice(it.rowKey)) {
        it.status = 'resolved'; it.resolvedAt = beijing; it.resolution = '刷新官方渠道后已取得实价（reconcile-pending）'; unresolvedResolved++;
      } else { it.lastRecheckedAt = beijing; unresolvedStill++; }
    }
  }
  if (state.gapIssues && typeof state.gapIssues === 'object') {
    for (const g of Object.values(state.gapIssues)) {
      if (!g || !g.rowKey || g.status === 'resolved') continue;
      if (hasPrice(g.rowKey)) {
        g.status = 'resolved'; g.resolvedAt = beijing; g.resolution = '刷新官方渠道后已取得实价（reconcile-pending）'; gapsResolved++;
      } else gapsStill++;
    }
  }
  console.log(`待抓取 unresolved：已取得实价 ${unresolvedResolved} 条，仍未公开/未解决 ${unresolvedStill} 条`);
  console.log(`遗留 gapIssues：已取得实价 ${gapsResolved} 条，仍未解决 ${gapsStill} 条`);
  if (!WRITE) { console.log('演练模式（加 --write 才写入云端）'); return; }
  state.lastSyncAt = Date.now();
  for (let i = 0; i < 4; i++) {
    try {
      const put = await fetch(URL_, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(state), signal: AbortSignal.timeout(180000) });
      if (!put.ok) throw new Error('HTTP ' + put.status);
      console.log(`✅ 对账结果已写入云端：unresolved 结案 ${unresolvedResolved}，gap 结案 ${gapsResolved}`);
      logOp('pending_reconcile', `待抓取对账：unresolved 结案 ${unresolvedResolved}/${unresolvedResolved + unresolvedStill}，gapIssues 结案 ${gapsResolved}`).catch(() => {});
      return;
    } catch (e) { console.log(`写入重试 ${i + 1}: ${e.message}`); await new Promise(r => setTimeout(r, 5000)); }
  }
  console.error('❌ 写入云端失败'); process.exit(1);
})().catch(e => { console.error('❌', e.message); process.exit(1); });
