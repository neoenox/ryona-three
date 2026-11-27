#!/usr/bin/env node
// 音の再現プローブ。実ブラウザで AudioContext の start() と sfx.playCounts を数える。
//
//   node tools/probe-audio.mjs [--frames N]
//
// 出力: キー入力前後の ctx.state / resumeCount / startedSources と、各無音経路を直接呼んだときの playCounts の増分。
import fs from 'node:fs';
import { createServer } from 'vite';
import { chromium } from 'playwright';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DEFAULT_CHROMIUM = 'C:\\Users\\neoen\\AppData\\Local\\ms-playwright\\chromium-1255\\chrome-win64\\chrome.exe';
const frames = Number(process.argv[process.argv.indexOf('--frames') + 1] || 240);

const server = await createServer({ root: ROOT, configFile: false, server: { host: '127.0.0.1', port: 0, strictPort: false, watch: null }, logLevel: 'error' });
await server.listen();
const address = server.httpServer.address();
const port = typeof address === 'object' && address ? address.port : 5174;
const launchOptions = { headless: true };
if (process.env.PLAYWRIGHT_CHROMIUM || fs.existsSync(DEFAULT_CHROMIUM)) {
  launchOptions.executablePath = process.env.PLAYWRIGHT_CHROMIUM || DEFAULT_CHROMIUM;
}
const browser = await chromium.launch(launchOptions);
try {
  const page = await browser.newPage({ viewport: { width: 960, height: 540 } });
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  // start() をラップして、resume 待ちで音が鳴らなかった場合を検出する。
  await page.addInitScript(() => {
    window.__startedSources = 0;
    const Ctor = globalThis.AudioContext;
    if (!Ctor) return;
    const create = Ctor.prototype.createBufferSource;
    Ctor.prototype.createBufferSource = function (...args) {
      const src = create.apply(this, args);
      const start = src.start.bind(src);
      src.start = (...a) => { window.__startedSources++; return start(...a); };
      return src;
    };
  });
  await page.goto(`http://127.0.0.1:${port}/?game&sfxlog`, { waitUntil: 'load' });
  await page.waitForFunction(() => !!window.__game?.session, null, { timeout: 60000 });

  const before = await page.evaluate(() => ({
    sfx: !!window.__game.sfx, started: window.__startedSources,
  }));

  await page.keyboard.press('KeyJ');
  await page.waitForFunction(() => !!window.__game.sfx, null, { timeout: 10000 });
  await page.waitForTimeout(100);

  const afterKey = await page.evaluate(() => {
    const s = window.__game.sfx;
    return { state: s.ctx.state, resumeCount: s.resumeCount, started: window.__startedSources };
  });

  // 明示的に suspend してから鳴らす。再開待ちが無いと start() が呼ばれない（＝無音）。
  const suspended = await page.evaluate(async () => {
    const s = window.__game.sfx;
    const before = { resume: s.resumeCount, started: window.__startedSources, plays: s.playCounts.get(1) || 0 };
    await s.ctx.suspend();
    s.play(1, 1); // SfxId.Impact
    await new Promise(r => setTimeout(r, 300));
    return {
      state: s.ctx.state,
      resumeDelta: s.resumeCount - before.resume,
      startedDelta: window.__startedSources - before.started,
      playDelta: (s.playCounts.get(1) || 0) - before.plays,
    };
  });

  // 未結線だった経路を直接呼んで、音の出口まで届くかを見る。
  const hooks = await page.evaluate(() => {
    const g = window.__game, s = g.session, sfx = g.sfx;
    const snapshot = () => Object.fromEntries(sfx.playCounts);
    const call = (fn) => { const a = snapshot(); fn(); const b = snapshot(); return Object.fromEntries(Object.entries(b).filter(([k, v]) => v > (a[k] || 0))); };
    return {
      grapple: call(() => s.grapple.hooks.playSfx?.('impact', 1)),
      enemy: call(() => s.enemies[0].sfx?.('tell', 1)),
      enemyImpact: call(() => s.enemies[0].sfx?.('impact', 1)),
      footstep: call(() => g.animator?.footstep.emit(0)),
      bodyLanded: call(() => g.animator?.bodyLanded.emit(1)),
      mount: call(() => { s.mountSfx?.({ zone: 'face', left: true, damage: 1 }); }),
    };
  });

  // 普通の進行で足音・敵の合図・着地音が自然に鳴るか。
  await page.keyboard.down('KeyD');
  for (let i = 0; i < frames; i++) await page.evaluate(() => window.__game.step(1 / 60));
  await page.keyboard.up('KeyD');
  const played = await page.evaluate(() => {
    const sfx = window.__game.sfx;
    const listener = sfx.ctx.listener;
    return {
      counts: Object.fromEntries(sfx.playCounts),
      listener: { x: listener.positionX.value, y: listener.positionY.value, z: listener.positionZ.value },
    };
  });

  console.log(JSON.stringify({ before, afterKey, suspended, hooks, played, errors }, null, 2));
} finally {
  await browser.close();
  await server.close();
}
