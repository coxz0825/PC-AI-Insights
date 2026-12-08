// 云端备份 / 恢复 / 操作日志
// 用法：
//   node tools/cloud-ops.js backup [--note "说明"]   备份 priceMonitor 到 backups/<时间戳>
//   node tools/cloud-ops.js list                     查看备份
//   node tools/cloud-ops.js restore <时间戳>         回滚到指定备份
//   node tools/cloud-ops.js log "操作说明"           写一条操作日志
const DB = process.env.FIREBASE_DB_URL || 'https://pc-ai-insights-default-rtdb.asia-southeast1.firebasedatabase.app';
const APP_ID = process.env.SAFE_APP_ID || '1_676319801033_web_fe725fd11529ebef886718';
const BASE = `${DB}/artifacts/${APP_ID}`;
const KEEP = Number(process.env.BACKUP_KEEP) || 5;

const args = process.argv.slice(2);
const cmd = args[0];
const note = (() => { const i = args.indexOf('--note'); return i >= 0 ? args[i + 1] : ''; })();
const ts = () => new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);

async function getJson(url) {
  for (let i = 0; i < 4; i++) {
    try { const r = await fetch(url); return await r.json(); } catch (_) { await new Promise(r => setTimeout(r, 4000)); }
  }
  throw new Error('读取失败: ' + url);
}

async function putJson(url, payload) {
  for (let i = 0; i < 4; i++) {
    try {
      const r = await fetch(url, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      return;
    } catch (e) {
      console.log(`  写入重试 ${i + 1}: ${e.message}`);
      await new Promise(r => setTimeout(r, 5000));
    }
  }
  throw new Error('写入失败: ' + url);
}

async function logOp(action, detail) {
  const key = Date.now();
  await putJson(`${BASE}/opLog/${key}.json`, {
    ts: new Date().toISOString(),
    action,
    detail: detail || '',
    actor: process.env.OP_ACTOR || 'agent'
  });
  return key;
}

(async () => {
  if (cmd === 'backup') {
    console.log('读取 priceMonitor ...');
    const state = await getJson(`${BASE}/priceMonitor.json`);
    const rows = Object.keys(state.calibratedMap || {}).length;
    const key = ts();
    const snap = {
      ts: key,
      createdAt: new Date().toISOString(),
      rows,
      models: (state.customModels || []).length,
      note: note || '手动备份',
      calibratedMap: state.calibratedMap || {},
      customModels: state.customModels || [],
      dailyChecks: state.dailyChecks || {}
    };
    const size = JSON.stringify(snap).length;
    console.log(`快照 ${key}：${rows} 行，${(size / 1024 / 1024).toFixed(2)} MB，写入云端 ...`);
    await putJson(`${BASE}/backups/${key}.json`, snap);
    await logOp('backup', `快照 ${key} · ${rows} 行 · ${(size / 1024 / 1024).toFixed(2)}MB · ${snap.note}`);
    console.log('✅ 备份完成');

    // 只保留最近 KEEP 份（清理旧备份会记录日志，不动价格数据）
    const list = await getJson(`${BASE}/backups.json?shallow=true`);
    const keys = Object.keys(list || {}).sort().reverse();
    const stale = keys.slice(KEEP);
    for (const k of stale) {
      await fetch(`${BASE}/backups/${k}.json`, { method: 'DELETE' });
      await logOp('backup_prune', `保留最近 ${KEEP} 份，删除旧快照 ${k}`);
      console.log(`  已清理旧快照 ${k}`);
    }
    return;
  }

  if (cmd === 'list') {
    const list = await getJson(`${BASE}/backups.json?shallow=true`);
    const keys = Object.keys(list || {}).sort().reverse();
    if (!keys.length) { console.log('暂无云端备份'); return; }
    for (const k of keys) {
      const meta = await getJson(`${BASE}/backups/${k}/rows.json`).catch(() => null);
      console.log(`${k}  rows=${meta ?? '?'}`);
    }
    return;
  }

  if (cmd === 'restore') {
    const key = args[1];
    if (!key) { console.error('用法: node tools/cloud-ops.js restore <时间戳>'); process.exit(1); }
    const snap = await getJson(`${BASE}/backups/${key}.json`);
    if (!snap || !snap.calibratedMap) { console.error('备份不存在或损坏'); process.exit(1); }
    console.log(`回滚到 ${key}（${Object.keys(snap.calibratedMap).length} 行）...`);
    await putJson(`${BASE}/priceMonitor.json`, {
      calibratedMap: snap.calibratedMap,
      customModels: snap.customModels || [],
      dailyChecks: snap.dailyChecks || {},
      lastSyncAt: Date.now()
    });
    await logOp('restore', `从快照 ${key} 回滚 · ${Object.keys(snap.calibratedMap).length} 行 · 原因: ${note || '未注明'}`);
    console.log('✅ 已回滚');
    return;
  }

  if (cmd === 'log') {
    const msg = args[1] || '未注明';
    await logOp('note', msg);
    console.log('已记录操作日志');
    return;
  }

  console.log('用法: backup [--note 说明] | list | restore <时间戳> | log "说明"');
})().catch(e => { console.error('❌', e.message); process.exit(1); });
