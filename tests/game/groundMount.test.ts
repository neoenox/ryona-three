// Feel/GroundMountAttack.cs の移植のテスト。期待値は C# の定数・式から出した。
import { describe, expect, test } from 'vitest';
import {
  MountBeat, MaxPunches, EscapeInputs, FeetRadius, OverlapLift,
  newGroundMountState, progress, blocksGetUp, fear, rollPhase, shoulderRoll,
  rollProgress, mountFatigue, recoil, torsoRecoil, headRecoil, armRecoil, legRecoil,
  cock, drive, armWindup, nextArmWindup, leftHookCentering,
  escapeProgress, isMountKnockedOut, isApplyingPunch, isLeftPunch,
} from '../../src/game/feel/groundMount';

const st = (over: Partial<ReturnType<typeof newGroundMountState>> = {}) => ({
  ...newGroundMountState(), ...over,
});

describe('定数と段階', () => {
  test('C# の定数どおり', () => {
    expect(MaxPunches).toBe(5);
    expect(EscapeInputs).toBe(6);
    expect(FeetRadius).toBeCloseTo(1.02, 6);
    expect(OverlapLift).toBeCloseTo(0.31, 6);
    expect(MountBeat.Approach).toBe(1);
    expect(MountBeat.Dismount).toBe(7);
  });

  test('Progress は Approach では移動距離、他は duration で割る', () => {
    expect(progress(st({ stage: MountBeat.Approach, approachDistance: 2, approachTravel: 0.5 }))).toBeCloseTo(0.25, 6);
    expect(progress(st({ stage: MountBeat.Mount, elapsed: 0.5, duration: 1 }))).toBeCloseTo(0.5, 6);
    expect(progress(st({ stage: MountBeat.Mount, duration: 0 }))).toBe(0);
  });

  test('Mount 以降は起き上がりを止める（引き起こしも含む）', () => {
    expect(blocksGetUp(st({ stage: MountBeat.Approach, attackerPresent: true }))).toBe(false);
    expect(blocksGetUp(st({ stage: MountBeat.Mount, attackerPresent: true }))).toBe(true);
    expect(blocksGetUp(st({ haulActive: true }))).toBe(true);
  });
});

describe('恐怖とロール', () => {
  test('Fear はうつ伏せの Mount では 0、Windup/Strike/Recover で 1、Dismount で戻る', () => {
    expect(fear(st({ stage: MountBeat.Mount, downIsForward: false, elapsed: 0.5, duration: 1 }))).toBeCloseTo(0.5, 6);
    expect(fear(st({ stage: MountBeat.Mount, downIsForward: true, elapsed: 0.5, duration: 1 }))).toBe(0);
    expect(fear(st({ stage: MountBeat.Strike }))).toBe(1);
    expect(fear(st({ stage: MountBeat.Dismount, elapsed: 0.5, duration: 1 }))).toBeCloseTo(0.5, 6);
  });

  test('ShoulderRoll と RollProgress は Progress の区間を SmoothStep する', () => {
    const s = st({ stage: MountBeat.Roll, elapsed: 0.5, duration: 1 }); // progress 0.5
    const roll = rollPhase(s, 0.20, 0.77);
    expect(shoulderRoll(s)).toBeCloseTo(roll, 6);
    expect(rollProgress(s)).toBeCloseTo(Math.pow(rollPhase(s, 0.28, 0.92), 1.5), 6);
    expect(roll).toBeGreaterThan(0);
    expect(roll).toBeLessThan(1);
  });
});

describe('反動', () => {
  test('反動は start→peak で立ち上がり peak→end で消える', () => {
    const s = st();
    expect(recoil(s, 0.01, 0.07, 0.28)).toBeCloseTo(0, 6); // age=Infinity
    expect(recoil({ ...s, reactionAge: 0.07 }, 0.01, 0.07, 0.28)).toBeCloseTo(1, 6);
    expect(recoil({ ...s, reactionAge: 0.28 }, 0.01, 0.07, 0.28)).toBeCloseTo(0, 6);
  });

  test('疲労で反動が 1.25 倍になる（5 発目）', () => {
    const fresh = st({ reactionAge: 0.073, punches: 0 });
    const tired = st({ reactionAge: 0.073, punches: 5 });
    expect(mountFatigue(tired)).toBe(1);
    expect(torsoRecoil(tired)).toBeCloseTo(torsoRecoil(fresh) * 1.25, 6);
    expect(headRecoil(tired, true)).toBeGreaterThan(0);
    expect(armRecoil(fresh)).toBeGreaterThan(0);
    expect(legRecoil(fresh)).toBeGreaterThan(0);
  });
});

describe('溜め・打ち込み', () => {
  test('Windup で Cock が 1 に、Strike で Drive が 1 になる', () => {
    const w = st({ stage: MountBeat.Windup, elapsed: 1, duration: 1 });
    expect(cock(w)).toBeCloseTo(1, 6);
    expect(drive(w)).toBe(0);
    const s = st({ stage: MountBeat.Strike, elapsed: 1, duration: 1 });
    expect(drive(s)).toBeCloseTo(1, 6);
    expect(cock(s)).toBe(0);
    const r = st({ stage: MountBeat.Recover, elapsed: 0.4, duration: 1 });
    expect(drive(r)).toBeCloseTo(0.5, 6); // 1 - SmoothStep(0,1, 0.4/0.8)
  });

  test('腕の振りかぶりは 2 発目以降 OverlapLift から始まる', () => {
    const first = st({ stage: MountBeat.Windup, elapsed: 0, duration: 1, punches: 0 });
    const later = st({ stage: MountBeat.Windup, elapsed: 0, duration: 1, punches: 1 });
    expect(armWindup(first)).toBeCloseTo(0, 6);
    expect(armWindup(later)).toBeCloseTo(OverlapLift, 6);
    const recover = st({ stage: MountBeat.Recover, elapsed: 1, duration: 1, punches: 2 });
    expect(nextArmWindup(recover)).toBeCloseTo(OverlapLift, 6);
    // 5 発目のあとは次の腕を起こさない
    expect(nextArmWindup({ ...recover, punches: 5 })).toBe(0);
  });

  test('左フックの centering・もがき・ノックアウト・打つ腕', () => {
    const s = st({ stage: MountBeat.Strike, punches: 1, struggles: 3, reactionAge: 0.3, attackerPresent: true });
    expect(leftHookCentering(s, true)).toBe(1);
    expect(leftHookCentering(s, false)).toBe(0);
    expect(escapeProgress(s)).toBeCloseTo(0.5, 6);
    expect(isLeftPunch(s)).toBe(true);
    expect(isApplyingPunch(s)).toBe(false); // reactionAge !== 0
    expect(isMountKnockedOut({ ...s, punches: 5 })).toBe(true);
  });
});
