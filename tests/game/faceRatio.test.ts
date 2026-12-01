import { describe, it, expect } from 'vitest';
import {
  classifyFaceStage, isTransition, aggregateRatios, FaceStageNames,
  FaceRequiredRatio, FaceBaseline, FaceBaselineTolerance, judgeFaceRatios,
  type FaceRatioRecord,
} from '../../src/game/faceRatio';

const rec = (over: Partial<FaceRatioRecord> = {}): FaceRatioRecord => ({
  stage: 8,
  readable: true,
  isWallGangActive: false,
  isWallSplitActive: false,
  wallPauseRemaining: 0,
  splitWeight: 0,
  ...over,
});

describe('classifyFaceStage（Unity WallPinRuntimeTests.cs:1084-1087 と同じ式）', () => {
  it('段の名前は Unity の names と同じ順', () => {
    expect([...FaceStageNames]).toEqual(['拘束・膝', '猶予', '二人がかり', '3 人がかり']);
  });

  it('Gang が立っていれば Split / Pause に関わらず 3 人がかり', () => {
    expect(classifyFaceStage(rec({ isWallGangActive: true }))).toBe(3);
    expect(classifyFaceStage(rec({ isWallGangActive: true, isWallSplitActive: true, wallPauseRemaining: 1.2 }))).toBe(3);
  });

  it('Split 中は Pause の有無で 1（猶予）/ 2（二人がかり）', () => {
    expect(classifyFaceStage(rec({ isWallSplitActive: true, wallPauseRemaining: 1.2 }))).toBe(1);
    expect(classifyFaceStage(rec({ isWallSplitActive: true, wallPauseRemaining: 0 }))).toBe(2);
    // 微妙な正の値は猶予（Unity の > 0）
    expect(classifyFaceStage(rec({ isWallSplitActive: true, wallPauseRemaining: 0.01 }))).toBe(1);
  });

  it('Split でなければ Pause の有無で 1（猶予）/ 0（拘束・膝）', () => {
    expect(classifyFaceStage(rec({ wallPauseRemaining: 1.5 }))).toBe(1);
    expect(classifyFaceStage(rec())).toBe(0);
  });

  it('WallStage の値は判別に影響しない', () => {
    expect(classifyFaceStage(rec({ stage: 0 }))).toBe(0);
    expect(classifyFaceStage(rec({ stage: 11, wallPauseRemaining: 1 }))).toBe(1);
  });
});

describe('isTransition（Y 字移行の別枠）', () => {
  it('0.01 < splitWeight < 0.99 のときだけ true', () => {
    expect(isTransition(rec({ splitWeight: 0.02 }))).toBe(true);
    expect(isTransition(rec({ splitWeight: 0.5 }))).toBe(true);
    expect(isTransition(rec({ splitWeight: 0.98 }))).toBe(true);
    expect(isTransition(rec({ splitWeight: 0.01 }))).toBe(false);
    expect(isTransition(rec({ splitWeight: 0.99 }))).toBe(false);
    expect(isTransition(rec({ splitWeight: 0 }))).toBe(false);
    expect(isTransition(rec({ splitWeight: 1 }))).toBe(false);
  });
});

describe('aggregateRatios（段ごとの readable 率）', () => {
  it('4 段をそれぞれ readable / total で集計する', () => {
    const records = [
      // 0 = 拘束・膝: 2 件中 1 件 readable
      rec({ readable: true }),
      rec({ readable: false }),
      // 1 = 猶予: 2 件中 2 件 readable
      rec({ readable: true, wallPauseRemaining: 1.5 }),
      rec({ readable: true, isWallSplitActive: true, wallPauseRemaining: 0.5 }),
      // 2 = 二人がかり: 4 件中 1 件 readable
      rec({ readable: true, isWallSplitActive: true }),
      rec({ readable: false, isWallSplitActive: true }),
      rec({ readable: false, isWallSplitActive: true }),
      rec({ readable: false, isWallSplitActive: true }),
      // 3 = 3 人がかり: 1 件中 1 件 readable
      rec({ readable: true, isWallGangActive: true }),
    ];
    const r = aggregateRatios(records);
    expect(r.stages[0]).toBeCloseTo(0.5);
    expect(r.stages[1]).toBeCloseTo(1);
    expect(r.stages[2]).toBeCloseTo(0.25);
    expect(r.stages[3]).toBeCloseTo(1);
  });

  it('RequiredRatio [0.75, 0.75, 0.90, 0.75] と突き合わせられる形になっている', () => {
    const required = [0.75, 0.75, 0.90, 0.75];
    const records = [
      rec({ readable: true }),                                   // 0 -> 1
      rec({ readable: true, wallPauseRemaining: 1 }),             // 1 -> 1
      rec({ readable: true, isWallSplitActive: true }),           // 2 -> 1
      rec({ readable: true, isWallGangActive: true }),            // 3 -> 1
    ];
    const r = aggregateRatios(records);
    expect(r.stages.every((v, i) => v !== null && v >= required[i]!)).toBe(true);
    // 一人でも外れたら落ちる（ゲートが書けることを固定）
    records[2] = rec({ readable: false, isWallSplitActive: true });
    const bad = aggregateRatios(records);
    expect(bad.stages.every((v, i) => v !== null && v >= required[i]!)).toBe(false);
  });

  it('サンプル 0 の段は null（NaN にしない）', () => {
    const r = aggregateRatios([rec({ readable: true })]);
    expect(r.stages[0]).toBeCloseTo(1);
    expect(r.stages[1]).toBeNull();
    expect(r.stages[2]).toBeNull();
    expect(r.stages[3]).toBeNull();
    expect(Number.isNaN(r.stages[1])).toBe(false);
  });

  it('空の入力なら全段 null、移行も null', () => {
    const r = aggregateRatios([]);
    expect(r.stages).toEqual([null, null, null, null]);
    expect(r.transition).toBeNull();
  });

  it('Y 字移行のフレームは別枠で数える（どの段にも入りつつ移行枠にも入る）', () => {
    const records = [
      rec({ readable: true, isWallSplitActive: true, splitWeight: 0.5 }),
      rec({ readable: false, isWallSplitActive: true, splitWeight: 0.5 }),
    ];
    const r = aggregateRatios(records);
    expect(r.stages[2]).toBeCloseTo(0.5);   // 二人がかりとしても数える
    expect(r.transition).toBeCloseTo(0.5);  // 移行枠としても数える
  });

  it('移行フレームが無ければ transition は null', () => {
    const r = aggregateRatios([rec({ readable: true, splitWeight: 0 })]);
    expect(r.transition).toBeNull();
  });
});

describe('M2 回帰ゲート（tools/face-gate.mjs が使う判定）', () => {
  it('Unity の RequiredRatio を固定する（二人がかりだけ 0.90）', () => {
    expect([...FaceRequiredRatio]).toEqual([0.75, 0.75, 0.90, 0.75]);
  });

  it('基準値は実測（998f6ed、4200 フレーム、Held のみ）より下げない', () => {
    // node tools/face-gate.mjs の実測: 488/545, 170/182, 351/351（振り向きの修正後。前は 311）, 397〜398/526。
    // これを下回る値へ書き換えたら落ちる（基準を緩めるのは「直した」ではなく「見逃した」）。
    const floor = [488 / 545, 170 / 182, 351 / 351, 397 / 526];
    FaceBaseline.forEach((b, i) => {
      expect(b.readable / b.total).toBeGreaterThanOrEqual(floor[i]! - 1e-12);
    });
    expect(FaceBaselineTolerance).toBeLessThanOrEqual(0.005);
  });

  it('基準どおりなら悪化なし。下限 0.90 未達の段は未達として返す（下限を下げて通さない）', () => {
    const j = judgeFaceRatios(FaceBaseline.map((b) => b.readable / b.total));
    expect(j.every((s) => s.notWorse)).toBe(true);
    expect(j.map((s) => s.meetsRequired)).toEqual(
      FaceBaseline.map((b, i) => b.readable / b.total >= FaceRequiredRatio[i]!));
  });

  it('許容幅を超えて下がった段は悪化として落ちる', () => {
    const measured = FaceBaseline.map((b) => b.readable / b.total);
    measured[3] = measured[3]! - 0.006;
    const j = judgeFaceRatios(measured);
    expect(j[3]!.notWorse).toBe(false);
    expect(j[0]!.notWorse && j[1]!.notWorse && j[2]!.notWorse).toBe(true);
  });

  it('1 フレームの揺れは悪化にしない', () => {
    const measured = FaceBaseline.map((b) => b.readable / b.total);
    measured[3] = (FaceBaseline[3]!.readable - 1) / FaceBaseline[3]!.total;
    expect(judgeFaceRatios(measured)[3]!.notWorse).toBe(true);
  });

  it('段の分母が減っても、隠れたコマ数が基準以下なら悪化にしない', () => {
    // 進行の何時を消すと段の総コマ数が変わり、遮蔽が同じでも比率は下がる（拘束・膝 544 → 335）。
    const measured: Array<number | null> = FaceBaseline.map((b) => b.readable / b.total);
    measured[0] = 284 / 335;
    const hidden = FaceBaseline.map((b) => b.hidden ?? 0);
    expect(judgeFaceRatios(measured, undefined, undefined, hidden)[0]!.notWorse).toBe(true);
    hidden[0] += 1;
    expect(judgeFaceRatios(measured, undefined, undefined, hidden)[0]!.notWorse).toBe(false);
  });

  it('サンプル 0 の段（null）は測れていないので悪化扱い', () => {
    const measured: Array<number | null> = FaceBaseline.map((b) => b.readable / b.total);
    measured[2] = null;
    const j = judgeFaceRatios(measured);
    expect(j[2]!.notWorse).toBe(false);
    expect(j[2]!.meetsRequired).toBe(false);
  });
});
