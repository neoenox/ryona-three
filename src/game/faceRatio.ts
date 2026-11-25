/**
 * Unity の WallPinRuntimeTests.cs と同じ定義で、顔の可視率を壁の 4 段へ集計する。
 *
 * Unity の段の判別（WallPinRuntimeTests.cs:1084-1087）:
 *   int phase = IsWallGangActive ? 3
 *     : IsWallSplitActive ? (WallPauseRemaining > 0 ? 1 : 2)
 *     : WallPauseRemaining > 0 ? 1 : 0;
 *
 * 段の名前（同 :1058）: 0 = 拘束・膝 / 1 = 猶予 / 2 = 二人がかり / 3 = 3 人がかり。
 * RequiredRatio は順に [0.75, 0.75, 0.90, 0.75]（0.90 は二人がかり）。
 * 集計は total[phase]++ と good[phase]++ で、ratio = good / total（同 :1143-1149）。
 * フレーム平均・最悪値・連続失敗は Unity と定義が違うので使わない。
 */

/** faceLog の 1 レコード（gameMain.ts が毎フレーム push する形）。 */
export interface FaceRatioRecord {
  /** WallStage。集計には使わない（Unity は 3 つのフラグで段を決める）。 */
  stage?: number;
  readable: boolean;
  isWallGangActive: boolean;
  isWallSplitActive: boolean;
  wallPauseRemaining: number;
  /** 二人目が腕を取る途中の Y 字移行（0.01 < w < 0.99）。 */
  splitWeight: number;
}

/** Unity の names と同じ順。 */
export const FaceStageNames = ['拘束・膝', '猶予', '二人がかり', '3 人がかり'] as const;
export type FaceStage = 0 | 1 | 2 | 3;

/**
 * Unity と同じ式で段を決める。
 * WallStage は見ず、Gang / Split / Pause の組み合わせだけを使う。
 */
export function classifyFaceStage(record: FaceRatioRecord): FaceStage {
  if (record.isWallGangActive) return 3;
  if (record.isWallSplitActive) return record.wallPauseRemaining > 0 ? 1 : 2;
  return record.wallPauseRemaining > 0 ? 1 : 0;
}

/** Y 字移行の別枠。Unity は transitionRatio >= 0.60 を別に判定する。 */
export function isTransition(record: FaceRatioRecord): boolean {
  return record.splitWeight > 0.01 && record.splitWeight < 0.99;
}

export interface FaceRatios {
  /** 4 段の readable 率。サンプルが無い段は null（NaN にしない）。 */
  stages: Array<number | null>;
  /** 移行フレームの readable 率。無ければ null。 */
  transition: number | null;
}

/** 段ごとに readable のフレーム数 / 総フレーム数を数える。 */
export function aggregateRatios(records: readonly FaceRatioRecord[]): FaceRatios {
  const total = [0, 0, 0, 0];
  const good = [0, 0, 0, 0];
  let transitionTotal = 0;
  let transitionGood = 0;

  for (const record of records) {
    const phase = classifyFaceStage(record);
    total[phase]! += 1;
    if (record.readable) good[phase]! += 1;
    if (isTransition(record)) {
      transitionTotal += 1;
      if (record.readable) transitionGood += 1;
    }
  }

  return {
    stages: total.map((n, i) => (n === 0 ? null : good[i]! / n)),
    transition: transitionTotal === 0 ? null : transitionGood / transitionTotal,
  };
}
