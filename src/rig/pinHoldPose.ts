// PinHoldPose.cs の姿勢部分（Solve / 膝の腹合わせ AlignPinKnee）の移植。
// カメラの構図処理は three.js 側に custum な ThirdPersonCamera が無いので、ここでは扱わない。
// 式・定数は C# を逐語で写す。
import * as THREE from 'three';
import { Mathf } from '../unity/math';
import type { EnemyJoints } from './enemyFigure';
import { solveTwoBone, settleElbowHinge, braceHoldUpperBody, GripPullback } from './holdPoseIk';

const clamp01 = Mathf.clamp01;
const vup = new THREE.Vector3(0, 1, 0);

/** PinHoldPose.Solve: 彼女の前腕（手首寄り 75%）を掴み、肘は外へ開く。 */
export function solvePinHold(joints: EnemyJoints, left: boolean,
  targetUpperArm: THREE.Vector3, targetLowerArm: THREE.Vector3, targetHand: THREE.Vector3 | null,
  contact: number, lift: number, myRight: THREE.Vector3, myForward: THREE.Vector3, myUp: THREE.Vector3): void {
  const upper = left ? joints.shoulderL : joints.shoulderR;
  const elbow = left ? joints.elbowL : joints.elbowR;
  const wrist = left ? joints.wristL : joints.wristR;
  const grip = targetHand ? targetLowerArm.clone().lerp(targetHand, 0.75) : targetLowerArm.clone();
  let goal = grip.clone().addScaledVector(vup, 0.02 + lift);
  const side = left ? -1 : 1;
  let pole = grip.clone().addScaledVector(myRight, side * 0.55).addScaledVector(vup, -0.30);
  goal.lerp(targetUpperArm.clone().addScaledVector(myForward, -0.045), clamp01(contact));
  pole.lerp(upper.getWorldPosition(new THREE.Vector3()).addScaledVector(myRight, side * 0.25)
    .addScaledVector(myUp, -0.24), clamp01(contact));
  solveTwoBone(upper, elbow, wrist, goal, pole, myRight, GripPullback);
  settleElbowHinge(upper, elbow, wrist);
}

/** 腹の表面（膝を当てる点）を求める（C# の PinHoldPose.LateUpdate の膝合わせ部分）。 */
export function pinBellyPoint(spine: THREE.Vector3, chest: THREE.Vector3, herForward: THREE.Vector3,
  herPos: THREE.Vector3, height: number, isWallPin: boolean): { belly: THREE.Vector3; reach: number; front: THREE.Vector3 } {
  // 壁では水平、レーンでは胴の線へ射影した正面を使う
  let front = isWallPin
    ? herForward.clone().projectOnPlane(vup)
    : herForward.clone().projectOnPlane(chest.clone().sub(spine));
  if (front.lengthSq() < 1e-4) front = herForward.clone().projectOnPlane(vup);
  front.normalize();
  const surface = 0.085 + height * 0.039;
  const kneeRadius = height * 0.039;
  const squash = 0.015;
  const reach = isWallPin ? surface + kneeRadius - squash : surface;
  const axis = spine.clone().lerp(chest, 0.60);
  if (isWallPin) axis.y = spine.y - 0.03;
  return { belly: axis.addScaledVector(front, reach), reach, front };
  void herPos;
}

/** AlignPinKnee: 腿の長さを変えずに膝を腹の表面へ合わせる。 */
export interface KneeReachInfo {
  reach: number;
  shift: number;
}

export function alignPinKnee(joints: EnemyJoints, left: boolean, belly: THREE.Vector3, weight: number,
  isWallPin: boolean, myUp: THREE.Vector3, myForward: THREE.Vector3, myRotation: THREE.Quaternion): KneeReachInfo {
  const hip = left ? joints.hipL : joints.hipR;
  const knee = left ? joints.kneeL : joints.kneeR;
  const ankle = left ? joints.ankleL : joints.ankleR;
  const supportHip = left ? joints.hipR : joints.hipL;
  const supportKnee = left ? joints.kneeR : joints.kneeL;
  const supportFoot = left ? joints.ankleR : joints.ankleL;
  const info = { reach: 0, shift: 0 };
  if (weight <= 0.001) return info;

  const planted = supportFoot.getWorldPosition(new THREE.Vector3());
  const plantedRotation = supportFoot.getWorldQuaternion(new THREE.Quaternion());
  hip.updateWorldMatrix(true, true);
  const thighLength = hip.getWorldPosition(new THREE.Vector3())
    .distanceTo(knee.getWorldPosition(new THREE.Vector3()));
  if (thighLength < 0.0001) return info;

  const toBelly = belly.clone().sub(hip.getWorldPosition(new THREE.Vector3()));
  if (toBelly.lengthSq() < 0.0001) return info;
  const aimed = new THREE.Quaternion().setFromUnitVectors(
    knee.getWorldPosition(new THREE.Vector3()).sub(hip.getWorldPosition(new THREE.Vector3())).normalize(),
    toBelly.clone().normalize(),
  ).multiply(hip.getWorldQuaternion(new THREE.Quaternion()));

  if (isWallPin) {
    slerpWorld(hip, aimed, weight);
    hip.updateWorldMatrix(false, true);
    const moved = belly.clone().sub(knee.getWorldPosition(new THREE.Vector3()));
    moved.y = Mathf.clamp(moved.y, -0.10, 0.06);
    const flat = Math.hypot(moved.x, moved.z);
    if (flat > 0.40) {
      const scale = 0.40 / flat;
      moved.x *= scale; moved.z *= scale;
    }
    info.reach = toBelly.length() - thighLength;
    info.shift = moved.length();
    shiftWorld(joints.hips, moved);
  } else {
    const shift = toBelly.clone().normalize().multiplyScalar(Math.max(-0.065, toBelly.length() - thighLength));
    info.reach = toBelly.length() - thighLength;
    info.shift = shift.length();
    shiftWorld(joints.hips, shift.multiplyScalar(weight));
    slerpWorld(hip, aimed, weight);
  }

  // 膝頭を当て、脛と足先は相手と反対側へ畳む
  hip.updateWorldMatrix(false, true);
  const shin = myUp.clone().negate().addScaledVector(myForward, -0.65);
  const tucked = new THREE.Quaternion().setFromUnitVectors(
    ankle.getWorldPosition(new THREE.Vector3()).sub(knee.getWorldPosition(new THREE.Vector3())).normalize(), shin.normalize(),
  ).multiply(knee.getWorldQuaternion(new THREE.Quaternion()));
  slerpWorld(knee, tucked, weight);
  const footAim = new THREE.Quaternion().setFromEuler(new THREE.Euler(55 * Math.PI / 180, 0, 0))
    .premultiply(myRotation);
  slerpWorld(ankle, footAim, weight);

  // 軸足を元の位置へ（接地を保つ）
  const pole = supportHip.getWorldPosition(new THREE.Vector3()).addScaledVector(myForward, 0.5)
    .addScaledVector(vup, 0.15);
  solveTwoBone(supportHip, supportKnee, supportFoot, planted, pole, myRightOf(myForward));
  slerpWorld(supportFoot, plantedRotation, 1);
  return info;
}

/**
 * ワールドの変位ぶん、ノードを動かす（C# の `transform.position += delta`）。
 * three.js の `position` は親の局所なので、親のワールド回転を打ち消してから足す（親が回っていると、そのまま足すと別の方向へ動く）。
 */
function shiftWorld(node: THREE.Object3D, delta: THREE.Vector3): void {
  const parentQ = node.parent ? node.parent.getWorldQuaternion(new THREE.Quaternion()) : new THREE.Quaternion();
  node.position.add(delta.clone().applyQuaternion(parentQ.invert()));
}

/** ワールドの回転へ向けて局所の回転を補間する（C# の `transform.rotation = Slerp(rotation, world, t)`）。 */
function slerpWorld(node: THREE.Object3D, worldTarget: THREE.Quaternion, weight: number): void {
  const parentQ = node.parent ? node.parent.getWorldQuaternion(new THREE.Quaternion()) : new THREE.Quaternion();
  node.quaternion.slerp(parentQ.invert().multiply(worldTarget), weight);
}

function myRightOf(forward: THREE.Vector3): THREE.Vector3 {
  return new THREE.Vector3().crossVectors(vup, forward).normalize();
}

/** キック中に胸と顎を引く（C# の BraceHoldUpperBody(33*kick, 0, 20*kick)）。 */
export function bracePinKnee(joints: EnemyJoints, kick: number,
  torso: { pitch: number; yaw: number; roll: number; headPitch: number }): void {
  braceHoldUpperBody(joints, 33 * kick, 0, 20 * kick, torso);
}

