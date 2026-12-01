// Feel/GroundHaulUp.cs の移植のテスト。期待値は C# の定数・式から出した。
import { describe, expect, test } from 'vitest';
import {
  HaulBeat, EscapeInputs, GrabSeconds, HaulSeconds, SettleSeconds,
  newHaulState, progress, blocksGetUp, posesHer, escapeProgress, embraceWeight,
  pullRaise, tickHaul, tickGrabValues, tickHaulValues, tickReleaseValues,
  tickSettleValues, shouldHaul, beginStage, struggle, haulSpot, holdSpot, pullAnchorOffset,
} from '../../src/game/feel/groundHaul';
import { v3 } from '../../src/unity/math';

const st = (over: Partial<ReturnType<typeof newHaulState>> = {}) => ({
  ...newHaulState(), ...over,
});

describe('定数と段階', () => {
  test('C# の定数どおり', () => {
    expect(EscapeInputs).toBe(6);
    expect(GrabSeconds).toBeCloseTo(0.70, 6);
    expect(HaulSeconds).toBeCloseTo(2.20, 6);
    expect(SettleSeconds).toBeCloseTo(0.40, 6);
    expect(HaulBeat.Approach).toBe(1);
    expect(HaulBeat.Settle).toBe(5);
  });

  test('Progress は duration で割る', () => {
    expect(progress(st({ elapsed: 1.1, duration: 2.2 }))).toBeCloseTo(0.5, 6);
    expect(progress(st({ duration: 0 }))).toBe(0);
  });

  test('Grab 以降は起き上がりを止め、彼女の姿勢を作る', () => {
    expect(blocksGetUp(st({ active: true, stage: HaulBeat.Approach }))).toBe(false);
    expect(blocksGetUp(st({ active: true, stage: HaulBeat.Grab }))).toBe(true);
    expect(posesHer(st({ active: true, stage: HaulBeat.Haul }))).toBe(true);
  });
});

describe('引き起こしのOL', () => {
  test('BeginStage で段と時刻をリセットする', () => {
    const s = st();
    beginStage(s, HaulBeat.Grab, GrabSeconds);
    expect(s.stage).toBe(HaulBeat.Grab);
    expect(s.duration).toBeCloseTo(GrabSeconds, 6);
    expect(s.elapsed).toBe(0);
  });

  test('tickHaul でもがき(4/s)とぐいっ(5.5/s)が減衰する', () => {
    const s = st({ active: true, strugglePulse: 1, yank: 1, elapsed: 0.5, duration: 2 });
    tickHaul(s, 0.1);
    expect(s.strugglePulse).toBeCloseTo(0.6, 6);
    expect(s.yank).toBeCloseTo(0.45, 6);
    expect(s.elapsed).toBeCloseTo(0.6, 6);
  });

  test('6 回のもがきで振りほどける（Grab/Haul 以外は無効）', () => {
    const s = st({ active: true, stage: HaulBeat.Haul });
    for (let i = 0; i < 5; i++) expect(struggle(s)).toBe(false);
    expect(escapeProgress(s)).toBeCloseTo(5 / 6, 6);
    expect(struggle(s)).toBe(true);
    expect(s.active).toBe(false);
    const idle = st({ active: true, stage: HaulBeat.Idle });
    expect(struggle(idle)).toBe(false);
  });

  test('ShouldHaul: 2.2m より遠い敵は選ばない（Forced なら選ぶ）', () => {
    expect(shouldHaul(false, 3, false, 0.35, 0.1)).toBe(false);
    expect(shouldHaul(false, 1.5, false, 0.35, 0.1)).toBe(true);
    expect(shouldHaul(false, 1.5, false, 0.35, 0.9)).toBe(false);
    expect(shouldHaul(false, 3, true, 0.35, 0.9)).toBe(true);
    expect(shouldHaul(true, 1, false, 0.35, 0)).toBe(false);
  });
});

describe('姿勢用の値', () => {
  test('EmbraceWeight は Haul の 0.34〜0.62 で 0→1、Settle で 1', () => {
    const early = st({ stage: HaulBeat.Haul, elapsed: 0.34, duration: 1 });
    const late = st({ stage: HaulBeat.Haul, elapsed: 0.62, duration: 1 });
    expect(embraceWeight(early)).toBeCloseTo(0, 6);
    expect(embraceWeight(late)).toBeCloseTo(1, 6);
    expect(embraceWeight(st({ stage: HaulBeat.Settle }))).toBe(1);
    expect(embraceWeight(st({ stage: HaulBeat.Grab }))).toBe(0);
  });

  test('Grab: 0.55 でかがみ、0.70 で掴み、腕は 0.60 まで浮く', () => {
    const s = st({ stage: HaulBeat.Grab, elapsed: 0.70, duration: 1 });
    tickGrabValues(s);
    expect(s.crouch).toBeCloseTo(1, 6);
    expect(s.grip).toBeCloseTo(1, 6);
    expect(s.armPull).toBeCloseTo(0.60 * (0.15 / 0.45) ** 2 * (3 - 2 * (0.15 / 0.45)), 5);
  });

  test('Haul: 2 回目のぐいっは 0.58 で一度だけ', () => {
    const s = st({ stage: HaulBeat.Haul, elapsed: 0.58, duration: 1 });
    tickHaulValues(s);
    expect(s.secondYank).toBe(true);
    // 強さ（yank）はここでは立てない。Controller が 0.1 秒かけて 1 まで上げる（姿勢の跳びを消すため）。
    expect(s.yank).toBe(0);
    expect(s.lift).toBeGreaterThan(0);
    s.yank = 0;
    tickHaulValues(s);
    expect(s.yank).toBe(0);
  });

  test('Release / Settle で手を離す', () => {
    const rel = st({ stage: HaulBeat.Release, elapsed: 0.5, duration: 1 });
    tickReleaseValues(rel);
    expect(rel.lift).toBe(1);
    expect(rel.grip).toBeCloseTo(0.5, 6); // 1 - SmoothStep(0,1,0.5)
    const set = st({ stage: HaulBeat.Settle, elapsed: 1, duration: 1 });
    tickSettleValues(set);
    expect(set.grip).toBeCloseTo(0, 6);
    expect(set.armPull).toBe(set.grip);
  });

  test('引く手の高さは Haul で先に上がる', () => {
    const s = st({ stage: HaulBeat.Haul, elapsed: 0.55, duration: 1 });
    const anchor = pullAnchorOffset(
      s, v3(0, 1.3, 0), v3(0, 0.2, 0), v3(0, 0, 0), v3(0, 0, 1));
    expect(anchor.y).toBeCloseTo(1.3 + 0.22 - 0.10, 6);
  });

  test('立ち位置と拘束位置（BackGrabStandoff）', () => {
    const spot = haulSpot(v3(0, 1.3, 0), v3(0, 0, 1), 0);
    expect(spot.z).toBeCloseTo(0.40, 6);
    expect(spot.y).toBe(0);
    const h = holdSpot(v3(0, 0, 0), v3(0, 0, 1), true, 0);
    expect(h.z).toBeGreaterThan(0);
  });
});
