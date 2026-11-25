#!/usr/bin/env node
// 撮った連番から「動きの不自然さ」を数字で拾う（MioPrototype/tools/motion_audit.py の Node 版）。
//
// 定義は Unity 版と同じ:
//   各 PNG をグレースケール → 160x90 へ BILINEAR（Pillow の triangle フィルタ）で縮小
//   → 直前フレームとの画素ごとの絶対差の平均（avg）・最大（peak）・peak/avg（ratio）
//
//   node tools/motion_audit.mjs <dir> [--threshold 5] [--top 6]
//   node tools/motion_audit.mjs --compare <before> <after>
//   node tools/motion_audit.mjs <dir> --strip 110 117 [-o seq.png]
//   node tools/motion_audit.mjs --list
//   --every N: 番号が N の倍数のコマだけを読む。spike（1/60 秒）を Unity（0.05 秒）と比べるときは --every 3。
//              付けないと隣り合うコマの差が小さく出て、Unity の avg / peak と比べられない。
//
// 終了コード: 0 = 問題なし / 1 = しきい値超え・比較で悪化・読み込み失敗。
// 画像ライブラリは使わない（PNG の展開は node:zlib）。Pillow の BILINEAR に合わせて、
// 縮小時は三角形フィルタの支持幅を縮小率ぶん広げる（アンチエイリアス付き）。

import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PREVIEW_ROOT = path.join(ROOT, 'Verify', 'preview');
const OUT_W = 160;
const OUT_H = 90;

// ---------------------------------------------------------------- PNG 読み込み

function paeth(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
}

/** 8bit / 非インタレースの PNG を { width, height, colorType, data } に展開する。 */
function decodePng(buf) {
  const sig = [137, 80, 78, 71, 13, 10, 26, 10];
  for (let i = 0; i < sig.length; i++) if (buf[i] !== sig[i]) throw new Error('PNG シグネチャが違う');
  let pos = 8;
  let ihdr = null;
  let palette = null;
  let trns = null;
  const idat = [];
  while (pos + 8 <= buf.length) {
    const len = buf.readUInt32BE(pos);
    const type = buf.toString('ascii', pos + 4, pos + 8);
    const data = buf.subarray(pos + 8, pos + 8 + len);
    pos += 12 + len;
    if (type === 'IHDR') {
      ihdr = {
        width: data.readUInt32BE(0),
        height: data.readUInt32BE(4),
        bitDepth: data[8],
        colorType: data[9],
        compression: data[10],
        filter: data[11],
        interlace: data[12],
      };
    } else if (type === 'PLTE') palette = data;
    else if (type === 'tRNS') trns = data;
    else if (type === 'IDAT') idat.push(data);
    else if (type === 'IEND') break;
  }
  if (!ihdr) throw new Error('IHDR が無い');
  const { width, height, bitDepth, colorType, compression, interlace } = ihdr;
  if (bitDepth !== 8) throw new Error(`bitDepth=${bitDepth} は未対応（8 のみ）`);
  if (compression !== 0) throw new Error(`compression=${compression} は未対応`);
  if (interlace !== 0) throw new Error('インタレース PNG は未対応');
  const channels = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[colorType];
  if (!channels) throw new Error(`colorType=${colorType} は未対応`);
  if (!idat.length) throw new Error('IDAT が無い');

  const raw = zlib.inflateSync(Buffer.concat(idat));
  const bpp = channels;
  const rowBytes = width * bpp;
  const out = Buffer.alloc(rowBytes * height);
  let p = 0;
  for (let y = 0; y < height; y++) {
    const filter = raw[p++];
    const row = y * rowBytes;
    for (let x = 0; x < rowBytes; x++) {
      const v = raw[p++];
      const a = x >= bpp ? out[row + x - bpp] : 0;
      const b = y > 0 ? out[row - rowBytes + x] : 0;
      const c = x >= bpp && y > 0 ? out[row - rowBytes + x - bpp] : 0;
      let value;
      switch (filter) {
        case 0: value = v; break;
        case 1: value = v + a; break;
        case 2: value = v + b; break;
        case 3: value = v + ((a + b) >> 1); break;
        case 4: value = v + paeth(a, b, c); break;
        default: throw new Error(`未知の PNG フィルタ: ${filter}`);
      }
      out[row + x] = value & 0xff;
    }
  }
  return { width, height, colorType, data: out, palette, trns };
}

/** RGB(A) / グレースケール / パレットを 8bit グレースケールへ（Pillow の convert("L") と同じ係数）。 */
function toGray(img) {
  const { width, height, colorType, data, palette } = img;
  const n = width * height;
  const gray = new Uint8Array(n);
  if (colorType === 0 || colorType === 4) {
    const bpp = colorType === 0 ? 1 : 2;
    for (let i = 0; i < n; i++) gray[i] = data[i * bpp];
    return gray;
  }
  if (colorType === 3) {
    if (!palette) throw new Error('パレット PNG に PLTE が無い');
    for (let i = 0; i < n; i++) {
      const idx = data[i];
      const r = palette[idx * 3], g = palette[idx * 3 + 1], b = palette[idx * 3 + 2];
      gray[i] = (r * 299 + g * 587 + b * 114) / 1000 | 0;
    }
    return gray;
  }
  const bpp = colorType === 2 ? 3 : 4;
  for (let i = 0; i < n; i++) {
    const o = i * bpp;
    const r = data[o], g = data[o + 1], b = data[o + 2];
    gray[i] = (r * 299 + g * 587 + b * 114) / 1000 | 0;
  }
  return gray;
}

/** Pillow の BILINEAR（triangle）の係数。縮小時は支持幅を縮小率ぶん広げる。 */
function precomputeCoeffs(inSize, outSize) {
  const scale = inSize / outSize;
  const filterscale = Math.max(1, scale);
  const support = filterscale;
  const coeffs = new Array(outSize);
  for (let xx = 0; xx < outSize; xx++) {
    const center = (xx + 0.5) * scale - 0.5;
    let xmin = Math.floor(center - support + 0.5);
    let xmax = Math.floor(center + support + 0.5);
    if (xmin < 0) xmin = 0;
    if (xmax > inSize) xmax = inSize;
    const list = [];
    let sum = 0;
    for (let x = xmin; x < xmax; x++) {
      const w = Math.max(0, 1 - Math.abs((x + 0.5 - center) / filterscale));
      if (w > 0) { list.push([x, w]); sum += w; }
    }
    if (sum > 0) for (const item of list) item[1] /= sum;
    coeffs[xx] = list;
  }
  return coeffs;
}

function resampleGray(src, sw, sh, dw, dh) {
  const cx = precomputeCoeffs(sw, dw);
  const tmp = new Float32Array(dw * sh);
  for (let y = 0; y < sh; y++) {
    const row = y * sw;
    for (let x = 0; x < dw; x++) {
      let v = 0;
      for (const [i, w] of cx[x]) v += src[row + i] * w;
      tmp[y * dw + x] = v;
    }
  }
  const cy = precomputeCoeffs(sh, dh);
  const out = new Uint8Array(dw * dh);
  for (let y = 0; y < dh; y++) {
    for (let x = 0; x < dw; x++) {
      let v = 0;
      for (const [j, w] of cy[y]) v += tmp[j * dw + x] * w;
      out[y * dw + x] = Math.max(0, Math.min(255, Math.round(v)));
    }
  }
  return out;
}

function loadGray160(file) {
  const img = decodePng(fs.readFileSync(file));
  const gray = toGray(img);
  return { width: OUT_W, height: OUT_H, data: resampleGray(gray, img.width, img.height, OUT_W, OUT_H) };
}

// ---------------------------------------------------------------- 連番の探索

const FRAME_RE = /^f_(\d+)\.png$/i;
/** --every N: f_ の番号が N の倍数のコマだけを読む（spike の 1/60 秒を Unity の 0.05 秒に合わせるときは 3）。 */
let EVERY = 1;

function frameFiles(dir) {
  const files = fs.readdirSync(dir)
    .filter((n) => FRAME_RE.test(n))
    .map((n) => ({ name: n, index: Number(n.match(FRAME_RE)[1]), path: path.join(dir, n) }))
    .sort((a, b) => a.index - b.index);
  return EVERY > 1 ? files.filter((f) => f.index % EVERY === 0) : files;
}

function diffValues(dir) {
  const files = frameFiles(dir);
  if (files.length < 3) return { values: [], indices: [], files };
  let prev = null;
  const values = [];
  const indices = [];
  for (const f of files) {
    const im = loadGray160(f.path);
    if (prev) {
      let sum = 0;
      for (let i = 0; i < im.data.length; i++) sum += Math.abs(im.data[i] - prev.data[i]);
      values.push(sum / im.data.length);
      indices.push(f.index);
    }
    prev = im;
  }
  return { values, indices, files };
}

function stats(values) {
  const avg = values.reduce((a, b) => a + b, 0) / values.length;
  const peak = Math.max(...values);
  return { avg, peak, ratio: avg > 0 ? peak / avg : 0 };
}

function auditDir(dir, top, threshold) {
  const { values, indices, files } = diffValues(dir);
  if (!values.length) {
    console.log(`  ! フレームが足りない: ${dir}（${files.length} 枚）`);
    return { dir, error: 'too few frames', ratio: 0 };
  }
  const { avg, peak, ratio } = stats(values);
  console.log(path.basename(dir));
  console.log(`  ${values.length + 1} フレーム  平均差 ${avg.toFixed(2)}  最大 ${peak.toFixed(2)} (${ratio.toFixed(1)}倍)`);
  const order = values.map((v, i) => i).sort((a, b) => values[b] - values[a]).slice(0, top).sort((a, b) => a - b);
  for (const i of order) {
    const r = avg > 0 ? values[i] / avg : 0;
    const mark = threshold !== null && r >= threshold ? '  <- 要確認' : '';
    console.log(`    #${indices[i]}->#${indices[i] + 1}  差 ${values[i].toFixed(2)}  (${r.toFixed(1)}倍)${mark}`);
  }
  if (threshold !== null && ratio >= threshold) console.log(`  ! 最大 ${ratio.toFixed(1)} 倍がしきい値 ${threshold} 倍を超えている`);
  return { dir, frames: values.length + 1, avg: +avg.toFixed(3), peak: +peak.toFixed(3), ratio: +ratio.toFixed(2), top: order.map((i) => ({ from: indices[i], to: indices[i] + 1, diff: +values[i].toFixed(3) })) };
}

function compare(a, b) {
  const va = diffValues(a).values;
  const vb = diffValues(b).values;
  if (!va.length || !vb.length) { console.log('! 比較できない（フレーム不足）'); return 1; }
  const sa = stats(va), sb = stats(vb);
  console.log(`${path.basename(a)}: 最大 ${sa.peak.toFixed(2)} (${sa.ratio.toFixed(1)}倍)`);
  console.log(`${path.basename(b)}: 最大 ${sb.peak.toFixed(2)} (${sb.ratio.toFixed(1)}倍)`);
  if (sb.ratio < sa.ratio) { console.log(`  改善: ${(sa.ratio - sb.ratio).toFixed(1)} 倍ぶん下がった`); return 0; }
  if (sb.ratio > sa.ratio) { console.log(`  悪化: ${(sb.ratio - sa.ratio).toFixed(1)} 倍ぶん上がった`); return 1; }
  console.log('  変化なし');
  return 0;
}

// ---------------------------------------------------------------- strip（PNG 書き出し）

const CRC_TABLE = (() => {
  const table = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c;
  }
  return table;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}

function encodePngRgb(width, height, rgb) {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; ihdr[9] = 2; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  const stride = width * 3;
  const src = Buffer.from(rgb.buffer, rgb.byteOffset, rgb.byteLength);
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0;
    src.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }
  return Buffer.concat([sig, pngChunk('IHDR', ihdr), pngChunk('IDAT', zlib.deflateSync(raw, { level: 9 })), pngChunk('IEND', Buffer.alloc(0))]);
}

function decodeRgb(file) {
  const img = decodePng(fs.readFileSync(file));
  const { width, height, colorType, data, palette } = img;
  const rgb = new Uint8Array(width * height * 3);
  if (colorType === 0 || colorType === 4) {
    const bpp = colorType === 0 ? 1 : 2;
    for (let i = 0; i < width * height; i++) { const v = data[i * bpp]; rgb[i * 3] = v; rgb[i * 3 + 1] = v; rgb[i * 3 + 2] = v; }
  } else if (colorType === 3) {
    for (let i = 0; i < width * height; i++) {
      const idx = data[i];
      rgb[i * 3] = palette[idx * 3]; rgb[i * 3 + 1] = palette[idx * 3 + 1]; rgb[i * 3 + 2] = palette[idx * 3 + 2];
    }
  } else {
    const bpp = colorType === 2 ? 3 : 4;
    for (let i = 0; i < width * height; i++) {
      rgb[i * 3] = data[i * bpp]; rgb[i * 3 + 1] = data[i * bpp + 1]; rgb[i * 3 + 2] = data[i * bpp + 2];
    }
  }
  return { width, height, rgb };
}

/** 3 チャンネルを三角形フィルタで縮小する（strip の見た目用。Unity は LANCZOS）。 */
function resampleRgb(src, sw, sh, dw, dh) {
  const out = new Uint8Array(dw * dh * 3);
  const cx = precomputeCoeffs(sw, dw);
  const cy = precomputeCoeffs(sh, dh);
  const tmp = new Float32Array(dw * sh * 3);
  for (let y = 0; y < sh; y++) {
    for (let x = 0; x < dw; x++) {
      let r = 0, g = 0, b = 0;
      for (const [i, w] of cx[x]) {
        const o = (y * sw + i) * 3;
        r += src[o] * w; g += src[o + 1] * w; b += src[o + 2] * w;
      }
      const o = (y * dw + x) * 3;
      tmp[o] = r; tmp[o + 1] = g; tmp[o + 2] = b;
    }
  }
  for (let y = 0; y < dh; y++) {
    for (let x = 0; x < dw; x++) {
      let r = 0, g = 0, b = 0;
      for (const [j, w] of cy[y]) {
        const o = (j * dw + x) * 3;
        r += tmp[o] * w; g += tmp[o + 1] * w; b += tmp[o + 2] * w;
      }
      const o = (y * dw + x) * 3;
      out[o] = Math.max(0, Math.min(255, Math.round(r)));
      out[o + 1] = Math.max(0, Math.min(255, Math.round(g)));
      out[o + 2] = Math.max(0, Math.min(255, Math.round(b)));
    }
  }
  return out;
}

// 5x7 の数字と # だけ（strip のラベル用）
const FONT = {
  '0': ['01110', '10001', '10011', '10101', '11001', '10001', '01110'],
  '1': ['00100', '01100', '00100', '00100', '00100', '00100', '01110'],
  '2': ['01110', '10001', '00001', '00010', '00100', '01000', '11111'],
  '3': ['11110', '00001', '00001', '01110', '00001', '00001', '11110'],
  '4': ['00010', '00110', '01010', '10010', '11111', '00010', '00010'],
  '5': ['11111', '10000', '10000', '11110', '00001', '00001', '11110'],
  '6': ['00110', '01000', '10000', '11110', '10001', '10001', '01110'],
  '7': ['11111', '00001', '00010', '00100', '01000', '01000', '01000'],
  '8': ['01110', '10001', '10001', '01110', '10001', '10001', '01110'],
  '9': ['01110', '10001', '10001', '01111', '00001', '00010', '01100'],
  '#': ['01010', '01010', '11111', '01010', '11111', '01010', '01010'],
};

function drawText(rgb, width, height, text, x0, y0, scale = 2) {
  let x = x0;
  for (const ch of text) {
    const glyph = FONT[ch];
    if (!glyph) { x += 4 * scale; continue; }
    for (let gy = 0; gy < 7; gy++) {
      for (let gx = 0; gx < 5; gx++) {
        if (glyph[gy][gx] !== '1') continue;
        for (let dy = 0; dy < scale; dy++) {
          for (let dx = 0; dx < scale; dx++) {
            const px = x + gx * scale + dx, py = y0 + gy * scale + dy;
            if (px < 0 || px >= width || py < 0 || py >= height) continue;
            const o = (py * width + px) * 3;
            rgb[o] = 255; rgb[o + 1] = 255; rgb[o + 2] = 0;
          }
        }
      }
    }
    x += 6 * scale;
  }
}

function strip(dir, a, b, outName) {
  const files = frameFiles(dir).filter((f) => f.index >= a && f.index <= b);
  if (!files.length) { console.log('  ! その区間にフレームが無い'); return; }
  const cols = Math.min(4, files.length);
  const cellW = 480, cellH = 270, band = 14;
  const rows = Math.ceil(files.length / cols);
  const width = cols * cellW, height = rows * (cellH + band);
  const rgb = new Uint8Array(width * height * 3);
  for (let i = 0; i < width * height; i++) { rgb[i * 3] = 10; rgb[i * 3 + 1] = 10; rgb[i * 3 + 2] = 10; }
  files.forEach((f, i) => {
    const img = decodeRgb(f.path);
    const cell = resampleRgb(img.rgb, img.width, img.height, cellW, cellH);
    const x = (i % cols) * cellW, y = Math.floor(i / cols) * (cellH + band);
    for (let cy = 0; cy < cellH; cy++) {
      const dst = ((y + band + cy) * width + x) * 3;
      const src = cy * cellW * 3;
      rgb.set(cell.subarray(src, src + cellW * 3), dst);
    }
    drawText(rgb, width, height, `#${f.index}`, x + 3, y + 1);
  });
  const target = path.isAbsolute(outName) ? outName : path.join(dir, outName);
  fs.writeFileSync(target, encodePngRgb(width, height, rgb));
  console.log(`  strip: ${target}`);
}

function listPreview() {
  if (!fs.existsSync(PREVIEW_ROOT)) { console.log('キャプチャがまだ無い（node tools/capture.mjs <場面> で撮る）'); return; }
  const dirs = fs.readdirSync(PREVIEW_ROOT, { withFileTypes: true }).filter((d) => d.isDirectory())
    .map((d) => ({ name: d.name, path: path.join(PREVIEW_ROOT, d.name), mtime: fs.statSync(path.join(PREVIEW_ROOT, d.name)).mtimeMs }))
    .sort((a, b) => b.mtime - a.mtime);
  for (const d of dirs) console.log(`  ${d.name}  ${frameFiles(d.path).length} 枚`);
}

// ---------------------------------------------------------------- CLI

function main() {
  const argv = process.argv.slice(2);
  const args = { dirs: [], top: 6, threshold: null, compare: null, strip: null, out: 'strip.png', list: false, json: null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--top') args.top = Number(argv[++i]);
    else if (a === '--threshold') args.threshold = Number(argv[++i]);
    else if (a === '--compare') args.compare = [argv[++i], argv[++i]];
    else if (a === '--strip') args.strip = [Number(argv[++i]), Number(argv[++i])];
    else if (a === '-o' || a === '--out') args.out = argv[++i];
    else if (a === '--list') args.list = true;
    else if (a === '--json') args.json = argv[++i];
    else if (a === '--every') EVERY = Math.max(1, Number(argv[++i]));
    else if (a === '--help' || a === '-h') args.help = true;
    else if (a.startsWith('-')) { console.error(`知らないオプション: ${a}`); process.exitCode = 1; return; }
    else args.dirs.push(a);
  }
  if (args.help || (!args.dirs.length && !args.list && !args.compare)) {
    console.log('使い方: node tools/motion_audit.mjs <dir> [--threshold 5] [--top 6]');
    console.log('        node tools/motion_audit.mjs --compare <before> <after>');
    console.log('        node tools/motion_audit.mjs <dir> --strip 110 117 [-o seq.png]');
    console.log('        node tools/motion_audit.mjs --list');
    return;
  }
  if (args.list) { listPreview(); return; }
  if (args.compare) { process.exitCode = compare(args.compare[0], args.compare[1]); return; }

  let failed = false;
  const results = [];
  for (const dir of args.dirs) {
    const r = auditDir(dir, args.top, args.threshold);
    results.push(r);
    if (args.threshold !== null && r.ratio >= args.threshold) failed = true;
  }
  if (args.strip) strip(args.dirs[0], args.strip[0], args.strip[1], args.out);
  if (args.json) fs.writeFileSync(args.json, JSON.stringify(results, null, 2));
  process.exitCode = failed ? 1 : 0;
}

main();
