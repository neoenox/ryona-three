#!/usr/bin/env node
/** spike の ?game を 1/60 秒刻みで進め、faceReading と段階を観測する（QA 側のみ）。 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

async function main() {
  const { chromium } = await import('playwright');
  const server = await createServer({
    root: ROOT, configFile: false,
    server: { host: '127.0.0.1', port: 0, strictPort: false, watch: null },
    logLevel: 'error',
  });
  let browser;
  try {
    await server.listen();
    const addr = server.httpServer?.address();
    const port = typeof addr === 'object' && addr ? addr.port : 5174;
    browser = await chromium.launch({
      headless: true,
      executablePath: 'C:\\Users\\neoen\\AppData\\Local\\ms-playwright\\chromium-1255\\chrome-win64\\chrome.exe',
    });
    const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
    page.on('pageerror', (e) => console.log('! pageerror', e.message));
    await page.goto(`http://127.0.0.1:${port}/?game&walladapter&titleshot=skip`, { waitUntil: 'load' });
    await page.waitForFunction(() => !!window.__game?.faceReading, null, { timeout: 30000 });
    await page.evaluate(() => { window.__manualFrames = true; });
    const rows = [];
    for (let i = 0; i < 1200; i++) {
      const r = await page.evaluate(() => {
        window.__game.step(1 / 60);
        const g = window.__game;
        const f = g.faceReading();
        const s = g.session;
        return {
          face: { visible: f.visible, inFrame: f.inFrame, facingAngle: f.facingAngle, readable: f.readable, blocker: f.blocker },
          stage: s.grapple?.session?.stage,
          wallStage: s.wallDirector?.phase ?? null,
          held: !!s.grapple?.session?.isHeld,
          hp: s.stats?.hp ?? null,
        };
      });
      rows.push(r);
      if (i % 120 === 0) console.log(i, JSON.stringify(r));
    }
    console.log('last', JSON.stringify(rows[rows.length - 1]));
  } finally {
    if (browser) await browser.close();
    await server.close();
  }
}
main().catch((e) => { console.error(e); process.exitCode = 1; });
