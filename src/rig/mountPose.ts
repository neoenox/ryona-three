// EnemyFigure.Mount.cs の移植。馬乗り（GroundMountAttack）中の敵の腰・胸・脚・腕の姿勢。
// GroundMountAttack は Feel/ 側で未移植なので、必要な値は入力で受け取る。式・定数は C# を逐語で写す。
import * as THREE from 'three';
import { Mathf } from '../unity/math';
import type { EnemyJoints } from './enemyFigure';
import { solveTwoBone, settleElbowHinge, setWorldRotation } from './holdPoseIk';

const clamp01 = Mathf.clamp01;
const vup = new THREE.Vector3(0, 1, 0);

/** 馬乗りの段階。Windup（振りかぶり）は Strike / Recover のどちらにも当たらず、基本の腕の構え（armWindup）で作る。 */
export enum MountBeat { Approach = 0, Mount = 1, Roll = 2, Strike = 3, Recover = 4, Dismount = 5, Windup = 6 }

/** 馬乗りの入力（Unity の GroundMountAttack から受け取る値）。 */
export interface MountInput {
  stage: MountBeat;
  progress: number;
  side: number;
  leftPunch: boolean;
  cock: number;
  drive: number;
  strugglePulse: number;
  nextArmWindup: number;
  armWindup: number;
  escaped: boolean;
  shoulderRoll: number;
  rollLeftShoulder: boolean;
  rollPhase(a: number, b: number): number;
  strikeTarget: THREE.Vector3;
  herHips: THREE.Vector3;
  herChest: THREE.Vector3;
  herUpperArmL: THREE.Vector3;
  herUpperArmR: THREE.Vector3;
  time: number;
  myPos: THREE.Vector3;
  myRight: THREE.Vector3;
  myForward: THREE.Vector3;
  myUp: THREE.Vector3;
  /** 現在の基本姿勢（EnemyFigure の _hipsX/_hipsY/_hipsZ など）。 */
  baseHips: THREE.Vector3;
  torsoPitch: number;
  torsoYaw: number;
  torsoRoll: number;
  legRPitch: number;
  legLPitch: number;
  kneeRAngle: number;
  kneeLAngle: number;
  setWeaponVisible(visible: boolean): void;
}

/** 馬乗りの姿勢を敵の骨へ流し込む（C# の ApplyGroundMount）。 */
export function applyGroundMount(joints: EnemyJoints, input: MountInput): void {
  const { stage } = input;
  if (stage === MountBeat.Approach) return;
  const t = Mathf.smoothStep(0, 1, clamp01(input.progress));
  const mounting = stage === MountBeat.Mount;
  const rolling = stage === MountBeat.Roll;
  const kneel = mounting
    ? Mathf.smoothStep(0, 1, Mathf.inverseLerp(0.18, 0.90, input.progress))
    : stage === MountBeat.Dismount ? 1 - t : 1;
  const seated = mounting
    ? Mathf.smoothStep(0, 1, Mathf.inverseLerp(0.34, 0.92, input.progress)) : 1;
  const rollGrip = rolling
    ? input.rollPhase(0, 0.17) * (1 - input.rollPhase(0.86, 1)) : 0;
  const rollPull = rolling ? Math.sin(Math.PI * clamp01(input.shoulderRoll)) : 0;
  const transfer = mounting ? Math.sin(Math.PI * t) : 0;
  const pulse = input.strugglePulse;
  const knockOff = stage === MountBeat.Dismount && input.escaped;
  const knockArc = knockOff ? Math.sin(Math.PI * t) : 0;
  const d = (v: number) => v * Math.PI / 180;

  joints.hips.position.copy(input.baseHips).lerp(
    new THREE.Vector3(input.side * -0.06 * transfer,
      Mathf.lerp(0.48, 0.39, seated) + 0.075 * transfer + 0.035 * pulse, -0.06),
    clamp01(kneel),
  );

  const punchSide = input.leftPunch ? -1 : 1;
  const twist = punchSide * (28 * input.cock - 24 * input.drive)
    + Math.sin(input.time * 26) * 8 * pulse;
  joints.chest.quaternion.slerpQuaternions(
    new THREE.Quaternion().setFromEuler(new THREE.Euler(
      d(-input.torsoPitch - 24 * knockArc), d(input.torsoYaw * 0.55), d(input.torsoRoll))),
    new THREE.Quaternion().setFromEuler(new THREE.Euler(
      d(Mathf.lerp(53, 32, seated) + 19 * rollGrip - 15 * rollPull - 14 * input.cock
        + 32 * input.drive - 10 * pulse - 28 * knockArc),
      d(twist + 18 * rollPull * input.side),
      d(punchSide * (10 * input.cock - 12 * input.drive) - 9 * input.side * rollPull))),
    clamp01(kneel),
  );
  joints.head.rotation.set(d(12 * kneel), d(-0.55 * twist), 0);

  const lead = mounting ? Math.sin(Math.PI * Mathf.inverseLerp(0.02, 0.56, input.progress)) : 0;
  const trail = mounting ? Math.sin(Math.PI * Mathf.inverseLerp(0.28, 0.86, input.progress)) : 0;
  // EnemyFigure のプリミティブ骨は Unity と同じ側を指す（hipL が彼女の左）。VRM の鏡像対応は彼女側の骨だけで、敵の脚には当てない。
  mountLeg(joints, false, Math.max(kneel, 0.62 * lead), seated, lead, input);
  mountLeg(joints, true, Math.max(kneel, 0.62 * trail), seated, trail, input);
  input.setWeaponVisible(false);

  // --- 腕（彼女の骨に合わせる） ---
  const side = input.myRight.clone().multiplyScalar(punchSide);
  const entry = input.herHips.clone().addScaledVector(vup, 0.20);
  const raised = raisedFist(joints, input.leftPunch, side, input);
  const outside = openHand(input, side);
  const otherOutside = openHand(input, side.clone().negate());
  const otherHand = otherOutside.clone().lerp(
    raisedFist(joints, !input.leftPunch, side.clone().negate(), input), clamp01(input.nextArmWindup));
  const contact = input.strikeTarget.clone().addScaledVector(vup, 0.095)
    .addScaledVector(side, 0.055).addScaledVector(input.myForward, -0.025);
  let punchHand = outside.clone().lerp(raised, clamp01(input.armWindup));
  if (stage === MountBeat.Strike) {
    const outsideCheek = contact.clone().addScaledVector(side, 0.42)
      .addScaledVector(input.myForward, -0.10);
    punchHand = raised.clone().lerp(outsideCheek, clamp01(input.drive))
      .lerp(outsideCheek.clone().lerp(contact, clamp01(input.drive)), clamp01(input.drive));
  } else if (stage === MountBeat.Recover) {
    punchHand = contact.clone().lerp(outside, clamp01(t))
      .addScaledVector(side.clone().multiplyScalar(0.11).addScaledVector(vup, 0.12),
        Math.sin(Math.PI * t));
  }
  let punchGoal = entry.clone().addScaledVector(side, 0.20).lerp(punchHand, clamp01(seated));
  let supportGoal = entry.clone().addScaledVector(side, -0.20).lerp(otherHand, clamp01(seated));
  if (knockOff) {
    const fling = vup.clone().multiplyScalar(0.42 * knockArc)
      .addScaledVector(input.myForward, -0.18 * knockArc);
    punchGoal.addScaledVector(side, 0.28 * knockArc).add(fling);
    supportGoal.addScaledVector(side, -0.28 * knockArc).add(fling);
  }
  if (rolling) {
    const shoulder = input.rollLeftShoulder ? input.herUpperArmL : input.herUpperArmR;
    const grip = shoulder.clone().addScaledVector(vup, 0.066).addScaledVector(input.myForward, -0.035);
    const brace = input.herChest.clone().lerp(input.herHips, 0.25)
      .addScaledVector(vup, 0.09).addScaledVector(input.myRight, -0.10 * input.side);
    const punchHandPulls = input.leftPunch === (input.side < 0);
    punchGoal.lerp(punchHandPulls ? grip : brace, clamp01(rollGrip));
    supportGoal.lerp(punchHandPulls ? brace : grip, clamp01(rollGrip));
  }
  aimMountArm(joints, !input.leftPunch, supportGoal, kneel, input);
  aimMountArm(joints, input.leftPunch, punchGoal, kneel, input);
}

function openHand(input: MountInput, outside: THREE.Vector3): THREE.Vector3 {
  return input.herHips.clone().addScaledVector(input.myForward, 0.37)
    .addScaledVector(outside, 0.24).addScaledVector(vup, 0.20);
}

function raisedFist(joints: EnemyJoints, left: boolean, outside: THREE.Vector3, input: MountInput): THREE.Vector3 {
  const shoulder = left ? joints.shoulderL : joints.shoulderR;
  return shoulder.getWorldPosition(new THREE.Vector3()).addScaledVector(outside, 0.33)
    .addScaledVector(input.myForward, 0.11).addScaledVector(vup, 0.07);
}

/** 馬乗りの脚（C# の MountLeg）。 */
function mountLeg(joints: EnemyJoints, left: boolean, kneel: number, seated: number,
  swing: number, input: MountInput): void {
  const hip = left ? joints.hipL : joints.hipR;
  const knee = left ? joints.kneeL : joints.kneeR;
  const ankle = left ? joints.ankleL : joints.ankleR;
  const sign = left ? -1 : 1;
  const d = (v: number) => v * Math.PI / 180;
  const lateral = input.myRight.clone().multiplyScalar(sign);
  const thigh = lateral.clone().multiplyScalar(0.20)
    .addScaledVector(input.myForward, 0.22).addScaledVector(input.myUp, -0.33).normalize();
  const shin = input.myForward.clone().negate().addScaledVector(lateral, 0.16)
    .addScaledVector(input.myUp, -0.06).normalize();
  const bend = shin.clone().projectOnPlane(thigh);
  const parentQ = hip.parent ? hip.parent.getWorldQuaternion(new THREE.Quaternion()) : new THREE.Quaternion();
  // C# は Quaternion.LookRotation(-bendDirection, -thighDirection)（ローカル +Z = -bend、+Y = -thigh）。
  // three の Matrix4.lookAt は +Z が eye - target を向くので、target に +bend を渡して +Z = -bend にする。
  // -bend を渡すと屈曲平面が太ももの周りで鏡映され、脛が体の内側（胸・顔の上）へ跳ね上がる。
  const mounted = parentQ.clone().invert().multiply(
    new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().lookAt(
      new THREE.Vector3(), bend.clone(), thigh.clone().negate())));
  const openHip = new THREE.Quaternion().setFromEuler(new THREE.Euler(
    d((left ? -57 : -27) - 23 * swing),
    d(sign * (12 + 18 * swing)),
    d(sign * (6 + 12 * swing))));
  const restHip = new THREE.Quaternion().setFromEuler(new THREE.Euler(
    d(left ? input.legLPitch : input.legRPitch), 0, 0));
  const finalHip = restHip.clone().slerp(openHip.clone().slerp(mounted, clamp01(seated)), clamp01(kneel));
  hip.quaternion.copy(finalHip);
  const bendAngle = Math.acos(Mathf.clamp(thigh.dot(shin), -1, 1)) * 180 / Math.PI;
  const bendFlex = Mathf.lerp(left ? 83 : 111, bendAngle, clamp01(seated));
  const flex = Mathf.lerp(left ? input.kneeLAngle : input.kneeRAngle,
    bendFlex + 8 * swing, clamp01(kneel));
  knee.rotation.set(d(Mathf.clamp(flex, 0, 132)), 0, 0);
  ankle.rotation.set(d(-12 * kneel), 0, 0);
}

/** 馬乗りの腕（C# の AimMountArm）。 */
function aimMountArm(joints: EnemyJoints, left: boolean, goal: THREE.Vector3,
  weight: number, input: MountInput): void {
  const shoulder = left ? joints.shoulderL : joints.shoulderR;
  const elbow = left ? joints.elbowL : joints.elbowR;
  const wrist = left ? joints.wristL : joints.wristR;
  shoulder.updateWorldMatrix(true, true);
  const pos = shoulder.getWorldPosition(new THREE.Vector3());
  const pole = pos.clone().addScaledVector(input.myRight, left ? -0.38 : 0.38)
    .addScaledVector(input.myForward, -0.18).addScaledVector(input.myUp, -0.21);
  const endWrist = wrist.getWorldPosition(new THREE.Vector3());
  const toGoal = endWrist.clone().lerp(goal, clamp01(weight)).sub(pos);
  const upperLength = pos.distanceTo(elbow.getWorldPosition(new THREE.Vector3()));
  const lowerLength = elbow.getWorldPosition(new THREE.Vector3()).distanceTo(endWrist);
  const maxFlex = 128;
  const minReach = Math.sqrt(upperLength * upperLength + lowerLength * lowerLength
    + 2 * upperLength * lowerLength * Math.cos(d(maxFlex)));
  const target = pos.clone().addScaledVector(toGoal.normalize(), Math.max(minReach, toGoal.length()));
  solveTwoBone(shoulder, elbow, wrist, target, pole, input.myRight);
  settleElbowHinge(shoulder, elbow, wrist);
  shoulder.updateWorldMatrix(true, true);
  const upper = elbow.getWorldPosition(new THREE.Vector3()).sub(pos).normalize();
  const forearm = wrist.getWorldPosition(new THREE.Vector3()).sub(elbow.getWorldPosition(new THREE.Vector3())).normalize();
  const bendDirection = forearm.clone().projectOnPlane(upper);
  if (bendDirection.lengthSq() > 0.0001) {
    setWorldRotation(shoulder, new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().lookAt(
      new THREE.Vector3(), bendDirection, upper.clone().negate())));
    elbow.rotation.set(-Mathf.clamp(Math.acos(Mathf.clamp(upper.dot(forearm), -1, 1)) * 180 / Math.PI, 5, maxFlex) * Math.PI / 180, 0, 0);
  }
  wrist.rotation.set(0, 0, 0);
}

const d = (v: number) => v * Math.PI / 180;
