// Feel/PinballDirector.cs の挟み撃ち・締めの定数と判定（純粋関数）。
import { Mathf } from '../unity/math';

/** 挟み撃ちの一発を構えさせる秒数（2 連打目以降の待ち）。 */
export const BlowStartWindowSeconds = 0.6;
/** 命中を待つ上限。 */
export const BlowHitDeadlineSeconds = 1.4;
/** 当たってから折れを見せる秒数。 */
export const BlowFoldSeconds = 0.30;
/** 受け渡し後の待ち。 */
export const HandOffWaitSeconds = 0.75;
/** 締めのために後ろへ戻す待ち。 */
export const RearResetSeconds = 0.9;
/** 締めの構えの windupScale。 */
export const FinishWindupScale = 1.25;
/** 締めの一発が当たるまでの保険。 */
export const FinishHitDeadlineSeconds = 1.6;
/** 締めのあと寄りを保つ秒数。 */
export const FinishHoldSeconds = 1.2;
/** 逃げのノックバック（怯み値 14）。 */
export const EscapeFlinch = 14;
/** 保険のダメージ。 */
export const FinishFallbackDamage = 12;
export const FinishFallbackPartDamage = 26;
export const FinishFallbackHeldBelly = 26;
/** 挟み撃ちの残りの敵を固定する秒数。 */
export const SandwichLockSeconds = 4 * 1.8 + 3;

/** 掴んでいない方が殴る（後ろに掴まれていれば前、前に掴まれていれば後ろ）。 */
export function pickHitter(holderIsRear: boolean, front: unknown, rear: unknown): unknown {
  return holderIsRear ? front : rear;
}

/** 挟み撃ちの受け渡し種類（殴った側へ渡す）。 */
export function sandwichHandOffKind(hitterIsFront: boolean): 'pin' | 'back' {
  return hitterIsFront ? 'pin' : 'back';
}

/** 詰める位置（OpeningStandOff = 1.0m、彼女の横軸）。 */
export function stepInGoal(herX: number, herZ: number, fromX: number, fromY: number, sideHint: number) {
  let side = Math.sign(fromX - herX);
  if (Math.abs(side) < 0.5) side = sideHint;
  return {
    side,
    pos: { x: herX + 1.0 * side, y: fromY, z: herZ },
    yaw: side > 0 ? -Math.PI / 2 : Math.PI / 2,
  };
}

/** 0..1 の SmoothStep（StepIn の位置と向きを同じ係数で補間する）。 */
export function stepInBlend(t: number): number {
  return Mathf.smoothStep(0, 1, Mathf.clamp01(t / 0.25));
}
