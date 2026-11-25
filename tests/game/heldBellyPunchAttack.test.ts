// Feel/HeldBellyPunchDirector.Attack.cs の移植のテスト。期待値は C# の表・定数から出した。
import { describe, expect, test } from 'vitest';
import { PunchZone } from '../../src/game/playerStats';
import {
  BeatBaseIntervalSeconds, BellyPowerBeats, BellyGapBeats, BellyWindupBeats,
  FacePowerBeats, FaceGapBeats, FaceWindupBeats,
  beatAt, bellyPunchPower, facePunchPower, gapAfter, finisherPower,
  fistHoldSeconds, attackerSpot, choosePunchSide, chooseComboZone, placementSeconds,
} from '../../src/game/heldBellyPunchAttack';
import { v3 } from '../../src/unity/math';

describe('連撃の段の表', () => {
  test('強さは 4 発目で一度戻して 5 発目が最大（腹・顔とも同じ形）', () => {
    expect(BellyPowerBeats).toEqual([0.82, 0.96, 1.12, 0.78, 1.48]);
    expect(FacePowerBeats).toEqual([0.92, 0.92, 1.05, 0.85, 1.25]);
    expect(bellyPunchPower(3)).toBeLessThan(bellyPunchPower(2));
    expect(bellyPunchPower(4)).toBeGreaterThan(bellyPunchPower(2));
    expect(beatAt(BellyPowerBeats, 99)).toBe(1.48); // クランプ
  });

  test('間隔は 3 発目の前（landedHits=2）が longest の休符', () => {
    expect(BellyGapBeats).toEqual([0.30, 0.30, 0.72, 0.45]);
    expect(FaceGapBeats).toEqual([0.40, 0.40, 0.85, 0.50]);
    expect(gapAfter(3, PunchZone.Body, 0.68)).toBeCloseTo(0.72, 6);
    expect(gapAfter(3, PunchZone.Face, 0.68)).toBeCloseTo(0.85, 6);
    expect(BeatBaseIntervalSeconds).toBeCloseTo(0.68, 6);
  });

  test('振りかぶりは腹だけ短く、顔は縮めない', () => {
    expect(BellyWindupBeats[0]).toBeCloseTo(0.75, 6);
    expect(FaceWindupBeats[0]).toBe(1);
    expect(beatAt(FaceWindupBeats, 4)).toBeCloseTo(1.30, 6);
  });

  test('全体の速さのつまみが効く（0.6 下限）', () => {
    expect(gapAfter(1, PunchZone.Body, 0.34)).toBeCloseTo(0.30 * 0.6, 6);
    expect(gapAfter(1, PunchZone.Body, 0.01)).toBeCloseTo(0.30 * 0.6, 6);
  });
});

describe('トドメと拳の押し込み', () => {
  test('トドメの強さは顔 1.45 / 腹 1.88', () => {
    expect(finisherPower(PunchZone.Face)).toBeCloseTo(1.45, 6);
    expect(finisherPower(PunchZone.Body)).toBeCloseTo(1.88, 6);
  });

  test('押し込み秒は強さに連動（弱い一発は短く）', () => {
    const base = 0.24;
    const weak = fistHoldSeconds(PunchZone.Body, 3, false, base);
    const strong = fistHoldSeconds(PunchZone.Body, 4, false, base);
    expect(strong).toBeGreaterThan(weak);
    expect(fistHoldSeconds(PunchZone.Body, 4, true, base)).toBeCloseTo(0.48, 6);
    expect(fistHoldSeconds(PunchZone.Face, 4, true, base)).toBeCloseTo(base, 6);
    expect(fistHoldSeconds(PunchZone.Face, 0, false, base)).toBeCloseTo(base, 6);
  });
});

describe('配置と腕の選択', () => {
  test('立つ位置は彼女の前方・前後だけ（z は変えない）', () => {
    const her = v3(0, 0, 1);
    const forward = v3(0, 0, -1);
    const spot = attackerSpot(her, forward, PunchZone.Body, false, 0.85, 1.05);
    expect(spot.z).toBeCloseTo(1, 6);
    expect(spot.x).toBeCloseTo(0, 6);
    // forward が -Z なので手前は z=1-0.85。だが C# は spot.z を彼女の z に戻すので x だけで表す
    expect(spot.y).toBeCloseTo(0, 6);
    const face = attackerSpot(her, forward, PunchZone.Face, false, 0.85, 1.05);
    // standOff の差は z を上書きされるので出ない（C# のコメントどおり）
    expect(face.z).toBeCloseTo(spot.z, 6);
  });

  test('カメラが右なら 1 発目は左腕（遠い側）、2 発目で交代', () => {
    expect(choosePunchSide(true, 0)).toBe(false);
    expect(choosePunchSide(true, 1)).toBe(true);
    expect(choosePunchSide(false, 0)).toBe(true);
    expect(choosePunchSide(false, 1)).toBe(false);
  });

  test('FacePunchChance でコンボの狙いを決める', () => {
    expect(chooseComboZone(0, 0.5)).toBe(PunchZone.Body);
    expect(chooseComboZone(1, 0.9)).toBe(PunchZone.Face);
    expect(chooseComboZone(0.5, 0.4)).toBe(PunchZone.Face);
    expect(chooseComboZone(0.5, 0.6)).toBe(PunchZone.Body);
  });

  test('位置合わせは 0.10〜0.30 秒', () => {
    expect(placementSeconds(0)).toBeCloseTo(0.10, 6);
    expect(placementSeconds(1)).toBeCloseTo(0.18, 6);
    expect(placementSeconds(10)).toBeCloseTo(0.30, 6);
  });
});
