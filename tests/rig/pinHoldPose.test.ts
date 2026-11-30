// PinHoldPose.cs の姿勢部分と、壁の三人目の蹴りの到達点のテスト。期待値は C# の式・定数から出した。
import * as THREE from 'three';
import { describe, expect, test } from 'vitest';
import { buildEnemyFigure } from '../../src/rig/enemyFigure';
import {
  alignPinKnee, bracePinKnee, pinBellyPoint, solvePinHold,
} from '../../src/rig/pinHoldPose';
import { solveWallKneeStrike } from '../../src/rig/holdPoseIk';
import { v3 } from '../../src/unity/math';

const D = Math.PI / 180;
const right = v3(1, 0, 0), forward = v3(0, 0, -1), up = v3(0, 1, 0);

describe('押さえつけの手（Solve）', () => {
  test('彼女の前腕の手首寄り 75% を掴む（右手は彼女の左腕）', () => {
    const { joints } = buildEnemyFigure();
    joints.root.updateMatrixWorld(true);
    const upper = v3(-0.2, 1.3, -0.3);
    const lower = v3(-0.25, 1.15, -0.3);
    const hand = v3(-0.28, 1.0, -0.3);
    solvePinHold(joints, false, upper, lower, hand, 0, 0, right, forward, up);
    joints.root.updateMatrixWorld(true);
    const grip = lower.clone().lerp(hand, 0.75).add(v3(0, 0.02, 0));
    const wrist = joints.wristR.getWorldPosition(new THREE.Vector3());
    expect(wrist.distanceTo(grip)).toBeLessThan(0.30);
  });

  test('contact=1 なら肩の位置へ寄せる（押し込む）', () => {
    const upper = v3(-0.2, 1.3, -0.3);
    const lower = v3(-0.25, 1.15, -0.3);
    const hand = v3(-0.28, 1.0, -0.3);
    const a = buildEnemyFigure().joints;
    a.root.updateMatrixWorld(true);
    solvePinHold(a, false, upper, lower, hand, 0, 0, right, forward, up);
    const loose = a.wristR.getWorldPosition(new THREE.Vector3());
    const b = buildEnemyFigure().joints;
    b.root.updateMatrixWorld(true);
    solvePinHold(b, false, upper, lower, hand, 1, 0, right, forward, up);
    const pressed = b.wristR.getWorldPosition(new THREE.Vector3());
    expect(pressed.distanceTo(loose)).toBeGreaterThan(0.01);
  });

  test('もがかれるほど手の狙いが上がる（lift = 0.12 * Progress）', () => {
    const upper = v3(-0.2, 1.3, -0.3), lower = v3(-0.25, 1.15, -0.3), hand = v3(-0.28, 1.0, -0.3);
    const a = buildEnemyFigure().joints;
    a.root.updateMatrixWorld(true);
    solvePinHold(a, false, upper, lower, hand, 0, 0, right, forward, up);
    const low = a.wristR.getWorldPosition(new THREE.Vector3()).y;
    const b = buildEnemyFigure().joints;
    b.root.updateMatrixWorld(true);
    solvePinHold(b, false, upper, lower, hand, 0, 0.12, right, forward, up);
    expect(b.wristR.getWorldPosition(new THREE.Vector3()).y).toBeGreaterThan(low);
  });
});

describe('膝の腹合わせ', () => {
  test('腹の表面は 0.085 + 身長*0.039（膝半径ぶん手前）', () => {
    const h = 1.75;
    const spine = v3(0, 0.9, 0), chest = v3(0, 1.2, 0.05);
    const lane = pinBellyPoint(spine, chest, forward, v3(0, 0, 0), h, false);
    expect(lane.reach).toBeCloseTo(0.085 + h * 0.039, 6);
    const wall = pinBellyPoint(spine, chest, forward, v3(0, 0, 0), h, true);
    expect(wall.reach).toBeCloseTo(0.085 + h * 0.039 * 2 - 0.015, 6);
    expect(wall.belly.y).toBeCloseTo(0.9 - 0.03, 6); // 壁は腰の少し下
  });

  test('壁では骨盤を平行移動して膝を腹へ載せる（y は -0.10..0.06、水平 0.40m まで）', () => {
    const { joints } = buildEnemyFigure();
    joints.root.updateMatrixWorld(true);
    const belly = v3(0.5, 0.95, -0.2); // 大きくずらす
    const before = joints.hips.position.clone();
    const info = alignPinKnee(joints, false, belly, 1, true, up, forward,
      joints.root.getWorldQuaternion(new THREE.Quaternion()));
    expect(info.shift).toBeGreaterThan(0);
    expect(joints.hips.position.distanceTo(before)).toBeGreaterThan(0);
    expect(Number.isFinite(joints.kneeR.quaternion.x)).toBe(true);
  });

  test('レーンでは toBelly - 腿の長さだけ骨盤を動かす（最小 -0.065）', () => {
    const { joints } = buildEnemyFigure();
    joints.root.updateMatrixWorld(true);
    const hip = joints.hipR.getWorldPosition(new THREE.Vector3());
    const belly = hip.clone().add(v3(0.2, 0, -0.2));
    const before = joints.hips.position.clone();
    const info = alignPinKnee(joints, false, belly, 1, false, up, forward,
      joints.root.getWorldQuaternion(new THREE.Quaternion()));
    expect(info.reach).toBeCloseTo(belly.distanceTo(hip) - joints.hipR.getWorldPosition(new THREE.Vector3())
      .distanceTo(joints.kneeR.getWorldPosition(new THREE.Vector3())), 2);
    expect(joints.hips.position.distanceTo(before)).toBeGreaterThan(0);
  });

  test('weight <= 0.001 なら何もしない', () => {
    const { joints } = buildEnemyFigure();
    const before = joints.hips.position.clone();
    const info = alignPinKnee(joints, false, v3(0, 1, 0), 0, false, up, forward, new THREE.Quaternion());
    expect(info.shift).toBe(0);
    expect(joints.hips.position.distanceTo(before)).toBeCloseTo(0, 6);
  });

  test('膝の瞬間は胸 33°・顎 20° 引く', () => {
    const { joints } = buildEnemyFigure();
    const torso = { pitch: 0, yaw: 0, roll: 0, headPitch: 0 };
    bracePinKnee(joints, 1, torso);
    expect(joints.chest.rotation.x).toBeCloseTo(-33 * D, 5); // -leanBack
    expect(joints.head.rotation.x).toBeCloseTo(20 * D, 5); // tuckChin
  });
});

describe('三人目の蹴りは彼女の腹を突き抜けない', () => {
  test('斜め横の持ち場から蹴っても、足首は彼女の表面（0.30m）で止まる', () => {
    const { joints } = buildEnemyFigure();
    const her = v3(0, 0, 0);
    const kicker = v3(-0.82, 0, 0.78); // WallGangThirdSlot
    joints.root.position.copy(kicker);
    joints.root.rotation.y = Math.atan2(-kicker.x, -kicker.z);
    joints.root.updateMatrixWorld(true);

    solveWallKneeStrike(joints, her, v3(0, 0, -1), 1, true);
    joints.root.updateMatrixWorld(true);

    const hipL = joints.hipL.getWorldPosition(new THREE.Vector3());
    const hipR = joints.hipR.getWorldPosition(new THREE.Vector3());
    const left = hipL.distanceTo(her) < hipR.distanceTo(her);
    const ankle = (left ? joints.ankleL : joints.ankleR).getWorldPosition(new THREE.Vector3());
    const flat = Math.hypot(ankle.x, ankle.z);
    // 旧式（腹の中心 front*0.14 へ腿の長さぶん伸ばす）では 0.2m を切って腹の中へ入っていた。
    expect(flat).toBeGreaterThan(0.24);
    expect(flat).toBeLessThan(0.36);
    expect(ankle.y).toBeGreaterThan(0.7);
    expect(ankle.y).toBeLessThan(1.0);
    // 蹴り手の側から当たっている（反対側へ抜けていない）。
    expect(ankle.x * kicker.x + ankle.z * kicker.z).toBeGreaterThan(0);
  });
});

describe('alignPinKnee は親が回っていても同じ形になる（実機で膝が腹へ届かなかった不具合の回帰）', () => {
  const measure = (yaw: number) => {
    const { joints } = buildEnemyFigure();
    const holder = new THREE.Group();
    holder.add(joints.root);
    holder.position.set(-5.3, 0, 0.1);
    holder.rotation.set(0, yaw, 0);
    holder.updateWorldMatrix(true, true);
    // 敵の前 0.55m・腰の高さに腹がある（敵の向きに合わせて回す）
    const front = new THREE.Vector3(0, 0, 1).applyQuaternion(holder.quaternion);
    const belly = holder.position.clone().addScaledVector(front, 0.55).setY(0.95);
    const up = new THREE.Vector3(0, 1, 0);
    alignPinKnee(joints, false, belly, 1, false, up, front, holder.quaternion.clone());
    holder.updateWorldMatrix(true, true);
    const knee = joints.kneeR.getWorldPosition(new THREE.Vector3());
    // 親に対する相対（敵の局所）で測る
    const local = holder.worldToLocal(knee.clone());
    return { dist: knee.distanceTo(belly), local };
  };

  test('親の向きが違っても、膝と腹の距離・敵の局所での膝の位置が同じ', () => {
    const base = measure(0);
    for (const yaw of [-Math.PI / 2, 1.1, Math.PI]) {
      const r = measure(yaw);
      expect(Math.abs(r.dist - base.dist)).toBeLessThan(0.01);
      expect(r.local.distanceTo(base.local)).toBeLessThan(0.01);
    }
  });
});
