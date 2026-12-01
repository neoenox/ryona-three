// BearHugPose.BracePlayerArm の移植。羽交い締め中、彼女の腕を拘束役の胸へ押し付ける。
// VRM の正規化ボーンは子がローカル −Y にあるとは限らないので、敵用の holdPoseIk ではなく
// 彼女側の ProceduralRig.solveTwoBone（UTransform 経由）を使う。狙いと極は Unity 空間へ渡す。
import * as THREE from 'three';
import { Mathf } from '../unity/math';
import { ProceduralRig } from './proceduralRig';

export interface BearHugBraceEnv {
  readonly squeeze: number;
  readonly struggle: number;
  readonly yank: number;
  readonly waiting: number;
  readonly height: number;
}

const toUnity = (v: THREE.Vector3): THREE.Vector3 => new THREE.Vector3(-v.x, v.y, v.z);

/** three.js の右手系では forward × up = そのキャラクターの右。 */
export function braceBearHugArms(rig: ProceduralRig, chestNode: THREE.Object3D,
  forward: THREE.Vector3, env: BearHugBraceEnv): void {
  const effort = Mathf.clamp01(0.85 * env.squeeze + 0.55 * env.struggle + 0.2 * env.yank + 0.28 * env.waiting);
  const up = new THREE.Vector3(0, 1, 0);
  const right = new THREE.Vector3().crossVectors(forward, up);
  if (right.lengthSq() < 1e-8) return;
  right.normalize();

  const chest = chestNode.getWorldPosition(new THREE.Vector3());
  for (const left of [true, false]) {
    const upper = left ? rig.LUpperArm : rig.RUpperArm;
    const lower = left ? rig.LLowerArm : rig.RLowerArm;
    const hand = left ? rig.LHand : rig.RHand;
    if (!upper || !lower || !hand) continue;
    const side = left ? 1 : -1;
    // 胸のローカル軸は傾いているので、TransformPoint をそのまま使うと狙いが顔へ飛ぶ。ワールド軸で胸の正面を取る。
    const goal = chest.clone()
      .addScaledVector(right, -side * env.height * 0.078)
      .addScaledVector(up, env.height * Mathf.lerp(0.073, 0.097, effort))
      .addScaledVector(forward, -env.height * 0.055);
    const shoulder = upper.node.getWorldPosition(new THREE.Vector3());
    const pole = shoulder
      .addScaledVector(right, -side * env.height * Mathf.lerp(0.16, 0.38, effort))
      .addScaledVector(up, -env.height * Mathf.lerp(0.34, 0.19, effort))
      .addScaledVector(forward, env.height * 0.10);
    ProceduralRig.solveTwoBone(upper, lower, hand, toUnity(goal), toUnity(pole), up);
  }
}
