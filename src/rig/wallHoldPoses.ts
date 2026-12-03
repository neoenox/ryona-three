// WallSplitArm / OverheadHoldPose / WallAssistPose / BearHugPose の移植。
// 式・定数は C# を逐語で写す。Unity の Transform / Camera 依存は入力値（Object3D / Vector3）で受け取る。
import * as THREE from 'three';
import { Mathf } from '../unity/math';
import type { EnemyJoints } from './enemyFigure';
import { solveTwoBone, settleElbowHinge, braceHoldUpperBody, GripPullback } from './holdPoseIk';

const clamp01 = Mathf.clamp01;
const smooth = (t: number) => Mathf.smoothStep(0, 1, t);
const vup = new THREE.Vector3(0, 1, 0);
const vright = new THREE.Vector3(1, 0, 0);

/** 彼女側の骨（ProceduralRig のうち HoldPose が読む部分）。 */
export interface TargetRig {
  LHand: THREE.Object3D | null;
  RHand: THREE.Object3D | null;
  LLowerArm: THREE.Object3D | null;
  RLowerArm: THREE.Object3D | null;
  LUpperArm: THREE.Object3D | null;
  RUpperArm: THREE.Object3D | null;
  Head: THREE.Object3D | null;
  Spine: THREE.Object3D | null;
  Chest: THREE.Object3D | null;
  right: THREE.Vector3;
  up: THREE.Vector3;
  forward: THREE.Vector3;
}

/** 腕を狙いへ向け、重みで元の姿勢へ戻す（各 Pose に共通の処理）。grip=true の掴む腕は、拳が彼女の手首を包む位置へ狙いを手前へ引く。 */
function aimArm(joints: EnemyJoints, left: boolean, goal: THREE.Vector3,
  pole: THREE.Vector3, bendAxis: THREE.Vector3, weight: number, grip = false): void {
  if (weight <= 0) return;
  const upper = left ? joints.shoulderL : joints.shoulderR;
  const elbow = left ? joints.elbowL : joints.elbowR;
  const wrist = left ? joints.wristL : joints.wristR;
  const prevUpper = upper.quaternion.clone();
  const prevElbow = elbow.quaternion.clone();
  solveTwoBone(upper, elbow, wrist, goal, pole, bendAxis, grip ? GripPullback : 0);
  settleElbowHinge(upper, elbow, wrist);
  // three.js の slerpQuaternions は先に自分を qa で上書きするので、qb に自分自身（upper.quaternion）を渡すと結果が常に qa（元の姿勢）になる。
  // 狙った回転は先に複製してから渡す（以前は上腕の IK の結果が捨てられ、壁の腕が狙いへ向かなかった）。
  const aimedUpper = upper.quaternion.clone();
  const aimedElbow = elbow.quaternion.clone();
  upper.quaternion.slerpQuaternions(prevUpper, aimedUpper, clamp01(weight));
  elbow.quaternion.slerpQuaternions(prevElbow, aimedElbow, clamp01(weight));
}

// ------------------------------------------------------------------ WallSplitArm

/**
 * 打たない間の空き手（Guard）と、パンチの溜め位置。同じ点を使う（溜めから構えへ戻るときに手が跳ばない）。
 *
 * 以前は up 1.00 / front 0.56 / 側方 0.30 だった。肩の高さが彼女の頭と同じなので、
 * 側方 0.30（相手の中心寄り）へ構えると上腕〜前腕が彼女の顔の前を横切っていた（実測）。
 * 手を脇へ下げ、彼女から見て外側（敵自身の側）へ張り出す。
 */
function wallSplitChamber(her: THREE.Vector3, front: THREE.Vector3, side: number): THREE.Vector3 {
  return her.clone().addScaledVector(vup, 0.90).addScaledVector(front, 0.46)
    .addScaledVector(vright, side * 0.52);
}

/** 二体がかりの腹パン。拳が届く時刻 = ダメージが入る時刻。 */
export function wallSplitPunch(joints: EnemyJoints, left: boolean, her: THREE.Vector3,
  front: THREE.Vector3, side: number, age: number, windupSeconds: number, weight: number,
  bodyRight: THREE.Vector3, face = false, faceTarget: THREE.Vector3 | null = null,
  torso: { pitch: number; yaw: number; roll: number; headPitch: number } | null = null): void {
  let windup = wallSplitChamber(her, front, side);
  let belly = her.clone().addScaledVector(vup, 0.88).addScaledVector(front, 0.12);
  if (face) {
    belly = faceTarget ?? her.clone().addScaledVector(vup, 1.45).addScaledVector(front, 0.12);
    windup = belly.clone().addScaledVector(vup, -0.12).addScaledVector(front, 0.44)
      .addScaledVector(vright, side * 0.30);
  }
  const reach = Math.max(0.02, windupSeconds);
  const start = reach - 0.10;
  const back = reach + 0.18;
  const drive = age <= reach
    ? clamp01((age - start) / 0.10)
    : 1 - clamp01((age - reach) / Math.max(0.01, back - reach));
  const punch = smooth(drive) * weight;
  const goal = windup.clone().lerp(belly, smooth(drive));

  if (torso) braceHoldUpperBody(joints, -22 * punch, side * 6 * punch, 6 * punch, torso, -side * 22 * punch);

  const upper = left ? joints.shoulderL : joints.shoulderR;
  const pole = upper.getWorldPosition(new THREE.Vector3()).addScaledVector(vup, -0.40)
    .addScaledVector(front, 0.10);
  aimArm(joints, left, goal, pole, bodyRight, weight);
}

/** 力を抜いた腕（3 人がかりで手を離した側）。 */
export function wallSplitRelax(joints: EnemyJoints, left: boolean, weight: number,
  bodyRight: THREE.Vector3, bodyForward: THREE.Vector3): void {
  if (weight <= 0.001) return;
  const upper = left ? joints.shoulderL : joints.shoulderR;
  const pos = upper.getWorldPosition(new THREE.Vector3());
  const outward = bodyRight.clone().multiplyScalar(left ? -1 : 1);
  const goal = pos.clone().addScaledVector(vup, -0.62).addScaledVector(outward, 0.10)
    .addScaledVector(bodyForward, 0.10);
  const pole = pos.clone().addScaledVector(vup, -0.30).addScaledVector(outward, 0.30)
    .addScaledVector(bodyForward, -0.25);
  aimArm(joints, left, goal, pole, bodyRight, weight);
}

/** 打たない間の空き手。脇へ下ろして構える。脇を締めず、肘も彼女の顔の線から外へ逃がす。 */
export function wallSplitGuard(joints: EnemyJoints, left: boolean, her: THREE.Vector3,
  front: THREE.Vector3, side: number, weight: number, bodyRight: THREE.Vector3): void {
  const goal = wallSplitChamber(her, front, side);
  const upper = left ? joints.shoulderL : joints.shoulderR;
  // 肘は真下ではなく彼女から見て外側（敵自身の側）へ開く。前に出すと肘が彼女の顔の前に残る。
  const pole = upper.getWorldPosition(new THREE.Vector3()).addScaledVector(vup, -0.42)
    .addScaledVector(vright, side * 0.34).addScaledVector(front, 0.04);
  aimArm(joints, left, goal, pole, bodyRight, weight);
}

// ------------------------------------------------------------------ OverheadHoldPose

/** 壁の手首固定。彼女の手首（貼り付き後は前腕寄り）へ、押さえ役の両腕を合わせる。 */
export function solveOverheadHold(joints: EnemyJoints, rig: TargetRig, hold: {
  wallGripWeight: number; wallRestraintWeight: number; wallAdhereWeight: number;
  wallTossLower: number; isWallToss: boolean; wallPhase: number;
  wallSplitWeight: number; wallSplitWeightR: number; wallGangWeight: number;
  splitPunchAgeOf(who: unknown): number; splitFaceOf(who: unknown): boolean;
  splitWindupOf(who: unknown): number;
}, who: unknown, myPos: THREE.Vector3, herPos: THREE.Vector3, herForward: THREE.Vector3,
  bodyRight: THREE.Vector3, time: number, torso: { pitch: number; yaw: number; roll: number; headPitch: number } | null): void {
  const weight = hold.wallGripWeight;
  if (weight <= 0 || !rig.LHand || !rig.RHand) return;

  const lift = hold.isWallToss ? 1 - hold.wallTossLower : hold.wallRestraintWeight;
  const adhere = hold.wallAdhereWeight;
  const gripL = rig.LHand.position.clone();
  const gripR = rig.RHand.position.clone();
  if (adhere > 0) {
    if (rig.LLowerArm) gripL.lerp(rig.LLowerArm.position, 0.22 * adhere);
    if (rig.RLowerArm) gripR.lerp(rig.RLowerArm.position, 0.22 * adhere);
  }
  const split = Math.max(hold.wallSplitWeight, hold.wallSplitWeightR);
  const gang = hold.wallGangWeight;
  // 一人で両手首を持つ間は左右を交差させない（交差すると前腕が彼女の顔の前を横切る）。二体がかりでは元の持ち方へ戻す。
  const herL = gripR.clone().lerp(gripL, 1 - split);
  const herR = gripL.clone().lerp(gripR, 1 - split);
  solveArmStaged(joints, true, herL, weight * (1 - split), lift, adhere, bodyRight);
  solveArmStaged(joints, false, herR, weight * (1 - gang), lift, adhere, bodyRight);

  if (split > 0.001) {
    const front = herForward.clone().setY(0).normalize();
    const herSide = myPos.x >= herPos.x ? 1 : -1;
    const punchAge = hold.splitPunchAgeOf(who);
    const facePunch = hold.splitFaceOf(who);
    if (punchAge >= 0) {
      wallSplitPunch(joints, true, herPos, front, herSide, punchAge,
        hold.splitWindupOf(who), split, bodyRight, facePunch,
        facePunch && rig.Head ? rig.Head.position.clone().addScaledVector(front, 0.10) : null, torso);
    } else {
      wallSplitGuard(joints, true, herPos, front, herSide, split, bodyRight);
    }
    if (gang > 0.001) wallSplitGuard(joints, false, herPos, front, herSide, gang, bodyRight);
  }

  if (weight >= 0.99 && adhere <= 0.01) {
    if (rig.LUpperArm && rig.LLowerArm && rig.LHand) settleWrist(rig.LUpperArm, rig.LLowerArm, rig.LHand, joints.wristR, rig.right.clone().negate());
    if (rig.RUpperArm && rig.RLowerArm && rig.RHand) settleWrist(rig.RUpperArm, rig.RLowerArm, rig.RHand, joints.wristL, rig.right);
  }
  void time;
}

/** OverheadHoldPose.Solve: 肘は外へ開き、壁へ押し込むときは下げて体重を乗せる。 */
function solveArmStaged(joints: EnemyJoints, left: boolean, goal: THREE.Vector3,
  weight: number, lift: number, press: number, bodyRight: THREE.Vector3): void {
  const upper = left ? joints.shoulderL : joints.shoulderR;
  const pos = upper.getWorldPosition(new THREE.Vector3());
  const outward = bodyRight.clone().multiplyScalar(left ? -1 : 1);
  const pole = pos.clone()
    .addScaledVector(vup, Mathf.lerp(-0.40, 0.55, lift))
    .addScaledVector(outward, Mathf.lerp(0.45, 0.30, press))
    .addScaledVector(vup, -0.18 * press);
  aimArm(joints, left, goal, pole, bodyRight, weight, true);
}

/** 彼女の手首を、敵の手首が届いた位置へ寄せる（接触を保つ）。 */
function settleWrist(upper: THREE.Object3D, elbow: THREE.Object3D, hand: THREE.Object3D,
  captorWrist: THREE.Object3D, outward: THREE.Vector3): void {
  if (hand.position.distanceToSquared(captorWrist.position) <= 0.000625) return;
  const pole = elbow.position.clone().addScaledVector(outward, 0.20);
  solveTwoBone(upper, elbow, hand, captorWrist.position, pole, outward);
}

// ------------------------------------------------------------------ WallAssistPose

/** 二人目（アシスト）。左手で彼女の右前腕を掴み、右手で腹を打つ。 */
export function solveWallAssist(joints: EnemyJoints, rig: TargetRig, hold: {
  wallSplitWeight: number; wallSplitWeightR: number; wallAssistGrip: number;
  wallGangWeight: number; third: unknown;
  splitPunchAgeOf(who: unknown): number; splitFaceOf(who: unknown): boolean;
  splitWindupOf(who: unknown): number;
}, who: unknown, myPos: THREE.Vector3, herPos: THREE.Vector3, herForward: THREE.Vector3,
  bodyRight: THREE.Vector3, torso: { pitch: number; yaw: number; roll: number; headPitch: number } | null): void {
  const split = Math.max(hold.wallSplitWeight, hold.wallSplitWeightR);
  const gripWeight = hold.wallAssistGrip;
  if (split <= 0.001 && gripWeight <= 0.001) return;
  const gang = hold.wallGangWeight;
  const front = herForward.clone().setY(0).normalize();
  const side = myPos.x >= herPos.x ? 1 : -1;

  if (hold.third !== who) {
    if (rig.RHand && rig.RLowerArm) {
      const grip = rig.RHand.position.clone().lerp(rig.RLowerArm.position, 0.25)
        .addScaledVector(vup, 0.02);
      const upper = joints.shoulderL;
      const outward = bodyRight.clone().negate();
      const pole = upper.getWorldPosition(new THREE.Vector3()).addScaledVector(outward, 0.55)
        .addScaledVector(vup, -0.30);
      aimArm(joints, true, grip, pole, bodyRight, Math.max(split, gripWeight * 0.9) * (1 - gang), true);
    }
    if (gang > 0.001) wallSplitGuard(joints, true, herPos, front, side, gang, bodyRight);
  } else {
    wallSplitRelax(joints, true, Math.max(split, gripWeight * 0.9), bodyRight, front);
  }

  const punchAge = hold.splitPunchAgeOf(who);
  const facePunch = hold.splitFaceOf(who);
  if (punchAge >= 0) {
    wallSplitPunch(joints, false, herPos, front, side, punchAge,
      hold.splitWindupOf(who), split, bodyRight, facePunch,
      facePunch && rig.Head ? rig.Head.position.clone().addScaledVector(front, 0.10) : null, torso);
  } else {
    wallSplitGuard(joints, false, herPos, front, side, split, bodyRight);
  }
}

// ------------------------------------------------------------------ BearHugPose

/** ベアハッグ。両腕を彼女の上腕の外から背中へ回し、胴と腕をまとめて抱える。 */
export function solveBearHug(joints: EnemyJoints, rig: TargetRig, hold: {
  liftPulse: number; squeezePulse: number; pullPulse: number;
  frontEscapePoseWeight: number; frontEscapeEffort: number; strugglePulse: number;
}, height: number, playerPos: THREE.Vector3, playerUp: THREE.Vector3,
  playerRight: THREE.Vector3, playerForward: THREE.Vector3, time: number): void {
  const center = rig.Spine && rig.Chest
    ? rig.Spine.position.clone().lerp(rig.Chest.position, 0.80)
    : playerPos.clone().addScaledVector(playerUp, 1.17);
  center.addScaledVector(playerForward, -0.098);

  const lift = hold.liftPulse, squeeze = hold.squeezePulse, yank = hold.pullPulse;
  const waiting = hold.frontEscapePoseWeight;
  const struggle = Mathf.lerp(hold.strugglePulse, hold.frontEscapeEffort, waiting);
  const effort = clamp01(0.85 * squeeze + 0.55 * struggle + 0.2 * yank + 0.28 * waiting);
  const tremor = Math.sin(time * 31) * 0.008 * squeeze;
  const pull = playerUp.clone().multiplyScalar(0.035 * lift + 0.028 * squeeze + tremor)
    .addScaledVector(playerForward, 0.025 * yank);
  const spread = Mathf.lerp(0.088, 0.076, squeeze);

  wrapArm(joints, true, rig, center.clone().add(pull), spread, playerRight, playerUp);
  wrapArm(joints, false, rig, center.clone().add(pull), spread, playerRight, playerUp);
}

/** 相手の上腕を基準に、外側から包む。 */
function wrapArm(joints: EnemyJoints, left: boolean, rig: TargetRig, behind: THREE.Vector3,
  spread: number, playerRight: THREE.Vector3, playerUp: THREE.Vector3): void {
  const upper = left ? joints.shoulderL : joints.shoulderR;
  const elbow = left ? joints.elbowL : joints.elbowR;
  const wrist = left ? joints.wristL : joints.wristR;
  const ps = left ? rig.RUpperArm : rig.LUpperArm;
  const pe = left ? rig.RLowerArm : rig.LLowerArm;
  if (!ps || !upper || !elbow || !wrist) return;
  const arm = pe ? ps.position.clone().lerp(pe.position, 0.55) : ps.position.clone();
  // ゲーム側の herRight は three 空間では彼女の左側を向く（x が鏡像）。Unity の WrapArm と同じ側へ肘を出すには、そのまま使う。
  const outward = playerRight.clone().multiplyScalar(left ? 1 : -1);
  const pole = upper.getWorldPosition(new THREE.Vector3()).lerp(arm, 0.45)
    .addScaledVector(outward, 0.80).addScaledVector(playerUp, 0.15);
  solveTwoBone(upper, elbow, wrist, behind.clone().addScaledVector(outward, spread), pole, playerUp);
  settleElbowHinge(upper, elbow, wrist);
}
