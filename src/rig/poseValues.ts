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

// 構えの腕。Idle と、そこから崩れる Stagger で共有する。拳を顔の前に上げるファイティングポーズではなく、
// 肘を軽く曲げて腕を下ろしただけの、力の抜けた構え（拳は腰〜腹の高さ）。
export const Stance = {
  ArmLUpper: v3(0.18, -0.90, 0.26),
  ArmLFore: v3(0.00, -0.10, 0.99),
  ArmRUpper: v3(-0.18, -0.92, 0.18),
  ArmRFore: v3(0.00, -0.05, 0.99),
  /** 構えの手首のひねり。0 だと掌が外向きで「猫の手」に見える。掌が体の中心を向く角度を、構えの姿勢から実測して決めた値。 */
  HandRollL: 45,
  HandRollR: -48,
  // 構えの「その他の値」。当たりモーションはここから崩す（0 から作るとヒットの瞬間に足がそろって立ち位置が飛ぶ）。
  HipsY: -0.085,
  HipsZ: 0.005,
  TorsoPitch: 5,
  TorsoYaw: -12,
  HeadYaw: 10,
  HeadPitch: 1,
  FootL: v3(-0.05, 0, 0.11),
  FootR: v3(0.05, 0, -0.14),
};

/** 振りほどいた直後に相手を突き放す秒。 */
export const ShoveSeconds = 0.28;
/** 倒れきるまでの秒数。ダウンも死亡も同じ速さで倒す。 */
export const DownFallSeconds = 0.95;
