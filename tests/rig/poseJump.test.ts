// PoseJump（1 コマで入れ替わる姿勢を数コマで寄せる）のテスト。
import { describe, expect, test } from 'vitest';
import { copyPoseInto, lerpPoseInto, PoseJumpLimits, poseJumpRatio } from '../../src/rig/poseJump';
import { Stance, zeroPose } from '../../src/rig/poseValues';
import { v3 } from '../../src/unity/math';

const pose = () => {
  const p = zeroPose();
  p.FootL.copy(Stance.FootL);
  p.FootR.copy(Stance.FootR);
  p.ArmLUpper.copy(Stance.ArmLUpper);
  p.ArmLFore.copy(Stance.ArmLFore);
  p.Grip = 0.3;
  return p;
};

describe('poseJumpRatio: 1 コマの「飛び」を上限で割った比で返す', () => {
  test('同じ姿勢なら 0', () => {
    const a = pose();
    const b = pose();
    expect(poseJumpRatio(a, b)).toBe(0);
  });

  test('足が上限ぶん動いたら 1（それ未満は 1 未満）', () => {
    const a = pose();
    const b = pose();
    b.FootL.x += PoseJumpLimits.foot * 0.5;
    expect(poseJumpRatio(a, b)).toBeCloseTo(0.5, 5);
    b.FootL.x += PoseJumpLimits.foot * 0.5;
    expect(poseJumpRatio(a, b)).toBeCloseTo(1, 5);
  });

  test('実測の飛び（つま先 0.66m・手 0.46m・頭 0.39m 相当）は 1 を大きく超える', () => {
    const a = pose();
    const b = pose();
    b.FootL.y -= 0.66;
    expect(poseJumpRatio(a, b)).toBeGreaterThan(8);
    const c = pose();
    c.TorsoPitch += 40; // 上体 40°（頭が 0.3m 級で動く）
    expect(poseJumpRatio(a, c)).toBeGreaterThan(2);
  });

  test('腕の向きは単位ベクトルの差で見る（0.30 で 1）', () => {
    const a = pose();
    const b = pose();
    b.ArmLFore.set(0, -1, 0);
    expect(poseJumpRatio(a, b)).toBeCloseTo(Math.hypot(Stance.ArmLFore.x - 0, Stance.ArmLFore.y - -1, Stance.ArmLFore.z - 0) / PoseJumpLimits.armDirection, 5);
  });
});

describe('lerpPoseInto / copyPoseInto', () => {
  test('t=0 で前の姿勢、t=1 で今の姿勢、t=0.5 で中間', () => {
    const from = pose();
    const to = pose();
    to.FootL.set(1, 0.5, -0.5);
    to.TorsoPitch = 40;
    to.Grip = 1;
    const out = pose();
    lerpPoseInto(out, from, to, 0);
    expect(out.FootL.x).toBeCloseTo(from.FootL.x, 6);
    expect(out.TorsoPitch).toBeCloseTo(0, 6);
    lerpPoseInto(out, from, to, 1);
    expect(out.FootL.x).toBeCloseTo(1, 6);
    expect(out.FootL.z).toBeCloseTo(-0.5, 6);
    expect(out.TorsoPitch).toBeCloseTo(40, 6);
    expect(out.Grip).toBeCloseTo(1, 6);
    lerpPoseInto(out, from, to, 0.5);
    expect(out.FootL.x).toBeCloseTo((from.FootL.x + 1) / 2, 6);
    expect(out.TorsoPitch).toBeCloseTo(20, 6);
  });

  test('写す先が「今の姿勢」でも壊れない（自分自身への lerp）', () => {
    const from = pose();
    const to = pose();
    to.FootR.set(-0.4, 0.2, 0.6);
    to.HeadYaw = 30;
    lerpPoseInto(to, from, to, 0.25);
    expect(to.FootR.x).toBeCloseTo(from.FootR.x + (-0.4 - from.FootR.x) * 0.25, 6);
    expect(to.HeadYaw).toBeCloseTo(7.5, 6);
  });

  test('copyPoseInto は全項目を写す', () => {
    const from = pose();
    from.TorsoRoll = 11;
    from.LayAngle = -70;
    from.FootPitchR = 22;
    from.HandRollL = -9;
    const out = zeroPose();
    copyPoseInto(out, from);
    expect(out.TorsoRoll).toBe(11);
    expect(out.LayAngle).toBe(-70);
    expect(out.FootPitchR).toBe(22);
    expect(out.HandRollL).toBe(-9);
    expect(out.FootL.toArray()).toEqual([from.FootL.x, from.FootL.y, from.FootL.z]);
  });

  test('v3 を受け取っても中身を壊さない（参照を作り直さない）', () => {
    const from = pose();
    const to = pose();
    const out = pose();
    const ref = out.FootL;
    lerpPoseInto(out, from, to, 0.5);
    expect(out.FootL).toBe(ref);
    expect(v3().length()).toBe(0);
  });
});
