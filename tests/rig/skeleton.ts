// テスト用の骨格。tests/fixtures/mio-humanoid.json（実モデルの T ポーズ）から、three-vrm の正規化ボーンと同じ形
// （初期姿勢が単位回転・位置は親からの差）の階層を組む。WebGL は使わない。
import * as THREE from 'three';
import fixture from '../fixtures/mio-humanoid.json';
import { HumanBoneSource, toVrmBoneName } from '../../src/rig/humanBones';
import { ProceduralRig } from '../../src/rig/proceduralRig';
import { UTransform } from '../../src/unity/transform';

type FixtureBone = { parent: string | null; pos: number[] };
const bones = fixture.bones as Record<string, FixtureBone>;

export interface TestSkeleton {
  /** キャラクターの根（足元）。 */
  root: THREE.Object3D;
  nodes: Map<string, THREE.Object3D>;
  source: HumanBoneSource;
  rig: ProceduralRig;
}

export function buildSkeleton(): TestSkeleton {
  const root = new THREE.Object3D();
  root.name = 'root';
  const nodes = new Map<string, THREE.Object3D>();
  const make = (name: string): THREE.Object3D => {
    const existing = nodes.get(name);
    if (existing) return existing;
    const b = bones[name];
    const o = new THREE.Object3D();
    o.name = name;
    const parent = b.parent ? make(b.parent) : root;
    const pp = b.parent ? bones[b.parent].pos : [0, 0, 0];
    o.position.set(b.pos[0] - pp[0], b.pos[1] - pp[1], b.pos[2] - pp[2]);
    parent.add(o);
    nodes.set(name, o);
    return o;
  };
  for (const name of Object.keys(bones)) make(name);
  root.updateMatrixWorld(true);

  const source: HumanBoneSource = {
    get: id => UTransform.of(nodes.get(toVrmBoneName(id)) ?? null),
  };
  const rig = new ProceduralRig(UTransform.of(root), source);
  return { root, nodes, source, rig };
}

export const near = (a: number, b: number, d: number, msg?: string) => {
  if (Math.abs(a - b) > d) throw new Error(msg ?? `expected ${b} ± ${d}, got ${a}`);
};
