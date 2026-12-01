// 検証用: ページから POST された JPEG（data URL）を shots/ へ保存する小さな受信サーバ（開発時だけ使う）。
// 外部から触られないよう 127.0.0.1 だけで待ち受け、CORS は localhost 由来のページにだけ開ける。
import { createServer } from 'node:http';
import { writeFileSync, mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';

const HOST = '127.0.0.1';
const PORT = 5300;
const LOCAL_ORIGIN = /^https?:\/\/(?:localhost|127\.0\.0\.1)(?::\d+)?$/;

const dir = resolve(process.argv[2] ?? 'shots');
mkdirSync(dir, { recursive: true });
createServer((req, res) => {
  const origin = req.headers.origin;
  if (origin && !LOCAL_ORIGIN.test(origin)) {
    res.statusCode = 403;
    res.end('origin not allowed');
    return;
  }
  if (origin) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
  }
  res.setHeader('Access-Control-Allow-Headers', '*');
  if (req.method === 'OPTIONS') { res.end(); return; }
  let body = '';
  req.on('data', c => { body += c; });
  req.on('end', () => {
    try {
      const { name, data } = JSON.parse(body);
      if (!/^[\w\-.]+\.jpg$/.test(name)) throw new Error('bad name');
      writeFileSync(join(dir, name), Buffer.from(data.replace(/^data:image\/jpeg;base64,/, ''), 'base64'));
      res.end('ok');
    } catch (e) { res.statusCode = 400; res.end(String(e)); }
  });
}).listen(PORT, HOST, () => console.log(`shot receiver on http://${HOST}:${PORT}`));
