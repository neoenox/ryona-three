// EnemyFigure.Step() / LateUpdate() 相当の結線 runner。
// EnemyBrain の状態を読み、移植済みの各姿勢関数（Step.cs / HoldPose 群 / Mount.cs）へ流す。
// Unity の MonoBehaviour 依存（EnemyFigure 自身）は持たず、buildEnemyFigure() の骨格と EnemyBrain を注入する。
import * as THREE from 'three';
import { AttackId, EnemyPhase, type EnemyBrain } from './enemyBrain';
import type { EnemyJoints } from '../rig/enemyFigure';
import { step as stepBackHold, newBackHoldState, type BackHoldInput } from '../rig/backHoldPose';
import { GrappleKind } from '../core';
import { solveBearHug } from '../rig/bearHugPose';
import { solvePinHold, pinBellyPoint, alignPinKnee } from '../rig/pinHoldPose';
import { braceHoldUpperBody, solveAnkleHold } from '../rig/holdPoseIk';
import { applyGroundMount, MountBeat as PoseMountBeat, type MountInput } from '../rig/mountPose';
import { solveHaulUp } from '../rig/haulUpPose';
import { MountBeat as CtrlMountBeat, armWindup, cock, drive, isLeftPunch, nextArmWindup, progress as mountProgress, rollPhase, shoulderRoll, type GroundMountState } from './feel/groundMount';
import { HaulBeat, embraceWeight, type HaulState } from './feel/groundHaul';
import { Mathf } from '../unity/math';
import { figureDimensions } from '../rig/enemyFigure';
import {
  newFigureMotion, newEnemyPoseState, neutralPose, tickMotion,
  buildPhasePose, applyPhasePose,
  type PoseInput, type EnemyPoseState,
} from '../rig/enemyFigurePose';
import {
  buildHeldPose, buildHaulPose, holdInputFromBrain, type HoldPoseInput,
} from '../rig/enemyFigureHoldPose';
import {
  buildFinishPose, applyLunge, applyWeaponCharge, clampFeetAboveFloor, floorLift,
  type FinishPoseInput,
} from '../rig/enemyFigureFinish';

/** 結線に必要な追加の入力（EnemyWorld から取れない Camera / GroundMount など）。 */
export interface FigureRunnerEnv {
  /** 彼女の体（足首・上腕など）。HoldPose が手首を合わせる対象。 */
  targetRig?: {
    head?: THREE.Vector3 | null;
    neck?: THREE.Vector3 | null;
    hips?: THREE.Vector3 | null;
    chest?: THREE.Vector3 | null;
    spine?: THREE.Vector3 | null;
    lHand?: THREE.Vector3 | null;
    rHand?: THREE.Vector3 | null;
    lLowerArm?: THREE.Vector3 | null;
    rLowerArm?: THREE.Vector3 | null;
    lUpperArm?: THREE.Vector3 | null;
    /** 足取りで掴まれる左足（足首）。 */
    lFoot?: THREE.Vector3 | null;
    rUpperArm?: THREE.Vector3 | null;
    right?: THREE.Vector3;
    up?: THREE.Vector3;
    forward?: THREE.Vector3;
  };
  /** 彼女の世界位置・向き。 */
  herPos: THREE.Vector3;
  herForward: THREE.Vector3;
  herRight?: THREE.Vector3;
  /** カメラが彼の右側にいるか（膝をどちらで入れるか）。 */
  cameraOnRight?: boolean;
  /** 拳の発光材質（EnemyFigure の weaponSteel）。 */
  weaponMaterial?: THREE.MeshStandardMaterial | null;
  /** 乱数値（呼吸の位相）。 */
  random?: number;
  /** 現在時刻（秒）。 */
  time?: number;
  /** 馬乗りの状態機械（GroundMountController）。この敵が跨っている間、腕と体を彼女へ合わせる。 */
  groundMount?: { readonly attacker: unknown | null; readonly s: GroundMountState; readonly escaped: boolean; readonly strugglePulse: number } | null;
  /** 引き起こしの状態機械（GroundHaulController）。この敵が起こしている間、両腕を彼女の脇の下へ入れる。 */
  groundHaul?: { readonly attacker: unknown | null; readonly s: HaulState } | null;
  /** タッグ構えの起動引数。 */
  tagPose?: { armL: number; elbowL: number; spreadL: number };
  /** 彼女の脅威度（0..1、省略時 1）。ダウン中など、襲う必要のない相手に敵は構えを解く。 */
  herThreat?: number;
  /** 撮影用。true の間は dt=0 で姿勢だけ作る。 */
  frozen?: boolean;
  log?(message: string): void;
}

/** EnemyBrain と EnemyJoints を結線する runner。 */
export class EnemyFigureRunner {
  readonly joints: EnemyJoints;
  readonly height: number;
  /** 敵の GameObject に当たる親。シーンにはこれを足す（位置・向きはここが持つ）。 */
  readonly holder = new THREE.Group();
  private motion = newFigureMotion();
  private poseState: EnemyPoseState;
  private lastPhase = EnemyPhase.Chase;
  private swingTime = -1;
  private deadProgress = 0;
  private charge = 0;
  private weaponVisible = true;

  constructor(joints: EnemyJoints, height = 1.75) {
    this.joints = joints;
    this.height = height;
    this.holder.name = 'Enemy';
    this.holder.add(joints.root);
    this.poseState = newEnemyPoseState(height);
  }

  /** 1 フレーム更新（C# の LateUpdate → Step）。 */
  update(brain: EnemyBrain, env: FigureRunnerEnv, dt: number): void {
    if (this.lastPhase !== brain.phase) {
      // 攻撃 → 硬直で振り抜きを 0.20 秒から再生（C# の Step() と同じ）
      if (brain.phase === EnemyPhase.Recover && this.lastPhase === EnemyPhase.Attack) this.swingTime = 0.20;
      this.lastPhase = brain.phase;
    }
    if (brain.phase === EnemyPhase.Recover && this.swingTime >= 0) this.swingTime += dt;
    else if (brain.phase !== EnemyPhase.Recover) this.swingTime = -1;

    const inv = env.frozen === true;
    if (inv) dt = 0;
    if (!inv && dt <= 0) return;

    // 位置・向きを Brain から holder（C# の GameObject の transform）へ写す（Unity 空間のまま）。
    // joints.root は holder の子で、倒れる角度だけを持つ（applyPhasePose が毎フレーム position を 0 に戻して fallAngle を入れる）。
    // 向きの見た目も速度を制限して運ぶ。引き起こしの段切替では brain.yaw が数コマで約 180° 回り
    // （実測 haulprone #7〜#9 で 1.1〜1.3 rad/コマ）、手足が半径分まとめて跳ぶ（0.271m）。
    // 位置の瞬間移動（2m 超）とみなすときは向きも合わせる。
    if (this.visualPos && brain.pos.distanceTo(this.visualPos) > 2) this.shownYaw = null;
    const yawShown = this.visualYaw(brain.yaw, dt || 1 / 60);
    this.holder.position.copy(this.visualPosition(brain.pos, dt || 1 / 60));
    this.holder.rotation.set(0, yawShown, 0);

    tickMotion(this.motion, brain.pos, dt || 1 / 60, brain.yaw);

    const restY = this.height * 0.515;
    const pose = neutralPose(this.height);

    // --- 1) フェーズ別の基本姿勢（Step.cs の BuildPhasePose） ---
    // 警戒姿勢の強さ: 間合い（2m）で 1、4m 以上で 0。遠くの敵は腕を下ろして待つ。
    const distToHer = env.herPos ? brain.pos.distanceTo(env.herPos) : 0;
    const menace = Mathf.clamp01((4 - distToHer) / 2) * (env.herThreat ?? 1);
    const phaseInput: PoseInput = {
      phase: brain.phase, speed: this.motion.speed, height: this.height, dt: dt || 1 / 60,
      windup: brain.windupProgress, attack: brain.currentAttack,
      swingTime: this.swingTime,
      staggerElapsed: brain.staggerElapsed, staggerProgress: brain.staggerProgress,
      staggerWeight: brain.staggerWeight,
      random: env.random ?? 0.5, time: env.time ?? 0,
      menace,
    };
    buildPhasePose(pose, phaseInput, this.motion);

    // --- 2) 掴み・拘束・タッグ（Step.cs の BuildHeldPose 群） ---
    const holdInput: HoldPoseInput = holdInputFromBrain(brain, this.height, dt || 1 / 60,
      env.cameraOnRight ?? true, env.tagPose, this.swingTime);
    const hold = brain.hold;
    buildHeldPose(pose, holdInput, hold);
    // 引きずり起こし: 起こしている敵は、かがんで掴み、立ちながら後ろへ反って引き上げる（BuildHaulPose。Grab 以降）。
    const haul = env.groundHaul;
    if (haul && haul.attacker === brain && haul.s.active && haul.s.stage >= HaulBeat.Grab) {
      buildHaulPose(pose, { crouch: haul.s.crouch, lean: haul.s.lean, embrace: embraceWeight(haul.s) }, this.height);
    }

    // --- 3) 立ち上がり・手首（Step.cs の BuildGetUpPose / BuildWristPose） ---
    const finishInput = this.finishInput(brain, env, pose, holdInput, restY);
    buildFinishPose(pose, finishInput, hold);
    this.weaponVisible = !(holdInput.attack === AttackId.Grab &&
      (brain.phase === EnemyPhase.Windup || brain.phase === EnemyPhase.Attack || brain.phase === EnemyPhase.Recover));

    // 脚の FK→IK の切替（引き起こしの段 2 など）では、IK の目標がいきなり本題の姿勢へ飛ぶので、
    // 足首が 1 コマ 0.39m 動く（実測 haulprone #8）。切替のコマだけ、今の足の位置を目標の出発点にする
    // （そこから先は legTargetSpeed で運ばれる）。
    if (pose.LegsExact === true && !this.legsExactBefore) this.seedLegTargetsFromFeet(yawShown);
    this.legsExactBefore = pose.LegsExact === true;

    // --- 4) 補間して関節へ流し込む（Step.cs の ApplyPoseTarget） ---
    applyPhasePose(this.joints, pose, this.poseState,
      { ...phaseInput, instant: inv, isTagFacePunch: brain.isTagFacePunch }, dt || 1 / 60);

    // --- 5) 足 IK（接地）・床クランプ・踏み込み・発光 ---
    const d = figureDimensions(this.height);
    if (pose.LegsExact) {
      // 既存の solveLegIK をposeの目標で呼ぶ（rootWorldYaw は表示 yaw。holder と合わせないと足がずれる）
      solveLeg(this.joints, pose, this.poseState, yawShown, d.thigh, d.shin);
    }
    const lift = floorLift(this.joints, this.poseState.fallAngle);
    this.joints.root.position.y += lift;
    // 倒れていない段（歩き・拘束・馬乗り）の FK でも足首が床を割る（実測 -0.17m）。
    this.joints.root.position.y += clampFeetAboveFloor(this.joints, 0.005);
    // 踏み込みの見た目（root.position.z）。攻撃が終わった瞬間に phase が Attack から外れると
    // drive が 0 になり、0.39m の踏み込みが 1 コマで消える（実測 pinball #448 で全身 0.400m 跳ぶ）。
    // 表示だけ速度を制限して戻す。
    const lungeTarget = applyLunge(pose, finishInput, hold, this.targetGap(brain, env));
    this.lungeShown = Mathf.moveTowards(this.lungeShown, lungeTarget, (dt || 1 / 60) * EnemyFigureRunner.lungeReturnSpeed);
    this.joints.root.position.z += this.lungeShown;

    const charge = brain.phase === EnemyPhase.Windup ? Math.max(0, Math.min(1, brain.windupProgress)) : 0;
    const blend = 1 - Math.exp(-16 * (dt || 1 / 60));
    this.charge += (charge - this.charge) * blend;
    if (env.weaponMaterial) applyWeaponCharge(env.weaponMaterial, this.charge, env.time ?? 0);

    // --- 6) 各 HoldPose（LateUpdate 相当、姿勢の後に手首を対象へ合わせる） ---
    this.applyHoldPoses(brain, env, dt);
    // 馬乗りの ApplyGroundMount は手順 5 のあとで脚を組み直す。ここでも床を合わせないと
    // 跨った敵の足首が 0.14m 沈む（実測 mount / mountprone）。
    this.dampUpperBodyJump(dt || 1 / 60);
    // 飛びを抑えた後の姿勢で床へ合わせ直す（抑える前の姿勢で合わせると、寄せたぶん足が潜る）。
    this.joints.root.position.y += clampFeetAboveFloor(this.joints, 0.005);
  }

  /**
   * 上半身が 1 コマで大きく動いたら、前のコマの向きから数コマで寄せる。
   * 被弾・拘束ポーズの重みの切替で頭と腕が飛ぶのを消す。脚は solveLegIK 側の速度制限に任せる。
   */
  private dampUpperBodyJump(dt: number): void {
    const j = this.joints;
    const nodes = [
      // root も見る。clampFeetAboveFloor が足の沈みを 1 コマで root.position.y へ足すので、
      // ここを外すと全身が 0.4m 跳ね上がる（実測 pinball #448 で全身 0.400m）。
      j.root, j.hips, j.chest, j.head,
      j.shoulderR, j.elbowR, j.wristR, j.shoulderL, j.elbowL, j.wristL,
      j.hipR, j.kneeR, j.ankleR, j.hipL, j.kneeL, j.ankleL,
    ];
    // 判定はワールド位置で行う。ローカルの回転は肩 10° ＋ 肘 10° のように分散すると閾値に届かないが、
    // 手首は 0.5m 動く（実測 haulprone #8 で拳 0.508m、pinball #448 で頭 0.401m）。
    this.holder.updateWorldMatrix(true, true);
    const tmp = new THREE.Vector3();
    if (!this.upperBones) {
      this.upperBones = nodes.map((node) => ({ node, q: node.quaternion.clone(), p: node.position.clone(),
        w: node.getWorldPosition(new THREE.Vector3()).clone() }));
      return;
    }
    let jump = false;
    for (let i = 0; i < nodes.length; i++) {
      nodes[i].getWorldPosition(tmp);
      if (tmp.distanceTo(this.upperBones[i].w) > EnemyFigureRunner.upperBoneMoveLimit) { jump = true; break; }
    }
    if (this.upperJumpBlend <= 0 && jump) this.upperJumpBlend = 1e-6;
    if (this.upperJumpBlend > 0) {
      this.upperJumpBlend = Math.min(1, this.upperJumpBlend + dt / EnemyFigureRunner.upperJumpSeconds);
      // 直線で寄せる。smoothStep は最初のコマがゆっくりで、0.39m の飛びだと 1 コマで 0.32m 残る（実測 haulprone #9）。
      const t = this.upperJumpBlend;
      for (let i = 0; i < nodes.length; i++) {
        const prev = this.upperBones[i];
        nodes[i].quaternion.slerpQuaternions(prev.q, nodes[i].quaternion, t);
        nodes[i].position.lerpVectors(prev.p, nodes[i].position, t);
      }
      if (this.upperJumpBlend >= 1) this.upperJumpBlend = 0;
    }
    this.holder.updateWorldMatrix(true, true);
    for (let i = 0; i < nodes.length; i++) {
      this.upperBones[i].q.copy(nodes[i].quaternion);
      this.upperBones[i].p.copy(nodes[i].position);
      this.upperBones[i].w.copy(nodes[i].getWorldPosition(tmp));
    }
  }

  /** 今の足首の位置（腰から見たローカル・yaw 済み）を IK 目標の出発点にする。 */
  private seedLegTargetsFromFeet(yaw: number): void {
    const j = this.joints;
    this.holder.updateWorldMatrix(true, true);
    const hips = j.hips.getWorldPosition(new THREE.Vector3());
    const c = Math.cos(yaw), s = Math.sin(yaw);
    const seed = (ankle: THREE.Group): THREE.Vector3 => {
      const a = ankle.getWorldPosition(new THREE.Vector3());
      const dx = a.x - hips.x, dz = a.z - hips.z;
      return new THREE.Vector3(dx * c - dz * s, a.y - hips.y, dx * s + dz * c);
    };
    if (!this.poseState.legTargetL) this.poseState.legTargetL = seed(j.ankleL);
    else this.poseState.legTargetL.copy(seed(j.ankleL));
    if (!this.poseState.legTargetR) this.poseState.legTargetR = seed(j.ankleR);
    else this.poseState.legTargetR.copy(seed(j.ankleR));
  }

  /** 表示用の位置（1 コマの移動を速度上限までに抑える。離れすぎたら瞬間移動とみなす）。 */
  private visualPosition(target: THREE.Vector3, dt: number): THREE.Vector3 {
    if (!this.visualPos) this.visualPos = target.clone();
    const step = EnemyFigureRunner.visualPosSpeed * dt;
    const dx = target.x - this.visualPos.x, dy = target.y - this.visualPos.y, dz = target.z - this.visualPos.z;
    const d = Math.hypot(dx, dy, dz);
    if (d > 2 || d <= step) this.visualPos.copy(target);
    else this.visualPos.set(this.visualPos.x + (dx / d) * step, this.visualPos.y + (dy / d) * step, this.visualPos.z + (dz / d) * step);
    return this.visualPos;
  }

  /** 表示用の向き。1 コマの回転を速度上限までに抑える（瞬間移動時は呼び出し側で null に戻して合わせる）。 */
  private visualYaw(target: number, dt: number): number {
    if (this.shownYaw === null) { this.shownYaw = target; return target; }
    const delta = Math.atan2(Math.sin(target - this.shownYaw), Math.cos(target - this.shownYaw));
    const step = EnemyFigureRunner.visualYawSpeed * dt;
    this.shownYaw += Math.abs(delta) <= step ? delta : Math.sign(delta) * step;
    return this.shownYaw;
  }

  /** 彼女までの前後距離（踏み込みと拳のホーミングに使う）。 */
  private targetGap(brain: EnemyBrain, env: FigureRunnerEnv): number {
    const dx = env.herPos.x - brain.pos.x;
    const dz = env.herPos.z - brain.pos.z;
    return dx * Math.sin(brain.yaw) + dz * Math.cos(brain.yaw);
  }

  private finishInput(brain: EnemyBrain, env: FigureRunnerEnv, pose: ReturnType<typeof neutralPose>,
    hold: HoldPoseInput, restY: number): FinishPoseInput {
    const rising = brain.isRising && (brain.phase === EnemyPhase.Chase || brain.phase === EnemyPhase.Strafe);
    return {
      phase: brain.phase, height: this.height, attack: brain.currentAttack, zone: brain.zone,
      riseProgress: brain.riseProgress, isRising: rising,
      isTagFacePunch: brain.isTagFacePunch, isBellyPunch: brain.isBellyPunch,
      keepsBellyPunchArm: brain.keepsBellyPunchArm, usesLeftPunch: brain.usesLeftPunch,
      tagFaceDrive: brain.tagFaceDrive, windup: brain.windupProgress, swingTime: this.swingTime,
      isHolding: brain.isHolding,
      setWeaponVisible: v => { this.weaponVisible = v; },
    };
    void pose; void hold; void restY; void env; void brain;
  }

  private backHold = newBackHoldState();

  /**
   * 骨の「1 コマ飛び」を抑えるための、前フレームに流した姿勢。
   * 被弾・段の切替・拘束ポーズの重みの切替で、頭・腕・脚が 1 コマ 0.3〜0.66m 飛ぶ
   * （実測 wallpin #205 で頭 0.32m・足首 0.66m）。腰から下も含めて見る。
   */
  private upperBones: { node: THREE.Object3D; q: THREE.Quaternion; p: THREE.Vector3; w: THREE.Vector3 }[] | null = null;
  /**
   * 表示用の敵の位置。brain.pos が 1 コマで 0.3〜0.4m 飛ぶ（実測 pinball #376 で 0.379m。
   * 攻撃の踏み込み吸収や押し出しで起きる）。ゲームの位置は変えず、見た目だけ速度を制限して運ぶ。
   * 2m 以上離れたら瞬間移動（配置・リスポーン）とみなして合わせる。
   */
  private visualPos: THREE.Vector3 | null = null;
  /** 表示用の向き（visualPos と対。brain.yaw の急な回転を見た目だけなだらかにする）。 */
  private shownYaw: number | null = null;
  /** 前フレームに脚を IK で解いたか（FK→IK の切替で足が 1 コマで飛ぶのを防ぐ）。 */
  private legsExactBefore = false;
  /** 実際に root.position.z へ足している踏み込み量（戻りを滑らかにする）。 */
  private lungeShown = 0;
  private static readonly lungeReturnSpeed = 4;
  private static readonly visualPosSpeed = 3.5;
  private static readonly visualYawSpeed = 12;
  private upperJumpBlend = 0;
  private static readonly upperBoneAngleLimit = 20 * Math.PI / 180;
  private static readonly upperBoneMoveLimit = 0.08;
  private static readonly upperJumpSeconds = 0.06;

  /** 馬乗り・引き起こしの姿勢（EnemyFigure.Mount.cs の ApplyGroundMount / HaulUpPose）。この敵が当事者なら true。 */
  private applyGroundPoses(brain: EnemyBrain, env: FigureRunnerEnv, rig: NonNullable<FigureRunnerEnv['targetRig']>): boolean {
    this.holder.updateWorldMatrix(true, true);
    const mm = this.holder.matrixWorld;
    const myRight = new THREE.Vector3(1, 0, 0).transformDirection(mm);
    const myUp = new THREE.Vector3(0, 1, 0).transformDirection(mm);
    const myForward = new THREE.Vector3(0, 0, 1).transformDirection(mm);

    const haul = env.groundHaul;
    if (haul && haul.attacker === brain && haul.s.active && haul.s.grip > 0.001 && rig.hips && rig.lUpperArm && rig.rUpperArm) {
      solveHaulUp(this.joints, {
        grip: haul.s.grip, lift: haul.s.lift, head: rig.head ?? null, hips: rig.hips,
        chest: rig.chest ?? rig.hips.clone().addScaledVector(myUp.clone().set(0, 1, 0), 0.3),
        herShoulderL: rig.lUpperArm, herShoulderR: rig.rUpperArm, myPos: brain.pos, myRight, height: this.height,
      });
      return true;
    }

    const mount = env.groundMount;
    if (!mount || mount.attacker !== brain || mount.s.stage === CtrlMountBeat.Idle || mount.s.stage === CtrlMountBeat.Approach) return false;
    if (!rig.hips || !rig.chest || !rig.head || !rig.lUpperArm || !rig.rUpperArm) return false;
    const st = mount.s;
    const stageMap: Partial<Record<CtrlMountBeat, PoseMountBeat>> = {
      [CtrlMountBeat.Mount]: PoseMountBeat.Mount, [CtrlMountBeat.Roll]: PoseMountBeat.Roll, [CtrlMountBeat.Windup]: PoseMountBeat.Windup,
      [CtrlMountBeat.Strike]: PoseMountBeat.Strike, [CtrlMountBeat.Recover]: PoseMountBeat.Recover, [CtrlMountBeat.Dismount]: PoseMountBeat.Dismount,
    };
    const stage = stageMap[st.stage];
    if (stage === undefined) return false;
    // ロールで持ち上げる肩: 体の向きの脇（BodyAxis × side）に近い側（C# の RollLeftShoulder）。
    const axis = rig.head.clone().sub(rig.hips); axis.y = 0;
    if (axis.lengthSq() > 1e-8) axis.normalize(); else axis.set(0, 0, 1);
    const liftingSide = new THREE.Vector3().crossVectors(new THREE.Vector3(0, 1, 0), axis).multiplyScalar(st.side);
    const input: MountInput = {
      stage, progress: mountProgress(st), side: st.side, leftPunch: isLeftPunch(st),
      cock: cock(st), drive: drive(st), strugglePulse: mount.strugglePulse,
      nextArmWindup: nextArmWindup(st), armWindup: armWindup(st), escaped: mount.escaped,
      shoulderRoll: shoulderRoll(st), rollLeftShoulder: rig.lUpperArm.clone().sub(rig.rUpperArm).dot(liftingSide) > 0,
      rollPhase: (a, b) => rollPhase(st, a, b),
      strikeTarget: rig.head, herHips: rig.hips, herChest: rig.chest, herUpperArmL: rig.lUpperArm, herUpperArmR: rig.rUpperArm,
      time: env.time ?? 0, myPos: brain.pos, myRight, myForward, myUp,
      baseHips: new THREE.Vector3(this.poseState.hipsX, this.poseState.hipsY, this.poseState.hipsZ),
      torsoPitch: this.poseState.torsoPitch, torsoYaw: this.poseState.torsoYaw, torsoRoll: this.poseState.torsoRoll,
      legRPitch: this.poseState.legRPitch, legLPitch: this.poseState.legLPitch,
      kneeRAngle: this.poseState.kneeRAngle, kneeLAngle: this.poseState.kneeLAngle,
      setWeaponVisible: v => { this.weaponVisible = v; },
    };
    applyGroundMount(this.joints, input);
    return true;
  }

  /**
   * 各 HoldPose を呼ぶ（C# の LateUpdate 群。姿勢の後に、手首・拳を彼女の体へ合わせる）。
   * 現状は BackHoldPose（背後からの掴み・羽交い締め・腹パン／顔パン・突き飛ばし・受け渡し）。
   * Pin / BearHug / Ankle / HaulUp は rig/ に式があり、同じ形で呼び出しを足す。
   */
  private applyHoldPoses(brain: EnemyBrain, env: FigureRunnerEnv, dt: number): void {
    const rig = env.targetRig;
    if (!rig || !rig.head || !rig.lUpperArm || !rig.rUpperArm) return;
    this.holder.updateWorldMatrix(true, true);
    // 馬乗り（ApplyGroundMount）と引き起こし（HaulUpPose）: 跨っている敵・起こしている敵だけ。
    if (this.applyGroundPoses(brain, env, rig)) return;
    const hold = brain.hold;
    const mine = !!hold && hold.isGrappled && hold.captor === brain;
    const zone = brain.zone;
    const head = rig.head;
    const input: BackHoldInput = {
      punchPoseWeight: brain.punchPoseWeight, keepsBellyPunchArm: brain.keepsBellyPunchArm,
      isPreparingGrab: brain.isPreparingGrab, windup: brain.windupProgress, heldThrowPull: brain.heldThrowPull,
      isPreparingFrontGrab: brain.isPreparingFrontGrab, isPushing: brain.isPushing, pushElapsed: brain.pushElapsed,
      isHolding: brain.isHolding, isCatching: brain.isCatching, isHandOffLocked: brain.isHandOffLocked,
      isTagPunch: brain.isTagPunch, isTagFacePunch: brain.isTagFacePunch, usesLeftPunch: brain.usesLeftPunch,
      zone, bodyTargetBias: brain.bodyTargetBias, tagFacePower: brain.tagFacePower,
      isBellyPunch: brain.isBellyPunch, bellySinkDrive: brain.bellySinkDrive, bellyPunchDrive: brain.bellyPunchDrive,
      phase: brain.phase, attack: brain.currentAttack,
      tagFaceOutside: new THREE.Vector3(Math.cos(brain.yaw), 0, -Math.sin(brain.yaw)).multiplyScalar(brain.usesLeftPunch ? -1 : 1),
      heldBellyPunchFold: 0, debugTorsoPitch: 0, heldFacePunchFlick: 0, heldBellyCaptorLift: 0, heldFaceCaptorBrace: 0,
      heldFacePunchImpulse: 0, heldComboDangle: 0, finisherHoistWeight: 0,
      herPos: env.herPos, herForward: env.herForward, herRight: env.herRight ?? new THREE.Vector3(env.herForward.z, 0, -env.herForward.x),
      head, neck: rig.neck ?? null, hips: rig.hips ?? null,
      // VRM（three.js）の左手は Unity 空間では右側にある。BackHoldPose は Unity の式をそのまま移植しているので、
      // VRM の骨は three 空間で左右が鏡像なので、左右を入れ替えて渡す。入れ替えないと背後拘束の腕が逆になり、脇の下を通らない。
      upperArmL: rig.rUpperArm, upperArmR: rig.lUpperArm, lowerArmL: rig.rLowerArm ?? null, lowerArmR: rig.lLowerArm ?? null,
      punchTarget: brain.world.punchTarget?.(zone, brain.bodyTargetBias) ?? head.clone(),
      grappleKind: mine && hold ? hold.kind : null,
      grabContactWeight: hold ? hold.grabContactWeight : 0,
      pinHandOffGrip: hold ? hold.pinHandOffGrip(brain) : 0,
      handOffTurn: hold ? hold.handOffTurn : 0,
      catchImpact: brain.isCatching ? brain.catchImpact : 0,
      grabCaptorIsMe: mine, height: this.height, dt, time: env.time ?? 0,
    };
    // ベアハッグ（BearHugPose）: 両腕を彼女の上腕の外から背中へ回して抱える。
    if (mine && hold && hold.kind === GrappleKind.BearHug && brain.isBearHugging) {
      // SAFETY: ベアハッグの IK は「位置だけ」を使う口なので、位置を持つ最小の形に合わせる。
      const at = (v: THREE.Vector3 | null | undefined) => (v ? ({ position: v } as unknown as THREE.Object3D) : null);
      const herUp = new THREE.Vector3(0, 1, 0);
      const herRight = input.herRight;
      solveBearHug(this.joints, {
        LHand: at(rig.lHand), RHand: at(rig.rHand), LLowerArm: at(rig.lLowerArm), RLowerArm: at(rig.rLowerArm),
        LUpperArm: at(rig.lUpperArm), RUpperArm: at(rig.rUpperArm), Head: at(rig.head), Spine: at(rig.spine), Chest: at(rig.chest),
        right: herRight, up: herUp, forward: env.herForward,
      }, {
        liftPulse: hold.liftPulse, squeezePulse: hold.squeezePulse, pullPulse: hold.pullPulse,
        frontEscapePoseWeight: hold.frontEscapePoseWeight, frontEscapeEffort: hold.frontEscapeEffort, strugglePulse: hold.strugglePulse,
      }, this.height, env.herPos, herUp, herRight, env.herForward, env.time ?? 0);
      return;
    }
    // 足取り（AnkleHoldPose）: 足首に近い側の腕で足首を、もう片方で少し上（すね）を掴んで両手で引き止める。
    if (mine && hold && hold.kind === GrappleKind.AnkleGrab && brain.isHolding && rig.lFoot && rig.hips) {
      const mm = this.holder.matrixWorld;
      solveAnkleHold(this.joints, rig.lFoot, rig.hips, brain.pos, new THREE.Vector3(1, 0, 0).transformDirection(mm));
      return;
    }
    // 押さえつけ（PinHoldPose）: 膝を腹の表面へ合わせ、両手で彼女の前腕を掴む。
    if (mine && hold && hold.kind === GrappleKind.Pin && brain.isPinning) {
      const mm = this.holder.matrixWorld;
      const myRight = new THREE.Vector3(1, 0, 0).transformDirection(mm);
      const myUp = new THREE.Vector3(0, 1, 0).transformDirection(mm);
      const myForward = new THREE.Vector3(0, 0, 1).transformDirection(mm);
      if (hold.kneePulse > 0 && rig.spine && rig.chest) {
        const { belly } = pinBellyPoint(rig.spine, rig.chest, env.herForward, env.herPos, this.height);
        const left = !(env.cameraOnRight ?? true);
        const kick = Mathf.smoothStep(0, 1, hold.kneePulse);
        alignPinKnee(this.joints, left, belly, kick, myUp, myForward, this.holder.getWorldQuaternion(new THREE.Quaternion()));
        // 膝を届かせる骨盤の踏み込みと同じフレームに、跳ね上がる顔から胸と顎を引く。
        braceHoldUpperBody(this.joints, 33 * kick, 0, 20 * kick, {
          pitch: this.poseState.torsoPitch, yaw: this.poseState.torsoYaw, roll: this.poseState.torsoRoll, headPitch: this.poseState.headPitch,
        });
      }
      if (rig.lUpperArm && rig.lLowerArm && rig.rUpperArm && rig.rLowerArm) {
        // C# は Solve(false, 彼女の左腕) / Solve(true, 右腕)。VRM の骨は three 空間で左右が鏡像なので、同じ側へ届くように入れ替える。
        const lift = 0.12 * Mathf.clamp01(hold.progress);
        solvePinHold(this.joints, false, rig.rUpperArm, rig.rLowerArm, rig.rHand ?? null, hold.grabContactWeight, lift, myRight, myForward, myUp);
        solvePinHold(this.joints, true, rig.lUpperArm, rig.lLowerArm, rig.lHand ?? null, hold.grabContactWeight, lift, myRight, myForward, myUp);
      }
      return;
    }
    if (input.grappleKind !== null && input.grappleKind !== GrappleKind.Back && !brain.isPushing && !brain.isCatching) return;
    const m = this.holder.matrixWorld;
    const right = new THREE.Vector3(1, 0, 0).transformDirection(m);
    const up = new THREE.Vector3(0, 1, 0).transformDirection(m);
    const forward = new THREE.Vector3(0, 0, 1).transformDirection(m);
    stepBackHold(this.joints, this.backHold, input, brain.pos, right, forward, up);
  }

  get isWeaponVisible(): boolean { return this.weaponVisible; }
  get walkPhase(): number { return this.motion.walkPhase; }
}

// solveLegIK を遅延 import せずに使うための薄いラッパ（enemyFigureFinish の公開 API）。
import { solveLegIK as solveLeg } from '../rig/enemyFigureFinish';
