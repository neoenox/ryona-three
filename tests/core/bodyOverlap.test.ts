// BodyOverlapTests.cs の移植。体の重なり判定（カプセル距離・許容余裕・集計）。
import { describe, expect, test } from 'vitest';
import {
  BodyOverlap, BodyOverlapTally, BodyPartSpecs, OverlapPart, capsule, vec3,
} from '../../src/core';
import { enumValues, near } from './helpers';

describe('BodyOverlapTests', () => {
  test('定義済みの部位はすべて名前と半径がある', () => {
    for (const part of enumValues(OverlapPart)) {
      const label = BodyPartSpecs.labelOf(part);
      const radius = BodyPartSpecs.radiusForHeight(part, 1.6);
      expect(label, `${OverlapPart[part]} の表示名が空`).not.toBe('');
      expect(radius, `${OverlapPart[part]} の半径が小さすぎる`).toBeGreaterThan(0.01);
    }
  });

  test('平行な線分の最短距離を正しく測る', () => {
    const dist = BodyOverlap.segmentSegmentDistance(vec3(0, 0, 0), vec3(0, 1, 0), vec3(0.3, 0.2, 0), vec3(0.3, 1.2, 0));
    near(dist, 0.3, 1e-4);
  });

  test('ねじれの位置の線分同士の最短距離を正しく測る', () => {
    // X 軸に沿った線分 (y=0, z=0) と Z 軸に沿った線分 (x=0, y=0.25)
    const dist = BodyOverlap.segmentSegmentDistance(vec3(-1, 0, 0), vec3(1, 0, 0), vec3(0, 0.25, -1), vec3(0, 0.25, 1));
    near(dist, 0.25, 1e-4);
  });

  test('長さゼロの点カプセル同士でも距離を測れる', () => {
    const p1 = vec3(0, 0, 0);
    const p2 = vec3(0.3, 0.4, 0);
    near(BodyOverlap.segmentSegmentDistance(p1, p1, p2, p2), 0.5, 1e-4);
  });

  test('離れていれば重なり違反にならない', () => {
    const a = capsule(OverlapPart.Torso, vec3(0, 0, 0), vec3(0, 0.4, 0), 0.10);
    const b = capsule(OverlapPart.Torso, vec3(0.5, 0, 0), vec3(0.5, 0.4, 0), 0.10);
    const reading = BodyOverlap.measure('プレイヤー', a, '敵1', b);
    expect(reading.isViolation).toBe(false);
    expect(reading.penetrationMeters).toBeLessThan(0);
    expect(reading.excessMeters).toBe(0);
  });

  test('許容範囲内のわずかな接触は警告にしない', () => {
    // 半径合計 0.20m、中心距離 0.17m → めり込み 0.03m <= 許容 0.04m
    const a = capsule(OverlapPart.Torso, vec3(0, 0, 0), vec3(0, 0.4, 0), 0.10);
    const b = capsule(OverlapPart.ForearmR, vec3(0.17, 0, 0), vec3(0.17, 0.4, 0), 0.10);
    const reading = BodyOverlap.measure('プレイヤー', a, '敵1', b, 0.04);
    near(reading.penetrationMeters, 0.03, 1e-4);
    expect(reading.isViolation).toBe(false);
    expect(reading.excessMeters).toBe(0);
  });

  test('許容を超えるめり込みは違反として超過量を出す', () => {
    // 半径合計 0.20m、中心距離 0.09m → めり込み 0.11m > 許容 0.04m → 超過 0.07m
    const a = capsule(OverlapPart.Torso, vec3(0, 0, 0), vec3(0, 0.4, 0), 0.10);
    const b = capsule(OverlapPart.Torso, vec3(0.09, 0, 0), vec3(0.09, 0.4, 0), 0.10);
    const reading = BodyOverlap.measure('プレイヤー', a, '敵1', b, 0.04);
    expect(reading.isViolation).toBe(true);
    near(reading.penetrationMeters, 0.11, 1e-4);
    near(reading.excessMeters, 0.07, 1e-4);
    expect(reading.describe()).toContain('プレイヤーの胴');
    expect(reading.describe()).toContain('敵1の胴');
  });

  test('集計器はペアごとの最悪値と回数を記録する', () => {
    const tally = new BodyOverlapTally();
    const a = capsule(OverlapPart.Torso, vec3(0, 0, 0), vec3(0, 0.4, 0), 0.10);
    const far = capsule(OverlapPart.Torso, vec3(0.5, 0, 0), vec3(0.5, 0.4, 0), 0.10);
    const nearCap = capsule(OverlapPart.Torso, vec3(0.10, 0, 0), vec3(0.10, 0.4, 0), 0.10);
    const deepCap = capsule(OverlapPart.Torso, vec3(0.02, 0, 0), vec3(0.02, 0.4, 0), 0.10);

    tally.add(BodyOverlap.measure('プレイヤー', a, '敵1', far));
    expect(tally.violationSamples).toBe(0);

    const mild = BodyOverlap.measure('プレイヤー', a, '敵1', nearCap);
    const deep = BodyOverlap.measure('プレイヤー', a, '敵1', deepCap);
    tally.add(mild);
    tally.add(deep);

    expect(tally.violationSamples).toBe(2);
    expect(tally.trackedPairs).toBe(1);
    expect(tally.countOf(mild)).toBe(2);
    expect(tally.worstOverall).not.toBeNull();
    near(tally.worstOverall!.excessMeters, deep.excessMeters, 1e-4);

    tally.clear();
    expect(tally.violationSamples).toBe(0);
    expect(tally.trackedPairs).toBe(0);
  });
});
