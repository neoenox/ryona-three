// EnemyFigure.Step.cs の BuildHeldPose 群（掴み・タッグ・押し・受け止め・ベアハッグ/Pin・壁の膝）のテスト。
// 期待値は C# の式・定数から出した。
import * as THREE from 'three';
import { describe, expect, test } from 'vitest';
import { AttackId, EnemyPhase, PunchZone } from '../../src/game/enemyBrain';
import { GrappleKind } from '../../src/core';
import { neutralPose } from '../../src/rig/enemyFigurePose';
import { buildHeldPose, type HoldPoseInput, type WallKneeInput, buildHaulPose } from '../../src/rig/enemyFigureHoldPose';
import { PlayerGrapple } from '../../src/game/playerGrapple';
import { PlayerStats } from '../../src/game/playerStats';
import { LaunchOptions } from '../../src/game/launchOptions';
import { v3 } from '../../src/unity/math';
import { CombatConstants as C } from '../../src/core';

const base = (over: Partial<HoldPoseInput> = {}): HoldPoseInput => ({
  phase: EnemyPhase.Windup, height: 1.75, attack: AttackId.Jab, windup: 0,
  swingTime: -1, isHolding: false, isPreparingGrab: false, grabAdvance: 0, heldThrowPull: 0,
  zone: PunchZone.Face, punchPoseWeight: 0, isBellyPunch: false, bellyPunchDrive: 0, bellySinkDrive: 0,
  isTagPunch: false, isTagFacePunch: false, keepsBellyPunchArm: false, holdsBellyPunchGuard: false,
  tagPunchRest: 0, tagFacePower: 1, tagFaceCoil: 0, tagFaceDrive: 0, usesLeftPunch: false,
  isPushing: false, pushElapsed: 0, isCatching: false, catchImpact: 0, isHandOffLocked: false,
  isBearHugging: false, isPinning: false, isWallPinning: false, pinKneePrep: 0,
  tagArmL: 26, tagElbowL: 83, tagSpreadL: 10, cameraOnRight: true,
  ...over,
});

function makeGrapple() {
  const stats = new PlayerStats<any>(new LaunchOptions([]));
  const g = new PlayerGrapple(stats, { position: v3(0, 0, 0), yaw: 0, faceTowards() {} },
    { AnkleStandoff: 0.85, AnkleLimitSeconds: 1.6, AnkleMashInputs: 8 });
  g.hooks.wristPenalty = () => 'none';
  return g;
}

describe('掴みの姿勢（BuildGrabPose）', () => {
  test('予備動作 0〜0.62 で腕を開き、0.72〜1.0 で前へ出す（2 段）', () => {
    const open = neutralPose(1.75);
    buildHeldPose(open, base({ attack: AttackId.Grab, phase: EnemyPhase.Windup, windup: 0.62 }), null, null);
    expect(open.ArmRPitch).toBeCloseTo(-30, 4);
    expect(open.ElbowR).toBeCloseTo(58, 4);
    expect(open.TorsoPitch).toBeCloseTo(4, 4);
    expect(open.HipsY).toBeCloseTo(1.75 * 0.515 - 0.045, 4);

    const close = neutralPose(1.75);
    buildHeldPose(close, base({ attack: AttackId.Grab, phase: EnemyPhase.Windup, windup: 1 }), null, null);
    expect(close.ArmRPitch).toBeCloseTo(-76, 4);
    expect(close.ArmLPitch).toBeCloseTo(-72, 4);
    expect(close.ElbowR).toBeCloseTo(18, 4);
    expect(close.TorsoPitch).toBeCloseTo(-18, 4);
    expect(close.HipsZ).toBeCloseTo(0.08, 4);
  });

  test('掴んだ後: 背面拘束は覆いかぶさる形、足取りは深く沈む', () => {
    const g = makeGrapple();
    const rear = neutralPose(1.75);
    buildHeldPose(rear, base({ attack: AttackId.Grab, phase: EnemyPhase.Attack, isHolding: true }), g, null);
    // 別の Kind で確かめるため begin ではなく Kind を直接差し替える
    g.session.kind = GrappleKind.Back;
    const back = neutralPose(1.75);
    buildHeldPose(back, base({ attack: AttackId.Grab, phase: EnemyPhase.Attack, isHolding: true }), g, null);
    expect(back.ArmRPitch).toBeCloseTo(-78, 4);
    expect(back.ElbowR).toBeCloseTo(28, 4);
    expect(back.TorsoPitch).toBeCloseTo(-2, 4);
    expect(back.HipsY).toBeCloseTo(1.75 * 0.515 - 0.17, 4);
    expect(back.KneeR).toBe(62);
    expect(back.HeadPitch).toBe(-22);

    g.session.kind = GrappleKind.AnkleGrab;
    const ankle = neutralPose(1.75);
    buildHeldPose(ankle, base({ attack: AttackId.Grab, phase: EnemyPhase.Attack, isHolding: true }), g, null);
    expect(ankle.TorsoPitch).toBe(-26);
    expect(ankle.HipsY).toBeCloseTo(1.75 * 0.515 - 0.36, 4);
    expect(ankle.KneeR).toBe(96);
    expect(ankle.LegRPitch).toBe(-44);
  });

  test('掴みの踏み込み: 片足を上げ、もう片足を後ろへ置く（LegsExact）', () => {
    const p = neutralPose(1.75);
    buildHeldPose(p, base({
      attack: AttackId.Grab, phase: EnemyPhase.Windup, windup: 0.67,
      isPreparingGrab: true, grabAdvance: 0.4,
    }), null, null);
    expect(p.LegsExact).toBe(true);
    expect(p.legTargetR!.y).toBeGreaterThan(p.legTargetL!.y);
    expect(p.legTargetL!.z).toBeLessThan(0);
  });

  test('投げの引き込み: 上体を起こして膝を折る', () => {
    const p = neutralPose(1.75);
    buildHeldPose(p, base({ heldThrowPull: 1 }), null, null);
    // 通常攻撃の値に足すだけ（掴みフェーズでないので上書きされない）
    expect(p.TorsoPitch).toBeCloseTo(18, 4);
    expect(p.HipsY).toBeCloseTo(1.75 * 0.515 - 0.08, 4);
    expect(p.KneeR).toBeCloseTo(26, 4);
  });
});

describe('タッグパンチの姿勢（BuildPunchPose）', () => {
  test('腹パン: 腰を落として上体を前へ。後半ほど深く沈む', () => {
    const p = neutralPose(1.75);
    buildHeldPose(p, base({
      zone: PunchZone.Body, phase: EnemyPhase.Windup, isBellyPunch: true,
      punchPoseWeight: 0.5, bellyPunchDrive: 1,
    }), null, null);
    // punchPoseWeight 0.5 なので線形に半分だけ効く
    expect(p.TorsoPitch).toBeLessThan(0);
    expect(p.HipsY).toBeLessThan(1.75 * 0.515 - 0.10);
    expect(p.KneeR).toBeGreaterThan(20);
  });

  test('腹パン中は拳を引いても腰を上げない（HoldsBellyPunchGuard）', () => {
    const p = neutralPose(1.75);
    p.HipsY = 1.75 * 0.515; // 立った高さ
    buildHeldPose(p, base({
      phase: EnemyPhase.Recover, holdsBellyPunchGuard: true,
    }), null, null);
    expect(p.HipsY).toBeCloseTo(1.75 * 0.515 - 0.20, 4);
    expect(p.KneeR).toBeCloseTo(35, 4);
    expect(p.TorsoPitch).toBeCloseTo(-13, 4);
  });

  test('颜面タッグ: 溜めは拳側へひねり、振り抜きは逆へ。打たない腕は頬の横', () => {
    const coil = neutralPose(1.75);
    buildHeldPose(coil, base({
      isTagPunch: true, isTagFacePunch: true, tagFaceCoil: 1, tagFaceDrive: 0,
      usesLeftPunch: false,
    }), null, null);
    expect(coil.TorsoYaw).toBeCloseTo(24, 4);
    expect(coil.TorsoPitch).toBeCloseTo(-5, 4);
    expect(coil.ArmRPitch).toBeCloseTo(-30, 4);
    expect(coil.ElbowR).toBe(132);

    const drive = neutralPose(1.75);
    buildHeldPose(drive, base({
      isTagPunch: true, isTagFacePunch: true, tagFaceCoil: 0, tagFaceDrive: 1,
      usesLeftPunch: false,
    }), null, null);
    expect(drive.TorsoYaw).toBeCloseTo(-34, 4);
    expect(drive.TorsoPitch).toBeCloseTo(-16, 4);
    expect(drive.HipsZ).toBeCloseTo(0.18, 4);
    expect(drive.ArmRPitch).toBeCloseTo(-42, 4);
    expect(drive.ElbowR).toBe(132);
  });

  test('左で打つ場合は値が左右反転する', () => {
    const p = neutralPose(1.75);
    buildHeldPose(p, base({
      isTagPunch: true, isTagFacePunch: true, tagFaceCoil: 0, tagFaceDrive: 1,
      usesLeftPunch: true,
    }), null, null);
    expect(p.TorsoYaw).toBeCloseTo(34, 4);
    expect(p.ArmLPitch).toBeCloseTo(-42, 4);
    expect(p.ElbowL).toBe(132);
    expect(p.ArmRSpread).toBe(-10);
  });

  test('腹の構え（打たない左腕）は起動引数の値になる', () => {
    const p = neutralPose(1.75);
    buildHeldPose(p, base({
      keepsBellyPunchArm: true, tagArmL: -6, tagElbowL: 100, tagSpreadL: 8,
    }), null, null);
    expect(p.ArmLPitch).toBeCloseTo(-6 - 12, 4); // counter = 0 → lerp(-12,18,0)
    expect(p.ElbowL).toBeCloseTo(100 + 16, 4); // counter = 0 → lerp(16,-15,0)
    expect(p.ArmLSpread).toBeCloseTo(8 - 4, 4);
  });
});

describe('押し・受け止め・ベアハッグ/Pin・壁の膝', () => {
  test('突き飛ばし: 手を届かせてから押し切り、0.36 秒で戻る', () => {
    const mid = neutralPose(1.75);
    buildHeldPose(mid, base({ isPushing: true, pushElapsed: 0.13 }), null, null);
    expect(mid.ArmRPitch).toBeLessThan(-36);
    expect(mid.ElbowR).toBeLessThan(70);
    expect(mid.TorsoPitch).toBeLessThan(5);
    const end = neutralPose(1.75);
    buildHeldPose(end, base({ isPushing: true, pushElapsed: 0.36 }), null, null);
    expect(end.ArmRPitch).toBeCloseTo(-36, 4);
    expect(end.HipsZ).toBeCloseTo(0, 4);
  });

  test('受け止め: 衝撃で上体が沈み、向きを誘導する', () => {
    const g = makeGrapple();
    g.handOffTurn = 0.5; // sin(π * 0.5) = 1
    const p = neutralPose(1.75);
    buildHeldPose(p, base({ isCatching: true, catchImpact: 1, phase: EnemyPhase.Recover }), g, null);
    expect(p.ArmRPitch).toBeCloseTo(-44 - 18, 4); // lerp(-58,-44,1) - 18*guide
    expect(p.ElbowR).toBeCloseTo(78 + 16, 4);
    expect(p.ArmLPitch).toBeCloseTo(-44 + 14, 4);
    expect(p.KneeR).toBeCloseTo(10 + 8 + 16, 4); // 初期 10 + 8 + 16*impact
  });

  test('ベアハッグ: 抱え上げると上体が起き、締めると少し沈む', () => {
    const g = makeGrapple();
    g.begin(brainStub(), GrappleKind.BearHug);
    g.liftPulse = 1;
    const lift = neutralPose(1.75);
    buildHeldPose(lift, base({ isBearHugging: true }), g, null);
    expect(lift.TorsoPitch).toBeCloseTo(8 - 4, 4); // progress=0 → lerp(8,-4,0)=8、-4*lift
    expect(lift.HipsY).toBeGreaterThan(1.75 * 0.515 - 0.03);
    const squeeze = neutralPose(1.75);
    g.liftPulse = 0; g.squeezePulse = 1;
    buildHeldPose(squeeze, base({ isBearHugging: true }), g, null);
    expect(squeeze.HeadPitch).toBeCloseTo(8, 4);
  });

  test('Pin: もがきで上体が起こされ、膝蹴りで camera 側の脚が上がる', () => {
    const g = makeGrapple();
    g.begin(brainStub(), GrappleKind.Pin);
    g.kneePulse = 1;
    const right = neutralPose(1.75);
    buildHeldPose(right, base({ isPinning: true, cameraOnRight: true }), g, null);
    expect(right.KneeR).toBeGreaterThan(100);
    expect(right.HipsX).toBeLessThan(0);
    const left = neutralPose(1.75);
    buildHeldPose(left, base({ isPinning: true, cameraOnRight: false }), g, null);
    expect(left.KneeL).toBeGreaterThan(100);
    expect(left.HipsX).toBeGreaterThan(0);
  });

  test('壁の膝: 溜めでしゃがみ、突き上げで camera 側の膝が腹へ入る（IK を FK に切り替える）', () => {
    const w: WallKneeInput = { coil: 1, thrust: 1, kick: false, leftKnee: false };
    const p = neutralPose(1.75);
    buildHeldPose(p, base(), null, w);
    expect(p.LegsExact).toBe(false);
    expect(p.KneeR).toBeGreaterThan(80);
    expect(p.LegRPitch).toBeLessThan(-90);
    expect(p.HipsX).toBeLessThan(0);
    // 蹴り（脚を伸ばす）は膝を上げない
    const kick = neutralPose(1.75);
    buildHeldPose(kick, base(), null, { ...w, kick: true });
    expect(kick.KneeR).toBeCloseTo(8 + 10, 3); // raise 8 + 反対側への 10*coil
    expect(kick.LegRPitch).toBeCloseTo(-92, 3);
  });
});

function brainStub() {
  return {
    isAlive: true,
    name: 'stub',
    position: v3(1, 0, 0),
    forward: v3(-1, 0, 0),
    right: v3(0, 0, 1),
    yaw: -Math.PI / 2,
    place() {},
  } as never;
}

describe('引き起こしの体の使い方（BuildHaulPose）', () => {
  test('かがみ 1: 腰を 0.55m 落とし、上体を −68°（前傾）、頭を −20°、膝 120° / 100°、脚 −60° / +20°', () => {
    const pose = neutralPose(1.75);
    const restY = pose.HipsY;
    buildHaulPose(pose, { crouch: 1, lean: 0, embrace: 0 }, 1.75);
    expect(pose.HipsY).toBeCloseTo(1.75 * 0.515 - 0.55, 6);
    expect(pose.HipsZ).toBeCloseTo(0.08, 6);
    expect(pose.TorsoPitch).toBeCloseTo(-68, 6);
    expect(pose.HeadPitch).toBeCloseTo(-20, 6);
    expect(pose.KneeR).toBeCloseTo(120, 6);
    expect(pose.KneeL).toBeCloseTo(100, 6);
    expect(pose.LegRPitch).toBeCloseTo(-60, 6);
    expect(pose.LegLPitch).toBeCloseTo(20, 6);
    expect(pose.LegsExact).toBe(false);
    void restY;
  });

  test('かがみ 0・反り 0・抱え 0 なら立ちの姿勢のまま（足 IK だけ切る）', () => {
    const pose = neutralPose(1.75);
    const before = { y: pose.HipsY, t: pose.TorsoPitch, kr: pose.KneeR };
    buildHaulPose(pose, { crouch: 0, lean: 0, embrace: 0 }, 1.75);
    expect(pose.HipsY).toBeCloseTo(before.y, 6);
    expect(pose.TorsoPitch).toBeCloseTo(before.t, 6);
    expect(pose.KneeR).toBeCloseTo(before.kr, 6);
  });

  test('抱え直し（embrace 1）で上体を +30° 起こし、頭を +12° 引く。引く（lean 1）と上体 +22°・腰を 0.06m 後ろ・膝 +18°・脚 −14° / +10°', () => {
    const a = neutralPose(1.75);
    buildHaulPose(a, { crouch: 1, lean: 0, embrace: 1 }, 1.75);
    expect(a.TorsoPitch).toBeCloseTo(-68 + 30, 6);
    expect(a.HeadPitch).toBeCloseTo(-20 + 12, 6);
    const b = neutralPose(1.75);
    buildHaulPose(b, { crouch: 1, lean: 1, embrace: 0 }, 1.75);
    expect(b.TorsoPitch).toBeCloseTo(-68 + 22, 6);
    expect(b.HipsZ).toBeCloseTo(0.08 - 0.06, 6);
    expect(b.KneeR).toBeCloseTo(120 + 18, 6);
    expect(b.LegRPitch).toBeCloseTo(-60 - 14, 6);
    expect(b.LegLPitch).toBeCloseTo(20 + 10, 6);
  });
});
