// Feel/PinballDirector.cs の挟み撃ち・締めの定数・判定のテスト。
import { describe, expect, test } from 'vitest';
import {
  BlowStartWindowSeconds, BlowHitDeadlineSeconds, BlowFoldSeconds, HandOffWaitSeconds,
  RearResetSeconds, FinishWindupScale, FinishHitDeadlineSeconds, FinishHoldSeconds,
  EscapeFlinch, FinishFallbackDamage, FinishFallbackPartDamage, FinishFallbackHeldBelly,
  SandwichLockSeconds, pickHitter, sandwichHandOffKind, stepInGoal, stepInBlend,
} from '../../src/game/pinballFinish';

describe('挟み撃ちの定数', () => {
  test('C# の値どおり', () => {
    expect(BlowStartWindowSeconds).toBeCloseTo(0.6, 6);
    expect(BlowHitDeadlineSeconds).toBeCloseTo(1.4, 6);
    expect(BlowFoldSeconds).toBeCloseTo(0.30, 6);
    expect(HandOffWaitSeconds).toBeCloseTo(0.75, 6);
    expect(RearResetSeconds).toBeCloseTo(0.9, 6);
    expect(FinishWindupScale).toBeCloseTo(1.25, 6);
    expect(FinishHitDeadlineSeconds).toBeCloseTo(1.6, 6);
    expect(FinishHoldSeconds).toBeCloseTo(1.2, 6);
    expect(EscapeFlinch).toBe(14);
    expect(FinishFallbackDamage).toBe(12);
    expect(FinishFallbackPartDamage).toBe(26);
    expect(FinishFallbackHeldBelly).toBe(26);
    expect(SandwichLockSeconds).toBeCloseTo(4 * 1.8 + 3, 6);
  });
});

describe('挟み撃ちの判定', () => {
  test('掴んでいない方が殴る（後ろに掴まれていれば前）', () => {
    expect(pickHitter(true, 'front', 'rear')).toBe('front');
    expect(pickHitter(false, 'front', 'rear')).toBe('rear');
  });

  test('受け渡しの種類は殴った側で決まる', () => {
    expect(sandwichHandOffKind(true)).toBe('pin');
    expect(sandwichHandOffKind(false)).toBe('back');
  });

  test('詰める位置は 1.0m・向きは彼女の方', () => {
    const goal = stepInGoal(0, 0, 1.4, 0, 1);
    expect(goal.side).toBe(1);
    expect(goal.pos.x).toBeCloseTo(1.0, 6);
    expect(goal.pos.z).toBeCloseTo(0, 6);
    expect(goal.yaw).toBeCloseTo(-Math.PI / 2, 6);
    const left = stepInGoal(0, 0, -1.4, 0, -1);
    expect(left.pos.x).toBeCloseTo(-1.0, 6);
    expect(left.yaw).toBeCloseTo(Math.PI / 2, 6);
  });

  test('StepIn は位置と向きを同じ SmoothStep で補間する', () => {
    expect(stepInBlend(0)).toBeCloseTo(0, 6);
    expect(stepInBlend(0.125)).toBeCloseTo(0.5, 6);
    expect(stepInBlend(0.25)).toBeCloseTo(1, 6);
  });
});
