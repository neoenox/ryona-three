// CharacterAnimator.Pose.cs の PoseValues と、構えの定数（CharacterAnimator.HeldPunch.cs / CharacterAnimator.cs）。
// 値はすべて Unity 空間（キャラクターのローカル）。腕の向きは (開き, 高さ, 前後)（x は必ず「外へ」の大きさ）。
import * as THREE from 'three';
import { v3 } from '../unity/math';

/** 1 フレームぶんの姿勢。状態ごとのメソッドが 1 つ返し、applyPoseToRig がリグへ流し込む。 */
export interface PoseValues {
  FootL: THREE.Vector3;
  FootR: THREE.Vector3;
  HipsOffset: THREE.Vector3;
  ArmLUpper: THREE.Vector3;
  ArmLFore: THREE.Vector3;
  ArmRUpper: THREE.Vector3;
  ArmRFore: THREE.Vector3;
  HandOffBrace: number;
  TorsoPitch: number;
  TorsoRoll: number;
  TorsoYaw: number;
  HeadPitch: number;
  HeadYaw: number;
  HeadRoll: number;
  LayAngle: number;
  LaySide: number;
  LegTuck: number;
  FootPitchL: number;
  FootPitchR: number;
  Grip: number;
  HandRollL: number;
  HandRollR: number;
}

/** 0 初期化した PoseValues（C# の default(PoseValues)）。 */
export const zeroPose = (): PoseValues => ({
  FootL: v3(), FootR: v3(), HipsOffset: v3(),
  ArmLUpper: v3(), ArmLFore: v3(), ArmRUpper: v3(), ArmRFore: v3(),
  HandOffBrace: 0, TorsoPitch: 0, TorsoRoll: 0, TorsoYaw: 0, HeadPitch: 0, HeadYaw: 0, HeadRoll: 0,
  LayAngle: 0, LaySide: 0, LegTuck: 0, FootPitchL: 0, FootPitchR: 0, Grip: 0, HandRollL: 0, HandRollR: 0,
});

/** 腕のベクトルは X が左右なので、反転は X の符号だけ落とせばよい。 */
export const mirrorX = (v: THREE.Vector3) => v3(-v.x, v.y, v.z);

export const ArmIdleUpper = v3(0.30, -1, 0.02);
export const ArmIdleFore = v3(0.10, -1, 0.30);

// 構え。Idle と、そこから崩れる Stagger・GetUp などで共有する。
// 自然な構え: 前の手は胸〜顎の高さで前へ差し出し、後ろの手は顎の横へ引いて肘を脇へ締める。足・手・肩の前後をそろえた半身。
// 右足・右手・右肩が前（サウスポー）。ゲームのカメラは彼女の横から撮るので、左を前にすると背中がカメラへ向いて
// 体が見えなくなった（サンドボックスで「逆向きがいい」と指定、2026-11-26）。
// 以前（移植元）は拳を腰〜腹の前にそろえ、左足前なのに右肩が前へねじれていた。
// 腕のベクトルは体のローカルで、X は両腕とも +X が彼女の左（右腕で -X にすると外へ開く）。Y が上、Z が前。
export const Stance = {
  // 後ろの手（左）: 肘を下げて脇に隙間を作る。
  // 2026-11-26: 腕を外へ開くと拳が T ポーズ側へ寄ってテスト（T ポーズから 0.3m）が落ちた。
  // 上腕の Y を下げて肘を下ろし、前腕の Z を増やして拳を体の前に戻す方式にした。
  ArmLUpper: v3(0.34, -0.92, 0.20),
  ArmLFore: v3(-0.34, 0.92, 0.50),
  // 前の手（右）: 同じく肘を外へ出し、拳は胸の高さで前へ。
  ArmRUpper: v3(-0.32, -0.82, 0.48),
  ArmRFore: v3(-0.10, 0.74, 0.82),
  /** 構えの手首のひねり。0 だと掌が外向きで「猫の手」に見える。掌が体の中心を向く角度（左右を入れ替えた値）。 */
  HandRollL: 48,
  HandRollR: -45,
  // 構えの「その他の値」。当たりモーションはここから崩す（0 から作るとヒットの瞬間に足がそろって立ち位置が飛ぶ）。
  HipsY: -0.085,
  HipsZ: 0.005,
  // 前傾。3 に浅くすると、半身と合わせて羽交い締めの腹パンで肩が可動域を超えた（jointProbe 実測 234°）。
  TorsoPitch: 5,
  // 半身（右肩が前）。移植版では − が右肩を前へ出す向き。
  TorsoYaw: -22,
  // 半身の分だけ顔を正面（カメラ）へ戻す。
  HeadYaw: 18,
  /**
   * 攻撃の振りかぶりが基準にする半身の角度（移植元 Unity の構えの値）。振りかぶりの深さはこの値を前提に調整されているので、
   * 構えの半身（TorsoYaw）を変えても、振りかぶりきった角度はこの値＋振りかぶり量のまま保つ（足し算にすると深くなりすぎ、
   * 弱攻撃の出だしで背骨のひねりが −73° と可動域を超えた）。
   */
  AttackBaseYaw: -12,
  HeadPitch: 1,
  // 右足が半歩前、左足が後ろ。
  FootL: v3(-0.05, 0, -0.14),
  FootR: v3(0.05, 0, 0.11),
};

/** 振りほどいた直後に相手を突き放す秒。 */
export const ShoveSeconds = 0.28;
/** 倒れきるまでの秒数。ダウンも死亡も同じ速さで倒す。 */
export const DownFallSeconds = 0.95;
