#!/usr/bin/env node
// spike の撮影（tools/capture.mjs の出力）と Unity の基準（ryona-action/Verify/baseline/manifest.json）を、
// 同じ時刻のコマで左右に並べた compare.png を作る。対応は Verify/compare-conditions.md の 3 章。
//
//   node tools/compare.mjs <spike の撮影ディレクトリ...> [--rows 8] [--manifest <path>]
//
// 対応の取り方:
//   - Unity の f_m は t = m × 間隔（idle は 0.5 秒、ほかは 0.05 秒）。Unity の全フレームから rows 枚を等間隔に選ぶ。
//   - spike は実時間（コマ番号 ÷ 60）が最も近い保存フレームを選ぶ。capture.json の t はヒットストップで止まるので使わない。
//     spike の撮影が短くて届かないときは「範囲外」と書いて空ける（無理に最後のコマを当てない）。
//   - Unity の欠番（コマ落ち）は番号を時刻のマス目とみなす。motionseq も実時間で合わせる（場面の切れ目は Unity と一致しない）。
// 画像は Unity の見え方と同じ向き（capture.mjs の撮った画は CSS の左右反転を含む）。
// 出力: <spike の撮影ディレクトリ>/compare.png と compare.json（選んだ対応表）。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DEFAULT_MANIFEST = path.resolve(ROOT, '..', 'ryona-action', 'Verify', 'baseline', 'manifest.json');
const EXE = 'C:\\Users\\neoen\\AppData\\Local\\ms-playwright\\chromium-1255\\chrome-win64\\chrome.exe';

const argv = process.argv.slice(2);
const dirs = [];
let rows = 8;
let manifestPath = DEFAULT_MANIFEST;
for (let i = 0; i < argv.length; i++) {
  if (argv[i] === '--rows') rows = Number(argv[++i]);
  else if (argv[i] === '--manifest') manifestPath = path.resolve(argv[++i]);
  else dirs.push(path.resolve(argv[i]));
}
if (!dirs.length) { console.error('usage: node tools/compare.mjs <spike dir...> [--rows 8]'); process.exit(2); }
const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));

const pngName = (i) => `f_${String(i).padStart(2, '0')}.png`;
/** Unity の連番は場面によって f_00 / f_000 と桁が違うので、あるものを探す。 */
const findFrame = (dir, i) => [2, 3, 4].map((w) => path.join(dir, `f_${String(i).padStart(w, '0')}.png`)).find((f) => fs.existsSync(f)) ?? null;
const dataUrl = (file) => `data:image/png;base64,${fs.readFileSync(file).toString('base64')}`;

/** 1 場面ぶんの対応表を作る。 */
function pairUp(spikeDir) {
  const cap = JSON.parse(fs.readFileSync(path.join(spikeDir, 'capture.json'), 'utf8'));
  const key = cap.scenario;
  const unity = manifest[key];
  if (!unity || unity.status !== 'ok') throw new Error(`Unity の基準が無い: ${key}`);
  const interval = key === 'idle' ? 0.5 : 0.05;
  // Unity の連番は場面によって欠番がある（コマ落ち。facemount は 246 枚で番号は 0〜399）。
  // 番号を時刻のマス目（番号 × 間隔）とみなし、実在するファイルから等間隔に選ぶ。
  const uNums = fs.readdirSync(unity.dir).filter((f) => /^f_\d+\.png$/.test(f))
    .map((f) => Number(f.match(/\d+/)[0])).sort((a, b) => a - b);
  const frames = cap.frames;
  // spike の capture.json の t はゲーム内時刻でヒットストップ中は止まる。Unity は実時間で撮るので、
  // spike は保存番号の実時間（保存 k は (k × every + 1) / 60 秒）で合わせる。motionseq も同じ（every 3）。
  const every = cap.every ?? 1;
  const real = (k) => (k * every + 1) / 60;
  const last = frames.length - 1;
  const pairs = [];
  for (let r = 0; r < rows; r++) {
    const m = uNums[Math.round((r * (uNums.length - 1)) / Math.max(1, rows - 1))];
    const uT = m * interval;
    let s = null;
    if (uT <= real(last) + interval / 2) {
      let best = 0;
      for (let i = 1; i < frames.length; i++) if (Math.abs(real(i) - uT) < Math.abs(real(best) - uT)) best = i;
      s = { index: best, t: +real(best).toFixed(3), gameT: frames[best].t, row: frames[best] };
    }
    pairs.push({ unity: { index: m, t: +uT.toFixed(3), file: findFrame(unity.dir, m) },
      spike: s ? { index: s.index, t: s.t, file: path.join(spikeDir, frames[s.index].file ?? pngName(s.index)), state: s.row } : null });
  }
  return { key, cap, unity, interval, pairs, dir: spikeDir };
}

function stateLabel(st) {
  if (!st) return '';
  const parts = [];
  if (st.grappled) parts.push(`kind${st.kind}${st.wall ? ' 壁' : ''} stage${st.stage}`);
  if (st.down) parts.push('down');
  if (st.mount) parts.push(`mount${st.mount}`);
  if (st.haul) parts.push(`haul${st.haul}`);
  if (st.motionKey) parts.push(st.motionKey);
  return parts.join(' ');
}

function html(job) {
  const cell = (src, label, missing) => `<div class="c">${src ? `<img src="${src}">` : `<div class="na">${missing}</div>`}<span>${label}</span></div>`;
  const body = job.pairs.map((p) => {
    const u = cell(p.unity.file ? dataUrl(p.unity.file) : null, `Unity #${p.unity.index} t=${p.unity.t.toFixed(2)}`, 'Unity のコマが見つからない');
    const s = p.spike
      ? cell(dataUrl(p.spike.file), `spike #${p.spike.index} 実${p.spike.t.toFixed(2)}s（ゲーム${(p.spike.gameT ?? p.spike.t).toFixed(2)}） ${stateLabel(p.spike.state)}`, '')
      : cell(null, 'spike —', '範囲外（spike の撮影が短い）');
    return `<div class="r">${s}${u}</div>`;
  }).join('');
  return `<!doctype html><meta charset="utf-8"><style>
    body{margin:0;background:#111;font:13px sans-serif;color:#fff}
    h1{font-size:15px;margin:6px 8px}
    .r{display:flex}.c{position:relative;width:480px;height:270px;border:1px solid #333}
    .c img{width:480px;height:270px;display:block}
    .c span{position:absolute;left:4px;top:4px;background:rgba(0,0,0,.7);color:#ff0;padding:1px 4px}
    .na{width:480px;height:270px;display:flex;align-items:center;justify-content:center;color:#888}
  </style><h1>${job.key} — 左: spike（seed ${job.cap.seed ?? 'なし'}） / 右: Unity（${path.basename(job.unity.dir)}、${job.unity.frames} 枚 × ${job.interval} 秒）</h1>${body}`;
}

/**
 * motionseq を場面ごとに並べる。Unity の連番（motionseq-20261125-001954）は先頭が読み込み中で、場面 k は
 * #93 + 70 × (k − 1) から始まる（2026-11-26 に画とフレーム差で確認: #93 / #163 の大きな差、#233 frontpin・#303 wallpin・
 * #443 足取り・#513 引き起こし・#653 馬乗りの始まり）。場面 10 は #723 から #759 までしか無い。
 * spike は capture.json の motion（1〜10）と localStep（1/60 秒）で場面の中の時刻を取る。
 */
const UnityMotionSeqStart = 93;
const UnityMotionSeqPeriod = 70;
const MotionSeqLocalTimes = [1.0, 2.75];
function motionSeqHtml(job) {
  const frames = job.cap.frames;
  const keys = Object.fromEntries((job.cap.motions ?? []).map((m) => [m.id, m.key]));
  const cell = (src, label) => `<div class="c">${src ? `<img src="${src}">` : '<div class="na">無し</div>'}<span>${label}</span></div>`;
  let body = '';
  for (let k = 1; k <= 10; k++) {
    let row = '';
    for (const lt of MotionSeqLocalTimes) {
      const inScene = frames.filter((f) => f.motion === k);
      const s = inScene.length ? inScene.reduce((b, f) => (Math.abs(f.localStep / 60 - lt) < Math.abs(b.localStep / 60 - lt) ? f : b)) : null;
      const m = UnityMotionSeqStart + UnityMotionSeqPeriod * (k - 1) + Math.round(lt / 0.05);
      const uFile = findFrame(job.unity.dir, m);
      row += cell(s ? dataUrl(path.join(job.dir, s.file)) : null, `spike ${k} ${keys[k] ?? ''} ${(s.localStep / 60).toFixed(2)}s ${stateLabel(s)}`);
      row += cell(uFile ? dataUrl(uFile) : null, `Unity ${k} #${m} ${lt.toFixed(2)}s`);
    }
    body += `<div class="r">${row}</div>`;
  }
  return `<!doctype html><meta charset="utf-8"><style>
    body{margin:0;background:#111;font:12px sans-serif;color:#fff}
    h1{font-size:14px;margin:6px 8px}
    .r{display:flex}.c{position:relative;width:320px;height:180px;border:1px solid #333}
    .c img{width:320px;height:180px;display:block}
    .c span{position:absolute;left:3px;top:3px;background:rgba(0,0,0,.7);color:#ff0;padding:1px 3px}
    .na{width:320px;height:180px;display:flex;align-items:center;justify-content:center;color:#888}
  </style><h1>motionseq（場面ごと）— 各行: spike ${MotionSeqLocalTimes[0]}s | Unity ${MotionSeqLocalTimes[0]}s | spike ${MotionSeqLocalTimes[1]}s | Unity ${MotionSeqLocalTimes[1]}s（場面の始まりからの秒）</h1>${body}`;
}

const browser = await chromium.launch({ headless: true, ...(fs.existsSync(EXE) ? { executablePath: EXE } : {}) });
try {
  const page = await browser.newPage({ viewport: { width: 1290, height: 400 }, deviceScaleFactor: 1 });
  for (const dir of dirs) {
    const job = pairUp(dir);
    await page.setContent(html(job), { waitUntil: 'load' });
    const out = path.join(dir, 'compare.png');
    await page.screenshot({ path: out, fullPage: true });
    fs.writeFileSync(path.join(dir, 'compare.json'), JSON.stringify({
      scenario: job.key, unityDir: job.unity.dir, interval: job.interval, rows,
      pairs: job.pairs.map((p) => ({ unity: { index: p.unity.index, t: p.unity.t }, spike: p.spike ? { index: p.spike.index, t: p.spike.t, gameT: p.spike.gameT, state: stateLabel(p.spike.state) } : null })),
    }, null, 2));
    const missing = job.pairs.filter((p) => !p.spike).length;
    console.log(`${job.key}: ${out}${missing ? `（範囲外 ${missing}/${rows}）` : ''}`);
    if (job.key === 'motionseq') {
      await page.setContent(motionSeqHtml(job), { waitUntil: 'load' });
      const outScenes = path.join(dir, 'compare-scenes.png');
      await page.screenshot({ path: outScenes, fullPage: true });
      console.log(`motionseq（場面ごと）: ${outScenes}`);
    }
  }
} finally {
  await browser.close();
}
