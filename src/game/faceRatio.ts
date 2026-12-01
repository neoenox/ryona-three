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

// ------------------------------------------------------------------ 回帰ゲート（M2）

/** Unity の RequiredRatio（WallPinRuntimeTests の段階別下限）。順に 拘束・膝 / 猶予 / 二人がかり / 3 人がかり。 */
export const FaceRequiredRatio = [0.75, 0.75, 0.90, 0.75] as const;

/** 段ごとの実測（readable / total）。hidden は顔が隠れていたコマ数（total - readable のうち向き以外）。 */
export interface FaceStageCount { readable: number; total: number; hidden?: number }

/**
 * 回帰の基準（?game&walladapter&titleshot=skip、1/60 秒 × 4200 フレーム、Held = stage 8 のみ）。
 * 出した手順: `node tools/face-gate.mjs`（HEAD 998f6ed で 2 回、2 回とも 488 / 170 / 311 / 398）。
 * 読み込みを待たずに進める Verify/qa/measure-phases-v2.mjs では、3 人がかりが 398 / 397 に 1 フレーム揺れた
 * （3 回中 2 回が 397）ので、小さい方を基準にする。
 * 下げてよいのは実測があるときだけ。下げるのは「直した」ではなく「見逃した」。
 */
export const FaceBaseline: readonly FaceStageCount[] = [
  // hidden は 2026-11-30 の実測（HEAD 40377b6 で変更前後を各 1 回）。段の総コマ数は進行の尺で変わるので、
  // 総数が減った段は比率でなく hidden のコマ数で比べる（judgeFaceRatios の第 4 引数）。
  // 拘束・膝は最終膝で二体目の候補を捨てなくなったぶん、到着待ちの 209 コマ（全部 readable）が消えて 544 → 335 になった。hidden は 51 で不変。
  { readable: 488, total: 545, hidden: 51 },
  { readable: 170, total: 182, hidden: 12 },
  { readable: 351, total: 351, hidden: 0 }, // 311 → 351: gameMain.ts の wallEntrantPosition を Unity 空間へ揃えた（振り向きの左右の取り違え）
  { readable: 397, total: 526, hidden: 40 },
];

/** 乱数の揺れとして許す幅（readable 率）。3 人がかりの 1 フレーム（1/526 ≈ 0.0019）の 2 倍強。 */
export const FaceBaselineTolerance = 0.005;

export interface FaceStageJudgement {
  stage: FaceStage;
  ratio: number | null;
  required: number;
  baseline: number;
  /** 基準から許容幅を超えて下がっていない。 */
  notWorse: boolean;
  /** Unity の下限に達している。 */
  meetsRequired: boolean;
}

/**
 * 実測を、基準値（悪化の検出）と Unity の下限（未達の表示）の両方で判定する。
 * 悪化は失敗、下限の未達は「未達」として返すだけ（下限を下げて通さない）。
 * サンプル 0 の段は、測れていないので悪化扱いにする。
 */
export function judgeFaceRatios(measured: ReadonlyArray<number | null>,
  baseline: readonly FaceStageCount[] = FaceBaseline,
  tolerance = FaceBaselineTolerance,
  measuredHidden?: ReadonlyArray<number | null>): FaceStageJudgement[] {
  return ([0, 1, 2, 3] as const).map((stage) => {
    const ratio = measured[stage] ?? null;
    const base = baseline[stage]!;
    const baseRatio = base.readable / base.total;
    const required = FaceRequiredRatio[stage];
    // 段の総コマ数は進行の尺で変わる（待ちを消すと分母が減り、遮蔽が同じでも比率は下がる）。
    // 隠れたコマ数が基準以下なら、画は悪くなっていないので悪化にしない。比率の比較は隠れコマ数が増えたときだけ使う。
    const hidden = measuredHidden?.[stage] ?? null;
    const hiddenOk = hidden !== null && base.hidden !== undefined && hidden <= base.hidden;
    return {
      stage, ratio, required, baseline: baseRatio,
      notWorse: ratio !== null && (ratio >= baseRatio - tolerance || hiddenOk),
      meetsRequired: ratio !== null && ratio >= required,
    };
  });
}
