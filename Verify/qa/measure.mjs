#!/usr/bin/env node
/**
 * test-player による spike の実プレイ再計測。
 * 同じ定義: readable = visible >= 0.6 && facingAngle <= 60。
 * 出力: Verify/qa/measure-<case>.json と代表 PNG。
 * src/** は変更しない。?game の公開口 (__game.step / faceReading) だけを使う。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const OUT = path.join(ROOT, 'Verify', 'qa');
const EXE = 'C:\\Users\\neoen\\AppData\\Local\\ms-playwright\\chromium-1255\\chrome-win64\\chrome.exe';

const CASES = [
  { name: 'wall-held',        query: 'game&walladapter&titleshot=skip',                 frames: 1200 },
  { name: 'wall-noadapter',   query: 'game&titleshot=skip',                            frames: 1200 },
  { name: 'lane-held',        query: 'game&nowallpin&titleshot=skip',                  frames: 900 },
];

async function main() {
  fs.mkdirSync(OUT, { recursive: true });
  const { chromium } = await import('playwright');
  const server = await createServer({
    root: ROOT, configFile: false,
    server: { host: '127.0.0.1', port: 0, strictPort: false, watch: null }, logLevel: 'error',
  });
  let browser;
  try {
    await server.listen();
    const addr = server.httpServer?.address();
    const port = typeof addr === 'object' && addr ? addr.port : 5174;
    browser = await chromium.launch({ headless: true, executablePath: EXE });
    for (const c of CASES) {
      const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
      page.on('pageerror', (e) => console.log(`! ${c.name} pageerror: ${e.message}`));
      await page.goto(`http://127.0.0.1:${port}/?${c.query}`, { waitUntil: 'load' });
      await page.waitForFunction(() => !!window.__game?.faceReading, null, { timeout: 30000 });
      await page.evaluate(() => { window.__manualFrames = true; });
      const rows = [];
      for (let i = 0; i < c.frames; i++) {
        const r = await page.evaluate((frameIndex) => {
          window.__game.step(1 / 60);
          const g = window.__game, f = g.faceReading(), s = g.session;
          return {
            frame: frameIndex,
            visible: f.visible, inFrame: f.inFrame, unblocked: f.unblocked,
            facingAngle: f.facingAngle, readable: f.readable, blocker: f.blocker,
            size: f.size,
            stage: s.grapple?.session?.stage ?? null,
            assist: !!s.grapple?.session?.assist,
            candidate: !!s.grapple?.session?.assistCandidate,
            phase: s.wallDirector?.phase ?? null,
          };
        }, i);
        rows.push(r);
      }
      // stage=8 の内訳を同じ定義で数える
      const held = rows.filter((r) => r.stage === 8);
      const sum = (arr) => ({
        frames: arr.length,
        readable: arr.filter((r) => r.visible >= 0.6 && r.facingAngle <= 60).length,
        lowVisible: arr.filter((r) => r.visible < 0.6).length,
        facingOver: arr.filter((r) => r.facingAngle > 60).length,
        avgVisible: arr.length ? +(arr.reduce((a, r) => a + r.visible, 0) / arr.length).toFixed(3) : 0,
        minVisible: arr.length ? Math.min(...arr.map((r) => r.visible)) : 0,
        maxFacing: arr.length ? +Math.max(...arr.map((r) => r.facingAngle)).toFixed(1) : 0,
        blockers: arr.reduce((acc, r) => { if (r.blocker) acc[r.blocker] = (acc[r.blocker] ?? 0) + 1; return acc; }, {}),
      });
      const solo = held.filter((r) => !r.assist && !r.candidate);
      const withAssist = held.filter((r) => r.assist || r.candidate);
      const result = {
        case: c.name, frames: c.frames,
        all: sum(rows), heldStage8: sum(held),
        heldSolo: sum(solo), heldWithAssist: sum(withAssist),
        rows,
      };
      fs.writeFileSync(path.join(OUT, `measure-${c.name}.json`), JSON.stringify(result, null, 2));
      console.log(c.name, JSON.stringify({ all: result.all, heldStage8: result.heldStage8, heldSolo: result.heldSolo, heldWithAssist: result.heldWithAssist }));
      await page.close();
    }
  } finally {
    if (browser) await browser.close();
    await server.close();
  }
}
main().catch((e) => { console.error(e); process.exitCode = 1; });
