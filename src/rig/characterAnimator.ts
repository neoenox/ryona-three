// CharacterAnimator（Unity: RyonaGame/Runtime/Rig の CharacterAnimator.*.cs）の移植。手続き的モーションの本体。
// アニメーションクリップを使わず、ボーンを直接動かす。すべて ProceduralRig の「向き指定」と 2 ボーン IK だけで組む。
//
// 移植済み: 状態機械（Idle / Walk / Stagger / Down / Attack / Guard / GetUp / Grabbed の遷移と LateUpdate）、
//   立ち・ガード・歩き・攻撃・怯み・倒れ・起き上がり・掴みの各ポーズ、
//   ApplyPoseToRig（脚の IK・かかと・倒れ・うつ伏せの腕・押し返し）、ArmDirection、
//   顔の弾き（ApplyFaceFlick）、向き直り・オートエイム、被弾・怯み・復帰・振りほどきへの反応。
//   倒れは 4 拍（支えが消える → 落下 → 着地 → 脱力）。腰・傾き・手足は 1 つの落下変数から作る（tests/rig/poseDown.test.ts）。
// 同じディレクトリの別モジュールに分離済み: HeldPunch / Hauled / MountRoll / poseGrabbed。
// 未対応: UpdateDreadLook（拘束中の視線）。`usedFallbackPose` が残る状態は HUD に表示される。
//
// 外へ読みに行く相手は、読むものだけのインターフェース（GrappleView / MotorView / CombatView）にした。
import * as THREE from 'three';
import { AttackData, AttackKind, GrappleKind, HitResult, StaggerTier } from '../core';
import { PlayerStats, PunchZone } from '../game/playerStats';
import { Signal } from '../game/signal';
import {
  Mathf, add, angleAxis, angleBetween, cross, euler as euler3, lerpV, lookRotation, mul, normalized, qInv, qMul, quatAngle,
  rotate, rotateTowards, slerpV, sub, v3, Vec,
} from '../unity/math';
import { UTransform } from '../unity/transform';
import { PoseValues, DownFallSeconds, ShoveSeconds, Stance, mirrorX, zeroPose } from './poseValues';
import { ProceduralRig } from './proceduralRig';
import { HeldPunchState, PunchDirectorView } from './heldPunch';
import { GrabbedHost, poseFinisherBuckle, poseGrabbed } from './poseGrabbed';
import { MountBeat, MountView, applyGroundMountReaction } from './mountRoll';
import { HaulView, applyHaulDaze, poseHauled, proneHauledArmDirections } from './hauled';
import { copyPoseInto, lerpPoseInto, poseJumpRatio } from './poseJump';


export enum AnimState {
  Idle = 0,
  Walk = 1,
  Stagger = 2,
  Down = 3,
  Attack = 4,
  Guard = 5,
  GetUp = 6,
  /** 敵に掴まれてもがいている。移動も攻撃もできない。 */
  Grabbed = 7,
}

/** 掴みの状態（Unity の PlayerGrapple）。姿勢が読むものだけ。 */
export interface GrappleView {
  readonly isGrappled: boolean;
  readonly isHandingOff: boolean;
  readonly kind: GrappleKind;
  /** 突き飛ばされた瞬間の脈（0..1）。 */
  readonly pushPulse: number;
  /** 拘束している敵（被弾が拘束役自身のものかを見分ける）。 */
  readonly captor: unknown | null;
  readonly escaped?: Signal;
  readonly released?: Signal;

  // --- PoseGrabbed が読む値（省略すると 0 / なし）---
  /** 引き起こしから直接入った拘束か（腕を下ろしたまま固定する）。 */
  readonly haulHandoff?: boolean;
  /** 突き飛ばされた向き（ワールド）。 */
  readonly pushDirection?: THREE.Vector3;
  /** 受け止める側の状態（受け止められたら膝を折る）。 */
  readonly captorCatch?: { isCatching: boolean; catchImpact: number } | null;
  readonly recoveryPoseWeight?: number;
  readonly recoveryStep?: number;
  readonly handOffTurn?: number;
  readonly recoveryTravel?: number;
  readonly recoveryDistance?: number;
  readonly recoveryLift?: number;
  /** もがきの脈（0..1）。 */
  readonly strugglePulse?: number;
  readonly frontEscapePoseWeight?: number;
  readonly frontEscapeEffort?: number;
  /** 掴まれてからの経過秒。 */
  readonly heldSeconds?: number;
  readonly liftPulse?: number;
  readonly squeezePulse?: number;
  readonly pullPulse?: number;
  readonly progress?: number;
  readonly hasTimeLimit?: boolean;
  readonly remaining?: number;
  readonly kneePulse?: number;
  readonly kneeResetLift?: number;
  readonly kneeExhaustion?: number;
}

/** 移動（Unity の PlayerMotor）。 */
export interface MotorView {
  /** 踏み込みで root が前へ出た量（足を後ろへ残すのに使う）。 */
  readonly lungeTravel: number;
  /** 向き（ワールド、Unity 空間）。 */
  readonly forward: THREE.Vector3;
  readonly isAirborne: boolean;
  readonly beltFacing: boolean;
  readonly laneFacingSign: number;
}

/** 攻撃（Unity の PlayerCombat）。 */
export interface CombatView {
  readonly isAttacking: boolean;
  /** いまの攻撃（発生・持続・硬直と種類。姿勢の速さと形を決める）。 */
  readonly currentAttack?: AttackData | null;
  /** 狙っている相手までの距離（近いとき拳の止まる位置を手前へ寄せる）。 */
  readonly aimDistance?: number;
  readonly attackStarted?: Signal<AttackData>;
}

export interface AnimatorDeps {
  rig: ProceduralRig;
  /** アニメータの付いた Transform（Unity の transform。VRM 側）。 */
  model: UTransform;
  /** プレイヤーの根（Unity の transform.root。向き直りで回す）。省略すると model と同じ。 */
  body?: UTransform;
  stats?: PlayerStats<any> | null;
  motor?: MotorView | null;
  combat?: CombatView | null;
  grapple?: GrappleView | null;
  /** カメラの位置（Unity 空間）。顔を殴られたとき、顔をカメラ側へ背けるのに使う。 */
  cameraPosition?: () => THREE.Vector3 | null;
  /** 引きずり起こし（GroundHaulUp）。彼女の姿勢を作っている間だけ値を返す。 */
  haul?: () => HaulView | null;
  /** 馬乗り（GroundMountAttack）。起き上がりを止めている間だけ値を返す（Unity: MountBlocksGetUp）。 */
  mount?: () => MountView | null;
  log?: (message: string) => void;
}

/** 拘束中に殴ってきた相手（Unity の EnemyBrain）。顔を殴られたときに拳の押す向きを出すためだけに読む。 */
interface HeldHitAttacker {
  readonly pos: THREE.Vector3;
  readonly forward: THREE.Vector3;
  readonly right: THREE.Vector3;
  readonly usesLeftPunch: boolean;
}

/** 1 フレームの時間（Unity の Time.*）。 */
export interface AnimatorFrame {
  time: number;
  deltaTime: number;
  unscaledTime?: number;
  unscaledDeltaTime?: number;
  /** ヒットストップ中か（timeScale = 0 でも、当たり・ダウンの姿勢だけは進める）。 */
  hitStopActive?: boolean;
  frameCount?: number;
}

export class CharacterAnimator implements GrabbedHost {
  // ---------------------------------------------------------------- 調整値
  StrideLength = 0.42;
  StepHeight = 0.075;
  ArmSwing = 0.85;
  /** 歩きの腰の沈み（構えの −0.085 より浅い）。 */
  WalkHipsY = -0.03;
  /** 歩きで肩が脚と逆へ回る角度（度）。 */
  WalkTorsoTwist = 6;
  /**
   * 歩きの腕の開き（体の外へ、上腕・前腕のベクトルの X）。0.10 / 0.05 では振った手が腰・腿に食い込んだ
   * （手と腿の骨の線のすき間を 1 周期で測り、太めのズボンの表面 ~0.10m より外になる値。実測 0.12m）。
   */
  WalkArmSpreadUpper = 0.30;
  WalkArmSpreadFore = 0.20;
  /**
   * 歩きの手首のひねり（度、左手。右手は逆符号）と握り。親指は握りの量だけ人差し指へ寄せる作りなので、
   * 0.35 では寄りきらず、T ポーズ由来の外へ開いた親指が残った。0.55 で指が自然に丸まり、親指が人差し指に沿う。
   */
  WalkHandRoll = 0;
  WalkGrip = 0.55;
  /** 状態が切り替わったとき、前の姿勢から寄せる秒数。 */
  IdleBlendSeconds = 0.16;
  /**
   * 攻撃状態に入るときの寄せの下限。発生の長さに比例させて 0.06〜0.12 秒で使う（attackBlendSeconds）。
   * 0.10 秒にすると、軽い一撃では寄せが打ち込みと重なって拳が 1 コマ 0.23m 飛んだ（実測）。
   * 拳の速さは打ち込みの速度配分（poseAttack の p）側でも均す。
   */
  AttackBlendSeconds = 0.06;
  DownBlendSeconds = 0.10;
  /** ガードを出してから構え終わるまで。 */
  GuardBlendSeconds = 0.09;
  /** ガード中に殴られたとき、押し返される演出の長さ。 */
  GuardRecoilSeconds = 0.18;
  /**
   * 速い旋回中に体を持ち上げる上限（m）。靴の高さ（約 8cm）に近づける。
   * 5cm では靴底が床をかすめて「滑った」と読めた（実測）。
   */
  PivotLiftHeight = 0.07;
  /** これ未満の角速度（rad/s）では浮かせない（歩きの向き変え・小さな向き直し）。 */
  PivotLiftMinSpeed = 1.5;
  /** しきい値からこの幅（rad/s）で上限まで上がる。 */
  PivotLiftSpeedRange = 7;
  /** 浮き上がり／下りる速さ（m/s）。上がりは 0.05 秒、下りは 0.09 秒ほど。 */
  PivotLiftRiseSpeed = 1.5;
  PivotLiftFallSpeed = 0.8;
  /** 倒れてから立ち上がり終わるまでの秒数。 */
  GetUpSeconds = 0.80;

  /** 検証用: 歩く向きを固定する（(0,1) = 前進、(1,0) = 右への横歩き）。null なら実際の移動から作る。 */
  static WalkDirectionOverride: THREE.Vector2 | null = null;

  /** 歩行で足が接地した瞬間（0 = 左、1 = 右）。足音をアニメーションに合わせる。 */
  readonly footstep = new Signal<number>();

  // ---------------------------------------------------------------- 外とのつなぎ
  readonly rig: ProceduralRig;
  readonly model: UTransform;
  readonly body: UTransform;
  stats: PlayerStats<any> | null;
  motor: MotorView | null;
  combat: CombatView | null;
  grapple: GrappleView | null;
  cameraPosition: () => THREE.Vector3 | null;
  log: ((message: string) => void) | null;
  /** 引きずり起こし。null を返す間は通常のダウン姿勢。 */
  haul: () => HaulView | null;
  mount: () => MountView | null;
  /** 相手の腕を掴み返さず腕を下ろしている残り秒（Time.time の期限）。 */
  private _haulDazeUntil = -1;
  /** 引き起こし直後の Dazed を出し始めた時刻。0.9 秒で通常の拘束姿勢へ戻す。 */
  private _haulHandoffAt = -1;

  /** 未移植の状態で暫定の立ち姿を使ったとき、その状態が入る（直近のフレーム）。 */
  usedFallbackPose: AnimState | null = null;

  // ---------------------------------------------------------------- 状態
  private _state = AnimState.Idle;
  private _stateTime = 0;
  private _stateDuration = 0;
  private _blend = 1;
  /** 足を床に残すための踏み込み量（前へ出るのは即座、戻りはゆっくり）。 */
  private _lungeComp = 0;
  /**
   * 速い旋回中に体を浮かせる量（m）。床に貼ったままだと、体と一緒に足が床を掃いて滑って見える。
   * 見た目だけの持ち上げで、ゲームの位置（session.body.position）は変えない。描画側がこれを足す。
   */
  private _pivotLift = 0;
  private _lastYaw = 0;
  private _yawReady = false;
  private _blendSeconds = 0.16;
  private _appliedPose: PoseValues | null = null;
  private _poseCatchUp = 0;
  private _poseCatchUpSeconds = 0.14;
  private _bound = false;
  private _pendingQuickGetUp = 0;
  private _hitStateNeedsBlend = false;

  private time = 0;
  deltaTime = 0;
  private unscaledTime = 0;
  private frameCount = 0;

  // 歩き
  private _walkPhase = 0;
  private _walkDir = new THREE.Vector2(0, 1);
  private _planarSpeed = 0;
  private _lastPosition: THREE.Vector3;
  private _lastWalkU = -1;

  // 立ち・ガード・突き放し
  private _guardRecoil = 0;
  private _shoveTime = 0;
  private _tired = 0;
  private _tiredHold = false;

  // 被弾
  private _tier: StaggerTier = StaggerTier.None;
  private _stunPlayed = false;
  private _hurtSide = 0;
  private _faceFlickAt = -10;
  private _faceFlickLogged = false;
  private _hasFaceYaw = false;
  private _faceYaw = new THREE.Quaternion();

  // ソフトオートエイム
  private _hasAim = false;
  private _aimStart = new THREE.Quaternion();
  private _aimYaw = new THREE.Quaternion();
  private _aimTime = 0;

  // ダウン
  private _downFallSeconds = DownFallSeconds;
  private _downLaunched = false;
  private _downForward = false;
  private _groundRolled = false;
  /** 馬乗りの反応の重み（Roll→Windup で fear が 0→1 に飛ぶため 0.18 秒で追う）。 */
  private _mountGuardBlend = 0;
  /** 前フレームがロール段だったか（段境界で姿勢ブレンドを始めるため）。 */
  private _wasMountRoll = false;
  /** 倒れ始める瞬間の腰の位置（構え・被弾姿勢から取る）。倒れはここから下がり続ける。 */
  private _downStartHipsY = Stance.HipsY;
  private _downStartHipsZ = Stance.HipsZ;
  private _proneToeBlend = 0;
  /** 膝が床を割らないようにする足首の持ち上げ量（レート制限つき）。 */
  private _kneeLiftL = 0;
  private _kneeLiftR = 0;
  /** 伏せているときの腕の向き（GetUp の開始を滑らかにつなぐ）。 */
  private _proneArms: { lU: THREE.Vector3; lF: THREE.Vector3; rU: THREE.Vector3; rF: THREE.Vector3 } | null = null;
  private _airBlend = 0;
  /** 死んで脱力した度合い（0 = 生きている、1 = 死体）。倒れたままの呼吸を止めるのに使う。 */
  private _deathLimp = 0;
  /** 死んでからの経過秒数。立てた膝が滑り落ちる二次モーションの時計（復帰で 0 に戻す）。 */
  private _deadSeconds = 0;
  /** 立てた膝が外へ滑り落ちて脚が伸びた度合い（0 = 立てたまま、1 = 伸びきる）。 */
  private _deathRelax = 0;
  private _downLandedAt = -1;
  private _downLandRaised = false;
  /** 倒れに入った直後のブレンドか（この間は姿勢を寄せない）。 */
  private _downEntryBlend = false;
  /** 体が床に着いた瞬間。引数は着地の強さ（0..1）。 */
  readonly bodyLanded = new Signal<number>();

  // 腕の向きの変換
  private _leftOut = v3(-1, 0, 0);
  private _rightOut = v3(1, 0, 0);
  private _axesReady = false;
  private _armFollowYaw = 0;
  private _armFollowPitch = 0;
  private _armFollowRoll = 0;

  // 姿勢を組んだ後の頭の位置（次のフレームで「敵の顔を見る」角度を測るのに使う）
  private _posedHeadPosition = v3();
  private _hasPosedHead = false;

  // 掴みの種類が変わった瞬間の検出
  private _lastGrappleKind: GrappleKind | null = null;
  private _wasHandingOff = false;

  /** 拘束中に殴られたときの折れ・首の振れ・グロッキー（HeldPunch）。 */
  readonly held = new HeldPunchState();
  /** もがきの脈（0〜1）をプレビューで直接入れる。0 未満で無効（実際の掴みを見る）。 */
  strugglePulseOverride = -1;

  // 顔トドメ回避中: 拘束が解けても膝が崩れかかる姿勢を保つ。
  private _buckleRemaining = 0;
  private _buckleTotal = 0;
  private _buckleDepth = 0;

  // 検証用
  DebugArmLUpper = v3();
  DebugArmLFore = v3();
  DebugArmRUpper = v3();
  DebugArmRFore = v3();
  DebugTorsoPitch = 0;
  /** 検証用: 直近の ApplyPose の足首ピッチ（かかとを上げる角度）。 */
  DebugFootPitchL = 0;
  DebugFootPitchR = 0;
  DebugHeadPitch = 0;
  DebugTorsoYaw = 0;
  DebugHeadYaw = 0;
  /** プレビュー専用: 被弾の場所（設定すると Stats より優先する）。 */
  PreviewHitZone: PunchZone | null = null;

  private readonly unsubscribers: (() => void)[] = [];

  constructor(deps: AnimatorDeps) {
    this.rig = deps.rig;
    this.model = deps.model;
    this.body = deps.body ?? deps.model;
    this.stats = deps.stats ?? null;
    this.motor = deps.motor ?? null;
    this.combat = deps.combat ?? null;
    this.grapple = deps.grapple ?? null;
    this.cameraPosition = deps.cameraPosition ?? (() => null);
    this.log = deps.log ?? null;
    this.haul = deps.haul ?? (() => null);
    this.mount = deps.mount ?? (() => null);
    this._lastPosition = this.model.position;
    this.bind();
    // 読み込み直後の 1 フレームだけ T ポーズが見えるのを防ぐ
    this.applyPose();
  }

  dispose(): void {
    for (const u of this.unsubscribers) u();
    this.unsubscribers.length = 0;
    this._bound = false;
  }

  private bind(): void {
    if (this._bound || !this.stats) return;
    const u = this.unsubscribers;
    u.push(this.stats.staggered.on(r => this.onStaggered(r)));
    u.push(this.stats.hitReceived.on(r => this.onHitReceived(r)));
    u.push(this.stats.revived.on(() => this.onRevived()));
    // 起き上がりの再生（このアニメータ）があるあいだは、PlayerStats は自分で起き上がりを始めず、こちらの beginGetUp を待つ
    // （Unity: animator != null && isActiveAndEnabled && Rig.Ready）。
    this.stats.hasGetUpAnimator = () => this.rig.Ready;
    if (this.grapple?.escaped) u.push(this.grapple.escaped.on(() => { this._shoveTime = ShoveSeconds; }));
    if (this.grapple?.released) u.push(this.grapple.released.on(() => { this._shoveTime = ShoveSeconds; }));
    if (this.combat?.attackStarted) u.push(this.combat.attackStarted.on(() => this.onAttackStarted()));
    this._bound = true;
  }

  // ---------------------------------------------------------------- 読み取り
  get current(): AnimState { return this._state; }
  get stateTime(): number { return this._stateTime; }
  get stateDuration(): number { return this._stateDuration; }
  /** 実際の移動速度（足音の強さに使う）。 */
  get planarSpeed(): number { return this._planarSpeed; }
  get isBuckling(): boolean { return this._buckleRemaining > 0; }
  get currentHitZone(): PunchZone | null { return this.PreviewHitZone ?? this.stats?.lastHitZone ?? null; }
  get walkPhase(): number { return this._walkPhase; }
  /** Time.time */
  get now(): number { return this.time; }
  get position(): THREE.Vector3 { return this.model.position; }
  localDirection(world: THREE.Vector3): THREE.Vector3 { return this.model.inverseTransformDirection(world); }
  localPoint(world: THREE.Vector3): THREE.Vector3 { return this.model.inverseTransformPoint(world); }
  /** 腹パンの連打を指揮する側（敵の腹パン・顔パンのコンボ）。 */
  set punchDirector(v: PunchDirectorView | null) { this.held.punchDirector = v; }
  get punchDirector(): PunchDirectorView | null { return this.held.punchDirector; }

  // --- 拘束中の被弾（HeldPunch）---
  /** 拘束中に顔面を殴られた反応。dirWorld は拳が頭を押す向き（ワールド）。省くとカメラ側へ背ける。 */
  playHeldFacePunch(seconds: number, dirWorld: THREE.Vector3 | null = null, strength = 1, fatigue = 0, finalHit = false, keepGroggy = false): void {
    let local: THREE.Vector3 | null = null;
    if (dirWorld) { local = this.model.inverseTransformDirection(dirWorld); local.y = 0; }
    this.held.playFacePunch(seconds, this.frameCount, local, strength, fatigue, finalHit, keepGroggy);
  }
  playHeldBellyPunch(seconds: number, fatigue = 0, impact = 1, holdSeconds = 0, finalHit = false, keepGroggy = false): void {
    this.held.playBellyPunch(seconds, fatigue, impact, holdSeconds, finalHit, keepGroggy);
  }
  playHeldThrowLead(): void { this.held.playThrowLead(); }
  endHeldThrowLead(): void { this.held.endThrowLead(); }
  clearHeldGroggy(): void { this.held.clearGroggy(); }
  /** 引きずり起こしで彼女の姿勢を作っている最中か。 */
  get hauledNow(): boolean { return this._state === AnimState.Down && !!this.haul()?.posesHer; }
  /** 引き起こし直後の短い Dazed 期間だけ true。ずっと true のままだと拘束中の腕が死んだままになる。 */
  get haulHandoffActive(): boolean {
    if (!this.grapple?.haulHandoff) { this._haulHandoffAt = -1; return false; }
    if (this._haulHandoffAt < 0) this._haulHandoffAt = this.time;
    return this.time - this._haulHandoffAt < 0.9;
  }
  beginHaulDaze(seconds: number): void { this._haulDazeUntil = this.time + Math.max(0.1, seconds); }

  setFinisherHoist(active: boolean): void { this.held.setFinisherHoist(active); }

  /**
   * 通常の被弾を拘束中に受けたときの反応（PlayHeldRegularHit）。顔なら首の振れ、それ以外は腹の折れ。
   * attacker は殴った敵（顔を殴られたときの押す向きに使う）。
   */
  playHeldRegularHit(result: HitResult, attacker?: { position: THREE.Vector3; forward: THREE.Vector3; right: THREE.Vector3; usesLeftPunch?: boolean } | null): void {
    const zone = this.currentHitZone ?? PunchZone.Body;
    let duration = 0.46;
    let impact = 0.92;
    if (result.stagger === StaggerTier.Large) { duration = 0.62; impact = 1.25; }
    else if (result.stagger === StaggerTier.Medium) { duration = 0.54; impact = 1.08; }
    const groggy = this.held.RearHoldGroggy > 0.2;
    if (zone === PunchZone.Face) {
      let push: THREE.Vector3;
      if (attacker && attacker.usesLeftPunch !== undefined) push = attacker.forward.clone().multiplyScalar(0.60).addScaledVector(attacker.right, attacker.usesLeftPunch ? 0.65 : -0.65);
      else if (attacker) push = sub(this.model.position, attacker.position);
      else push = this.model.transformDirection(v3(0, 0, -1));
      push.y = 0;
      this.playHeldFacePunch(duration, push, impact, groggy ? 1 : 0.4, false, groggy);
    } else {
      this.playHeldBellyPunch(duration, groggy ? 0.85 : 0.35, impact, 0.14, false, groggy);
    }
  }

  /** 顔トドメ回避の崩れかかりを開始する（秒・沈み深さ m）。 */
  setFinisherBuckle(seconds: number, depth: number): void {
    this._buckleTotal = Math.max(0.05, seconds);
    this._buckleRemaining = this._buckleTotal;
    this._buckleDepth = Math.max(0, depth);
  }
  /** 崩れ姿勢を打ち切る（命中・中断時）。 */
  clearFinisherBuckle(): void { this._buckleRemaining = 0; }

  private get walkDir(): THREE.Vector2 { return CharacterAnimator.WalkDirectionOverride ?? this._walkDir; }

  /** 1 歩の長さ。速度に比例させることで「歩幅」と「実際に進む距離」が一致し、足が地面を滑らなくなる。 */
  private get stepLength(): number { return Mathf.clamp(this._planarSpeed * this.StrideLength, 0.30, 1.10); }

  /** 位置を瞬間移動したあとに呼ぶ（移動量から作る実際の速さ・歩く向きが跳ねないように、基準の位置を取り直す）。 */
  teleported(): void { this._lastPosition = this.model.position; this._yawReady = false; this._pivotLift = 0; }

  /** 速い旋回中に体を持ち上げる量（m）。描画側でモデルの Y に足す。 */
  get visualLift(): number { return this._pivotLift; }

  /** デバッグ用: いまの状態の経過時間を 0 に戻す（サンドボックスで状態を差し替えたときに使う）。 */
  restartState(): void {
    this._stateTime = 0;
    this._blend = 0;
    this._hitStateNeedsBlend = false;
    this._appliedPose = null;
    this._poseCatchUp = 0;

    // ここで現在の姿勢を撮り直さないと、blendFromSnapshot が前の状態の古い
    // スナップショットを参照して、切り替えの 1 フレーム目で腕が飛ぶ。
    this.rig.snapshotPose();
  }

  /** ダウンの最短時間を待たずに立ち上がりへ移る（次のフレームの更新で）。引きずり起こしを振りほどいたときに使う。 */
  beginQuickGetUp(seconds: number): void { this._pendingQuickGetUp = Math.max(0.2, seconds); }

  /** 被弾イベントが状態を直接替えた事実だけを渡す（LateUpdate の遷移検出が素通りしないように）。 */
  private markHitStateChanged(): void { this._hitStateNeedsBlend = true; }

  // ---------------------------------------------------------------- 状態
  private setState(state: AnimState, duration: number): void {
    this._state = state;
    this._stateTime = 0;
    this._stateDuration = duration;

    if (state === AnimState.Down) {
      this._groundRolled = false;
      // 前回の死の脱力（膝の滑り落ち）を持ち越さない。
      this._deadSeconds = 0;
      this._deathRelax = 0;
      this._downLandedAt = -1;
      this._downLandRaised = false;
      // 吹き飛ばされて倒れるときは、倒れきる時刻を着地に合わせる（空中で「その場で崩れる」速さで倒れると足が滑って見える）。
      this._downForward = this.stats?.downIsForward ?? false;
      this._downLaunched = !this._downForward && !!this.motor && this.motor.isAirborne;

      // 吹き飛ばされるときは速く倒す（0.52 秒かけると「ゆっくり傾いていく板」に見える）。前へ崩れるときは少し長め。
      // 0.34 は Unity 由来（CharacterAnimator.State.cs）。だが 0.95 秒ぶんの 4 段（衝撃 → 守る形 →
      // 着地 → 脱力）を 0.32 秒に潰すため、各段が 1〜3 コマになり、着地の前後で脚が跳ね、手が
      // 一瞬で上下する「置いていかれた」画になる（実測: 着地で LFoot が 1 コマ 26cm 跳び、膝が
      // 一度 0.50m まで跳ねた）。0.75（0.71 秒）なら各段が 8〜10 コマで読める。
      this._downFallSeconds = DownFallSeconds;
      if (!this._downForward && this._downLaunched) this._downFallSeconds = DownFallSeconds * 0.75;

      this._airBlend = this._downLaunched ? 1 : 0;
      this.log?.(`[Anim] Down launched=${this._downLaunched} forward=${this._downForward} fall=${this._downFallSeconds.toFixed(2)}s airborne=${!!this.motor?.isAirborne}`);
      // 倒れの開始高さは「今の腰」から取る。構えの定数（Stance.HipsY）は idle の腰と 2cm 違うので、
      // そのまま使うと 1 コマ目で腰が 2.2cm 落ち、次のコマで 0.6mm 戻る（実測）。
      if (this.rig.Hips) {
        const local = this.model.inverseTransformPoint(this.rig.Hips.position).sub(this.rig.RestHips);
        this._downStartHipsY = local.y;
        this._downStartHipsZ = local.z;
      }
      // 新しい倒れでは前回のブレンドを捨てる。残っていると体が傾く前から足が滑り出す。
      this._proneToeBlend = 0;
    }
  }

  finishGroundRoll(): void {
    if (this._blend >= 1) {
      this.rig.snapshotPose();
      this._blend = 0;
      this._blendSeconds = 0.15;
    }
    this._downForward = false;
    this._groundRolled = true;
    this._downLaunched = false;
    this._airBlend = 0;
  }

  /** デバッグ用: 倒れた向きを差し替える（サンドボックスの F キー・プレビュー API）。再入りせず姿勢だけを切り替える。 */
  setDownForward(forward: boolean): void {
    this._downForward = forward;
    this._groundRolled = false;
    this._proneToeBlend = 0;
  }

  /** 攻撃の出始めに体を相手へ向ける（ソフトオートエイム）。振り向く角度は maxDegrees で制限する（真後ろまでは回らない）。 */
  cancelAim(): void {
    this._hasAim = false;
    this._hasFaceYaw = false;
  }

  aimAt(worldPoint: THREE.Vector3, maxDegrees: number): void {
    const d = sub(worldPoint, this.model.position);
    d.y = 0;
    if (d.lengthSq() < 0.0004) return;

    const want = lookRotation(d.normalize(), Vec.up());
    const body = this.body;
    this._aimStart = body.rotation;
    this._aimYaw = rotateTowards(body.rotation, want, Math.max(0, maxDegrees));
    this._aimTime = 0;
    const turn = quatAngle(this._aimStart, this._aimYaw);
    this._hasAim = turn > 2;
    if (this._hasAim) this.log?.(`[Aim] turn=${turn.toFixed(0)} angle=${angleBetween(this.model.forward, d).toFixed(0)}`);
  }

  // ---------------------------------------------------------------- 被弾・拘束への反応
  /** 攻撃の入りの寄せ秒数。発生が短い軽い一撃は 0.06、重い一撃は 0.11 まで伸ばす。
   *  固い 0.06 で重い一撃を寄せると、振りかぶりへ上がる最初の 1 コマで指先が 0.23m 飛ぶ（実測）。 */
  private attackBlendSeconds(): number {
    const startup = this.combat?.currentAttack?.startupSeconds ?? 0.1;
    return Mathf.clamp(startup * 0.45, this.AttackBlendSeconds, 0.12);
  }

  private onAttackStarted(): void {
    if (this._state === AnimState.Attack) {
      this.rig.snapshotPose();
      this._blend = 0;
      this._blendSeconds = this.attackBlendSeconds();
      this.setState(AnimState.Attack, 0);
    }
  }

  private onRevived(): void {
    // HP 0 の倒れ姿勢を切り上げ、次のフレームで通常の起き上がりに入る。
    if (this._state === AnimState.Down) this._stateDuration = 0;
  }

  /**
   * ガード中に殴られたら、腕ごと押し戻される。姿勢が変わらないと「受け止めた」感触が出ないため、姿勢側で少しだけ動かす。
   * 拘束中は、拘束役以外の一撃を HeldPunch の折れ・首振れで返す（Unity の OnHitReceived → PlayHeldRegularHit）。
   * 繋がないと、引き起こされて拘束されたあと殴られても姿勢が動かない（実測 2026-11-30・背後拘束 6.6 秒:
   * 2.5 秒間つづけて頭も胸も 1 コマ 0.000m、被弾のコマだけ胸が 0.19m 飛んで、そのまま固まる）。
   */
  private onHitReceived(result: HitResult): void {
    if (this._state === AnimState.Guard) {
      this._guardRecoil = Math.max(this._guardRecoil, this.GuardRecoilSeconds);
      return;
    }

    const stats = this.stats;
    const g = this.grapple;
    if (!stats || stats.isDead || result.damage <= 0) return;
    if (!g || !g.isGrappled || g.isHandingOff) return;

    const attacker = stats.lastAttackerBrain as HeldHitAttacker | null;
    // 拘束役自身の締め付け・膝蹴りは、掴みの進行（PlayerGrapple）が姿勢を動かす。
    if (attacker && g.captor && attacker === g.captor) return;
    // 羽交い締めの連続タッグは腹パンの演出（HeldBellyPunchDirector）が専用の秒数と重さで再生する。
    if (stats.lastHitWasTagPunch) return;

    this.playHeldRegularHit(result, attacker ? {
      position: v3(attacker.pos.x, attacker.pos.y, attacker.pos.z),
      forward: attacker.forward, right: attacker.right, usesLeftPunch: attacker.usesLeftPunch,
    } : null);
  }

  private onStaggered(result: HitResult): void {
    // 拘束中もダメージは受けるが、倒れるまでは拘束姿勢を維持する。
    if (this.grapple?.isGrappled && this.stats && !this.stats.isDead) return;
    this._tier = result.stagger;
    this._stunPlayed = true;
    this.captureFaceYaw();
    this.captureHurtSide();

    if (this.currentHitZone === PunchZone.Face && this._hurtSide !== 2) {
      this._faceFlickAt = this.unscaledTime;
      this._faceFlickLogged = false;
    }

    // ひるみの蓄積はダウン（倒れる）。倒れている時間は「ダウンの合計 − 起き上がり」で、合計が DownDuration と揃う。
    if (this.stats && this.stats.isDown) {
      if (this._state !== AnimState.Down && (this._state !== AnimState.GetUp || !this.stats.isGettingUp)) {
        this.setState(AnimState.Down, Math.max(0.4, this.stats.downRemaining - this.GetUpSeconds));
        this.markHitStateChanged();
      }
      return;
    }

    this.setState(AnimState.Stagger, Math.max(0.12, result.stunSeconds));
    this.markHitStateChanged();
  }

  /** どこから殴られたかを覚えておく（0 = 正面、±1 = 左右、2 = 背後）。 */
  private captureHurtSide(): void {
    this._hurtSide = 0;
    const src = this.stats?.lastAttacker;
    if (!src) return;
    const d = sub(v3(src.position.x, src.position.y, src.position.z), this.model.position);
    d.y = 0;
    if (d.lengthSq() < 0.0001) return;
    const local = this.model.inverseTransformDirection(d.normalize());
    // 後方 40° 以内は「背中から」とみなす
    if (local.z < -0.75) this._hurtSide = 2;
    else if (Math.abs(local.x) > 0.35) this._hurtSide = local.x > 0 ? 1 : -1;
  }

  /** 殴ってきた相手の方向を覚えておく。攻撃はキャラクターの forward へ出るので、見た目だけでなく体（root）ごと回す。 */
  private captureFaceYaw(): void {
    this._hasFaceYaw = false;
    const src = this.stats?.lastAttacker;
    if (!src) return;
    let d = sub(v3(src.position.x, src.position.y, src.position.z), this.model.position);
    d.y = 0;
    if (d.lengthSq() < 0.0001) return;
    if (this.motor?.beltFacing) d = v3(Math.abs(d.x) > 0.01 ? Math.sign(d.x) : this.motor.laneFacingSign, 0, 0);
    this._faceYaw = lookRotation(d.normalize(), Vec.up());
    this._hasFaceYaw = true;
    this.log?.(`[Turn] hit angle=${angleBetween(this.model.forward, d).toFixed(0)}`);
  }

  /** 顔を殴られたあとの首の動き。カメラのほうへ顔が弾かれて（0.05 秒）、しばらく横を向いたまま耐え、ゆっくり正面へ戻る（約 0.95 秒）。 */
  private applyFaceFlick(pose: PoseValues): void {
    // ヒットストップ中も首は弾ける（timeScale に止められない）。
    const t = this.unscaledTime - this._faceFlickAt;
    if (t < 0 || t > 0.95) return;

    const env = Mathf.smoothStep(0, 1, t / 0.05) * (1 - Mathf.smoothStep(0, 1, (t - 0.45) / 0.50));
    const toCamera = this.cameraYawToMe();

    pose.HeadYaw = Mathf.lerp(pose.HeadYaw, Stance.HeadYaw + toCamera * 0.95, env);
    pose.HeadRoll += -Math.sign(toCamera === 0 ? 1 : toCamera) * 10 * env;
    pose.HeadPitch -= 6 * env;
    if (!this._faceFlickLogged && t >= 0.10) this._faceFlickLogged = true;
  }

  /** カメラがどちら側にいるか（度）。正面 0、右 +、左 −。顔を「手前（カメラ側）へ背ける」向きを出すのに使う。 */
  cameraYawToMe(limit = 80): number {
    const cam = this.cameraPosition();
    if (!cam) return 0;
    const to = sub(cam, this.model.position);
    to.y = 0;
    if (to.lengthSq() <= 1e-4) return 0;
    const local = this.model.inverseTransformDirection(to.normalize());
    return Mathf.clamp(Math.atan2(local.x, local.z) * (180 / Math.PI), -limit, limit);
  }

  // ---------------------------------------------------------------- 毎フレーム（Unity の LateUpdate）
  lateUpdate(frame: AnimatorFrame): void {
    if (!this.rig.Ready) return;
    this.time = frame.time;
    this.deltaTime = frame.deltaTime;
    this.unscaledTime = frame.unscaledTime ?? frame.time;
    this.frameCount = frame.frameCount ?? this.frameCount + 1;
    if (!this._bound) this.bind();

    let dt = frame.deltaTime;

    // ヒットストップ（timeScale = 0）中でも、当たり・ダウンの姿勢だけは進める。止めている間に「当たる前の姿勢」のまま
    // 固まると、衝撃が 1 拍遅れて見える。（ポーズ画面の timeScale = 0 は「止める」場所なので進めない）
    if (dt <= 0 && frame.hitStopActive && (this._state === AnimState.Stagger || this._state === AnimState.Down))
      dt = frame.unscaledDeltaTime ?? 0;

    // 死んだら脱力する（0.5 秒かけて 1 へ）。倒れたままの浅い息を止め、復帰したら同じ速さで戻す。
    this._deathLimp = Mathf.moveTowards(this._deathLimp, this.stats?.isDead ? 1 : 0, dt * 2);
    // 息が止まったあと、数秒かけて立てた膝からも力が抜けて滑り落ちる（二次モーション）。
    // 倒れた直後に同時に崩すと「倒れる」と「脚が伸びる」が重なって 1 つの動きに見えないので、脱力より遅らせる。
    // 復帰しても膝を立て直さない（寝たまま生き返って脚がピクッと戻るのを避ける）。次のダウンで 0 に戻す。
    if (this.stats?.isDead) {
      this._deadSeconds += dt;
      // smoothStep 自体が 0→1 の緩急を作るので、ここでさらにレート制限はかけない。
      this._deathRelax = Mathf.smoothStep(0, 1, Mathf.inverseLerp(this.DeadKneeSlideStart, this.DeadKneeSlideEnd, this._deadSeconds));
    }

    this._stateTime += dt;
    if (this._guardRecoil > 0) this._guardRecoil = Math.max(0, this._guardRecoil - dt);
    if (this._shoveTime > 0) this._shoveTime = Math.max(0, this._shoveTime - dt);
    // 腹パンと顔パンの反動。ヒットストップ中は dt = 0 なので、当たった瞬間の姿勢で止まる。
    if (this._buckleRemaining > 0) this._buckleRemaining = Math.max(0, this._buckleRemaining - dt);
    {
      const g = this.grapple;
      const backHold = !!g && g.isGrappled && !g.isHandingOff && g.kind === GrappleKind.Back;
      this.held.isBackHold = () => backHold;
      this.held.tick(dt, {
        frameCount: this.frameCount,
        backHold,
        released: !g || !g.isGrappled || g.isHandingOff,
        buckling: this._buckleRemaining > 0,
      });
      this.held.tickThrowLead(dt, !!g && g.isGrappled);
      // 殴りに来る敵の顔へ向く首の角度（体のローカル）。最初に気づいた瞬間に 1 度だけ測る。
      this.held.tickDread(dt, backHold, point => {
        const from = this._hasPosedHead ? this._posedHeadPosition : this.rig.Head!.position;
        return this.model.inverseTransformDirection(sub(point, from));
      });
    }

    this.updatePlanarMotion(dt);

    const before = this._state;
    // 被弾イベントが状態を直接替えた場合も、遷移としてスナップショットを取る。
    const hitStateChanged = this._hitStateNeedsBlend;
    this._hitStateNeedsBlend = false;
    const grapple = this.grapple;
    const stats = this.stats;
    const held = !!grapple && grapple.isGrappled && (!stats || !stats.isDead);

    if (held) {
      // 掴まれる前に始まった被弾の振り向きや攻撃の照準を拘束へ持ち越さない。
      this._hasFaceYaw = false;
      this._hasAim = false;
      if (this._state !== AnimState.Grabbed) {
        this._faceFlickAt = -10;
        this.setState(AnimState.Grabbed, 0);
      }
    }

    if (this._stunPlayed && stats && !stats.isStunned) this._stunPlayed = false;

    // 被弾イベント以外から倒れる経路（掴みが解けて崩れる等）でもダウンに入る。
    if (stats && stats.state.isDown && !stats.isDead && this._state !== AnimState.Down
      && (this._state !== AnimState.GetUp || !stats.isGettingUp) && !grapple?.isGrappled) {
      this.setState(AnimState.Down, Math.max(0.4, stats.downRemaining - this.GetUpSeconds));
    }

    // 引きずり起こしを振りほどいた: ダウンの最短時間を待たずに立ち上がりへ入る。
    let quickGetUp = false;
    if (this._pendingQuickGetUp > 0) {
      const seconds = this._pendingQuickGetUp;
      this._pendingQuickGetUp = 0;
      if (this._state === AnimState.Down && stats && stats.isDown && !stats.isDead) {
        this.setState(AnimState.GetUp, seconds);
        stats.beginGetUp(seconds);
        quickGetUp = true;
      }
    }

    this.advanceState(frame);

    // 状態が変わった瞬間に前の姿勢を控え、そこから寄せる（カクつき防止）
    if (this._state !== before || hitStateChanged) {
      this.rig.snapshotPose();
      this._blend = 0;
      this._blendSeconds = this.blendSecondsFor(before, quickGetUp);
      // 倒れに入った最初のブレンドだけ、姿勢を寄せない（後述の applyPoseToRig）。
      this._downEntryBlend = this._state === AnimState.Down;
    }

    // 引き渡しで拘束の種類（Back / Pin / BearHug）が変わると、姿勢が一瞬で切り替わって見える。0.14 秒かけて寄せる。
    if (this._state === AnimState.Grabbed && grapple) {
      if (this._wasHandingOff !== grapple.isHandingOff || (this._lastGrappleKind !== null && this._lastGrappleKind !== grapple.kind)) {
        this.rig.snapshotPose();
        this._blend = 0;
        this._blendSeconds = 0.14;
      }
      this._lastGrappleKind = grapple.kind;
      this._wasHandingOff = grapple.isHandingOff;
    } else {
      this._lastGrappleKind = null;
      this._wasHandingOff = false;
    }

    if (this._state === AnimState.Walk) {
      // 横歩きは歩幅が短い。歩幅と 1 周期を同じだけ詰めるので、接地は滑らない。
      const walkStride = Mathf.lerp(this.stepLength, this.stepLength * 0.45, Math.abs(this.walkDir.x));
      this._walkPhase += dt * ((Math.PI * Math.max(this._planarSpeed, 0.15)) / walkStride);
    }

    this.turnTowardsAttacker(dt);
    this.autoAim(dt);
    this.updatePivotLift(dt);

    this.applyPose(dt);

    // 突き飛ばされた瞬間: 姿勢を組んだ後に足す（上体が前へ・腕が後ろへ・顔は起こす）。ApplyPose より前に書くと上書きされる。
    if (grapple && !grapple.isHandingOff && grapple.pushPulse > 0 && this.rig.Ready) {
      const p = Mathf.clamp01(grapple.pushPulse);
      const r = this.rig;
      r.Chest!.localRotation = qMul(r.Chest!.localRotation, euler3(20 * p, 0, 0));
      r.Head!.localRotation = qMul(r.Head!.localRotation, euler3(-16 * p, 0, 0));
      r.LUpperArm!.localRotation = qMul(r.LUpperArm!.localRotation, euler3(45 * p, 0, 0));
      r.RUpperArm!.localRotation = qMul(r.RUpperArm!.localRotation, euler3(45 * p, 0, 0));
    }
  }

  /** 実際の移動速度と体から見た進行方向。足を地面に固定する（滑らせない）ために使う。 */
  private updatePlanarMotion(dt: number): void {
    const pos = this.model.position;
    const move = sub(pos, this._lastPosition);
    this._lastPosition = pos;
    if (dt <= 1e-4) return;

    const instant = Math.hypot(move.x, move.z) / dt;
    // 係数を直接掛けるとフレームレートで平滑の強さが変わり、歩行周期そのものが変わる。経過時間から係数を作る。
    this._planarSpeed = Mathf.lerp(this._planarSpeed, instant, 1 - Math.exp(-18 * dt));

    const override = CharacterAnimator.WalkDirectionOverride;
    const flat = v3(move.x, 0, move.z);
    if (override) {
      this._walkDir.copy(override);
    } else if (flat.lengthSq() > 1e-8) {
      // 向きは体の回転で変わるので、世界の移動量を体のローカルへ直してから混ぜる。
      const local = this.model.inverseTransformDirection(flat);
      const wanted = new THREE.Vector2(local.x, local.z).normalize();
      const blended = this._walkDir.clone().lerp(wanted, 1 - Math.exp(-12 * dt));
      if (blended.lengthSq() > 1e-6) this._walkDir.copy(blended.normalize());
    }
  }

  /** 状態ごとの遷移（Unity の switch (_state)）。 */
  private advanceState(frame: AnimatorFrame): void {
    const stats = this.stats;
    const grapple = this.grapple;
    switch (this._state) {
      case AnimState.Stagger:
        if (this._stateTime >= this._stateDuration) this._state = AnimState.Idle;
        break;

      case AnimState.Down:
        // 倒れ終えても、操作が来るまでは床に留まる。HP 0 からの復帰もここを通る。
        if (frame.deltaTime > 0 && this._stateTime >= this._stateDuration &&
          (!stats || (!stats.isDead && (!stats.isDown || stats.getUpRequested)))) {
          const getUp = Math.max(0.2, this.GetUpSeconds);
          this.setState(AnimState.GetUp, getUp);
          stats?.beginGetUp(getUp);
          this.log?.(`[Anim] ダウン終了 → 立ち上がり ${this.GetUpSeconds.toFixed(2)}s`);
          stats?.addStun(getUp);
        }
        break;

      case AnimState.GetUp:
        if (this._stateTime >= this._stateDuration) {
          this.log?.('[Anim] 立ち上がり完了 → 構え');
          this._state = AnimState.Idle;
        }
        break;

      case AnimState.Attack:
        if (!this.combat || !this.combat.isAttacking) this._state = AnimState.Idle;
        break;

      case AnimState.Grabbed:
        if (this.isBuckling) break;
        if (!grapple || !grapple.isGrappled) {
          if (stats?.isDead) this.setState(AnimState.Down, 999);
          else if (stats?.isStunned) this.setState(AnimState.Stagger, Math.max(0.1, stats.stunRemaining));
          else this._state = AnimState.Idle;
        }
        break;

      default:
        if (stats?.isDead) {
          this.setState(AnimState.Down, 999);
        } else if (this.combat?.isAttacking) {
          this.setState(AnimState.Attack, 0);
        } else if (stats && stats.isStunned && !this._stunPlayed) {
          // イベントを取りこぼしても怯み姿勢は出す
          this.setState(AnimState.Stagger, Math.max(0.1, stats.stunRemaining));
        } else {
          this._state = stats?.isMoving ? AnimState.Walk : AnimState.Idle;
        }
        break;
    }
  }

  private blendSecondsFor(before: AnimState, quickGetUp: boolean): number {
    switch (this._state) {
      case AnimState.Attack: return this.attackBlendSeconds();
      // 怯みは上体を素早く崩すが、0.04 秒だと腕が 1 コマで 0.4m 飛び、接地した足も 10cm 滑った（実測）。
      case AnimState.Stagger: return 0.10;
      case AnimState.Down: return this.DownBlendSeconds;
      case AnimState.GetUp: return quickGetUp ? 0.30 : 0.05;
      case AnimState.Guard: return this.GuardBlendSeconds;
      // 引きずり起こしから羽交い締めへは、吊られた姿勢からゆっくり寄せる。
      // 立った姿勢から羽交い締めへは 0.08 秒だと腕が 1 コマ 0.16m 飛んだ（実測）。0.14 秒で寄せる。
      case AnimState.Grabbed: return before === AnimState.Down ? 0.25 : 0.14;
      // 怯みから戻るときは長めに寄せる（短いと食らった形から立ち姿へ 1 コマで戻って見える）。
      case AnimState.Idle: return before === AnimState.Stagger ? 0.30 : this.IdleBlendSeconds;
      default: return this.IdleBlendSeconds;
    }
  }

  /**
   * 体が 1 コマで大きく回るとき、足を床に貼ったままだと滑って見える。
   * 掴み直しの旋回は 1 コマ 25°（実測）で、足首がそのまま床を掃く。
   * 旋回が速い間だけ足を浮かせ、「跳んで向きを変える」動きにする。
   * 攻撃（ソフトオートエイム）は踵を軸に踏み替えるので対象外。倒れ・伏せも除外。
   */
  private updatePivotLift(dt: number): void {
    if (dt <= 1e-4) return;
    const f = this.model.forward;
    const yaw = Math.atan2(f.x, f.z);
    if (!this._yawReady) { this._lastYaw = yaw; this._yawReady = true; return; }
    let d = yaw - this._lastYaw;
    d = Math.atan2(Math.sin(d), Math.cos(d));
    this._lastYaw = yaw;

    // 対象は掴まれ中の旋回だけ。歩きの向き変えは足を踏み替えるので、持ち上げない（浮くと歩きが跳ねる）。
    const turning = this._state === AnimState.Grabbed && !this.motor?.isAirborne;
    const speed = Math.abs(d) / dt; // rad/s
    // 実測: 掴まれ直しの 180° 旋回は 0.17 秒で、足先は 1 コマ 5〜10cm（合計 0.6m）床の上を掃く。
    const target = turning
      ? Mathf.clamp01((speed - this.PivotLiftMinSpeed) / this.PivotLiftSpeedRange) * this.PivotLiftHeight
      : 0;
    const rate = target > this._pivotLift ? this.PivotLiftRiseSpeed : this.PivotLiftFallSpeed;
    this._pivotLift = Mathf.moveTowards(this._pivotLift, target, dt * rate);
  }

  /** 殴ってきた相手の方を向き直る。反ってから遅れて回る。脚の IK は world 座標で解くので、向きを変えるのは applyPose より前。 */
  private turnTowardsAttacker(dt: number): void {
    if (!this._hasFaceYaw) return;
    const body = this.body;
    if (this._state === AnimState.Stagger) {
      const turn = Mathf.smoothStep(0, 1, Mathf.inverseLerp(0.04, 0.14, this._stateTime));
      if (turn > 0.001) {
        if (this.motor?.beltFacing) body.rotation = this._faceYaw.clone();
        else body.rotation = rotateTowards(body.rotation, this._faceYaw, 1100 * turn * Math.max(0, dt));
      }
    } else {
      // 怯みが終わったら終了（毎ヒットでログが埋まらないよう結果だけ記録）
      const f = body.forward;
      f.y = 0;
      this.log?.(`[Turn] rest angle=${angleBetween(f, rotate(this._faceYaw, Vec.forward())).toFixed(0)}`);
      this._hasFaceYaw = false;
    }
  }

  /** 攻撃の出始めに相手へ向く（ソフトオートエイム）。判定は「発生の瞬間」の向きで決まるので、0.07 秒で向き終える。 */
  private autoAim(dt: number): void {
    if (!this._hasAim) return;
    if (this._state !== AnimState.Attack) { this._hasAim = false; return; }

    const aimSeconds = 0.07;
    this._aimTime += Math.max(0, dt);
    const total = quatAngle(this._aimStart, this._aimYaw);
    const k = Mathf.smoothStep(0, 1, Mathf.clamp01(this._aimTime / aimSeconds));
    this.body.rotation = rotateTowards(this.body.rotation, this._aimYaw, (total / aimSeconds) * k * Math.max(0, dt));

    // 時間だけで打ち切ると、大きく振り向くとき（70°）に 3 割しか回らず、拳が相手の横を向いたまま当たらない。目標角に着くまで続ける。
    if (quatAngle(this.body.rotation, this._aimYaw) <= 2 || this._aimTime >= aimSeconds * 1.8) this._hasAim = false;
  }

  // ---------------------------------------------------------------- 腕の向き
  /** 「腕を外へ開く向き」を骨の実際の位置から求める。モデルによって左右が +X のことも −X のこともあるので決め打ちにしない。 */
  private cacheArmAxes(): void {
    const r = this.rig;
    if (!r.Hips || !r.LUpperArm || !r.RUpperArm) return;
    // ワールドの向きで覚えると、被弾で体が回ったときに「外へ」が付いてこない。キャラクターのローカルに直して覚える。
    // 測るのは初期姿勢（T ポーズ）の肩。いまの骨で測ると、最初に測る時点で構えの半身（±22°）にねじれていて、
    // 「外へ」が 22° 回ったまま覚えられ、片腕は前寄り・もう片腕は後ろ寄りにずっと傾いた（歩きの右手だけが
    // 前へ 10cm 出て掌が開き「手招き」に見えた、2026-11-26）。
    const restL = r.root.transformPoint(r.RestLUpperArm), restR = r.root.transformPoint(r.RestRUpperArm);
    const restH = r.root.transformPoint(r.RestHips);
    const ready = r.RestLUpperArm.lengthSq() > 1e-8 && r.RestRUpperArm.lengthSq() > 1e-8;
    const lPos = ready ? restL : r.LUpperArm.position, rPos = ready ? restR : r.RUpperArm.position;
    const hPos = ready ? restH : r.Hips.position;
    this._leftOut = horizontal(this.model.inverseTransformDirection(sub(lPos, hPos)), Vec.left());
    this._rightOut = horizontal(this.model.inverseTransformDirection(sub(rPos, hPos)), Vec.right());
    this._axesReady = true;
  }

  /** 仕様 (開き, 高さ, 前後) を、このモデルの実際の向きに変換する。x は必ず「外へ」の大きさとして扱う。 */
  private armDirection(left: boolean, spec: THREE.Vector3): THREE.Vector3 {
    if (!this._axesReady) this.cacheArmAxes();
    const side = this.model.transformDirection(left ? this._leftOut : this._rightOut);
    let forward = this.model.forward;
    forward.y = 0;
    forward = forward.lengthSq() < 1e-6 ? Vec.forward() : forward.normalize();

    let dir = add(add(mul(side, Math.abs(spec.x)), mul(Vec.up(), spec.y)), mul(forward, spec.z));

    // 腕は肩の面に付いている。体幹がねじれる・傾くと肩も一緒に回るので、腕の狙いも同じだけ回す。
    // BendTorso は Spine に yaw/pitch/roll を、Chest にその 0.4 倍を掛けるので、肩の面は合わせて 1.4 倍回っている。
    const shoulderShare = 1.4;
    // 攻撃だけ追従を弱める（攻撃の腕は踏み込みで拳を相手へ出す形として、すでに体のひねり込みで作ってある）。
    const share = this._state === AnimState.Attack ? 0.35 : 1;
    const torso = qMul(
      angleAxis(this._armFollowYaw * shoulderShare * share, Vec.up()),
      angleAxis(this._armFollowPitch * shoulderShare * share, Vec.right()),
      angleAxis(this._armFollowRoll * shoulderShare * share, Vec.forward()));

    // BendTorso と同じく、軸はキャラクターの向きを基準に取る。
    const basis = this.model.rotation;
    dir = rotate(qMul(basis, torso, qInv(basis)), dir);
    return dir;
  }

  // ---------------------------------------------------------------- 姿勢の組み立て
  /** 今の状態の姿勢を組み立ててリグへ流し込む（毎フレーム）。 */
  applyPose(dt = -1): void {
    const blendDt = dt < 0 ? this.deltaTime : dt;
    if (!this.rig.Ready) return;

    this.rig.resetPose();

    // 歩行以外では位相の追跡を切る（次に歩き出した 1 歩目を鳴らし直す）
    if (this._state !== AnimState.Walk) this._lastWalkU = -1;

    this.usedFallbackPose = null;
    let pose: PoseValues;
    let posesHerNow = false;
    switch (this._state) {
      case AnimState.Idle: pose = this.poseIdle(); break;
      case AnimState.Guard: pose = this.poseGuard(); break;
      case AnimState.Walk: pose = this.poseWalk(); break;
      case AnimState.Stagger: pose = this.poseStagger(); break;
      case AnimState.Grabbed: pose = poseGrabbed(this); break;
      case AnimState.Down: {
        const haul = this.haul();
        posesHerNow = !!haul?.posesHer;
        pose = haul && posesHerNow ? poseHauled(this, haul) : this.poseDown();
        break;
      }
      case AnimState.GetUp: pose = this.poseGetUp(); break;
      case AnimState.Attack: pose = this.poseAttack(); break;
      default:
        this.usedFallbackPose = this._state;
        pose = this.poseIdle();
        break;
    }
    // 顔トドメ回避中は拘束が解けていても崩れかかりを保つ。
    if (this.isBuckling) pose = poseFinisherBuckle(this, this._buckleRemaining, this._buckleTotal, this._buckleDepth);

    if (this._state === AnimState.Grabbed && !this.held.IsHeldBellyPunch && !this.held.IsHeldFacePunch
      && (this.time < this._haulDazeUntil || this.haulHandoffActive)) applyHaulDaze(pose);

    const catchUp = this.poseCatchUpSeconds(posesHerNow);
    if (catchUp <= 0) {
      if (!this._appliedPose) this._appliedPose = zeroPose();
      copyPoseInto(this._appliedPose, pose);
      this._poseCatchUp = 0;
      this.applyPoseToRig(pose, blendDt);
      return;
    }
    this.applyPoseToRig(this.smoothPoseJump(pose, blendDt, catchUp), blendDt);
  }

  /**
   * 姿勢を寄せる秒数（0 = 寄せない）。状態で決める。
   * 拘束中（被弾の折れ）は 3 コマ。倒れの入りと引き起こしの段の切れ目は長め。
   * 起き上がり・寝返り・通常の倒れは寄せない（keepKneeAboveFloor などの床制約が 1 コマ遅れて膝が潜る）。
   */
  private poseCatchUpSeconds(posesHerNow: boolean): number {
    if (this._state === AnimState.Grabbed) return 0.05;
    if (this._state !== AnimState.Down) return 0;
    return this._stateTime < 0.30 || posesHerNow ? 0.14 : 0;
  }

  private smoothPoseJump(target: PoseValues, dt: number, catchUpSeconds: number): PoseValues {
    const prev = this._appliedPose;
    if (!prev) {
      this._appliedPose = copyPoseInto(zeroPose(), target);
      return target;
    }
    if (this._poseCatchUp <= 0 && poseJumpRatio(prev, target) > 1) {
      this._poseCatchUp = 1e-6;
      this._poseCatchUpSeconds = catchUpSeconds;
    }
    if (this._poseCatchUp > 0) {
      this._poseCatchUp = Math.min(1, this._poseCatchUp + Math.max(1e-4, dt) / this._poseCatchUpSeconds);
      const t = this._poseCatchUp >= 1 ? 1 : Mathf.smoothStep(0, 1, this._poseCatchUp);
      lerpPoseInto(target, prev, target, t);
      if (this._poseCatchUp >= 1) this._poseCatchUp = 0;
    }
    copyPoseInto(prev, target);
    return target;
  }


  /** どの状態でも共通の初期値（立ち姿勢と構えの腕）。 */
  poseDefaults(): PoseValues {
    const p = zeroPose();
    p.FootL = this.rig.RestFootL.clone();
    p.FootR = this.rig.RestFootR.clone();
    p.ArmLUpper = Stance.ArmLUpper.clone();
    p.ArmLFore = Stance.ArmLFore.clone();
    p.ArmRUpper = Stance.ArmRUpper.clone();
    p.ArmRFore = Stance.ArmRFore.clone();
    p.Grip = 0.30;
    return p;
  }

  /** 立ち（構え）。拳を顎の高さへ上げ、脇を締め、前足に体重を乗せる。呼吸と体重移動だけを足す。 */
  poseIdle(): PoseValues {
    const pose = this.poseDefaults();
    // 武闘家の構え（2026-12-09）: 両腕は下ろさず、肘を体の横に落として前腕を立て、拳を顎の高さへ置く。
    // Stance（半身の構え）を土台に、後ろの手（左）は頬の横、前の手（右）は顎の高さでわずかに前へ出す。
    const t = this.time;
    const shift = Math.sin(t * 0.62);
    const bounce = Math.sin(t * 3.4) * 0.004;

    // スタミナ廃止に伴い、自動で疲労姿勢になることはない。_tired は Editor の撮り比べ（PreviewTired）専用に残している。
    if (!this._tiredHold) this._tired = Mathf.moveTowards(this._tired, 0, this.deltaTime * 0.8);

    const breathAmp = 1 + 2.2 * this._tired;
    const breathRate = 1.7 + 1.3 * this._tired;
    const slowBreath = Math.sin(t * breathRate);

    // 呼吸の位相を部位ごとにずらす。全身が同じ位相で膨らむと「袋が膨らんでいる」ように見える。胸が先、腰と頭が遅れて付いてくる。
    const breathHips = Math.sin(t * breathRate - 0.30);
    const breathHead = Math.sin(t * breathRate - 0.85);

    // 腰は構え（−0.085）に近い −0.065。膝を落として前足へ体重を乗せ、前後はわずかに前へ。
    pose.HipsOffset.y = -0.065 + breathHips * 0.006 * breathAmp + bounce - 0.02 * this._tired;
    pose.HipsOffset.x = shift * 0.006;
    pose.HipsOffset.z = 0.015;

    // 戦う姿勢。半身を強め、上体は前へ。後ろ反りにはしない。
    pose.TorsoPitch = 7 + slowBreath * 0.7 * breathAmp + 4 * this._tired;
    pose.TorsoYaw = -20 + shift * 1.2;
    pose.TorsoRoll = shift * 0.6;
    pose.HeadYaw = 16 - shift * 0.8;
    pose.HeadPitch = 1 + breathHead * 0.5 * breathAmp + 2 * this._tired;

    // 拳を顎の高さへ。肘は体の横に落として脇を締め、前腕を立てる（疲れると拳が下がる）。
    // 後ろの手（左）は頬の横、前の手（右）は顎の高さでわずかに前。
    const droop = this._tired;
    pose.ArmLUpper = lerpV(v3(0.14, -0.60, 0.56), v3(0.20, -0.80, 0.34), droop);
    pose.ArmLFore = lerpV(v3(0.02, 0.80, 0.40), v3(0.07, 0.55, 0.36), droop);
    pose.ArmRUpper = lerpV(v3(-0.22, -0.66, 0.56), v3(-0.26, -0.82, 0.38), droop);
    pose.ArmRFore = lerpV(v3(-0.04, 0.62, 0.66), v3(-0.06, 0.44, 0.56), droop);

    // 呼吸で手がわずかに上下する。腕を完全に止めると「止め絵」に見える。
    const armBreath = slowBreath * 0.013 * breathAmp;
    pose.ArmLUpper.add(v3(0, armBreath, 0));
    pose.ArmLFore.add(v3(0, armBreath * 0.6, 0));
    pose.ArmRUpper.add(v3(0, armBreath * 0.8, 0));
    pose.ArmRFore.add(v3(0, armBreath * 0.5, 0));

    // 掌は体の中心へ向け、拳を握る（開いた手は構えに見えない）。手首も完全には止めない。
    pose.HandRollL = Stance.HandRollL + Math.sin(t * 0.83) * 2.5;
    pose.HandRollR = Stance.HandRollR + Math.sin(t * 0.71 + 1.7) * 2.5;
    pose.Grip = 0.85 - 0.2 * this._tired;

    // 振りほどいた直後は両手で突き放す（立ち姿へ戻る前に 1 拍だけ入れる）。
    if (this._shoveTime > 0) {
      // 突き放しは「押し出して、戻る」の 2 段。残り時間をそのまま使うと始まった瞬間に最大まで飛び、戻りが等速になる。
      const since = ShoveSeconds - this._shoveTime;
      const pushIn = Mathf.smoothStep(0, 1, Mathf.inverseLerp(0, 0.07, since));
      const pushOut = Mathf.smoothStep(0, 1, Mathf.inverseLerp(0, 0.22, this._shoveTime));
      const s = Math.min(pushIn, pushOut);

      const pushUpper = v3(0.16, -0.26, 0.95);
      const pushFore = v3(0.04, 0.10, 0.99);
      pose.ArmLUpper = lerpV(pose.ArmLUpper, pushUpper, s);
      pose.ArmLFore = lerpV(pose.ArmLFore, pushFore, s);
      pose.ArmRUpper = lerpV(pose.ArmRUpper, v3(-pushUpper.x, pushUpper.y, pushUpper.z), s);
      pose.ArmRFore = lerpV(pose.ArmRFore, pushFore, s);

      pose.TorsoPitch += 7 * s;
      pose.HipsOffset.z -= 0.02 * s;
      pose.Grip = Mathf.lerp(pose.Grip, 0.35, s);
    }

    // 右足を半歩前、左足を後ろへ引いた構え（Stance と同じ前後）。腰幅は保つ。
    // ローカルの −X が彼女の左、＋Z が前。
    pose.FootL.add(v3(-0.05, 0, -0.14));
    pose.FootR.add(v3(0.05, 0, 0.11));
    return pose;
  }

  /** ガード（撮り比べ用）。 */
  poseGuard(): PoseValues {
    const pose = this.poseDefaults();
    // 両腕を顔の前に構えて顎を引く。腕の指定は「外へ開く量」しか持てないので、肘は体の横に置いたまま前腕だけを立てて拳を顔の前に出す。
    // 残り時間をそのまま使うと等速で戻り「バネ」に見えないので、減衰の最後ほどゆっくり戻す。
    const recoil = Mathf.smoothStep(0, 1, Mathf.clamp01(this._guardRecoil / Math.max(0.01, this.GuardRecoilSeconds)));
    const sway = Math.sin(this.time * 2.1) * 0.004;

    pose.ArmLUpper = v3(0.16, -0.55, 0.62 + recoil * 0.08);
    pose.ArmLFore = v3(0.03, 0.85 - recoil * 0.10, 0.30 - recoil * 0.14);
    pose.ArmRUpper = pose.ArmLUpper.clone();
    pose.ArmRFore = pose.ArmLFore.clone();

    // ガードも拳を握る。握りが緩いと指が開いて「猫の手」に見える。
    pose.Grip = 0.92;

    // 殴られたら腰が引いて、腕が体にめり込む。構えは「踏ん張り」。沈みは構え（StanceHipsY）から数える
    // （絶対値で書くとガードに入った瞬間にかえって腰が上がる）。
    pose.HipsOffset.y = Stance.HipsY - 0.045 - recoil * 0.012 + sway;
    pose.HipsOffset.z = Stance.HipsZ - 0.035 * recoil;

    pose.TorsoPitch = 8 - recoil * 12;
    pose.TorsoYaw = -3;
    pose.HeadPitch = 4 + recoil * 7;

    // 右脚を引いた半歩の構え。足を固定したまま腰だけ沈める。左右にも広げる（狭いと上から押されたときに耐えられない形になる）。
    pose.FootR.add(v3(0.030, 0, -0.100));
    pose.FootL.add(v3(-0.030, 0, 0.050));
    return pose;
  }

  /** 歩き。足は IK に任せ、腰と上体・腕だけを振る。 */
  poseWalk(): PoseValues {
    const pose = this.poseDefaults();
    const p = this._walkPhase;
    // 横歩きは歩幅を詰める。位相の進みと同じ値を使う（ずれると接地が滑る）
    const dir = this.walkDir;
    const lat = Math.abs(dir.x);
    const stepLen = Mathf.lerp(this.stepLength, this.stepLength * 0.45, lat);
    const half = stepLen * 0.5;

    // 位相 0〜0.5 が接地、0.5〜1 が遊脚。接地中は「体が進むぶん足が後ろへ流れる」ので、地面に対して止まって見える。
    const u = Mathf.repeat(p / (2 * Math.PI), 1);

    // 足音のタイミング。u = 0 で左、u = 0.5 で右が接地する。
    this.detectFootstep(u);

    const footOffset = (uu: number): THREE.Vector3 => {
      let sweep: number;
      let lift = 0;
      if (uu < 0.5) {
        // 接地。前から後ろへ一定の速さで流れる
        sweep = half - uu * 2 * stepLen;
      } else {
        // 遊脚。弧を描いて前へ戻る
        const s = (uu - 0.5) * 2;
        sweep = -half + s * stepLen;
        lift = Math.sin(s * Math.PI) * this.StepHeight;
      }
      // 進行方向へ運ぶ。横歩きでは足が横に出る（前後だけだと足が滑る）
      return v3(dir.x * sweep, lift, dir.y * sweep);
    };

    // 歩く間は構えを解いた普通の歩き（腕を下ろして振る）。2026-11-26 にサンドボックスで決めた。
    // 以前は構えの足（左足前）と腕（拳を顔の前）を保ったまま深く沈んで歩き、足が中心線をまたぐ忍び足に見えた。
    // 足は腰幅で平行に出す。横歩きだけは足の間隔を広げる（狭いままだと足が交差する）。
    const stanceL = v3(-0.035 * lat, 0, 0);
    const stanceR = v3(0.035 * lat, 0, 0);
    pose.FootL.add(stanceL).add(footOffset(u));
    pose.FootR.add(stanceR).add(footOffset(Mathf.repeat(u + 0.5, 1)));

    // 腰は浅く沈め、1 歩ごとに少し沈む（1 周期に 2 回）＋ 体重移動で左右に振れる。
    pose.HipsOffset.y = this.WalkHipsY - Math.abs(Math.cos(p)) * 0.018;
    pose.HipsOffset.x = Math.sin(p) * 0.012;
    pose.HipsOffset.z = 0;

    // 前へ歩くときだけ少し前傾。
    pose.TorsoPitch = 2 + 1.5 * Math.max(0, dir.y);
    // 横歩きでは進行方向へ少し傾ける（まっすぐ立ったまま横へ滑ると「台車に乗っている」ように見える）
    pose.TorsoRoll = -dir.x * 3;
    // 肩は脚と逆へ回る（左足が前のとき右肩が前）。+ が左肩を前へ出す向き。顔は回した分だけ戻して前を見る。
    const counter = Math.cos(p);
    pose.TorsoYaw = -counter * this.WalkTorsoTwist * (1 - lat);
    pose.HeadYaw = counter * this.WalkTorsoTwist * 0.7 * (1 - lat);
    pose.HeadPitch = 1;

    // 腕は体の横へ下ろし、脚と逆に振る（左足が前 = cos(p) が正のとき、左腕は後ろ・右腕は前）。
    // 前へ振るときは肘が少し曲がり、後ろへ振るときは伸びる。横歩きでは振りを小さくする。
    const swing = Math.cos(p) * this.ArmSwing * (1 - 0.7 * lat);
    const armL = -swing;
    const armR = swing;
    const upper = (s: number) => v3(this.WalkArmSpreadUpper, -1, 0.02 + 0.42 * s);
    const fore = (s: number) => v3(this.WalkArmSpreadFore, -1, 0.20 + 0.50 * s + 0.25 * Math.max(0, s));
    pose.ArmLUpper = upper(armL);
    pose.ArmLFore = fore(armL);
    pose.ArmRUpper = mirrorX(upper(armR));
    pose.ArmRFore = mirrorX(fore(armR));

    // 手は軽く握り、掌は腿の側へ向ける。
    pose.HandRollL = this.WalkHandRoll;
    pose.HandRollR = -this.WalkHandRoll;
    pose.Grip = this.WalkGrip;
    return pose;
  }

  // ---------------------------------------------------------------- 怯み・倒れ・起き上がり
  /** 怯みの強さごとの上体の折れ（度）。 */
  LightBend = 22;
  MediumBend = 42;
  HeavyBend = 60;
  /** ガード崩し。Large と同じ 60 だと段階の差が見えないので、更に深く崩す（2026-11-27）。 */
  GuardBreakBend = 78;

  /** 倒れきったときの腰の位置。立ち上がりの開始位置をここから取る（固定値で始めると、倒れた位置と立ち上がりの初動がズレて跳ねる）。 */
  private _downEndHipsY = -0.84;
  private _downEndHipsZ = -0.87;

  /** 倒れたときの腕（仰向け。立ち姿勢のローカル方向、−Y が下）。 */
  // 倒れきって床に広がった腕。前腕を前に出すと手が胸の前で浮くので、
  // 横へ開きつつ Y を下げて、手のひらが床を向く形にする（2026-11-27）。
  DownArmLUpper = v3(0.42, -0.90, 0.10);
  DownArmLFore = v3(0.34, -0.92, 0.14);
  DownArmRUpper = v3(-0.42, -0.90, 0.10);
  DownArmRFore = v3(-0.34, -0.92, 0.14);
  /**
   * 倒れる途中の「守る形」。上腕を下ろし気味にして肘を外へ残し、前腕を上げて拳を顔の横に保つ。
   * 手を横へ開きすぎると T ポーズに見え、拳が頭から 0.44m 離れる（実測）。0.31m を狙う。
   */
  /**
   * 仰向けで倒れきった腕。床へ横に広げ、掌を床へ向ける（2026-11-27、ダウンの 4 段目）。
   * 腕のベクトルは立ち姿の体のローカルで、仰向けでは −Y が足の方向・+Z が空・−Z が床になる。
   * 以前の DownArm*（下へ 0.9）は足の方向へ体に沿って伸び、腕が脇に寄ったまま広がらなかった。
   * 床側（Z）は手の骨が床から 0.03m になる値（実測）。体を少し横へ倒すので、右（手前）は左より浅い。
   */
  /** 仰向けに倒れる途中の尻もちの腰の高さ（床から、m）と、足首からの後ろへのずれ（m、− が後ろ）。 */
  /** 仰向けで倒れきったときの首の横向き（度）。0 = 真上。 */
  DownLieHeadYaw = 0;
  /** 仰向けで倒れきったとき、首をカメラの側へ向ける割合（カメラの方角 × この値、度）と上限（度）。 */
  DownLieFaceCamera = 0.25;
  DownLieFaceCameraMax = 22;
  // 膝が抜けた瞬間の腰の高さ。低くしすぎる（0.30）と、しゃがみ込んでから倒れる「よっこらせ」に見えた。
  // 膝は崩れるだけで、腰はそこから倒れの回転にのって床へ落ちる（2026-12-09）。
  DownSitHipsY = 0.60;
  DownSitHipsZ = -0.10;
  // 仰向けで倒れきった腕。真横へ伸ばすと T ポーズに見えるので、肘を曲げて手を脇腹の横へ落とす。
  // マウントパンチのガード（肘を外へ開き拳を顔の横）から、この形へ自然に戻る。
  SupineArmLUpper = v3(0.55, -0.55, -0.05);
  SupineArmLFore = v3(0.20, 0.40, -0.15);
  SupineArmRUpper = v3(-0.55, -0.55, -0.04);
  SupineArmRFore = v3(-0.20, 0.40, -0.12);
  /** 仰向けで倒れきったときの手首のひねり（度）。0 だと掌が空を向く（掌の向きの上下 +0.73、実測）。 */
  SupineHandRollL = -90;
  SupineHandRollR = 90;
  /**
   * 崩れている間の腕。力が抜けて体の横へ垂れる（構えの前腕は上を向いたままだと「構えながら倒れる」）。
   * 床へ広がるのは着地してから（SupineArm*）。0.13 秒でここへ落ち、着地で外へ開く。
   */
  DownFallArmLUpper = v3(0.14, -0.98, 0.02);
  DownFallArmLFore = v3(0.06, -0.97, 0.16);
  DownFallArmRUpper = v3(-0.14, -0.98, 0.02);
  DownFallArmRFore = v3(-0.06, -0.97, 0.16);

  private tierPick<T>(small: T, medium: T, large: T, guardBreak: T = large, none: T = small): T {
    switch (this._tier) {
      case StaggerTier.Small: return small;
      case StaggerTier.Medium: return medium;
      case StaggerTier.Large: return large;
      case StaggerTier.GuardBreak: return guardBreak;
      default: return none;
    }
  }

  /** 怯み。構えから崩れ、踏ん張って戻る。 */
  poseStagger(): PoseValues {
    const pose = this.poseDefaults();
    const st = this._stateTime;
    // 構えから崩れる。0 から作ると、当たった瞬間に足がそろって立ち位置が飛ぶ。
    // 30ms で一気に当たりの形へ入り、そこから減衰しながら戻る。減衰の途中で 1 回だけ前へ振れる（のけぞりの余韻）。
    // 減衰と揺れは「当たってからの秒数」で決める（状態の長さで正規化すると「軽い一撃の方が激しく揺れる」という逆転が起きる）。
    const snap = Mathf.clamp01(st / 0.03);

    // 余韻の長さは当たりの強さで変える。重い一撃ほどゆっくり・低い周期で揺れて、戻りきるのは状態の終わり際。
    // 2026-11-27: 旧値では cos の逆転が 0.2 秒で来て、当たった直後に「自分で戻した」ように見えた。
    // 揺れは弱い段だけに残し、強い段は一気に崩れてからゆっくり単調に戻す（食らいの重さを出す）。
    const decay = this.tierPick(7.0, 4.0, 1.8, 1.4, 7.0);
    const sway = this.tierPick(11.0, 7.5, 2.6, 2.0, 11.0);

    const k = snap * 1.22 * Math.exp(-decay * st) * Math.cos(sway * st);

    // 上体も腰も脚も同じ値で動かす（上体だけ生の k だと、戻りの途中で上体だけ前へ出て腰が置いていかれる）。
    const kv = Mathf.clamp(k, -0.30, 1);

    const bend = this.tierPick(this.LightBend, this.MediumBend, this.HeavyBend, this.GuardBreakBend, this.LightBend);
    // 弱いヒットで腕を大きく振り回すと大げさに見えるので、強さに比例させる
    const flail = Mathf.clamp01(bend / 46);

    // 横からならその側へ、背中からなら前に折れる（どちらも「押された方向」へ崩れる）。
    const fromBehind = this._hurtSide === 2;
    let side = -this._hurtSide;
    if (this._hurtSide === 0) side = 1;
    else if (this._hurtSide === 2) side = 0;
    // 本当に横から殴られたときの符号（0 = 正面 / 背後）。side は正面ヒットでも 1 になる（揺れに方向を与えるため）。
    let lateralSide = 0;
    if (this._hurtSide === 1) lateralSide = -1;
    else if (this._hurtSide === -1) lateralSide = 1;

    // 殴られた場所で崩れ方を変える。顔: 頭が弾かれて後ろへ振れる。腹: 上体が前へ折れて腹を抱える。場所が分からない（投げなど）ときは、どちらにも倒さない。
    const bodyBlow = !fromBehind && this.currentHitZone === PunchZone.Body;
    const faceBlow = !fromBehind && this.currentHitZone === PunchZone.Face;

    // 顔ヒットは上体を大きく反らせない（のけぞりすぎると「吹き飛ばされた」画になる）。腹と背後は押された方向へ崩れるので深く倒す。
    const torsoBack = faceBlow ? 0.16 : 0.38;
    let torsoBend = -bend * torsoBack;
    if (fromBehind) torsoBend = bend * 0.80;
    else if (bodyBlow) torsoBend = bend * 0.95;
    pose.TorsoPitch = Stance.TorsoPitch + torsoBend * kv;
    // 上体は真後ろへ反るだけでなく、殴られた方向へ少しねじれる（ねじれが無いと「自分で反った」ようにしか見えない）。
    pose.TorsoYaw = Stance.TorsoYaw + 20 * kv * side;
    // 揺れは当たった直後だけ。長く続けると震えているように見える。
    pose.TorsoRoll = Math.sin(st * 20) * 2.4 * kv * Math.exp(-st * 9);

    // 頭は殴られた所なので、上体より先に振れる（20ms）。上体が先に反ると「自分で反った」ように見える。
    const headFollow = Mathf.clamp01(st / 0.02);
    pose.HeadPitch = Stance.HeadPitch - bend * 0.62 * kv * headFollow * (fromBehind ? -0.7 : 1);
    if (bodyBlow) pose.HeadPitch = Stance.HeadPitch + bend * 0.45 * kv * headFollow; // 腹を抱えて頭が落ちる
    else if (faceBlow) pose.HeadPitch -= bend * 0.25 * kv * headFollow; // 顔を打たれて頭が跳ねる
    pose.HeadYaw = Stance.HeadYaw + 14 * kv * headFollow * side;
    pose.HeadRoll = 15 * kv * headFollow * side; // 横から来た一撃で首が傾く

    // 効いた直後、首が小さく揺れる（頭がガクッと残る感じ）。減衰を速くしないと、いつまでも震えて「寒い」に見える。
    const shakeT = Math.max(0, st - 0.05);
    const shakeAmp = 9 * flail * Math.exp(-shakeT * 5);
    pose.HeadRoll += Math.sin(shakeT * 24) * shakeAmp;
    pose.HeadYaw += Math.cos(shakeT * 18) * shakeAmp * 0.5;
    pose.HeadPitch += Math.sin(shakeT * 30) * shakeAmp * 0.35;

    // 腰ごと後ろへ押され、同時に沈む（膝が抜ける）。顔ヒットは腰を引かずに首だけで受ける（引くと上体ごと逃げて見える）。
    pose.HipsOffset.y = Stance.HipsY - 0.075 * kv;
    pose.HipsOffset.z = Stance.HipsZ - (faceBlow ? 0.05 : 0.13) * kv;

    // 前の足（左）は引きずられて浮き、後ろの足（右）で踏ん張る。
    // 足の引きずりは上体より遅らせる。上体と同じ速さで動かすと、接地した足が 1 コマで 10cm 滑って
    // 「ワープした」ように見える（実測 0.099m/コマ）。0.12 秒かけて引きずれば床を擦る動きになる。
    const dragRamp = Mathf.smoothStep(0, 1, Mathf.clamp01(st / 0.12));
    const drag = Mathf.clamp01(kv * 1.4) * dragRamp;
    pose.FootL.add(Stance.FootL).add(v3(0, 0.035 * Math.sin(Math.PI * drag), -0.09 * kv * dragRamp));
    pose.FootR.add(Stance.FootR).add(v3(0, 0, -0.05 * kv));

    // 構えが崩れる。前の手（左）は外へ弾け、後の手（右）は顔の前に残る（とっさに顔を守ろうとしている）。
    pose.ArmLUpper = lerpV(Stance.ArmLUpper, v3(0.86, -0.34, -0.22), kv * flail);
    pose.ArmLFore = lerpV(Stance.ArmLFore, v3(0.40, 0.42, 0.22), kv * flail);
    pose.ArmRUpper = lerpV(Stance.ArmRUpper, v3(-0.62, -0.52, 0.06), kv * flail * 0.6);
    pose.ArmRFore = lerpV(Stance.ArmRFore, v3(-0.24, 0.72, 0.36), kv * flail * 0.6);

    // --- 殴られた場所ごとの崩れ方（上の共通の動きを上書きする）---
    const hit = st;
    const hold = this.tierPick(0.10, 0.18, 0.32, 0.46, 0.32);

    if (faceBlow) {
      // 顔を殴られたら、頭が先に振られ、胸と肩が遅れて付いてくる。腕は慣性で流れる。
      // 軽い一撃で全身が縮こまると「殴られた」より「驚いた」に見えるので、腰は少しだけ引く。顔はカメラ側へ弾かれて横を向く（顔が読めるように）。
      const toCamera = this.cameraYawToMe(75);
      const camSign = Math.sign(toCamera === 0 ? 1 : toCamera);

      // 頭: 40ms で振り切り、少し行き過ぎてから戻る。
      const whipIn = Mathf.smoothStep(0, 1, hit / 0.04);
      const settleOut = 1 - Mathf.smoothStep(0, 1, (hit - hold) / 0.42);
      const overshoot = 1 + 0.18 * Math.sin(Mathf.clamp01((hit - 0.04) / 0.14) * Math.PI);
      const turn = whipIn * settleOut;

      // 胸・肩: 頭より 30ms 遅れて付いてくる（頭が先、体が後）。
      const chest = Mathf.smoothStep(0, 1, (hit - 0.03) / 0.07) * settleOut;

      pose.HeadYaw = Stance.HeadYaw + toCamera * 0.9 * turn * overshoot;
      pose.HeadRoll = -camSign * 14 * turn;
      pose.HeadPitch = Stance.HeadPitch - 12 * turn;
      pose.TorsoPitch = Stance.TorsoPitch - 9 * chest;
      pose.TorsoRoll = -camSign * 4.5 * chest;
      pose.TorsoYaw = Stance.TorsoYaw + Mathf.clamp(14 * kv * side + toCamera * 0.22 * chest, -28, 28);

      // 腰は少しだけ引いて沈む。足が先に動くと「自分で下がった」ように見える。
      pose.HipsOffset.y = Stance.HipsY - 0.035 * chest;
      pose.HipsOffset.z = Stance.HipsZ - 0.065 * chest;
      pose.FootR.add(v3(0, 0, -0.07 * chest));

      // 腕: 胸が回る反動で、前の手（左）は外へ流れ、後ろの手（右）は体の脇に残る。手が上がるのは、頭が戻り始めてから（庇う動き）。
      const guard = Mathf.smoothStep(0, 1, (hit - 0.09) / 0.11) * settleOut;
      pose.ArmLUpper = lerpV(Stance.ArmLUpper, v3(0.62, -0.76, -0.16), chest);
      pose.ArmLFore = lerpV(Stance.ArmLFore, v3(0.32, -0.30, 0.74), chest);
      pose.ArmRUpper = lerpV(lerpV(Stance.ArmRUpper, v3(-0.30, -0.88, 0.00), chest), v3(-0.28, -0.62, 0.40), guard);
      pose.ArmRFore = lerpV(lerpV(Stance.ArmRFore, v3(-0.06, -0.22, 0.96), chest), v3(0.18, 0.52, 0.66), guard);
    } else if (bodyBlow) {
      // 腹を殴られたら、腰を引いて上体を「く」の字に折る。両腕で腹を抱えてうずくまる。
      const fold = Mathf.smoothStep(0, 1, hit / 0.09) * (1 - Mathf.smoothStep(0, 1, (hit - hold) / 0.45));

      pose.TorsoPitch = Stance.TorsoPitch + Math.min(bend * 1.25, 66) * fold;
      pose.TorsoYaw = Stance.TorsoYaw + 12 * kv * lateralSide;
      pose.TorsoRoll = 0;
      pose.HeadPitch = Stance.HeadPitch - Math.min(bend * 1.15, 64) * fold;
      pose.HeadYaw = Stance.HeadYaw;
      pose.HeadRoll = 0;

      // 膝がガクッと落ちて沈み、片足を半歩引く（お辞儀に見せない）。
      pose.HipsOffset.y = Stance.HipsY - 0.165 * fold;
      pose.HipsOffset.z = Stance.HipsZ - 0.145 * fold;
      pose.FootL.add(v3(0, 0, -0.075 * fold));

      // 両腕は左右対称に腹を抱え込む。
      const bellyUpperL = v3(0.24, -0.85, 0.42);
      const bellyForeL = v3(-0.76, 0.08, 0.64);
      pose.ArmLUpper = lerpV(Stance.ArmLUpper, bellyUpperL, fold);
      pose.ArmLFore = lerpV(Stance.ArmLFore, bellyForeL, fold);
      pose.ArmRUpper = lerpV(Stance.ArmRUpper, mirrorX(bellyUpperL), fold);
      pose.ArmRFore = lerpV(Stance.ArmRFore, mirrorX(bellyForeL), fold);
    }

    pose.HandRollL = Stance.HandRollL;
    pose.HandRollR = Stance.HandRollR;
    pose.Grip = 0.55;
    return pose;
  }

  /**
   * ダウン（仰向け / うつ伏せ / 死亡）。
   *
   * 2026-12-10 に一から作り直した。支えを失った体は、自分でしゃがまず、重力のまま床へ落ちる。
   *
   *   1. 支えが消える (0.00–0.10)  膝が抜けて腰が落ち始める。頭は慣性で残る（首が遅れる）。
   *   2. 落下        (0.10–0.49)  下向きの加速度は一定。腰は初速から落ち、速度は着地まで増える。
   *   3. 着地        (0.49–0.53)  背中（うつ伏せは胸）で受け、1 回だけ小さく跳ねる。
   *   4. 脱力        (0.53–1.00)  手足が床へ広がり、顔が横を向く。生きていれば浅い息。
   *
   * 腰・傾き・手足はすべて 1 つの落下変数 fall から作る。途中で体を支える区間は作らない。
   */
  poseDown(): PoseValues {
    const pose = this.poseDefaults();
    const R = this.rig;
    const seconds = Math.max(0.05, this._downFallSeconds);
    const u = Mathf.clamp01(this._stateTime / seconds);

    // 落下の進み。着地は倒れ時間の 52%（0.95 秒なら 0.49 秒）。
    const p = Mathf.clamp01(u / 0.52);
    // 落ちた量。1 コマ目から動き（一次 0.10）、速度は着地まで増え続ける（三次 0.90）。減速しない。
    // 一次項を大きくすると序盤に腰だけ沈み、脚を深く曲げた「座り込み」になってしまう。
    const fall = 0.10 * p + 0.90 * p * p * p;
    // 床に着いてからの秒数。
    const since = this.downSinceLanding();
    // 着地の跳ね返り（1 回だけ減衰）と、そのあとの脱力・浅い息。
    const bounce = since > 0 ? Math.max(0, Math.sin(since * 15)) * Math.exp(-since * 9) : 0;
    const settle = Mathf.smoothStep(0, 1, Mathf.inverseLerp(0.58, 0.86, u));
    const breath = this.downBreathIn();

    // 支えが抜けて膝が折れる分の腰の沈み（仰向け 5.5cm、前へ 3.0cm）。足首は床に残したまま
    // 腰だけを下げるので、脚 IK が膝を曲げる。傾きが付いてから（p 0.10〜0.60）沈める。
    // 倒れ始めに沈めると上体が立ったまま膝だけ曲がる「椅子に座る」形になり、着地まで
    // 沈みを戻すと「倒れながら立ち直る」動きになる。
    const buckle = Mathf.smoothStep(0, 1, Mathf.inverseLerp(0.10, 0.60, p));

    // 倒れるときの支点。両足首の中点。
    const pivot = mul(add(R.RestFootL, R.RestFootR), 0.5);

    if (this._downForward) {
      // ---- うつ伏せ: 足元を支点に、上体から前へ落ちる ----
      // 傾きは腰の落下より先に進める。腰だけ先に落ちると、膝を深く曲げたまま上体が立った
      // 「座り込み」になり、遅らせると今度は体が水平のまま宙を降りる。脚が届く範囲で先行させる。
      // 前へは傾きを強く先行させると、腰が脚の届く高さより上に残って足首が宙へ吊られる
      //（実測 2026-12-10）。前へは旧来の先行量（0.55/0.45）を使う。
      const lay = 92 * Mathf.clamp01(0.55 * fall + 0.45 * Math.pow(p, 0.8));
      pose.LayAngle = lay;
      pose.LaySide = 0;

      // 腰は支点まわりの弧に沿って前へ流れる。高さだけは落下に合わせて直線に下げる
      //（弧のままだと着地間際に縦の速度が落ちる）。
      const arc = add(pivot, rotate(angleAxis(lay, Vec.right()), sub(R.RestHips, pivot)));
      pose.HipsOffset.z = arc.z - R.RestHips.z + this._downStartHipsZ * (1 - fall);
      pose.HipsOffset.y = Mathf.lerp(this._downStartHipsY, 0.160 - R.RestHips.y, fall) - 0.030 * buckle;

      // 胴は腹から折れる。一枚の板のように倒すと「倒れた板」に見える。
      pose.TorsoPitch = 15 * Math.sin(Math.PI * fall) * (1 - settle);
      // 崩れる瞬間に胸が落ちる（背中を反らしたまま倒れない）。
      pose.TorsoPitch += 6 * Math.sin(Math.PI * p) * (1 - settle);

      // 脚: 腰が前へ出るぶん、足も同じ側へ少し滑らせる。足を残すと脚が届かず、IK が足首を
      // 1.5cm 吊り上げて足が床から浮く（実測 2026-12-10）。滑らせれば股関節から足首までの
      // 距離が保たれ、足は床に着いたまま膝と股関節が折れる。
      const slide = 0.06 * fall;
      pose.FootL.z += slide;
      pose.FootR.z += slide;
      pose.LegTuck = 0;

      // 頭: 落ちる間は床を見て、着地してから頬を床へ向ける。
      pose.HeadPitch = Mathf.lerp(10 * (1 - fall), -8, settle) + 10 * Math.sin(Math.PI * fall) * (1 - settle);
      const faceYaw = this.cameraYawToMe(92);
      pose.HeadYaw = (Math.abs(faceYaw) < 45 ? 92 : faceYaw) * settle;
      pose.HeadRoll = 0;

      // 腕: 支えが消えた瞬間から力が抜ける。0.25 秒で構えから外れる。以前は着地まで
      // 拳が顔の横に残り「倒れながら構えている」画になっていた（2026-12-10 目視）。
      const armRelax = Mathf.smoothStep(0, 1, Mathf.inverseLerp(0.0, 0.14, u));
      pose.ArmLUpper = lerpV(Stance.ArmLUpper, this.DownArmLUpper, armRelax);
      pose.ArmLFore = lerpV(Stance.ArmLFore, this.DownArmLFore, armRelax);
      pose.ArmRUpper = lerpV(Stance.ArmRUpper, this.DownArmRUpper, armRelax);
      pose.ArmRFore = lerpV(Stance.ArmRFore, this.DownArmRFore, armRelax);
      pose.Grip = Mathf.lerp(0.45, 0.10, settle);

      // 着地の「ドサッ」。腰が 1 回沈んで戻る。
      if (since >= 0) {
        pose.HipsOffset.y += 0.016 * bounce;
        pose.HeadPitch += 6 * Math.sin(since * 19) * Math.exp(-since * 7);
      }

      // 伏せたあとの浅い息。死んでいる間は息をしない。
      if (settle > 0) {
        const alive = (1 - this._deathLimp) * breath;
        const wave = Math.sin(this._stateTime * 2.4);
        pose.HipsOffset.y += (wave * 0.006 + 0.006) * alive;
        pose.HeadYaw += wave * 2 * alive;
      }

      this._downEndHipsY = pose.HipsOffset.y;
      this._downEndHipsZ = pose.HipsOffset.z;
      return pose;
    }

    // ---- 仰向け: 両足首の中点を支点に、体が後ろへ倒れる ----
    // 少しだけ横へ倒す（真後ろに倒すと棒のように見える）。
    const side = -8 * fall;
    const fallAxis = rotate(angleAxis(side, Vec.up()), Vec.right());
    // 体の傾きは腰の落下より先に進める（脚が届く範囲）。
    let lay = -92 * this.downTilt(p, fall);
    if (this._downLaunched) {
      // 吹き飛ばされて空中にいる間は倒しきらない。着地してから水平になる。
      this._airBlend = Mathf.moveTowards(this._airBlend, this.motor?.isAirborne ? 1 : 0, this.deltaTime * 4);
      lay *= Mathf.lerp(1, 0.40, this._airBlend);
    }
    pose.LayAngle = lay;
    pose.LaySide = side;

    // 腰は支点まわりの弧に沿って後ろへ流れ、高さだけは落下に合わせて直線に下げる。
    const arc = add(pivot, rotate(angleAxis(lay, fallAxis), sub(R.RestHips, pivot)));
    pose.HipsOffset.z = arc.z - R.RestHips.z + this._downStartHipsZ * (1 - fall);
    // 支えが抜けて膝が折れる分、腰は落ちの弧より低いところを通る（足首は床に残す）。
    pose.HipsOffset.y = Mathf.lerp(this._downStartHipsY, 0.155 - R.RestHips.y, fall) - 0.055 * buckle;

    // 脚: 支えない。膝は脱力でわずかに緩む。足首を少し後ろへ滑らせると、尻が落ちるぶん膝が
    // 深く折れる（腰だけ下げると膝が伸びたまま「棒」に見えた）。
    pose.LegTuck = 0.10 * fall;
    pose.FootL.add(v3(-0.02 * fall, 0, -0.05 * buckle));
    pose.FootR.add(v3(0.02 * fall, 0, -0.05 * buckle));

    // 胴: 腹筋が抜けて背中が反る。ただし崩れる間は上体が前へ折れたまま（C の字）で、
    // 上体を立てたまま膝だけ曲がる「椅子に座る」形にしない（2026-12-10 の目視）。
    // 折れは膝の抜けと同じ位相（p 0.05〜0.45）で深くなり、着地で抜ける。
    const torsoFold = 22 * Mathf.smoothStep(0, 1, Mathf.inverseLerp(0.05, 0.45, p)) * (1 - settle);
    pose.TorsoPitch = -7 * Math.sin(Math.PI * fall) * (1 - settle) + 3 * fall + torsoFold;
    pose.TorsoRoll = 4 * fall;
    pose.TorsoYaw = 4 * Math.sin(Math.PI * fall) * (1 - settle);

    // 頭: 当たった瞬間に首が後ろへ跳ね（上体より先）、倒れる間は体より遅れて残る。
    const shock = Math.sin(Mathf.clamp01(u / 0.12) * Math.PI);
    // 首も支えを失って、崩れの間は顎が前に落ちる（頭だけ体の向きに固定しない）。
    pose.HeadPitch = 22 * shock - 10 * fall + 7 * Math.sin(Math.PI * fall) * (1 - settle)
      + 8 * Math.sin(Math.PI * p) * (1 - settle);
    pose.HeadYaw = 6 * shock;
    pose.HeadRoll = 8 * fall;
    // 寝てから顔を少しだけカメラへ向ける（真上だと前髪で目が隠れる）。
    const lieYaw = Mathf.clamp(
      this.DownLieFaceCamera * this.cameraYawToMe(90),
      -this.DownLieFaceCameraMax,
      this.DownLieFaceCameraMax,
    );
    pose.HeadYaw = Mathf.lerp(pose.HeadYaw, this.DownLieHeadYaw + lieYaw, settle);

    // 腕: 支えが消えた瞬間から力が抜けて体の横へ垂れ、着地して床へ広がる。
    // 前へ突っ張って支える形は「自分でゆっくり下ろす」画になるので使わない。
    // 構え→垂れ（0.13 秒）→床へ（着地後）の 2 段にする。構えから直接 SupineArm へ混ぜると、
    // 途中で腕が横へ開いた「翼」の形を通る（2026-12-10 目視）。
    const armHang = Mathf.smoothStep(0, 1, Mathf.inverseLerp(0.0, 0.13, u));
    const armSpread = Mathf.smoothStep(0, 1, Mathf.inverseLerp(0.52, 0.74, u));
    const hang = (from: THREE.Vector3, falling: THREE.Vector3, resting: THREE.Vector3) =>
      lerpV(lerpV(from, falling, armHang), resting, armSpread);
    pose.ArmLUpper = hang(Stance.ArmLUpper, this.DownFallArmLUpper, this.SupineArmLUpper);
    pose.ArmLFore = hang(Stance.ArmLFore, this.DownFallArmLFore, this.SupineArmLFore);
    pose.ArmRUpper = hang(Stance.ArmRUpper, this.DownFallArmRUpper, this.SupineArmRUpper);
    pose.ArmRFore = hang(Stance.ArmRFore, this.DownFallArmRFore, this.SupineArmRFore);
    pose.HandRollL = Mathf.lerp(Mathf.lerp(Stance.HandRollL, 0, armHang), this.SupineHandRollL, armSpread);
    pose.HandRollR = Mathf.lerp(Mathf.lerp(Stance.HandRollR, 0, armHang), this.SupineHandRollR, armSpread);
    pose.Grip = Mathf.lerp(0.55, 0.10, Math.max(armHang, settle));

    // 吹き飛ばされたときは、空中で腕が上へ投げ出され、脚が前へ残る。
    if (this._downLaunched) {
      const aw = this._airBlend;
      const flail = Math.sin(this._stateTime * 17);
      pose.ArmLUpper = lerpV(pose.ArmLUpper, v3(0.98, 0.18, -0.30 + 0.10 * flail), 0.80 * aw);
      pose.ArmLFore = lerpV(pose.ArmLFore, v3(0.55, -0.10, -0.30), 0.70 * aw);
      pose.ArmRUpper = lerpV(pose.ArmRUpper, v3(1.00, 0.05, -0.22 - 0.10 * flail), 0.80 * aw);
      pose.ArmRFore = lerpV(pose.ArmRFore, v3(0.60, -0.20, -0.10), 0.70 * aw);
      pose.HeadPitch -= 10 * aw;
      pose.LegTuck = 0;
      pose.FootL.add(v3(0, 0.02 * aw, 0.10 * aw));
      pose.FootR.add(v3(0, 0.01 * aw, 0.07 * aw));
    }

    // 着地: 背中で受けて腰が小さく跳ね、頭が遅れて揺れる。
    if (since >= 0) {
      const scale = this._downLaunched ? 1 : 0.5;
      pose.HipsOffset.y += 0.055 * bounce * scale;
      pose.TorsoPitch -= 8 * bounce * scale;
      pose.HeadPitch += 15 * Math.sin(since * 19) * Math.exp(-since * 6.5) * scale;
    }

    // 寝きったら右膝を少し立て、体を少し横へ流す（置かれた人形に見せない）。
    const restT = Mathf.smoothStep(0, 1, Mathf.inverseLerp(0.80, 1, p));
    pose.FootR.add(mul(v3(-0.025, 0, 0), restT));

    // 倒れきったあとの浅い息。完全に止めると止め絵に見える。死んでいる間は息をしない。
    if (settle > 0) {
      const alive = (1 - this._deathLimp) * breath;
      const wave = Math.sin(this._stateTime * 2.6);
      pose.HipsOffset.y += (wave * 0.008 + 0.008) * alive;
      pose.HeadYaw += wave * 3 * alive;
      pose.HeadPitch += wave * 2 * alive;
    }

    // 腰が床を突き抜けないよう、最後に 1 回だけクランプする。
    pose.HipsOffset.y = Math.max(pose.HipsOffset.y, 0.06 - R.RestHips.y);

    // 立ち上がりはこの位置から始める（固定値だと倒れた位置と合わない）。
    this._downEndHipsY = pose.HipsOffset.y;
    this._downEndHipsZ = pose.HipsOffset.z;
    return pose;
  }

  /**
   * 倒れるときの体の傾き（0〜1、1 で水平）。腰の落下（fall）だけだと、脚を深く曲げた
   * 「座り込み」のまま上体が立つ。傾きを少し先行させ、脚が伸びたまま倒れる形にする。
   */
  private downTilt(p: number, fall: number): number {
    // 仰向けは傾きを腰の落下より強く先行させる（0.55/0.45 だと、腰が膝の高さまで落ちた時点で
    // 上体がまだ 45° しか傾かず「椅子に座る」形に見えた）。
    return Mathf.clamp01(0.35 * fall + 0.65 * Math.pow(p, 0.65));
  }

  /** 倒れている間、手の骨を床から最低これだけ上に保つ（m）。 */
  DownHandFloorClearance = 0.025;

  /**
   * 倒れている間、つま先が床へ潜らないよう、足首を支点に足先を返す。
   * 足首の高さを変えると脚 IK が解き直されて膝が浮くので、足首は動かさず足の向きだけを回す。
   * 回す向きは手と同じく、実際につま先が上がった側を採る（姿勢によって回転軸の符号が変わる）。
   */
  private keepToeAboveFloor(left: boolean): void {
    const R = this.rig;
    const toe = left ? R.LToe : R.RToe;
    const foot = left ? R.LFoot : R.RFoot;
    if (!toe || !foot) return;
    const floor = this.body.position.y + 0.005;
    const fallbackAxis = (): THREE.Vector3 => {
      const a = cross(Vec.up(), this.model.forward);
      return a.lengthSq() < 1e-8 ? v3(1, 0, 0) : a.normalize();
    };
    for (let i = 0; i < 3; i++) {
      const below = floor - toe.position.y;
      if (below <= 0.002) break;
      const lever = sub(toe.position, foot.position);
      const reach = Math.max(0.03, lever.length());
      const axis = cross(lever, Vec.up());
      if (axis.lengthSq() < 1e-8) axis.copy(fallbackAxis());
      axis.normalize();
      const degrees = Math.asin(Mathf.clamp01(below / reach)) * 180 / Math.PI;
      const before = foot.rotation;
      foot.rotation = qMul(angleAxis(degrees, axis), before);
      if (toe.position.y < floor - below) {
        // 下がった: 向きが逆。反対へ回す。
        foot.rotation = qMul(angleAxis(-degrees, axis), before);
      }
    }
  }

  /** 死んでから立てた膝が滑り落ち始めるまで（秒）。 */
  DeadKneeSlideStart = 1.2;
  /** 滑り落ちて脚が伸びきるまで（秒、死亡からの経過）。 */
  DeadKneeSlideEnd = 4.2;

  /**
   * 倒れている間、手が床へ潜らないよう、肩を支点に腕ごと持ち上げる。体を寝かせた（layBody）後に呼ぶ。
   * 腕は立ち姿の体のローカルで組むので、体を横へ倒す量（LaySide・TorsoRoll）と骨格の左右差しだいで、
   * 同じ値でも片手だけ床へ潜った（実 VRM では 0.03m なのに、テスト用の骨格では右手が −0.09m）。
   * 値の合わせ込みに頼らず、潜った分だけ上腕を回して置き直す。回す向きは手が実際に上がった方を採る。
   */
  /**
   * 自分の拳が自分の顔へ入らないようにする（実測 mount #293 で手−頭中心 0.11m、頭の半径 ≒0.11m）。
   * 馬乗りで守る腕は顔のすぐ横に置くので、肩を少し回して手首を外へ逃がす。
   */
  private keepHandOffFace(left: boolean): void {
    const R = this.rig;
    const hand = left ? R.LHand : R.RHand;
    const upper = left ? R.LUpperArm : R.RUpperArm;
    const head = R.Head;
    if (!hand || !upper || !head) return;
    const clearance = 0.15;
    for (let i = 0; i < 3; i++) {
      const toHand = sub(hand.position, head.position);
      const dist = toHand.length();
      if (dist >= clearance - 0.001) break;
      const arm = sub(hand.position, upper.position);
      const reach = Math.max(0.2, arm.length());
      // 手首を頭から遠ざける向きへ肩を回す: 軸 = 腕 × (頭→手)。
      const axis = cross(arm, toHand);
      if (axis.lengthSq() < 1e-8) {
        const fallback = cross(Vec.up(), this.model.forward);
        if (fallback.lengthSq() < 1e-8) axis.set(1, 0, 0);
        else axis.copy(fallback);
      }
      axis.normalize();
      const need = clearance - dist;
      const degrees = Math.asin(Mathf.clamp01(need / reach)) * 180 / Math.PI;
      const before = upper.rotation;
      upper.rotation = qMul(angleAxis(degrees, axis), before);
      if (sub(hand.position, head.position).length() < dist) {
        upper.rotation = qMul(angleAxis(-degrees, axis), before);
      }
    }
  }

  private keepHandAboveFloor(left: boolean): void {
    const R = this.rig;
    const hand = left ? R.LHand : R.RHand;
    const upper = left ? R.LUpperArm : R.RUpperArm;
    if (!hand || !upper) return;
    const floor = this.body.position.y + this.DownHandFloorClearance;
    // 腕や指が真下を向くと cross(lever, up) が 0 になり、回す軸が決まらない（実測: 吹き飛ばされて
    // 着地した瞬間、小指が真下を向いて補正が効かず −5.3mm 潜った）。水平な軸へ逃がす。
    const fallbackAxis = (): THREE.Vector3 => {
      const a = cross(Vec.up(), this.model.forward);
      return a.lengthSq() < 1e-8 ? v3(1, 0, 0) : a.normalize();
    };
    for (let i = 0; i < 3; i++) {
      const below = floor - hand.position.y;
      if (below <= 0.002) break;
      const arm = sub(hand.position, upper.position);
      const reach = Math.max(0.2, arm.length());
      const axis = cross(arm, Vec.up());
      if (axis.lengthSq() < 1e-8) axis.copy(fallbackAxis());
      axis.normalize();
      const degrees = Math.asin(Mathf.clamp01(below / reach)) * 180 / Math.PI;
      const before = upper.rotation;
      upper.rotation = qMul(angleAxis(degrees, axis), before);
      if (hand.position.y < floor - below) {
        // 下がった: 向きが逆。反対へ回す。
        upper.rotation = qMul(angleAxis(-degrees, axis), before);
      }
    }

    // 指先は手首から先へ伸びる。手首だけを見ると、仰向けで小指の先が床下 5.7cm まで潜る（実測）。
    // 手首はその位置のまま、指先が床へ着くまで手首を返す（肩を回して腕ごと持ち上げると、掌が宙に浮く）。
    // 毎回いちばん低い関節を選び直すのは、指先を上げると今度は付け根が下がるため。
    for (let i = 0; i < 3; i++) {
      const tip = R.lowestFingerBone(left);
      if (!tip) break;
      const below = floor - tip.position.y;
      if (below <= 0.002) break;
      const lever = sub(tip.position, hand.position);
      const reach = Math.max(0.04, lever.length());
      const axis = cross(lever, Vec.up());
      if (axis.lengthSq() < 1e-8) axis.copy(fallbackAxis());
      axis.normalize();
      const degrees = Math.asin(Mathf.clamp01(below / reach)) * 180 / Math.PI;
      const before = hand.rotation;
      hand.rotation = qMul(angleAxis(degrees, axis), before);
      if (tip.position.y < floor - below) {
        // 下がった: 向きが逆。反対へ回す。
        hand.rotation = qMul(angleAxis(-degrees, axis), before);
      }
    }
  }

  /** 肘が床を割るときだけ上腕を回す。手は呼び出し側で再度クランプする。 */
  private keepElbowAboveFloor(left: boolean): void {
    const R = this.rig;
    const elbow = left ? R.LLowerArm : R.RLowerArm;
    const upper = left ? R.LUpperArm : R.RUpperArm;
    if (!elbow || !upper) return;
    const floor = this.body.position.y + 0.01;
    const below = floor - elbow.position.y;
    if (below <= 0.002) return;
    const arm = sub(elbow.position, upper.position);
    const reach = Math.max(0.2, arm.length());
    const axis = cross(arm, Vec.up());
    if (axis.lengthSq() < 1e-8) return;
    axis.normalize();
    const degrees = Math.asin(Mathf.clamp01(below / reach)) * 180 / Math.PI;
    upper.rotation = qMul(angleAxis(degrees, axis), upper.rotation);
  }

  /** 伏せ中の膝が床を割るときだけ太腿を回す。 */
  private keepKneeAboveFloor(left: boolean): void {
    const R = this.rig;
    const knee = left ? R.LLowerLeg : R.RLowerLeg;
    const thigh = left ? R.LUpperLeg : R.RUpperLeg;
    if (!knee || !thigh) return;
    const floor = this.body.position.y + 0.005;
    const below = floor - knee.position.y;
    if (below <= 0.002) return;
    const leg = sub(knee.position, thigh.position);
    const axis = cross(leg, Vec.up());
    if (axis.lengthSq() < 1e-8) return;
    axis.normalize();
    const degrees = Math.asin(Mathf.clamp01(below / Math.max(0.2, leg.length()))) * 180 / Math.PI;
    thigh.rotation = qMul(angleAxis(degrees, axis), thigh.rotation);
  }

  /** 起き上がり。手をつく → 片膝 → 立ち。 */
  poseGetUp(uOverride = -1): PoseValues {
    const pose = this.poseDefaults();
    const R = this.rig;
    // 倒れた姿勢から、横に転がって上体を起こし、立ち上がる。
    let u: number;
    if (uOverride >= 0) u = Mathf.clamp01(uOverride);
    else if (this._stateDuration > 100) u = 1;
    else u = Mathf.clamp01(this._stateTime / Math.max(0.01, this._stateDuration));

    // うつ伏せからの起き上がりは別物: 1) 両手を頭の横について上体を押し上げる 2) 片膝をつく 3) 立ち上がる。
    if (this._downForward) {
      const press = Mathf.smoothStep(0, 1, Mathf.inverseLerp(0.00, 0.34, u));
      const knee = Mathf.smoothStep(0, 1, Mathf.inverseLerp(0.30, 0.66, u));
      const stand = Mathf.smoothStep(0, 1, Mathf.inverseLerp(0.62, 1.00, u));

      // 体の角度: うつ伏せ 92 → 押し上げ 54 → 膝立ち 28 → 立つ 0
      pose.LayAngle = Mathf.lerp(92, 54, press);
      pose.LayAngle = Mathf.lerp(pose.LayAngle, 28, knee);
      pose.LayAngle = Mathf.lerp(pose.LayAngle, 0, stand);
      pose.LaySide = 0;

      // 腰: 前へ出たまま（0.78）→ 膝の上（0.30）→ 立ち位置（0）
      pose.HipsOffset.z = Mathf.lerp(this._downEndHipsZ, 0.34, knee);
      pose.HipsOffset.z = Mathf.lerp(pose.HipsOffset.z, Stance.HipsZ, stand);

      const lieY = this._downEndHipsY;
      const kneelY = 0.46 - R.RestHips.y;
      const y = Mathf.lerp(lieY, kneelY, knee);
      pose.HipsOffset.y = Mathf.lerp(y, Stance.HipsY, stand);

      // 足はダウンの終端（伏せた位置）から始める。立ち位置から始めると、切り替わりの 1 フレームで
      // 脚が伸びて膝が床下 10cm に沈む（実測）。
      const legLen = 0.80;
      const hipY0 = R.RestHips.y + this._downEndHipsY;
      const drop0 = Math.max(0, hipY0 - 0.03);
      const straight0 = Math.sqrt(Math.max(0.09, legLen * legLen - drop0 * drop0));
      const footZ0 = R.RestHips.z + this._downEndHipsZ - straight0;
      const keep = 1 - stand;
      // 片膝（右）を前へ出す。つま先は床、膝は腰の下。
      const kneelFoot = 0.30 * knee * keep;
      pose.FootL.add(mul(v3(-0.06, -0.085, footZ0 - R.RestFootL.z), keep));
      pose.FootR.add(mul(v3(0.10, -0.085, footZ0 + 0.04 - R.RestFootR.z), keep));
      pose.FootR.add(v3(0, 0, kneelFoot));
      pose.FootPitchR = Math.max(pose.FootPitchR, 0);

      // 上体: 押し上げで顔が上がり、立ち上がりで構えへ
      pose.TorsoPitch = Mathf.lerp(2, 24, press);
      pose.TorsoRoll = 4 * (1 - press);
      pose.HeadPitch = Mathf.lerp(-2, -10, press);
      // 開始の向きはダウンの終端（カメラ側の頬）に合わせる。固定値だと切り替わりで顔が跳ねる。
      pose.HeadYaw = Mathf.lerp(this.cameraYawToMe(92), 18, press);
      pose.HeadRoll = -6 * (1 - press);

      // 腕: 頭の横について押す → 立ち上がりで構えへ戻す
      pose.ArmLUpper = lerpV(this.DownArmLUpper, v3(0.66, 0.58, 0.02), press);
      pose.ArmLFore = lerpV(this.DownArmLFore, v3(0.22, 0.72, -0.06), press);
      pose.ArmRUpper = lerpV(this.DownArmRUpper, v3(-0.66, 0.58, 0.02), press);
      pose.ArmRFore = lerpV(this.DownArmRFore, v3(-0.22, 0.72, -0.06), press);

      pose.ArmLUpper = lerpV(pose.ArmLUpper, Stance.ArmLUpper, stand);
      pose.ArmLFore = lerpV(pose.ArmLFore, Stance.ArmLFore, stand);
      pose.ArmRUpper = lerpV(pose.ArmRUpper, Stance.ArmRUpper, stand);
      pose.ArmRFore = lerpV(pose.ArmRFore, Stance.ArmRFore, stand);

      pose.Grip = Mathf.lerp(0.10, 0.95, stand);
      pose.LegTuck = 0;

      // 最後は構えの数値へ着地させる（切り替わりで跳ねないように）
      const toStanceF = Mathf.smoothStep(0, 1, Mathf.inverseLerp(0.70, 1, u));
      pose.HipsOffset.y = Mathf.lerp(pose.HipsOffset.y, Stance.HipsY, toStanceF);
      pose.HipsOffset.z = Mathf.lerp(pose.HipsOffset.z, Stance.HipsZ, toStanceF);
      pose.TorsoPitch = Mathf.lerp(pose.TorsoPitch, Stance.TorsoPitch, toStanceF);
      pose.TorsoYaw = Mathf.lerp(pose.TorsoYaw, Stance.TorsoYaw, toStanceF);
      pose.TorsoRoll = Mathf.lerp(pose.TorsoRoll, 0, toStanceF);
      pose.HeadPitch = Mathf.lerp(pose.HeadPitch, Stance.HeadPitch, toStanceF);
      pose.HeadYaw = Mathf.lerp(pose.HeadYaw, Stance.HeadYaw, toStanceF);
      pose.HeadRoll = Mathf.lerp(pose.HeadRoll, 0, toStanceF);

      pose.HipsOffset.y = Math.max(pose.HipsOffset.y, 0.10 - R.RestHips.y);
      return pose;
    }

    const sit = Mathf.smoothStep(0, 1, Mathf.inverseLerp(0.22, 0.60, u));
    const rise = Mathf.smoothStep(0, 1, Mathf.inverseLerp(0.58, 1.00, u));

    // 仰向け(-88) → 上体を起こす(-40) → 立ち(0)。横への倒れ込みは増やさない（増やすと体がひねれて側転に見える）
    pose.LayAngle = -92 + 52 * sit + 40 * rise;
    pose.LaySide = -30 * (1 - rise);

    pose.HipsOffset.y = Mathf.lerp(this._downEndHipsY, Stance.HipsY, rise) + 0.08 * sit * (1 - rise);

    // 腰は rise で一気に寄せない。座っている間に少しずつ足元へ寄せると、股関節と足が近づいて膝が自然に立ってくる。
    const slide = Mathf.smoothStep(0, 1, Mathf.inverseLerp(0.28, 0.88, u));
    pose.HipsOffset.z = Mathf.lerp(this._downEndHipsZ, Stance.HipsZ, Math.max(slide, rise));

    // 起き上がるときの「腹筋」。rise で戻す
    pose.TorsoPitch = 3 * (1 - rise) + 26 * sit * (1 - rise);
    pose.TorsoRoll = 6 * (1 - rise);
    pose.HeadPitch = -9 * (1 - rise);
    pose.HeadYaw = 15 * (1 - rise);

    // 手を地面について押し上げる。「寝た姿勢 → 構え」を一気に補間すると、途中で腕がだらんと垂れて「気絶から起きた人形」に見える。
    // 腰の横に手を突いて押す形を一度挟み、そこから構えへ戻す。
    const pushLUpper = v3(0.42, -0.80, -0.42);
    const pushLFore = v3(0.10, -0.86, -0.50);

    const plant = Mathf.smoothStep(0, 1, Mathf.inverseLerp(0.10, 0.32, u));
    const leave = Mathf.smoothStep(0, 1, Mathf.inverseLerp(0.52, 0.84, u));

    const armLUpperPush = lerpV(this.DownArmLUpper, pushLUpper, plant);
    const armLForePush = lerpV(this.DownArmLFore, pushLFore, plant);
    const armRUpperPush = lerpV(this.DownArmRUpper, mirrorX(pushLUpper), plant);
    const armRForePush = lerpV(this.DownArmRFore, mirrorX(pushLFore), plant);

    // 腕の行き先は「構え」の腕（Idle の腕へ戻すと、立ち上がりきった瞬間に構えへ跳ねる）。
    pose.ArmLUpper = lerpV(armLUpperPush, Stance.ArmLUpper, leave);
    pose.ArmLFore = lerpV(armLForePush, Stance.ArmLFore, leave);
    pose.ArmRUpper = lerpV(armRUpperPush, Stance.ArmRUpper, leave);
    pose.ArmRFore = lerpV(armRForePush, Stance.ArmRFore, leave);

    pose.Grip = 0.18 * (1 - rise);

    // 途中で膝を畳む（脚が棒のまま回らないように）
    pose.LegTuck = Math.sin(Mathf.clamp01((u - 0.10) / 0.72) * Math.PI) * 0.95;
    pose.HipsOffset.y += 0.06 * pose.LegTuck; // 畳んだ分だけ腰を浮かせて足のめり込みを防ぐ

    // 上体を起こす間は足を前へ出す（真下に置いたままだと膝が限界まで畳まれ、すねが腿に刺さる）。出しすぎると「体育座り」に見えるので、rise が始まる前に戻す。
    const feetOut = Math.sin(Mathf.clamp01((u - 0.14) / 0.44) * Math.PI);
    pose.FootL.add(mul(v3(0, 0, 0.22), feetOut));
    pose.FootR.add(mul(v3(0, 0, 0.25), feetOut));

    // 立ち上がりきる直前、少し沈んでから伸びる（地面を踏む感触）
    const settle2 = Math.sin(Mathf.clamp01((u - 0.78) / 0.22) * Math.PI);
    // 手で床を押す山場。上体が起きる前に腕を突っ張る（押し上げている感じ）。
    const push = Math.sin(Mathf.clamp01((u - 0.30) / 0.28) * Math.PI);

    // 最後は構えの数値へ着地させる。状態が切り替わる瞬間に腰や上体が数センチ跳ぶのを消す。
    const toStance = Mathf.smoothStep(0, 1, Mathf.inverseLerp(0.62, 0.95, u));
    pose.HipsOffset.y = Mathf.lerp(pose.HipsOffset.y, Stance.HipsY, toStance);
    pose.HipsOffset.z = Mathf.lerp(pose.HipsOffset.z, Stance.HipsZ, toStance);
    pose.TorsoPitch = Mathf.lerp(pose.TorsoPitch, Stance.TorsoPitch, toStance);
    pose.TorsoYaw = Mathf.lerp(pose.TorsoYaw, Stance.TorsoYaw, toStance);
    pose.TorsoRoll = Mathf.lerp(pose.TorsoRoll, 0, toStance);
    pose.HeadPitch = Mathf.lerp(pose.HeadPitch, Stance.HeadPitch, toStance);
    pose.HeadYaw = Mathf.lerp(pose.HeadYaw, Stance.HeadYaw, toStance);
    pose.Grip = Mathf.lerp(pose.Grip, 0.95, toStance);

    // 沈み込みと踏ん張りは、着地した姿勢の上に乗せる（最後は 0 に戻る）
    pose.HipsOffset.y -= 0.045 * settle2;
    pose.HipsOffset.y += 0.018 * push;

    // 立ち上がった直後、足元が定まらず小さくよろける。最後は 0 に戻すので、構えへは継ぎ目なく繋がる。
    const wobble = Mathf.clamp01((u - 0.84) / 0.16);
    const wob = Math.sin(wobble * 15) * 3.2 * wobble * (1 - wobble) * 2;
    pose.TorsoRoll += wob;
    pose.HeadRoll += wob * 0.8;
    pose.HeadPitch += Math.sin(wobble * 19) * 2.0 * wobble * (1 - wobble) * 2;
    return pose;
  }

  // ---------------------------------------------------------------- 攻撃
  /** 3 段コンボの何段目か（0 = 右で打つ、1 = 左で打つ、2 = 強）。攻撃開始時に PlayerCombat が書く。姿勢の左右反転にだけ使う。 */
  ComboStep = 0;
  /** Combat が無いとき（プレビュー）に使う攻撃データ。 */
  AttackOverride: AttackData | null = null;

  /** 攻撃。振りかぶり → 打ち込み → 戻しの 3 段。 */
  poseAttack(): PoseValues {
    const pose = this.poseDefaults();
    const st = this._stateTime;
    // 攻撃データの発生 / 持続 / 硬直に合わせて、「振りかぶり → 打ち込み → 戻し」の 3 段で動かす。
    const attack = this.combat?.currentAttack ?? this.AttackOverride;
    // 蹴りは腕を振らず、脚だけで動く。別の組み立てに分ける。
    if (attack && attack.kind === AttackKind.Kick) return this.poseKick(attack);

    let startup = 0.05;
    let total = 0.30;
    let kind = AttackKind.Light;
    let power = 1;

    if (attack) {
      startup = Math.max(0.01, attack.startupSeconds);
      total = Math.max(startup + 0.02, attack.totalSeconds);
      kind = attack.kind;
      power = 1;
      if (kind === AttackKind.Heavy) power = 1.25;
      else if (kind === AttackKind.Break) power = 1.45;
    }

    // 弱攻撃の startup は 100ms。振りかぶりに 40ms 使うと打ち込みが 60ms（3.6 コマ）しか残らず、
    // 拳が 0.28m/コマで飛ぶ。命中までの時間は変えず、振りかぶりを削って打ち込みへ回す。
    const cockEnd = Math.max(0.005, Math.min(startup * 0.40, startup - 0.28));

    // 手が伸びきる時刻。既定では「当たり判定の瞬間＝腕が伸びきった瞬間」に揃える。溜めと伸びが短すぎると腕が瞬間移動して見えるので、最低 60ms は伸びに使う。
    const strikeEnd = Math.max(startup, cockEnd + 0.060);
    const recover = Math.max(0.02, total - strikeEnd);

    // c = 振りかぶり量（0 = 構え, 1 = 引き切った）、p = 打ち込み量（0 = 引き切った, 1 = 当たった）。
    // 2 つの量を別々に持つことで、戻しの最後にちゃんと構えへ帰る。
    let c: number;
    let p: number;

    // 打ち込みの速さ。ease-out（速く出て、伸び切る直前に減速）＝鞭のように振る。
    const strikeSpan = Math.max(0.001, strikeEnd - cockEnd);

    if (st < cockEnd) {
      const x = Mathf.clamp01(st / cockEnd);
      c = 1 - Math.pow(1 - x, 2);
      p = 0;
    } else if (st < strikeEnd) {
      c = 1;
      const x = Mathf.clamp01((st - cockEnd) / strikeSpan);
      // 打ち込みの当て方: 最初の 1 フレームで 6 割まで飛ばす ease-out だと、拳が 1 コマで 0.38m 動いて
      // 「ワープパンチ」に見える（実測 22.9 m/s）。3〜4 コマに分散させる。
      // smoothStep だけだと中央の 1 コマで全距離の 48% が動き、拳が 1 コマ 0.21m 飛ぶ（実測）。
      // 命中時刻（strikeEnd）はそのままで、速度を直線寄りに均す。
      p = x;
    } else {
      // 戻りは振りかぶり（cock）を経由せず、打ち込み（punch）から直接構えへ帰る。
      const u = Mathf.clamp01((st - strikeEnd) / recover);
      c = 0;
      p = 1 - Mathf.smoothStep(0.15, 1, u);
    }

    // 上体は腕より 12ms 先行させる。体が先に回ってから腕が出ると、「腕だけ振っている」ではなく体重が乗った打撃に見える。
    let pBody: number;
    if (st < cockEnd) {
      pBody = 0;
    } else if (st < strikeEnd) {
      const x = Mathf.clamp01((st - cockEnd + 0.012) / strikeSpan);
      pBody = x;
    } else {
      const u = Mathf.clamp01((st - strikeEnd) / recover);
      pBody = 1 - Mathf.smoothStep(0.15, 1, u);
    }

    // 伸び切ったあと、拳と胸がわずかに行き過ぎてから戻る（follow-through）。打ち終わりで「その場で止まった」感じを消す。
    let followThrough = 0;
    if (st >= strikeEnd) {
      const fu = Mathf.clamp01((st - strikeEnd) / Math.max(0.06, recover * 0.55));
      followThrough = Math.sin(fu * Math.PI);
    }

    // 攻撃の種類で「振りかぶり」と「打ち込み」の形を変える。どれも 構え → 振りかぶり(c) → 打ち込み(p) → 構え の同じ骨組みを使う。
    let cockUpper: THREE.Vector3, cockFore: THREE.Vector3, punchUpper: THREE.Vector3, punchFore: THREE.Vector3;
    let yawCock: number, yawPunch: number, pitchCock: number, pitchPunch: number;
    let lungeDistance: number;
    let rollPunch: number; // 伸び切ったときの手首のひねり（0 = 掌が下・拳頭が前）
    let shoulderYaw: number; // 打つ腕の肩を前へ送る胸郭の回旋
    let shoulderPitch: number; // 打つ腕の肩を押し込む胸郭の前傾

    // 左腕（引き手）。胸の前で守るが、手は顔まで上げない（上げると「降参」に見える）。
    const cockUpperL = v3(0.34, -0.90, 0.06);
    const cockForeL = v3(-0.02, -0.55, 0.78);
    const punchUpperL = v3(0.30, -0.86, 0.22);
    const punchForeL = v3(-0.04, -0.35, 0.92);

    switch (kind) {
      case AttackKind.Heavy:
        // 体重を乗せたフック。肩を回して横から体の前を横切るように振り抜く。
        cockUpper = v3(0.68, -0.52, -0.24); cockFore = v3(0.28, 0.20, 0.94);
        punchUpper = v3(-0.28, 0.06, 0.95); punchFore = v3(-0.52, 0.04, 0.85);
        yawCock = 36; yawPunch = -30; pitchCock = -4; pitchPunch = 12;
        lungeDistance = 0.13; rollPunch = -24; shoulderYaw = 7; shoulderPitch = 4;
        break;
      case AttackKind.Break:
        // 低い重心から体ごと前へ押し込む重い掌底。
        cockUpper = v3(0.24, -0.84, -0.34); cockFore = v3(0.06, 0.30, 0.95);
        punchUpper = v3(0.12, 0.14, 0.98); punchFore = v3(0.06, 0.12, 0.99);
        yawCock = 20; yawPunch = -18; pitchCock = -5; pitchPunch = 16;
        lungeDistance = 0.11; rollPunch = -12; shoulderYaw = 4; shoulderPitch = 7;
        break;
      default:
        // キレのあるストレート。脇を締めて引き、真っ直ぐ打ち抜く。
        cockUpper = v3(0.26, -0.88, -0.28); cockFore = v3(0.04, -0.12, 0.99);
        punchUpper = v3(0.14, 0.06, 0.99); punchFore = v3(0.02, 0.02, 1.00);
        yawCock = 30; yawPunch = -26; pitchCock = -2; pitchPunch = 7;
        lungeDistance = 0.085; rollPunch = -3; shoulderYaw = 9; shoulderPitch = 4;
        break;
    }

    // 相手が近いのに腕を伸ばし切ると、拳が体にめり込んで見える。間合いに合わせて拳の止まる位置を手前へ寄せる（当たり判定は変えない）。
    const aim = this.combat?.aimDistance ?? 0;
    if (aim > 0.01) {
      // 0.45m で最も短く、1.00m 以上で伸び切る
      const s = Mathf.clamp01((aim - 0.45) / 0.55);
      const k = Mathf.lerp(0.80, 1, s);
      punchUpper = v3(punchUpper.x * k, punchUpper.y, punchUpper.z * k);
      punchFore = v3(punchFore.x * k, punchFore.y, punchFore.z * k);
    }

    // 右腕。基準は構え（アイドルと同じ姿勢）。腕を下ろした姿勢から補間すると、攻撃の 1 フレーム目で拳が下りて足がそろい、腰が浮く「姿勢の飛び」が出る。
    pose.ArmRUpper = lerpV(lerpV(Stance.ArmRUpper, cockUpper, c), punchUpper, p);
    pose.ArmRFore = lerpV(lerpV(Stance.ArmRFore, cockFore, c), punchFore, p);

    // 左腕: 崩しは両手、それ以外は顔の前の構えを保つ。突きで左のガード手まで下ろすと「両手を広げた」画になるので、構えから 1 割前後しか動かさない。
    const leftAmount = Math.max(c * 0.16, p * 0.10);
    const leftUpper = lerpV(lerpV(Stance.ArmLUpper, cockUpperL, c), punchUpperL, p);
    const leftFore = lerpV(lerpV(Stance.ArmLFore, cockForeL, c), punchForeL, p);
    pose.ArmLUpper = lerpV(Stance.ArmLUpper, leftUpper, leftAmount);
    pose.ArmLFore = lerpV(Stance.ArmLFore, leftFore, leftAmount);

    // 打っていない側の手を「肩の横」へ引く。構えのままだと拳が胸の 27cm 前・肩の高さに残り、真横から見ると「両腕が前に出ている」画になる。
    // このリグは肩 1.15m・腕 0.50m なので、肘を下げたまま拳を顎まで上げると 1.12m が上限。高さでは離せないので、前ではなく「外・わずかに後ろ」へ逃がす。
    const tuckUpperL = v3(0.32, -0.86, -0.06);
    const tuckForeL = v3(0.12, 0.42, 0.88);
    const tuck = Math.max(c * 0.70, p * 1.00);
    pose.ArmLUpper = lerpV(pose.ArmLUpper, tuckUpperL, tuck);
    pose.ArmLFore = lerpV(pose.ArmLFore, tuckForeL, tuck);

    // 手首のひねりも構えから続ける（0 に戻すと毎回拳がくるっと反転する）。伸び切る瞬間は「ナックルが前に出る」向きへ返す。
    pose.HandRollL = Stance.HandRollL;
    pose.HandRollR = Mathf.lerp(Stance.HandRollR, rollPunch - followThrough * 3, p);

    // 当たる瞬間は握り切る。握りが緩いと指が伸びて「手を押し出す」形に見える。
    pose.Grip = 0.92 + 0.06 * p;

    // 3 段コンボの 2 段目は左で打つ。右腕で組んだ姿勢を X 反転して左腕へ移し、引き手と入れ替える（左右で同じ形のパンチになる）。
    const leftPunch = this.ComboStep === 1;
    if (leftPunch) {
      const punchU = pose.ArmRUpper, punchF = pose.ArmRFore, guardU = pose.ArmLUpper, guardF = pose.ArmLFore;
      pose.ArmLUpper = mirrorX(punchU);
      pose.ArmLFore = mirrorX(punchF);
      pose.ArmRUpper = mirrorX(guardU);
      pose.ArmRFore = mirrorX(guardF);
      pose.HandRollL = Mathf.lerp(Stance.HandRollL, -rollPunch + followThrough * 3, p);
      pose.HandRollR = Stance.HandRollR;
    }

    // 腰の捻りと体重移動。振りかぶりは構えの半身から捻り込み、打ち込みの到達角度は絶対角を保つ。
    // 伸び切る瞬間だけ胸郭を shoulderYaw / shoulderPitch ぶん余計に回し、打つ腕の肩が前へ出ているように見せる。
    // 振りかぶりは構えの半身から、移植元で調整した到達角度（AttackBaseYaw + 振りかぶり量）へ寄せる。
    const cockYaw = Mathf.lerp(Stance.TorsoYaw, Stance.AttackBaseYaw + yawCock * power, c);
    pose.TorsoYaw = Mathf.lerp(cockYaw, yawPunch * power - shoulderYaw, pBody) - followThrough * shoulderYaw * 0.30;
    const cockPitch = Stance.TorsoPitch + pitchCock * c;
    pose.TorsoPitch = Mathf.lerp(cockPitch, pitchPunch + shoulderPitch, pBody) + followThrough * shoulderPitch * 0.35;
    // 肩を送った分だけ胸も回るので、顔はその分だけ戻して相手を見続ける。胸を押し込んだ分だけ顔が落ちるので、その分も戻す。
    pose.HeadYaw = Mathf.lerp(Stance.HeadYaw + c * 4, -4 + shoulderYaw, p);
    pose.HeadPitch = Mathf.lerp(Stance.HeadPitch, pitchPunch * 0.35 - shoulderPitch * 0.35, p);

    // 左で打つときは体の向きも左右反転させる（右で打つ形のまま左腕だけ動かすと「ねじ切れた」画になる）。
    if (leftPunch) {
      pose.TorsoYaw = -pose.TorsoYaw;
      pose.HeadYaw = -pose.HeadYaw;
    }

    // 踏み込み（足は構えの位置に固定したまま、腰だけ前へ出る）
    pose.FootL.add(Stance.FootL);
    pose.FootR.add(Stance.FootR);

    // 体重が後ろ足に残らないよう、打ち込みに合わせてかかとを上げる（つま先を床に残す処理は脚の IK のあと RaiseHeel で行う）。
    pose.FootPitchR = 44 * p * power;

    // 前足に体重を乗せる。足は床に固定したまま腰だけ前へ送るので滑らない。伸び切ったあとは拳に引かれて少しだけ行き過ぎてから戻る。
    pose.HipsOffset.z = Stance.HipsZ + Mathf.lerp(-0.012 * c, lungeDistance * power, pBody) + 0.016 * pBody * power + followThrough * 0.008;

    // 前足が体重を受ける分だけ腰を沈める（前膝が伸びきって見えないように）。打ち終わりに少しだけ深く沈んでから戻る＝前足で踏ん張った感触。
    pose.HipsOffset.y = Stance.HipsY - 0.050 * pBody - 0.022 * pBody * power - followThrough * 0.006;
    return pose;
  }

  /**
   * キック。右足を膝から前へ蹴り上げ、足で当てる。振りかぶり（腰の高さへ引き上げ）→ 蹴り出し → 戻しの 3 段。
   * 軸足（左）は構えに固定し、腰を少し後ろへ残して上体でバランスを取る。
   */
  poseKick(attack: AttackData): PoseValues {
    const pose = this.poseDefaults();
    const st = this._stateTime;
    const startup = Math.max(0.01, attack.startupSeconds);
    const total = Math.max(startup + 0.02, attack.totalSeconds);
    // 引き上げに発生時間の 6 割を使い、殘りで蹴り出す（引き上げが速すぎると膝が飛んで見える）。
    const cockEnd = Math.max(0.02, startup * 0.60);
    const strikeEnd = Math.max(startup, cockEnd + 0.05);
    const recover = Math.max(0.02, total - strikeEnd);

    let c: number; // 膝の引き上げ（0 = 構え, 1 = 膝を腰の高さへ）
    let p: number; // 蹴り出し（0 = 膝を抱えたまま, 1 = 足を前へ伸ばし切る）
    const strikeSpan = Math.max(0.001, strikeEnd - cockEnd);
    if (st < cockEnd) {
      c = Mathf.smoothStep(0, 1, Mathf.clamp01(st / cockEnd));
      p = 0;
    } else if (st < strikeEnd) {
      c = 1;
      p = Mathf.clamp01((st - cockEnd) / strikeSpan);
    } else {
      const u = Mathf.clamp01((st - strikeEnd) / recover);
      c = 1 - Mathf.smoothStep(0.2, 1, u);
      p = 1 - Mathf.smoothStep(0, 0.7, u);
    }

    // 軸足（左）は構えのまま。蹴り足（右）は膝を前へ上げ、打撃で前へ伸ばす。
    pose.FootL.add(Stance.FootL);
    pose.FootR.add(Stance.FootR);
    pose.FootR.add(v3(0.02 * c, 0.40 * c * (1 - 0.18 * p) + 0.05 * p, -0.10 * c + 0.78 * p));
    // 足首は伸ばす（つま先を下へ）。
    pose.FootPitchR = 26 * c + 30 * p;

    // 軸足の膝を曲げるため腰を沈め、蹴り足と反対へ少し残す。
    pose.HipsOffset.y = Stance.HipsY - 0.025 * Math.max(c, p);
    pose.HipsOffset.z = Stance.HipsZ - 0.025 * p;
    pose.HipsOffset.x = -0.015 * c;

    // 上体は蹴りと反対へ開いてバランスを取る。顔は相手へ残す。
    pose.TorsoPitch = Stance.TorsoPitch + 2 * c - 3 * p;
    pose.TorsoYaw = Stance.TorsoYaw + 6 * c + 14 * p;
    pose.HeadYaw = Stance.HeadYaw - 6 * p;
    pose.HeadPitch = Stance.HeadPitch + 2 * p;

    // 腕は構えを基本に、左腕を前へ出してバランスを取る（右腕は引いて蹴りの反動を受ける）。
    const swing = Math.max(c, p);
    pose.ArmLUpper = lerpV(Stance.ArmLUpper, v3(0.22, -0.50, 0.62), swing * 0.70);
    pose.ArmLFore = lerpV(Stance.ArmLFore, v3(0.02, 0.55, 0.62), swing * 0.70);
    pose.ArmRUpper = lerpV(Stance.ArmRUpper, v3(-0.34, -0.62, 0.30), swing * 0.60);
    pose.ArmRFore = lerpV(Stance.ArmRFore, v3(-0.06, 0.45, 0.55), swing * 0.60);
    pose.Grip = 0.85;
    return pose;
  }

  /** 歩行の位相から「足が着いた瞬間」を拾う。左足は u = 0.5 → 0 で接地、右足は u = 0 → 0.5 の切り替わりで接地する。 */
  private detectFootstep(u: number): void {
    const last = this._lastWalkU;
    this._lastWalkU = u;
    if (last < 0 || this._planarSpeed < 0.2) return;
    if (u < last) this.footstep.emit(0); // 1 周して戻った＝左足の接地
    else if (last < 0.5 && u >= 0.5) this.footstep.emit(1); // 右足の接地
  }

  // ---------------------------------------------------------------- 倒れの着地
  /**
   * 倒れきったあとの浅い息の入り（0→1）。
   * 呼吸は rise 0.97 の瞬間から始まるので、そのまま足すと腰・足・手が 1 コマで 1.1cm 跳ねる（実測）。
   * 0.22 秒かけて振れ幅を上げる。
   */
  private downBreathIn(): number {
    const start = 0.97 * Math.max(0.05, this._downFallSeconds);
    return Mathf.smoothStep(0, 1, Mathf.inverseLerp(start, start + 0.22, this._stateTime));
  }

  /**
   * 床に着いてからの秒数を返す。まだ着いていなければ負。
   * 吹き飛ばされたときは実際の着地（滞空の終わり）、その場で崩れるときは倒れきる時刻。
   * 倒れる姿勢は秒数で組み、着地の衝撃（跳ね返り・腕の投げ出し・頭の揺れ）はここから足す。
   */
  downSinceLanding(): number {
    let landAt: number;
    if (this._downLaunched) {
      if (this._downLandedAt < 0 && this._stateTime > 0.05 && (!this.motor || !this.motor.isAirborne)) this._downLandedAt = this._stateTime;
      landAt = this._downLandedAt;
    } else {
      // 着地は倒れの 0.50 の時点（0.95 秒なら 0.475 秒）。
      landAt = this._downFallSeconds * 0.50;
    }
    if (landAt < 0) return -1;

    const since = this._stateTime - landAt;
    if (since >= 0 && !this._downLandRaised && this.deltaTime > 0) {
      this._downLandRaised = true;
      this.bodyLanded.emit(this._downLaunched ? 1 : 0.7);
    }
    return since;
  }

  // ---------------------------------------------------------------- 姿勢をリグへ流し込む
  /** 組み立てた姿勢をリグへ流し込む（IK・倒れ・指・かかと）。 */
  private applyPoseToRig(pose: PoseValues, blendDt: number): void {
    const R = this.rig;
    const M = this.model;
    const grapple = this.grapple;
    const pole = add(add(M.position, mul(M.forward, 2)), mul(Vec.up(), 0.55));

    // 倒れる途中の足。IK は「倒す前」の座標で解き、そのあと LayBody で体ごと倒れるので、狙った床の位置に足を置くには倒れるぶんを打ち消す。
    // さらに倒れきる直前で、足を「脚を伸ばした先」へ滑らせる（膝の二つ折り防止）。
    if (pose.LayAngle < -1) {
      const hipsLocal = add(R.RestHips, pose.HipsOffset);
      const follow = Mathf.smoothStep(0, 1, Mathf.inverseLerp(-70, -88, pose.LayAngle));
      const fallAxis = rotate(angleAxis(pose.LaySide, Vec.up()), Vec.right());
      const fallRotation = angleAxis(pose.LayAngle, fallAxis);

      // 背中が着くとき、かかとが開いて滑る。片膝は少し深めに曲げたままにする。
      // 生きているあいだは左膝を立てたまま（起き上がるときに踏ん張れる）。死んだら、立てた膝の力が抜けて
      // 外へ滑り落ち、脚が伸びる（二次モーション）。頭側へ引き寄せていた 10.5cm を戻し、左外（−X）へ落とす。
      // 戻しきると脚がまっすぐ伸びる位置（−2.3cm）。それ以上引き戻すと脚が届かず、膝が止まった後で
      // 足首だけが浮いてくる（実測 +1.2cm）ので、伸びきる位置で止める。
      const limp = this._deathRelax;
      const footL = v3(-0.035 - 0.045 * limp, -0.025, -0.070 + 0.047 * limp);
      const extendedL = add(add(hipsLocal, rotate(fallRotation, sub(R.RestFootL, R.RestHips))), footL);
      // 右脚は伸ばしたまま床に残す（両膝が上がると「体育座り」を寝かせた形に見える）。
      const extendedR = add(add(hipsLocal, rotate(fallRotation, sub(R.RestFootR, R.RestHips))), v3(0.020, -0.025, 0));
      pose.FootL = lerpV(pose.FootL, extendedL, follow);
      pose.FootR = lerpV(pose.FootR, extendedR, follow);

      // 倒れきる直前（LayAngle −80〜−90°）は体がまだ数度傾いているので、脚を体の向きへ伸ばすと足首が床の下へ潜る。
      // 実測: 着地の 4 コマで足首が 0.026（立っているとき 0.132）まで沈み、そのあと 10cm 跳ね戻っていた。
      // 手と同じく、足首も床（立ち姿勢の足首の高さ）より下げない。
      // 靴底のぶん 1.5mm の余裕を持たせる（右足首が 0.2mm だけ潜っていた）。
      const floorAnkleY = R.RestFootL.y + 0.0015;
      pose.FootL.y = Math.max(pose.FootL.y, floorAnkleY);
      pose.FootR.y = Math.max(pose.FootR.y, floorAnkleY);

      // IK は「倒す前」の姿勢で解き、そのあと LayBody で体ごと倒れる。狙った床の位置に足を着けるには、倒れるぶんを打ち消しておく。
      const undo = qInv(fallRotation);
      pose.FootL = add(hipsLocal, rotate(undo, sub(pose.FootL, hipsLocal)));
      pose.FootR = add(hipsLocal, rotate(undo, sub(pose.FootR, hipsLocal)));
    }

    // 押された瞬間に足が残り、片足で体勢を立て直し始める。ここで足先を動かすと、この後の IK が脚の形を合わせてくれるので、
    // 「滑っている」ではなく「踏ん張って持ちこたえている」に見える。
    if (grapple && !grapple.isHandingOff && grapple.pushPulse > 0 && this._state === AnimState.Grabbed) {
      const p = Mathf.clamp01(grapple.pushPulse);
      const t = 1 - p; // 0 → 1（押され始め → 終わり）
      const beat = t * Math.PI * 2;
      const stepL = Math.max(0, Math.sin(beat)); // 左足の踏み直し
      const stepR = Math.max(0, -Math.sin(beat)); // 右足の踏み直し
      const drag = Math.sin(Math.PI * t); // 押されて足が残る量

      // 向きを変えても、足は実際に押された向きと逆へ一瞬残る。
      const localPush = mul(Vec.forward(), grapple.kind === GrappleKind.Back ? -1 : 1);
      pose.FootL.add(v3(0.02, 0.08 * stepL, 0)).add(mul(localPush, 0.08 * stepL - 0.13 * drag));
      pose.FootR.add(v3(-0.02, 0.08 * stepR, 0)).add(mul(localPush, 0.08 * stepR - 0.13 * drag));

      // 踏み直す足はつま先立ちになる（かかとが浮く）
      pose.FootPitchL = Math.max(pose.FootPitchL, 18 * stepL);
      pose.FootPitchR = Math.max(pose.FootPitchR, 18 * stepR);
      // 押されて腰が落ちる
      pose.HipsOffset.y -= 0.025 * drag;
    }

    // 踏み込みで root が前へ出た分、足を後ろへ残す（足が床を滑らない）。踏み込みが終わると 0 に戻るので、戻る分だけ足が体の下へ寄る。
    // ただし戻しはモーターの速度（0.22 秒）のままだと、攻撃の終わりに足が 1 コマ 0.054m 前へ滑った（実測）。
    // 前へ出るのはそのまま追従し、戻るときだけ 0.8m/s で床を擦って寄せる。
    if (this.motor) {
      const target = this.motor.lungeTravel;
      this._lungeComp = target > this._lungeComp
        ? target
        : Mathf.moveTowards(this._lungeComp, target, this.deltaTime * 0.8);
      if (this._lungeComp > 0.0005) {
        const back = M.inverseTransformDirection(this.motor.forward);
        back.y = 0;
        pose.FootL.sub(mul(back, this._lungeComp));
        pose.FootR.sub(mul(back, this._lungeComp));
      }
    }

    // 腕の狙いを体幹に追従させるための、このフレームの体幹角度。ArmDirection が「肩の面」を基準に腕の向きを作るのに使う。
    this._armFollowYaw = pose.TorsoYaw;
    this._armFollowPitch = pose.TorsoPitch;
    this._armFollowRoll = pose.TorsoRoll;

    // 腰のずれはキャラクター基準（ワールドのまま足すと、体が回ったときに「後ろへ押される」が横や前へずれる）。
    R.offsetHips(M.transformDirection(pose.HipsOffset));
    R.bendTorso(pose.TorsoPitch, pose.TorsoRoll, pose.TorsoYaw);
    this.applyFaceFlick(pose);
    // 首のひねりは ±80° まで（可動域）。実測 mount #186/#286 で −101°/−109° まで振れており、
    // 「首が折れている」画になっていた。振り先（カメラ側）は残したまま上限だけ丸める。
    R.turnHead(pose.HeadPitch, Mathf.clamp(pose.HeadYaw, -80, 80), pose.HeadRoll);
    // 姿勢を組んだ後の頭の位置。次のフレームで「敵の顔を見る」角度を測るのに使う。
    this._posedHeadPosition = R.Head!.position;
    this._hasPosedHead = true;

    R.setArm(true, normalized(this.armDirection(true, pose.ArmLUpper)), normalized(this.armDirection(true, pose.ArmLFore)), pose.HandRollL);
    R.setArm(false, normalized(this.armDirection(false, pose.ArmRUpper)), normalized(this.armDirection(false, pose.ArmRFore)), pose.HandRollR);

    this.DebugArmLUpper = normalized(this.armDirection(true, pose.ArmLUpper));
    this.DebugArmLFore = normalized(this.armDirection(true, pose.ArmLFore));
    this.DebugArmRUpper = normalized(this.armDirection(false, pose.ArmRUpper));
    this.DebugArmRFore = normalized(this.armDirection(false, pose.ArmRFore));
    this.DebugTorsoPitch = pose.TorsoPitch;
    this.DebugFootPitchL = pose.FootPitchL;
    this.DebugFootPitchR = pose.FootPitchR;
    this.DebugHeadPitch = pose.HeadPitch;
    this.DebugTorsoYaw = pose.TorsoYaw;
    this.DebugHeadYaw = pose.HeadYaw;

    // 指を握る。開いたままだと攻撃が「手を差し出す」に見える。曲がる向きは左右で鏡像なので、リグ側が左右別々の軸を使う。
    R.curlFingers(true, pose.Grip);
    R.curlFingers(false, pose.Grip);

    // 足を動かす必要が無いときは IK を掛けない（無駄な計算と微妙な揺れを避ける）。
    const hipMove = Math.abs(pose.HipsOffset.x) + Math.abs(pose.HipsOffset.y) + Math.abs(pose.HipsOffset.z);
    const needLegSolve = hipMove > 0.02
      || sub(pose.FootL, R.RestFootL).lengthSq() > 0.0004
      || sub(pose.FootR, R.RestFootR).lengthSq() > 0.0004;

    // うつ伏せは膝の向き（ポール）を下へ回す。立ち姿勢のまま「前＋上」で解くと、体を伏せたときに膝が逆向き（過伸展）に折れる。
    const inDown = this._state === AnimState.Down || this._state === AnimState.GetUp;
    let poleNow = pole;
    if (this._downForward && inDown && pose.LayAngle > 1) {
      const t = Mathf.clamp01(pose.LayAngle / 92);
      // 下げすぎると、崩れ〜着地の途中で膝が床を突き抜ける（実測 -0.055）。
      // 下向きのポールだと膝立ちで膝が床を割る（実測 -0.045）。前寄りにして膝を前に逃がす。
      const pronePole = add(sub(M.position, mul(Vec.up(), 0.2)), mul(M.forward, 2.0));
      poleNow = lerpV(pole, pronePole, t);
    }

    if (needLegSolve) {
      // 足を狙った位置へ置く（接地）。このとき脚の形は IK が決めるので、しゃがみ姿勢を上書きしない（上書きすると足が地面から外れる）。
      R.solveLeg(true, M.transformPoint(pose.FootL), poleNow);
      R.solveLeg(false, M.transformPoint(pose.FootR), poleNow);
    } else if (pose.LegTuck > 0.001) {
      // 倒れるときは脚を伸ばす（曲がったまま倒れると体育座りになる）
      R.blendLegsToCrouch(pose.LegTuck);
    }
    // 仰向けの倒れで脚を「まっすぐ」に戻さない。構えの曲げを戻すと脚が伸びて腰が数 cm 浮き、
    // 倒れる前の「踏ん張り・溜め」に見える（実測 0.08 秒で +3.9cm）。脚は構えのまま体と一緒に倒す。

    // 倒れるのは最後。立った姿勢を丸ごと倒すので、IK の結果も一緒に倒れる。
    if (Math.abs(pose.LayAngle) > 0.01) R.layBody(pose.LayAngle, pose.LaySide);

    // うつ伏せ（前へ崩れる）だけは、体を回した後に脚を解き直す。LayBody は脚の IK より後に来るので、解いた脚ごと回すと脚が宙を向く。
    // うつ伏せ系は GetUp も含めて、体を回した後で必ず解き直す。LayAngle で切り替えると、
    // 起き上がりの途中で解き方が変わって足が跳ぶ（実測 0.69m）。
    if (this._downForward && inDown && needLegSolve && pose.LayAngle > 1) {
      // 左右とも、膝を体の外側へ折る。下向きポールのまま脚を畳むと膝が床へ埋没する（実測 y -0.178）。
      // 横へ折れれば膝は床に乗ったまま脛が畳まれる。左脚だけ下向きポールのままだと、膝が床を割るのを
      // 避けるために下の膝保護（_kneeLiftL）が足首を 4.6cm 吊り上げ、左足だけ宙に浮いていた（実測）。
      const bt = Mathf.clamp01(pose.LayAngle / 92);
      const worldRight = normalized(cross(Vec.up(), M.forward));
      const poleL = lerpV(poleNow, add(add(add(M.position, mul(worldRight, -0.5)), mul(M.forward, 2.0)), mul(Vec.up(), -0.15)), bt);
      const poleR = lerpV(poleNow, add(add(add(M.position, mul(worldRight, 0.5)), mul(M.forward, 2.0)), mul(Vec.up(), -0.15)), bt);
      R.solveLeg(true, M.transformPoint(pose.FootL), poleL);
      R.solveLeg(false, M.transformPoint(pose.FootR), poleR);

      // それでも膝が床を割るときは、足首の目標をその分だけ上げて解き直す（膝を床の上へ戻す）。
      // 脚を後ろへ伸ばす方法は足首の向きが変わって爪先が床下 24cm まで刺さったので採らない。
      // 膝が床を割ったら足首を上げて解き直す。上げ幅は前フレームから少しずつ動かし、
      // しきい値をまたぐ瞬間に足が跳ばないようにする（実測: 即時クランプだと 0.22m/コマ跳んだ）。
      const kneeFloor = 0.035;
      const tmpKnee = new THREE.Vector3();
      const kneeY = (side: boolean) => (side ? R.LLowerLeg! : R.RLowerLeg!).node.getWorldPosition(tmpKnee).y;
      const applyLift = (side: boolean, lift: number) => {
        if (lift <= 0.0005) return;
        const foot = side ? pose.FootL : pose.FootR;
        const lifted = add(foot, v3(0, lift, 0));
        if (side) pose.FootL = lifted; else pose.FootR = lifted;
        R.solveLeg(side, M.transformPoint(lifted), side ? poleL : poleR);
      };
      // 起き上がりの押し上げは腰が 1 フレームで数 cm 上がる。レート制限 0.006 のままだと膝の潜りに追いつかず、
      // 2 フレームだけ右膝が −2.3cm まで床を割った（実測）。起き上がり中は追従を速め、
      // 潜った分を同じフレームの足首目標へ足してから解き直す（前フレームの持ち越しだと 1 フレーム遅れる）。
      const rate = this._state === AnimState.GetUp ? 0.02 : 0.006;
      const targetL = Math.min(0.12, this._kneeLiftL + Math.max(0, kneeFloor - kneeY(true)));
      const targetR = Math.min(0.12, this._kneeLiftR + Math.max(0, kneeFloor - kneeY(false)));
      this._kneeLiftL = Mathf.moveTowards(this._kneeLiftL, targetL, rate);
      this._kneeLiftR = Mathf.moveTowards(this._kneeLiftR, targetR, rate);
      applyLift(true, this._kneeLiftL);
      applyLift(false, this._kneeLiftR);
    }

    // うつ伏せ系の腕は、体を回した後に**世界の向き**で置き直す。回す前に「上」で組むと、体が起きるにつれて腕が上を向き、バンザイで起き上がる。
    // 手は地面（−Y）へ、肘は外へ。起き上がりの後半で構えの腕へ戻す。
    if (this._downForward && inDown) this.placeProneArms(pose);

    // The supine pose normally points toward the opposite end of the lane.
    // Mirror its facing around the feet without turning the gameplay root mid-roll.
    if (this._groundRolled && inDown) {
      const turn = this._state === AnimState.GetUp
        ? Mathf.smoothStep(0, 1, Mathf.inverseLerp(0.55, 0.98, this._stateTime / this._stateDuration)) : 0;
      const facing = angleAxis(180 * (1 - turn), Vec.up());
      const origin = M.position;
      R.Hips!.position = add(origin, rotate(facing, sub(R.Hips!.position, origin)));
      R.Hips!.rotation = qMul(facing, R.Hips!.rotation);
    }

    // 馬乗りされて起き上がれない間の反応（守りの腕・頭の反動・膝の曲げ）と、うつ伏せからのロール。
    if (this._state === AnimState.Down) {
      const rawMount = this.mount();
      if (rawMount) {
        const rolling = rawMount.stage === MountBeat.Roll;
        // ロールが終わった瞬間は反応姿势ごと入れ替わる。前フレームの姿勢から 0.18 秒で寄せる。
        if (this._wasMountRoll && !rolling) {
          this.rig.snapshotPose();
          this._blend = 0;
          this._blendSeconds = 0.18;
          this._downEntryBlend = false;
        }
        this._wasMountRoll = rolling;
        this._mountGuardBlend = Mathf.moveTowards(this._mountGuardBlend, rawMount.fear, blendDt / 0.18);
        const mount = { ...rawMount, fear: this._mountGuardBlend };
        applyGroundMountReaction({ rig: R, time: this.time, groundY: this.body.position.y }, mount);
      } else {
        this._mountGuardBlend = 0;
        this._wasMountRoll = false;
      }
    } else {
      this._mountGuardBlend = 0;
      this._wasMountRoll = false;
    }
    // 倒れている間は手を床より下へ行かせない（寝かせた後の実際の高さで見る）。
    // GetUp も含める。外すと手をついて押し上げる場面で手が床下 22cm まで沈む（実測）。
    if (inDown) {
      this.keepHandAboveFloor(true);
      this.keepHandAboveFloor(false);
      this.keepHandOffFace(true);
      this.keepHandOffFace(false);
      this.keepElbowAboveFloor(true);
      this.keepElbowAboveFloor(false);
      this.keepHandAboveFloor(true);
      this.keepHandAboveFloor(false);
      this.keepKneeAboveFloor(true);
      this.keepKneeAboveFloor(false);
    }

    // 状態が切り替わった直後は、切り替え前の姿勢から寄せる（カクつき防止）
    if (this._blend < 1) {
      this._blend = Math.min(1, this._blend + blendDt / Math.max(0.01, this._blendSeconds));
      // 攻撃・掴みの入りは直線で寄せる。smoothStep は中央の 1 コマで全体の 1.5 倍の速度になり、
      // Idle（腕を下ろした姿）から構えへ上がる距離が大きい攻撃では指先が 1 コマ 0.21m 飛んだ（実測）。
      // 倒れも直線で寄せる。smoothStep は中央で 1.5 倍になり、掴まれた姿勢から倒れへ入る
      // 0.10 秒の間に接地した足が 1 コマ 8cm 滑った（実測）。
      const t = this._state === AnimState.Attack || this._state === AnimState.Grabbed || this._state === AnimState.Down
        ? this._blend
        : Mathf.smoothStep(0, 1, this._blend);
      // ダウンはブレンドしない。ブレンドは IK で床に置いた後に骨を回すので、脚ごと足首が
      // 床へ潜る（実測: 1 コマ目に足首が 0.1318→0.1117 へ 2cm 沈み、0.1 秒かけて戻った）。
      // また腰の位置を寄せると、弧から外れて 0.12 秒で 1.8mm 上がった。
      // 倒れ始めの姿勢は idle とほぼ同じ高さなので、ブレンドを外しても見た目は飛ばない。
      // 倒れの間（入りのブレンド）だけ外す。馬乗りの段境界など、倒れた後の姿勢替えは
      // 従来どおり寄せる（ここまで外すと腕が 1 コマ 0.77m 飛んだ）。
      const fallingIn = this._state === AnimState.Down && this._downEntryBlend;
      if (!fallingIn) R.blendFromSnapshot(t);
    }

    // かかと上げは最後。つま先を床に残したまま足首を回す（IK の解き直しを含む）。
    if (pose.FootPitchL > 0.01) R.raiseHeel(true, pose.FootPitchL, pole);
    if (pose.FootPitchR > 0.01) R.raiseHeel(false, pose.FootPitchR, pole);
    // うつ伏せではつま先を伸ばす（足の甲を床へ向ける）。伸ばさないと足が脛に垂直なままで
    // つま先が床へ突き刺さる。raiseHeel だと脚 IK を解き直して膝が浮くので、足首だけ回す。
    // 起き上がり（GetUp）では足を畳んで床を押す必要があるので適用しない。倒れて伏せている間だけ。
    // つま先を寝かせるのは着地してから。倒れている途中で掛けると、しゃがみ〜膝立ちの間ずっと
    // 爪先立ち（かかとが浮いた状態）になり、崩れる画に見えない（実機確認 2026-12-04）。
    const downRise = this._stateTime / Math.max(0.05, this._downFallSeconds);
    // 伏せている間と、起き上がりの前半（体がまだ伏せている間）は足の甲を床へ寝かす。
    // GetUp で切ると、起き上がりの最初に爪先が床下 7cm へ刺さる（実測）。
    let toeTarget = 0;
    if (this._downForward && inDown && pose.LayAngle > 1) {
      toeTarget = this._state === AnimState.Down
        ? Mathf.clamp01((downRise - 0.22) / 0.30)
        : Mathf.clamp01(pose.LayAngle / 40);
    }
    // 時間で平滑化する。直接 LayAngle に追随すると起き上がりの切り替わりで足先が跳ね上がる。
    this._proneToeBlend = Mathf.moveTowards(this._proneToeBlend, toeTarget, this.deltaTime * 2.5);
    // 崩れ〜膝立ちの間は、しゃがみで脛が前に倒れるぶん足首を起こして足裏を床に保つ。
    // これが無いと、崩れる間ずっと爪先立ち（かかとが浮く）で「つま先立ちのまま沈む」画になる。
    const crouchToe = this._downForward && this._state === AnimState.Down && pose.LayAngle > 0.5
      ? Mathf.clamp01(1 - downRise / 0.78) * 40 : 0;
    if (crouchToe > 0.5) {
      R.pitchFootWorld(true, crouchToe);
      R.pitchFootWorld(false, crouchToe);
    }
    if (this._proneToeBlend > 0.001) {
      R.pitchFootWorld(true, 90 * this._proneToeBlend);
      // 右脚は膝を折って脛が床に沿う分、足が上を向きやすい。強めに伸ばして床へ寝かせる。
      R.pitchFootWorld(false, 90 * this._proneToeBlend);
      // それでもつま先が床を割るとき（起き上がりの途中）は、不足分だけ足首を起こす。
      // 1 度 78/80° で寝かせているので、足りない分だけ足す（1° で約 1.2mm 上がる）。
    }
    // 倒れている間は、うつ伏せ・仰向け・掴まれたまま倒れるのどれでも、つま先が床を割らないよう
    // 足首を支点に足先を返す。角度の目安（1°で1.2mm）は姿勢によって大きくずれ、背後拘束から
    // 死亡して仰向けに倒れる最初の 2 コマで左つま先が −1.8cm 残った（実測）。手と同じく、
    // 実際に上がった向きを選びながら、潜った分だけ回す。
    if (inDown && !(globalThis as any).__noToeGuard) {
      this.keepToeAboveFloor(true);
      this.keepToeAboveFloor(false);
    }
    // 倒れている間は手を床より下へ行かせない（寝かせた後の実際の高さで見る）。
    // GetUp も含める。外すと手をついて押し上げる場面で手が床下 22cm まで沈む（実測）。
    // 馬乗りの反応や状態切り替えのブレンドも手を動かすので、最後に掛ける（実測: 敵が近いと
    // 馬乗りの腕がクランプの後に重なり、小指が −5.3mm 潜った）。
    if (inDown) {
      this.keepHandAboveFloor(true);
      this.keepHandAboveFloor(false);
    }
    R.storeAppliedPose();
  }

  /** うつ伏せ（前へ崩れる）の腕。左腕は頭の先へ伸ばし、右腕は肘を張って手を顔の横へ。着地で手をつく。起き上がりは両手で床を押す。 */
  private placeProneArms(pose: PoseValues): void {
    const R = this.rig;
    let fwd = this.model.forward;
    fwd.y = 0;
    fwd = fwd.lengthSq() < 1e-4 ? Vec.forward() : fwd.normalize();
    const left = cross(Vec.up(), fwd); // 彼女の左
    const up = Vec.up();
    const comb = (...parts: [THREE.Vector3, number][]) => parts.reduce((acc, [v, k]) => acc.add(mul(v, k)), v3()).normalize();

    let upperL: THREE.Vector3, foreL: THREE.Vector3, upperR: THREE.Vector3, foreR: THREE.Vector3;
    let toStanceArms = 0;

    const haul = this._state === AnimState.Down ? this.haul() : null;
    if (haul?.posesHer) {
      const d = proneHauledArmDirections(haul, this.time, fwd, left, up);
      R.setArm(true, d.upperL, d.foreL, pose.HandRollL);
      R.setArm(false, d.upperR, d.foreR, pose.HandRollR);
      return;
    }

    if (this._state === AnimState.Down) {
      // うつ伏せ: 左腕は頭の先へ伸ばし、右腕は肘を張って手を顔の横へ
      // 参考のうつ伏せ: 伸展腕も肘は少し曲がり気味で脱力。曲げる腕は肘を外へ張り、
      // 前腕を顔の横へ折り返す（肘が内へ崩れると手が顔から離れて不自然）。
      // 参考（マネキン画像）のうつ伏せ: 左腕は床に平たく頭の先へ伸ばし、
      // 右腕は肘を外へ張って前腕を折り返し、手は顔の横の床に平らに置く。
      // 眠っているような伏せ: 両肘を外へ張り、前腕を床に沿わせて手を頭の横へ置く。片腕を頭の先へ伸ばす形は「泳ぎ」に見えた。
      upperL = comb([fwd, 0.32], [left, 0.90], [up, -0.24]);
      foreL = comb([fwd, 0.70], [left, 0.56], [up, -0.30]);
      upperR = comb([fwd, 0.36], [left, -0.82], [up, -0.24]);
      foreR = comb([fwd, 0.70], [left, -0.56], [up, -0.30]);
      // 意識を失った倒れ方に受け身は無い。倒れている間は腕は腹を抱えたまま体と一緒に回り、
      // 着地してから脱力して最終の形へ広がる。
      const reach = Mathf.smoothStep(0, 1, Mathf.inverseLerp(0.45, 0.95, this._stateTime / Math.max(0.05, this._downFallSeconds)));
      upperL = slerpV(normalized(sub(R.LLowerArm!.position, R.LUpperArm!.position)), upperL, reach);
      foreL = slerpV(normalized(sub(R.LHand!.position, R.LLowerArm!.position)), foreL, reach);
      upperR = slerpV(normalized(sub(R.RLowerArm!.position, R.RUpperArm!.position)), upperR, reach);
      foreR = slerpV(normalized(sub(R.RHand!.position, R.RLowerArm!.position)), foreR, reach);

      // 受け身: 倒れる途中、手は床へ向かって前へ出る（上へは浮かない）。
      // 着地の瞬間にわずかに跳ねてから落ち着く。
      const sinceLand = this.downSinceLanding();
      let handLift = 0;
      if (sinceLand >= 0) handLift += 0.16 * Math.max(0, Math.sin(sinceLand * 17)) * Math.exp(-sinceLand * 9);
      this._proneArms = { lU: upperL.clone(), lF: foreL.clone(), rU: upperR.clone(), rF: foreR.clone() };
      if (handLift > 0.001) {
        upperL = normalized(add(upperL, mul(up, handLift)));
        upperR = normalized(add(upperR, mul(up, handLift)));
        foreL = normalized(add(foreL, mul(up, handLift * 0.7)));
        foreR = normalized(add(foreR, mul(up, handLift * 0.7)));
      }
    } else {
      // 起き上がり: 両手を頭の横について床を押す → 立ち上がりで構えへ
      const gu = Mathf.clamp01(this._stateTime / Math.max(0.01, this._stateDuration));
      toStanceArms = Mathf.smoothStep(0, 1, Mathf.inverseLerp(0.55, 0.92, gu));
      upperL = comb([fwd, 0.42], [left, 0.50], [up, -0.72]);
      foreL = comb([fwd, 0.46], [up, -0.88]);
      upperR = comb([fwd, 0.42], [left, -0.50], [up, -0.72]);
      foreR = comb([fwd, 0.46], [up, -0.88]);
      // 起き上がり始めは伏せていた腕から寄せる。いきなり「手を肩の下へ」に切り替えると手が 1 フレームで 0.48m 飛ぶ（実測）。
      const enter = Mathf.smoothStep(0, 1, Mathf.inverseLerp(0, 0.18, gu));
      const fromArms = this._proneArms;
      upperL = slerpV(fromArms ? fromArms.lU : normalized(sub(R.LLowerArm!.position, R.LUpperArm!.position)), upperL, enter);
      foreL = slerpV(fromArms ? fromArms.lF : normalized(sub(R.LHand!.position, R.LLowerArm!.position)), foreL, enter);
      upperR = slerpV(fromArms ? fromArms.rU : normalized(sub(R.RLowerArm!.position, R.RUpperArm!.position)), upperR, enter);
      foreR = slerpV(fromArms ? fromArms.rF : normalized(sub(R.RHand!.position, R.RLowerArm!.position)), foreR, enter);
    }

    if (toStanceArms > 0) {
      upperL = slerpV(upperL, normalized(this.armDirection(true, Stance.ArmLUpper)), toStanceArms);
      foreL = slerpV(foreL, normalized(this.armDirection(true, Stance.ArmLFore)), toStanceArms);
      upperR = slerpV(upperR, normalized(this.armDirection(false, Stance.ArmRUpper)), toStanceArms);
      foreR = slerpV(foreR, normalized(this.armDirection(false, Stance.ArmRFore)), toStanceArms);
    }
    R.setArm(true, upperL, foreL, pose.HandRollL);
    R.setArm(false, upperR, foreR, pose.HandRollR);
  }
}


function horizontal(v: THREE.Vector3, fallback: THREE.Vector3): THREE.Vector3 {
  v.y = 0;
  return v.lengthSq() < 1e-6 ? fallback : v.normalize();
}


