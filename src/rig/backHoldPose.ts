// BackHoldPose.cs の移植。背面拘束中、拳を彼女の顔/腹へ向け、両腕を脇の下へ回す。
// 式・定数は C# を逐語で写す。Unity の Transform / Animator 依存は入力値で受け取る。
import * as THREE from 'three';
import { Mathf } from '../unity/math';
import { EnemyPhase, AttackId, PunchZone } from '../game/enemyBrain';
import { GrappleKind } from '../core';
import type { EnemyJoints } from './enemyFigure';
import { solveTwoBone, settleElbowHinge, GripPullback } from './holdPoseIk';

const clamp01 = Mathf.clamp01;
const smooth = (t: number) => Mathf.smoothStep(0, 1, t);

/** 1 フレームぶんの入力（EnemyBrain / CharacterAnimator / PlayerGrapple から組み立てる）。 */
export interface BackHoldInput {
  punchPoseWeight: number;
  keepsBellyPunchArm: boolean;
  isPreparingGrab: boolean;
  windup: number;
  heldThrowPull: number;
  isPreparingFrontGrab: boolean;
  isPushing: boolean;
  pushElapsed: number;
  isHolding: boolean;
  isCatching: boolean;
  isHandOffLocked: boolean;
  isTagPunch: boolean;
  isTagFacePunch: boolean;
  usesLeftPunch: boolean;
  zone: PunchZone;
  bodyTargetBias: number;
  tagFacePower: number;
  isBellyPunch: boolean;
  bellySinkDrive: number;
  bellyPunchDrive: number;
  phase: EnemyPhase;
  attack: AttackId;
  /** タッグ顔パンチの外側方向（彼女の顔の外を通る弧）。 */
  tagFaceOutside: THREE.Vector3;
  /** 被弾側のアニメータの値（無ければ 0）。 */
  heldBellyPunchFold: number;
  debugTorsoPitch: number;
  heldFacePunchFlick: number;
  heldBellyCaptorLift: number;
  heldFaceCaptorBrace: number;
  heldFacePunchImpulse: number;
  heldComboDangle: number;
  finisherHoistWeight: number;
  /** 彼女側の位置・向き・骨。 */
  herPos: THREE.Vector3;
  herForward: THREE.Vector3;
  herRight: THREE.Vector3;
  head: THREE.Vector3;
  neck: THREE.Vector3 | null;
  hips: THREE.Vector3 | null;
  upperArmL: THREE.Vector3;
  upperArmR: THREE.Vector3;
  lowerArmL: THREE.Vector3 | null;
  lowerArmR: THREE.Vector3 | null;
  /** 拳の狙い（EnemyBrain.PunchTarget 相当）。 */
  punchTarget: THREE.Vector3;
  /** 拘束の種類と掴み重み、受け渡しのグリップ。 */
  grappleKind: GrappleKind | null;
  grabContactWeight: number;
  pinHandOffGrip: number;
  handOffTurn: number;
  catchImpact: number;
  grabCaptorIsMe: boolean;
  height: number;
  dt: number;
  time: number;
}

/** BackHoldPose の内部状態（溜め・命中角度・左右フェード）。 */
export interface BackHoldState {
  faceChamberLocal: THREE.Vector3 | null;
  faceContactShoulder: THREE.Quaternion | null;
  faceContactElbow: THREE.Quaternion | null;
  hasLastBellyPose: boolean;
  lastBellyLeft: boolean;
  lastBellyUpper: THREE.Quaternion;
  lastBellyElbow: THREE.Quaternion;
  prevBellyFadeLeft: boolean;
  prevBellyFadeUpper: THREE.Quaternion;
  prevBellyFadeElbow: THREE.Quaternion;
  prevBellyFade: number;
}

export function newBackHoldState(): BackHoldState {
  const id = () => new THREE.Quaternion();
  return {
    faceChamberLocal: null, faceContactShoulder: null, faceContactElbow: null,
    hasLastBellyPose: false, lastBellyLeft: false,
    lastBellyUpper: id(), lastBellyElbow: id(),
    prevBellyFadeLeft: false, prevBellyFadeUpper: id(), prevBellyFadeElbow: id(),
    prevBellyFade: 0,
  };
}

const step = (joints: EnemyJoints, state: BackHoldState, input: BackHoldInput,
  myPos: THREE.Vector3, myRight: THREE.Vector3, myForward: THREE.Vector3,
  myUp: THREE.Vector3): void => {
  // --- 拳の狙い ---
  if (input.punchPoseWeight > 0 || input.keepsBellyPunchArm) aimPunch(joints, state, input, myRight, myForward, myUp);
  else { state.hasLastBellyPose = false; state.prevBellyFade = 0; }

  // 腹パンの左右切り替えを 0.12 秒でフェード
  if (state.prevBellyFade > 0) {
    state.prevBellyFade = Mathf.moveTowards(state.prevBellyFade, 0, input.dt / 0.12);
    const upper = state.prevBellyFadeLeft ? joints.shoulderL : joints.shoulderR;
    const elbow = state.prevBellyFadeLeft ? joints.elbowL : joints.elbowR;
    if (state.prevBellyFade > 0) {
      upper.quaternion.slerp(state.prevBellyFadeUpper, state.prevBellyFade);
      elbow.quaternion.slerp(state.prevBellyFadeElbow, state.prevBellyFade);
    }
  }

  // 掴みかけ・投げの引き込み
  const grabGrip = input.isPreparingGrab
    ? Mathf.inverseLerp(0.65, 0.95, input.windup) : input.heldThrowPull;
  if (grabGrip > 0) {
    const front = input.isPreparingFrontGrab || input.heldThrowPull > 0;
    aimShoulderGrip(joints, false, front ? input.upperArmR : input.upperArmL, grabGrip, myRight, myForward, myUp);
    aimShoulderGrip(joints, true, front ? input.upperArmL : input.upperArmR, grabGrip, myRight, myForward, myUp);
  }

  // 押し出し
  if (input.isPushing) {
    const t = input.pushElapsed;
    const touch = smooth(Mathf.inverseLerp(0.045, 0.13, t));
    const release = smooth(Mathf.inverseLerp(0.19, 0.28, t));
    const w = touch * (1 - release);
    aimShoulderGrip(joints, false, input.upperArmR, w, myRight, myForward, myUp, true);
    aimShoulderGrip(joints, true, input.upperArmL, w, myRight, myForward, myUp, true);
  }

  if (!input.isHolding && !input.isCatching && !input.isHandOffLocked) return;
  const rearGrip = input.pinHandOffGrip;
  if (rearGrip > 0) {
    aimShoulderGrip(joints, false, input.upperArmR, rearGrip, myRight, myForward, myUp);
    aimShoulderGrip(joints, true, input.upperArmL, rearGrip, myRight, myForward, myUp);
  }
  if (!input.isHolding && !input.isCatching) return;
  if (input.isCatching && input.grabCaptorIsMe) {
    const support = (1 - input.catchImpact) * (1 - smooth(Mathf.clamp01(input.handOffTurn)));
    aimShoulderGrip(joints, false, input.upperArmL, support, myRight, myForward, myUp);
    aimShoulderGrip(joints, true, input.upperArmR, support, myRight, myForward, myUp);
  }
  if (!input.isHolding || input.grappleKind !== GrappleKind.Back) return;

  solveBackHoldArm(joints, input, myPos, myRight, myForward, myUp);
};

/** 肩の付け根近くへ腕を合わせる（C# の AimShoulderGrip）。 */
function aimShoulderGrip(joints: EnemyJoints, left: boolean, shoulder: THREE.Vector3,
  weight: number, myRight: THREE.Vector3, myForward: THREE.Vector3, myUp: THREE.Vector3,
  shove = false): void {
  if (weight <= 0) return;
  const upper = left ? joints.shoulderL : joints.shoulderR;
  const elbow = left ? joints.elbowL : joints.elbowR;
  const wrist = left ? joints.wristL : joints.wristR;
  const side = myRight.clone().multiplyScalar(left ? -1 : 1);
  const goal = shoulder.clone().addScaledVector(side, 0.03).addScaledVector(myForward, -0.04);
  if (shove) goal.addScaledVector(myUp, -0.055).addScaledVector(myForward, -0.035);
  const pole = upper.getWorldPosition(new THREE.Vector3()).addScaledVector(side, 0.25)
    .addScaledVector(myUp, -0.24);
  const prevUpper = upper.quaternion.clone();
  const prevElbow = elbow.quaternion.clone();
  solveTwoBone(upper, elbow, wrist, goal, pole, myRight, GripPullback);
  settleElbowHinge(upper, elbow, wrist);
  const aimedUpper = upper.quaternion.clone();
  const aimedElbow = elbow.quaternion.clone();
  upper.quaternion.slerpQuaternions(prevUpper, aimedUpper, clamp01(weight));
  elbow.quaternion.slerpQuaternions(prevElbow, aimedElbow, clamp01(weight));
}

/** 拳を狙いへ向ける（C# の AimPunch）。 */
function aimPunch(joints: EnemyJoints, state: BackHoldState, input: BackHoldInput,
  myRight: THREE.Vector3, myForward: THREE.Vector3, myUp: THREE.Vector3): void {
  const left = input.usesLeftPunch;
  const upper = left ? joints.shoulderL : joints.shoulderR;
  const elbow = left ? joints.elbowL : joints.elbowR;
  const wrist = left ? joints.wristL : joints.wristR;
  const target = input.punchTarget.clone();
  if (!input.isTagPunch) target.z = (input as { myPosZ?: number }).myPosZ ?? target.z;

  if (input.isTagFacePunch) { aimTagFace(joints, state, upper, elbow, wrist, target, input, myRight, myForward); return; }

  const outside = myRight.clone().multiplyScalar(left ? -1 : 1);
  const toMe = upper.getWorldPosition(new THREE.Vector3()).sub(target);
  toMe.y = 0;
  if (toMe.lengthSq() > 1e-4) toMe.normalize(); else toMe.copy(myForward).negate();

  let end: THREE.Object3D = wrist;
  let goal: THREE.Vector3;
  let pole: THREE.Vector3;
  const keeps = input.keepsBellyPunchArm;
  if (input.isBellyPunch || keeps) {
    if (state.hasLastBellyPose && state.lastBellyLeft !== left) {
      state.prevBellyFadeLeft = state.lastBellyLeft;
      state.prevBellyFadeUpper.copy(state.lastBellyUpper);
      state.prevBellyFadeElbow.copy(state.lastBellyElbow);
      state.prevBellyFade = 1;
    }
    end = left ? joints.fistL : joints.fistR;
    const power = input.isTagPunch ? input.tagFacePower : 1;
    const extraPull = power - 1;
    const upperPos = upper.getWorldPosition(new THREE.Vector3());
    const chamber = upperPos.clone().addScaledVector(outside, 0.08 + 0.04 * extraPull)
      .addScaledVector(myUp, -(0.24 + 0.07 * extraPull))
      .addScaledVector(myForward, 0.18 - 0.09 * extraPull);
    const sink = input.bellySinkDrive;
    const sinkDepth = power > 1.55 ? 0.095 : 0.065;
    const sinkRise = power > 1.55 ? 0.045 : 0.032;
    const contact = target.clone().addScaledVector(input.herForward, 0.13 - sinkDepth * sink)
      .addScaledVector(new THREE.Vector3(0, 1, 0), sinkRise * sink);
    let drive = input.isBellyPunch ? input.bellyPunchDrive : 0;
    let weight = input.punchPoseWeight;
    if (keeps) {
      if (input.phase === EnemyPhase.Recover) drive *= weight;
      weight = input.phase === EnemyPhase.Windup && input.isBellyPunch
        ? smooth(clamp01(input.windup / 0.16)) : 1;
    }
    goal = chamber.clone().lerp(contact, clamp01(drive));
    pole = upperPos.clone().addScaledVector(outside, 0.12).addScaledVector(myUp, -0.52);
    applyIK(upper, elbow, end, goal, pole, myRight, weight);
    state.hasLastBellyPose = true;
    state.lastBellyLeft = left;
    state.lastBellyUpper.copy(upper.quaternion);
    state.lastBellyElbow.copy(elbow.quaternion);
  } else {
    state.hasLastBellyPose = false;
    const reach = input.zone === PunchZone.Face ? 0.09 : -0.03;
    goal = target.clone().addScaledVector(toMe, reach);
    const down = input.zone === PunchZone.Face ? 0.30 : 0.50;
    pole = upper.getWorldPosition(new THREE.Vector3()).addScaledVector(myUp, -down)
      .addScaledVector(myRight, 0.20);
    applyIK(upper, elbow, end, goal, pole, myRight, input.punchPoseWeight);
  }
}

/** タッグ顔面パンチ: 溜め→弧→頬へ。弧は重みの 2 乗で当たる瞬間に速くする。 */
function aimTagFace(joints: EnemyJoints, state: BackHoldState, upper: THREE.Group, elbow: THREE.Group,
  wrist: THREE.Group, target: THREE.Vector3, input: BackHoldInput,
  myRight: THREE.Vector3, myForward: THREE.Vector3): void {
  const w = clamp01(input.punchPoseWeight);
  if (w < 0.04) { state.faceChamberLocal = null; state.faceContactShoulder = null; }
  if (input.phase === EnemyPhase.Recover) {
    if (state.faceContactShoulder && state.faceContactElbow) {
      const back = 1 - w;
      upper.quaternion.slerp(state.faceContactShoulder, back);
      elbow.quaternion.slerp(state.faceContactElbow, back);
    }
    return;
  }
  const s = w * w;
  const fist = input.usesLeftPunch ? joints.fistL : joints.fistR;
  const pos = upper.getWorldPosition(new THREE.Vector3());
  if (!state.faceChamberLocal) state.faceChamberLocal = fist.position.clone();
  const chamber = state.faceChamberLocal.clone();
  const arc = pos.clone().addScaledVector(myForward, 0.20)
    .addScaledVector(input.tagFaceOutside, 0.30).addScaledVector(new THREE.Vector3(0, 1, 0), 0.08);
  const toHead = target.clone().sub(pos);
  let contact = target.clone().addScaledVector(toHead.normalize(), -0.17)
    .addScaledVector(input.tagFaceOutside, 0.02);
  const cf = contact.clone().sub(pos);
  const cd = cf.length();
  if (cd < 0.34) contact = pos.clone().addScaledVector(cd > 1e-4 ? cf.divideScalar(cd) : myForward, 0.34);
  const point = chamber.clone().multiplyScalar((1 - s) * (1 - s))
    .addScaledVector(arc, 2 * (1 - s) * s).addScaledVector(contact, s * s);
  const pole = pos.clone().addScaledVector(input.tagFaceOutside, 0.42)
    .addScaledVector(new THREE.Vector3(0, 1, 0), 0.18).addScaledVector(myForward, 0.04);
  solveTwoBone(upper, elbow, wrist, point, pole, myRight);
  settleElbowHinge(upper, elbow, wrist);
  if (w > 0.985) {
    state.faceContactShoulder = upper.quaternion.clone();
    state.faceContactElbow = elbow.quaternion.clone();
  }
}

function applyIK(upper: THREE.Group, elbow: THREE.Group, end: THREE.Object3D,
  goal: THREE.Vector3, pole: THREE.Vector3, bendAxis: THREE.Vector3, weight: number): void {
  const prevUpper = upper.quaternion.clone();
  const prevElbow = elbow.quaternion.clone();
  solveTwoBone(upper, elbow, end, goal, pole, bendAxis);
  settleElbowHinge(upper, elbow, end);
  const aimedUpper = upper.quaternion.clone();
  const aimedElbow = elbow.quaternion.clone();
  upper.quaternion.slerpQuaternions(prevUpper, aimedUpper, clamp01(weight));
  elbow.quaternion.slerpQuaternions(prevElbow, aimedElbow, clamp01(weight));
}

/** 背面拘束の腕を彼女の脇の下へ回す（C# の Solve）。 */
function solveBackHoldArm(joints: EnemyJoints, input: BackHoldInput,
  myPos: THREE.Vector3, myRight: THREE.Vector3, myForward: THREE.Vector3, myUp: THREE.Vector3): void {
  for (const left of [false, true]) {
    const upper = left ? joints.shoulderL : joints.shoulderR;
    const elbow = left ? joints.elbowL : joints.elbowR;
    const wrist = left ? joints.wristL : joints.wristR;
    const shoulder = left ? input.upperArmL : input.upperArmR;
    const side = left ? -1 : 1;
    const span = input.upperArmR.clone().sub(input.upperArmL);
    span.y = 0;
    const torsoRight = span.lengthSq() > 1e-4 ? span.normalize() : input.herRight;
    const torsoForward = new THREE.Vector3().crossVectors(torsoRight, new THREE.Vector3(0, 1, 0));
    const belly = input.heldBellyPunchFold;
    const face = input.heldFacePunchFlick;
    const lift = Math.max(input.heldBellyCaptorLift, input.finisherHoistWeight * 0.72);
    const duck = input.heldFacePunchImpulse * input.heldFaceCaptorBrace;
    const dangle = input.heldComboDangle * (1 - 0.65 * input.finisherHoistWeight);
    let goal = shoulder.clone()
      .addScaledVector(torsoForward, 0.03 - 0.015 * dangle)
      .addScaledVector(torsoRight, side * 0.08)
      .addScaledVector(new THREE.Vector3(0, 1, 0), -(0.14 + 0.015 * belly + 0.02 * face + 0.015 * duck));
    let pole = shoulder.clone().addScaledVector(myUp, -(0.36 - 0.04 * dangle))
      .addScaledVector(torsoRight, side * 0.16)
      .addScaledVector(torsoForward, -0.04 + 0.02 * dangle);
    goal.lerp(shoulder.clone().addScaledVector(myForward, -0.045), clamp01(input.grabContactWeight));
    goal.addScaledVector(new THREE.Vector3(0, 1, 0), 0.055 * lift)
      .addScaledVector(torsoForward, -0.025 * (1 - 0.6 * dangle) * lift);
    pole.lerp(upper.getWorldPosition(new THREE.Vector3()).addScaledVector(myRight, side * 0.25)
      .addScaledVector(myUp, -0.24), clamp01(input.grabContactWeight));
    solveTwoBone(upper, elbow, wrist, goal, pole, myRight, GripPullback);
    settleElbowHinge(upper, elbow, wrist);
  }
  void myPos;
}

export { step };
