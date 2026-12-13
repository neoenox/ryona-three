// 姿勢（PoseValues）が 1 コマで大きく入れ替わるのを検出して、数コマかけて寄せるための小さな道具。
//
// なぜ要るか: 被弾・拘束の段の切れ目・倒れの入りなどで、姿勢の入力値が前のコマと別物に差し替わる。
// 骨を直接ブレンドする仕組み（ProceduralRig.blendFromSnapshot）は IK の後に掛かるので、
// 倒れの入りでは足首が床へ潜るため外してある。入力値の側で寄せれば、IK は毎コマ解き直されるので
// 足は床に残したまま、手足の「飛び」だけを消せる。
import type * as THREE from 'three';
import type { PoseValues } from './poseValues';

/** 1 コマでこれ以上動いたら「飛んだ」とみなす上限（姿勢の入力値）。 */
export const PoseJumpLimits = {
  /** 足の目標位置（m）。 */
  foot: 0.08,
  /** 腰のずれ（m）。 */
  hips: 0.05,
  /** 腕の向き（単位ベクトルの差。0.30 ≒ 17°）。 */
  armDirection: 0.30,
  /** 体幹・頭・手首の角度（度）。 */
  angle: 15,
  /** 足首の角度（度）。 */
  footPitch: 20,
  /** 倒れの傾き（度）。 */
  layAngle: 6,
  /** 0〜1 の量（LegTuck / Grip / HandOffBrace）。 */
  blend: 0.35,
};

const len = (a: THREE.Vector3, b: THREE.Vector3): number =>
  Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);

/**
 * 前のコマの姿勢からの「飛び」を、上限で割った比で返す（1 を超えたら飛んでいる）。
 * 一番大きくはみ出したチャンネルだけを見る。
 */
export function poseJumpRatio(prev: PoseValues, next: PoseValues): number {
  let worst = 0;
  const eat = (v: number) => { if (v > worst) worst = v; };
  eat(len(prev.FootL, next.FootL) / PoseJumpLimits.foot);
  eat(len(prev.FootR, next.FootR) / PoseJumpLimits.foot);
  eat(len(prev.HipsOffset, next.HipsOffset) / PoseJumpLimits.hips);
  eat(len(prev.ArmLUpper, next.ArmLUpper) / PoseJumpLimits.armDirection);
  eat(len(prev.ArmLFore, next.ArmLFore) / PoseJumpLimits.armDirection);
  eat(len(prev.ArmRUpper, next.ArmRUpper) / PoseJumpLimits.armDirection);
  eat(len(prev.ArmRFore, next.ArmRFore) / PoseJumpLimits.armDirection);
  eat(Math.abs(prev.TorsoPitch - next.TorsoPitch) / PoseJumpLimits.angle);
  eat(Math.abs(prev.TorsoRoll - next.TorsoRoll) / PoseJumpLimits.angle);
  eat(Math.abs(prev.TorsoYaw - next.TorsoYaw) / PoseJumpLimits.angle);
  eat(Math.abs(prev.HeadPitch - next.HeadPitch) / PoseJumpLimits.angle);
  eat(Math.abs(prev.HeadYaw - next.HeadYaw) / PoseJumpLimits.angle);
  eat(Math.abs(prev.HeadRoll - next.HeadRoll) / PoseJumpLimits.angle);
  eat(Math.abs(prev.HandRollL - next.HandRollL) / PoseJumpLimits.angle);
  eat(Math.abs(prev.HandRollR - next.HandRollR) / PoseJumpLimits.angle);
  eat(Math.abs(prev.FootPitchL - next.FootPitchL) / PoseJumpLimits.footPitch);
  eat(Math.abs(prev.FootPitchR - next.FootPitchR) / PoseJumpLimits.footPitch);
  eat(Math.abs(prev.LayAngle - next.LayAngle) / PoseJumpLimits.layAngle);
  eat(Math.abs(prev.LaySide - next.LaySide) / PoseJumpLimits.blend);
  eat(Math.abs(prev.LegTuck - next.LegTuck) / PoseJumpLimits.blend);
  eat(Math.abs(prev.Grip - next.Grip) / PoseJumpLimits.blend);
  eat(Math.abs(prev.HandOffBrace - next.HandOffBrace) / PoseJumpLimits.blend);
  return worst;
}

const lerpN = (a: number, b: number, t: number): number => a + (b - a) * t;
const lerpVec = (out: THREE.Vector3, a: THREE.Vector3, b: THREE.Vector3, t: number): void => {
  out.set(lerpN(a.x, b.x, t), lerpN(a.y, b.y, t), lerpN(a.z, b.z, t));
};

/** out = from と to のあいだ（t=0 で from、t=1 で to）。out が to と同じでもよい。 */
export function lerpPoseInto(out: PoseValues, from: PoseValues, to: PoseValues, t: number): PoseValues {
  lerpVec(out.FootL, from.FootL, to.FootL, t);
  lerpVec(out.FootR, from.FootR, to.FootR, t);
  lerpVec(out.HipsOffset, from.HipsOffset, to.HipsOffset, t);
  lerpVec(out.ArmLUpper, from.ArmLUpper, to.ArmLUpper, t);
  lerpVec(out.ArmLFore, from.ArmLFore, to.ArmLFore, t);
  lerpVec(out.ArmRUpper, from.ArmRUpper, to.ArmRUpper, t);
  lerpVec(out.ArmRFore, from.ArmRFore, to.ArmRFore, t);
  out.HandOffBrace = lerpN(from.HandOffBrace, to.HandOffBrace, t);
  out.TorsoPitch = lerpN(from.TorsoPitch, to.TorsoPitch, t);
  out.TorsoRoll = lerpN(from.TorsoRoll, to.TorsoRoll, t);
  out.TorsoYaw = lerpN(from.TorsoYaw, to.TorsoYaw, t);
  out.HeadPitch = lerpN(from.HeadPitch, to.HeadPitch, t);
  out.HeadYaw = lerpN(from.HeadYaw, to.HeadYaw, t);
  out.HeadRoll = lerpN(from.HeadRoll, to.HeadRoll, t);
  out.LayAngle = lerpN(from.LayAngle, to.LayAngle, t);
  out.LaySide = lerpN(from.LaySide, to.LaySide, t);
  out.LegTuck = lerpN(from.LegTuck, to.LegTuck, t);
  out.FootPitchL = lerpN(from.FootPitchL, to.FootPitchL, t);
  out.FootPitchR = lerpN(from.FootPitchR, to.FootPitchR, t);
  out.Grip = lerpN(from.Grip, to.Grip, t);
  out.HandRollL = lerpN(from.HandRollL, to.HandRollL, t);
  out.HandRollR = lerpN(from.HandRollR, to.HandRollR, t);
  return out;
}

/** out へ from を写す（写す先が同じでもよい）。 */
export function copyPoseInto(out: PoseValues, from: PoseValues): PoseValues {
  return lerpPoseInto(out, from, from, 1);
}
