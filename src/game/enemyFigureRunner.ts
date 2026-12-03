// EnemyFigure.Step() / LateUpdate() 相当の結線 runner。
// EnemyBrain の状態を読み、移植済みの各姿勢関数（Step.cs / HoldPose 群 / Mount.cs）へ流す。
// Unity の MonoBehaviour 依存（EnemyFigure 自身）は持たず、buildEnemyFigure() の骨格と EnemyBrain を注入する。
import * as THREE from 'three';
import { AttackId, EnemyPhase, PunchZone, type EnemyBrain } from './enemyBrain';
import type { EnemyJoints } from '../rig/enemyFigure';
import { step as stepBackHold, newBackHoldState, type BackHoldInput } from '../rig/backHoldPose';
import { GrappleKind } from '../core';
import { solveBearHug, solveOverheadHold, solveWallAssist } from '../rig/wallHoldPoses';
import { WallStage } from './grappleSession';
import { solvePinHold, pinBellyPoint, alignPinKnee } from '../rig/pinHoldPose';
import { braceHoldUpperBody, solveAnkleHold, solveWallKneeStrike } from '../rig/holdPoseIk';
import { applyGroundMount, MountBeat as PoseMountBeat, type MountInput } from '../rig/mountPose';
import { solveHaulUp } from '../rig/haulUpPose';
import { MountBeat as CtrlMountBeat, armWindup, cock, drive, isLeftPunch, nextArmWindup, progress as mountProgress, rollPhase, shoulderRoll, type GroundMountState } from './feel/groundMount';
import { HaulBeat, embraceWeight, type HaulState } from './feel/groundHaul';
import { Mathf } from '../unity/math';
import { figureDimensions } from '../rig/enemyFigure';
import {
  newFigureMotion, newEnemyPoseState, neutralPose, tickMotion,
  buildPhasePose, applyPhasePose, sampleRise, RiseFall, RiseHip, RiseTorso, RiseYaw,
  RiseHead, RiseArmR, RiseArmL, RiseElbowR, RiseElbowL, RiseKnee, RiseLeg,
  type PoseInput, type EnemyPoseState,
} from '../rig/enemyFigurePose';
import {
  buildHeldPose, buildHaulPose, holdInputFromBrain, type HoldPoseInput, type WallKneeInput,
} from '../rig/enemyFigureHoldPose';
import {
  buildFinishPose, applyLunge, applyWeaponCharge, floorLift,
  type FinishPoseInput,
} from '../rig/enemyFigureFinish';
import type { WallQuery } from './wallDirector';

/** 結線に必要な追加の入力（EnemyWorld から取れない Camera / GroundMount / 壁など）。 */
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
  /** 壁のクエリ（WallDirector を渡す）。 */
  wall?: WallQuery<any> | null;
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
    this.holder.position.copy(brain.pos);
    this.holder.rotation.set(0, brain.yaw, 0);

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

    // --- 2) 掴み・拘束・タッグ・壁（Step.cs の BuildHeldPose 群） ---
    const holdInput: HoldPoseInput = holdInputFromBrain(brain, this.height, dt || 1 / 60,
      env.cameraOnRight ?? true, env.tagPose, this.swingTime);
    const hold = brain.hold;
    const wallKnee = this.wallKneeInput(brain, env);
    buildHeldPose(pose, holdInput, hold, wallKnee);
    // 引きずり起こし: 起こしている敵は、かがんで掴み、立ちながら後ろへ反って引き上げる（BuildHaulPose。Grab 以降）。
    const haul = env.groundHaul;
    if (haul && haul.attacker === brain && haul.s.active && haul.s.stage >= HaulBeat.Grab) {
      buildHaulPose(pose, { crouch: haul.s.crouch, lean: haul.s.lean, embrace: embraceWeight(haul.s) }, this.height);
    }

    // --- 3) 立ち上がり・手首・壁の段階（Step.cs の BuildGetUpPose / BuildWristPose） ---
    const finishInput = this.finishInput(brain, env, pose, holdInput, restY);
    buildFinishPose(pose, finishInput, hold);
    this.weaponVisible = !(holdInput.attack === AttackId.Grab &&
      (brain.phase === EnemyPhase.Windup || brain.phase === EnemyPhase.Attack || brain.phase === EnemyPhase.Recover));

    // --- 4) 補間して関節へ流し込む（Step.cs の ApplyPoseTarget） ---
    applyPhasePose(this.joints, pose, this.poseState,
      { ...phaseInput, instant: inv, isTagFacePunch: brain.isTagFacePunch }, dt || 1 / 60);

    // --- 5) 足 IK（接地）・床クランプ・踏み込み・発光 ---
    const d = figureDimensions(this.height);
    if (pose.LegsExact) {
      // 既存の solveLegIK をposeの目標で呼ぶ（rootWorldYaw は brain.yaw）
      solveLeg(this.joints, pose, this.poseState, brain.yaw, d.thigh, d.shin);
    }
    const lift = floorLift(this.joints, this.poseState.fallAngle);
    this.joints.root.position.y += lift;
    const lunge = applyLunge(pose, finishInput, hold, this.targetGap(brain, env));
    this.joints.root.position.z += lunge;

    const charge = brain.phase === EnemyPhase.Windup ? Math.max(0, Math.min(1, brain.windupProgress)) : 0;
    const blend = 1 - Math.exp(-16 * (dt || 1 / 60));
    this.charge += (charge - this.charge) * blend;
    if (env.weaponMaterial) applyWeaponCharge(env.weaponMaterial, this.charge, env.time ?? 0);

    // --- 6) 各 HoldPose（LateUpdate 相当、姿勢の後に手首を対象へ合わせる） ---
    this.applyHoldPoses(brain, env, dt);
  }

  /** 彼女までの前後距離（踏み込みと拳のホーミングに使う）。 */
  private targetGap(brain: EnemyBrain, env: FigureRunnerEnv): number {
    const dx = env.herPos.x - brain.pos.x;
    const dz = env.herPos.z - brain.pos.z;
    return dx * Math.sin(brain.yaw) + dz * Math.cos(brain.yaw);
  }

  private wallKneeInput(brain: EnemyBrain, env: FigureRunnerEnv): WallKneeInput | null {
    const q = env.wall ?? brain.world.wall;
    if (!q || !brain.player || !brain.hold || !brain.hold.isWallPin) return null;
    const coil = q.wallSplitKneeWeight(brain) ?? 0;
    const thrust = q.wallSplitKneeThrust(brain) ?? 0;
    if (coil <= 0 && thrust <= 0) return null;
    const herPos = env.herPos;
    const dxL = brain.pos.x - herPos.x;
    return {
      coil, thrust,
      kick: q.splitKick,
      leftKnee: dxL < 0,
    };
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
      wallStage: brain.hold?.session.stage,
      wallPhaseProgress: brain.hold?.session.stageProgress,
      wallTossSide: env.wall?.wallTossSide,
    };
    void pose; void hold; void restY; void env; void brain;
  }

  private backHold = newBackHoldState();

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
   * Pin / BearHug / Overhead / WallAssist / Ankle / HaulUp / WallKnee は rig/ に式があり、同じ形で呼び出しを足す。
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
      // 壁の腕（wallArms）と同じく左右を入れ替えて渡す。入れ替えないと背後拘束の腕が逆になり、脇の下を通らない。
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
    // 壁の手首固定（OverheadHoldPose）= 拘束役、壁の二人目・三人目（WallAssistPose）= アシスト。両腕で彼女の手首・前腕を掴み、腹を打つ。
    // Unity は PinHoldPose（膝の合わせ。腰を動かす）→ OverheadHoldPose（腕）の順（EnemyFigure が PinHoldPose を先に AddComponent する）。
    // 腕は腰が動いたあとの肩で狙わないと、膝のあいだ手が彼女の手首から離れる。拘束役は、膝の合わせのあとに呼ぶ。
    const wallArms = (): boolean => {
    if (hold && hold.isGrappled && hold.isWallPin) {
      const ws = hold.session;
      const at = (v: THREE.Vector3 | null | undefined) => (v ? ({ position: v } as unknown as THREE.Object3D) : null);
      const tr = {
        // 彼女の左右: VRM（three.js の右手系）の左手は、Unity（左手系）の同じ座標では右手の位置にある。壁の腕の左右の対応（Unity の式）に合わせて入れ替える。
        LHand: at(rig.rHand), RHand: at(rig.lHand), LLowerArm: at(rig.rLowerArm), RLowerArm: at(rig.lLowerArm),
        LUpperArm: at(rig.rUpperArm), RUpperArm: at(rig.lUpperArm), Head: at(rig.head), Spine: at(rig.spine), Chest: at(rig.chest),
        right: input.herRight, up: new THREE.Vector3(0, 1, 0), forward: env.herForward,
      };
      const torso = { pitch: this.poseState.torsoPitch, yaw: this.poseState.torsoYaw, roll: this.poseState.torsoRoll, headPitch: this.poseState.headPitch };
      const age = (w: unknown) => ws.strikeOf(w as never)?.age ?? -1;
      const face = (w: unknown) => ws.strikeOf(w as never)?.face ?? false;
      const windup = (w: unknown) => ws.strikeOf(w as never)?.windup ?? 0.16;
      if (hold.captor === brain) {
        // 彼女の手首を敵の手首へ寄せる処理（settleWrist）は彼女自身の骨を曲げる。位置だけの rig では動かせず、彼女の腕は彼女側の姿勢（壁の重み）が担当するので、上腕は渡さない。
        solveOverheadHold(this.joints, { ...tr, LUpperArm: null, RUpperArm: null } as never, {
          wallGripWeight: ws.wallGripWeight, wallRestraintWeight: ws.wallRestraintWeight, wallAdhereWeight: ws.stage === WallStage.Held ? 1 : 0,
          wallTossLower: ws.wallTossLower, isWallToss: ws.isWallToss, wallPhase: ws.stage,
          wallSplitWeight: ws.splitWeight, wallSplitWeightR: ws.splitWeightR, wallGangWeight: ws.gangWeight,
          splitPunchAgeOf: age, splitFaceOf: face, splitWindupOf: windup,
        }, brain, brain.pos, env.herPos, env.herForward, input.herRight, env.time ?? 0, torso);
      } else if (ws.assist === (brain as unknown) || ws.third === (brain as unknown)) {
        solveWallAssist(this.joints, tr as never, {
          wallSplitWeight: ws.splitWeight, wallSplitWeightR: ws.splitWeightR, wallAssistGrip: hold.wallAssistGrip,
          wallGangWeight: ws.gangWeight, third: ws.third,
          splitPunchAgeOf: age, splitFaceOf: face, splitWindupOf: windup,
        }, brain, brain.pos, env.herPos, env.herForward, input.herRight, torso);
        return true; // 通常の背後拘束の腕（stepBackHold）で上書きしない
      }
    }
    return false;
    };
    if (hold?.captor !== brain && wallArms()) return;
    // 壁の二体がかりの膝入れ・蹴り（WallKneeStrikePose）: 内側の脚の付け根を回し、膝（蹴りは足首）が腹の点を向くようにする。
    const wallQuery = env.wall ?? brain.world.wall;
    if (hold && hold.isGrappled && hold.isWallPin && wallQuery) {
      const thrust = wallQuery.wallSplitKneeThrust(brain) ?? 0;
      if (thrust > 0.02) solveWallKneeStrike(this.joints, env.herPos, env.herForward, thrust, wallQuery.splitKick);
    }
    // 押さえつけ（PinHoldPose）: 膝を腹の表面へ合わせ、両手で彼女の前腕を掴む（壁以外）。
    if (mine && hold && hold.kind === GrappleKind.Pin && brain.isPinning) {
      const mm = this.holder.matrixWorld;
      const myRight = new THREE.Vector3(1, 0, 0).transformDirection(mm);
      const myUp = new THREE.Vector3(0, 1, 0).transformDirection(mm);
      const myForward = new THREE.Vector3(0, 0, 1).transformDirection(mm);
      if (hold.kneePulse > 0 && rig.spine && rig.chest) {
        const { belly } = pinBellyPoint(rig.spine, rig.chest, env.herForward, env.herPos, this.height, hold.isWallPin);
        const left = !(env.cameraOnRight ?? true);
        const kick = Mathf.smoothStep(0, 1, hold.kneePulse);
        alignPinKnee(this.joints, left, belly, kick, hold.isWallPin, myUp, myForward, this.holder.getWorldQuaternion(new THREE.Quaternion()));
        // 膝を届かせる骨盤の踏み込みと同じフレームに、跳ね上がる顔から胸と顎を引く。
        braceHoldUpperBody(this.joints, 33 * kick, 0, 20 * kick, {
          pitch: this.poseState.torsoPitch, yaw: this.poseState.torsoYaw, roll: this.poseState.torsoRoll, headPitch: this.poseState.headPitch,
        });
      }
      if (!hold.isWallPin && rig.lUpperArm && rig.lLowerArm && rig.rUpperArm && rig.rLowerArm) {
        // C# は Solve(false, 彼女の左腕) / Solve(true, 右腕)。VRM の骨は three 空間で左右が鏡像なので、同じ側へ届くように入れ替える。
        const lift = 0.12 * Mathf.clamp01(hold.progress);
        solvePinHold(this.joints, false, rig.rUpperArm, rig.rLowerArm, rig.rHand ?? null, hold.grabContactWeight, lift, myRight, myForward, myUp);
        solvePinHold(this.joints, true, rig.lUpperArm, rig.lLowerArm, rig.lHand ?? null, hold.grabContactWeight, lift, myRight, myForward, myUp);
      }
      wallArms(); // 拘束役の腕は、膝の合わせで腰が動いたあとに当てる
      return;
    }
    if (hold?.captor === brain) wallArms(); // 押さえつけの分岐に入らなかった拘束役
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
