// EnemyFigure.Build.cs / Primitives.cs の移植のテスト。
// 期待値は C# の寸法式・色・階層から出した。姿勢（Step / AttackPose / HoldPose）はまだ対象外。
import * as THREE from 'three';
import { describe, expect, test } from 'vitest';
import { EnemyRole } from '../../src/core';
import { buildEnemyFigure, figureDimensions, makeFigurePalette, RoleColors } from '../../src/rig/enemyFigure';

describe('寸法（C# の Build() の h に対する比）', () => {
  test('身長 1.75m の腰・胸・頭・肩・腕・脚の位置と長さ', () => {
    const d = figureDimensions(1.75);
    expect(d.hipsY).toBeCloseTo(1.75 * 0.515, 6);
    expect(d.chestY).toBeCloseTo(1.75 * 0.080, 6);
    expect(d.headY).toBeCloseTo(1.75 * 0.255, 6);
    expect(d.shoulderY).toBeCloseTo(1.75 * 0.200, 6);
    expect(d.shoulderX).toBeCloseTo(1.75 * 0.115, 6);
    expect(d.upperArm).toBeCloseTo(1.75 * 0.175, 6);
    expect(d.lowerArm).toBeCloseTo(1.75 * 0.165, 6);
    expect(d.hipX).toBeCloseTo(1.75 * 0.062, 6);
    expect(d.thigh).toBeCloseTo(1.75 * 0.235, 6);
    expect(d.shin).toBeCloseTo(1.75 * 0.245, 6);
    expect(d.handLen).toBeCloseTo(1.75 * 0.165 * 0.24, 6);
  });

  test('身長を変えるとすべて比例する（0.5m なら半分）', () => {
    const a = figureDimensions(1.75), b = figureDimensions(0.5);
    for (const k of Object.keys(a) as (keyof typeof a)[]) {
      expect(b[k]).toBeCloseTo(a[k] * (0.5 / 1.75), 6);
    }
  });
});

describe('役割ごとの色（C# の armorTint / glowTint）', () => {
  test('Grappler はオレンジ、Tools は緑、Striker は青', () => {
    expect(RoleColors[EnemyRole.Grappler].glow).toBe(0xff8a26);
    expect(RoleColors[EnemyRole.Tools].glow).toBe(0x40ff8c);
    expect(RoleColors[EnemyRole.Striker].glow).toBe(0x33b3ff);
    const p = makeFigurePalette(EnemyRole.Grappler);
    expect(p.glow.emissive.getHex()).toBe(0xff8a26);
    expect(p.glow.emissiveIntensity).toBeCloseTo(2.6, 6);
    expect(p.armor.metalness).toBeCloseTo(0.10, 6);
    expect(p.armor.roughness).toBeCloseTo(0.20, 6);
    expect(p.visor.metalness).toBeCloseTo(0.60, 6);
    expect(p.visor.roughness).toBeCloseTo(0.08, 6);
  });
});

describe('骨格の組み立て（Build）', () => {
  test('腰 → 胸 → 頭、肩 → 肘 → 手首 → 拳、股 → 膝 → 足首の階層', () => {
    const { joints } = buildEnemyFigure(EnemyRole.Striker, 1.75);
    expect(joints.chest.parent).toBe(joints.hips);
    expect(joints.head.parent).toBe(joints.chest);
    expect(joints.hips.parent).toBe(joints.root);
    expect(joints.shoulderR.parent).toBe(joints.chest);
    expect(joints.elbowR.parent).toBe(joints.shoulderR);
    expect(joints.wristR.parent).toBe(joints.elbowR);
    expect(joints.fistR.parent).toBe(joints.wristR);
    expect(joints.shoulderL.parent).toBe(joints.chest);
    expect(joints.elbowL.parent).toBe(joints.shoulderL);
    expect(joints.wristL.parent).toBe(joints.elbowL);
    expect(joints.fistL.parent).toBe(joints.wristL);
    expect(joints.hipR.parent).toBe(joints.hips);
    expect(joints.kneeR.parent).toBe(joints.hipR);
    expect(joints.ankleR.parent).toBe(joints.kneeR);
    expect(joints.hipL.parent).toBe(joints.hips);
    expect(joints.kneeL.parent).toBe(joints.hipL);
    expect(joints.ankleL.parent).toBe(joints.kneeL);
  });

  test('関節のローカル位置は C# の定数どおり（右が +X）', () => {
    const { joints, dimensions: d } = buildEnemyFigure(EnemyRole.Striker, 1.75);
    expect(joints.hips.position.y).toBeCloseTo(d.hipsY, 6);
    expect(joints.chest.position.y).toBeCloseTo(d.chestY, 6);
    expect(joints.head.position.y).toBeCloseTo(d.headY, 6);
    expect(joints.shoulderR.position.x).toBeCloseTo(d.shoulderX, 6);
    expect(joints.shoulderL.position.x).toBeCloseTo(-d.shoulderX, 6);
    expect(joints.elbowR.position.y).toBeCloseTo(-d.upperArm, 6);
    expect(joints.kneeR.position.y).toBeCloseTo(-d.thigh, 6);
    expect(joints.ankleR.position.y).toBeCloseTo(-d.shin, 6);
    expect(joints.hipR.position.x).toBeCloseTo(d.hipX, 6);
    expect(joints.hipL.position.x).toBeCloseTo(-d.hipX, 6);
  });

  test('装甲パーツ・拳・発光パーツが揃っている', () => {
    const { joints, palette } = buildEnemyFigure(EnemyRole.Tools, 1.75);
    const names = new Set<string>();
    joints.root.traverse(o => { if (o.name) names.add(o.name); });
    for (const n of ['Pelvis', 'Torso', 'Skull', 'Hair', 'EyeL', 'EyeR', 'BrowL', 'Mouth',
      'UpperArm', 'Forearm', 'Fist', 'Thigh', 'Shin', 'Foot', 'ChestPlate', 'ChestCore',
      'DuctL', 'AbPlate', 'PauldronR', 'KneeCapR', 'Visor', 'EyeGlowL', 'Crest', 'EarPodL',
      'CollarGlow', 'SpineGlow', 'ChinPlate']) {
      expect(names.has(n), n).toBe(true);
    }
    expect(joints.fistR.material).toBe(palette.weaponSteel);
    expect(joints.fistL.material).toBe(palette.weaponSteel);
  });

  test('角度を変えると子の world 位置が動く（関節だけを操作できる）', () => {
    const { joints } = buildEnemyFigure(EnemyRole.Striker, 1.75);
    joints.root.updateMatrixWorld(true);
    const before = joints.fistR.getWorldPosition(new THREE.Vector3());
    joints.shoulderR.rotation.z = -Math.PI / 2;
    joints.root.updateMatrixWorld(true);
    const after = joints.fistR.getWorldPosition(new THREE.Vector3());
    expect(after.distanceTo(before)).toBeGreaterThan(0.05);
    // 親を動かしても子のローカル位置は不変（構造体コピーで共有しない）
    expect(joints.elbowR.position.y).toBeCloseTo(-figureDimensions(1.75).upperArm, 6);
  });
});

describe('カプセルの寸法（Unity のプリミティブと同じ大きさ）', () => {
  test('Torso は 幅 = 2 × radiusX、高さ = length、奥行き = 2 × radiusZ（半径 1 のジオメトリで倍の太さになっていた不具合の回帰）', () => {
    const h = 1.75;
    const { joints } = buildEnemyFigure(undefined, h);
    joints.root.updateWorldMatrix(true, true);
    let torso: THREE.Object3D | null = null;
    joints.root.traverse(o => { if (o.name === 'Torso') torso = o; });
    expect(torso).not.toBeNull();
    const box = new THREE.Box3().setFromObject(torso as unknown as THREE.Object3D);
    const size = box.getSize(new THREE.Vector3());
    expect(size.x).toBeCloseTo(2 * h * 0.106, 1);
    expect(size.y).toBeCloseTo(h * 0.246, 1);
    expect(size.z).toBeCloseTo(2 * h * 0.063, 1);
  });
});
