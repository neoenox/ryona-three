// CharacterAnimator.Hauled.cs の移植。引きずり起こし（GroundHaulUp）で、脇の下を抱えられて持ち上がる姿勢。
// 自分で起き上がる動き（PoseGetUp の曲線）の腕を、敵の前腕に押し上げられて垂れる形へ差し替える。床を押す手も踏ん張る脚も無い。
import * as THREE from 'three';
import { Mathf, lerpV, normalized, slerpV, v3 } from '../unity/math';
import type { CharacterAnimator } from './characterAnimator';
import { PoseValues, mirrorX } from './poseValues';

/** 引きずり起こし（Unity の GroundHaulUp）から姿勢が読むもの。 */
export interface HaulView {
  /** 彼女の姿勢をこの引き起こしが作っているか。 */
  readonly posesHer: boolean;
  /** 引き上げの進み具合（0..1）。 */
  readonly lift: number;
  /** 掴んだ側が彼女の左か。 */
  readonly grabbedLeftSide: boolean;
  /** ぐいっと引かれた瞬間の強さ（0..1）。 */
  readonly yank: number;
  /** 連打のもがき（0..1）。 */
  readonly strugglePulse: number;
}

/** 脇の下を抱えられて立ち上がる。起き上がりの曲線は PoseGetUp に任せる。 */
export function poseHauled(a: CharacterAnimator, haul: HaulView): PoseValues {
  const lift = Mathf.clamp01(haul.lift);
  const side = haul.grabbedLeftSide ? -1 : 1;

  // 寝返り・片膝・立ちの自然な曲線。腕は自分で床を押さず、脱力して垂らす。
  const pose = a.poseGetUp(lift);

  // 背後から両脇へ腕を差し込まれて持ち上がるので、横へ転がらず真っ直ぐ起こされる（自分で起きる曲線の「横に転がって座る」は使わない）。
  pose.LaySide = 0;
  pose.TorsoRoll = 0;

  // 腕は脇の下に入った敵の前腕に押し上げられ、二の腕が横へ開く。前腕は力なく垂れるが、
  // 肘を軽く曲げて手が腿の前（自分の体側）へ寄る（真っ直ぐ下ろすとマネキンに見える。2026-11-28）。
  const limp = Mathf.smoothStep(0, 1, Mathf.inverseLerp(0.0, 0.35, lift));
  const hangLUpper = v3(0.66, -0.70, 0.12);
  const hangLFore = v3(0.06, -0.95, 0.38);
  pose.ArmLUpper = lerpV(a.DownArmLUpper, hangLUpper, limp);
  pose.ArmLFore = lerpV(a.DownArmLFore, hangLFore, limp);
  pose.ArmRUpper = lerpV(a.DownArmRUpper, mirrorX(hangLUpper), limp);
  pose.ArmRFore = lerpV(a.DownArmRFore, mirrorX(hangLFore), limp);
  // 脱力した手は指がゆるく曲がる。開きっぱなし（0.15）だと硬く開いたマネキンの手に見える。
  pose.Grip = 0.55;

  // 引き上げ途中の足元の引きずり遅れと、立ち上がり直前の膝のふらつき。
  const drag = Math.sin(Math.PI * lift) * 0.08;
  pose.FootL.z -= drag;
  pose.FootR.z -= drag * 0.85;

  const wobble = Mathf.smoothStep(0, 1, Mathf.inverseLerp(0.65, 0.90, lift))
    * (1 - Mathf.smoothStep(0, 1, Mathf.inverseLerp(0.90, 1, lift)));
  pose.TorsoRoll += Math.sin(lift * 28) * 3.5 * wobble;
  pose.HipsOffset.y -= 0.025 * wobble;

  // ぐいっと引かれた瞬間は頭が後ろへ残り、立たされても前髪で顔が隠れないよう少し顔を上げつつカメラ側へ傾ける。
  const toCam = a.cameraYawToMe();
  pose.HeadPitch = Mathf.lerp(pose.HeadPitch, 2, lift) - 12 * Mathf.clamp01(haul.yank);
  pose.HeadYaw = Mathf.lerp(pose.HeadYaw, Mathf.clamp(toCam * 0.35, -24, 24), lift);
  pose.HeadRoll = -side * 9 * lift;

  // 連打のもがき揺れ（肩と首を振って抵抗する）。
  const pulse = Mathf.clamp01(haul.strugglePulse);
  if (pulse > 0.001) {
    const twist = Math.sin(a.now * 28) * pulse;
    pose.TorsoYaw += 10 * twist;
    pose.TorsoRoll += 6 * twist;
    pose.HeadYaw -= 8 * twist;
    pose.HipsOffset.y -= 0.02 * pulse;
  }
  return pose;
}

/**
 * うつ伏せの引き起こし中の腕。敵が肩の下へ手を入れて上体を起こし、抱きかかえて立たせる間、両腕は力なく床側〜体の脇へ垂れ下がる。
 * 方向は世界の向き（体を回した後に置く）。
 */
export function proneHauledArmDirections(haul: HaulView, now: number, fwd: THREE.Vector3, left: THREE.Vector3, up: THREE.Vector3) {
  const lift = Mathf.clamp01(haul.lift);
  const dropT = Mathf.smoothStep(0, 1, Mathf.inverseLerp(0.05, 0.55, lift));
  const comb = (f: number, l: number, u: number) => normalized(fwd.clone().multiplyScalar(f).addScaledVector(left, l).addScaledVector(up, u));

  const downUpperL = comb(0.92, 0.22, -0.10);
  const downForeL = comb(0.96, 0.10, -0.04);
  const downUpperR = comb(0.52, -0.62, -0.20);
  const downForeR = comb(0.58, 0.52, -0.26);

  // 正面から脇の下へ腕を差し込まれているので、二の腕は横へ開いて敵の前腕に乗る。
  // 前腕は肘を曲げて体の前へ巻き込み、手が腿の前でぶら下がる（真っ直ぐ下ろすとマネキンに見える。2026-11-28）。
  let hangUpperL = comb(0.12, 0.66, -0.70);
  const hangForeL = comb(0.30, -0.30, -0.90);
  let hangUpperR = comb(0.12, -0.66, -0.70);
  const hangForeR = comb(0.30, 0.30, -0.90);

  const pulse = Mathf.clamp01(haul.strugglePulse);
  if (pulse > 0.001) {
    const flail = Math.sin(now * 28) * pulse;
    hangUpperL = normalized(hangUpperL.addScaledVector(fwd, 0.25 * pulse).addScaledVector(left, 0.20 * flail));
    hangUpperR = normalized(hangUpperR.addScaledVector(fwd, 0.25 * pulse).addScaledVector(left, -0.20 * flail));
  }
  return {
    upperL: slerpV(downUpperL, hangUpperL, dropT), foreL: slerpV(downForeL, hangForeL, dropT),
    upperR: slerpV(downUpperR, hangUpperR, dropT), foreR: slerpV(downForeR, hangForeR, dropT),
  };
}

/** 相手の腕を掴み返さず腕を下ろす（引き起こしから直接入った拘束の間）。 */
export function applyHaulDaze(pose: PoseValues): void {
  pose.ArmLUpper = lerpV(pose.ArmLUpper, v3(0.18, -0.96, 0.04), 0.85);
  // 前腕は肘を曲げて体の前へ（手が腿の前に来る）。真っ直ぐ下ろすと棒のように見える。
  pose.ArmLFore = lerpV(pose.ArmLFore, v3(0.04, -0.82, 0.56), 0.85);
  pose.ArmRUpper = lerpV(pose.ArmRUpper, v3(-0.18, -0.96, 0.04), 0.85);
  pose.ArmRFore = lerpV(pose.ArmRFore, v3(-0.04, -0.82, 0.56), 0.85);
  pose.TorsoPitch = Mathf.lerp(pose.TorsoPitch, 12, 0.6);
  pose.HeadPitch = Mathf.lerp(pose.HeadPitch, 14, 0.6);
}

/** 2 つの姿勢を混ぜる（LerpPose）。t ≤ 0 なら a、t ≥ 1 なら b をそのまま返す。 */
export function lerpPose(a: PoseValues, b: PoseValues, t: number): PoseValues {
  if (t <= 0) return a;
  if (t >= 1) return b;
  const L = Mathf.lerp;
  return {
    FootL: lerpV(a.FootL, b.FootL, t), FootR: lerpV(a.FootR, b.FootR, t), HipsOffset: lerpV(a.HipsOffset, b.HipsOffset, t),
    ArmLUpper: lerpV(a.ArmLUpper, b.ArmLUpper, t), ArmLFore: lerpV(a.ArmLFore, b.ArmLFore, t),
    ArmRUpper: lerpV(a.ArmRUpper, b.ArmRUpper, t), ArmRFore: lerpV(a.ArmRFore, b.ArmRFore, t),
    HandOffBrace: L(a.HandOffBrace, b.HandOffBrace, t),
    TorsoPitch: L(a.TorsoPitch, b.TorsoPitch, t), TorsoRoll: L(a.TorsoRoll, b.TorsoRoll, t), TorsoYaw: L(a.TorsoYaw, b.TorsoYaw, t),
    HeadPitch: L(a.HeadPitch, b.HeadPitch, t), HeadYaw: L(a.HeadYaw, b.HeadYaw, t), HeadRoll: L(a.HeadRoll, b.HeadRoll, t),
    LayAngle: L(a.LayAngle, b.LayAngle, t), LaySide: L(a.LaySide, b.LaySide, t), LegTuck: L(a.LegTuck, b.LegTuck, t),
    FootPitchL: L(a.FootPitchL, b.FootPitchL, t), FootPitchR: L(a.FootPitchR, b.FootPitchR, t),
    Grip: L(a.Grip, b.Grip, t), HandRollL: L(a.HandRollL, b.HandRollL, t), HandRollR: L(a.HandRollR, b.HandRollR, t),
  };
}
