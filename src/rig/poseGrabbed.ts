// CharacterAnimator.PoseGrabbed.cs の移植。拘束（後ろ = 羽交い締め / 正面 = 押さえつけ / ベアハッグ / 足取り / 壁）の姿勢。
// 腕のポーズ値は (開き, 高さ, 前後)。C# の構造体コピーは、ここでは v3() で別々に作って表す（同じ参照を共有すると片方の加算がもう片方へ移る）。
import * as THREE from 'three';
import { GrappleKind } from '../core';
import { WallStage } from '../game/grappleSession';
import { ShoveLandingFraction } from '../game/playerGrapple';
import { Mathf, lerpV, v3 } from '../unity/math';
import type { GrappleView } from './characterAnimator';
import type { HeldPunchState } from './heldPunch';
import { PoseValues, Stance } from './poseValues';

const DEG = 180 / Math.PI;
const sgn = (x: number) => (x >= 0 ? 1 : -1);

export { ShoveLandingFraction };

/** 姿勢が読むアニメータ側の口。 */
export interface GrabbedHost {
  readonly grapple: GrappleView | null;
  readonly stateTime: number;
  /** Time.time */
  readonly now: number;
  readonly held: HeldPunchState;
  /** 引き起こし直後の短い Dazed 期間だけ true。 */
  readonly haulHandoffActive: boolean;
  /** もがきの脈（0〜1）をプレビューで直接入れる。0 未満で無効。 */
  readonly strugglePulseOverride: number;
  poseDefaults(): PoseValues;
  cameraYawToMe(limit?: number): number;
  applyWallBrace(pose: PoseValues, weight: number): void;
  /** ワールドの向きを彼女のローカルへ。 */
  localDirection(world: THREE.Vector3): THREE.Vector3;
  localPoint(world: THREE.Vector3): THREE.Vector3;
  /** 彼女の位置（Unity 空間）。 */
  readonly position: THREE.Vector3;
  readonly deltaTime: number;
}

const addStanceFeet = (pose: PoseValues) => {
  pose.FootL.add(Stance.FootL);
  pose.FootR.add(Stance.FootR);
};

/** 後ろ・正面から逃げようと引くとき、ゆっくり力を込め、腕に止められて戻されてから反対側でもう一度引く。 */
export function applyFrontEscapePose(pose: PoseValues, waiting: number, pulse: number, heldSeconds: number): void {
  if (waiting <= 0) return;
  const time = heldSeconds;
  const firstPull = Mathf.smoothStep(0, 1, Mathf.inverseLerp(0.18, 0.82, time))
    * (1 - Mathf.smoothStep(0, 1, Mathf.inverseLerp(1.00, 1.32, time)));
  const secondPull = Mathf.smoothStep(0, 1, Mathf.inverseLerp(1.32, 2.02, time))
    * (1 - Mathf.smoothStep(0, 1, Mathf.inverseLerp(2.23, 2.60, time)));
  const effort = waiting * (0.65 + 0.35 * pulse);
  const retreat = (firstPull + secondPull) * effort;
  const twist = (firstPull - secondPull) * effort;
  pose.HipsOffset.z -= 0.085 * retreat;
  pose.HipsOffset.y -= 0.035 * retreat;
  pose.HipsOffset.x += 0.035 * twist;
  pose.TorsoPitch -= 16 * retreat;
  pose.TorsoYaw = pose.TorsoYaw * (1 - waiting) + 13 * twist;
  pose.TorsoRoll -= 8 * twist;
  pose.HeadYaw = pose.HeadYaw * (1 - waiting) - 11 * twist;
  pose.HeadPitch += 6 * retreat;
  pose.ArmLUpper.x += 0.23 * firstPull * effort;
  pose.ArmRUpper.x += 0.23 * secondPull * effort;
  pose.FootPitchL *= 1 - waiting;
  pose.FootPitchR *= 1 - waiting;
}

/** 引き起こしから直接入った拘束。腕を下ろしたまま固定する（通常の拘束ポーズは「相手の腕を掴み返す」ので、髪から離した手がまた頭へ行く）。 */
export function poseGrabbedDazed(host: GrabbedHost): PoseValues {
  const pose = host.poseDefaults();
  addStanceFeet(pose);
  // 腕は体の後ろへ。下ろすだけだと相手の腕を掴み返す形と区別しづらい。
  pose.ArmLUpper = v3(0.30, -0.55, -0.55);
  pose.ArmLFore = v3(0.15, -0.35, -0.85);
  pose.ArmRUpper = v3(-0.30, -0.55, -0.55);
  pose.ArmRFore = v3(-0.15, -0.35, -0.85);
  pose.TorsoPitch = 8;
  pose.HeadPitch = 2;
  pose.HeadRoll = 7;
  pose.Grip = 0.3;
  return pose;
}

export function poseGrabbed(host: GrabbedHost): PoseValues {
  const G = host.grapple;
  // 引き起こし直後は腕を下ろした Dazed を保つが、腹パン/顔パンが入ったら
  // ダメージ姿勢を優先する（Dazed が毎フレーム上書きすると無反応に見える）。
  if (host.haulHandoffActive && !host.held.IsHeldBellyPunch && !host.held.IsHeldFacePunch) return poseGrabbedDazed(host);

  const pose = host.poseDefaults();
  if (G && G.isHandingOff) return poseHandOff(host, G, pose);

  const stateTime = host.stateTime;
  const time = host.now;

  // 相手に掴まれ、引かれている。上体は反り、両手で相手の腕を掴もうとする。
  // もがくたびに肘が開き、掴もうとする手が跳ねる（レバガチャの手応えを体で返す）。
  const pull = 1 - Math.exp(-stateTime * 10);
  let pulse = host.strugglePulseOverride >= 0 ? host.strugglePulseOverride : (G?.strugglePulse ?? 0);
  const frontWait = G?.frontEscapePoseWeight ?? 0;
  if (frontWait > 0) pulse = Mathf.lerp(pulse, G?.frontEscapeEffort ?? 0, frontWait);
  // 細かく震えるのではなく、「逃げようと体を引く → 掴まれて止められる → 戻される」をゆっくり繰り返す。
  // 連打すると、引く力が強くなって、止められる衝撃も大きくなる。
  const cycle = Mathf.repeat(stateTime * 0.9, 1);
  const ramp = cycle < 0.62
    ? Mathf.smoothStep(0, 1, cycle / 0.62) // じわじわ引く
    : 1 - Mathf.smoothStep(0, 1, (cycle - 0.62) / 0.12); // 止められて引き戻される
  let strain = Mathf.clamp01(ramp * 0.6 + pulse * 0.55) * pull;
  strain *= 1 - 0.8 * frontWait;

  if (G && G.isWallTransition) return poseWallTransition(host, G, pose);

  const heldSeconds = G?.heldSeconds ?? 0;

  // 足取り。後ろから左の足首を掴まれて引かれ、前へつんのめる。掴まれた足（左）は後ろへ持ち上がり、軸足（右）で踏ん張る。
  if (G && G.kind === GrappleKind.AnkleGrab) {
    pose.HipsOffset.y = Stance.HipsY - 0.05 * pull - 0.03 * strain;
    pose.HipsOffset.z = Stance.HipsZ + 0.05 * pull;

    const camSide = host.cameraYawToMe() >= 0 ? 1 : -1;
    pose.TorsoPitch = 18 * pull + 10 * strain;
    pose.TorsoYaw = camSide * 16 * pull + Math.sin(time * 3.1) * 3;
    pose.TorsoRoll = 0;

    // 後ろから足首を引かれ、カメラ側の肩越しに怯えて振り返る（うつむくと表情が隠れる）。
    pose.HeadPitch = -14 * pull;
    pose.HeadYaw = camSide * 34 * pull + Math.sin(time * 4.6) * 4;
    pose.HeadRoll = camSide * 8 * pull;

    const reachUpper = v3(0.50, -0.20, 0.55);
    const reachFore = v3(-0.15, 0.25, 0.80);
    const flail = 0.16 * pulse + 0.10 * strain;
    pose.ArmLUpper = reachUpper.clone().add(v3(0.20 * flail, flail, 0));
    pose.ArmRUpper = reachUpper.clone().add(v3(0.20 * flail, flail * 0.8, 0));
    pose.ArmLFore = reachFore.clone().add(v3(0, flail * 1.2, 0));
    pose.ArmRFore = reachFore.clone().add(v3(0, flail, 0));

    pose.HandRollL = Stance.HandRollL;
    pose.HandRollR = Stance.HandRollR;
    pose.Grip = 0.3;

    addStanceFeet(pose);
    pose.FootL.add(v3(0, 0.22 * pull, -0.36 * pull));
    pose.FootPitchL = -24 * pull;
    pose.FootPitchR = 12 * pull;
    const hv = host.held;
    if (hv.HeldBellyPunchFold > 0 || hv.HeldFacePunchImpulse > 0) {
      pose.TorsoPitch += 16 * hv.HeldBellyPunchFold;
      pose.HeadPitch -= 12 * hv.HeldBellyPunchFold;
      pose.HeadYaw += camSide * 32 * hv.HeldFacePunchImpulse;
    }
    return pose;
  }

  if (G && G.kind === GrappleKind.Back) return poseBack(host, G, pose, pull, strain, pulse);

  // ベアハッグ（BearHug）。正面から胴を抱え込まれ、両腕を体側に封じられる。
  if (G && G.kind === GrappleKind.BearHug) {
    // 抱え上げ（LiftPulse）と締め付けの脈（SqueezePulse）。締め付けは一定の脈で「ぎゅっ」と来るようにし、単発の衝撃だけにしない。
    const hugLift = G.liftPulse ?? 0;
    const squeeze = G.squeezePulse ?? 0;
    const yank = G.pullPulse ?? 0;
    const tight = 0.5 + 0.5 * Math.sin(time * 5.0);
    const crush = squeeze * (0.65 + 0.35 * tight);

    // 相手の胸に引き寄せられ、腰ごと浮く。足は床を離れてぶら下がる。
    pose.HipsOffset.y = Stance.HipsY - 0.10 * pull + 0.13 * hugLift + 0.02 * crush;
    pose.HipsOffset.z = Stance.HipsZ + 0.03 * pull + 0.01 * crush + 0.045 * yank;
    pose.HipsOffset.x = Math.sin(time * 2.7) * 0.015 * hugLift;

    // 引き寄せ: 上体だけ先に持っていかれ、頭は一瞬残ってから付いてくる。
    pose.TorsoPitch = -8 * pull + 4 * strain + 2 * crush + 12 * yank;
    pose.TorsoYaw = Math.sin(time * 2.4) * 3;
    pose.TorsoRoll = Math.sin(time * 2.1) * 1.5 * hugLift - 2.5 * yank;

    pose.HeadPitch = -14 * pull - 5 * crush - 11 * yank;
    pose.HeadYaw = Math.sin(time * 3.2) * 5;
    pose.HeadRoll = 0;

    // 手を開いて胴の前へ構える。実際の接触位置は BearHugPose が合わせる。
    pose.ArmLUpper = v3(0.46, -0.82, 0.34);
    pose.ArmRUpper = v3(0.46, -0.82, 0.34);
    pose.ArmLFore = v3(-0.10, 0.30, 0.95);
    pose.ArmRFore = v3(-0.10, 0.30, 0.95);

    // 締め付けに合わせて胸を起こし、両腕で押し返す。苦痛で頭が反り小さく揺れる。
    pose.TorsoPitch -= 5 * strain + 8 * crush;
    pose.HeadPitch -= 4 * strain + 12 * crush;
    pose.HeadYaw -= Math.sin(time * 24) * 7 * pulse;
    pose.HeadRoll += Math.sin(time * 6.5) * 8 * crush;
    pose.HipsOffset.z -= 0.03 * strain;

    pose.HandRollL = Stance.HandRollL;
    pose.HandRollR = Stance.HandRollR;
    pose.Grip = 0.12;

    // 抱え上げられている間は両足が浮く。つま先は下へ垂れる（左右を少しずらして吊られ感を出す）。引き寄せでは足が床に残ろうとして、体より後ろへ遅れる。
    const drag = v3(0, 0.01, -0.06).multiplyScalar(yank);
    pose.FootL.add(Stance.FootL).add(drag).add(v3(0, 0.12 * hugLift, -0.04 * hugLift));
    pose.FootR.add(Stance.FootR).add(drag).add(v3(0, 0.09 * hugLift, -0.02 * hugLift));
    pose.FootPitchL = 22 * pull + 34 * hugLift + 12 * yank;
    pose.FootPitchR = 22 * pull + 32 * hugLift + 12 * yank;
    applyFrontEscapePose(pose, frontWait, pulse, heldSeconds);
    const hv = host.held;
    if (hv.HeldFacePunchImpulse > 0 || hv.HeldBellyPunchFold > 0) {
      pose.HeadYaw += (host.cameraYawToMe() >= 0 ? 1 : -1) * 34 * hv.HeldFacePunchImpulse;
      pose.HeadPitch -= 14 * Math.max(hv.HeldFacePunchImpulse, hv.HeldBellyPunchFold);
    }
    return pose;
  }

  return posePin(host, G, pose, pull, strain, pulse, frontWait, heldSeconds);
}

/** 押された間は腕が自由。受け止められたら膝を折り、両腕で釣り合いを取る。 */
function poseHandOff(host: GrabbedHost, G: GrappleView, pose: PoseValues): PoseValues {
  const catching = G.captorCatch;
  const caught = !!catching && catching.isCatching;
  const impact = caught ? catching!.catchImpact : 0;
  const push = G.pushPulse;
  const localPush = host.localDirection(G.pushDirection ?? v3());
  pose.HipsOffset.y = Stance.HipsY - (caught ? 0.08 : 0.035 + 0.07 * push);
  pose.HipsOffset.z = Stance.HipsZ + 0.05 * push * localPush.z;
  pose.TorsoPitch = caught ? -6 : 4 + 33 * push * localPush.z;
  pose.TorsoRoll = -18 * push * localPush.x;
  pose.HeadPitch = caught ? 6 : -4 - 15 * push * localPush.z;
  pose.HipsOffset.addScaledVector(localPush, -(0.045 * impact));
  pose.HipsOffset.y -= 0.035 * impact;
  pose.TorsoPitch -= 9 * impact * localPush.z;
  pose.TorsoRoll += 15 * impact * localPush.x;
  pose.ArmLUpper = v3(0.58, -0.80, 0.10 - 0.63 * push * localPush.z);
  pose.ArmRUpper = v3(0.58, -0.80, 0.10 - 0.63 * push * localPush.z);
  pose.ArmLFore = v3(0.10, -0.30 - 0.22 * push, 0.94 - 0.45 * push);
  pose.ArmRFore = v3(0.10, -0.30 - 0.22 * push, 0.94 - 0.45 * push);
  addStanceFeet(pose);

  const blend = G.recoveryPoseWeight ?? 0;
  if (blend > 0) {
    const step = G.recoveryStep ?? 0;
    const momentum = Mathf.inverseLerp(1.15, 0, step) * blend;
    const rush = Mathf.inverseLerp(0.85, 1.65, step) * (caught ? impact : 1);
    pose.HandOffBrace = caught
      ? (1 - (G.handOffTurn ?? 0)) * blend
      : Mathf.smoothStep(0, 1, Mathf.inverseLerp(1.05, 1.75, step));
    pose.Grip *= 1 - pose.HandOffBrace;
    const flight = Math.sin(Math.PI * Mathf.clamp01(step));
    const swing = Mathf.inverseLerp(1.02, 1.88, step);
    const imbalance = Mathf.smoothStep(0, 1, Mathf.inverseLerp(0, 0.34, step))
      * (1 - Mathf.smoothStep(0, 1, Mathf.inverseLerp(0.78, 1.38, step)));
    const travelled = G.recoveryTravel ?? 0;
    const distance = G.recoveryDistance ?? 0;
    const landing = ShoveLandingFraction * distance;
    const planted = Math.min(0, landing - travelled);
    const plantR = Mathf.smoothStep(0, 1, Mathf.inverseLerp(0.72, 1, step));
    // 後ろ足が残っている間に、右膝と足先を前へ出して転倒を防ぐ。
    const reflex = Mathf.smoothStep(0, 1, Mathf.inverseLerp(0, 0.26, step))
      * (1 - Mathf.smoothStep(0, 1, Mathf.inverseLerp(0.48, 0.94, step)));
    const reflexReach = Math.min(0.24, distance * 0.21) * reflex;
    const rightReach = Mathf.lerp(planted, landing - travelled, plantR) + 0.065 + reflexReach;
    const footZ = (pose.FootL.z + pose.FootR.z) * 0.5;
    const launchFoot = pose.FootL.clone().addScaledVector(localPush, -travelled).addScaledVector(v3(0, 1, 0), -(G.recoveryLift ?? 0));
    // 右足を先に置いて体を支え、後ろに残った左足が追いつく。
    const reach = distance - landing;
    const leftReach = Mathf.smoothStep(-0.14 - 0.09 * flight, reach, swing);
    pose.FootL.add(localPush.clone().multiplyScalar(planted + leftReach)
      .add(v3(-0.045 * imbalance, 0.055 * flight + 0.075 * Math.sin(Math.PI * swing), footZ - pose.FootL.z)).multiplyScalar(blend));
    pose.FootR.add(localPush.clone().multiplyScalar(rightReach)
      .add(v3(0.025 * reflex, 0.10 * reflex, footZ - pose.FootR.z)).multiplyScalar(blend));
    // 押された直後の左足は床に残し、かかとから遅れて離す。
    const releaseFoot = Mathf.smoothStep(0, 1, Mathf.inverseLerp(0.10, 0.34, step));
    pose.FootL = lerpV(launchFoot, pose.FootL, releaseFoot);
    pose.FootPitchL += 14 * Math.sin(Math.PI * releaseFoot);
    const landingLoad = Mathf.smoothStep(0, 1, Mathf.inverseLerp(0.92, 1.12, step))
      * (1 - Mathf.smoothStep(0, 1, Mathf.inverseLerp(1.12, 1.62, step)));
    pose.HipsOffset.y -= 0.072 * landingLoad;
    pose.TorsoPitch += 8 * landingLoad * localPush.z;
    pose.TorsoPitch += 12 * momentum * localPush.z;
    pose.TorsoPitch += 14 * rush * localPush.z;
    pose.TorsoRoll += 11 * imbalance;
    pose.HipsOffset.x += 0.045 * imbalance;
    pose.HeadPitch -= 9 * pose.HandOffBrace;
    pose.ArmLUpper.x += 0.30 * imbalance;
    pose.ArmRUpper.z -= 0.36 * imbalance;
    pose.ArmLFore.z -= 0.38 * momentum;
    pose.ArmRFore.z -= 0.38 * momentum;
  }
  return pose;
}

/** 壁へ運ばれる途中（叩きつけ・ずり落ち・投げ捨て）。 */
function poseWallTransition(host: GrabbedHost, G: GrappleView, pose: PoseValues): PoseValues {
  const t = Mathf.smoothStep(0, 1, G.wallPhaseProgress ?? 0);
  const stage = G.wallPhase ?? WallStage.None;
  addStanceFeet(pose);
  pose.TorsoPitch = 8;
  pose.HeadPitch = 6;
  pose.HeadYaw = 0;
  pose.TorsoYaw = 0;
  pose.ArmLUpper = v3(0.50, -0.20, 0.55);
  pose.ArmRUpper = v3(0.50, -0.20, 0.55);
  pose.ArmLFore = v3(-0.15, 0.25, 0.80);
  pose.ArmRFore = v3(-0.15, 0.25, 0.80);
  if (stage === WallStage.Throw) {
    const flight = Math.sin(Math.PI * t);
    pose.TorsoPitch = -14 * flight - 8 * t;
    pose.HeadPitch = 12 * flight + 10 * t;
    pose.HipsOffset.y += 0.04 * flight;
    pose.FootL.add(v3(0, 0.12 * flight, -0.10 * flight));
    pose.FootR.add(v3(0, 0.08 * flight, -0.14 * flight));
    pose.ArmLUpper.y = 0.20;
    pose.ArmRUpper.y = 0.20;
  } else if (stage === WallStage.TossWindup) {
    pose.TorsoPitch = Mathf.lerp(-7, 12, t);
    pose.HeadPitch = Mathf.lerp(6, 16, t);
    pose.HipsOffset.y = -0.12;
    pose.HipsOffset.z = -0.04;
  } else if (stage === WallStage.TossAir) {
    const hang = Math.sin(Math.PI * (G.wallPhaseProgress ?? 0));
    pose.TorsoPitch = Mathf.lerp(12, 24, t) - 31 * hang;
    pose.TorsoRoll = -(G.wallTossSide ?? 0) * 17 * hang;
    pose.HeadPitch = 12 + 9 * hang;
    pose.HipsOffset.y = -0.12 + 0.10 * hang;
    pose.FootL.add(v3(0, 0.12 * hang, 0.18 * t));
    pose.FootR.add(v3(0, 0.19 * hang, -0.12 * t));
    pose.ArmLUpper.x += 0.36 * hang;
    pose.ArmRUpper.x += 0.52 * hang;
  } else if (stage === WallStage.TossLand) {
    const absorb = Math.sin(Math.PI * t);
    pose.TorsoPitch = Mathf.lerp(24, 6, t) + 14 * absorb;
    pose.HeadPitch = Mathf.lerp(12, 4, t);
    pose.HipsOffset.y = Mathf.lerp(-0.12, Stance.HipsY, t) - 0.14 * absorb;
    pose.FootL.z += 0.18;
    pose.FootR.z -= 0.12;
  } else if (stage >= WallStage.Slam) {
    const slide = G.wallSlideWeight ?? 0;
    const lift = G.wallRestraintWeight ?? 0;
    const impact = stage === WallStage.Slam ? Math.sin(Math.PI * t) : 0;
    // 腰の沈みに合わせて背中を壁へ預け、足を前に出して座面を作る。膝だけを曲げると座面のない「空気椅子」に見える（実測）。
    pose.TorsoPitch = Mathf.lerp(-8, 8, slide) - 10 * impact;
    pose.HeadPitch = Mathf.lerp(Mathf.lerp(10, 6, lift), 14, slide) + 12 * impact;
    pose.HipsOffset.y -= Mathf.lerp(0.06, 0.38, slide) + 0.04 * impact;
    pose.HipsOffset.z -= 0.04 + 0.12 * slide;
    const armsDrop = stage === WallStage.Slam ? t : 1;
    pose.ArmLUpper = lerpV(v3(0.50, 0.20, 0.55), v3(0.30, -0.75, 0.10), armsDrop);
    pose.ArmRUpper = lerpV(v3(0.50, 0.20, 0.55), v3(0.30, -0.75, 0.10), armsDrop);
    pose.ArmLFore = lerpV(v3(-0.15, 0.25, 0.80), v3(-0.10, -0.75, 0.45), armsDrop);
    pose.ArmRFore = lerpV(v3(-0.15, 0.25, 0.80), v3(-0.10, -0.75, 0.45), armsDrop);
    pose.HipsOffset.y -= 0.06 * lift;
    pose.FootL.z += 0.12 + 0.30 * slide;
    pose.FootR.z += 0.08 + 0.34 * slide;
  }
  return pose;
}

/** 羽交い締め（Back）。腹パン・顔パン・グロッキー・抱え上げが重なる。 */
function poseBack(host: GrabbedHost, G: GrappleView, pose: PoseValues, pull: number, strain: number, pulse: number): PoseValues {
  const hv = host.held;
  const time = host.now;
  const toCamera = host.cameraYawToMe();
  // カメラ側（画面手前）の腕。カメラが左なら左、右なら右。カメラ指定が無いテストでは左を手前とみなす。
  const nearLeft = toCamera <= 0;
  // 手前の前腕だけを「肘を曲げて前へ」送る。x は開きの大きさなので負を渡さない。
  const reachNearFore = (left: boolean, x: number, y: number, z: number, w: number) => {
    const fore = left ? pose.ArmLFore : pose.ArmRFore;
    fore.x = Mathf.lerp(fore.x, Math.abs(x), w);
    fore.y = Mathf.lerp(fore.y, y, w);
    fore.z = Mathf.lerp(fore.z, z, w);
  };
  const comboDangle = hv.HeldComboDangle;

  // 羽交い締め。相手の腕が首に回り、上体を後ろへ反らされる。腰は相手側（後ろ）へ引かれ、膝を折って踏ん張る。
  // 腰を沈めないと脚が突っ張って「吊られている」画になる。
  pose.HipsOffset.y = Stance.HipsY - 0.075 * pull;
  pose.HipsOffset.z = Stance.HipsZ - 0.02 * pull;

  // 相手の腕が脇の下をくぐって首の後ろで組まれる。彼女の腕は、その腕に押し上げられて肘が横へ大きく開き、
  // 前腕は力なく体の前へ垂れる（抗って、相手の腕を掴もうとする）。頭と上体は後ろから押されて前へ折れ、顎が引ける。苦悶の形。
  pose.TorsoPitch = 6 * pull;
  pose.TorsoYaw = Math.sin(time * 2.6) * 4;
  pose.TorsoRoll = 0;

  pose.HeadPitch = 16 * pull;
  pose.HeadYaw = Math.sin(time * 3.8) * 5;
  pose.HeadRoll = 0;

  // 上腕は肩の高さで真横へ、前腕は体の前へ向けて下へ垂らす。もがくと肘が上がり、前腕が相手の腕を掴みに跳ね上がる。
  const nelsonUpper = v3(0.95, 0.26, 0.12);
  const nelsonFore = v3(-0.35, -0.45, 0.82);
  const claw = 0.14 * pulse;

  pose.ArmLUpper = nelsonUpper.clone().add(v3(0, claw, 0));
  pose.ArmRUpper = nelsonUpper.clone().add(v3(0, claw * 0.6, 0));
  pose.ArmLFore = nelsonFore.clone().add(v3(0, claw * 1.6, claw));
  pose.ArmRFore = nelsonFore.clone().add(v3(0, claw * 1.2, claw * 0.8));

  // 逃げようと前へ体を投げ出す（腕は押さえられたまま、体だけが相手から離れようとする）。
  const backStrain = strain * (1 - 0.85 * comboDangle);
  pose.TorsoPitch += 9 * backStrain;
  pose.HeadPitch += 5 * backStrain;
  pose.HipsOffset.z += 0.05 * backStrain;
  pose.ArmLUpper.add(v3(0, 0.12 * backStrain, 0));
  pose.ArmRUpper.add(v3(0, 0.12 * backStrain, 0));

  pose.HandRollL = Stance.HandRollL;
  pose.HandRollR = Stance.HandRollR;
  pose.Grip = 1;

  // 前の足（左）は引かれてかかとが浮き、つま先で踏ん張る。後ろの足（右）は残して全体重を支える。
  addStanceFeet(pose);
  pose.FootL.add(v3(0, 0, 0.05));
  pose.FootPitchL = 30 * pull;

  // 投げられて正面の敵に差し出される体勢。ここでは折れない（折れると「殴られた」に見える）。腰を引いて腹を前へ出し、顔は上げる。
  const ready = hv.HeldThrowLead;
  if (ready > 0) {
    pose.TorsoPitch += 12 * ready;
    pose.HeadPitch -= 4 * ready;
    pose.HipsOffset.y -= 0.02 * ready;
    pose.HipsOffset.z -= 0.05 * ready;
  }

  // 殴りに来る敵を見る。最初に気づいたときの角度で顔を上げ、拳が出る直前だけ視線を外す。
  const dread = hv.DreadLook * (1 - comboDangle);
  if (dread > 0.001) {
    // 首の角度は上体に対して付くので、前傾ぶんを差し引いて相手の顔へ合わせる。少しだけ顎を引く（+4°）。真っ直ぐ見上げると睨んでいるように見える。
    const wantPitch = Mathf.clamp(hv.dreadPitch - pose.TorsoPitch + 4, -6, 25);
    pose.HeadPitch = Mathf.lerp(pose.HeadPitch, wantPitch, dread);
    pose.HeadYaw = Mathf.lerp(pose.HeadYaw, hv.dreadYaw, dread);

    // 首をかしげて身を縮める。相手から体を引く（上体を少し起こす）。
    pose.HeadRoll = Mathf.lerp(pose.HeadRoll, 7, dread);
    pose.TorsoPitch -= 4 * dread;
    pose.HipsOffset.z -= 0.015 * dread;

    // 怯えの震え。大きいと「寒い」に見えるので 1° 程度。
    pose.HeadYaw += Math.sin(time * 13.0) * 1.1 * dread;
    pose.HeadPitch += Math.sin(time * 9.7 + 1.3) * 0.8 * dread;
  }

  // フィニッシュ後（腹パン / 顔パン共通）のグロッキー土台: 脇の下を敵の腕に掬い上げられたまま意識朦朧と脱力する。
  // 後続の通常パンチ（下の腹/顔リアクション）をこの上に重ねて、打たれたら反応し、収まったら再び項垂れるようにする。
  if (comboDangle > 0) {
    const limpSide = toCamera >= 0 ? 1 : -1;
    const weakStruggle = 0.06 * pulse;
    pose.TorsoYaw = Mathf.lerp(pose.TorsoYaw, 0, comboDangle) + Math.sin(time * 22) * 3 * pulse * comboDangle;
    pose.TorsoRoll = Mathf.lerp(pose.TorsoRoll, limpSide * 3.5, comboDangle);
    pose.TorsoPitch = Mathf.lerp(pose.TorsoPitch, 11, comboDangle);
    pose.HeadPitch = Mathf.lerp(pose.HeadPitch, 12, comboDangle);
    pose.HeadYaw = Mathf.lerp(pose.HeadYaw, Mathf.clamp(toCamera * 0.30, -16, 16), comboDangle * 0.75);
    pose.HeadRoll = Mathf.lerp(pose.HeadRoll, limpSide * 11, comboDangle);
    pose.HipsOffset.y = Mathf.lerp(pose.HipsOffset.y, Stance.HipsY - 0.115, comboDangle);
    pose.HipsOffset.z = Mathf.lerp(pose.HipsOffset.z, Stance.HipsZ - 0.03, comboDangle);
    const dangleUpper = v3(0.95, 0.26 + weakStruggle, 0.14);
    const dangleFore = v3(0.12, -0.86 + weakStruggle * 1.4, 0.46 + weakStruggle);
    pose.ArmLUpper = lerpV(pose.ArmLUpper, dangleUpper, comboDangle);
    pose.ArmRUpper = lerpV(pose.ArmRUpper, dangleUpper, comboDangle);
    pose.ArmLFore = lerpV(pose.ArmLFore, dangleFore, comboDangle);
    pose.ArmRFore = lerpV(pose.ArmRFore, dangleFore, comboDangle);
    // グロッキーでも手前の腕はだらりと下ろさず、肘を曲げて胸の前へ残す（Unity の belly / face の画）。
    reachNearFore(nearLeft, 0.10, -0.55, 0.85, comboDangle);
    pose.FootPitchL = Mathf.lerp(pose.FootPitchL, 28, comboDangle);
    pose.FootPitchR = Mathf.lerp(pose.FootPitchR, 22, comboDangle);
    pose.Grip = Mathf.lerp(pose.Grip, 0.12, comboDangle);
  }

  // グロッキー後の引き起こし晒し: 拘束役が脇の下をグッと持ち上げ、無防備な腹・顔を正面へ晒す。
  const hoist = hv.FinisherHoistWeight * (1 - Mathf.clamp01(Math.max(hv.HeldBellyPunchFold, hv.HeldFacePunchImpulse) * 1.5));
  if (hoist > 0.001) {
    const limpSide = toCamera >= 0 ? 1 : -1;
    pose.TorsoPitch = Mathf.lerp(pose.TorsoPitch, -5, hoist);
    pose.TorsoRoll = Mathf.lerp(pose.TorsoRoll, limpSide * 2.5, hoist);
    pose.HeadPitch = Mathf.lerp(pose.HeadPitch, 9, hoist);
    pose.HeadYaw = Mathf.lerp(pose.HeadYaw, Mathf.clamp(toCamera * 0.32, -18, 18), hoist);
    pose.HeadRoll = Mathf.lerp(pose.HeadRoll, limpSide * 12, hoist);
    pose.HipsOffset.y = Mathf.lerp(pose.HipsOffset.y, Stance.HipsY + hv.HoistHipRise, hoist);
    pose.HipsOffset.z = Mathf.lerp(pose.HipsOffset.z, Stance.HipsZ + 0.045, hoist);
    // 足先の IK 目標も一緒に持ち上げる（腰だけだと脚が伸びるだけで床に残る）。腰より少し多めに上げて膝を曲げ、つま先を下にして「ぶら下がって」見せる。
    const liftFeet = hv.HoistFootRise * hoist;
    const hoistSway = Math.sin(time * 2.2) * 0.012 * hoist;
    pose.FootL = v3(pose.FootL.x, pose.FootL.y + liftFeet, pose.FootL.z + hoistSway);
    pose.FootR = v3(pose.FootR.x, pose.FootR.y + liftFeet, pose.FootR.z - hoistSway);
    pose.ArmLUpper = lerpV(pose.ArmLUpper, v3(0.95, 0.28, 0.14), hoist);
    pose.ArmRUpper = lerpV(pose.ArmRUpper, v3(0.95, 0.28, 0.14), hoist);
    pose.ArmLFore = lerpV(pose.ArmLFore, v3(0.08, -0.86, 0.44), hoist);
    pose.ArmRFore = lerpV(pose.ArmRFore, v3(0.08, -0.86, 0.44), hoist);
    // 引き起こし晒しでも、手前の腕だけは前に出しておく（垂らしたままだと腿の横にだらりと見える）。
    reachNearFore(nearLeft, 0.10, -0.50, 0.88, hoist);
    pose.FootPitchL = Mathf.lerp(pose.FootPitchL, 34, hoist);
    pose.FootPitchR = Mathf.lerp(pose.FootPitchR, 28, hoist);
  }

  // 腹パン: 腹で一度折れた後、拳の二段めり込みに合わせて腰を引きながら深く二段折れする。
  const pd = hv.punchDirector;
  const bodyCombo = !!pd && pd.isBodySequence;
  const recoil = hv.HeldBellyPunchFold;
  const lift = hv.HeldBellyCaptorLift;
  const fatigue = hv.HeldBellyPunchFatigue;
  if (recoil > 0 || lift > 0) {
    const hitTime = hv.bellyElapsed;
    const bendIn = Mathf.smoothStep(0.60, 1, hitTime / 0.045);
    let fold = Mathf.lerp(hv.bellyCarryFold, recoil, bendIn);
    // 折れたまま止まる長さ。従来は 0.15 秒で立ち直り始めていたため、5 発食らっている間も合間に立ち姿へ戻って見えた（プレビューで確認）。
    const holdAt = hv.bellyHold > 0 ? hv.bellyHold : 0.15;
    const straighten = Mathf.smoothStep(0, 1, Mathf.inverseLerp(holdAt, holdAt + 0.17, hitTime));
    if (!bodyCombo) fold *= Mathf.lerp(1, 0.27 + 0.09 * fatigue, straighten);
    const gougeSink = bodyCombo
      ? recoil * Mathf.smoothStep(0, 1, Mathf.inverseLerp(0.05, 0.16, hitTime))
        * (1 - Mathf.smoothStep(0, 1, Mathf.inverseLerp(0.28, 0.46, hitTime)))
      : 0;
    const impact = hv.HeldBellyPunchImpact;
    const targetPitch = Mathf.clamp((bodyCombo ? 35 : 48) * impact, 28, bodyCombo ? 48 : 62) + 6.5 * gougeSink;
    pose.TorsoPitch = Mathf.lerp(pose.TorsoPitch, targetPitch, fold);
    pose.TorsoYaw = Mathf.lerp(pose.TorsoYaw, 0, Math.max(recoil, lift));
    // 胴の前傾（Spine + Chest で 1.4 倍）を首で打ち消し、腹で折れても顔は前に残す（過伸展を防ぐ）。
    const targetHeadPitch = Mathf.clamp(
      (bodyCombo ? -60 : -66) * Mathf.lerp(1, impact, 0.65) - 6.5 * gougeSink,
      bodyCombo ? -64 : -82, -42);
    pose.HeadPitch = Mathf.lerp(pose.HeadPitch, targetHeadPitch, fold);

    // 足の IK 目標は床に残し、打数が進むほど膝が折れて腰が沈み、めり込み時はつま先立ちで浮く。
    const buckle = recoil * Mathf.smoothStep(0, 1, Mathf.inverseLerp(0.06, 0.22, hitTime));
    pose.HipsOffset.y = Mathf.lerp(pose.HipsOffset.y, Stance.HipsY - 0.030 * impact, recoil)
      - (0.035 + 0.035 * fatigue) * buckle + 0.016 * gougeSink;
    pose.HipsOffset.x += (toCamera >= 0 ? 1 : -1) * (0.028 + 0.022 * fatigue) * buckle;
    pose.HipsOffset.z = Mathf.lerp(pose.HipsOffset.z, Stance.HipsZ - 0.155 * impact - 0.042 * gougeSink, recoil);
    pose.FootPitchL += 22 * recoil * fatigue + 14 * gougeSink;
    pose.FootPitchR += 18 * recoil * fatigue + 12 * gougeSink;

    if (comboDangle > 0 && fold > 0) {
      const limpFold = fold * comboDangle;
      pose.ArmLUpper = lerpV(pose.ArmLUpper, v3(0.95, 0.36, -0.08), limpFold);
      pose.ArmRUpper = lerpV(pose.ArmRUpper, v3(0.95, 0.36, -0.08), limpFold);
      pose.ArmLFore = lerpV(pose.ArmLFore, v3(0.18, -0.42, 0.86), limpFold);
      pose.ArmRFore = lerpV(pose.ArmRFore, v3(0.18, -0.42, 0.86), limpFold);
    }

    // 拘束役が脇を引き上げ、胸を張らせて無防備な腹を前へ突き出す体勢に引き戻す（視線は天井ではなく前〜下へ）。
    const archPitch = Mathf.lerp(-9, -15, fatigue);
    pose.TorsoPitch = Mathf.lerp(pose.TorsoPitch, archPitch, lift);
    pose.HeadPitch = Mathf.lerp(pose.HeadPitch, 20, lift);
    pose.HipsOffset.y = Mathf.lerp(pose.HipsOffset.y, Stance.HipsY + Mathf.lerp(0.030, 0.055, fatigue), lift * lift);
    pose.HipsOffset.z = Mathf.lerp(pose.HipsOffset.z, Stance.HipsZ + Mathf.lerp(0.050, 0.085, fatigue), lift);
    // 胸が反るぶん（shoulderShare 1.4倍）で前腕が前へ跳ね上がらないよう、肘を後ろへ引き前腕は下へ垂らす。
    const armLift = Mathf.lerp(0.06, 0.12, fatigue) * lift;
    pose.ArmLUpper.add(v3(0.08 * lift, armLift, -0.18 * lift));
    pose.ArmRUpper.add(v3(0.08 * lift, armLift, -0.18 * lift));
    pose.ArmLFore = lerpV(pose.ArmLFore, v3(-0.28, -0.82, 0.42), lift);
    pose.ArmRFore = lerpV(pose.ArmRFore, v3(-0.28, -0.82, 0.42), lift);
    // 腹で折れると肩も 1.4 倍回って前腕が腿の横へ回り込む。手前の腕は肩の回転を見越して上へ向け、
    // 着地した向きが胸の高さの前方になるようにする（他方の腕は羽交い締めのまま変えない）。
    reachNearFore(nearLeft, 0.10, 0.85, 0.40, fold);

    // 腹パンの合間は苦悶しながらも、しゃがみ込む敵と低い拳を下向きに見つめる（天井を仰がない）。
    if (bodyCombo && hv.hasDreadAngles && comboDangle < 0.99) {
      const gaze = Mathf.lerp(0.35, 0.95, lift) * (1 - comboDangle);
      const lowTargetPitch = Mathf.clamp(hv.dreadPitch, 2, 20) + 8 * lift;
      const wantPitch = lowTargetPitch - pose.TorsoPitch * 1.4;
      pose.HeadPitch = Mathf.lerp(pose.HeadPitch, wantPitch, gaze);
      pose.HeadYaw = Mathf.lerp(pose.HeadYaw, hv.dreadYaw + Math.sin(time * 11) * 1.2, gaze);
      pose.HeadRoll = Mathf.lerp(pose.HeadRoll, 6, gaze);
    }
  }

  // 顔面パンチ: 頭が先行して振れ、胸・肩が少し遅れて付いてくる。当たったあとは歯を食いしばって踏ん張り、次の一発を睨む。
  const faceImpulse = hv.HeldFacePunchImpulse;
  const faceBrace = hv.HeldFacePunchBrace;
  if (faceImpulse > 0 || faceBrace > 0) {
    const hitTime = hv.faceElapsed;
    let lateral = hv.hasFacePunchDirection ? Mathf.clamp(hv.facePunchLocalX, -1, 1) : (toCamera >= 0 ? 1 : -1);
    if (Math.abs(lateral) < 0.15) lateral = toCamera >= 0 ? 1 : -1;

    // 頭は先行、胸は少し遅れて付く。腰は拘束位置に残す。
    const torsoDelay = Mathf.smoothStep(0, 1, Mathf.clamp01((hitTime - 0.030) / 0.045))
      * (1 - Mathf.smoothStep(0, 1, Mathf.clamp01((hitTime - 0.18) / 0.30)));
    const shake = Math.exp(-hitTime * 6.5) * Math.sin(hitTime * 38);

    // 頭は一気に振り切る。「振れ幅を足す」のではなく、当たった形へ寄せる
    // （直前の「目を逸らす」角度が残ると、うつむいたまま髪で顔が隠れて何が起きたか読めない）。
    const snap = Mathf.clamp01(faceImpulse * 1.25);
    // 奥へ振れる側も頬が見える角度で止める。打たれた方向には振る。
    const snapYaw = lateral * (lateral * toCamera < 0 ? 34 : 46);
    pose.HeadYaw = Mathf.lerp(pose.HeadYaw, snapYaw, snap);
    pose.HeadPitch = Mathf.lerp(pose.HeadPitch, -14, snap);
    pose.HeadRoll = Mathf.lerp(pose.HeadRoll, -lateral * 18, snap);
    pose.HeadYaw += shake * 6 * faceImpulse;
    pose.HeadRoll += shake * 5 * faceImpulse;

    pose.TorsoYaw += lateral * 12 * torsoDelay;
    pose.TorsoRoll += -lateral * 5 * torsoDelay;
    pose.TorsoPitch -= 11 * torsoDelay;

    // 打たれた方向へ腰が逃げ、膝が抜ける。足は一歩ぶん残る。
    pose.HipsOffset.x += lateral * 0.045 * torsoDelay;
    pose.HipsOffset.y -= 0.05 * faceImpulse;
    pose.FootL.add(v3(lateral * 0.030, 0, -0.018).multiplyScalar(faceImpulse));
    pose.FootR.add(v3(lateral * 0.038, 0, -0.012).multiplyScalar(faceImpulse));
    pose.FootPitchR += 16 * faceImpulse;
    pose.FootPitchL += 8 * faceImpulse;

    // 腕は羽交い締めで抑えられたまま、肩だけがわずかにすくむ（外へ跳ね上げない）。
    pose.ArmLUpper.y += 0.025 * faceImpulse;
    pose.ArmRUpper.y += 0.025 * faceImpulse;
    pose.Grip = Mathf.lerp(1, 0.20, comboDangle);

    // 殴られた側の腕は、羽交い締めを解かれないまま肘が曲がり、前腕が胸の前へ畳まれる。
    // 横へ突っ張ったままの腕は体から浮いて見える（2026-11-28）。手首は胸〜顎の高さへ寄せる。
    // 顔が振れる側と反対の腕を畳む（同じ側だと前腕が顔を隠す）。
    const fold = Mathf.clamp01(faceImpulse * 1.15);
    const foldLeft = lateral < 0;
    if (fold > 0.001) {
      const up = foldLeft ? pose.ArmLUpper : pose.ArmRUpper;
      const fore = foldLeft ? pose.ArmLFore : pose.ArmRFore;
      // 上腕は横から前へ落ち、肘は開いたまま（相手の腕に預けた形は崩さない）。
      up.x = Mathf.lerp(up.x, 0.22, fold);
      up.y = Mathf.lerp(up.y, 0.08, fold);
      up.z = Mathf.lerp(up.z, 0.45, fold);
      // 前腕を内側へ巻き上げる（x は「外へ」の大きさなので 0 に近づけるほど体側へ寄る）。
      fore.x = Mathf.lerp(Math.abs(fore.x), 0.05, fold);
      fore.y = Mathf.lerp(fore.y, 0.90, fold);
      fore.z = Mathf.lerp(fore.z, 0.20, fold);
    }
    // 畳んだ側と反対（画面手前）の腕も前腕を下へ垂らさず、胸の前へ向ける。
    // 畳んだ側の分岐は上のまま優先し、ここでは触らない（2026-11-28 の修正を壊さない）。
    if (!(fold > 0.001 && foldLeft === nearLeft)) {
      // 肘も横ではなく前へ落とす。開き（x）は羽交い締めのままにして、畳んだ腕のテストを壊さない。
      const up = nearLeft ? pose.ArmLUpper : pose.ArmRUpper;
      up.y = Mathf.lerp(up.y, 0.06, fold);
      up.z = Mathf.lerp(up.z, 0.50, fold);
      reachNearFore(nearLeft, 0.10, -0.55, 0.85, fold);
    }

    // 踏ん張り: 序盤は相手を見つめて怯え、打数が進むほど首が据わらなくなり傾く。
    // グロッキー中の通常顔パンでは、弾かれたあと警戒姿勢に戻らずすぐグロッキーへ落とす。
    const ff = hv.HeldFacePunchFatigue;
    const activeBrace = faceBrace * (1 - 0.85 * comboDangle);
    pose.TorsoPitch += (5 + 4 * ff) * activeBrace;
    pose.HeadPitch = Mathf.lerp(pose.HeadPitch, Mathf.lerp(-10, -4, ff), activeBrace * 0.85);
    pose.HeadYaw = Mathf.lerp(pose.HeadYaw, Mathf.clamp(toCamera, -45, 45), activeBrace * 0.55);
    pose.HeadRoll = Mathf.lerp(pose.HeadRoll, -lateral * (6 + 10 * ff), activeBrace * 0.75);
    pose.TorsoYaw -= lateral * 4 * activeBrace;
    pose.TorsoRoll += lateral * (3 + 4 * ff) * activeBrace;
    pose.HipsOffset.y -= (0.012 + 0.025 * ff) * activeBrace;
  }

  // 腹パン中は胸と顔を打ち手へ向けたまま、前後の反動で見せる。
  if (bodyCombo) {
    const puncherPos = pd!.bellyPuncherPosition;
    const toPuncher = puncherPos ? host.localPoint(puncherPos) : v3(0, 0, 1);
    pose.TorsoYaw = 0;
    const aimYaw = Math.atan2(toPuncher.x, toPuncher.z) * DEG;
    pose.HeadYaw = Mathf.lerp(aimYaw, pose.HeadYaw, comboDangle);
  }

  // 顔パン中は顔を上げたままにする。うつむくと前髪が落ちて表情が読めなくなる（プレビューで確認）。被弾の一瞬だけでなく、コンボの間ずっと保つ。
  hv.tickFaceComboLift(host.deltaTime);
  if (hv.faceComboLift > 0)
    pose.HeadPitch = Mathf.lerp(pose.HeadPitch, Math.min(pose.HeadPitch, -8), hv.faceComboLift * (1 - comboDangle));

  void G;
  return pose;
}

/** 押さえつけ（Pin）。正面から両肩を押され、膝が折れかけて耐える。壁押さえつけ・膝蹴り・3 人がかりの腹パン／顔パンもここ。 */
function posePin(host: GrabbedHost, G: GrappleView | null, pose: PoseValues, pull: number, strain: number, pulse: number,
  frontWait: number, heldSeconds: number): PoseValues {
  const hv = host.held;
  const time = host.now;
  // 上体は前へ折り、顔は上げて相手を見る（下を向くと前髪で顔が隠れる）。
  const pinBreath = Math.sin(time * 4.2);
  pose.HipsOffset.y = Stance.HipsY - 0.18 * pull + 0.008 * pinBreath;
  pose.HipsOffset.z = Stance.HipsZ - 0.02 * pull;

  pose.TorsoPitch = 18 * pull + 6 * strain + 1.8 * pinBreath;
  pose.TorsoYaw = Math.sin(time * 2.2) * 3;
  pose.TorsoRoll = 0;

  pose.HeadPitch = -30 * pull;
  pose.HeadYaw = Math.sin(time * 3.4) * 4;
  pose.HeadRoll = 0;

  // 相手の腕を掴んで剥がそうとする。胸の高さで前へ（肘は肩より上げない）。
  const gripUpper = v3(0.20, -0.42, 0.88);
  const gripFore = v3(0.05, 0.10, 0.99);

  // もがくと肘が開き、また締まる
  const spread = 0.10 * pulse;
  pose.ArmLUpper = gripUpper.clone().add(v3(spread, -spread * 0.4, 0));
  pose.ArmRUpper = gripUpper.clone().add(v3(spread * 0.6, -spread * 0.3, 0));
  pose.ArmLFore = gripFore.clone().add(v3(0, spread * 0.5, 0));
  pose.ArmRFore = gripFore.clone().add(v3(0, spread * 0.4, 0));

  // 残り時間が少ないのに押し返せていないと、腕が落ちて力尽きて見える。逆に逃げられそう（進捗が高い）なときは腕が上がったまま。
  const progress = G ? Mathf.clamp01(G.progress ?? 0) : 0;
  const timeLeft = G && G.hasTimeLimit ? Mathf.clamp01(G.remaining ?? 1) : 1;
  const give = (1 - timeLeft) * (1 - progress);
  pose.ArmLUpper.add(v3(0, -0.16 * give, 0));
  pose.ArmRUpper.add(v3(0, -0.16 * give, 0));
  pose.ArmLFore.add(v3(0, -0.12 * give, 0));
  pose.ArmRFore.add(v3(0, -0.12 * give, 0));

  // 壁押さえつけ: 背中を壁に付けて押されるので、上体を反らせて耐える。膝蹴りより先に置くこと（後に置くと、膝で折れた上体をこの反りが打ち消す）。
  host.applyWallBrace(pose, G?.wallPinWeight ?? 0);

  // 膝に押された腹を引き、みぞおちから上を前へ折る。足は一瞬だけ浮く。
  const knee = G?.kneePulse ?? 0;
  if (knee > 0) {
    const fold = Mathf.smoothStep(0, 1, knee);
    pose.TorsoPitch = Mathf.lerp(pose.TorsoPitch, 53, fold);
    // 膝が入った瞬間に腰ごと持ち上がり、つま先が浮く。以前は 0.14/0.085 で変化が小さく、彼の体で膝が隠れる回では「入った」ことが読めなかった。
    pose.HipsOffset.y += 0.19 * knee;
    pose.HipsOffset.z -= 0.13 * knee;
    pose.FootL.add(v3(0, 0.125, -0.105).multiplyScalar(knee));
    pose.FootR.add(v3(0, 0.085, -0.075).multiplyScalar(knee));
    // 胸にも前傾が配られるので、その分も首で打ち消して顔を前に残す。
    pose.HeadPitch = Mathf.lerp(pose.HeadPitch, -67, fold);
    // 膝の間、拘束役の頭・肩が正面に入る。顔をカメラ側へ少し振って、
    // 後頭部だけでなく目・頬が読める角度を残す（歩幅の向きは変えない）。
    const toCam = host.cameraYawToMe();
    pose.HeadYaw = Mathf.lerp(pose.HeadYaw, Mathf.clamp(toCam * 0.6, -30, 30), fold * 0.8);
  }

  // 二人目に右手首を掴まれて「えっ？（なにするの？）」と、掴んだ相手へ振り向く。
  const entranceLook = G?.wallEntranceLook ?? 0;
  if (entranceLook > 0.001 && G?.wallEntrantPosition) {
    const to = G.wallEntrantPosition.clone().sub(host.position);
    to.y = 0;
    if (to.lengthSq() > 1e-4) {
      const local = host.localDirection(to.normalize());
      const yaw = Mathf.clamp(Math.atan2(local.x, local.z) * DEG, -42, 42);
      pose.HeadYaw = Mathf.lerp(pose.HeadYaw, yaw, entranceLook);
      // 顔を上げて相手を見る（膝のあとの前かがみから首だけ起こす）。
      pose.HeadPitch = Mathf.lerp(pose.HeadPitch, -6, entranceLook);
      pose.TorsoYaw = Mathf.lerp(pose.TorsoYaw, yaw * 0.18, entranceLook);
      // 「なにするの？」の戸惑いで、首を少しかしげる。
      pose.HeadRoll += 7 * (G.wallEntranceSurprise ?? 0) * sgn(yaw) * entranceLook;
    }
  }

  if (G && !G.isWallPin) {
    const kneeReset = G.kneeResetLift ?? 0;
    if (kneeReset > 0) {
      pose.TorsoPitch = Mathf.lerp(pose.TorsoPitch, 6, kneeReset);
      pose.HeadPitch = Mathf.lerp(pose.HeadPitch, -18, kneeReset);
      pose.HipsOffset.z += 0.035 * kneeReset;
      pose.HipsOffset.y += 0.025 * kneeReset;
    }
    const exhaust = G.kneeExhaustion ?? 0;
    if (exhaust > 0) {
      pose.HipsOffset.y -= 0.065 * exhaust;
      pose.TorsoPitch = Mathf.lerp(pose.TorsoPitch, 28, exhaust);
      pose.HeadPitch = Mathf.lerp(pose.HeadPitch, -22, exhaust);
      pose.HeadRoll += 8 * exhaust;
    }
  }

  pose.Grip = 1;

  // 3 人がかり: 彼女はグロッキーで、壁にもたれてずり落ちる。腰が落ち、足が前へ投げ出され、上体は壁に背中を預けて
  // （前へ倒さず、わずかに反らせる）、頭は力なく後ろへ傾いて横へ垂れる。腹で折れる動きや顔パンの反応は、この上に重なる
  // （順番が逆だと、グロッキーの角度が折れの動きを上書きして、殴られても体が動かない。実測）。
  const groggy = G?.wallGangWeight ?? 0;
  if (groggy > 0.001) {
    pose.HipsOffset.y -= 0.26 * groggy;
    pose.TorsoPitch = Mathf.lerp(pose.TorsoPitch, -4, groggy);
    pose.HeadPitch = Mathf.lerp(pose.HeadPitch, -8, groggy);
    pose.HeadRoll += (16 + Math.sin(time * 1.3) * 3) * groggy;
    pose.TorsoRoll += Math.sin(time * 1.7) * 2.0 * groggy;

    // 壁をずり落ちて、足が前へ投げ出される（壁から離れる向きが前）。
    pose.FootL.add(v3(0, 0, 0.20 * groggy));
    pose.FootR.add(v3(0, 0, 0.26 * groggy));
  }

  // 二体がかり（Y 字）の腹パン: 両腕は壁に固定されたまま、腹で折れて膝が抜ける。腕のポーズ値は触らない。
  // 手首は SolveOverheadArms が world 固定しているので、上体が折れると肘が曲がり「押さえ込まれたまま殴られている」形になる。
  const wallHit = hv.HeldBellyPunchFold;
  if (wallHit > 0 && G && G.wallSplitWeight > 0.5) {
    // 打った側と逆へ逃げる（拘束役が左で打てば、彼女の左から来るので右へ）。
    const side = G.wallSplitPunchLeft ? -1 : 1;
    const fatigue = hv.HeldBellyPunchFatigue;
    const fold = wallHit;

    // 壁の反り（-3°）から前へ折る。正面の押さえつけ（52°）ほど深くは折らない（深いと、腕を伸ばしたまま吊られた画になる）。
    // 重さ（序盤 0.7 → 締め 1.7）で折れの深さ・沈み・横揺れが変わる。
    const impact = hv.HeldBellyPunchImpact;
    pose.TorsoPitch = Mathf.lerp(pose.TorsoPitch, (32 + 6 * fatigue) * impact, fold);
    // 胴の前傾を首で打ち消し、腹で折れても顔は前に残す（前髪で顔が隠れない）。
    // 締めの impact=1.7 だと -98° まで反って天井を向くので -78° で止める。折れても目・鼻がカメラ側に残る上限（実測）。
    const splitHeadPitch = Math.max(-78, (-62 - 4 * fatigue) * Mathf.lerp(1, impact, 0.6));
    pose.HeadPitch = Mathf.lerp(pose.HeadPitch, splitHeadPitch, fold);
    pose.HeadYaw += side * 10 * impact * fold;
    pose.TorsoRoll += side * 6 * impact * fold;
    pose.HipsOffset.y -= (0.10 + 0.03 * fatigue) * impact * fold;
    // ローカルの -Z が壁側。殴られて上体が前へ折れるぶん、腰は壁から少し離れる。
    // 締めの膝入れ（重さ 1.5 以上）は、腰が膝の側へ出ると腹が膝へ食い込むので出さない。
    pose.HipsOffset.z += (impact > 1.5 ? 0 : 0.03 * impact) * fold;
    pose.HipsOffset.x += side * 0.03 * impact * fold;

    // 締めの膝は腹を突き上げるので、当たった瞬間に体が持ち上がる（足が床から浮く）。
    const lift = Mathf.clamp01((impact - 1.2) / 0.5) * fold;
    pose.HipsOffset.y += 0.07 * lift;
    pose.FootL.y += 0.05 * lift;
    pose.FootR.y += 0.05 * lift;

    // 当たった瞬間だけ頭と肩が短く揺れる（0.15 秒で消える）。重いほど大きい。
    const age = hv.HeldBellyPunchAge;
    const shake = Math.exp(-age * 14) * Math.sin(age * 55) * fold * impact;
    pose.HeadPitch += shake * 3;
    pose.TorsoRoll += shake * 2;
  } else if (wallHit > 0) {
    const impact = hv.HeldBellyPunchImpact;
    pose.TorsoPitch = Mathf.lerp(pose.TorsoPitch, Mathf.clamp(42 * impact, 30, 52), wallHit);
    pose.HeadPitch = Mathf.lerp(pose.HeadPitch, -54, wallHit);
    pose.HipsOffset.y -= 0.065 * impact * wallHit;
    pose.HipsOffset.z -= 0.075 * impact * wallHit;
  }

  // 3 人がかり・レーン拘束の顔パン: 殴られた側と反対へ頭が弾かれる（腹の折れとは別に、頭だけが動く）。
  const faceHit = hv.HeldFacePunchImpulse;
  if (faceHit > 0) {
    const faceSide = G && G.wallSplitFace
      ? (hv.facePunchLocalX >= 0 ? -1 : 1)
      : (hv.hasFacePunchDirection && Math.abs(hv.facePunchLocalX) >= 0.15
        ? sgn(hv.facePunchLocalX)
        : (host.cameraYawToMe() >= 0 ? 1 : -1));
    pose.HeadYaw += faceSide * 62 * faceHit;
    pose.HeadRoll += faceSide * 18 * faceHit;
    pose.HeadPitch += 14 * faceHit;
    pose.TorsoYaw += faceSide * 12 * faceHit;
    pose.TorsoRoll += faceSide * 6 * faceHit;
    // 顔を殴られて足がもつれる（膝が少し沈み、腰が殴られた側と反対へ流れる）。
    pose.HipsOffset.y -= 0.05 * faceHit;
    pose.HipsOffset.x += faceSide * 0.05 * faceHit;
  }

  // 3 人がかりの顔パン中だけ、頭がカメラから 42° を超えて背かないようにする（普段は自然に垂れる）。
  // 上体の TorsoYaw を差し引いて頭の合計で制限。42° は腹パンの折れを足しても 60° 未満に収まる値（実測）。
  if (groggy > 0.001 && faceHit > 0.001) {
    const camYaw = host.cameraYawToMe();
    pose.HeadYaw = Mathf.clamp(pose.HeadYaw, camYaw - 42 - pose.TorsoYaw, camYaw + 42 - pose.TorsoYaw);
  }

  // 構えの足の位置から始める。Rest（T ポーズ）のままだと脚が伸びきって爪先立ちになり、「踏ん張り」ではなく「吊られている」画になる。
  addStanceFeet(pose);

  // 前後に足を割って踏ん張る。両足を揃えると「座っている」画になる。
  pose.FootL.add(v3(0, 0, 0.04));
  pose.FootR.add(v3(0, 0, -0.04));
  applyFrontEscapePose(pose, frontWait, pulse, heldSeconds);
  return pose;
}

/** 顔トドメ回避の崩れ（PoseFinisherBuckle）。膝が崩れて前のめりになる姿勢。拳を近づけるため沈みは浅く抑える。 */
export function poseFinisherBuckle(host: Pick<GrabbedHost, 'poseDefaults'>, remaining: number, total: number, depth: number): PoseValues {
  const b = Mathf.smoothStep(0, 1, 1 - Mathf.clamp01(remaining / Math.max(0.05, total)));
  const pose = host.poseDefaults();
  addStanceFeet(pose);
  pose.HipsOffset.y = Stance.HipsY - depth * b;
  pose.HipsOffset.z = Stance.HipsZ + 0.04 * b;
  pose.LegTuck = 0.45 * b;
  pose.TorsoPitch = -16 * b;
  pose.HeadPitch = -4 * b; // 上体を折っても顔は上げたまま（前髪で隠さない）
  pose.HeadYaw = 8 * b;
  pose.ArmLUpper = Stance.ArmLUpper.clone().add(v3(0.10, -0.45, 0.10).multiplyScalar(b));
  pose.ArmRUpper = Stance.ArmRUpper.clone().add(v3(-0.10, -0.45, 0.10).multiplyScalar(b));
  pose.ArmLFore = Stance.ArmLFore.clone().add(v3(0, -0.25, -0.10).multiplyScalar(b));
  pose.ArmRFore = Stance.ArmRFore.clone().add(v3(0, -0.25, -0.10).multiplyScalar(b));
  pose.Grip = 0;
  return pose;
}
