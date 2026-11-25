// HaulUpPose.cs の移植のテスト。期待値は C# の式・定数から出した。
import * as THREE from 'three';
import { describe, expect, test } from 'vitest';
import { buildEnemyFigure } from '../../src/rig/enemyFigure';
import { distanceToSegment, HeadClearance, solveHaulUp, type HaulUpInput } from '../../src/rig/haulUpPose';
import { v3 } from '../../src/unity/math';

const base = (over: Partial<HaulUpInput> = {}): HaulUpInput => ({
  grip: 1, lift: 0, head: null,
  hips: v3(0, 0.1, 0), chest: v3(0, 0.6, 0),
  herShoulderL: v3(-0.2, 0.7, 0), herShoulderR: v3(0.2, 0.7, 0),
  myPos: v3(0, 0, 1), myRight: v3(1, 0, 0), height: 1.75,
  ...over,
});

const run = (input: HaulUpInput) => {
  const { joints } = buildEnemyFigure();
  joints.root.updateMatrixWorld(true);
  solveHaulUp(joints, input);
  joints.root.updateMatrixWorld(true);
  return joints;
};

describe('点と線分の距離', () => {
  test('HeadClearance は 0.28m。線分の内外で正しく測る', () => {
    expect(HeadClearance).toBeCloseTo(0.28, 6);
    expect(distanceToSegment(v3(0, 1, 0), v3(-1, 0, 0), v3(1, 0, 0))).toBeCloseTo(1, 6);
    expect(distanceToSegment(v3(0.5, 0.1, 0), v3(-1, 0, 0), v3(1, 0, 0))).toBeCloseTo(0.1, 6);
    expect(distanceToSegment(v3(2, 0, 0), v3(-1, 0, 0), v3(1, 0, 0))).toBeCloseTo(1, 6);
  });
});

describe('引き起こしの腕', () => {
  test('grip 0 では何もしない。grip 1 では両腕が彼女の脇へ向かう', () => {
    const idle = run(base({ grip: 0 }));
    expect(idle.wristL.position.y).toBeLessThan(0);

    const joints = run(base());
    joints.root.updateMatrixWorld(true);
    const l = joints.wristL.getWorldPosition(new THREE.Vector3());
    const r = joints.wristR.getWorldPosition(new THREE.Vector3());
    expect(l.y).toBeGreaterThan(0.2);
    expect(r.y).toBeGreaterThan(0.2);
    expect(l.distanceTo(v3(-0.2, 0.7, 0))).toBeLessThan(0.7);
  });

  test('差し込み（lift 0）→ すくい上げ（lift 0.4）で手が反対側へ回る', () => {
    const low = run(base({ lift: 0 }));
    const high = run(base({ lift: 0.4 }));
    low.root.updateMatrixWorld(true);
    high.root.updateMatrixWorld(true);
    const a = low.wristR.getWorldPosition(new THREE.Vector3());
    const b = high.wristR.getWorldPosition(new THREE.Vector3());
    expect(a.distanceTo(b)).toBeGreaterThan(0.01);
  });

  test('頭が腕に近すぎる場合は肘を外へ張り出す（0.12 ずつ、最大 0.72m）', () => {
    // 敵の右肩〜肘付近に頭を置き、 flare ループを回す
    const nearHead = buildEnemyFigure().joints.shoulderR.getWorldPosition(new THREE.Vector3());
    const a = run(base({ head: nearHead, lift: 0.4 }));
    const b = run(base({ head: v3(5, 5, 5), lift: 0.4 }));
    a.root.updateMatrixWorld(true);
    b.root.updateMatrixWorld(true);
    expect(a.shoulderR.quaternion.angleTo(b.shoulderR.quaternion)).toBeGreaterThan(0.01);
  });

  test('仰向けとうつ伏せでは near が反転し、手の行き先が変わる', () => {
    const supine = run(base({ myPos: v3(0, 0, 1), lift: 0.4 }));
    const prone = run(base({ myPos: v3(0, 0, -1), lift: 0.4 }));
    supine.root.updateMatrixWorld(true);
    prone.root.updateMatrixWorld(true);
    const a = supine.wristL.getWorldPosition(new THREE.Vector3());
    const b = prone.wristL.getWorldPosition(new THREE.Vector3());
    expect(a.distanceTo(b)).toBeGreaterThan(0.05);
  });
});
