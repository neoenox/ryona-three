// 各 HoldPose 群の共通 IK と、最初の 3 つ（AnkleHoldPose / WallKneeStrikePose / EnemyFigure.HoldPose）の移植。
// 式・定数は C# を逐語で写す。Unity の Transform / カメラ依存は入力値で受け取る。
import * as THREE from 'three';
import { Mathf } from '../unity/math';
import { GrappleKind } from '../core';
import type { EnemyJoints } from './enemyFigure';

const clamp01 = Mathf.clamp01;
const smooth = (t: number) => Mathf.smoothStep(0, 1, t);
const vup = new THREE.Vector3(0, 1, 0);

/**
 * ワールドの回転差 delta を、ノードへ掛ける（C# の `transform.rotation = delta * transform.rotation`）。
 * three.js の quaternion は親の局所なので、親のワールド回転で共役にしてから掛ける（親が回っていると、そのまま掛けると別の軸まわりになる）。
 */
export function applyWorldRotation(node: THREE.Object3D, delta: THREE.Quaternion): void {
  const parentQ = node.parent ? node.parent.getWorldQuaternion(new THREE.Quaternion()) : new THREE.Quaternion();
  node.quaternion.premultiply(parentQ.clone().invert().multiply(delta).multiply(parentQ));
}

/** ワールドの回転をノードへ設定する（C# の `transform.rotation = world`）。 */
export function setWorldRotation(node: THREE.Object3D, world: THREE.Quaternion): void {
  const parentQ = node.parent ? node.parent.getWorldQuaternion(new THREE.Quaternion()) : new THREE.Quaternion();
  node.quaternion.copy(parentQ.invert().multiply(world));
}

/**
 * 掴む動作で、腕 IK の狙いを手前へずらす距離（m）。敵の手首関節から拳の中心までは約 0.078m（handLen + h*0.005、h=1.75）ある。
 * 狙いを彼女の手首にすると敵の手首関節がそこへ着き、拳はさらに 0.078m 先へ出るので、彼女の手全体が拳の中に埋まって見えた。
 * このぶん狙いを手前へ引くと、拳の中心が彼女の手首へ乗り「握っている」形になる。パンチには使わない（当てる拳は届いてよい）。
 */
export const GripPullback = 0.055;

/** 腕・脚の 2 骨 IK（C# の ProceduralRig.SolveTwoBone 相当）。肘/膝の曲がる面を pole で決める。 */
export function solveTwoBone(upper: THREE.Object3D, lower: THREE.Object3D, end: THREE.Object3D,
  goal: THREE.Vector3, pole: THREE.Vector3, bendAxis: THREE.Vector3, gripPullback = 0): void {
  upper.updateWorldMatrix(true, true);
  const origin = upper.getWorldPosition(new THREE.Vector3());
  const upperLen = lower.position.length();
  const lowerLen = end.position.length();
  if (upperLen < 1e-6 || lowerLen < 1e-6) return;

  if (gripPullback > 0) {
    // 拳は手首関節から「前腕の向き」に伸びる。肩→狙いの方向へ引くと、肘を深く曲げた姿勢では
    // 前腕とずれて拳が掴む位置から離れる。一度素の狙いで解いて前腕の向きを測り、その向きに引いて解き直す。
    const forearm = solveCore(upper, lower, end, goal, pole, bendAxis, origin, upperLen, lowerLen);
    if (forearm) {
      const pull = Math.min(gripPullback, goal.distanceTo(origin) * 0.5);
      goal = goal.clone().addScaledVector(forearm, -pull);
    }
  }
  solveCore(upper, lower, end, goal, pole, bendAxis, origin, upperLen, lowerLen);
}

/** solveTwoBone の本体。解いたあとの前腕の向き（肘→手首、ワールド）を返す。到達不能などで解けないときは null。 */
function solveCore(upper: THREE.Object3D, lower: THREE.Object3D, end: THREE.Object3D,
  goal: THREE.Vector3, pole: THREE.Vector3, bendAxis: THREE.Vector3,
  origin: THREE.Vector3, upperLen: number, lowerLen: number): THREE.Vector3 | null {
  const to = goal.clone().sub(origin);
  const max = upperLen + lowerLen - 0.001;
  const min = Math.abs(upperLen - lowerLen) + 0.001;
  const d = Math.min(max, Math.max(min, to.length()));
  if (to.lengthSq() < 1e-10) return null;
  const dir = to.clone().normalize();

  // 肘の向き（pole）を進行方向に直交させる
  const poleDir = pole.clone().sub(origin);
  poleDir.addScaledVector(dir, -poleDir.dot(dir));
  if (poleDir.lengthSq() < 1e-8) poleDir.copy(bendAxis).addScaledVector(dir, -bendAxis.dot(dir));
  if (poleDir.lengthSq() < 1e-8) poleDir.set(0, 0, 1);
  poleDir.normalize();

  const cosA = (upperLen * upperLen + d * d - lowerLen * lowerLen) / (2 * upperLen * d);
  const bend = Math.acos(Mathf.clamp(cosA, -1, 1));
  const axis = new THREE.Vector3().crossVectors(dir, poleDir).normalize();
  const kneeDir = dir.clone().applyAxisAngle(axis, bend).normalize();
  const kneePos = origin.clone().addScaledVector(kneeDir, upperLen);
  const endDir = goal.clone().sub(kneePos).normalize();

  // upper / lower の「局所 -Y」を狙う方向へ向ける。親の world 回転を打ち消してから設定する。
  setWorldDirection(upper, kneeDir);
  upper.updateWorldMatrix(false, true); // lower の親の world 回転を更新してから向ける
  setWorldDirection(lower, endDir);

  lower.position.set(0, -upperLen, 0);
  end.position.set(0, -lowerLen, 0);
  end.quaternion.identity();
  return endDir;
}

/** オブジェクトの局所 -Y が world で指定方向を向くように、親の回転を打ち消して設定する。 */
function setWorldDirection(obj: THREE.Object3D, worldDir: THREE.Vector3): void {
  const parentQ = obj.parent
    ? obj.parent.getWorldQuaternion(new THREE.Quaternion())
    : new THREE.Quaternion();
  const local = worldDir.clone().applyQuaternion(parentQ.clone().invert());
  obj.quaternion.setFromUnitVectors(new THREE.Vector3(0, -1, 0), local.normalize());
}

/** C# の EnemyFigure.SettleElbowHinge。肘をローカル X だけの蝶番に収める。 */
export function settleElbowHinge(upper: THREE.Object3D, lower: THREE.Object3D, end: THREE.Object3D): void {
  upper.updateWorldMatrix(true, true);
  const a = lower.getWorldPosition(new THREE.Vector3()).sub(upper.getWorldPosition(new THREE.Vector3()));
  const f = end.getWorldPosition(new THREE.Vector3()).sub(lower.getWorldPosition(new THREE.Vector3()));
  if (a.lengthSq() < 1e-8 || f.lengthSq() < 1e-8) return;
  const bend = Mathf.clamp(Math.acos(Mathf.clamp(a.clone().normalize().dot(f.clone().normalize()), -1, 1)) * 180 / Math.PI, 0, 180);
  if (bend < 1 || bend > 175) return;
  const n = new THREE.Vector3().crossVectors(a, f).normalize();
  const axisX = new THREE.Vector3(1, 0, 0).applyQuaternion(upper.getWorldQuaternion(new THREE.Quaternion()));
  axisX.addScaledVector(a.clone().normalize(), -axisX.dot(a.clone().normalize()));
  if (axisX.lengthSq() < 1e-6) return;
  axisX.normalize();
  const signed = signedAngleAround(axisX, n.clone().negate(), a.clone().normalize());
  // 上腕をワールドの軸 a まわりに回す（C# の upper.rotation = AngleAxis(roll, a) * upper.rotation）。
  // three.js の rotateOnWorldAxis は「親が回っていない」前提なので、親のワールド回転を掛けて局所へ直す。
  const parentQ = upper.parent ? upper.parent.getWorldQuaternion(new THREE.Quaternion()) : new THREE.Quaternion();
  const worldRoll = new THREE.Quaternion().setFromAxisAngle(a.clone().normalize(), signed * Math.PI / 180);
  upper.quaternion.premultiply(parentQ.clone().invert().multiply(worldRoll).multiply(parentQ));
  lower.rotation.set(-bend * Math.PI / 180, 0, 0);
}

function signedAngleAround(from: THREE.Vector3, to: THREE.Vector3, axis: THREE.Vector3): number {
  const unsigned = Math.acos(Mathf.clamp(from.dot(to), -1, 1)) * 180 / Math.PI;
  const c = new THREE.Vector3().crossVectors(from, to);
  return Math.sign(axis.dot(c)) >= 0 ? unsigned : -unsigned;
}

/** AnkleHoldPose: 足取りで、足首に近い側の腕で足首を、もう片方で少し上を掴む。 */
export function solveAnkleHold(joints: EnemyJoints, targetFoot: THREE.Vector3, targetHips: THREE.Vector3,
  rootPos: THREE.Vector3, rootRight: THREE.Vector3): void {
  const grip = targetFoot.clone().add(new THREE.Vector3(0, 0.03, 0));
  const shin = targetFoot.clone().lerp(targetHips, 0.24);
  const left = grip.clone().sub(rootPos).dot(rootRight) < 0;
  const solve = (isLeft: boolean, goal: THREE.Vector3) => {
    const upper = isLeft ? joints.shoulderL : joints.shoulderR;
    const elbow = isLeft ? joints.elbowL : joints.elbowR;
    const wrist = isLeft ? joints.wristL : joints.wristR;
    const outward = rootRight.clone().multiplyScalar(isLeft ? -1 : 1);
    const pole = upper.getWorldPosition(new THREE.Vector3()).addScaledVector(outward, 0.35)
      .add(new THREE.Vector3(0, -0.40, 0));
    solveTwoBone(upper, elbow, wrist, goal, pole, rootRight, GripPullback);
    settleElbowHinge(upper, elbow, wrist);
  };
  solve(left, grip);
  solve(!left, shin);
}

/** WallKneeStrikePose: 内側の脚の付け根を、膝（または足首）が腹の点を向くように回す。 */
export function solveWallKneeStrike(joints: EnemyJoints, herPos: THREE.Vector3, herForward: THREE.Vector3,
  thrust: number, kick: boolean): void {
  if (thrust <= 0.02) return;
  const BellyHeight = 0.86;
  const BellyFront = 0.19;
  /** 蹴りは足裏を彼女の表面へ止める。腹の半径（約 0.20）＋足の厚みぶん手前を狙う。 */
  const KickSurface = 0.30;
  const front = herForward.clone().setY(0).normalize();
  const hipL = joints.hipL.getWorldPosition(new THREE.Vector3());
  const hipR = joints.hipR.getWorldPosition(new THREE.Vector3());
  const left = hipL.distanceToSquared(herPos) < hipR.distanceToSquared(herPos);
  const hip = left ? joints.hipL : joints.hipR;
  const knee = left ? joints.kneeL : joints.kneeR;
  const ankle = left ? joints.ankleL : joints.ankleR;
  hip.updateWorldMatrix(true, true);
  const hipPos = hip.getWorldPosition(new THREE.Vector3());

  if (kick) {
    // 三人目は彼女の斜め横に立つ。腹の中心（front * 0.14）を狙うと腿の長さぶん足が行き過ぎて腹を突き抜ける。
    // 狙いを「彼女から見た蹴り手の側の表面」へ変え、2 骨 IK で足首をその点に止める。
    const outward = hipPos.clone().sub(herPos);
    outward.y = 0;
    if (outward.lengthSq() < 1e-4) outward.copy(front);
    outward.normalize();
    const surface = herPos.clone().addScaledVector(vup, BellyHeight).addScaledVector(outward, KickSurface);
    const current = ankle.getWorldPosition(new THREE.Vector3());
    const goal = current.lerp(surface, smooth(clamp01(thrust)));
    const pole = hipPos.clone().addScaledVector(outward, 0.20).addScaledVector(front, 0.35);
    solveTwoBone(hip, knee, ankle, goal, pole, vup);
    return;
  }

  const current = knee.getWorldPosition(new THREE.Vector3()).sub(hipPos);
  const wanted = herPos.clone().addScaledVector(vup, BellyHeight)
    .addScaledVector(front, BellyFront).sub(hipPos);
  if (current.lengthSq() < 1e-6 || wanted.lengthSq() < 1e-6) return;
  const aim = new THREE.Quaternion().setFromUnitVectors(current.clone().normalize(), wanted.clone().normalize());
  const weight = smooth(clamp01(thrust));
  const slerped = new THREE.Quaternion().slerpQuaternions(new THREE.Quaternion(), aim, weight);
  applyWorldRotation(hip, slerped);
}

/** EnemyFigure.HoldPose.cs の PoseBackHold。腰を落として上体を合わせ、足を元の位置に戻す。 */
export function poseBackHold(joints: EnemyJoints, fold: number, lift: number, braceOffset: THREE.Vector3,
  leanBack: number, leanSide: number, chin: number, baseHips: { x: number; y: number; z: number },
  torso: { pitch: number; yaw: number; roll: number; headPitch: number }): void {
  const leftFoot = joints.ankleL.position.clone();
  const rightFoot = joints.ankleR.position.clone();
  joints.hips.position.set(
    baseHips.x + braceOffset.x,
    baseHips.y - 0.065 * fold + 0.055 * lift + braceOffset.y,
    baseHips.z - 0.035 * fold - 0.075 * lift + braceOffset.z,
  );
  braceHoldUpperBody(joints,
    -19 * fold + 24 * lift + leanBack, leanSide, -8 * fold + 10 * lift + chin,
    torso);
  plantHoldFeet(joints, leftFoot, rightFoot);
}

/** 足を元の位置に戻す（C# の PlantHoldFeet）。 */
export function plantHoldFeet(joints: EnemyJoints, leftFoot: THREE.Vector3, rightFoot: THREE.Vector3,
  forward: THREE.Vector3 = new THREE.Vector3(0, 0, 1)): void {
  const poleOffset = forward.clone().multiplyScalar(0.5);
  const hipL = joints.hipL.getWorldPosition(new THREE.Vector3());
  const hipR = joints.hipR.getWorldPosition(new THREE.Vector3());
  solveTwoBone(joints.hipL, joints.kneeL, joints.ankleL, leftFoot, hipL.clone().add(poleOffset), forward);
  solveTwoBone(joints.hipR, joints.kneeR, joints.ankleR, rightFoot, hipR.clone().add(poleOffset), forward);
  joints.ankleL.quaternion.identity();
  joints.ankleR.quaternion.identity();
}

/** C# の BraceHoldUpperBody。ヒットストップ中でも重ねられるよう、前フレームの上体角を足す。 */
export function braceHoldUpperBody(joints: EnemyJoints, leanBack: number, leanSide: number, tuckChin: number,
  torso: { pitch: number; yaw: number; roll: number; headPitch: number }, yaw = 0): void {
  const d = (v: number) => v * Math.PI / 180;
  joints.chest.rotation.set(
    d(-torso.pitch) + d(-leanBack),
    d(torso.yaw * 0.55 + yaw),
    d(torso.roll) + d(leanSide),
  );
  joints.head.rotation.set(
    d(-torso.headPitch * 0.5) + d(tuckChin),
    d(-torso.yaw * 0.25),
    d(leanSide * 0.5),
  );
}

/** 掴みの種類が AnkleGrab かどうか（入力を明示的に渡すための補助）。 */
export function isAnkle(kind: GrappleKind | null): boolean { return kind === GrappleKind.AnkleGrab; }
