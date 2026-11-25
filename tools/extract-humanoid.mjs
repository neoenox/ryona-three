// VRM 1.0 の glb から、人体ボーンの初期姿勢（T ポーズ）の位置と親子関係を JSON へ書き出す。
// three-vrm の正規化ボーン（初期姿勢が単位回転）を WebGL なしで組み直して、姿勢のテストに使うための材料。
//
//   node tools/extract-humanoid.mjs [vrm] [out]
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const vrmPath = resolve(process.argv[2] ?? resolve(here, '../public/mio_v1.vrm'));
const outPath = resolve(process.argv[3] ?? resolve(here, '../tests/fixtures/mio-humanoid.json'));

const buf = readFileSync(vrmPath);
const jsonLen = buf.readUInt32LE(12);
const gltf = JSON.parse(buf.subarray(20, 20 + jsonLen).toString('utf8'));

// ---- 4x4 行列（列優先）
const ident = () => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
const mul = (a, b) => {
  const o = new Array(16).fill(0);
  for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) for (let k = 0; k < 4; k++) o[c * 4 + r] += a[k * 4 + r] * b[c * 4 + k];
  return o;
};
const trs = ([tx, ty, tz], [x, y, z, w], [sx, sy, sz]) => [
  (1 - 2 * (y * y + z * z)) * sx, 2 * (x * y + z * w) * sx, 2 * (x * z - y * w) * sx, 0,
  2 * (x * y - z * w) * sy, (1 - 2 * (x * x + z * z)) * sy, 2 * (y * z + x * w) * sy, 0,
  2 * (x * z + y * w) * sz, 2 * (y * z - x * w) * sz, (1 - 2 * (x * x + y * y)) * sz, 0,
  tx, ty, tz, 1,
];
const local = n => n.matrix ?? trs(n.translation ?? [0, 0, 0], n.rotation ?? [0, 0, 0, 1], n.scale ?? [1, 1, 1]);

const nodes = gltf.nodes;
const parentOf = new Array(nodes.length).fill(-1);
nodes.forEach((n, i) => (n.children ?? []).forEach(c => (parentOf[c] = i)));
const world = new Array(nodes.length);
const worldOf = i => (world[i] ??= parentOf[i] < 0 ? local(nodes[i]) : mul(worldOf(parentOf[i]), local(nodes[i])));

const human = gltf.extensions.VRMC_vrm.humanoid.humanBones;
const nodeToBone = new Map(Object.entries(human).map(([name, v]) => [v.node, name]));

const bones = {};
for (const [name, { node }] of Object.entries(human)) {
  // 最も近い、人体ボーンである祖先を親にする（正規化ボーンの階層）
  let p = parentOf[node];
  while (p >= 0 && !nodeToBone.has(p)) p = parentOf[p];
  const w = worldOf(node);
  bones[name] = { parent: p >= 0 ? nodeToBone.get(p) : null, pos: [w[12], w[13], w[14]].map(v => +v.toFixed(5)) };
}

writeFileSync(outPath, JSON.stringify({ source: 'mio_v1.vrm', bones }, null, 1) + '\n');
console.log(`書き出した: ${outPath}（${Object.keys(bones).length} ボーン）`);
