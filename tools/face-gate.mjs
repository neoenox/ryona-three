#!/usr/bin/env node
// M2 の顔可視率ゲート。壁拘束の 4 段の readable 率を実測し、基準値より悪化していたら終了コード 1。
//
// 計測は Verify/qa/measure-phases-v2.mjs と同じ（Unity WallPinRuntimeTests.cs:1077-1098 の絞り込み）:
//   - ?game&titleshot=skip で gameMain の固定経路を測る（?walladapter は entry.ts が ?game では読まないため付けない）
//     1/60 秒 × frames 手動で進める（骨が揃ってから。起動直後から rAF は止める）
//   - Held（stage === 8）のフレームだけを数える
//   - 段の判別・集計は src/game/faceRatio.ts（classifyFaceStage / aggregateRatios）をそのまま使う
// 判定も src/game/faceRatio.ts の judgeFaceRatios（基準値 FaceBaseline と Unity の下限 FaceRequiredRatio）。
// 下限の未達は「未達」と表示するだけで失敗にしない（基準からの悪化だけを落とす）。
//
//   node tools/face-gate.mjs [--frames 4200] [--out <json>] [--query <q>]
// 出力 JSON には HEAD と、計測前後の git status --porcelain を記録する。
import fs from 'node:fs';
import path from 'node:path';
import { execSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';
import { chromiumLaunchOptions } from './chromium.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const opt = (name, def) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : def; };
const frames = Number(opt('--frames', 4200));
const query = opt('--query', 'game&titleshot=skip');
const out = opt('--out', path.join(ROOT, 'Verify', 'qa', 'face-gate-last.json'));
// --shots 1299,1650 : 同じ通しで、そのコマの PNG を <out 名>-shots/ に残す（原因を画で見る用）。
const shots = opt('--shots', '').split(',').filter(Boolean).map(Number);

const git = (cmd) => execSync(`git ${cmd}`, { cwd: ROOT, encoding: 'utf8' }).trim();
const headBefore = git('rev-parse --short HEAD');
const statusBefore = git('status --porcelain');

const { chromium } = await import('playwright');
const server = await createServer({
  root: ROOT, configFile: false,
  server: { host: '127.0.0.1', port: 0, strictPort: false, watch: null }, logLevel: 'error',
});
await server.listen();
const faceRatio = await server.ssrLoadModule('/src/game/faceRatio.ts');
const addr = server.httpServer.address();
const port = typeof addr === 'object' && addr ? addr.port : 5174;
const browser = await chromium.launch(chromiumLaunchOptions({ headless: true }));
let exitCode = 0;
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  const pageErrors = [];
  page.on('pageerror', (e) => pageErrors.push(e.message));
  // 起動直後から手動フレームにし（自動の rAF で時間が進まない）、VRM の骨が揃ってから進める。
  // measure-phases-v2.mjs は読み込みを待たずに進めるので、骨が揃うフレーム（実測 13 前後）が実行ごとに揺れる。
  await page.addInitScript(() => { window.__manualFrames = true; });
  await page.goto(`http://127.0.0.1:${port}/?${query}`, { waitUntil: 'load' });
  await page.waitForFunction(() => !!window.__game?.faceReading && !!window.__game?.rig?.Ready, null, { timeout: 60000 });

  // 1 回の evaluate で 300 フレームずつ進める（1 フレームずつより速い。中身は measure-phases-v2 と同じ）。
  const rows = [];
  for (let start = 0; start < frames; start += 300) {
    const n = Math.min(300, frames - start);
    const chunk = await page.evaluate(({ start, n }) => {
      const res = [];
      for (let k = 0; k < n; k++) {
        window.__game.step(1 / 60);
        const g = window.__game, f = g.faceReading(), s = g.session, ws = s.grapple?.session;
        res.push({
          frame: start + k, t: +s.now.toFixed(3),
          stage: ws?.stage ?? null, readable: f.readable === true,
          visible: f.visible, facingAngle: f.facingAngle, blocker: f.blocker ?? null,
          isWallGangActive: !!ws?.gangActive, isWallSplitActive: !!ws?.isSplitActive,
          wallPauseRemaining: s.wall?.wallPauseRemaining ?? 0, splitWeight: ws?.splitWeight ?? 0,
        });
      }
      return res;
    }, { start, n });
    rows.push(...chunk);
  }

  const held = rows.filter((r) => r.stage === 8);
  const perStage = [0, 1, 2, 3].map((stage) => held.filter((r) => faceRatio.classifyFaceStage(r) === stage));
  const hiddenByStage = perStage.map((inStage) => inStage.filter((r) => !r.readable && r.visible < 0.6).length);
  const ratios = faceRatio.aggregateRatios(held);
  const judged = faceRatio.judgeFaceRatios(ratios.stages, undefined, undefined, hiddenByStage);
  const stages = judged.map((j) => {
    const inStage = perStage[j.stage];
    const bad = inStage.filter((r) => !r.readable);
    const blockers = {};
    for (const r of bad) if (r.blocker) blockers[r.blocker] = (blockers[r.blocker] ?? 0) + 1;
    return {
      ...j, name: faceRatio.FaceStageNames[j.stage],
      total: inStage.length, readable: inStage.length - bad.length,
      turned: bad.filter((r) => r.visible >= 0.6 && r.facingAngle > 60).length,
      hidden: hiddenByStage[j.stage],
      blockers,
      // 失敗が続いた区間（フレーム番号）。原因を探すときの入口。
      failRuns: runs(bad.map((r) => r.frame)),
    };
  });

  // 指定コマの画。同じ手順を頭からやり直して撮る（場面は決定的なので番号は一致する）。
  if (shots.length) {
    const dir = path.join(ROOT, 'Verify', 'qa', path.basename(out, '.json') + '-shots');
    fs.mkdirSync(dir, { recursive: true });
    await page.goto(`http://127.0.0.1:${port}/?${query}`, { waitUntil: 'load' });
    await page.waitForFunction(() => !!window.__game?.faceReading && !!window.__game?.rig?.Ready, null, { timeout: 60000 });
    let at = 0;
    for (const f of [...shots].sort((a, b) => a - b)) {
      if (f > at) {
        await page.evaluate((n) => { for (let i = 0; i < n; i++) window.__game.step(1 / 60); }, f - at);
        at = f;
      }
      const seen = await page.evaluate(() => { const f = window.__game.faceReading(); return { facing: +f.facingAngle.toFixed(1), visible: f.visible, readable: f.readable }; });
      await page.screenshot({ path: path.join(dir, `f_${String(f).padStart(4, '0')}.png`) });
      console.log(`shot #${f} facing ${seen.facing} visible ${seen.visible} readable ${seen.readable}`);
    }
  }

  const statusAfter = git('status --porcelain');
  const headAfter = git('rev-parse --short HEAD');
  const result = {
    command: `node tools/face-gate.mjs ${args.join(' ')}`.trim(), query, frames,
    headBefore, headAfter, statusBefore, statusAfter,
    gangFirstFrame: rows.find((r) => r.isWallGangActive)?.frame ?? null,
    heldFrames: held.length, pageErrors, transition: ratios.transition, stages, rows,
  };
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, JSON.stringify(result, null, 2));

  console.log(`HEAD ${headBefore} -> ${headAfter}  frames ${frames}  held ${held.length}  gang@${result.gangFirstFrame}`);
  console.log(`status(before) ${statusBefore ? statusBefore.split('\n').length + ' 件' : '空'} / status(after) ${statusAfter ? statusAfter.split('\n').length + ' 件' : '空'}`);
  for (const s of stages) {
    const r = s.ratio === null ? 'null' : s.ratio.toFixed(4);
    console.log(`${s.name.padEnd(8)} ${r} (${s.readable}/${s.total})  下限${s.required} ${s.meetsRequired ? '達' : '未達'}  基準${s.baseline.toFixed(4)} ${s.notWorse ? '悪化なし' : '悪化'}  turned ${s.turned} hidden ${s.hidden} ${JSON.stringify(s.blockers)}  runs ${s.failRuns.map((x) => x.join('-')).join(' ')}`);
  }
  if (pageErrors.length) console.log('pageErrors:', pageErrors);
  if (headBefore !== headAfter || statusBefore !== statusAfter) {
    console.log('計測中に HEAD か作業ツリーが変わった。この計測は破棄して撮り直す。');
    exitCode = 2;
  } else if (stages.some((s) => !s.notWorse)) {
    exitCode = 1;
  }
  console.log(`-> ${out}`);
} finally {
  await browser.close();
  await server.close();
}
process.exit(exitCode);

function runs(framesList) {
  const res = [];
  for (const f of framesList) {
    const last = res[res.length - 1];
    if (last && f === last[1] + 1) last[1] = f; else res.push([f, f]);
  }
  return res;
}
