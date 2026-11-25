#!/usr/bin/env node
// spike（?game）を固定ステップで進め、Unity の基準と同じ 960x540 の PNG 連番にする。
//
//   node tools/capture.mjs <場面> [--frames N] [--every N] [--out DIR]
//   node tools/capture.mjs --list
//
// 場面名は Unity の 19 キー（motionseq, wristlock, pinball, ... idle）と overhead。
// 対応表は tools/scenarios.mjs、比較条件は Verify/compare-conditions.md。
//
// 仕組み:
//   - Vite をプログラムから起動（--url を渡したときは既存サーバを使う）。
//   - ページの最初のスクリプトより前に __manualFrames = true を入れ、rAF による実時間進行を止める。
//   - 1 コマ = __game.step(1/60)。描画は step の中で済む。
//   - ページ全体を 960x540 で撮る（canvas は CSS で左右反転されているので、撮った画は Unity と同じ +X が右）。
//     spike の HUD は現状 canvas の下に隠れて写らない（index.html の重なり順）。
//   - 出力: Verify/preview/<場面>-<timestamp>/f_00.png ... と capture.json（各コマの状態）。
//
// 乱数: --seed N を付けると Math.random を xorshift32（Verify/qa/capture-seeded.mjs と同じ）に差し替える。
//       付けないと固定しない（AI の判断が絡む場面は実行ごとに少し変わる）。
// 記録: 各ディレクトリに inventory.json（フレーム数・末尾の t・seed・撮影前後の HEAD と git status --porcelain）。
//       撮影中に src/ か tests/ が変わったら inventory.json の frozen が false になる（その撮影は撮り直す）。

import fs from 'node:fs';
import { execSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';
import { chromium } from 'playwright';
import { SCENARIOS, MOTIONSEQ, SCENARIO_KEYS } from './scenarios.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DEFAULT_OUT = path.join(ROOT, 'Verify', 'preview');
const DEFAULT_CHROMIUM = 'C:\\Users\\neoen\\AppData\\Local\\ms-playwright\\chromium-1255\\chrome-win64\\chrome.exe';
const WIDTH = 960;
const HEIGHT = 540;
const STEP = 1 / 60;

function parseArgs(argv) {
  const args = { _: [], frames: null, every: null, out: DEFAULT_OUT, url: null, headful: false, quiet: false, motionFrames: 210 };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--list' || a === '-l') args.list = true;
    else if (a === '--headful') args.headful = true;
    else if (a === '--quiet') args.quiet = true;
    else if (a === '--frames') args.frames = Number(argv[++i]);
    else if (a === '--every') args.every = Number(argv[++i]);
    else if (a === '--out') args.out = path.resolve(argv[++i]);
    else if (a === '--url') args.url = argv[++i];
    else if (a === '--motion-frames') args.motionFrames = Number(argv[++i]);
    else if (a === '--seed') args.seed = Number(argv[++i]) >>> 0;
    else if (a === '--help' || a === '-h') args.help = true;
    else if (a.startsWith('-')) throw new Error(`知らないオプション: ${a}`);
    else args._.push(a);
  }
  return args;
}

function stamp() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

function listScenarios() {
  console.log('場面                  Unity の撮影条件（既定フレーム / 間隔）');
  for (const key of SCENARIO_KEYS) {
    const s = SCENARIOS[key];
    const base = s.motionseq ? '10 場面 × 3.5 秒（0.05 秒ごと）' : `${s.frames} コマ（1/60 秒）`;
    console.log(`  ${key.padEnd(18)} ${base}`);
    console.log(`  ${' '.repeat(18)} query=${s.query}`);
    console.log(`  ${' '.repeat(18)} ${s.note}`);
  }
}

/** ページの最初のスクリプトより前に、固定ステップ用の口と、場面づくりの小さな道具を入れる。 */
const INIT_SCRIPT = (seed) => {
  window.__manualFrames = true;
  if (seed !== null && seed !== undefined) {
    let x = seed >>> 0;
    if (x === 0) x = 0x2f6e2b1;
    Math.random = () => { x ^= x << 13; x ^= x >>> 17; x ^= x << 5; x >>>= 0; return x / 0x100000000; };
    window.__seedValue = seed >>> 0;
  }
  window.__cap = {
    placeFront(e, s, d) {
      const spot = s.body.position.clone();
      spot.x += d;
      spot.z = s.body.position.z;
      e.place(spot, -Math.PI / 2);
    },
    placeBack(e, s, d) {
      const spot = s.body.position.clone();
      spot.x -= d;
      spot.z = s.body.position.z;
      e.place(spot, Math.PI / 2);
    },
    forceDown(s, e, forward) {
      s.stats.forceDown({ seconds: 12, reason: 'capture', attacker: { position: e.pos }, forward });
    },
    freezeOthers(s) {
      s.enemies.slice(1).forEach((x) => x.lockForHandOff(120));
    },
  };
};

async function openPage(browser, baseUrl, scenario, seed = null) {
  const page = await browser.newPage({ viewport: { width: WIDTH, height: HEIGHT }, deviceScaleFactor: 1 });
  const pageErrors = [];
  page.on('pageerror', (e) => { pageErrors.push(e.message); console.log(`! pageerror (${scenario}): ${e.message}`); });
  page.on('console', (m) => { if (m.type() === 'error') console.log(`! console.error (${scenario}): ${m.text()}`); });
  await page.addInitScript(INIT_SCRIPT, seed);
  await page.goto(`${baseUrl}/?${scenario.query}`, { waitUntil: 'load' });
  await page.waitForFunction(() => !!window.__game?.faceReading, null, { timeout: 60000 });
  // VRM のリグが組まれるまで待つ（引き起こし・馬乗りはリグが要る）。
  await page.waitForFunction(() => window.__game?.rig?.Ready === true, null, { timeout: 60000 });
  await page.evaluate(() => { window.__manualFrames = true; });
  return { page, pageErrors };
}

/** 1 コマ進め、同じ往復でゲームの状態を読む。 */
function stepAndState(page, frame) {
  return page.evaluate((f) => {
    window.__game.step(1 / 60);
    const s = window.__game.session;
    const g = s.grapple;
    return {
      frame: f,
      t: +s.now.toFixed(3),
      grappled: g.isGrappled,
      kind: g.kind,
      wall: g.isWallPin,
      stage: g.session?.stage ?? null,
      held: !!g.session?.isHeld,
      down: s.stats.isDown,
      mount: s.mount.s.stage,
      haul: s.haul.s.stage,
      hp: +s.stats.state.hp.toFixed(1),
    };
  }, frame);
}

async function saveFrame(page, file) {
  await page.screenshot({ path: file, clip: { x: 0, y: 0, width: WIDTH, height: HEIGHT } });
}

async function captureOne(browser, baseUrl, key, args) {
  const scenario = SCENARIOS[key];
  if (!scenario) throw new Error(`知らない場面: ${key}（--list で一覧）`);
  if (scenario.motionseq) return captureMotionSeq(browser, baseUrl, scenario, args);

  const outDir = path.join(args.out, `${key}-${stamp()}`);
  fs.mkdirSync(outDir, { recursive: true });
  const frames = args.frames ?? scenario.frames;
  const every = args.every ?? scenario.every ?? 1;
  const startedAt = new Date().toISOString();
  const { page, pageErrors } = await openPage(browser, baseUrl, scenario, args.seed ?? null);
  let setupResult = null;
  try {
    if (scenario.setup) setupResult = await page.evaluate(scenario.setup, scenario.setupArgs ?? {});
    const rows = [];
    let saved = 0;
    for (let i = 0; i < frames; i++) {
      const st = await stepAndState(page, i);
      if (i % every === 0) {
        const file = `f_${String(saved).padStart(2, '0')}.png`;
        await saveFrame(page, path.join(outDir, file));
        rows.push({ file, step: i, ...st });
        saved++;
      }
      if (!args.quiet && (i + 1) % 60 === 0) process.stdout.write(`  ${key}: ${i + 1}/${frames} コマ（保存 ${saved}）\n`);
    }
    const meta = {
      scenario: key,
      unityKey: scenario.unity,
      query: scenario.query,
      note: scenario.note,
      viewport: { width: WIDTH, height: HEIGHT },
      stepSeconds: STEP,
      framesStepped: frames,
      framesSaved: saved,
      every,
      setupResult,
      pageErrors,
      startedAt,
      finishedAt: new Date().toISOString(),
      frames: rows,
      compareConditions: 'Verify/compare-conditions.md',
    };
    meta.seed = args.seed ?? null;
    fs.writeFileSync(path.join(outDir, 'capture.json'), JSON.stringify(meta, null, 2));
    writeInventory(outDir, key, rows, args);
    console.log(`${key}: ${outDir}`);
    console.log(`  保存 ${saved} 枚（${frames} コマ、1 コマ ${STEP.toFixed(4)} 秒、every=${every}）`);
    return { key, outDir, saved, meta };
  } finally {
    await page.close();
  }
}

/** Unity の -motionseq=1..10 相当。10 場面を別ページで 3.5 秒ずつ進め、0.05 秒ごとに残す。 */
async function captureMotionSeq(browser, baseUrl, scenario, args) {
  const outDir = path.join(args.out, `motionseq-${stamp()}`);
  fs.mkdirSync(outDir, { recursive: true });
  const every = args.every ?? 3;
  const motionFrames = args.motionFrames;
  const startedAt = new Date().toISOString();
  const rows = [];
  const motions = [];
  let saved = 0;
  for (const m of MOTIONSEQ) {
    const sub = SCENARIOS[m.scenario];
    if (!sub) throw new Error(`motionseq の場面が無い: ${m.scenario}`);
    const { page, pageErrors } = await openPage(browser, baseUrl, sub, args.seed ?? null);
    try {
      const setupResult = sub.setup ? await page.evaluate(sub.setup, sub.setupArgs ?? {}) : null;
      const startSaved = saved;
      for (let i = 0; i < motionFrames; i++) {
        const st = await stepAndState(page, i);
        if (i % every === 0) {
          const file = `f_${String(saved).padStart(2, '0')}.png`;
          await saveFrame(page, path.join(outDir, file));
          rows.push({ file, motion: m.id, motionKey: m.key, localStep: i, globalStep: (m.id - 1) * motionFrames + i, ...st });
          saved++;
        }
      }
      motions.push({ ...m, framesSaved: saved - startSaved, pageErrors, setupResult });
      if (!args.quiet) process.stdout.write(`  motionseq ${m.id}/10 ${m.key}: 保存 ${saved} 枚\n`);
    } finally {
      await page.close();
    }
  }
  const meta = {
    scenario: 'motionseq',
    unityKey: scenario.unity,
    query: scenario.query,
    note: scenario.note,
    viewport: { width: WIDTH, height: HEIGHT },
    stepSeconds: STEP,
    framesStepped: MOTIONSEQ.length * motionFrames,
    framesSaved: saved,
    every,
    motionFrames,
    motions,
    pageErrors: [],
    startedAt,
    finishedAt: new Date().toISOString(),
    frames: rows,
    compareConditions: 'Verify/compare-conditions.md',
  };
  meta.seed = args.seed ?? null;
  fs.writeFileSync(path.join(outDir, 'capture.json'), JSON.stringify(meta, null, 2));
  writeInventory(outDir, 'motionseq', rows, args);
  console.log(`motionseq: ${outDir}`);
  console.log(`  保存 ${saved} 枚（${MOTIONSEQ.length} 場面 × ${motionFrames} コマ、every=${every}）`);
  return { key: 'motionseq', outDir, saved, meta };
}

function gitState() {
  const run = (c) => { try { return execSync(`git ${c}`, { cwd: ROOT, encoding: 'utf8' }).trim(); } catch { return null; } };
  return { head: run('rev-parse --short HEAD'), status: run('status --porcelain') };
}

/** フレーム数・末尾の t・乱数・撮影前後の HEAD と作業ツリーを残す。src/ と tests/ の変化だけを「凍結が破れた」とみなす。 */
function writeInventory(outDir, key, rows, args) {
  const after = gitState();
  const before = args.gitBefore;
  const srcLines = (st) => (st ?? '').split('\n').filter((l) => /\s(src|tests)\//.test(l)).join('\n');
  const inv = {
    scenario: key, framesSaved: rows.length,
    firstT: rows[0]?.t ?? null, lastT: rows[rows.length - 1]?.t ?? null,
    seed: args.seed ?? null,
    headBefore: before.head, headAfter: after.head,
    statusBefore: before.status, statusAfter: after.status,
    frozen: before.head === after.head && srcLines(before.status) === srcLines(after.status),
    command: `node tools/capture.mjs ${process.argv.slice(2).join(' ')}`,
  };
  fs.writeFileSync(path.join(outDir, 'inventory.json'), JSON.stringify(inv, null, 2));
  if (!inv.frozen) console.log(`! ${key}: 撮影中に HEAD か src/tests が変わった。撮り直すこと`);
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  args.gitBefore = gitState();
  if (args.help || (!args._.length && !args.list)) {
    console.log('使い方: node tools/capture.mjs <場面...> [--seed N] [--frames N] [--every N] [--out DIR] [--url URL]');
    console.log('        node tools/capture.mjs --list');
    return;
  }
  if (args.list) { listScenarios(); return; }

  const chromiumImpl = chromium;
  const launchOptions = { headless: !args.headful };
  const exe = process.env.PLAYWRIGHT_CHROMIUM ?? DEFAULT_CHROMIUM;
  if (fs.existsSync(exe)) launchOptions.executablePath = exe;
  else console.log(`! Chromium が見つからないので既定の実行ファイルを使う: ${exe}`);

  let server = null;
  let baseUrl = args.url;
  if (!baseUrl) {
    server = await createServer({
      root: ROOT, configFile: false,
      server: { host: '127.0.0.1', port: 0, strictPort: false, watch: null },
      logLevel: 'error',
    });
    await server.listen();
    const addr = server.httpServer?.address();
    const port = typeof addr === 'object' && addr ? addr.port : 5174;
    baseUrl = `http://127.0.0.1:${port}`;
  }
  baseUrl = baseUrl.replace(/\/$/, '');

  const browser = await chromiumImpl.launch(launchOptions);
  try {
    for (const key of args._) await captureOne(browser, baseUrl, key, args);
  } finally {
    await browser.close();
    if (server) await server.close();
  }
}

main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
