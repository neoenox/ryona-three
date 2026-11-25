// EnemyFigure.Step.cs の BuildHeldPose 群（掴み・タッグパンチ・押し・受け止め・ベアハッグ/Pin・壁の膝）。
// 式・定数は C# を逐語で写す。Unity の MonoBehaviour / Camera 依存は入力の値で受け取る。
import * as THREE from 'three';
import { Mathf } from '../unity/math';
import { AttackId, EnemyPhase, PunchZone, type EnemyBrain } from '../game/enemyBrain';
import { GrappleKind } from '../core';
import type { PlayerGrapple } from '../game/playerGrapple';
import type { PoseTarget } from './enemyFigurePose';
import { PushContactSeconds } from '../game/playerGrapple';

const clamp = Mathf.clamp;
const lerp = Mathf.lerp;
const smooth = (t: number) => Mathf.smoothStep(0, 1, t);

/** BuildHeldPose が読む敌の状態。 */

/** 掴み・拘束の姿勢に必要な入力（EnemyBrain と PlayerGrapple から組み立てる）。 */
export interface HoldPoseInput {
  phase: EnemyPhase;
  height: number;
  attack: AttackId;
  windup: number;
  swingTime: number;
  isHolding: boolean;
  isPreparingGrab: boolean;
  grabAdvance: number;
  heldThrowPull: number;
  zone: PunchZone;
  punchPoseWeight: number;
  isBellyPunch: boolean;
  bellyPunchDrive: number;
  bellySinkDrive: number;
  isTagPunch: boolean;
  isTagFacePunch: boolean;
  keepsBellyPunchArm: boolean;
  holdsBellyPunchGuard: boolean;
  tagPunchRest: number;
  tagFacePower: number;
  tagFaceCoil: number;
  tagFaceDrive: number;
  usesLeftPunch: boolean;
  isPushing: boolean;
  pushElapsed: number;
  isCatching: boolean;
  catchImpact: number;
  isHandOffLocked: boolean;
  isBearHugging: boolean;
  isPinning: boolean;
  isWallPinning: boolean;
  pinKneePrep: number;
  /** タッグの構え（撮影用の起動引数、既定は 26 / 83 / 10）。 */
  tagArmL: number;
  tagElbowL: number;
  tagSpreadL: number;
  /** カメラが彼の右側にいるか（膝をどちらで入れるか。Unity の Camera.main の代わり）。 */
  cameraOnRight: boolean;
}

export function holdInputFromBrain(brain: EnemyBrain, height: number, dt: number,
  cameraOnRight: boolean, tagPose = { armL: 26, elbowL: 83, spreadL: 10 },
  swingTime = -1): HoldPoseInput {
  return {
    phase: brain.phase, height, attack: brain.currentAttack, windup: brain.windupProgress,
    swingTime,
    isHolding: brain.isHolding, isPreparingGrab: brain.isPreparingGrab, grabAdvance: brain.grabAdvance,
    heldThrowPull: brain.heldThrowPull,
    zone: brain.zone, punchPoseWeight: brain.punchPoseWeight, isBellyPunch: brain.isBellyPunch,
    bellyPunchDrive: brain.bellyPunchDrive, bellySinkDrive: brain.bellySinkDrive,
    isTagPunch: brain.isTagPunch, isTagFacePunch: brain.isTagFacePunch,
    keepsBellyPunchArm: brain.keepsBellyPunchArm, holdsBellyPunchGuard: brain.holdsBellyPunchGuard,
    tagPunchRest: brain.tagPunchRest, tagFacePower: brain.tagFacePower,
    tagFaceCoil: brain.tagFaceCoil, tagFaceDrive: brain.tagFaceDrive,
    usesLeftPunch: brain.usesLeftPunch,
    isPushing: brain.isPushing, pushElapsed: brain.pushElapsed,
    isCatching: brain.isCatching, catchImpact: brain.isCatching ? brain.catchImpact : 0,
    isHandOffLocked: brain.isHandOffLocked,
    isBearHugging: brain.isBearHugging, isPinning: brain.isPinning, isWallPinning: brain.isWallPinning,
    pinKneePrep: brain.pinKneePrep,
    tagArmL: tagPose.armL, tagElbowL: tagPose.elbowL, tagSpreadL: tagPose.spreadL,
    cameraOnRight,
  };
  void dt;
}

/** 壁の二体がかりの入力（WallDirector の WallQuery から受け取る）。 */
export interface WallKneeInput {
  coil: number;
  thrust: number;
  kick: boolean;
  /** 彼女に近い側の脚が左か。 */
  leftKnee: boolean;
}

/** 引き起こしの体の使い方の入力（GroundHaulUp の Crouch / Lean / EmbraceWeight）。 */
export interface HaulBodyInput { crouch: number; lean: number; embrace: number }

/**
 * 引きずり起こし（GroundHaulUp）の体の使い方（C# の EnemyFigure.BuildHaulPose）。
 * 腕は HaulUpPose が彼女の脇の下へ合わせるので、ここは腰・脚・上体だけ。かがんで掴み、立ちながら後ろへ反って引き上げる。
 * かがみは足取り（AnkleGrab）の低い姿勢を下敷きにする: 前の足を踏み込み、後ろの足は膝を落として沈む。
 * この骨格の TorsoPitch は「負 = 前傾」「正 = 後ろへ反る」。
 */
export function buildHaulPose(pose: PoseTarget, haul: HaulBodyInput, height: number): void {
  const { crouch, lean, embrace } = haul;
  const restY = height * 0.515;
  pose.LegsExact = false;
  pose.HipsY = Mathf.lerp(pose.HipsY, restY - 0.55, crouch);
  pose.HipsZ = Mathf.lerp(pose.HipsZ, 0.08, crouch) - 0.06 * lean;
  pose.TorsoPitch = Mathf.lerp(pose.TorsoPitch, -68, crouch) + 22 * lean;
  pose.HeadPitch = Mathf.lerp(pose.HeadPitch, -20, crouch) + 6 * lean;
  // 脇の下を抱えたら上体を起こし、頭を後ろへ引く。前かがみのままだと、起こされてくる彼女の頭に敵の頭がかぶさった（計測 2026-11-22: 頭どうし 0.12m）。
  pose.TorsoPitch += 30 * embrace;
  pose.HeadPitch += 12 * embrace;
  pose.KneeR = Mathf.lerp(pose.KneeR, 120, crouch);
  pose.KneeL = Mathf.lerp(pose.KneeL, 100, crouch);
  pose.LegRPitch = Mathf.lerp(pose.LegRPitch, -60, crouch);
  pose.LegLPitch = Mathf.lerp(pose.LegLPitch, 20, crouch);
  // 引くときは足を前後に割って踏ん張る（後ろへ体重を掛ける）。
  pose.KneeR += 18 * lean;
  pose.LegRPitch -= 14 * lean;
  pose.LegLPitch += 10 * lean;
}

/** BuildHeldPose のまとめ。現状の足 IK 目標も pose に書き込む。 */
export function buildHeldPose(pose: PoseTarget, input: HoldPoseInput,
  hold: PlayerGrapple<any> | null, wallKnee: WallKneeInput | null): boolean {
  const restY = input.height * 0.515;
  buildGrabPose(pose, input, hold, restY);
  buildPunchPose(pose, input, restY);
  buildPushPose(pose, input, restY);
  buildCatchPose(pose, input, hold, restY);
  buildHugPinPose(pose, input, hold, restY);
  if (wallKnee) buildWallSplitKneePose(pose, input, wallKnee);
  return pose.LegsExact;
}

/** 掴みかかる両腕（C# の BuildGrabPose）。 */
function buildGrabPose(pose: PoseTarget, input: HoldPoseInput,
  hold: PlayerGrapple<any> | null, restY: number): void {
  const { phase, attack, windup, height: h } = input;
  if (attack === AttackId.Grab &&
    (phase === EnemyPhase.Windup || phase === EnemyPhase.Attack || phase === EnemyPhase.Recover)) {
    if (phase === EnemyPhase.Windup) {
      const open = smooth(clamp(windup / 0.62, 0, 1));
      const close = smooth(clamp((windup - 0.72) / 0.28, 0, 1));

      pose.ArmRPitch = lerp(-8, -30, open);
      pose.ArmLPitch = lerp(-8, -30, open);
      pose.ElbowR = lerp(22, 58, open);
      pose.ElbowL = lerp(22, 58, open);
      pose.ArmRSpread = lerp(-8, -14, open);
      pose.ArmLSpread = lerp(8, 14, open);

      pose.ArmRPitch = lerp(pose.ArmRPitch, -76, close);
      pose.ArmLPitch = lerp(pose.ArmLPitch, -72, close);
      pose.ElbowR = lerp(pose.ElbowR, 18, close);
      pose.ElbowL = lerp(pose.ElbowL, 24, close);
      pose.ArmRSpread = lerp(pose.ArmRSpread, -14, close);
      pose.ArmLSpread = lerp(pose.ArmLSpread, 14, close);

      pose.TorsoPitch = lerp(4 * open, -18, close);
      pose.TorsoYaw = 0;
      pose.HipsY = restY - 0.045 * open - 0.055 * close;
      pose.HipsZ = lerp(-0.035 * open, 0.08, close);
      pose.KneeR = lerp(10, 26, open);
      pose.KneeL = lerp(10, 30, open);
      pose.LegRPitch = 0;
      pose.LegLPitch = 0;
    } else {
      const holding = input.isHolding;
      const retract = holding ? 0 : smooth(clamp(input.swingTime / 0.22, 0, 1));

      pose.ArmRPitch = lerp(-76, -8, retract);
      pose.ArmLPitch = lerp(-74, -8, retract);
      pose.ElbowR = lerp(14, 22, retract);
      pose.ElbowL = lerp(18, 22, retract);
      pose.ArmRSpread = lerp(-14, -8, retract);
      pose.ArmLSpread = lerp(14, 8, retract);
      pose.TorsoPitch = lerp(-12, 4, retract);
      pose.TorsoYaw = 0;
      pose.HeadPitch = lerp(-12, 2, retract);
      pose.HipsY = restY - lerp(0.07, 0.03, retract);
      pose.HipsZ = lerp(0.06, 0, retract);
      pose.KneeR = lerp(26, 10, retract);
      pose.KneeL = lerp(22, 10, retract);
      pose.LegRPitch = 0;
      pose.LegLPitch = 0;

      if (holding && hold?.kind === GrappleKind.Back) {
        pose.ArmRPitch = -78; pose.ArmLPitch = -78;
        pose.ElbowR = 28; pose.ElbowL = 28;
        pose.ArmRSpread = -28; pose.ArmLSpread = 28;
        pose.TorsoPitch = -2;
        pose.HipsY = restY - 0.17;
        pose.KneeR = 62; pose.KneeL = 40;
        pose.LegRPitch = -16; pose.LegLPitch = 14;
        pose.HeadPitch = -22;
      } else if (holding && hold?.kind === GrappleKind.AnkleGrab) {
        pose.TorsoPitch = -26;
        pose.HipsY = restY - 0.36;
        pose.HipsZ = 0.08;
        pose.KneeR = 96; pose.KneeL = 74;
        pose.LegRPitch = -44; pose.LegLPitch = 20;
        pose.HeadPitch = -8;
        pose.ArmRPitch = -40; pose.ElbowR = 14; pose.ArmRSpread = -16;
        pose.ArmLPitch = -58; pose.ElbowL = 10; pose.ArmLSpread = 10;
      }
    }

    if (input.isPreparingGrab) {
      const step = Mathf.inverseLerp(0.44, 0.90, windup);
      const advance = input.grabAdvance;
      const floor = h * 0.030 - pose.HipsY;
      const forward = Mathf.smoothStep(0, 0.21, clamp(step, 0, 1));
      pose.legTargetR = new THREE.Vector3(0, floor + 0.085 * Math.sin(Math.PI * step), forward - pose.HipsZ);
      pose.legTargetL = new THREE.Vector3(0, floor, -0.07 - Math.min(advance, 0.30) - pose.HipsZ);
      pose.LegsExact = true;
    }
  }
  if (input.heldThrowPull > 0) {
    const pull = input.heldThrowPull;
    pose.TorsoPitch += 18 * pull;
    pose.HipsY -= 0.08 * pull;
    pose.KneeR += 16 * pull;
    pose.KneeL += 10 * pull;
  }
}

/** 腹パン・顔面パンチの腕（C# の BuildPunchPose）。 */
function buildPunchPose(pose: PoseTarget, input: HoldPoseInput, restY: number): void {
  const { phase, zone, attack } = input;
  if (zone === PunchZone.Body && attack !== AttackId.Grab &&
    (phase === EnemyPhase.Windup || phase === EnemyPhase.Attack || phase === EnemyPhase.Recover)) {
    const bw = input.punchPoseWeight;
    if (input.isBellyPunch) {
      const bodyDrive = input.bellyPunchDrive;
      const sinkDrive = input.bellySinkDrive;
      const power = input.isTagPunch ? input.tagFacePower : 1;
      const leanPower = Math.min(1.08, power);
      pose.TorsoYaw = lerp(24 * power, -26 * leanPower, bodyDrive) * bw;
      pose.TorsoPitch = lerp(pose.TorsoPitch,
        lerp(-14, -30 * lerp(1, leanPower, 0.35), bodyDrive) - 2.0 * sinkDrive, bw);
      pose.HipsY = lerp(pose.HipsY, restY - lerp(0.27, 0.24, bodyDrive) * lerp(1, power, 0.35), bw);
      pose.HipsZ = lerp(pose.HipsZ, (0.095 * bodyDrive + 0.032 * sinkDrive) * leanPower, bw);
      pose.KneeR = lerp(pose.KneeR, lerp(48, 67, bodyDrive), bw);
      pose.KneeL = lerp(pose.KneeL, lerp(61, 34, bodyDrive), bw);
      pose.LegRPitch = lerp(pose.LegRPitch, lerp(-20, -29, bodyDrive), bw);
      pose.LegLPitch = lerp(pose.LegLPitch, lerp(-4, 18, bodyDrive), bw);
    } else {
      pose.TorsoPitch -= 16 * bw;
      pose.HipsY -= 0.10 * bw;
      pose.KneeR += 14 * bw;
      pose.KneeL += 14 * bw;
    }
  }
  if (input.holdsBellyPunchGuard &&
    (phase === EnemyPhase.Recover || phase === EnemyPhase.Chase || phase === EnemyPhase.Strafe ||
     (input.isTagPunch && (phase === EnemyPhase.Windup || phase === EnemyPhase.Attack)))) {
    let guard = input.isTagPunch && zone === PunchZone.Face ? 1 - input.punchPoseWeight : 1;
    guard *= 1 - 0.55 * input.tagPunchRest;
    const lowHips = Math.min(pose.HipsY, restY - 0.20 * guard);
    if (pose.LegsExact && pose.legTargetR && pose.legTargetL) {
      pose.legTargetR.y += pose.HipsY - lowHips;
      pose.legTargetL.y += pose.HipsY - lowHips;
    }
    pose.HipsY = lowHips;
    pose.TorsoPitch = Math.min(pose.TorsoPitch, -13 * guard);
    pose.KneeR = Math.max(pose.KneeR, 35 * guard);
    pose.KneeL = Math.max(pose.KneeL, 23 * guard);
  }
  if (input.keepsBellyPunchArm ||
    (input.isTagPunch && attack !== AttackId.Grab &&
     (phase === EnemyPhase.Windup || phase === EnemyPhase.Attack || phase === EnemyPhase.Recover))) {
    if (input.isTagFacePunch) {
      const side = input.usesLeftPunch ? -1 : 1;
      const power = input.tagFacePower;
      const faceCoil = input.tagFaceCoil * power;
      const faceDrive = input.tagFaceDrive * power;
      pose.TorsoYaw = side * (24 * faceCoil - 34 * faceDrive);
      pose.TorsoPitch = -5 * faceCoil - 16 * faceDrive;
      pose.TorsoRoll = side * (-4 * faceCoil + 8 * faceDrive);
      const bodyDrive = Math.min(faceDrive, 1.05);
      pose.HipsZ = 0.18 * bodyDrive - 0.05 * faceCoil;
      pose.HipsY = restY - 0.06 * bodyDrive + 0.008 * faceCoil;
      const punchRight = side > 0;
      pose.LegRPitch = punchRight ? (-3 - 12 * faceDrive) : (8 + 4 * faceDrive);
      pose.LegLPitch = punchRight ? (8 + 4 * faceDrive) : (-3 - 12 * faceDrive);
      pose.KneeR = punchRight ? (16 + 6 * faceCoil - 8 * faceDrive) : (16 + 14 * faceDrive);
      pose.KneeL = punchRight ? (16 + 14 * faceDrive) : (16 + 6 * faceCoil - 8 * faceDrive);
      const chamber = -30 - 12 * faceDrive;
      if (punchRight) {
        pose.ArmRPitch = chamber; pose.ElbowR = 132; pose.ArmRSpread = -18;
        pose.ArmLPitch = -22 - 14 * faceDrive; pose.ElbowL = 128; pose.ArmLSpread = 10;
      } else {
        pose.ArmLPitch = chamber; pose.ElbowL = 132; pose.ArmLSpread = 18;
        pose.ArmRPitch = -22 - 14 * faceDrive; pose.ElbowR = 128; pose.ArmRSpread = -10;
      }
    } else {
      pose.ArmLPitch = input.tagArmL;
      pose.ElbowL = input.tagElbowL;
      pose.ArmLSpread = input.tagSpreadL;
      if (input.isBellyPunch || input.keepsBellyPunchArm) {
        const counter = input.isBellyPunch ? input.bellyPunchDrive * input.punchPoseWeight : 0;
        pose.ArmLPitch += lerp(-12, 18, counter);
        pose.ElbowL += lerp(16, -15, counter);
        pose.ArmLSpread += lerp(-4, 8, counter);
        pose.ShoulderLOffset = new THREE.Vector3(0, 0.014 * counter, lerp(0.012, -0.052, counter));
      }
    }
  }
}

/** 押し込み・突き飛ばし（C# の BuildPushPose）。 */
function buildPushPose(pose: PoseTarget, input: HoldPoseInput, restY: number): void {
  if (!input.isPushing) return;
  const time = input.pushElapsed;
  const reach = smooth(Mathf.inverseLerp(0.03, PushContactSeconds, time));
  const release = smooth(Mathf.inverseLerp(0.19, 0.36, time));
  const shoveDrive = reach * (1 - release);
  const load = Math.sin(Math.PI * clamp(time / PushContactSeconds, 0, 1));
  pose.ArmRPitch = pose.ArmLPitch = lerp(-36, -77, shoveDrive);
  pose.ElbowR = pose.ElbowL = lerp(70, 12, shoveDrive);
  pose.ArmRSpread = -10; pose.ArmLSpread = 10;
  pose.TorsoPitch = 5 + 6 * load - 26 * shoveDrive;
  pose.HipsY = restY - 0.09 * load - 0.055 * shoveDrive;
  pose.HipsZ += 0.14 * shoveDrive - 0.06 * load;
  pose.LegRPitch = lerp(4, -28, shoveDrive);
  pose.LegLPitch = lerp(12, 23, shoveDrive);
  pose.KneeR = 17 + 20 * shoveDrive + 15 * load;
  pose.KneeL = 18 + 18 * load;
}

/** 受け止めと引き渡し（C# の BuildCatchPose）。 */
function buildCatchPose(pose: PoseTarget, input: HoldPoseInput,
  hold: PlayerGrapple<any> | null, _restY: number): void {
  if (input.isCatching) {
    const impact = input.catchImpact;
    pose.ArmRPitch = pose.ArmLPitch = lerp(-58, -44, impact);
    pose.ElbowR = pose.ElbowL = lerp(60, 78, impact);
    pose.ArmRSpread = -lerp(24, 11, impact);
    pose.ArmLSpread = -pose.ArmRSpread;
    pose.TorsoPitch += 24 * impact - 6;
    pose.HipsZ -= 0.04 + 0.045 * impact;
    pose.HipsY -= 0.03 + 0.06 * impact;
    pose.LegLPitch += 13 * impact;
    pose.KneeR += 8 + 16 * impact;
    pose.KneeL += 8 + 10 * impact;
    if (hold) {
      const guide = Math.sin(Math.PI * hold.handOffTurn);
      pose.ArmRPitch -= 18 * guide;
      pose.ElbowR += 16 * guide;
      pose.ArmLPitch += 14 * guide;
      pose.LegRPitch -= 12 * guide;
    }
  } else if (hold?.isHandingOff && hold.captor !== null) {
    const ready = smooth(Mathf.inverseLerp(1.20, 1.85, hold.recoveryStep));
    pose.ArmRPitch = pose.ArmLPitch = lerp(-8, -52, ready);
    pose.ElbowR = pose.ElbowL = lerp(18, 40, ready);
    pose.ArmRSpread = -lerp(8, 23, ready);
    pose.ArmLSpread = -pose.ArmRSpread;
  } else if (hold?.isHandingOff && input.isHandOffLocked && !input.isPushing) {
    pose.ArmRPitch = pose.ArmLPitch = -20;
    pose.ElbowR = pose.ElbowL = 42;
    pose.TorsoPitch = 0;
    pose.HipsZ = 0;
  }
}

/** ベアハッグと押さえつけ（C# の BuildHugPinPose）。 */
function buildHugPinPose(pose: PoseTarget, input: HoldPoseInput,
  hold: PlayerGrapple<any> | null, restY: number): void {
  if (input.isBearHugging) {
    const progress = hold ? clamp(hold.progress, 0, 1) : 0;
    const lift = hold?.liftPulse ?? 0;
    const squeeze = hold?.squeezePulse ?? 0;
    const yank = hold?.pullPulse ?? 0;
    pose.TorsoPitch += lerp(8, -4, progress) - 4 * lift + 2 * squeeze - 7 * yank;
    pose.HeadPitch += 8 * squeeze;
    pose.HipsZ += 0.05 + 0.02 * squeeze - 0.03 * yank;
    pose.HipsY += 0.03 * lift - 0.03 + 0.02 * yank;
    pose.KneeR += 8 - 4 * lift + 5 * yank;
    pose.KneeL += 8 - 4 * lift + 5 * yank;
  }
  if (input.isPinning) {
    const progress = hold ? clamp(hold.progress, 0, 1) : 0;
    const prep = input.pinKneePrep;
    const lanePrep = input.isWallPinning ? 0 : prep;
    pose.TorsoPitch += lerp(12, -6, progress) - 8 * lanePrep;
    pose.HipsY -= 0.06 + 0.03 * lanePrep;
    pose.KneeR += 10 + 12 * prep;
    pose.KneeL += 10 + 12 * prep;
    pose.LegLPitch += 16 * prep;

    if (input.isWallPinning) {
      pose.TorsoPitch += 9;
      pose.HipsZ += 0.06;
      const reachDown = hold ? hold.session.wallSlideWeight * hold.session.wallGripWeight : 0;
      pose.HipsY -= 0.14 * reachDown;
      pose.TorsoPitch += 17 * reachDown;
      pose.KneeR += 22 * reachDown;
      pose.KneeL += 22 * reachDown;
    }

    const knee = hold?.kneePulse ?? 0;
    if (knee > 0) {
      const leftKnee = !input.cameraOnRight;
      pose.HipsY += 0.02 * knee;
      const wallKnee = input.isWallPinning;
      if (wallKnee) pose.HipsY -= 0.26 * knee;
      pose.HipsZ += (wallKnee ? 0 : 0.08) * knee;
      const raise = wallKnee ? 70 : 105;
      const swing = wallKnee ? -85 : -115;
      if (leftKnee) {
        pose.HipsX += 0.10 * knee;
        pose.KneeL += raise * knee;
        pose.LegLPitch += swing * knee;
        pose.KneeR += 8 * knee;
      } else {
        pose.HipsX -= 0.10 * knee;
        pose.KneeR += raise * knee;
        pose.LegRPitch += swing * knee;
        pose.KneeL += 8 * knee;
      }
    }
  }
  void restY;
}

/** 壁の二体がかりの締め（C# の BuildWallSplitKneePose）。 */
function buildWallSplitKneePose(pose: PoseTarget, _input: HoldPoseInput, w: WallKneeInput): void {
  const { coil, thrust, kick, leftKnee } = w;
  if (coil <= 0 && thrust <= 0) return;
  pose.LegsExact = false;
  const prep = coil * (1 - thrust);
  pose.HipsY -= (kick ? 0.08 : 0.22) * coil * (1 - 0.5 * thrust);
  pose.TorsoPitch += (kick ? -8 : 14) * thrust - 6 * prep;
  const raise = (kick ? 8 : 90) * thrust + (kick ? 0 : 14) * prep;
  const swing = (kick ? -92 : -105) * thrust - 10 * prep;
  if (leftKnee) {
    pose.HipsX += 0.10 * coil;
    pose.KneeL += raise;
    pose.LegLPitch += swing;
    pose.KneeR += 10 * coil;
  } else {
    pose.HipsX -= 0.10 * coil;
    pose.KneeR += raise;
    pose.LegRPitch += swing;
    pose.KneeL += 10 * coil;
  }
}

