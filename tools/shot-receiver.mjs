// 検証用: ページから POST された JPEG（data URL）を shots/ へ保存する小さな受信サーバ（開発時だけ使う）。
import { createServer } from 'node:http';
import { writeFileSync, mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';

const dir = resolve(process.argv[2] ?? 'shots');
mkdirSync(dir, { recursive: true });
createServer((req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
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
}).listen(5300, () => console.log('shot receiver on 5300'));
