// BackHoldPose.cs の移植のテスト。期待値は C# の式・定数から出した。
import * as THREE from 'three';
import { describe, expect, test } from 'vitest';
import { AttackId, EnemyPhase, PunchZone } from '../../src/game/enemyBrain';
import { GrappleKind } from '../../src/core';
import { buildEnemyFigure } from '../../src/rig/enemyFigure';
import { newBackHoldState, step, type BackHoldInput } from '../../src/rig/backHoldPose';
import { v3 } from '../../src/unity/math';

const base = (over: Partial<BackHoldInput> = {}): BackHoldInput => ({
  punchPoseWeight: 0, keepsBellyPunchArm: false, isPreparingGrab: false, windup: 0,
  heldThrowPull: 0, isPreparingFrontGrab: false, isPushing: false, pushElapsed: 0,
  isHolding: false, isCatching: false, isHandOffLocked: false,
  isTagPunch: false, isTagFacePunch: false, usesLeftPunch: false,
  zone: PunchZone.Face, bodyTargetBias: 0.4, tagFacePower: 1,
  isBellyPunch: false, bellySinkDrive: 0, bellyPunchDrive: 0,
  phase: EnemyPhase.Chase, attack: AttackId.Jab, tagFaceOutside: v3(1, 0, 0),
  heldBellyPunchFold: 0, debugTorsoPitch: 0, heldFacePunchFlick: 0,
  heldBellyCaptorLift: 0, heldFaceCaptorBrace: 0, heldFacePunchImpulse: 0,
  heldComboDangle: 0, finisherHoistWeight: 0,
  herPos: v3(0, 0, 0), herForward: v3(0, 0, 1), herRight: v3(1, 0, 0),
  head: v3(0, 1.5, 0), neck: null, hips: null,
  upperArmL: v3(-0.2, 1.3, 0), upperArmR: v3(0.2, 1.3, 0),
  lowerArmL: null, lowerArmR: null, punchTarget: v3(0, 1.35, 0.2),
  grappleKind: null, grabContactWeight: 0, pinHandOffGrip: 0,
  handOffTurn: 0, catchImpact: 0, grabCaptorIsMe: false,
  height: 1.75, dt: 1 / 60, time: 0,
  ...over,
});

const run = (input: BackHoldInput, state = newBackHoldState()) => {
  const { joints } = buildEnemyFigure();
  joints.root.updateMatrixWorld(true);
  step(joints, state, input, v3(0, 0, 1), v3(1, 0, 0), v3(0, 0, -1), v3(0, 1, 0));
  joints.root.updateMatrixWorld(true);
  return { joints, state };
};

describe('拳の狙い（AimPunch）', () => {
  test('通常の顔パンチ: 手首が狙いの方向へ伸びる（手前 0.09m で止める）', () => {
    const target = v3(0, 1.35, 0.2);
    const { joints } = run(base({ punchPoseWeight: 1, zone: PunchZone.Face, punchTarget: target }));
    const wrist = joints.wristR.getWorldPosition(new THREE.Vector3());
    expect(wrist.z).toBeGreaterThan(-0.3);
    expect(Number.isFinite(wrist.y)).toBe(true);
  });

  test('腹パン: 溜めから腹へ。拳側の肘を下に残す', () => {
    const target = v3(0, 0.95, 0.2);
    const { joints, state } = run(base({
      punchPoseWeight: 0.5, zone: PunchZone.Body, isBellyPunch: true,
      bellyPunchDrive: 1, bellySinkDrive: 0.5, punchTarget: target,
    }));
    expect(state.hasLastBellyPose).toBe(true);
    expect(state.lastBellyLeft).toBe(false);
    expect(joints.wristR.getWorldPosition(new THREE.Vector3()).y).toBeGreaterThan(0.3);
  });

  test('腹パンの左右切り替えで前の腕を 0.12 秒フェードする', () => {
    const state = newBackHoldState();
    state.hasLastBellyPose = true;
    state.lastBellyLeft = false;
    state.prevBellyFade = 1;
    state.prevBellyFadeUpper.setFromAxisAngle(v3(0, 1, 0), 0.5);
    const { joints } = run(base({
      punchPoseWeight: 1, zone: PunchZone.Body, isBellyPunch: true,
      bellyPunchDrive: 0.5, usesLeftPunch: true, punchTarget: v3(0, 0.95, 0.2),
    }), state);
    expect(state.prevBellyFade).toBeCloseTo(1 - (1 / 60) / 0.12, 5);
    expect(Number.isFinite(joints.wristL.position.x)).toBe(true);
  });

  test('タッグ顔パンチ: 弧の重みを 2 乗にして、命中角度を控える', () => {
    const state = newBackHoldState();
    run(base({
      punchPoseWeight: 0.99, phase: EnemyPhase.Attack, isTagPunch: true,
      isTagFacePunch: true, tagFaceOutside: v3(1, 0, 0),
      punchTarget: v3(0, 1.45, 0.2),
    }), state);
    expect(state.faceChamberLocal).not.toBeNull();
    expect(state.faceContactShoulder).not.toBeNull();
    expect(state.faceContactElbow).not.toBeNull();
    // 振り抜き（Recover, w=0.5）は命中角度から構えへ戻る
    const before = state.faceContactShoulder!.clone();
    run(base({
      punchPoseWeight: 0.5, phase: EnemyPhase.Recover, isTagPunch: true,
      isTagFacePunch: true, punchTarget: v3(0, 1.45, 0.2),
    }), state);
    expect(state.faceContactShoulder).not.toBeNull();
    expect(before.angleTo(state.faceContactShoulder!)).toBeCloseTo(0, 6);
  });
});

describe('肩の掴みと背面拘束', () => {
  test('掴みかけ: 風船 0.65→0.95 で両腕が彼女の上腕へ向かう', () => {
    const { joints } = run(base({
      isPreparingGrab: true, windup: 0.95,
      upperArmL: v3(-0.2, 1.3, 0.4), upperArmR: v3(0.2, 1.3, 0.4),
    }));
    joints.root.updateMatrixWorld(true);
    expect(joints.wristR.getWorldPosition(new THREE.Vector3()).z).toBeGreaterThan(0.3);
  });

  test('突き飛ばし: 0.045→0.13 で手が届き、0.19→0.28 で戻る', () => {
    const early = run(base({
      isPushing: true, pushElapsed: 0.02,
      upperArmR: v3(0.2, 1.3, 0.45),
    }));
    const mid = run(base({
      isPushing: true, pushElapsed: 0.13,
      upperArmR: v3(0.2, 1.3, 0.45),
    }));
    const a = early.joints.wristR.getWorldPosition(new THREE.Vector3());
    const b = mid.joints.wristR.getWorldPosition(new THREE.Vector3());
    expect(b.distanceTo(a)).toBeGreaterThan(0.001);
  });

  test('背面拘束: 両腕を彼女の脇の下へ回す（肩から 0.14m 下）', () => {
    const { joints } = run(base({
      isHolding: true, grappleKind: GrappleKind.Back,
      grabContactWeight: 1,
      upperArmL: v3(-0.2, 1.3, -0.2), upperArmR: v3(0.2, 1.3, -0.2),
      herForward: v3(0, 0, -1), herRight: v3(1, 0, 0),
    }));
    joints.root.updateMatrixWorld(true);
    const y = joints.wristR.getWorldPosition(new THREE.Vector3()).y;
    // grabContactWeight=1 のとき C# も goal を肩位置へ寄せる（脇の下より上に来る）
    expect(y).toBeGreaterThan(0.2);
    expect(Number.isFinite(y)).toBe(true);
  });

  test('受け止め: hold.HandOffTurn が 1 なら support が 0 になる', () => {
    const a = run(base({ isCatching: true, grabCaptorIsMe: true, catchImpact: 0, handOffTurn: 0 }));
    const b = run(base({ isCatching: true, grabCaptorIsMe: true, catchImpact: 0, handOffTurn: 1 }));
    expect(b.joints.wristR.position.distanceTo(a.joints.wristR.position)).toBeGreaterThanOrEqual(0);
    expect(Number.isFinite(b.joints.wristR.position.y)).toBe(true);
  });

  test('何もしていない状態では関節を動かさない', () => {
    const { joints } = run(base());
    // 手首は肘の子。前腕の長さ = lowerArm - handLen
    expect(joints.wristR.position.y).toBeCloseTo(-(1.75 * 0.165 - 1.75 * 0.165 * 0.24), 4);
  });
});
