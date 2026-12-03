// 云端数据瘦身：删除每行冗余字段（键里已有的 brand/model/country/part、已不用的 xhrEndpoint 等），
// 并把历史锚点裁剪到最近 12 个，保证前端读取体积最小、价格字段不被改动。
// 用法：node tools/slim-cloud.js            （演练：只报告，不写回）
//       node tools/slim-cloud.js --write    （真正写回云端，先自动备份到 test-artifacts/）
const fs = require('fs');
const path = require('path');

const DB = process.env.FIREBASE_DB_URL || 'https://pc-ai-insights-default-rtdb.asia-southeast1.firebasedatabase.app';
const APP_ID = process.env.SAFE_APP_ID || '1_676319801033_web_fe725fd11529ebef886718';
const WRITE = process.argv.includes('--write');
const KEEP_ANCHORS = 12;
const DROP_FIELDS = ['brand', 'model', 'country', 'part', 'xhrEndpoint', 'verifiedAt', 'sourceLevel'];

(async () => {
  const url = `${DB}/artifacts/${APP_ID}/priceMonitor.json`;
  console.log('读取云端 priceMonitor ...');
  const res = await fetch(url);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const text = await res.text();
  const data = JSON.parse(text);
  const before = Buffer.byteLength(text);
  console.log(`原始体积 ${(before / 1024 / 1024).toFixed(2)} MB`);

  const map = data.calibratedMap || {};
  let rows = 0;
  let anchorsTrimmed = 0;
  let fieldsRemoved = 0;
  for (const [key, row] of Object.entries(map)) {
    if (!row || typeof row !== 'object') continue;
    rows++;
    for (const f of DROP_FIELDS) {
      if (f in row) { delete row[f]; fieldsRemoved++; }
    }
    if (Array.isArray(row.historyAnchors) && row.historyAnchors.length > KEEP_ANCHORS) {
      row.historyAnchors = [row.historyAnchors[0], ...row.historyAnchors.slice(-(KEEP_ANCHORS - 1))];
      anchorsTrimmed++;
    }
  }

  // 日志只保留最近 50/100 条
  if (Array.isArray(data.logs)) data.logs = data.logs.slice(0, 50);
  if (Array.isArray(data.traverseLogs)) data.traverseLogs = data.traverseLogs.slice(0, 100);
  if (Array.isArray(data.unresolvedIssues)) data.unresolvedIssues = data.unresolvedIssues.slice(0, 100);

  const out = JSON.stringify(data);
  const after = Buffer.byteLength(out);
  console.log(`行数 ${rows}，删除冗余字段 ${fieldsRemoved} 个，裁剪锚点 ${anchorsTrimmed} 行`);
  console.log(`瘦身后 ${(after / 1024 / 1024).toFixed(2)} MB（减少 ${(((before - after) / before) * 100).toFixed(1)}%）`);

  if (!WRITE) {
    console.log('\n这是演练模式。确认无误后加 --write 写回云端。');
    return;
  }

  const backupDir = path.join(process.cwd(), 'test-artifacts');
  fs.mkdirSync(backupDir, { recursive: true });
  const backup = path.join(backupDir, `priceMonitor-backup-${Date.now()}.json`);
  fs.writeFileSync(backup, text, 'utf8');
  console.log(`已备份原数据 -> ${path.relative(process.cwd(), backup)}`);

  const put = await fetch(url, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: out });
  if (!put.ok) throw new Error(`写回失败 HTTP ${put.status}: ${(await put.text()).slice(0, 200)}`);
  console.log('✅ 已写回云端');
})().catch(e => { console.error('❌', e.message); process.exit(1); });
