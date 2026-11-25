// EnemyFigure.Step.cs の BuildGetUpPose / BuildWristPose / ApplyPoseTarget の仕上げのテスト。
import * as THREE from 'three';
import { describe, expect, test } from 'vitest';
import { AttackId, EnemyPhase, PunchZone } from '../../src/game/enemyBrain';
import { WallStage } from '../../src/game/grappleSession';
import { GrappleKind, CombatConstants as C } from '../../src/core';
import { neutralPose, newEnemyPoseState } from '../../src/rig/enemyFigurePose';
import { buildEnemyFigure } from '../../src/rig/enemyFigure';
import {
  applyLunge, applyWeaponCharge, buildFinishPose, floorLift, solveLegIK,
  type FinishPoseInput,
} from '../../src/rig/enemyFigureFinish';
import { sampleRise } from '../../src/rig/enemyFigurePose';
import { PlayerGrapple } from '../../src/game/playerGrapple';
import { PlayerStats } from '../../src/game/playerStats';
import { LaunchOptions } from '../../src/game/launchOptions';
import { v3 } from '../../src/unity/math';
import { RiseFall, RiseHip, RiseKnee } from '../../src/rig/enemyFigurePose';

const base = (over: Partial<FinishPoseInput> = {}): FinishPoseInput => ({
  phase: EnemyPhase.Chase, height: 1.75, attack: AttackId.Jab, zone: PunchZone.Face,
  riseProgress: 0, isRising: false, isTagFacePunch: false, isBellyPunch: false,
  keepsBellyPunchArm: false, usesLeftPunch: false, tagFaceDrive: 0,
  windup: 0, swingTime: -1, isHolding: false,
  setWeaponVisible() {},
  ...over,
});

function brainStub() {
  return {
    isAlive: true, name: 'stub', position: v3(1, 0, 0),
    forward: v3(-1, 0, 0), right: v3(0, 0, 1), yaw: -Math.PI / 2,
    place() {},
  } as never;
}

function makeGrapple() {
  const stats = new PlayerStats<any>(new LaunchOptions([]));
  const g = new PlayerGrapple(stats, { position: v3(0, 0, 0), yaw: 0, faceTowards() {} },
    { AnkleStandoff: 0.85, AnkleLimitSeconds: 1.6, AnkleMashInputs: 8 });
  g.hooks.wristPenalty = () => 'none';
  return g;
}

describe('立ち上がり（BuildGetUpPose / SampleRise）', () => {
  test('5 点のキーで補間する（0 で倒れ、1 で立つ）', () => {
    expect(sampleRise(RiseFall, 0)).toBeCloseTo(-84, 6);
    expect(sampleRise(RiseFall, 0.2)).toBeCloseTo(-70, 6);
    expect(sampleRise(RiseFall, 1)).toBeCloseTo(0, 6);
    expect(sampleRise(RiseHip, 0)).toBeCloseTo(0.35, 6);
    // 0.32 は 0.2〜0.45 の間（SmoothStep で 0.5）
    expect(sampleRise(RiseHip, 0.325)).toBeCloseTo((0.26 + 0.24) / 2, 2);
  });

  test('立ち上がり中は脚を角度で作り、武器を隠す', () => {
    const p = neutralPose(1.75);
    let visible: boolean | null = null;
    const grabbing = buildFinishPose(p, base({
      isRising: true, riseProgress: 0.5,
      setWeaponVisible: v => { visible = v; },
    }), null);
    expect(grabbing).toBe(false);
    expect(p.LegsExact).toBe(false);
    expect(p.Fall).toBeCloseTo(sampleRise(RiseFall, 0.5), 6);
    expect(p.KneeR).toBeCloseTo(sampleRise(RiseKnee, 0.5), 6);
    expect(visible).toBe(false); // rise < 0.9
    const p2 = neutralPose(1.75);
    buildFinishPose(p2, base({
      isRising: true, riseProgress: 0.95,
      setWeaponVisible: v => { visible = v; },
    }), null);
    expect(visible).toBe(true);
  });

  test('掴みの予備動作は武器を隠す', () => {
    const p = neutralPose(1.75);
    let visible: boolean | null = null;
    const grabbing = buildFinishPose(p, base({
      attack: AttackId.Grab, phase: EnemyPhase.Windup,
      setWeaponVisible: v => { visible = v; },
    }), null);
    expect(grabbing).toBe(true);
    expect(visible).toBe(false);
  });
});

describe('手首と左右ミラー（BuildWristPose）', () => {
  test('フェーズごとの手首の折り・ひねり', () => {
    const wind = neutralPose(1.75);
    buildFinishPose(wind, base({ phase: EnemyPhase.Windup }), null);
    expect(wind.WristR).toBe(-16);
    expect(wind.WristL).toBe(4);
    expect(wind.TwistR).toBe(-22);
    const hit = neutralPose(1.75);
    buildFinishPose(hit, base({ phase: EnemyPhase.Attack }), null);
    expect(hit.WristR).toBe(2);
    expect(hit.TwistR).toBe(-4);
    const stag = neutralPose(1.75);
    buildFinishPose(stag, base({ phase: EnemyPhase.Stagger }), null);
    expect(stag.WristR).toBe(18);
    expect(stag.WristL).toBe(18);
  });

  test('タッグ顔パンは両手 3°、腹パンは 0°。掴みは 0°', () => {
    const face = neutralPose(1.75);
    buildFinishPose(face, base({ isTagFacePunch: true }), null);
    expect(face.WristR).toBe(3);
    expect(face.WristL).toBe(3);
    const belly = neutralPose(1.75);
    buildFinishPose(belly, base({ isBellyPunch: true }), null);
    expect(belly.WristR).toBe(0);
    expect(belly.TwistR).toBe(-8);
    const grab = neutralPose(1.75);
    buildFinishPose(grab, base({ attack: AttackId.Grab, phase: EnemyPhase.Attack }), null);
    expect(grab.WristR).toBe(0);
    expect(grab.WristL).toBe(0);
  });

  test('左打ちは腕・脚・上体の符号が反転する', () => {
    const right = neutralPose(1.75);
    right.ArmRPitch = -30; right.ArmLPitch = -20;
    right.TorsoYaw = 12; right.TorsoRoll = -4; right.HipsX = 0.05;
    buildFinishPose(right, base(), null);
    const left = neutralPose(1.75);
    left.ArmRPitch = -30; left.ArmLPitch = -20;
    left.TorsoYaw = 12; left.TorsoRoll = -4; left.HipsX = 0.05;
    buildFinishPose(left, base({ usesLeftPunch: true }), null);
    expect(left.ArmRPitch).toBe(-20);
    expect(left.ArmLPitch).toBe(-30);
    expect(left.TorsoYaw).toBe(-12);
    expect(left.TorsoRoll).toBe(4);
    expect(left.HipsX).toBeCloseTo(-0.05, 6);
  });
});

describe('壁の段階の上書き', () => {
  test('投げ：上体を起こして腕を前に。叩きつけ：手を離す', () => {
    const g = makeGrapple();
    g.session.isWall = true;
    const throwPose = neutralPose(1.75);
    buildFinishPose(throwPose, base({
      wallStage: WallStage.Throw, wallPhaseProgress: 1,
    }), g);
    expect(throwPose.TorsoPitch).toBeCloseTo(18, 6);
    expect(throwPose.ArmRPitch).toBeCloseTo(-72, 6);
    expect(throwPose.ElbowR).toBeCloseTo(22, 6);

    const slam = neutralPose(1.75);
    buildFinishPose(slam, base({
      wallStage: WallStage.Slam, wallPhaseProgress: 1,
    }), g);
    // Slam の release = progress * 0.55 = 0.55
    expect(slam.TorsoPitch).toBeCloseTo(11.4, 6);
    expect(slam.ArmRPitch).toBeCloseTo(-40.1, 5);
  });

  test('投げ捨て：溜めでひねり、空中で逆方向へ', () => {
    const g = makeGrapple();
    g.session.isWall = true;
    const wind = neutralPose(1.75);
    buildFinishPose(wind, base({
      wallStage: WallStage.TossWindup, wallPhaseProgress: 0.5, wallTossSide: 1,
    }), g);
    expect(wind.TorsoYaw).toBeCloseTo(-12, 6); // progress = smooth(0.5) = 0.5
    const air = neutralPose(1.75);
    buildFinishPose(air, base({
      wallStage: WallStage.TossAir, wallPhaseProgress: 0, wallTossSide: 1,
    }), g);
    expect(air.TorsoYaw).toBeCloseTo(42, 6);
    expect(air.ArmRPitch).toBeCloseTo(-75, 6);
  });
});

describe('仕上げ（踏み込み・床・発光・IK）', () => {
  test('踏み込み: windup 0.75 から始まり、Attack で最大 0.40m', () => {
    expect(applyLunge(neutralPose(1.75), base({ windup: 0.7 }), null, 10)).toBeCloseTo(0, 6);
    expect(applyLunge(neutralPose(1.75), base({ phase: EnemyPhase.Attack }), null, 10)).toBeCloseTo(0.40, 6);
    // 腹パンは間合い - BodyGap まで
    expect(applyLunge(neutralPose(1.75), base({
      phase: EnemyPhase.Attack, zone: PunchZone.Body, isBellyPunch: true,
    }), null, C.BodyGap + 0.2)).toBeCloseTo(0.2, 6);
    // 顔パンは最大 0.06m
    expect(applyLunge(neutralPose(1.75), base({
      isTagFacePunch: true, tagFaceDrive: 1,
    }), null, 10)).toBeCloseTo(0.06, 6);
  });

  test('背面拘束は 0.03m 余分に前へ', () => {
    const g = makeGrapple();
    g.begin(brainStub(), GrappleKind.Back);
    expect(applyLunge(neutralPose(1.75), base({ isHolding: true, phase: EnemyPhase.Attack }), g, 10))
      .toBeCloseTo(0.43, 6);
  });

  test('発光: charge 0 で消灯、1 で青く光る', () => {
    const mat = new THREE.MeshStandardMaterial({ color: 0x0e1012 });
    applyWeaponCharge(mat, 0, 0);
    expect(mat.emissive.getHex()).toBe(0);
    applyWeaponCharge(mat, 1, 0);
    expect(mat.emissive.g).toBeGreaterThan(1);
  });

  test('床クランプ: 立っているなら 0、倒れて足首が床を突き抜けるなら持ち上げる', () => {
    const { joints } = buildEnemyFigure();
    expect(floorLift(joints, 0)).toBe(0);
    // 体全体を床より下へ沈める（倒れて足首が突き抜けた状態）
    joints.root.position.y = -0.3;
    joints.root.updateMatrixWorld(true);
    expect(floorLift(joints, -84)).toBeGreaterThan(0);
  });

  test('足 IK: 目標位置へ足首が近づく（2 骨を解く）', () => {
    const { joints } = buildEnemyFigure();
    const pose = neutralPose(1.75);
    pose.LegsExact = true;
    pose.legTargetR = v3(0.1, -0.45, 0.12);
    pose.legTargetL = v3(-0.1, -0.45, -0.12);
    const state = newEnemyPoseState(1.75);
    solveLegIK(joints, pose, state, 0, 1.75 * 0.235, 1.75 * 0.245);
    expect(joints.kneeR.rotation.x).not.toBe(0);
    expect(joints.ankleR.position.y).toBeCloseTo(-1.75 * 0.245, 6);
  });
});

describe('足 IK は敵の向きによらず、敵の局所で同じ形になる（向きぶん脚が振り回されていた不具合の回帰）', () => {
  const measure = (yaw: number) => {
    const { joints } = buildEnemyFigure(undefined, 1.75);
    const holder = new THREE.Group();
    holder.add(joints.root);
    holder.rotation.y = yaw;
    holder.updateWorldMatrix(true, true);
    const pose = neutralPose(1.75);
    const state = newEnemyPoseState(1.75);
    pose.legTargetR = new THREE.Vector3(0.1, -0.85, 0.25);
    pose.legTargetL = new THREE.Vector3(-0.1, -0.85, -0.1);
    pose.LegsExact = true;
    solveLegIK(joints, pose, state, yaw, 0.45, 0.45);
    holder.updateWorldMatrix(true, true);
    const rel = (hip: THREE.Object3D, ankle: THREE.Object3D) =>
      holder.worldToLocal(ankle.getWorldPosition(new THREE.Vector3())).sub(holder.worldToLocal(hip.getWorldPosition(new THREE.Vector3())));
    return [rel(joints.hipR, joints.ankleR), rel(joints.hipL, joints.ankleL)];
  };
  test('足首の（腰から見た）位置が、向き 0 / -90° / 63° / 180° で同じ', () => {
    const base0 = measure(0);
    for (const yaw of [-Math.PI / 2, 1.1, Math.PI]) {
      const r = measure(yaw);
      expect(r[0].distanceTo(base0[0])).toBeLessThan(0.01);
      expect(r[1].distanceTo(base0[1])).toBeLessThan(0.01);
    }
  });
});
