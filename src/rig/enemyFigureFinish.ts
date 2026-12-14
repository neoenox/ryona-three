// EnemyFigure.Step.cs の BuildGetUpPose / BuildWristPose / ApplyPoseTarget の仕上げ（IK・床クランプ・踏み込み・発光）の移植。
// 式・定数は C# を逐語で写す。Unity の MonoBehaviour / Camera 依存は入力値で受け取る。
import * as THREE from 'three';
import { Mathf } from '../unity/math';
import { AttackId, EnemyPhase, PunchZone } from '../game/enemyBrain';
import { GrappleKind, CombatConstants as C } from '../core';
import type { PlayerGrapple } from '../game/playerGrapple';
import type { EnemyJoints } from './enemyFigure';
import type { PoseTarget, EnemyPoseState } from './enemyFigurePose';
import {
  RiseFall, RiseHip, RiseTorso, RiseYaw, RiseHead, RiseArmR, RiseArmL,
  RiseElbowR, RiseElbowL, RiseKnee, RiseLeg, sampleRise,
} from './enemyFigurePose';

const clamp = Mathf.clamp;
const lerp = Mathf.lerp;
const smooth = (t: number) => Mathf.smoothStep(0, 1, t);

/** 立ち上がり・手首の入力。 */
export interface FinishPoseInput {
  phase: EnemyPhase;
  height: number;
  attack: AttackId;
  zone: PunchZone;
  riseProgress: number;
  isRising: boolean;
  isTagFacePunch: boolean;
  isBellyPunch: boolean;
  keepsBellyPunchArm: boolean;
  usesLeftPunch: boolean;
  tagFaceDrive: number;
  windup: number;
  swingTime: number;
  isHolding: boolean;
  /** 武器の表示可否を書き込むコールバック（C# の SetWeaponVisible）。 */
  setWeaponVisible(visible: boolean): void;
}

/**
 * 立ち上がり・手首の上書き（C# の BuildGetUpPose + BuildWristPose）。
 * grabbing を返す（武器を隠す判定に使う）。
 */
export function buildFinishPose(pose: PoseTarget, input: FinishPoseInput,
  hold: PlayerGrapple<any> | null): boolean {
  const restY = input.height * 0.515;
  const { phase } = input;

  // --- 立ち上がり（仰向け → 上体 → しゃがみ → 立ち） ---
  const rise = input.riseProgress;
  const rising = input.isRising && (phase === EnemyPhase.Chase || phase === EnemyPhase.Strafe);
  if (rising) {
    pose.Fall = sampleRise(RiseFall, rise);
    pose.HipsY = restY * sampleRise(RiseHip, rise);
    pose.HipsZ = 0;
    pose.TorsoPitch = sampleRise(RiseTorso, rise);
    pose.TorsoYaw = sampleRise(RiseYaw, rise);
    pose.HeadPitch = sampleRise(RiseHead, rise);
    pose.ArmRPitch = sampleRise(RiseArmR, rise);
    pose.ArmLPitch = sampleRise(RiseArmL, rise);
    pose.ElbowR = sampleRise(RiseElbowR, rise);
    pose.ElbowL = sampleRise(RiseElbowL, rise);
    pose.KneeR = sampleRise(RiseKnee, rise);
    pose.KneeL = sampleRise(RiseKnee, rise);
    pose.LegRPitch = sampleRise(RiseLeg, rise);
    pose.LegLPitch = sampleRise(RiseLeg, rise);
    pose.LegsExact = false;
  }

  const grabbing = input.attack === AttackId.Grab &&
    (phase === EnemyPhase.Windup || phase === EnemyPhase.Attack || phase === EnemyPhase.Recover);
  input.setWeaponVisible(!(grabbing || (rising && rise < 0.9)));

  // --- 手首 ---
  pose.WristR = 8; pose.WristL = 8;
  pose.TwistR = -12; pose.TwistL = 12;
  switch (phase) {
    case EnemyPhase.Windup:
      pose.WristR = -16; pose.WristL = 4; pose.TwistR = -22; break;
    case EnemyPhase.Attack:
      pose.WristR = 2; pose.TwistR = -4; break;
    case EnemyPhase.Recover:
      pose.WristR = 12; pose.TwistR = -8; break;
    case EnemyPhase.Stagger:
      pose.WristR = 18; pose.WristL = 18; break;
    case EnemyPhase.Dead:
      pose.WristR = 4; pose.WristL = 4; break;
    default: break;
  }
  if (input.isTagFacePunch) pose.WristR = pose.WristL = 3;
  if (input.isBellyPunch || input.keepsBellyPunchArm) { pose.WristR = 0; pose.TwistR = -8; }
  if (grabbing) { pose.WristR = 0; pose.WristL = 0; }

  // --- 左打ちは姿勢全体をミラー ---
  pose.ShoulderROffset.set(0, 0, 0);
  if (!input.isTagFacePunch && input.usesLeftPunch) {
    [pose.ArmRPitch, pose.ArmLPitch] = [pose.ArmLPitch, pose.ArmRPitch];
    [pose.ArmRSpread, pose.ArmLSpread] = [-pose.ArmLSpread, -pose.ArmRSpread];
    [pose.ElbowR, pose.ElbowL] = [pose.ElbowL, pose.ElbowR];
    [pose.WristR, pose.WristL] = [pose.WristL, pose.WristR];
    [pose.TwistR, pose.TwistL] = [-pose.TwistL, -pose.TwistR];
    [pose.LegRPitch, pose.LegLPitch] = [pose.LegLPitch, pose.LegRPitch];
    [pose.KneeR, pose.KneeL] = [pose.KneeL, pose.KneeR];
    const oldR = pose.ShoulderROffset;
    pose.ShoulderROffset = pose.ShoulderLOffset;
    pose.ShoulderLOffset = oldR;
    pose.TorsoYaw = -pose.TorsoYaw;
    pose.TorsoRoll = -pose.TorsoRoll;
    pose.HipsX = -pose.HipsX;
  }

  return grabbing;
}

/** 拳の発光（C# の ApplyWeaponCharge）。 */
export function applyWeaponCharge(material: THREE.MeshStandardMaterial, charge: number, time: number): void {
  if (charge <= 0.001) {
    material.emissive.setHex(0x000000);
    return;
  }
  const pulse = 1 + 0.30 * Math.sin(time * 42) * clamp((charge - 0.55) * 3, 0, 1);
  const k = charge * pulse;
  material.color.lerp(new THREE.Color(0.20, 0.70, 1), charge * 0.55);
  material.emissive.setRGB(0.15 * 3.2 * k, 0.70 * 3.2 * k, 1 * 3.2 * k);
}

/** 踏み込み（C# の ApplyLunge）。root のローカル z を動かし、量を返す。 */
export function applyLunge(pose: PoseTarget, input: FinishPoseInput,
  hold: PlayerGrapple<any> | null, targetGap: number): number {
  let drive = 0;
  if (input.attack !== AttackId.Grab) {
    if (input.phase === EnemyPhase.Windup) drive = Mathf.smoothStep(0, 1, clamp((input.windup - 0.75) / 0.25, 0, 1));
    else if (input.phase === EnemyPhase.Attack) drive = 1;
    else if (input.phase === EnemyPhase.Recover && input.swingTime >= 0)
      drive = 1 - Mathf.smoothStep(0, 1, clamp((input.swingTime - 0.24) / 0.18, 0, 1));
  }
  let lunge = 0.40;
  if (input.zone === PunchZone.Body && input.isBellyPunch) {
    lunge = clamp(targetGap - C.BodyGap, 0, lunge);
    if (input.phase === EnemyPhase.Recover && input.swingTime >= 0)
      drive = 1 - Mathf.smoothStep(0, 1, (input.swingTime - 0.20) / 0.17);
  } else if (input.isTagFacePunch) {
    lunge = clamp(targetGap - C.BodyGap, 0, 0.06);
    drive = input.tagFaceDrive;
  }
  let offset = lunge * drive;
  if (input.isHolding && hold?.isGrappled && hold.captor !== null &&
    hold.kind === GrappleKind.Back) offset += 0.03;
  return offset;
}

/** 床クランプ（C# の ApplyFloorClamp）。倒れているとき、体の一番低い点が床に着くように root を持ち上げる。 */
export function floorLift(joints: EnemyJoints, fallAngle: number): number {
  if (fallAngle >= -5) return 0;
  let lowest = Math.min(joints.ankleL.getWorldPosition(new THREE.Vector3()).y,
    joints.ankleR.getWorldPosition(new THREE.Vector3()).y);
  lowest = Math.min(lowest, joints.hips.getWorldPosition(new THREE.Vector3()).y - 0.14);
  lowest = Math.min(lowest, joints.chest.getWorldPosition(new THREE.Vector3()).y - 0.12);
  lowest = Math.min(lowest, joints.head.getWorldPosition(new THREE.Vector3()).y - 0.10);
  return Math.max(0, -lowest);
}

/** 倒れていない姿勢（歩き・掴み・馬乗り・引き起こし）で足首とひざが床下へ潜らないようにする。 */
export function clampFeetAboveFloor(joints: EnemyJoints, floorY = 0.005): number {
  const points = [joints.ankleL, joints.ankleR, joints.kneeL, joints.kneeR];
  let lowest = Infinity;
  for (const p of points) lowest = Math.min(lowest, p.getWorldPosition(new THREE.Vector3()).y);
  return lowest >= floorY ? 0 : floorY - lowest;
}

/**
 * 足 IK（C# の ApplyPoseTarget の LegsExact 分）。
 * ProceduralRig の SolveTwoBone 相当を、純粋な 2 骨 IK で解く。
 */
export function solveLegIK(joints: EnemyJoints, pose: PoseTarget, state: EnemyPoseState,
  rootWorldYaw: number, upperLen: number, lowerLen: number): void {
  // 実際に使うのは速度制限を通した目標（歩行の遊脚・段の切替で足首が飛ばないように）。
  const targetR = state.legTargetR ?? pose.legTargetR;
  const targetL = state.legTargetL ?? pose.legTargetL;
  if (!targetR || !targetL) return;
  const solve = (hip: THREE.Group, knee: THREE.Group, ankle: THREE.Group, localIn: THREE.Vector3, hipOffsetX: number, right: boolean) => {
    const local = localIn;
    const c = Math.cos(rootWorldYaw), s = Math.sin(rootWorldYaw);
    const world = new THREE.Vector3(
      local.x * c + local.z * s, local.y, -local.x * s + local.z * c);
    world.x -= hipOffsetX;
    const hipPos = hip.getWorldPosition(new THREE.Vector3());
    const target = hipPos.clone().add(world);
    // 床の貫通を防ぐ。歩幅や腰の落としで脚が伸びきると足首が床下へ潜る（実測 -0.09m）。
    // 足首の関節は足裏より 0.01h ほど上にあるので、そのぶんを残して clamp する。
    target.y = Math.max(target.y, 0.016);
    const pole = hipPos.clone().add(new THREE.Vector3(s * 0.5, 0.15, c * 0.5));
    const a = upperLen, b = lowerLen;
    const to = target.clone().sub(hipPos);
    const d = Math.min(a + b - 0.001, Math.max(Math.abs(a - b) + 0.001, to.length()));
    const dir = to.clone().normalize();
    const cosA = (a * a + d * d - b * b) / (2 * a * d);
    const bend = Math.acos(Math.max(-1, Math.min(1, cosA)));
    const poleDir = pole.clone().sub(hipPos).addScaledVector(dir, -pole.clone().sub(hipPos).dot(dir));
    if (poleDir.lengthSq() < 1e-8) poleDir.set(0, 0, 1);
    poleDir.normalize();
    const axis = new THREE.Vector3().crossVectors(dir, poleDir).normalize();

    // 正しい2骨IK: 太腿（hip）を thighDir へ向け、膝は残りの角度だけ折る。
    // 従来は hip を回さず膝だけで解こうとしていたため、股関節が FK のままでは
    // 足首が目標へ届かず、床を貫通したり浮いたりしていた（実測 ankle y = -0.09）。
    // hips から上は yaw 回転だけなので、yaw 済みのこのフレームで方向を扱えば
    // ローカル minimal-arc 回転として正しく合成できる。
    const unrot = new THREE.Vector3(dir.x * c - dir.z * s, dir.y, dir.x * s + dir.z * c);
    const axisLocal = new THREE.Vector3(axis.x * c - axis.z * s, axis.y, axis.x * s + axis.z * c);
    const dirL = unrot.normalize();
    const axL = axisLocal.normalize();
    // axis = dir × poleDir の符号で正回りに回すと dir は poleDir へ近づく。
    // 膝は進行方向（pole）へ折れるのが正しく、負に回すと膝が逆向きに折れる。
    const thighDirL = dirL.clone().applyAxisAngle(axL, bend).normalize();
    const down = new THREE.Vector3(0, -1, 0);
    const q1 = new THREE.Quaternion().setFromUnitVectors(down, thighDirL);
    hip.quaternion.copy(q1);
    // 膝位置を world で求め、脛が指すべき方向を計算する
    const kneePosW = hipPos.clone().addScaledVector(new THREE.Vector3(
      thighDirL.x * c + thighDirL.z * s, thighDirL.y, -thighDirL.x * s + thighDirL.z * c), a);
    const shinDirW = target.clone().sub(kneePosW).normalize();
    const shinDirL = new THREE.Vector3(shinDirW.x * c - shinDirW.z * s, shinDirW.y, shinDirW.x * s + shinDirW.z * c);
    const shinInKnee = shinDirL.clone().applyQuaternion(q1.clone().invert());
    knee.quaternion.setFromUnitVectors(down, shinInKnee.normalize());
    knee.position.set(0, -a, 0);

    ankle.position.set(0, -b, 0);
    // 足首の関節。接地中は足裏を床へ完全に水平に保ち、歩行の底屈/背屈（pose.FootPitch*）を載せる。
    // 足の目標姿勢をワールド空間で直接構成する: 前方向を水平化し up をワールド上方向に固定する
    // （ピッチだけでなくロールも消えるので、横移動で足が外縁/内縁に傾かない）。
    // ankleWorld = chainQ · ankleLocal なので ankleLocal = chainQ⁻¹ · desiredWorld。
    const hipsQ = joints.hips.getWorldQuaternion(new THREE.Quaternion());
    const chainQ = hipsQ.clone().multiply(q1).multiply(knee.quaternion);
    const fwd = new THREE.Vector3(0, 0, 1).applyQuaternion(chainQ);
    const flatLen2 = Math.hypot(fwd.x, fwd.z);
    const footPitchDeg = right ? pose.FootPitchR : pose.FootPitchL;
    if (flatLen2 > 1e-4) {
      const fwdFlat = new THREE.Vector3(fwd.x / flatLen2, 0, fwd.z / flatLen2);
      const up = new THREE.Vector3(0, 1, 0);
      const xAxis = new THREE.Vector3().crossVectors(up, fwdFlat).normalize();
      const m = new THREE.Matrix4().makeBasis(xAxis, up, fwdFlat);
      const qFlat = new THREE.Quaternion().setFromRotationMatrix(m);
      // 歩行周期の底屈/背屈は、水平化した足の横軸まわりに加える
      const gait = -footPitchDeg * Math.PI / 180;
      const sideAxis = new THREE.Vector3().crossVectors(fwdFlat, up).normalize();
      const qg = new THREE.Quaternion().setFromAxisAngle(sideAxis, gait);
      const desiredWorld = qg.multiply(qFlat);
      ankle.quaternion.copy(chainQ.clone().invert().multiply(desiredWorld));
    } else {
      ankle.rotation.set(0, 0, 0);
    }
  };
  solve(joints.hipR, joints.kneeR, joints.ankleR, targetR, state.hipsX, true);
  solve(joints.hipL, joints.kneeL, joints.ankleL, targetL, state.hipsX, false);
}
