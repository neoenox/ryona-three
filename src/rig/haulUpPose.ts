// HaulUpPose.cs の移植。引き起こしで、敵の両腕を彼女の脇の下へ入れる。
// 式・定数は C# を逐語で写す。Unity の Transform 依存は入力値で受け取る。
import * as THREE from 'three';
import { Mathf } from '../unity/math';
import type { EnemyJoints } from './enemyFigure';
import { solveTwoBone, settleElbowHinge } from './holdPoseIk';

/** 頭の中心と腕の線分の最小距離（頭の半径 ~0.1 + 腕の太さ ~0.05 に余裕）。 */
export const HeadClearance = 0.28;

/** 点 p と線分 a-b の距離（C# の DistanceToSegment）。 */
export function distanceToSegment(p: THREE.Vector3, a: THREE.Vector3, b: THREE.Vector3): number {
  const ab = b.clone().sub(a);
  const t = ab.lengthSq() > 1e-8 ? Mathf.clamp01(p.clone().sub(a).dot(ab) / ab.lengthSq()) : 0;
  return p.distanceTo(a.clone().addScaledVector(ab, t));
}

/** HaulUpPose の入力。 */
export interface HaulUpInput {
  grip: number;
  lift: number;
  head: THREE.Vector3 | null;
  hips: THREE.Vector3;
  chest: THREE.Vector3;
  herShoulderL: THREE.Vector3;
  herShoulderR: THREE.Vector3;
  myPos: THREE.Vector3;
  myRight: THREE.Vector3;
  height: number;
}

/** 引き起こしの両腕を彼女の脇の下へ入れる。 */
export function solveHaulUp(joints: EnemyJoints, input: HaulUpInput): void {
  if (input.grip <= 0.001) return;
  const weight = Mathf.smoothStep(0, 1, Mathf.inverseLerp(0, 0.5, input.grip));
  const up = input.chest.clone().sub(input.hips).normalize();
  const side = input.herShoulderL.clone().sub(input.herShoulderR).normalize();
  const front = new THREE.Vector3().crossVectors(up, side).normalize();
  const near = input.myPos.clone().sub(input.chest).dot(front) > 0 ? front : front.clone().negate();
  const far = near.clone().negate();
  const scoop = Mathf.smoothStep(0, 1, Mathf.inverseLerp(0.04, 0.40, input.lift));
  const leftIsHerLeft = side.dot(input.myRight) < 0;

  solveScoop(joints, leftIsHerLeft, input.herShoulderL, 1, input.chest, up, side, near, far, scoop, weight, input);
  solveScoop(joints, !leftIsHerLeft, input.herShoulderR, -1, input.chest, up, side, near, far, scoop, weight, input);
}

/** 片腕を脇の下へ通す。 */
function solveScoop(joints: EnemyJoints, enemyLeft: boolean, herShoulder: THREE.Vector3,
  sideSign: number, chest: THREE.Vector3, up: THREE.Vector3, side: THREE.Vector3,
  near: THREE.Vector3, far: THREE.Vector3, scoop: number, weight: number, input: HaulUpInput): void {
  const outward = side.clone().multiplyScalar(sideSign);
  const armpit = herShoulder.clone().addScaledVector(up, -0.09).addScaledVector(outward, -0.03);
  const insert = armpit.clone().addScaledVector(near, 0.03).addScaledVector(outward, 0.02);
  const hook = chest.clone().addScaledVector(far, 0.09).addScaledVector(outward, 0.08)
    .addScaledVector(up, 0.01);
  const goal = insert.clone().lerp(hook, Mathf.clamp01(scoop));
  const elbowHint = herShoulder.clone().addScaledVector(outward, 0.30)
    .addScaledVector(up, 0.10).addScaledVector(near, 0.10);
  solveArm(joints, enemyLeft, goal, elbowHint, weight, input);
}

/** 腕を解く。頭と上腕/前腕が近すぎたら肘を外へ張り出す（最大 0.72m）。 */
function solveArm(joints: EnemyJoints, left: boolean, goal: THREE.Vector3,
  elbowHint: THREE.Vector3, weight: number, input: HaulUpInput): void {
  if (weight <= 0.001) return;
  const upper = left ? joints.shoulderL : joints.shoulderR;
  const elbow = left ? joints.elbowL : joints.elbowR;
  const wrist = left ? joints.wristL : joints.wristR;
  const outward = input.myRight.clone().multiplyScalar(left ? -1 : 1);

  // C# は上腕/前腕の world 位置を読むので、解くたびに world 行列を更新する
  let aimedUpper = new THREE.Quaternion();
  let aimedElbow = new THREE.Quaternion();
  for (let flare = 0; ; flare += 0.12) {
    const pole = elbowHint.clone().addScaledVector(outward, flare);
    solveTwoBone(upper, elbow, wrist, goal, pole, input.myRight);
    settleElbowHinge(upper, elbow, wrist);
    upper.updateWorldMatrix(true, true);
    aimedUpper = upper.quaternion.clone();
    aimedElbow = elbow.quaternion.clone();
    if (flare >= 0.72 || !input.head) break;
    const a = upper.getWorldPosition(new THREE.Vector3());
    const e = elbow.getWorldPosition(new THREE.Vector3());
    const w = wrist.getWorldPosition(new THREE.Vector3());
    const clear = Math.min(
      distanceToSegment(input.head, a, e),
      distanceToSegment(input.head, e, w),
    );
    if (clear >= HeadClearance) break;
  }
  upper.quaternion.slerp(aimedUpper, Mathf.clamp01(weight));
  elbow.quaternion.slerp(aimedElbow, Mathf.clamp01(weight));
}
