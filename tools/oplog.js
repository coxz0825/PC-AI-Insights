// 轻量操作日志：写入 artifacts/<appId>/opLog/<ts>
const DB = process.env.FIREBASE_DB_URL || 'https://pc-ai-insights-default-rtdb.asia-southeast1.firebasedatabase.app';
const APP_ID = process.env.SAFE_APP_ID || '1_676319801033_web_fe725fd11529ebef886718';

async function logOp(action, detail) {
  const key = Date.now() + Math.floor(Math.random() * 1000);
  try {
    await fetch(`${DB}/artifacts/${APP_ID}/opLog/${key}.json`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ts: new Date().toISOString(), action, detail: detail || '', actor: process.env.OP_ACTOR || 'scraper' })
    });
  } catch (_) { /* 日志失败不影响主流程 */ }
}

module.exports = { logOp };
