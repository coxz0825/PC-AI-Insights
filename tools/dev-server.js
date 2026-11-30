// 零依赖本地静态服务器：用于上线前在浏览器里点测 index.html
// 用法：npm run serve   （或 PORT=8080 npm run serve）
// 注意：页面会读取线上 Firebase 的只读数据；不要点「保存云端 / 全部同步云端」等写按钮。
const http = require('http');
const fs = require('fs');
const path = require('path');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8'
};

function createServer(root) {
  const base = path.resolve(root);
  return http.createServer((req, res) => {
    let rel = decodeURIComponent((req.url || '/').split('?')[0]);
    if (rel === '/' || rel === '') rel = '/index.html';
    const file = path.resolve(base, '.' + rel);
    // 目录穿越保护
    if (file !== base && !file.startsWith(base + path.sep)) {
      res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end('403 forbidden');
    }
    fs.readFile(file, (err, buf) => {
      if (err) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        return res.end('404 ' + rel);
      }
      res.writeHead(200, {
        'Content-Type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream',
        'Cache-Control': 'no-store'
      });
      res.end(buf);
    });
  });
}

if (require.main === module) {
  const root = path.resolve(__dirname, '..');
  const port = Number(process.env.PORT) || 5173;
  createServer(root).listen(port, '127.0.0.1', () => {
    console.log(`本地预览已启动：http://127.0.0.1:${port}/index.html`);
    console.log('提示：页面读取线上 Firebase 数据（只读）；测试时不要点「保存云端 / 同步云端」等写按钮。');
    console.log('按 Ctrl+C 退出。');
  });
}

module.exports = { createServer };
