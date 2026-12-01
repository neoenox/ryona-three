// JointRomTests.cs の移植。可動域テーブルと判定。
import { describe, expect, test } from 'vitest';
import { HumanJointLimits, JointId, JointRom, JointRomTally, JointRomWarnings, JointRomVerdict, JointSide } from '../../src/core';
import { enumValues, near } from './helpers';

describe('JointRomTests', () => {
  test('定義済みの関節はすべてテーブルにある', () => {
    for (const joint of enumValues(JointId)) {
      const name = JointId[joint];
      expect(HumanJointLimits.isKnown(joint), `${name} が可動域テーブルに無い`).toBe(true);
      const limit = HumanJointLimits.of(joint);
      expect(limit.id, 'テーブルの並びと JointId がずれている').toBe(joint);
      expect(limit.label, `${name} の表示名が空`).not.toBe('');
      expect(limit.min, `${name} の可動域が逆転している`).toBeLessThan(limit.max);
      expect(limit.slackLow, `${name} の下限の余裕が負`).toBeGreaterThanOrEqual(0);
      expect(limit.slackHigh, `${name} の上限の余裕が負`).toBeGreaterThanOrEqual(0);
    }
  });

  test('主要な関節が人の可動域になっている', () => {
    near(HumanJointLimits.of(JointId.Elbow).min, 0, 0.01);
    near(HumanJointLimits.of(JointId.Elbow).max, 145, 0.01);
    near(HumanJointLimits.of(JointId.Knee).max, 150, 0.01);
    expect(HumanJointLimits.of(JointId.ShoulderFlexion).max, '肩の屈曲は 180° 近くまで上がるはず').toBeGreaterThanOrEqual(170);
    expect(HumanJointLimits.of(JointId.NeckYaw).max, '首の回旋は 70° 以上あるはず').toBeGreaterThanOrEqual(70);
    expect(HumanJointLimits.of(JointId.SpinePitch).max, '体幹の前屈は首より深いはず')
      .toBeGreaterThan(HumanJointLimits.of(JointId.NeckPitch).max);
  });

  test('未定義の関節を問い合わせると例外', () => {
    expect(() => HumanJointLimits.of(99 as JointId)).toThrow(RangeError);
  });

  test('正常な角度は逸脱にならない', () => {
    const reading = JointRom.read(JointId.Elbow, JointSide.Right, 90);
    expect(reading.isViolation).toBe(false);
    expect(reading.verdict).toBe(JointRomVerdict.Within);
    near(reading.excess, 0, 0.001);
    near(reading.degrees, 90, 0.01);
    expect(reading.side).toBe(JointSide.Right);
  });

  test('可動域を超えた角度は曲げすぎになる', () => {
    const limit = HumanJointLimits.of(JointId.Knee);
    const reading = JointRom.read(JointId.Knee, JointSide.Left, limit.warnAbove + 5);
    expect(reading.isViolation).toBe(true);
    expect(reading.verdict).toBe(JointRomVerdict.OverFlexed);
    near(reading.excess, 5, 0.01);
    expect(reading.describe()).toContain('ひざ');
    expect(reading.describe()).toContain('左');
    expect(reading.describe()).toContain('曲げすぎ');
  });

  test('逆方向へ曲がった角度は逆方向になる', () => {
    const limit = HumanJointLimits.of(JointId.Elbow);
    const reading = JointRom.read(JointId.Elbow, JointSide.Right, limit.warnBelow - 8);
    expect(reading.isViolation).toBe(true);
    expect(reading.verdict).toBe(JointRomVerdict.ReverseBend);
    near(reading.excess, 8, 0.01);
    expect(reading.describe()).toContain('逆方向');
  });

  test('余裕の内側はまだ警告しない', () => {
    const limit = HumanJointLimits.of(JointId.Elbow);
    // 解剖学的な上限は超えているが、余裕の内側（手続きアニメの誇張）は黙る。
    const inside = JointRom.read(JointId.Elbow, JointSide.Left, limit.max + limit.slackHigh - 1);
    expect(inside.isViolation, '余裕の内側で警告している').toBe(false);
    const outside = JointRom.read(JointId.Elbow, JointSide.Left, limit.warnAbove + 1);
    expect(outside.isViolation).toBe(true);
  });

  test('集計は関節ごとの最悪値と回数を持つ', () => {
    const tally = new JointRomTally();
    tally.add(JointRom.read(JointId.Knee, JointSide.Left, 150)); // 正常
    tally.add(JointRom.read(JointId.Knee, JointSide.Left, 180));
    tally.add(JointRom.read(JointId.Knee, JointSide.Left, 170));
    tally.add(JointRom.read(JointId.Elbow, JointSide.Right, -40));

    expect(tally.violationSamples).toBe(3);
    expect(tally.trackedKeys).toBe(2);
    expect(tally.countOf(JointId.Knee, JointSide.Left)).toBe(2);
    expect(tally.countOf(JointId.Elbow, JointSide.Right)).toBe(1);

    const worst = tally.worstOf(JointId.Knee, JointSide.Left);
    expect(worst).toBeDefined();
    near(worst!.degrees, 180, 0.01);

    expect(tally.worstOverall).not.toBeNull();
    near(tally.worstOverall!.degrees, 180, 0.01);

    tally.clear();
    expect(tally.violationSamples).toBe(0);
    expect(tally.trackedKeys).toBe(0);
    expect(tally.worstOverall).toBeNull();
  });
});

describe('逸脱警告の重複抑止', () => {
  const badKnee = () => JointRom.read(JointId.Knee, JointSide.Right, HumanJointLimits.of(JointId.Knee).warnAbove + 5);

  test('同じ関節の逸脱が続いてもクールダウン中は黙る', () => {
    const warnings = new JointRomWarnings({ cooldownSeconds: 1 });
    const first = warnings.report('player', [badKnee()], 0);
    expect(first.length).toBe(1);
    expect(first[0].times).toBe(1);
    expect(first[0].message).toContain('player');
    expect(first[0].message).toContain('右ひざ');
    expect(first[0].message).toContain('曲げすぎ');
    expect(warnings.report('player', [badKnee()], 0.5)).toEqual([]);
    expect(warnings.report('player', [badKnee()], 1.5).length).toBe(1);
    expect(warnings.timesOf('player', JointId.Knee, JointSide.Right)).toBe(2);
  });

  test('可動域内に戻れば即座に再警告でき、対象ごとに独立', () => {
    const warnings = new JointRomWarnings({ cooldownSeconds: 10 });
    warnings.report('player', [badKnee()], 0);
    warnings.report('player', [JointRom.read(JointId.Knee, JointSide.Right, 90)], 1);
    expect(warnings.report('player', [badKnee()], 2).length).toBe(1);
    expect(warnings.report('enemy0', [badKnee()], 2).length).toBe(1);
  });

  test('oncePerJoint なら 1 回きり。clear で履歴を捨てられる', () => {
    const warnings = new JointRomWarnings({ oncePerJoint: true });
    warnings.report('enemy0', [badKnee()], 0);
    expect(warnings.report('enemy0', [badKnee()], 100)).toEqual([]);
    warnings.clear('enemy0');
    expect(warnings.report('enemy0', [badKnee()], 100).length).toBe(1);
  });
});
