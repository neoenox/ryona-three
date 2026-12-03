// BearHugPose の移植。両腕を彼女の上腕の外から背中へ回し、胴と腕をまとめて抱える。
import * as THREE from 'three';
import { Mathf } from '../unity/math';
import type { EnemyJoints } from './enemyFigure';
import { solveTwoBone, settleElbowHinge } from './holdPoseIk';

const clamp01 = Mathf.clamp01;

/** 彼女側の骨（ProceduralRig のうち BearHugPose が読む部分）。 */
export interface BearHugTargetRig {
  LHand?: THREE.Object3D | null;
  RHand?: THREE.Object3D | null;
  Head?: THREE.Object3D | null;
  right?: THREE.Vector3;
  up?: THREE.Vector3;
  forward?: THREE.Vector3;
  LUpperArm: THREE.Object3D | null;
  RUpperArm: THREE.Object3D | null;
  LLowerArm: THREE.Object3D | null;
  RLowerArm: THREE.Object3D | null;
  Spine: THREE.Object3D | null;
  Chest: THREE.Object3D | null;
}

/** ベアハッグ。両腕を彼女の上腕の外から背中へ回し、胴と腕をまとめて抱える。 */
export function solveBearHug(joints: EnemyJoints, rig: BearHugTargetRig, hold: {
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
  void height;
}

/** 相手の上腕を基準に、外側から包む。 */
function wrapArm(joints: EnemyJoints, left: boolean, rig: BearHugTargetRig, behind: THREE.Vector3,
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
