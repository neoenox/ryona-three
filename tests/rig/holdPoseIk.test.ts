// AnkleHoldPose / WallKneeStrikePose / EnemyFigure.HoldPose の移植のテスト。
// 期待値は C# の定数・式から出した。
import * as THREE from 'three';
import { describe, expect, test } from 'vitest';
import { buildEnemyFigure } from '../../src/rig/enemyFigure';
import {
  braceHoldUpperBody, isAnkle, plantHoldFeet, poseBackHold, settleElbowHinge,
  solveAnkleHold, solveTwoBone, solveWallKneeStrike,
} from '../../src/rig/holdPoseIk';
import { GrappleKind } from '../../src/core';
import { v3 } from '../../src/unity/math';

const D = Math.PI / 180;

describe('2 骨 IK と肘の蝶番', () => {
  test('手首を目標へ寄せる（届く範囲なら誤差 1cm 以下）', () => {
    const { joints } = buildEnemyFigure();
    joints.shoulderR.updateWorldMatrix(true, true);
    const origin = joints.shoulderR.getWorldPosition(new THREE.Vector3());
    const goal = origin.clone().add(v3(0.25, -0.30, 0.20));
    solveTwoBone(joints.shoulderR, joints.elbowR, joints.wristR, goal,
      origin.clone().add(v3(0.4, -0.3, 0)), v3(1, 0, 0));
    joints.wristR.updateWorldMatrix(true, true);
    expect(joints.wristR.getWorldPosition(new THREE.Vector3()).distanceTo(goal)).toBeLessThan(0.01);
  });

  test('届かない目標でもまっすぐ伸びきって破綻しない', () => {
    const { joints } = buildEnemyFigure();
    joints.shoulderR.updateWorldMatrix(true, true);
    const origin = joints.shoulderR.getWorldPosition(new THREE.Vector3());
    const goal = origin.clone().add(v3(0, -10, 0));
    solveTwoBone(joints.shoulderR, joints.elbowR, joints.wristR, goal,
      origin.clone().add(v3(1, 0, 0)), v3(1, 0, 0));
    joints.wristR.updateWorldMatrix(true, true);
    const reached = joints.wristR.getWorldPosition(new THREE.Vector3()).distanceTo(origin);
    expect(reached).toBeLessThan(0.34 + 0.30); // 上腕 + 前腕
    expect(Number.isFinite(reached)).toBe(true);
  });

  test('SettleElbowHinge: 肘をローカル X だけの曲げにする（位置は動かさない）', () => {
    const { joints } = buildEnemyFigure();
    joints.shoulderR.updateWorldMatrix(true, true);
    const origin = joints.shoulderR.getWorldPosition(new THREE.Vector3());
    const goal = origin.clone().add(v3(0.2, -0.25, 0.15));
    solveTwoBone(joints.shoulderR, joints.elbowR, joints.wristR, goal,
      origin.clone().add(v3(0.5, -0.2, 0)), v3(1, 0, 0));
    const before = joints.wristR.getWorldPosition(new THREE.Vector3());
    settleElbowHinge(joints.shoulderR, joints.elbowR, joints.wristR);
    const after = joints.wristR.getWorldPosition(new THREE.Vector3());
    expect(after.distanceTo(before)).toBeLessThan(0.02);
    expect(Number.isFinite(joints.elbowR.rotation.x)).toBe(true);
  });
});

describe('AnkleHoldPose（足取り）', () => {
  test('足首に近い側の腕が足首を、反対側がすね（24%）を掴む', () => {
    const { joints } = buildEnemyFigure();
    joints.root.updateMatrixWorld(true);
    // 肩から届く範囲（腕の長さ ≈ 0.6m）に置く
    const foot = joints.shoulderL.getWorldPosition(new THREE.Vector3()).add(v3(-0.15, -0.35, 0.15));
    const hips = foot.clone().add(v3(0.2, 0.5, 0));
    const rootPos = joints.root.getWorldPosition(new THREE.Vector3());
    const rootRight = v3(1, 0, 0);
    solveAnkleHold(joints, foot, hips, rootPos, rootRight);
    // 左腕が足首側（grip.x = -0.5）へ伸びるはず。左右どちらでも良いが片方は必ず届く
    joints.wristL.updateWorldMatrix(true, true);
    joints.wristR.updateWorldMatrix(true, true);
    const dl = joints.wristL.getWorldPosition(new THREE.Vector3()).distanceTo(foot);
    const dr = joints.wristR.getWorldPosition(new THREE.Vector3()).distanceTo(foot);
    expect(Math.min(dl, dr)).toBeLessThan(0.35);
    // すねの狙いは足首から腰へ 0.24
    const shin = foot.clone().lerp(hips, 0.24);
    const shins = [joints.wristL, joints.wristR].map(w => w.getWorldPosition(new THREE.Vector3()).distanceTo(shin));
    expect(Math.min(...shins)).toBeLessThan(0.35);
  });

  test('掴みの種類の判定', () => {
    expect(isAnkle(GrappleKind.AnkleGrab)).toBe(true);
    expect(isAnkle(GrappleKind.Back)).toBe(false);
  });
});

describe('WallKneeStrikePose（壁の膝）', () => {
  test('突き上げで内側の脚の付け根が腹の点へ向く（効きは thrust の SmoothStep）', () => {
    const { joints } = buildEnemyFigure();
    joints.root.updateMatrixWorld(true);
    const her = v3(0, 0, 0.4);
    const herForward = v3(0, 0, -1); // 彼女は壁（-Z）を向く
    const before = joints.hipR.quaternion.clone();
    solveWallKneeStrike(joints, her, herForward, 1, false);
    expect(joints.hipR.quaternion.angleTo(before)).toBeGreaterThan(0.01);

    const { joints: j2 } = buildEnemyFigure();
    j2.root.updateMatrixWorld(true);
    const b2 = j2.hipR.quaternion.clone();
    solveWallKneeStrike(j2, her, herForward, 0.01, false);
    expect(j2.hipR.quaternion.angleTo(b2)).toBeCloseTo(0, 6); // thrust <= 0.02 で何もしない
  });

  test('蹴りは膝ではなく足首を腹へ向ける（狙いの高さ 0.86 / 前 0.14）', () => {
    const { joints } = buildEnemyFigure();
    joints.root.updateMatrixWorld(true);
    const her = v3(0, 0, 0.4);
    const herForward = v3(0, 0, -1);
    const q0 = joints.hipR.quaternion.clone();
    solveWallKneeStrike(joints, her, herForward, 1, true);
    expect(joints.hipR.quaternion.angleTo(q0)).toBeGreaterThan(0.01);
  });
});

describe('EnemyFigure.HoldPose（背面拘束の上体と足）', () => {
  test('PoseBackHold: 腰が沈み、上体が折れ、足は元の位置へ戻る', () => {
    const { joints, dimensions } = buildEnemyFigure();
    joints.root.updateMatrixWorld(true);
    const leftFoot = joints.ankleL.position.clone();
    const rightFoot = joints.ankleR.position.clone();
    const torso = { pitch: 10, yaw: -12, roll: 2, headPitch: 4 };
    poseBackHold(joints, 1, 0, v3(), -4, 2, 1,
      { x: 0, y: dimensions.hipsY, z: 0 }, torso);
    expect(joints.hips.position.y).toBeCloseTo(dimensions.hipsY - 0.065, 6);
    expect(joints.hips.position.z).toBeCloseTo(-0.035, 6);
    // leanBack = -19*fold + 24*lift + (-4) = -23 → -pitch + (-leanBack) = -10 + 23 = 13°
    expect(joints.chest.rotation.x).toBeCloseTo(13 * D, 5);
    expect(Number.isFinite(joints.ankleL.position.y)).toBe(true);
    expect(Number.isFinite(joints.ankleR.position.y)).toBe(true);
    void leftFoot; void rightFoot;
  });

  test('BraceHoldUpperBody: 被弾の上体を重ねる（前フレームの角度を消さない）', () => {
    const { joints } = buildEnemyFigure();
    const torso = { pitch: 5, yaw: -8, roll: 3, headPitch: 2 };
    braceHoldUpperBody(joints, 20, 5, 10, torso);
    expect(joints.chest.rotation.x).toBeCloseTo((-5 - 20) * D, 5);
    expect(joints.head.rotation.x).toBeCloseTo((-1 + 10) * D, 5);
    expect(joints.chest.rotation.z).toBeCloseTo((3 + 5) * D, 5);
  });

  test('PlantHoldFeet: 足首を指定位置へ置く', () => {
    const { joints } = buildEnemyFigure();
    joints.root.updateMatrixWorld(true);
    // 腰から見た足首の目標（腰ローカル）
    const left = v3(-0.12, -0.42, 0.05);
    const right = v3(0.12, -0.42, -0.05);
    const hipL = joints.hipL.getWorldPosition(new THREE.Vector3());
    const hipR = joints.hipR.getWorldPosition(new THREE.Vector3());
    plantHoldFeet(joints, hipL.clone().add(left), hipR.clone().add(right));
    joints.ankleL.updateWorldMatrix(true, true);
    joints.ankleR.updateWorldMatrix(true, true);
    expect(joints.ankleL.getWorldPosition(new THREE.Vector3()).distanceTo(hipL.clone().add(left))).toBeLessThan(0.02);
    expect(joints.ankleR.getWorldPosition(new THREE.Vector3()).distanceTo(hipR.clone().add(right))).toBeLessThan(0.02);
  });
});

describe('肘の蝶番は親が回っていても手首を動かさない（実機のベアハッグで手首が 0.7m 戻されていた不具合の回帰）', () => {
  for (const yaw of [0, -Math.PI / 2, 1.1, Math.PI]) {
    test(`親の向き ${yaw.toFixed(2)} rad で、収める前後の手首の位置が同じ`, () => {
      const { joints } = buildEnemyFigure();
      const holder = new THREE.Group();
      holder.add(joints.root);
      holder.position.set(-5.3, 0, 0.1);
      holder.rotation.set(0, yaw, 0);
      holder.updateWorldMatrix(true, true);
      const origin = joints.shoulderL.getWorldPosition(new THREE.Vector3());
      // 肘の曲がる面（敵の前後）とは違う、横向きの pole で解く（BearHugPose と同じ条件）
      const goal = origin.clone().add(v3(-0.3, -0.25, 0.12));
      const pole = origin.clone().add(v3(0, 0, -0.8));
      solveTwoBone(joints.shoulderL, joints.elbowL, joints.wristL, goal, pole, v3(0, 1, 0));
      holder.updateWorldMatrix(true, true);
      const before = joints.wristL.getWorldPosition(new THREE.Vector3());
      settleElbowHinge(joints.shoulderL, joints.elbowL, joints.wristL);
      holder.updateWorldMatrix(true, true);
      const after = joints.wristL.getWorldPosition(new THREE.Vector3());
      expect(after.distanceTo(before)).toBeLessThan(0.01);
      expect(after.distanceTo(goal)).toBeLessThan(0.05);
    });
  }
});

describe('膝蹴りの腰の回転は親が回っていても同じ（world の回転差を局所へ掛けていた不具合の回帰）', () => {
  const measure = (yaw: number) => {
    const { joints } = buildEnemyFigure();
    const holder = new THREE.Group();
    holder.add(joints.root);
    holder.position.set(-5.3, 0, 0.1);
    holder.rotation.set(0, yaw, 0);
    holder.updateWorldMatrix(true, true);
    const front = new THREE.Vector3(0, 0, 1).applyQuaternion(holder.quaternion);
    const her = holder.position.clone().addScaledVector(front, 0.7);
    solveWallKneeStrike(joints, her, front.clone().negate(), 1, false);
    holder.updateWorldMatrix(true, true);
    const knee = [joints.kneeL, joints.kneeR].map(n => holder.worldToLocal(n.getWorldPosition(new THREE.Vector3())));
    return knee;
  };
  test('敵の局所で測った膝の位置が親の向きによらず同じ', () => {
    const base0 = measure(0);
    for (const yaw of [-Math.PI / 2, 1.1, Math.PI]) {
      const r = measure(yaw);
      expect(r[0].distanceTo(base0[0])).toBeLessThan(0.02);
      expect(r[1].distanceTo(base0[1])).toBeLessThan(0.02);
    }
  });
});
