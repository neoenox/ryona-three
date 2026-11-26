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

// 構えの腕。Idle と、そこから崩れる Stagger・Walk で共有する。
// 自然な構え: 前の手（左）は胸〜顎の高さで前へ差し出し、後ろの手（右）は顎の横へ引いて肘を脇へ締める。
// 以前は肘を下ろして拳を腰〜腹の前にそろえた形で、両拳がおへその前で寄り、後ろの手のほうが前に出ていた
// （サンドボックスで「何となく不自然」と指摘、2026-11-26）。
// ベクトルは体のローカルで、X は両腕とも +X が彼女の左（右腕で -X にすると外へ開く）。Y が上、Z が前。
export const Stance = {
  ArmLUpper: v3(0.10, -0.78, 0.60),
  ArmLFore: v3(0.12, 0.65, 0.75),
  ArmRUpper: v3(0.08, -0.93, 0.32),
  ArmRFore: v3(0.30, 0.85, 0.40),
  /** 構えの手首のひねり。0 だと掌が外向きで「猫の手」に見える。掌が体の中心を向く角度を、構えの姿勢から実測して決めた値。 */
  HandRollL: 45,
  HandRollR: -48,
  // 構えの「その他の値」。当たりモーションはここから崩す（0 から作るとヒットの瞬間に足がそろって立ち位置が飛ぶ）。
  HipsY: -0.085,
  HipsZ: 0.005,
  // 前傾。3 に浅くすると、半身（+22）と合わせて羽交い締めの腹パンで右肩が可動域を超えた（jointProbe 実測 234°）。
  TorsoPitch: 5,
  // 半身（左肩が前）。移植版では +が左肩を前へ出す向き。以前の −12 は右肩が前になり、左足前の下半身と
  // 上半身が逆向きにねじれていた（肩の前後を実測: 左 z −0.048 / 右 +0.056）。
  TorsoYaw: 22,
  // 半身の分だけ顔を正面（カメラ）へ戻す。
  HeadYaw: -18,
  /**
   * 攻撃の振りかぶりが基準にする半身の角度（移植元 Unity の構えの値）。振りかぶりの深さはこの値を前提に調整されているので、
   * 構えの半身（TorsoYaw）を変えても、振りかぶりきった角度はこの値＋振りかぶり量のまま保つ（足し算にすると深くなりすぎ、
   * 弱攻撃の出だしで背骨のひねりが −73° と可動域を超えた）。
   */
  AttackBaseYaw: -12,
  HeadPitch: 1,
  FootL: v3(-0.05, 0, 0.11),
  FootR: v3(0.05, 0, -0.14),
};

/** 振りほどいた直後に相手を突き放す秒。 */
export const ShoveSeconds = 0.28;
/** 倒れきるまでの秒数。ダウンも死亡も同じ速さで倒す。 */
export const DownFallSeconds = 0.95;
