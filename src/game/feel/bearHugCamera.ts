// AI/BearHugPose.cs（LateUpdate のカメラ部分）の移植。
//
// Unity はベアハッグ中、こちらへ張り出してくる敵の体が彼女の顔を隠すので、
// **二人の上体と、背中へ回した腕が入る高さへ寄る**。C# のまま:
//
//   float sign = player.forward.x >= 0f ? 1f : -1f;
//   float close = Mathf.Clamp01(hold.SqueezePulse);            // 締め付けるほど近づける
//   _camera.HoldFocus(
//       Mathf.Lerp(0.25f, 0.21f, close),                        // 距離の倍率
//       Mathf.Lerp(0.30f, 0.36f, close),                        // 注視点の高さ（m）
//       player.position.x + sign * 0.16f,                       // 画面の中心 X
//       0.5f, 3f, -24f * sign);                                 // 保つ秒・見下ろし +3°・ヨー ∓24°
//
// ThirdPersonCamera 側の BearHugDistanceScale（1.32）は「引く」係数なので、上の寄りと掛かって
// 実距離は 5.2 × 0.25 × 1.32 = 1.716m、注視点の高さは 0.86 + 0.30 = 1.16m になる。Unity と同じ。
// この寄りが無いと 5.2 × 1.32 = 6.864m（4.0 倍遠い）で、二人は画面の高さの 2 割ほどにしか写らない。
// なお、高い敵（1.85m）だと頭が画角の上端に掛かるので、その分だけ ThirdPersonCamera が引く
// （thirdPersonCamera.ts の setHeadroomTop / distanceToFitTop）。
import { Mathf } from '../../unity/math';

/** Unity の BearHugPose.HoldFocus の引数。 */
export interface BearHugFocus {
  /** 距離に掛ける倍率（1 未満で寄る）。 */
  distanceScale: number;
  /** 注視点の上下（m）。 */
  pivotMeters: number;
  /** 画面の中心に置く X。 */
  x: number;
  /** 呼ぶのをやめてから戻るまでの秒数。 */
  seconds: number;
  /** 見下ろし角の追い（度）。 */
  pitchOffset: number;
  /** ヨーの追い（度）。 */
  yawOffset: number;
}

/**
 * ベアハッグの寄りの値。`herX` は彼女の X、`herForwardX` は彼女の向きの X 成分、
 * `squeezePulse` は締め付けの強さ（0..1、拘束が持つ `squeezePulse`）。
 */
export function bearHugFocus(herX: number, herForwardX: number, squeezePulse: number): BearHugFocus {
  const sign = herForwardX >= 0 ? 1 : -1;
  const close = Mathf.clamp01(squeezePulse);
  return {
    distanceScale: Mathf.lerp(0.25, 0.21, close),
    pivotMeters: Mathf.lerp(0.30, 0.36, close),
    // 彼女の正面（抱えている側）へ 0.16m ずらすと、敵の体が画の端へ逃げて彼女の顔が空く。
    x: herX + sign * 0.16,
    seconds: 0.5,
    pitchOffset: 3,
    yawOffset: -24 * sign,
  };
}

/** 毎フレーム保つ口（ThirdPersonCamera.holdFocus）。 */
export interface BearHugCameraRig {
  holdFocus(distanceScale: number, pivotMeters: number, x: number, seconds: number, pitchOffset?: number, yawOffset?: number): void;
}

/** ベアハッグの寄りを 1 フレームぶん保つ。呼ぶのをやめると 0.5 秒かけて戻る。 */
export function driveBearHugCamera(rig: BearHugCameraRig, herX: number, herForwardX: number, squeezePulse: number): void {
  const f = bearHugFocus(herX, herForwardX, squeezePulse);
  rig.holdFocus(f.distanceScale, f.pivotMeters, f.x, f.seconds, f.pitchOffset, f.yawOffset);
}
