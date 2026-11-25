// Feel/PinballDirector.cs の FrameCamera（挟み撃ちのカメラ）の移植と、構図の保険。
//
// Unity（PinballDirector.cs:622-628）:
//
//   void FrameCamera() {
//       float mid = (_front.transform.position.x + _rear.transform.position.x) * 0.5f;
//       _camera.HoldFocus(0.46f, 0f, mid, 0.3f);
//   }
//
// 値をそのまま写すと、カメラの距離は 5.2 × 0.46 = 2.392m、注視点はベルトの高さ（0.86m）で、
// 画面の中心は前後の敵の中間になる。Unity は後ろの敵が彼女の 0.34m 後ろに居るので、
// mid は彼女から 0.33m しか離れず、彼女は画のほぼ中央に写る。
//
// スパイクでは後ろの敵が彼女から 1.4m → 2.8m と離れることがあり（AI 側の別件）、
// そのまま mid を映すと彼女が画の幅の 0.90 まで寄って顔が枠に触れる（実測）。
// そこで「彼女から離してよい上限」を掛ける。上限の内側では Unity の式そのまま。
import { Mathf } from '../../unity/math';

/** 前後の敵の中間を映す寄り（Unity の 0.46 / 注視点 0 / 0.3 秒）。 */
export const PinballShotDistanceScale = 0.46;
export const PinballShotPivot = 0;
export const PinballShotSeconds = 0.3;

/** 締めのあと、倒れる彼女を寄りで見せる（Unity の FinishHoldSeconds 1.2 秒のあいだ 0.55）。 */
export const PinballFinishDistanceScale = 0.55;
export const PinballFinishHoldSeconds = 1.2;

/**
 * 画面の中心を彼女から離してよい上限（m）。
 *
 * 挟み撃ちの画は距離 2.392m・縦の画角 40°・16:9 なので、画面の横の半分は
 * 2.392 × tan(20°) × 16/9 = 1.546m。上限 0.6m はその 0.39 で、彼女の体の幅（±0.15m）を足しても
 * 画の幅の 0.5 ± 0.24 に収まる（顔が枠に触れない）。Unity の正常時（mid が彼女から 0.33m）は掛からない。
 */
export const PinballFocusMaxOffsetFromHer = 0.6;

/** 挟み撃ちの画面の中心 X。Unity の mid を、彼女から離れすぎない範囲に限る。 */
export function pinballFocusX(frontX: number, rearX: number, herX: number): number {
  const mid = (frontX + rearX) * 0.5;
  return Mathf.clamp(mid, herX - PinballFocusMaxOffsetFromHer, herX + PinballFocusMaxOffsetFromHer);
}
