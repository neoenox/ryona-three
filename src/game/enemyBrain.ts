// EnemyBrain.cs / EnemyBrain.Locomotion.cs / EnemyBrain.Spacing.cs / EnemyBrain.Group.cs の移植（敵の頭脳の土台）。
// 仕様書 SPEC.md §5 のフェアネス規定: 攻撃は必ず予備動作を挟む / 予備動作中は立ち止まる / 同時攻撃は EnemyGroup のトークンで制限する。
// 移動は素の位置移動、床は y = 0。Unity の MonoBehaviour への依存（彼女・拘束・グループ・時計・乱数）は、注入して持つ。
//
// このファイルの範囲（段階的に移植中）:
//   済: 状態とフェーズの骨組み、Update / LateUpdate、追跡・横回り、間隔の維持、向き、回り込み（TryFlank）、
//       硬直（TickHeldRecover）・怯み（TickStagger）、壁の待避、突き飛ばし・受け止め・引き渡しの固定・回避、
//       パンチの見た目の重み（PunchPoseWeight / TagFace*）、押さえつけ・ベアハッグの指示と状態、攻撃トークン。
//   次: EnemyBrain.Attack / AttackSelection（攻撃の抽選・予備動作・判定）、Lifecycle（被弾・死亡・立ち上がり）、
//       Grapple（掴み・膝蹴り・締め付け・壁のアシスト）、Presentation。それらが定義するメソッドは、ここでは
//       「次の段で移す」ことが分かるように protected の空の既定として置いてある。
import * as THREE from 'three';
import { AttackData, AttackKind, AttackLibrary, CombatState, DamageResolver, EnemyRole, GrappleKind, HitResult } from '../core';
import { CombatConstants as C } from '../core/combatConstants';
import { BodyPart, StaggerTier } from '../core/types';
import { EnemySettings, RyonaConfig } from './config/ryonaConfig';
import { EnemyGroup, GroupMember } from './enemyGroup';
import { Mathf } from '../unity/math';
import type { PlayerGrapple } from './playerGrapple';
import { PlayerStats } from './playerStats';
import { WallEnemy, WallQuery, WallPinSite } from './wallDirector';

/** 敵の行動フェーズ。既存の 4 値（Chase=0 / Windup=1 / Recover=2 / Dead=3）は HUD などが参照しているので、数値を変えずに末尾へ追加する。 */
export enum EnemyPhase {
  /** 間合いの外から歩いて詰める。 */
  Chase = 0,
  /** 予備動作。「来るぞ」を見せる。 */
  Windup = 1,
  /** 攻撃後の硬直。移動も攻撃もしない。 */
  Recover = 2,
  /** 死亡。以後なにもしない。 */
  Dead = 3,
  /** 判定を出す瞬間。1 フレームだけ滞在する。 */
  Attack = 4,
  /** 被弾で中断され、怯んでいる。 */
  Stagger = 5,
  /** 間合いの内側で横に回り込む（攻撃順番待ちもここで過ごす）。 */
  Strafe = 6,
}

/** 敵が選ぶ攻撃の種類。この 4 つを距離と乱数で抽選する。 */
export enum AttackId {
  /** 速い単発。予備動作が短く、間合いも短い。 */
  Jab = 0,
  /** 遅いが重い。ひるみが大きい。 */
  Heavy = 1,
  /** 崩し。予備動作は中くらい。 */
  Break = 2,
  /** 掴み。至近距離でだけ出て、当たるとレバガチャになる。 */
  Grab = 3,
}

export { PunchZone } from './playerStats';
import { PunchZone } from './playerStats';

/** 予備動作〜攻撃で使う 1 回分のパラメータ。 */
export interface EnemyAttackRunner {
  id: AttackId;
  data: AttackData | null;
  range: number;
  windup: number;
  fromHeldThrow: boolean;
}

/** 敵が居る世界（Unity ではシーンから探していたもの）。 */
export interface EnemyWorld<B extends EnemyBrain = EnemyBrain> {
  /** 追いかける相手（彼女）の位置と向き。無ければ null。 */
  target: { readonly position: THREE.Vector3; readonly forward: THREE.Vector3 } | null;
  player: PlayerStats<B> | null;
  grapple: PlayerGrapple<B> | null;
  group: EnemyGroup<B> | null;
  /** Time.time（秒）。 */
  time(): number;
  /** UnityEngine.Random.value / Range 相当。 */
  random(): number;
  /** 彼女が倒れた自分を押さえ込んでいる（GroundMount.Owns）か。 */
  groundMountOwns?(enemy: B): boolean;
  /** 拳の位置（EnemyFigure.Fist）。見た目の骨格から取る。無ければ当たりを取れない。 */
  fist?(enemy: B, left: boolean): THREE.Vector3 | null;
  /** 拳の狙いの座標（EnemyBrain.PunchTarget: 顔は頭の中心、腹は腰と胸のあいだ）。無ければ彼女の位置 + 高さ。 */
  punchTarget?(zone: PunchZone, bodyBias: number): THREE.Vector3 | null;
  /** 手首ロック（PlayerWristLock）。道具役の掴みで確率に使う。 */
  wristLock?: { readonly chance: number; readonly force?: boolean; tryAttach(enemy: B): boolean };
  /** 壁の検索と二人がかりの状態（Unity の WallPinSites / PlayerGrapple.Wall）。 */
  wall?: WallQuery<any> | null;
  /** -nowallpin: 壁を無視してレーンの正面拘束を出す（検証用）。 */
  noWallPin?: boolean;
  /** 足首掴みの確率（RyonaConfig.Grapple.AnkleChance）。無ければ設定から取る。 */
  ankleChance?: number;
  /** 壁へ押し出して拘束を始める（Unity の PlayerGrapple.BeginWallPin / WallDirector）。 */
  beginWallPin?(captor: B, spot: THREE.Vector3, yaw: number, wallNormal: THREE.Vector3, faceZ: number, site: WallPinSite): void;
  /** 見た目の踏み込み量（EnemyFigure.LungeOffset）。攻撃終了時に位置へ吸収する。 */
  lungeOffset?(enemy: B): number;
  clearLungeOffset?(enemy: B): void;
  /** 引き渡しチェーン（Unity の GrappleHandOff.TryPinChain）。 */
  tryPinChain?(grapple: PlayerGrapple<any>): void;
  /** 被弾・死亡の演出側イベント（Unity の Hit / Died）。 */
  onHit?(enemy: B, result: HitResult): void;
  onDied?(enemy: B): void;
  /** 予告の見た目（Unity の Telegraph）。予備動作の進みを渡す。 */
  telegraph?: {
    show(enemy: B): void;
    hide(enemy: B): void;
    setVisual(enemy: B, scale: number, color: { r: number; g: number; b: number }): void;
  };
  log?(message: string): void;
}

const MaxJabReach = 1.25;
const MaxHeavyReach = 1.45;
const MaxBreakReach = 1.25;
const HeldThrowPullSeconds = 0.30;
const HeldThrowReach = 0.62;
const HeldThrowContactTolerance = 0.12;
const GrabReach = 0.72;
const GrabContactRange = 0.88;
const WallReturnSeconds = 0.25;
const DefaultBodyBias = 0.40;
const BellyPunchBodyBias = 0.28;
const PushDuration = 0.36;
/** 手首ロック中の引き寄せの届く距離（m）。通常の押さえつけ（0.80〜1.30m）より遠くから掴む。 */
export const WristPullReach = 2.30;
export { PushContactSeconds } from './playerGrapple';

const sgn = (x: number) => (x >= 0 ? 1 : -1);

/** Unity の Vector3.MoveTowards。 */
function MoveTowardsVec(from: THREE.Vector3, to: THREE.Vector3, maxStep: number): THREE.Vector3 {
  const d = to.clone().sub(from);
  const len = d.length();
  if (len <= maxStep || len < 1e-9) return to.clone();
  return from.clone().addScaledVector(d.divideScalar(len), maxStep);
}

// 二人目が呼ばれるまで待つ位置（C# の壁のアシスト定数）。
const WallEntranceWaitLateral = 1.75;
const WallEntranceWaitFront = 0.15;
const WallEntranceGrabLateral = 0.85;
const WallEntranceGrabFront = 0.05;
const WallEntranceWalkSpeed = 1.0;
const RightVec = new THREE.Vector3(1, 0, 0);

export class EnemyBrain implements WallEnemy, GroupMember {
  name = 'Enemy';
  readonly settings: EnemySettings;
  /** HP / 部位ダメージ / ひるみを持つ戦闘状態。攻撃側としても渡す。 */
  readonly state = new CombatState();

  /** 背丈で決まった役割（EncounterDirector が割り当てる）。 */
  role: EnemyRole = EnemyRole.Striker;
  /** 正面から押さえつける（巨躯用）。 */
  canPin = false;

  // --- 位置と向き（Unity 空間。向きは yaw） ---
  readonly pos = new THREE.Vector3();
  yaw = 0;
  isActiveAndEnabled = true;

  phase = EnemyPhase.Chase;
  isHolding = false;
  /** 予備動作の進み具合（0 = 構え始め、1 = 殴る直前）。判定には影響しない。 */
  windupProgress = 0;
  /** よろけの残り割合。1 = 殴られた瞬間、0 = 立て直し完了。 */
  staggerProgress = 0;
  /** よろけの重さ（1 = 小、1.4 = 中、1.8 = 大）。 */
  staggerWeight = 1;
  /** よろけが始まってからの経過秒。 */
  staggerElapsed = 0;
  staggerPart: BodyPart = BodyPart.Torso;
  protected staggerTotal = 0;

  currentAttack = AttackId.Jab;
  protected lastAttack = AttackId.Jab;
  protected repeatCount = 0;
  protected hasLast = false;
  protected run: EnemyAttackRunner = { id: AttackId.Jab, data: null, range: 0, windup: 0, fromHeldThrow: false };

  /** 今回のパンチの狙い（顔 / 腹）。予備動作に入るとき決める。 */
  zone: PunchZone = PunchZone.Face;
  /** 検証用。設定すると、狙いを抽選せずこの場所に固定する。 */
  forceZone: PunchZone | null = null;

  /** 現在フェーズの残り秒数（予備動作・硬直・怯みで共用）。 */
  protected timer = 0;
  protected punchVisualTimer = 0;
  /** 腹パンが当たった瞬間から、拳を腹に押し込んでおく残り秒。 */
  protected punchPoseHoldSeconds = 0;
  protected punchPoseHoldTotal = 0;
  /** タッグ腹パンの発注時に受け取った保持秒。当たった瞬間に punchPoseHoldSeconds へ移す。 */
  protected bellyPunchPendingHold = 0;
  /** タッグ技（腹 / 顔）の発注から当たるまでの間。 */
  protected tagPunchPending = false;
  protected heldThrowCaptor: EnemyBrain | null = null;
  protected heldThrowPullUntil = 0;
  /** この一振りがタッグ技（腹 / 顔）か。予備動作から振り抜きまで true のまま。 */
  protected tagPunchSwing = false;
  protected tagBellyLeftOverride: boolean | null = null;
  protected tagFaceLeft = false;
  protected tagRestSeconds = 0;
  /** 休符の進行（0 = 通常の構え、1 = 起こして引いた状態）。 */
  tagPunchRest = 0;
  holdsBellyPunchGuard = false;
  grabAdvance = 0;
  protected feinted = false;
  protected riseTimer = 0;
  /** この時刻を過ぎたら次の予備動作に入れる。 */
  protected attackReadyAt = 0;
  protected grabReadyAt = 0;
  protected ringJitter = 1;
  /** 演出側が立ち位置を決めている間、AI の移動を止める期限。 */
  protected plantedUntil = 0;
  protected forceGrab = false;
  protected strafeCloseIn = false;

  // --- 押さえつけ・ベアハッグ ---
  protected pinOrder = false;
  protected bearHugOrder = false;
  protected pinPending = false;
  protected bearHugPending = false;
  protected wristPullPending = false;
  isBearHugging = false;
  isPinning = false;
  isWallPinning = false;
  protected squeezeNextAt = 0;
  protected squeezeActive = false;
  protected lastPinAt = -999;
  protected pinKneesLeft = 0;
  protected pinNextKneeAt = 0;

  // --- 壁・二体がかり（Y 字）のアシスト役 ---
  protected wallAssistHold: PlayerGrapple<any> | null = null;
  protected wallAssistSide = 1;
  protected wallAssistReadyFlag = false;

  // --- 引き渡し・受け止め・押し出し ---
  protected pushUntil = 0;
  protected handOffLockUntil = 0;
  protected catchUntil = 0;
  protected catchStartedAt = 0;

  // --- 壁押さえつけの押し出し・戻り ---
  protected wallFromPos = new THREE.Vector3();
  protected wallToPos = new THREE.Vector3();
  protected wallFromYaw = 0;
  protected wallToYaw = 0;
  protected wallReturn = 0;
  protected wallReturnX = 0;
  protected wallReturnZ = 0;

  // --- トドメ回避（奥行き z+） ---
  protected evadeOffset = 0;
  protected evadeTargetOffset = 0;
  protected evadeActive = false;
  protected evadeLateral = 0;
  protected evadeTargetLateral = 0;
  protected evadeReturnPos = new THREE.Vector3();

  // --- 回り込み ---
  protected flankOffset = 0;
  protected blockedFlankSeconds = 0;

  private registered = false;

  // --- 攻撃表（AttackLibrary を元にダメージだけ差し替えた実体）と抽選バッファ ---
  protected jab!: AttackData;
  protected heavy!: AttackData;
  protected breakAtk!: AttackData;
  protected grab!: AttackData;
  private readonly candidateIds: AttackId[] = [];
  private readonly candidateWeights: number[] = [];

  constructor(readonly world: EnemyWorld<any>, settings: EnemySettings, public group: EnemyGroup<any> | null = world.group) {
    // この個体の調整値。コピーなので、実行中に書き換えても他個体へ漏れない。
    this.settings = JSON.parse(JSON.stringify(settings)) as EnemySettings;
    this.state.setMaxHp(Math.max(1, this.settings.MaxHp));
    this.buildAttacks();
    // 順番待ちの輪を少しずつずらす。全員が同じ半径に並ぶと機械的に見える。
    this.ringJitter = 0.92 + (1.12 - 0.92) * world.random();
  }

  // ------------------------------------------------------------------ 位置・向き
  get position(): THREE.Vector3 { return this.pos; }
  get forward(): THREE.Vector3 { return new THREE.Vector3(Math.sin(this.yaw), 0, Math.cos(this.yaw)); }
  get right(): THREE.Vector3 { return new THREE.Vector3(Math.cos(this.yaw), 0, -Math.sin(this.yaw)); }
  get target() { return this.world.target; }
  get player() { return this.world.player; }
  /** プレイヤーの拘束。 */
  get hold(): PlayerGrapple<any> | null { return this.world.grapple; }
  private get now(): number { return this.world.time(); }
  private get wallQuery(): WallQuery<any> | null { return this.world.wall ?? null; }
  /** 次の掴みの種類を固定する（撮影・テスト用）。null なら抽選。 */
  static forcedGrabKind: GrappleKind | null = null;
  /** -pinlog: 押さえつけが選ばれない理由を出す。 */
  static pinLog = false;
  private pinLogNextAt = 0;

  /** 置く（水平の向きは yaw）。 */
  place(position: THREE.Vector3, yaw?: number): void {
    this.pos.copy(position);
    if (yaw !== undefined) this.yaw = yaw;
  }

  // ------------------------------------------------------------------ 調整値
  /** 役割ごとの移動・予備動作の倍率。 */
  get roleMoveScale(): number { return this.role === EnemyRole.Striker ? 1.05 : 1; }
  get roleWindupScale(): number { return this.role === EnemyRole.Striker ? 0.82 : 1; }
  /** 歩き（追跡）の速度 m/s。テストが個体ごとに差し替える。 */
  get moveSpeed(): number { return this.settings.MoveSpeed * this.roleMoveScale; }
  set moveSpeed(v: number) { this.settings.MoveSpeed = v; }
  get attackCooldown(): number { return this.settings.AttackCooldown; }
  set attackCooldown(v: number) { this.settings.AttackCooldown = v; }
  get jabSeconds(): number { return this.settings.JabSeconds; }
  set jabSeconds(v: number) { this.settings.JabSeconds = v; }
  /** 彼女の体との最小距離。これより近づいたら敵の側が下がる。0 以下なら押し出さない。 */
  get minPlayerGap(): number { return this.settings.MinPlayerGap; }
  set minPlayerGap(v: number) { this.settings.MinPlayerGap = v; }
  /** 予備動作まで見せてから振らずに引く確率（0 で無効）。 */
  noFeint = false;
  get feintChance(): number { return this.noFeint ? 0 : this.settings.FeintChance; }
  set feintChance(v: number) { this.settings.FeintChance = v; }

  get isAlive(): boolean { return this.state.isAlive; }
  /** 攻撃を始めてよい距離（AttackRange の 85%）。 */
  get engageDistance(): number { return Mathf.clamp(this.settings.AttackRange * 0.85, 0.1, 1.03); }
  /** 拳が実際に届く上限（m）。実測で Jab 1.25 / Heavy 1.45 / Break 1.25 まで。 */
  static readonly MaxReach = { jab: MaxJabReach, heavy: MaxHeavyReach, break: MaxBreakReach };
  get hasAttackToken(): boolean { return !!this.group && this.group.hasAttackToken(this); }
  /** タッグ腹パン用に攻撃トークンを先に確保する（位置合わせの間に他の敵に取られないように）。 */
  tryReserveTagPunchToken(): boolean { return !this.group || this.group.tryAcquireAttackToken(this); }
  /** 次の予備動作まで残っている秒数（0 なら攻撃可能）。 */
  get attackCooldownRemaining(): number { return Math.max(0, this.attackReadyAt - this.now); }

  // ------------------------------------------------------------------ 立ち上がり・計画立ち
  /** 立ち上がりの進み具合（0 = 倒れたまま、1 = 立ちきった）。 */
  get riseProgress(): number {
    return this.settings.RiseSeconds <= 0 || this.riseTimer <= 0 ? 0 : 1 - Mathf.clamp01(this.riseTimer / this.settings.RiseSeconds);
  }
  get isRising(): boolean { return this.riseTimer > 0; }
  /** 演出（腹パンの連撃など）が立ち位置を決めている間、AI の間合い補正を止める。攻撃の進行は止めない。 */
  stayPlanted(seconds: number): void { this.plantedUntil = Math.max(this.plantedUntil, this.now + Math.max(0, seconds)); }
  get isPlanted(): boolean { return this.now < this.plantedUntil; }
  clearPlanted(): void { this.plantedUntil = 0; }

  // ------------------------------------------------------------------ 見た目が読む値（腹パン・顔パン）
  get isPreparingHeldThrow(): boolean { return this.heldThrowCaptor !== null; }
  get isPreparingGrab(): boolean { return this.run.id === AttackId.Grab && (this.phase === EnemyPhase.Windup || this.phase === EnemyPhase.Attack); }
  get isPreparingFrontGrab(): boolean { return this.isPreparingHeldThrow || this.pinPending || this.bearHugPending; }
  get heldThrowPull(): number { return Mathf.clamp01((this.heldThrowPullUntil - this.now) / HeldThrowPullSeconds); }
  /** 腹パンだけは低め（みぞおち・へそ寄り）を狙う。終わったら通常へ戻す。 */
  get bodyTargetBias(): number {
    return this.punchPoseHoldSeconds > 0 || this.bellyPunchPendingHold > 0 ? BellyPunchBodyBias : DefaultBodyBias;
  }
  /** タッグ腹パンの最中（発注から拳を押し込んでいる間）。見た目側がしゃがみ込むのに使う。 */
  get isBellyPunch(): boolean { return this.bellyPunchPendingHold > 0 || this.punchPoseHoldSeconds > 0; }
  get bellyPunchDrive(): number {
    return this.phase === EnemyPhase.Windup ? Mathf.smoothStep(0, 1, Mathf.inverseLerp(0.40, 0.86, this.windupProgress)) : 1;
  }
  /** 腹パン命中後、拳を腹の奥・斜め上へ二段目で押し込む量（0..1）。 */
  get bellySinkDrive(): number {
    if (this.punchPoseHoldSeconds <= 0 || this.punchPoseHoldTotal <= 0) return 0;
    if (this.phase !== EnemyPhase.Attack && this.phase !== EnemyPhase.Recover) return 0;
    const held = this.punchPoseHoldTotal - this.punchPoseHoldSeconds;
    const pushIn = Mathf.smoothStep(0, 1, Mathf.inverseLerp(0.015, 0.11, held));
    const pullOut = Mathf.smoothStep(0, 1, Mathf.clamp01(this.punchPoseHoldSeconds / 0.10));
    return pushIn * pullOut;
  }
  /** 休符（5 発のあいだ、長い間隔の前だけ演出側が入れる。殴る側の演技に緩急を作る）。 */
  setTagRest(seconds: number): void { this.tagRestSeconds = Math.max(0, seconds); }
  /** タッグ攻撃が命中する予定までの残り秒。予備動作中でなければ NaN。 */
  get tagPunchSecondsToStrike(): number { return this.phase === EnemyPhase.Windup && this.tagPunchPending ? Math.max(0, this.timer) : NaN; }
  get isTagPunch(): boolean { return this.tagPunchSwing; }
  get isTagFacePunch(): boolean { return this.tagPunchSwing && this.zone === PunchZone.Face; }
  get keepsBellyPunchArm(): boolean {
    return this.holdsBellyPunchGuard && !this.isTagFacePunch &&
      (this.isBellyPunch || this.phase === EnemyPhase.Recover || this.phase === EnemyPhase.Chase || this.phase === EnemyPhase.Strafe);
  }
  get usesLeftPunch(): boolean {
    if (this.isTagFacePunch) return this.tagFaceLeft;
    return (this.isTagPunch || this.keepsBellyPunchArm) &&
      (this.tagBellyLeftOverride ?? (!!this.player && this.target !== null && this.target.forward.x < -0.1));
  }
  /** この顔面パンチの強さ（1 = 普通、1.25 = 決めの一発）。 */
  get tagFacePower(): number { return this.tagFacePowerValue; }
  protected tagFacePowerValue = 1;
  get isOpeningBellyPunch(): boolean { return this.run.fromHeldThrow && this.tagPunchSwing; }
  setTagPunchSwingForTest(value: boolean): void { this.tagPunchSwing = value; }

  get punchPoseWeight(): number {
    if (this.currentAttack === AttackId.Grab) return 0;
    const phase = this.phase;

    // 腹に当たった拳は反動の初動だけ追い、彼女が戻り始める前に引く。
    if (this.punchPoseHoldSeconds > 0 && (phase === EnemyPhase.Attack || phase === EnemyPhase.Recover))
      return Mathf.smoothStep(0, 1, Mathf.clamp01(this.punchPoseHoldSeconds / 0.11));

    if (phase === EnemyPhase.Windup) {
      // 拳は「溜め」から一気に振り抜く。当たる瞬間まで速度を落とさないよう、予備動作の終わり（1.0）まで等速で伸ばす。
      if (this.isTagFacePunch) return Mathf.clamp01((this.windupProgress - 0.60) / 0.395);
      if (this.isBellyPunch) return Mathf.smoothStep(0, 1, Mathf.inverseLerp(0.02, 0.34, this.windupProgress));

      // 当たりは「前フレームに描いた拳」で取る。通常の 0.7 から伸ばす ramp だと、間合いの端（1.19m）で拳が伸びきる前に判定が来て空振りする。
      // タッグ技（腹 / 顔）だけ早めに伸ばしきって、当てにいく。
      const tag = this.tagPunchPending;
      const start = tag ? 0.30 : 0.70;
      const span = tag ? 0.45 : 0.30;
      return Mathf.smoothStep(0, 1, Mathf.clamp01((this.windupProgress - start) / span));
    }
    if (phase === EnemyPhase.Attack) return 1;
    if (phase === EnemyPhase.Recover) {
      // 顔面パンチは当たった拳を一瞬（0.06 秒）押し込んでから引く。即座に戻すと「触れただけ」に見える。
      if (this.isTagFacePunch) {
        const elapsed = 0.18 - this.punchVisualTimer;
        if (elapsed <= 0.06) return 1;
        return 1 - Mathf.smoothStep(0, 1, Mathf.clamp01((elapsed - 0.06) / 0.12));
      }
      return Mathf.clamp01(this.punchVisualTimer / 0.18);
    }
    return 0;
  }

  /** タッグ顔面パンチの「溜め」。腰と胸を拳側へひねって体重を後ろへ預ける量（0〜1）。振り抜き始めると 0 へ戻る。 */
  get tagFaceCoil(): number {
    if (!this.isTagFacePunch || this.phase !== EnemyPhase.Windup) return 0;
    const wind = Mathf.smoothStep(0, 1, Mathf.inverseLerp(0.06, 0.48, this.windupProgress));
    const release = 1 - Mathf.smoothStep(0, 1, Mathf.inverseLerp(0.78, 0.985, this.windupProgress));
    return wind * release;
  }

  /** タッグ顔面パンチの踏み込み（0 = 構え、1 = 振り切ったところ）。腰→胸→肩の順に回して拳を送り、当たったあとも少し残す。 */
  get tagFaceDrive(): number {
    if (!this.isTagFacePunch) return 0;
    if (this.phase === EnemyPhase.Windup) return Mathf.smoothStep(0, 1, Mathf.inverseLerp(0.72, 0.985, this.windupProgress));
    if (this.phase === EnemyPhase.Attack) return 1;
    if (this.phase === EnemyPhase.Recover) {
      const elapsed = 0.18 - this.punchVisualTimer;
      return 1 - Mathf.smoothStep(0, 1, Mathf.inverseLerp(0.08, 0.30, elapsed));
    }
    return 0;
  }

  // ------------------------------------------------------------------ 押さえつけ・手首の引き寄せ・膝の溜め
  /** 引き寄せが掴む瞬間までの残り秒。引き寄せの予備動作中でなければ NaN。 */
  get wristPullSecondsToStrike(): number { return this.phase === EnemyPhase.Windup && this.wristPullPending ? Math.max(0, this.timer) : NaN; }
  get isPreparingWristPull(): boolean { return this.wristPullPending && (this.phase === EnemyPhase.Windup || this.phase === EnemyPhase.Attack); }
  /** 次の膝蹴り発火までの予備動作タメ（0..1）。直前 0.22 秒で立ち上がる。 */
  get pinKneePrep(): number {
    const h = this.hold;
    if (!this.isPinning || this.pinKneesLeft <= 0 || !h || !h.isGrappled || h.isHandingOff || h.session.isWallTransition ||
      h.captor !== this || h.frontEscapeRemaining > 0) return 0;
    return Mathf.clamp01(1 - (this.pinNextKneeAt - this.now) / 0.22);
  }

  /** 次の攻撃を掴みにする。デバッグの駆動用。 */
  queueGrab(): void { this.forceGrab = true; this.attackReadyAt = this.now; }
  /** 次の掴みを押さえつけ（Pin）にする。 */
  queuePin(): void { this.pinOrder = true; this.bearHugOrder = false; this.lastPinAt = -999; this.attackReadyAt = this.now; }
  /** 次の掴みをベアハッグにする。 */
  queueBearHug(): void { this.bearHugOrder = true; this.pinOrder = false; this.lastPinAt = -999; this.attackReadyAt = this.now; }
  /** しばらく次の攻撃を始めない。掴みに失敗した直後、他の敵が一斉に追撃すると 1 回の失敗で HP が 3 割飛ぶため。 */
  holdFire(seconds: number): void {
    this.attackReadyAt = Math.max(this.attackReadyAt, this.now + Math.max(0, seconds));
    if (seconds > 0 && (this.phase === EnemyPhase.Chase || this.phase === EnemyPhase.Strafe)) this.releaseToken();
  }
  get canMountDownedPlayer(): boolean {
    return this.isActiveAndEnabled && this.isAlive && !this.isRising && !this.isHolding && !this.isHandOffLocked && !this.isFlanking &&
      this.now >= this.attackReadyAt && (this.phase === EnemyPhase.Chase || this.phase === EnemyPhase.Strafe);
  }

  // ------------------------------------------------------------------ 壁のアシスト
  /** 二体目として壁押さえつけに加わっているか。 */
  get isWallAssisting(): boolean { return this.wallAssistHold !== null; }
  /** 横の持ち場に着いたか（PlayerGrapple が Y 字へ移る合図）。 */
  get wallAssistReady(): boolean { return this.wallAssistReadyFlag; }

  // ------------------------------------------------------------------ 突き飛ばし・受け止め・引き渡し・回避
  pushAway(): void { this.pushUntil = this.now + PushDuration; }
  endPush(): void { this.pushUntil = 0; }
  get pushElapsed(): number { return PushDuration - (this.pushUntil - this.now); }
  /** いま押し出している最中か（見た目側が腕を突き出すのに使う）。 */
  get isPushing(): boolean { return this.now < this.pushUntil; }

  /** 引き渡しで彼女を受け止める瞬間、腕を開いて構える。 */
  beginCatch(seconds: number): void { this.catchStartedAt = this.now; this.catchUntil = this.now + Math.max(0.1, seconds); }
  endCatch(): void { this.catchUntil = 0; }
  get isCatching(): boolean { return this.now < this.catchUntil; }
  get catchImpact(): number {
    if (!this.isCatching) return 0;
    const time = this.now - this.catchStartedAt;
    const compression = Mathf.lerp(0.65, 1, Mathf.inverseLerp(0, 0.035, time));
    const settle = Mathf.smoothStep(0, 1, Mathf.inverseLerp(0.035, 0.20, time));
    return compression * (1 - settle);
  }

  /** 引き渡しのロック中か（歩かない・殴らない）。 */
  get isHandOffLocked(): boolean { return this.now < this.handOffLockUntil; }

  /**
   * 引き渡しの間、渡す側をその場に固定する。腕を突き出したまま硬直（Recover）にし、
   * 彼女が受け手の拘束位置へ移り終えるまで追いかけさせない。
   */
  lockForHandOff(seconds: number, releaseToken = true): void {
    const length = Math.max(0.1, seconds);
    this.absorbLungeOffset();
    this.hideTelegraph();
    this.isHolding = false;
    this.clearGrappleState(true);
    if (releaseToken) this.releaseToken();

    this.timer = length;
    this.phase = EnemyPhase.Recover;
    this.handOffLockUntil = this.now + length;
    this.attackReadyAt = this.now + length + 0.2;
  }

  /** 引き渡しの段取りが途中で切れたときに固定だけを解く（攻撃状態は触らない）。 */
  releaseHandOffLock(): void { this.handOffLockUntil = 0; }

  /** トドメを打つ直前に奥行き（z+）へ退く。腕を離して硬直させ、終わったら本来の「彼女の z に合わせる」へ戻す。 */
  beginEvade(distance: number, seconds: number, lateral = 0): void {
    this.absorbLungeOffset();
    this.hideTelegraph();
    this.isHolding = false;
    this.clearGrappleState(true);
    this.releaseToken();
    this.timer = Math.max(0.1, seconds);
    this.phase = EnemyPhase.Recover;
    this.handOffLockUntil = this.now + seconds;
    this.attackReadyAt = this.now + seconds + 0.6;
    this.evadeActive = true;
    this.evadeTargetOffset = Math.max(0, distance);
    this.evadeTargetLateral = lateral;
    this.evadeReturnPos.copy(this.pos);
  }

  /** 倒れ込みが終わるまで回避位置を保ち、ここで戻す。 */
  endEvade(): void {
    if (!this.evadeActive) return;
    const anchor = this.target ? this.target.position : this.evadeReturnPos;
    const away = this.evadeReturnPos.clone().sub(anchor);
    away.y = 0;
    if (away.lengthSq() < 0.7 * 0.7) away.copy(away.lengthSq() > 1e-4 ? away.normalize().multiplyScalar(0.7) : new THREE.Vector3(0.7, 0, 0));
    this.evadeReturnPos.copy(anchor).add(away);
    this.evadeTargetOffset = 0;
    this.evadeTargetLateral = 0;
    // 目標だけでなく現在値も戻す。戻り切ったあとの判定は evadeActive だけに任せ、isEvading が永久に true にならないようにする。
    this.evadeOffset = 0;
    this.evadeLateral = 0;
  }
  /** 顔トドメで退いている最中か（退く・戻るの間を含む）。他の演出はこの敵を使わない。 */
  get isEvading(): boolean { return this.evadeActive || this.evadeOffset > 0.001 || Math.abs(this.evadeLateral) > 0.001; }

  // ------------------------------------------------------------------ 回り込み（Flank）
  get isFlanking(): boolean { return this.flankOffset !== 0; }

  protected stopFlanking(): void {
    if (!this.isFlanking) return;
    this.flankOffset = 0;
  }

  private tryFlank(dt: number): boolean {
    const group = this.group, target = this.target, player = this.player;
    if (!group || !target || !player || player.isDead) return false;
    // 拘束中・ダウン中・解除直後は後ろへ回り込まない。解除直後にすぐ回り込むと、
    // 拘束が解けた瞬間に全員が背中へ散る不自然な動きになる。
    const releasedAt = player.grapple?.releasedAt ?? Number.NEGATIVE_INFINITY;
    if (player.grapple?.isGrappled || player.isDown || this.now - releasedAt < 1.2) {
      this.stopFlanking();
      this.blockedFlankSeconds = 0;
      return false;
    }
    if (!this.isFlanking) {
      const own = this.pos.x - target.position.x;
      if (Math.abs(own) < 1 || this.hasAttackToken || this.attackCooldownRemaining > 0) {
        this.blockedFlankSeconds = 0;
        return false;
      }

      const side = sgn(own);
      let lead: EnemyBrain | null = null, candidate: EnemyBrain | null = null;
      let leadDistance = Number.POSITIVE_INFINITY, candidateDistance = Number.POSITIVE_INFINITY;
      let oppositeOccupied = false;
      for (const other of group.members as readonly EnemyBrain[]) {
        if (!other || !other.isAlive) continue;
        if (other !== this && other.isFlanking) return false;
        const offset = (other.pos.x - target.position.x) * side;
        if (offset < 0 && offset >= -2.2) oppositeOccupied = true;
        if (offset > 0 && offset < leadDistance) { lead = other; leadDistance = offset; }
      }
      if (!lead || lead === this || leadDistance > 2.2) {
        this.blockedFlankSeconds = 0;
        return false;
      }
      for (const other of group.members as readonly EnemyBrain[]) {
        if (!other || other === lead || !other.isAlive || other.hasAttackToken || other.isRising || other.attackCooldownRemaining > 0 ||
          (other.phase !== EnemyPhase.Chase && other.phase !== EnemyPhase.Strafe)) continue;
        const offset = (other.pos.x - target.position.x) * side;
        if (offset > leadDistance + 0.1 && offset < candidateDistance) { candidate = other; candidateDistance = offset; }
      }
      if (candidate !== this) return false;

      // 両側が埋まり、しばらく進めないときだけ同じ側の空きに入る。
      this.blockedFlankSeconds = oppositeOccupied ? this.blockedFlankSeconds + dt : 0;
      const engage = Math.max(this.minPlayerGap, this.engageDistance * 0.92);
      if (oppositeOccupied && (this.blockedFlankSeconds < 1.25 || lead.isHolding || lead.attackCooldownRemaining < 0.3 ||
        leadDistance <= engage + 0.05 || !group.hasFreeSlot)) return false;

      this.blockedFlankSeconds = 0;
      this.flankOffset = oppositeOccupied ? side * engage : -side * 1.5;
      this.releaseToken();
    }
    const destination = target.position.x + this.flankOffset;
    this.pos.x = Mathf.moveTowards(this.pos.x, destination, this.moveSpeed * dt);
    if (Math.abs(this.pos.x - destination) < 0.05) this.stopFlanking();
    return true;
  }

  // ------------------------------------------------------------------ グループ・トークン
  registerGroup(): void {
    if (this.registered || !this.group) return;
    this.group.register(this);
    this.registered = true;
  }
  unregisterGroup(): void {
    if (!this.registered) return;
    this.registered = false;
    this.group?.unregister(this);
  }
  releaseToken(): void { this.group?.releaseAttackToken(this); }

  // ------------------------------------------------------------------ 移動・間隔・向き（Locomotion / Spacing）
  /** 脚の損傷で移動速度が落ちる（CombatState.moveSpeedMultiplier）。dt は呼び出し時のフレーム時間。 */
  protected move(direction: THREE.Vector3, dt: number, speed = this.moveSpeed): void {
    const d = direction.clone();
    d.z = 0;
    if (d.lengthSq() > 0.0001) d.normalize();
    const rate = speed * this.state.moveSpeedMultiplier;
    if (rate <= 0 || d.lengthSq() <= 0.0001) return;
    this.pos.addScaledVector(d, rate * dt);
  }

  /** 体の間隔を毎フレーム保つ。移動していないとき（予備動作中など）に彼女が歩いて重なってくるのを防ぐ。 */
  protected keepSpacing(dt: number): void {
    if (this.phase === EnemyPhase.Dead || this.isHolding || this.isHandOffLocked || this.isPlanted) return;

    // タッグ腹パンは演出側が当たる位置を決めている。ここで仲間と押し分けると、置いた位置から横へずれて拳が届かなくなる（実測: 0.33m ずれて空振りが続いた）。
    // 顔パンは bellyPunchPendingHold が 0 なので、発注から当たるまでの tagPunchPending でも除外する。
    if (this.bellyPunchPendingHold > 0 || this.punchPoseHoldSeconds > 0 || this.tagPunchPending || this.isPreparingGrab || this.heldThrowPull > 0) return;

    this.keepOutOfPlayer(dt);
    this.keepOutOfOthers();
  }

  /** 彼女にめり込まないための下限。近づきすぎたら敵の側で距離を戻す。真上に重なったときは後ろへ逃がす。 */
  private keepOutOfPlayer(dt: number): void {
    const target = this.target;
    if (!target || this.minPlayerGap <= 0) return;
    // 掴んでいる間は詰めた距離を保つ。ここで 0.95 まで戻すと、伸ばした腕が彼女に届かず手が宙に浮く。
    if (this.isHolding) return;

    const d = this.pos.clone().sub(target.position);
    d.y = 0;
    const len = d.length();
    if (len >= this.minPlayerGap) return;

    const dir = len > 0.001 ? d.divideScalar(len) : this.forward.negate();
    const wanted = target.position.clone().addScaledVector(dir, this.minPlayerGap);
    // 1 フレームで飛ばさず詰めて戻す（掴みを解いた瞬間は 0.60 → 0.95 を戻すので、硬く代入すると 35cm ワープする）。
    const toWanted = wanted.clone().sub(this.pos);
    const step = 3 * dt;
    if (toWanted.length() <= step) this.pos.copy(wanted);
    else this.pos.addScaledVector(toWanted.normalize(), step);
  }

  /** 仲間と重ならないための下限。soft な separation だけだと二人羽織のように重なるので、硬い下限も置く（半分ずつ押し分ける）。 */
  private keepOutOfOthers(): void {
    const group = this.group;
    if (!group) return;
    const min = 0.82;
    for (const other of group.members as readonly EnemyBrain[]) {
      if (!other || other === this || other.phase === EnemyPhase.Dead || other.isFlanking) continue;
      const d = this.pos.clone().sub(other.pos);
      d.y = 0;
      const len = d.length();
      if (len > 0.001 && len < min) this.pos.copy(other.pos).addScaledVector(d.divideScalar(len), min * 0.5 + len * 0.5);
    }
  }

  /** 向く。線形係数 * dt だとフレームレートで旋回速度が変わる。経過時間から係数を作る。 */
  protected face(forward: THREE.Vector3, dt: number): void {
    if (forward.lengthSq() < 1e-8) return;
    const look = Math.atan2(forward.x, forward.z);
    const t = 1 - Math.exp(-Math.max(0, this.settings.TurnSpeed) * dt);
    let d = (look - this.yaw) % (Math.PI * 2);
    if (d > Math.PI) d -= Math.PI * 2;
    else if (d < -Math.PI) d += Math.PI * 2;
    this.yaw += d * t;
  }

  /** ベルト（1 ライン）の左右へ向きを揃える。攻撃の予備動作に入るときに呼ぶ。 */
  protected snapToLaneFacing(): void {
    if (!this.player || !this.target) return;
    const dx = this.target.position.x - this.pos.x;
    if (Math.abs(dx) < 0.001) return;
    this.yaw = Math.atan2(sgn(dx), 0);
  }

  protected canTurn(): boolean {
    return this.phase !== EnemyPhase.Windup && this.phase !== EnemyPhase.Attack && this.phase !== EnemyPhase.Stagger;
  }

  /** この敵が今いるべき距離。殴る番（トークン持ち）だけが間合いまで入り、順番待ちは輪の外側で待つ。 */
  protected desiredRing(): number {
    // グループが無ければ1体で戦うので、間合いまで普通に詰める
    if (this.hasAttackToken || !this.group) return this.engageDistance;
    return this.engageDistance * Math.max(1.1, this.settings.WaitingRingScale) * this.ringJitter;
  }

  /** 仲間と近すぎるときに、横へ逃げる力。密集して1点に固まるのを防ぐ。 */
  protected separation(): THREE.Vector3 {
    const group = this.group;
    const push = new THREE.Vector3();
    if (!group) return push;
    const radius = 1.7;
    for (const other of group.members as readonly EnemyBrain[]) {
      if (!other || other === this) continue;
      const d = this.pos.clone().sub(other.pos);
      d.y = 0;
      const len = d.length();
      if (len > 0.001 && len < radius) push.addScaledVector(d.divideScalar(len), 1 - len / radius);
    }
    return push.multiplyScalar(0.9);
  }

  protected tickChase(toTarget: THREE.Vector3, distance: number, dt: number): void {
    const ring = this.desiredRing();

    // 攻撃権を持っていても、手前の仲間に塞がれて間合いまで入れないなら返す。持ったまま 1.7m で止まると、殴れる敵がいなくなる。
    if (distance > ring && this.group && this.hasAttackToken && this.group.isBlockedByNearer(this)) {
      this.releaseToken();
      this.enterStrafe();
      return;
    }

    if (distance > ring) {
      // 遠いときだけ歩く。仲間と重ならないよう少し横へ逃げる。
      const dir = toTarget.clone().divideScalar(Math.max(0.001, distance)).add(this.separation());
      this.move(dir.normalize(), dt);
      return;
    }

    // 間合いに入った。殴れるなら殴り、順番待ちなら回り込む。
    if (!this.tryBeginAttack(distance)) this.enterStrafe();
  }

  protected tickStrafe(dt: number, toTarget: THREE.Vector3, distance: number): void {
    this.timer -= dt;

    // 間合いの中なら、トークンを取って殴る。取れなければ待つ。
    if (distance <= this.engageDistance * 1.02 && this.tryBeginAttack(distance)) return;

    // 順番が回ってきたら、殴る前にトークンを先取りして間合いまで歩く。近づいてよいのはトークンを持つ1体だけになるので、待機組が画面に詰め寄らない。
    if (!this.hasAttackToken && this.now >= this.attackReadyAt && (!this.group || this.group.tryAcquireAttackToken(this))) {
      this.phase = EnemyPhase.Chase;
      return;
    }

    // 間合いを維持するための前後補正。近すぎれば離れ、遠ければ詰める。
    let desired = this.desiredRing();
    if (this.hasAttackToken && this.strafeCloseIn) desired *= this.settings.StrafeCloseInScale;

    // 引き離されすぎたら追い直す
    if (distance > desired * 1.45) {
      this.phase = EnemyPhase.Chase;
      return;
    }

    const radial = distance > 0.001 ? toTarget.clone().divideScalar(distance) : this.forward;
    // 1 ラインでは回り込まず、前後の間合いだけ調整する。
    const error = distance - desired;
    const correction = radial.multiplyScalar(Mathf.clamp(error * 2.5, -1, 1));

    const direction = correction.add(this.separation());
    if (Math.abs(direction.x) > 0.06) this.move(direction.normalize(), dt, this.moveSpeed * this.settings.StrafeSpeedScale);

    if (this.timer <= 0) this.enterStrafe();
  }

  protected enterStrafe(): void {
    this.phase = EnemyPhase.Strafe;
    this.timer = Math.max(0.1, this.settings.StrafeSeconds) * (0.75 + 0.5 * this.world.random());
    this.strafeCloseIn = this.world.random() < this.settings.StrafeCloseInChance;
  }

  // ------------------------------------------------------------------ 毎フレーム（Update / LateUpdate）
  /** 毎フレーム。dt は経過秒。 */
  update(dt: number): void {
    if (this.phase === EnemyPhase.Dead) return;

    this.punchPoseHoldSeconds = Math.max(0, this.punchPoseHoldSeconds - dt);
    if (this.punchPoseHoldSeconds <= 0) this.punchPoseHoldTotal = 0;

    // 休符（殴る側が上体を起こして引き直す間）。短い立ち上がりと戻りを持たせて、パチッと切り替わらないようにする。
    this.tagRestSeconds = Math.max(0, this.tagRestSeconds - dt);
    this.tagPunchRest = Mathf.moveTowards(this.tagPunchRest, this.tagRestSeconds > 0 ? 1 : 0, dt / 0.12);

    this.state.tick(dt);

    if (!this.state.isAlive) { this.die(); return; }

    // 立ち上がりの間は動かない・殴らない。見た目側（EnemyFigure）が起き上がりの姿勢を作るので、ここで動かすと足が滑って見える。
    if (this.riseTimer > 0) {
      this.riseTimer -= dt;
      if (this.target) {
        const toPlayer = this.target.position.clone().sub(this.pos);
        toPlayer.y = 0;
        if (toPlayer.lengthSq() > 0.0001) this.face(toPlayer.normalize(), dt);
      }
      return;
    }

    if (!this.target || !this.player) return;
    if (this.world.groundMountOwns?.(this)) return;

    const grapple = this.hold;

    // 壁の二体がかりで、自分がアシスト役なら通常 AI を止めて持ち場へ。
    if (this.wallAssistHold) {
      if (this.phase === EnemyPhase.Windup || this.phase === EnemyPhase.Attack) this.cancelWindup();
      this.updateWallAssist(dt);
      return;
    }

    // 二体がかり中は、拘束役も正面から彼女の左側（+X）へ回り込む。正面に残ると、正面のカメラが彼の背中になる。
    if (this.isPinning && grapple && grapple.session.isSplitActive) {
      this.updateWallSplitCaptor(dt, grapple);
      return;
    }

    const waitingForWallPin = !!grapple && grapple.isWallPin && grapple.captor !== this;
    if (waitingForWallPin) {
      if (this.phase === EnemyPhase.Windup || this.phase === EnemyPhase.Attack) this.cancelWindup();
      if (this.phase === EnemyPhase.Chase || this.phase === EnemyPhase.Strafe) {
        this.stopFlanking();
        this.moveAsideForWallPin(dt);
        return;
      }
    }

    if ((this.phase === EnemyPhase.Chase || this.phase === EnemyPhase.Strafe) && !this.isFlanking && this.tryApproachForPin(dt)) return;
    if ((this.phase === EnemyPhase.Chase || this.phase === EnemyPhase.Strafe) && this.tryFlank(dt)) return;
    if (this.phase !== EnemyPhase.Chase && this.phase !== EnemyPhase.Strafe) {
      this.blockedFlankSeconds = 0;
      this.stopFlanking();
    }

    const toTarget = this.target.position.clone().sub(this.pos);
    toTarget.y = 0;
    const distance = toTarget.length();

    // 予備動作・判定・怯みのあいだは向きを固定する。タメが読めることと、判定と見た目がズレないことを優先する。
    if (distance > 0.001 && this.canTurn()) this.face(toTarget.clone().divideScalar(distance), dt);

    // 演出側が位置を決めている間は、AI の移動を止める。殴ったあと Recover が明けて Chase/Strafe に入ると、間合いを 1.23m へ戻す補正で一歩下がり、
    // 次の発注でまた前に出る（実測: 0.37m の往復）。
    if (this.isPlanted && (this.phase === EnemyPhase.Chase || this.phase === EnemyPhase.Strafe)) return;

    // 倒れた相手には攻撃を出さない（フェアネス規定）。
    const playerDown = this.player.isDead || this.player.isDown;

    switch (this.phase) {
      case EnemyPhase.Chase:
        if (!playerDown) this.tickChase(toTarget, distance, dt);
        break;
      case EnemyPhase.Strafe:
        if (!playerDown) this.tickStrafe(dt, toTarget, distance);
        break;
      case EnemyPhase.Windup:
        if (playerDown || this.isRedundantGrab()) this.cancelWindup();
        else this.tickWindup(dt);
        break;
      case EnemyPhase.Attack:
        this.strike(distance);
        break;
      case EnemyPhase.Recover:
        this.tickHeldRecover(dt);
        break;
      case EnemyPhase.Stagger:
        this.tickStagger(dt);
        break;
      default: break;
    }

    if (!waitingForWallPin) this.keepSpacing(dt);
  }

  /** 攻撃後の硬直。掴んだままの相手への追い打ち（膝蹴り・ベアハッグの締め）と、拘束が解けていた場合の後始末を進める。 */
  protected tickHeldRecover(dt: number): void {
    this.punchVisualTimer = Math.max(0, this.punchVisualTimer - dt);
    const frontHold = this.isPinning || this.isBearHugging ? this.hold : null;
    const canHitHeld = !!frontHold && frontHold.isGrappled && !frontHold.isHandingOff && !frontHold.session.isWallTransition &&
      frontHold.captor === this && frontHold.frontEscapeRemaining <= 0;

    // 押さえつけ中の膝蹴り（5 発）。壁で二体目が居るときは膝を入れず、二人がかり（Y 字）へ切り替える。
    if (canHitHeld && this.isPinning && this.pinKneesLeft > 0 && this.now >= this.pinNextKneeAt) {
      // 膝は 1 人で全部入れる。二人がかりは、そのあとの猶予を経て始まる（段階進行）。
      this.pinKneesLeft--;
      this.pinNextKneeAt = this.now + Math.max(0.1, C.PinKneeInterval);
      this.doPinKnee();
    }

    // ベアハッグの締め付け。体を引き寄せ、密着した瞬間に HP を削る。
    if (canHitHeld && this.isBearHugging && !this.squeezeActive && this.now >= this.squeezeNextAt) {
      if (frontHold!.kind === GrappleKind.BearHug) {
        this.squeezeActive = true;
        frontHold!.squeeze();
      }
    }
    if (canHitHeld && this.isBearHugging && this.squeezeActive && frontHold!.isBearHugContact) {
      this.squeezeActive = false;
      this.squeezeNextAt = this.now + Math.max(0.1, C.BearHugSqueezeInterval);
      this.doBearHugSqueeze();
    }

    // まだ掴めているなら硬直を続ける（拘束側が時間を管理する）。
    if (this.isHolding && this.player) {
      const hold = this.hold;
      if (hold && hold.isGrappled && hold.captor === this) return;
      this.isHolding = false;
      this.clearGrappleState();
      this.timer = 0;
    }

    this.timer -= dt;
    if (this.timer <= 0) this.endRecover();
  }

  /** 怯み。姿勢だけでなく実際に後ろへよろけさせる。位置が動かないと「その場で反っただけ」に見え、間合いも詰まらない。 */
  protected tickStagger(dt: number): void {
    this.timer -= dt;
    this.staggerProgress = Mathf.clamp01(this.timer / Math.max(0.01, this.staggerTotal));
    this.staggerElapsed += dt;

    const p = Mathf.clamp01(this.staggerProgress);
    const speed = 1.15 * Mathf.clamp(this.staggerWeight, 1, 2.2) * p;
    this.pos.addScaledVector(this.forward, -(speed * dt));

    if (this.timer <= 0) this.endStagger();
  }

  protected moveAsideForWallPin(dt: number): void {
    const grapple = this.hold!;
    const center = grapple.body.position.x;
    const offset = this.pos.x - center;
    const side = offset < 0 ? -1 : 1;

    // 壁カメラは -X 側にある。その側の敵は画角の外まで下がり、+X 側の敵は奥で待つ。どちらも二人の前を横切らない。
    let clearance = side < 0 ? 4 : 1.85;
    const group = this.group;
    if (group) {
      for (const other of group.members as readonly EnemyBrain[]) {
        if (!other || other === this || other === grapple.captor || !other.isAlive) continue;
        const otherOffset = (other.pos.x - center) * side;
        if (otherOffset >= 0 && (otherOffset < Math.abs(offset) || (otherOffset === Math.abs(offset) && group.indexOf(other) < group.indexOf(this)))) clearance += 0.85;
      }
    }

    if (Math.abs(offset) < clearance) {
      const speed = this.moveSpeed * this.state.moveSpeedMultiplier;
      this.pos.x = Mathf.moveTowards(this.pos.x, center + side * clearance, speed * dt);
    }

    const toPlayer = grapple.body.position.clone().sub(this.pos);
    toPlayer.y = 0;
    if (toPlayer.lengthSq() > 0.001) this.face(toPlayer.normalize(), dt);
  }

  /** 壁押さえつけ・戻り・回避・レーン合わせ（LateUpdate）。 */
  lateUpdate(dt: number): void {
    // 壁押さえつけ: 相手は「彼女の手前（-Z）」に立つ。彼女はレーンの外へ押し出されているので、通常の「彼女の z に合わせる」処理は使わない。
    if (this.isWallPinning) {
      const wallHold = this.hold;
      // 二体がかり（Y 字）中は、Update 側が彼女の横へ回り込む位置を決める。ここで正面の定位置へ戻すと、彼が正面に残ってカメラが背中になる。
      if (wallHold && wallHold.session.isSplitActive) return;
      const t = wallHold ? wallHold.session.wallCaptorTravel : 1;
      this.pos.copy(this.wallFromPos).lerp(this.wallToPos, Mathf.clamp01(t));
      this.yaw = lerpYawLocal(this.wallFromYaw, this.wallToYaw, t);
      return;
    }

    // 拘束が解けたあと、壁際からレーンへ戻る。
    if (this.wallReturn > 0) {
      this.wallReturn = Math.max(0, this.wallReturn - dt);
      const targetZ = this.target ? this.target.position.z : 0;
      const t = Mathf.clamp01(this.wallReturn / WallReturnSeconds);
      const eased = Mathf.smoothStep(0, 1, t);

      // X も正面の間合いへ戻す。壁の前では彼女と同じ x に立っているので、そのままレーンへ戻すと体が重なる。
      const facing = this.target && Math.abs(this.target.forward.x) > 0.01 ? sgn(this.target.forward.x) : 1;
      const stopX = this.target ? this.target.position.x + facing * C.PinMinDistance : this.pos.x;
      this.pos.x = Mathf.lerp(stopX, this.wallReturnX, eased);
      this.pos.z = Mathf.lerp(targetZ, this.wallReturnZ, eased);
      return;
    }

    // 誰かが壁押さえつけしている間、他の敵はレーン（z=0）に留める。彼女の z に合わせると、全員が壁の前に押し寄せて壁へめり込む。
    // ただし二体がかりのアシストは、彼女の横（壁際）に付くので除外する。
    const grapple = this.hold;
    if (grapple && grapple.isGrappled && grapple.isWallPin && grapple.captor !== this && !this.isWallAssisting) {
      this.pos.z = 0;
      return;
    }

    // 二体がかりのアシストは、Update 側が彼女の正面側の持ち場を決める。ここで彼女の z に合わせると、持ち場（正面）へ寄れない。
    if (this.isWallAssisting) return;
    // トドメ回避中は「彼女の z に合わせる」を上書きして奥行きへ退く。
    if (this.evadeActive || this.evadeOffset > 0.001 || Math.abs(this.evadeLateral) > 0.001) {
      if (this.evadeTargetOffset > 0 || Math.abs(this.evadeTargetLateral) > 0.001) {
        this.evadeOffset = Mathf.moveTowards(this.evadeOffset, this.evadeTargetOffset, dt * 3);
        this.evadeLateral = Mathf.moveTowards(this.evadeLateral, this.evadeTargetLateral, dt * 2);
        const anchor = this.target;
        if (anchor) {
          this.pos.z = anchor.position.z + this.evadeOffset;
          this.pos.x = anchor.position.x + this.evadeLateral;
        }
      } else {
        const to = this.evadeReturnPos.clone().sub(this.pos);
        const step = dt * 2.5;
        if (to.length() <= step) this.pos.copy(this.evadeReturnPos);
        else this.pos.addScaledVector(to.normalize(), step);
        if (this.pos.distanceTo(this.evadeReturnPos) < 0.01) this.evadeActive = false;
      }
      return;
    }

    if (!this.target || this.world.groundMountOwns?.(this)) return;
    this.pos.z = this.target.position.z;
  }

  // ------------------------------------------------------------------ 次の段で移すもの（EnemyBrain.Attack / AttackSelection / Lifecycle / Grapple / Presentation）
  // ------------------------------------------------------------------ 攻撃の抽選・予備動作・判定（AttackSelection / Attack）
  /** 攻撃を始める（抽選・トークン・予備動作へ）。EnemyBrain.Grapple.TryBeginAttack。 */
  protected tryBeginAttack(distance: number): boolean {
    const player = this.player, target = this.target;
    if (!player || player.isDead || !target) return false;

    // 回り込み直後は反対を向いていることがある。予備動作中は旋回を固定するので、
    // 向き直る前に攻撃を始めると必ず空振りになる（C# の 0.9）。
    const facingTarget = target.position.clone().sub(this.pos);
    facingTarget.y = 0;
    const facing = this.forward;
    if (facingTarget.lengthSq() < 0.0001 || facing.lengthSq() < 0.0001 ||
      facing.dot(facingTarget.normalize()) < 0.9) return false;

    if (this.now < this.attackReadyAt) return false;

    const grapple = this.hold;
    const force = this.forceGrab;
    let pin = false, bearHug = false;
    const fromBehind = this.isBehindPlayer();
    let id: AttackId;

    if (grapple && !grapple.isGrappled && fromBehind && distance <= this.rangeOf(AttackId.Grab) &&
      this.now >= this.grabReadyAt && (!this.hasLast || this.lastAttack !== AttackId.Grab) &&
      this.world.random() < 0.65) {
      id = AttackId.Grab;
    } else if (this.pinOrder && this.canStartPin(distance)) {
      id = AttackId.Grab; pin = true;
    } else if (this.canStartBearHug(distance) && !this.canStartWallPin(distance) &&
      (this.bearHugOrder || this.world.random() < C.BearHugChance)) {
      id = AttackId.Grab; bearHug = true;
    } else if (this.canStartPin(distance)) {
      id = AttackId.Grab; pin = true;
    } else if (force && (!grapple || !grapple.isGrappled) && distance <= this.rangeOf(AttackId.Grab)) {
      this.forceGrab = false;
      id = AttackId.Grab;
    } else {
      const chosen = this.trySelectAttack(distance);
      if (chosen === null) return false;
      id = chosen;
    }

    if (this.group && !this.group.tryAcquireAttackToken(this)) return false;

    this.beginWindup(id);
    this.pinPending = pin;
    this.bearHugPending = bearHug;

    if (EnemyBrain.pinLog && !pin && this.canPin && this.now >= this.pinLogNextAt) {
      this.pinLogNextAt = this.now + 1;
      this.world.log?.(`[PinCheck] ${this.name} id=${id} dist=${distance.toFixed(2)} ` +
        `behind=${this.isBehindPlayer()} grappled=${!!grapple && grapple.isGrappled} ` +
        `tok=${this.hasAttackToken} sincePin=${(this.now - this.lastPinAt).toFixed(1)} ` +
        `range=${C.PinMinDistance.toFixed(2)}-${C.PinMaxDistance.toFixed(2)}`);
    }
    return true;
  }

  /** 押さえつけを始めてよいか（正面・間合い・クールダウン）。 */
  canStartPin(distance: number): boolean { return (this.canPin || this.pinOrder) && this.canStartFrontGrapple(distance); }
  /** 壁の近くで押さえつけられるか（ベアハッグ抽選から壁の機会を守る）。 */
  canStartWallPin(distance: number): boolean {
    return this.canStartPin(distance) && !!this.target && this.wallQuery?.find(this.target.position) != null;
  }
  /** ベアハッグを始めてよいか（全員使える）。 */
  canStartBearHug(distance: number): boolean { return this.canStartFrontGrapple(distance); }

  /** 正面から掴む技（Pin / BearHug）に共通の入口条件。 */
  private canStartFrontGrapple(distance: number): boolean {
    const player = this.player, target = this.target;
    if (!player || player.isDead || !target) return false;
    if (distance < C.PinMinDistance || distance > C.PinMaxDistance) return false;

    const grapple = this.hold;
    if (!grapple || grapple.isGrappled) return false;
    if (this.isBehindPlayer()) return false;

    const to = target.position.clone().sub(this.pos);
    to.y = 0;
    if (to.lengthSq() < 1e-4) return false;
    if (this.forward.dot(to.normalize()) < 0.6) return false;
    if (!this.pinOrder && this.now < this.lastPinAt + C.PinCooldown) return false;
    return true;
  }

  /** 距離と乱数で攻撃を選ぶ。直前と同じ攻撃は避け、同じ攻撃の 3 連続は禁止する。 */
  trySelectAttack(distance: number): AttackId | null {
    // 1 回目: 直前と同じ攻撃を除いた候補
    let count = this.collectCandidates(distance, true);
    if (count === 0) {
      // 2 回目: 2 連続までは許す（3 連続は絶対に作らない）
      if (this.hasLast && this.repeatCount >= 2) return null; // 間合い外か、3 連続になる。攻めずに回り込む
      count = this.collectCandidates(distance, false);
      if (count === 0) return null;
    }

    let total = 0;
    for (let i = 0; i < count; i++) total += this.candidateWeights[i];
    if (total <= 0) return null;

    let roll = this.world.random() * total;
    let pick = count - 1;
    for (let i = 0; i < count; i++) {
      roll -= this.candidateWeights[i];
      if (roll <= 0) { pick = i; break; }
    }
    return this.candidateIds[pick];
  }

  /** 押さえつけの準備ができているとき、彼女の正面へ回り込む。背後にいると CanStartPin が通らず、羽交い締めばかりになる（実測）。正面 1.0m まで歩いてから攻撃抽選に戻す。 */
  protected tryApproachForPin(dt = 1 / 60): boolean {
    if (!this.canPin && !this.pinOrder) return false;
    const player = this.player, target = this.target;
    if (this.isPinning || !player || player.isDead || !target) return false;

    const grapple = this.hold;
    if (!grapple || grapple.isGrappled) return false;

    // クールダウン中は回り込まない（ふだんどおり戦う）
    if (!this.pinOrder && this.now < this.lastPinAt + C.PinCooldown) return false;

    // すでに正面にいれば、通常の攻撃抽選（CanStartPin）に任せる
    const toEnemy = this.pos.clone().sub(target.position);
    toEnemy.y = 0;
    const playerForward = target.forward.clone();
    playerForward.y = 0;
    if (toEnemy.lengthSq() > 1e-4 && playerForward.lengthSq() > 1e-4 && playerForward.clone().normalize().dot(toEnemy.clone().normalize()) > 0.9) return false;

    const front = playerForward.lengthSq() > 1e-4 ? playerForward.normalize() : new THREE.Vector3(1, 0, 0);
    const goal = target.position.clone().addScaledVector(front, 1.0);
    const dir = goal.sub(this.pos);
    dir.y = 0;
    if (dir.lengthSq() < 0.04) return false;

    this.move(dir.normalize(), dt, this.moveSpeed * 0.9);
    return true;
  }

  /** この敵が、プレイヤーの背中側にいるか。 */
  protected isBehindPlayer(): boolean {
    if (!this.player || !this.target) return false;
    return this.target.forward.dot(this.pos.clone().sub(this.target.position)) < -0.25;
  }

  private collectCandidates(distance: number, excludeLast: boolean): number {
    let count = 0;

    // すでに誰かが掴んでいるなら、掴みは選ばない（二重に掴めない）
    const grapple = this.player ? this.hold : null;
    const alreadyGrappled = !!grapple && grapple.isGrappled;

    for (let i = 0; i < 4; i++) {
      const id = i as AttackId;
      if (distance > this.rangeOf(id)) continue;
      if (id === AttackId.Grab && (alreadyGrappled || this.now < this.grabReadyAt)) continue;
      // 掴みは背後からだけ（羽交い締め）。正面からの掴みは無い。
      if (id === AttackId.Grab && !this.isBehindPlayer()) continue;
      if (excludeLast && this.hasLast && this.lastAttack === id) continue;

      this.candidateIds[count] = id;
      this.candidateWeights[count] = this.weightOf(id);
      count++;
    }
    return count;
  }

  /** 役割ごとの攻撃の重み。掴み役は掴み、打撃役は速い打ち、道具役は弱め。 */
  weightOf(id: AttackId): number {
    switch (this.role) {
      case EnemyRole.Grappler:
        return [0.8, 1.0, 0.9, 1.6][id] ?? 0;
      case EnemyRole.Striker:
        return [1.6, 1.2, 0.7, 0.25][id] ?? 0;
      default:
        return [0.9, 0.5, 0.5, 0.4][id] ?? 0;
    }
  }

  beginWindup(id: AttackId): void { this.beginAttackWindup(id, false); }

  /**
   * 予備動作に入る。zoneOverride はこの一振りだけ狙いを固定する（タッグ技は呼び出し側が狙いを決めて渡す）。
   * forceZone を一時的に書き換える方式だと、起動引数で入れた値が最初のタッグ技で消えてしまう。
   */
  protected beginAttackWindup(id: AttackId, fromThrow: boolean, zoneOverride: PunchZone | null = null): void {
    this.currentAttack = id;
    this.clearTransientAttackState();
    this.grabAdvance = 0;

    const data = this.dataOf(id);
    if (data) data.damage = Math.max(0, this.damageOf(id)); // 設定の値をそのまま反映する

    this.run = {
      id, data, range: this.rangeOf(id),
      windup: fromThrow ? 0.12 : Math.max(0.05, this.windupOf(id) * this.roleWindupScale),
      fromHeldThrow: fromThrow,
    };

    this.timer = this.run.windup;
    this.windupProgress = 0;

    // 狙いを決める。崩しは腹、素早い一撃は顔寄り、重い一撃は腹寄り。
    // 「この一振りだけの指定」→「検証用の固定」→「抽選」の順で効かせる。
    const S = this.settings;
    this.zone = zoneOverride ?? this.forceZone ?? (
      id === AttackId.Jab ? (this.world.random() < S.JabFaceChance ? PunchZone.Face : PunchZone.Body)
        : id === AttackId.Heavy ? (this.world.random() < S.HeavyFaceChance ? PunchZone.Face : PunchZone.Body)
          : id === AttackId.Break ? PunchZone.Body : PunchZone.Face);

    if (this.hasLast && this.lastAttack === id) {
      this.repeatCount++;
    } else {
      this.lastAttack = id;
      this.repeatCount = 1;
      this.hasLast = true;
    }

    this.phase = EnemyPhase.Windup;

    // 攻撃は画面の左右（ベルト軸）へ出す。旋回の途中で殴り始めても、予備動作から振り抜きまで斜めを向いたまま固まらないよう、ここで向きを揃える。
    this.snapToLaneFacing();

    // 投げから続けて打つ一発目は、伸ばした手からすぐ拳へつなぐ。
    if (fromThrow) return;

    this.showTelegraph();
    this.applyTelegraphVisual(0);

    // 予備動作の合図。背中側から来ても音で分かるようにする
    this.playSfx(id === AttackId.Heavy ? 'tellHeavy' : 'tell', id === AttackId.Heavy ? 0.75 : 0.55);
  }

  /** この敵の効果音。位置を持たせて「どこから鳴ったか」が分かるようにする。 */
  sfx?: (id: 'tell' | 'tellHeavy' | 'swing' | 'impact', volume: number) => void;
  protected playSfx(id: 'tell' | 'tellHeavy' | 'swing' | 'impact', volume: number): void { this.sfx?.(id, volume); }

  protected dataOf(id: AttackId): AttackData | null {
    switch (id) {
      case AttackId.Heavy: return this.heavy;
      case AttackId.Break: return this.breakAtk;
      case AttackId.Grab: return this.grab;
      default: return this.jab;
    }
  }

  /** 見た目の拳が届く距離に合わせる。設定の値（1.45 / 1.70 / 1.55）をそのまま使うと、届かない距離から振って空振りする（実測: Jab は 1.25m まで）。 */
  rangeOf(id: AttackId): number {
    const S = this.settings;
    switch (id) {
      case AttackId.Jab: return Math.min(S.JabRange > 0 ? S.JabRange : S.AttackRange, MaxJabReach);
      case AttackId.Heavy: return Math.min(S.HeavyRange > 0 ? S.HeavyRange : S.AttackRange, MaxHeavyReach);
      case AttackId.Break: return Math.min(S.BreakRange > 0 ? S.BreakRange : S.AttackRange, MaxBreakReach);
      // 掴みは「攻撃を始める間合い（EngageDistance）」で必ず選べるようにする。GrabRange が EngageDistance より狭いと、間合いに入った瞬間に掴みが候補から外れる。
      case AttackId.Grab: return Math.max(S.GrabRange > 0 ? S.GrabRange : S.AttackRange, this.engageDistance);
      default: return S.AttackRange;
    }
  }

  windupOf(id: AttackId): number {
    const S = this.settings;
    switch (id) {
      case AttackId.Jab: return this.jabSeconds > 0 ? this.jabSeconds : S.WindupSeconds;
      case AttackId.Heavy: return S.HeavySeconds > 0 ? S.HeavySeconds : S.WindupSeconds;
      case AttackId.Break: return S.BreakSeconds > 0 ? S.BreakSeconds : S.WindupSeconds;
      case AttackId.Grab: return S.GrabSeconds > 0 ? S.GrabSeconds : S.WindupSeconds;
      default: return S.WindupSeconds;
    }
  }

  damageOf(id: AttackId): number {
    const S = this.settings;
    switch (id) {
      case AttackId.Jab: return S.JabDamage;
      case AttackId.Heavy: return S.HeavyDamage;
      case AttackId.Break: return S.BreakDamage;
      case AttackId.Grab: return S.GrabDamage;
      default: return 0;
    }
  }

  /** AttackLibrary の定義を元に、ダメージだけ持ち替えた 4 種を作る。 */
  private buildAttacks(): void {
    const S = this.settings;
    this.jab = AttackLibrary.light(); this.jab.id = 'enemy_jab'; this.jab.damage = Math.max(0, S.JabDamage);
    this.heavy = AttackLibrary.heavy(); this.heavy.id = 'enemy_heavy'; this.heavy.damage = Math.max(0, S.HeavyDamage);
    this.breakAtk = AttackLibrary.breakAttack(); this.breakAtk.id = 'enemy_break'; this.breakAtk.damage = Math.max(0, S.BreakDamage);
    // 掴み。ダメージは低く、当たったらレバガチャ（PlayerGrapple）に移る
    this.grab = AttackLibrary.grappleAttack(); this.grab.id = 'enemy_grab'; this.grab.damage = Math.max(0, S.GrabDamage);
  }


  protected tickWindup(dt: number): void {
    // 掴みと投げは、手を伸ばす段階でだけ踏み込む。
    this.timer -= dt;

    const total = Math.max(0.05, this.run.windup);
    const t = 1 - Mathf.clamp01(this.timer / total);
    this.windupProgress = t;
    if (this.isPreparingGrab) this.stepIntoGrab(1 - Mathf.clamp01((this.timer + dt) / total), t);
    this.applyTelegraphVisual(t);

    if (this.timer <= 0) {
      // フェイント: 予備動作まで見せてから振らずに引く。踏み込ませて空振りさせるための揺さぶり。1 回の接近につき 1 度だけ。
      // 羽交い締め中は構えを途中で引かない。タッグ技も必ず振る。
      const g = this.hold;
      const rearHold = !!g && g.isGrappled && g.kind === GrappleKind.Back;
      if (!this.tagPunchPending && this.run.id !== AttackId.Grab && !this.feinted && !rearHold &&
        this.feintChance > 0 && this.world.random() < this.feintChance) {
        this.feinted = true;
        this.hideTelegraph();
        this.windupProgress = 0;
        this.attackReadyAt = this.now + Math.max(0.1, this.settings.FeintDelaySeconds);
        this.releaseToken();
        this.phase = EnemyPhase.Chase;
        this.world.log?.(`[Enemy] feint ${this.name}`);
        return;
      }
      this.phase = EnemyPhase.Attack;
    }
  }

  /** 判定を出す瞬間。1 フレームだけ Attack に滞在する。 */
  protected strike(distance: number): void {
    const player = this.player, target = this.target;
    // 予備動作が終わった直後でも、別の敵に倒されたり掴まれたりすることがある。
    if ((player && player.isDown) || this.isRedundantGrab()) { this.cancelWindup(); return; }

    this.hideTelegraph();

    // ここで実際に振ったので、次の接近ではまたフェイントを選べる
    this.feinted = false;

    // 振り抜きの風切り音。当たったかどうかとは別に、振ったことは必ず鳴らす
    this.playSfx('swing', 0.85);

    let grabbed = false;
    const grapple = this.hold;
    const S = this.settings;

    if (player && !player.isDead && this.run.data && target) {
      const strikeRange = this.isPreparingHeldThrow ? HeldThrowReach + HeldThrowContactTolerance
        : this.run.id === AttackId.Grab ? (this.wristPullPending ? WristPullReach : GrabContactRange)
          : this.run.range + S.StrikeTolerance;
      if (distance <= strikeRange) {
        if (this.isPreparingHeldThrow) {
          this.landHeldThrow();
        } else if (this.run.id === AttackId.Grab) {
          const toPlayer = target.position.clone().sub(this.pos);
          toPlayer.y = 0;
          if (this.forward.dot(toPlayer.normalize()) >= 0.7) {
            const wl = this.world.wristLock;
            if (this.role === EnemyRole.Tools && wl && (wl.force || this.world.random() < wl.chance)) {
              grabbed = wl.tryAttach(this);
              if (!grabbed) grabbed = this.tryGrab();
            } else {
              grabbed = this.pinPending ? this.tryPin() : this.bearHugPending ? this.tryBearHug() : this.tryGrab();
            }
          }
        } else if (this.punchTouchesPlayer()) {
          player.lastHitZone = this.zone;
          const bellyDamage = this.tagPunchPending && this.zone === PunchZone.Body ? C.HeldBellyPunchDamage : 0;
          player.receiveHit(this.state, this.run.data, { position: { x: this.pos.x, y: this.pos.y, z: this.pos.z }, brain: this }, bellyDamage, this.tagPunchPending);

          // タッグ腹パンは、当たった瞬間から拳を腹に押し込む。外れた／別の部位なら押し込まない（空振りで腕だけ残ると不自然）。
          if (this.bellyPunchPendingHold > 0 && this.zone === PunchZone.Body) {
            this.punchPoseHoldTotal = this.bellyPunchPendingHold;
            this.punchPoseHoldSeconds = this.bellyPunchPendingHold;
          }
        } else if (this.hitLog || (grapple && grapple.isGrappled)) {
          this.world.log?.(`[StrikeMiss] ${this.name} tag=${this.tagPunchPending} zone=${PunchZone[this.zone]} dist=${distance.toFixed(2)} range=${this.run.range.toFixed(2)}`);
        }
      } else if (this.hitLog || (grapple && grapple.isGrappled)) {
        this.world.log?.(`[StrikeMiss] ${this.name} out-of-range tag=${this.tagPunchPending} dist=${distance.toFixed(2)} range=${this.run.range.toFixed(2)}+${S.StrikeTolerance.toFixed(2)}`);
      }
    }

    // この一振りで予約は使い切る。次の通常攻撃に持ち越さない。
    this.bellyPunchPendingHold = 0;
    this.tagPunchPending = false;
    this.heldThrowCaptor = null;
    this.pinPending = false;
    this.bearHugPending = false;
    this.wristPullPending = false;
    if (!grabbed) this.clearGrappleState();

    this.punchVisualTimer = this.run.id === AttackId.Grab ? 0 : 0.18;
    this.phase = EnemyPhase.Recover;

    // 掴んだときは「相手がもがき終わるまで」硬直を伸ばす。ここで上書きすると 0.7 秒で手を離してしまい、掴みポーズも消える。
    this.timer = grabbed ? (this.isBearHugging ? C.BearHugLimitSeconds : C.GrappleLimitSeconds) + 0.2 : Math.max(0, S.RecoverSeconds);
    this.isHolding = grabbed;
    if (grabbed) {
      this.forceGrab = false;
      this.grabReadyAt = this.now + 7.2;
      this.releaseToken();
    }
  }

  /** 投げ（羽交い締め中の彼女を、別の敵が正面から引き込んで腹パン体勢にする）を始める。 */
  tryStartHeldThrow(positioned = false): boolean {
    if (!this.isActiveAndEnabled || !this.isAlive || this.isRising || this.isHolding || (this.isHandOffLocked && !positioned) ||
      this.phase === EnemyPhase.Windup || this.phase === EnemyPhase.Attack || this.phase === EnemyPhase.Stagger) return false;

    const player = this.player, target = this.target;
    if (!player || player.isDead || player.isDown || !target) return false;
    if (!this.canTargetHeldThrow()) return false;

    const toPlayer = target.position.clone().sub(this.pos);
    toPlayer.y = 0;
    if (toPlayer.length() > this.rangeOf(AttackId.Grab) || this.forward.dot(toPlayer.normalize()) < 0.6 || !this.tryReserveTagPunchToken()) return false;

    this.beginWindup(AttackId.Grab);
    this.heldThrowCaptor = this.hold!.captor;
    return true;
  }

  private canTargetHeldThrow(): boolean {
    const g = this.hold, target = this.target;
    if (!g || !g.isGrappled || g.isHandingOff || g.kind !== GrappleKind.Back || !g.captor || !g.captor.isAlive || g.captor === this || !target) return false;
    const fromPlayer = this.pos.clone().sub(target.position);
    fromPlayer.y = 0;
    return target.forward.dot(fromPlayer.normalize()) > 0.55;
  }

  private stepIntoGrab(previous: number, progress: number): void {
    // 手首の輪の引き寄せは踏み込まない。その場で輪を掴み、彼女の方を手前へ引き込む（踏み込むと引き寄せる距離が通常の掴みと変わらなくなった。実測 1.90m → 1.38m）。
    if (this.wristPullPending) return;

    const before = Mathf.smoothStep(0, 1, Mathf.inverseLerp(0.45, 1, previous));
    const after = Mathf.smoothStep(0, 1, Mathf.inverseLerp(0.45, 1, progress));
    if (after <= before || !this.target) return;

    const toPlayer = this.target.position.clone().sub(this.pos);
    toPlayer.y = 0;
    if (toPlayer.lengthSq() < 0.0001) return;

    const direction = toPlayer.clone().normalize();
    const heldThrow = this.isPreparingHeldThrow;
    if (!heldThrow && (this.isBehindPlayer() === this.isPreparingFrontGrab || this.forward.dot(direction) < 0.7)) return;

    const reach = heldThrow ? HeldThrowReach : GrabReach;
    const maxStep = heldThrow ? 0.60 : 0.52;
    const distance = Math.max(0, toPlayer.length() - reach);
    const step = Math.min(distance, maxStep * (after - before));
    this.pos.addScaledVector(direction, step);
    this.grabAdvance += step;
    if (heldThrow) this.yaw = Math.atan2(direction.x, direction.z);
  }

  private landHeldThrow(): void {
    // 投げはダメージを与える一撃ではなく、腹パン体勢（腹を差し出す）への移行。ReceiveHit は通さない：
    // ひるみ・スタン・痛み表情・ヒットストップ・揺れを出さないため。彼女は引き込まれて体勢を変え、そのまま最初の腹パンを待つ。
    this.heldThrowPullUntil = this.now + HeldThrowPullSeconds;
    this.playSfx('tell', 0.6);
    this.hold?.notifyHeldThrowLanded(this);
  }

  /** Attack の前フレームで描いた拳の位置を使い、見えていない距離での命中を防ぐ。拳は狙いの座標（顔 / 腹）へ向けて振られているので、その座標への近さで当たりを取る。 */
  private punchTouchesPlayer(): boolean {
    const fist = this.world.fist?.(this, this.usesLeftPunch) ?? null;
    const target = this.target;
    if (!fist || !this.player || !target) return false;
    const aim = this.world.punchTarget?.(this.zone, this.bodyTargetBias)
      ?? target.position.clone().add(new THREE.Vector3(0, this.zone === PunchZone.Face ? 1.35 : 0.95, 0));
    const toPlayer = target.position.clone().sub(this.pos);
    toPlayer.y = 0;
    if (this.forward.dot(toPlayer) <= 0) return false;
    const gap = fist.distanceTo(aim);
    return gap <= Math.max(0.05, this.settings.PunchHitRadius);
  }

  /** 検証用: 拳と狙いの距離をログに出す。 */
  hitLog = false;

  // ------------------------------------------------------------------ 掴み・押さえつけ・ベアハッグ（EnemyBrain.Grapple）

  /** 掴みが当たったとき。背後に回れているときだけ。走って逃げる彼女には足首を狙う。 */
  protected tryGrab(): boolean {
    const grapple = this.player ? this.hold : null;
    if (!grapple || grapple.isGrappled || !this.isBehindPlayer()) return false;

    let kind = GrappleKind.Back;
    const forced = EnemyBrain.forcedGrabKind;
    if (forced !== null) kind = forced;
    else if (this.player?.isMoving && this.world.random() < this.ankleChance) kind = GrappleKind.AnkleGrab;

    return grapple.beginContact(this, kind);
  }

  /** RyonaConfig.Grapple.AnkleChance（設定から取得）。 */
  private get ankleChance(): number {
    return this.world.ankleChance ?? RyonaConfig.instance.Grapple.AnkleChance;
  }

  /** ピンポンの起点。胸を突くタッグ技の風を開始する。 */
  tryStartPinballPunch(windupScale = 1, scripted = false): boolean {
    if (!this.isActiveAndEnabled || this.phase === EnemyPhase.Dead || this.phase === EnemyPhase.Windup ||
      this.phase === EnemyPhase.Attack || this.phase === EnemyPhase.Stagger || this.isRising ||
      !this.player || this.player.isDead) return false;
    if (scripted && this.group) this.group.forceAcquireAttackToken(this);
    else if (this.group && !this.group.tryAcquireAttackToken(this)) return false;

    this.beginAttackWindup(AttackId.Jab, false, PunchZone.Body);
    if (Math.abs(windupScale - 1) > 0.001) {
      this.run.windup *= windupScale;
      this.timer = this.run.windup;
    }
    this.tagPunchPending = true;
    this.tagPunchSwing = true;
    return true;
  }

  /** 拘束中の彼女へタッグ技のジャブを開始する（狙いは腹 or 顔）。 */
  tryStartTagPunch(zone: PunchZone, allowRecover = false, holdPoseSeconds = 0,
    forceLeft: boolean | null = null, forcePower = 1, windupScale = 1): boolean {
    return this.startTagPunch(zone, allowRecover, holdPoseSeconds, false, forceLeft, forcePower, windupScale);
  }

  /** 投げ直後の一発。fromThrow のときは役割の倍率を外さない。 */
  tryStartOpeningPunch(zone: PunchZone, holdPoseSeconds: number, forcePower = 1, forceLeft: boolean | null = null): boolean {
    return this.isActiveAndEnabled && this.startTagPunch(zone, true, holdPoseSeconds, zone === PunchZone.Body, forceLeft, forcePower);
  }

  private startTagPunch(zone: PunchZone, allowRecover: boolean, holdPoseSeconds: number, fromThrow: boolean,
    forceLeft: boolean | null, forcePower: number, windupScale = 1): boolean {
    if (this.phase === EnemyPhase.Dead || this.phase === EnemyPhase.Windup ||
      this.phase === EnemyPhase.Attack || this.phase === EnemyPhase.Stagger || this.isRising) return false;
    if (this.phase === EnemyPhase.Recover && !allowRecover) return false;
    if (!this.player || this.player.isDead || !this.target) return false;

    const grapple = this.hold;
    if (!grapple || !grapple.isGrappled || grapple.isHandingOff || grapple.captor === this) return false;

    const to = this.target.position.clone().sub(this.pos);
    to.y = 0;
    const distance = to.length();
    if (distance > this.rangeOf(AttackId.Jab) + 0.25) return false;
    const facing = this.forward;
    if (to.lengthSq() < 0.0001 || facing.lengthSq() < 0.0001 || facing.dot(to.normalize()) < 0.85) return false;

    if (this.group && !this.group.tryAcquireAttackToken(this)) return false;

    this.beginAttackWindup(AttackId.Jab, fromThrow, zone);
    if (!fromThrow) {
      this.run.windup = Math.max(0.05, this.windupOf(AttackId.Jab));
      this.timer = this.run.windup;
    }
    if (Math.abs(windupScale - 1) > 0.001) {
      this.run.windup *= windupScale;
      this.timer = this.run.windup;
    }

    this.bellyPunchPendingHold = zone === PunchZone.Body ? Math.max(0, holdPoseSeconds) : 0;
    this.tagPunchPending = true;
    this.tagPunchSwing = true;
    this.tagBellyLeftOverride = zone === PunchZone.Body ? forceLeft : null;
    // カメラ側が右なら左手。C# の Camera.main 相当は注入から取る（無ければ forceLeft のみ）。
    const camRight = this.world as { cameraRightOf?(enemy: EnemyBrain): number | null };
    const right = camRight.cameraRightOf?.(this) ?? null;
    this.tagFaceLeft = zone === PunchZone.Face &&
      (forceLeft ?? (right !== null && right > 0));
    this.tagFacePowerValue = Mathf.clamp(forcePower, 0.6, 1.95);
    this.world.log?.(`[HeldPunch] order ${this.name} zone=${zone} dist=${distance.toFixed(2)} ` +
      `pos=(${this.pos.x.toFixed(2)},${this.pos.z.toFixed(2)}) side=${this.usesLeftPunch ? 'L' : 'R'} power=${this.tagFacePowerValue.toFixed(2)}`);
    return true;
  }

  /** 引き渡しで拘束を受け持つ（EnemyBrain.Grapple.TakeOverHold）。 */
  takeOverHold(seconds: number): void {
    this.absorbLungeOffset();
    this.isHolding = true;
    this.hideTelegraph();
    this.currentAttack = AttackId.Grab;
    this.timer = Math.max(0.5, seconds);
    this.phase = EnemyPhase.Recover;
    this.releaseToken();

    const grapple = this.hold;
    const pin = !!grapple && grapple.kind === GrappleKind.Pin;
    this.isPinning = pin;
    this.pinKneesLeft = pin ? Math.max(1, C.PinKneeCount) : 0;
    this.pinNextKneeAt = pin ? this.now + C.FrontGrappleEscapeSeconds : 0;
    this.endCatch();

    if (this.target) {
      const look = this.target.position.clone().sub(this.pos);
      look.y = 0;
      if (look.lengthSq() > 1e-4) this.yaw = Math.atan2(look.x, look.z);
    }
    this.world.log?.(`[HandOff] ${this.name} が拘束を受け持つ ${seconds.toFixed(1)}s pin=${pin}`);
  }

  /** 手首ロック中の彼女を、正面から手首の輪を掴んで引き寄せる。 */
  tryStartWristPull(windupSeconds: number): boolean {
    if (!this.isActiveAndEnabled || this.role === EnemyRole.Tools || !this.player || this.player.isDead || this.player.isDown) return false;
    if (this.phase === EnemyPhase.Dead || this.phase === EnemyPhase.Windup || this.phase === EnemyPhase.Attack ||
      this.phase === EnemyPhase.Stagger || this.isRising || this.isHolding || this.isHandOffLocked) return false;
    const grapple = this.hold, target = this.target;
    if (!grapple || grapple.isGrappled || grapple.isHandingOff || !target || this.isBehindPlayer()) return false;

    const to = target.position.clone().sub(this.pos);
    to.y = 0;
    const distance = to.length();
    if (distance < C.PinMinDistance || distance > WristPullReach) return false;
    if (this.group && !this.group.tryAcquireAttackToken(this)) return false;

    this.yaw = Math.atan2(to.x, to.z);
    this.beginWindup(AttackId.Grab);
    this.run.windup = Math.max(0.1, windupSeconds);
    this.timer = this.run.windup;
    this.pinPending = true;
    this.bearHugPending = false;
    this.wristPullPending = true;
    this.world.log?.(`[WristPull] windup ${this.name} dist=${distance.toFixed(2)} strikeIn=${this.timer.toFixed(2)}`);
    return true;
  }

  /** 頭突きで押し返されて潰れる。 */
  counterWristPull(staggerSeconds: number): void {
    if (!this.wristPullPending) return;
    this.world.log?.(`[WristPull] countered ${this.name}`);
    this.forceStagger(staggerSeconds);
  }

  /** 傍観者が構えを途中でやめ、少し攻撃を控える。 */
  cancelBystanderWindup(holdSeconds: number): void {
    if (this.phase === EnemyPhase.Windup && !this.isHolding && !this.tagPunchPending &&
      !this.isPreparingHeldThrow && !this.isPinning && !this.isBearHugging) this.cancelWindup();
    this.holdFire(holdSeconds);
  }

  /** 正面の掴み（Pin / BearHug）を開始する共通部分。 */
  private tryBeginFrontGrapple(kind: GrappleKind, pull = false): { ok: boolean; distance: number } {
    const grapple = this.player ? this.hold : null;
    if (!grapple || grapple.isGrappled || this.isBehindPlayer() || !this.target) return { ok: false, distance: 0 };
    const to = this.target.position.clone().sub(this.pos);
    to.y = 0;
    const distance = to.length();
    const started = pull ? grapple.beginPull(this, kind) : grapple.beginContact(this, kind);
    if (!started) return { ok: false, distance: 0 };
    this.lastPinAt = this.now;
    this.pinOrder = false;
    this.bearHugOrder = false;
    return { ok: true, distance };
  }

  /** 押さえつけが当たったとき。壁の近くなら壁押さえつけへ。 */
  protected tryPin(): boolean {
    const player = this.player, target = this.target;
    let site: WallPinSite | null = null;
    if (player && target && !this.wristPullPending && !this.world.noWallPin) site = this.wallQuery?.find(target.position) ?? null;
    if (site) return this.tryWallPin(site);

    const r = this.tryBeginFrontGrapple(GrappleKind.Pin, this.wristPullPending);
    if (!r.ok) return false;
    this.clearGrappleState();
    this.isPinning = true;
    this.pinKneesLeft = Math.max(1, C.PinKneeCount);
    this.pinNextKneeAt = this.now + C.FrontGrappleEscapeSeconds;
    this.world.log?.(`[Pin] begin ${this.name} dist=${r.distance.toFixed(2)} knees=${this.pinKneesLeft}`);
    return true;
  }

  /** 壁へ押し出して押さえつける（C# の TryWallPin）。 */
  private tryWallPin(site: WallPinSite): boolean {
    const grapple = this.player ? this.hold : null;
    const target = this.target;
    if (!grapple || grapple.isGrappled || !target) return false;

    // Unity と同じく、彼女のカプセル半径より少し離して髪と上体を壁へ入れない。
    const playerRadius = 0.46;
    // 0.38 では壁面の手首（腕の長さ約 0.55m）に敵の腕が届かず、拳が浮いて見えた。押さえつけは密着するものなので詰める。
    const captorGap = 0.24;
    const playerZ = site.faceZ - playerRadius;
    const captorZ = playerZ - captorGap;
    const playerSpot = new THREE.Vector3(target.position.x, target.position.y, playerZ);
    const captorSpot = new THREE.Vector3(target.position.x, this.pos.y, captorZ);

    this.wallFromPos.copy(this.pos);
    this.wallToPos.copy(captorSpot);
    this.wallFromYaw = this.yaw;
    this.wallToYaw = 0; // +Z を向く（壁の方へ）

    this.clearGrappleState();
    this.isPinning = true;
    this.isWallPinning = true;
    this.wallReturn = 0;

    this.world.beginWallPin?.(this, playerSpot, Math.PI, new THREE.Vector3(0, 0, -1), site.faceZ, site);
    this.lastPinAt = this.now;
    this.pinOrder = false;
    this.bearHugOrder = false;
    this.pinKneesLeft = Math.max(1, C.PinKneeCount);
    this.pinNextKneeAt = this.now + C.FrontGrappleEscapeSeconds;
    this.world.log?.(`[WallPin] begin ${this.name} x=${target.position.x.toFixed(2)} ` +
      `playerZ=${playerZ.toFixed(2)} captorZ=${captorZ.toFixed(2)} wall=${site.name ?? ''}`);
    return true;
  }

  /** ベアハッグが当たったとき。膝は入れず、一定間隔で締め付ける。 */
  protected tryBearHug(): boolean {
    const r = this.tryBeginFrontGrapple(GrappleKind.BearHug);
    if (!r.ok) return false;
    this.clearGrappleState();
    this.isBearHugging = true;
    this.isHolding = true;
    this.squeezeNextAt = this.now + C.FrontGrappleEscapeSeconds;
    this.world.log?.(`[BearHug] begin ${this.name} dist=${r.distance.toFixed(2)}`);
    return true;
  }

  // ------------------------------------------------------------------ 掴んだあとの追撃（膝・締め・壁の打撃）
  /** ベアハッグの締め付け。HP を少し削る（ダウンは狙わない）。 */
  protected doBearHugSqueeze(): void {
    const grapple = this.hold;
    if (!grapple || !grapple.isGrappled || grapple.captor !== this || grapple.kind !== GrappleKind.BearHug) return;
    if (!this.player || this.player.isDead) return;
    const squeeze = new AttackData({
      id: 'bearhug_squeeze', kind: AttackKind.Grapple, damage: Math.max(0, C.BearHugSqueezeDamage),
      partDamage: 0, targetPart: BodyPart.Torso, flinch: C.BearHugSqueezeFlinch,
      startupSeconds: 0, activeSeconds: 0, recoverySeconds: 0,
    });
    this.player.lastHitZone = PunchZone.Body;
    this.player.receiveHit(this.state, squeeze, { position: { x: this.pos.x, y: this.pos.y, z: this.pos.z }, brain: this });
    this.playSfx('impact', 0.55);
  }

  /** 押さえつけ中の膝蹴り。彼女は掴まれたままなので姿勢は崩れずダメージだけ入る。 */
  protected doPinKnee(): void {
    const grapple = this.hold;
    if (!grapple || !grapple.isGrappled || grapple.captor !== this || !this.player) return;
    const knee = new AttackData({
      id: 'pin_knee', kind: AttackKind.Light, damage: Math.max(0, C.PinKneeDamage),
      partDamage: 0, targetPart: BodyPart.Torso, flinch: 6,
      startupSeconds: 0, activeSeconds: 0, recoverySeconds: 0,
    });
    this.player.lastHitZone = PunchZone.Body;
    this.player.receiveHit(this.state, knee, { position: { x: this.pos.x, y: this.pos.y, z: this.pos.z }, brain: this }, C.HeldKneeBellyDamage);
    grapple.kickKnee();
    this.playSfx('impact', 0.85);
    this.world.log?.(`[Pin] knee ${this.name} left=${this.pinKneesLeft} hp=${this.player.state.hp.toFixed(0)}`);

    if (this.pinKneesLeft === 0 && grapple.captor === this) {
      if (grapple.isWallPin) grapple.hooks.endWallSplit?.();
      else this.world.tryPinChain?.(grapple);
    }
  }

  /** 二人がかりの腹パン 1 発。 */
  doWallSplitPunch(scale = 1, zone = PunchZone.Body): void {
    if (!this.player || this.player.isDead) return;
    const punch = new AttackData({
      id: 'wall_split_punch', kind: AttackKind.Light, damage: Math.max(0, C.WallSplitPunchDamage * scale),
      partDamage: 0, targetPart: BodyPart.Torso, flinch: 4 * scale,
      startupSeconds: 0, activeSeconds: 0, recoverySeconds: 0,
    });
    this.player.lastHitZone = zone;
    this.player.receiveHit(this.state, punch, { position: { x: this.pos.x, y: this.pos.y, z: this.pos.z }, brain: this },
      zone === PunchZone.Body ? C.WallSplitPunchBelly * scale : 0);
    this.playSfx('impact', Mathf.clamp01(0.7 + 0.1 * scale));
    this.world.log?.(`[WallSplit] punch ${this.name} hp=${this.player.state.hp.toFixed(0)} belly=${this.player.heldBellyDamage.toFixed(0)}`);
  }

  // ------------------------------------------------------------------ 壁のアシスト（二体目・三人目）
  /** 二体目として壁押さえつけに加わる。横の持ち場へ移動する。 */
  beginWallAssist(grapple: PlayerGrapple<any>): void {
    if (!grapple || !grapple.isWallPin) return;
    this.wallAssistHold = grapple;
    this.wallAssistReadyFlag = false;
    this.wallAssistSide = -1; // 彼女の右側（-X）
    this.isPinning = false;
    this.isHolding = false;
    this.stopFlanking();
    this.releaseToken();
    if (this.phase === EnemyPhase.Windup || this.phase === EnemyPhase.Attack) this.cancelWindup();
    this.world.log?.(`[WallSplit] assist ${this.name} side=${this.wallAssistSide}`);
  }

  /** 二体がかりを降りる。 */
  releaseWallAssist(): void {
    if (!this.wallAssistHold) return;
    this.wallAssistHold = null;
    this.wallAssistReadyFlag = false;
    this.holdFire(0.8);
    this.world.log?.(`[WallSplit] assist ${this.name} release`);
  }

  /** アシストが来なかったとき、拘束役の膝蹴りを再開する。 */
  resumePinKnees(): void {
    if (!this.isPinning) return;
    this.pinKneesLeft = Math.max(1, C.PinKneeCount);
    this.pinNextKneeAt = this.now + 0.25;
  }

  /** 二人・三人がかりで打つ側が立つ位置と、彼女へ体を開く向き。 */
  private resolveWallPunchSlot(hold: PlayerGrapple<any>, side: number): { spot: THREE.Vector3; yaw: number } {
    const her = hold.body.position;
    const forward = new THREE.Vector3(Math.sin(hold.body.yaw), 0, Math.cos(hold.body.yaw));
    const kneeWeight = hold.session.splitKick ? 0 : (this.wallQuery?.wallSplitKneeWeight(this) ?? 0);
    const faceStep = hold.session.splitKick ? 0 : (this.wallQuery?.wallSplitFaceStep(this) ?? 0);
    const kneeStep = Math.max(kneeWeight, faceStep);
    // 横は膝のときだけ詰める。顔パンで横へ詰めると、振りかぶった前腕がカメラと彼女の顔の間に横たわり、
    // 3 人がかりで顔が隠れる（実測: アシストが 524 コマ中 33 コマ隠した）。前へは膝・顔のどちらでも踏み込む。
    let gap = Mathf.lerp(C.WallSplitStandGap, C.WallSplitKneeGap, kneeWeight);
    let depth = Mathf.lerp(C.WallSplitStandFront, C.WallSplitKneeFront, kneeStep);
    const gangSlot = this.wallQuery?.tryGetWallGangSlot(this) ?? null;
    if (gangSlot) {
      gap = Mathf.lerp(gangSlot.lateral, C.WallSplitKneeGap, kneeWeight);
      depth = Mathf.lerp(gangSlot.depth, C.WallSplitKneeFront, kneeStep);
    }
    const spot = her.clone().addScaledVector(new THREE.Vector3(1, 0, 0), side * gap).addScaledVector(forward, depth);
    spot.y = this.pos.y;
    const look = her.clone().sub(spot);
    look.y = 0;
    const yaw = look.lengthSq() > 0.0004
      ? Math.atan2(look.x, look.z) - side * (15 * Math.PI / 180)
      : this.yaw;
    return { spot, yaw };
  }

  /** アシスト役の毎フレーム（待機 → 歩いて来る → 持ち場へ回り込む）。 */
  protected updateWallAssist(dt: number): void {
    const hold = this.wallAssistHold;
    if (!hold || !hold.isGrappled || !hold.isWallPin) { this.releaseWallAssist(); return; }

    let { spot, yaw } = this.resolveWallPunchSlot(hold, this.wallAssistSide);
    let speed = Math.max(2.4, this.moveSpeed * this.state.moveSpeedMultiplier);
    let turnRate = 10;

    const herFront = new THREE.Vector3(Math.sin(hold.body.yaw), 0, Math.cos(hold.body.yaw));
    const entrant = this.wallQuery?.third !== this;
    const waiting = entrant && !this.wallQuery?.splitStarted && !this.wallQuery?.isWallEntranceWalking;
    if (waiting) {
      spot = hold.body.position.clone()
        .addScaledVector(RightVec, this.wallAssistSide * WallEntranceWaitLateral)
        .addScaledVector(herFront, WallEntranceWaitFront);
      spot.y = this.pos.y;
      const look = hold.body.position.clone().sub(spot);
      look.y = 0;
      if (look.lengthSq() > 0.0004) yaw = Math.atan2(look.x, look.z);
    } else if (entrant && this.wallQuery?.isWallEntranceCalled && this.wallAssistReadyFlag && (this.wallQuery?.splitWeightR ?? 0) <= 0.001) {
      spot = hold.body.position.clone()
        .addScaledVector(RightVec, this.wallAssistSide * WallEntranceGrabLateral)
        .addScaledVector(herFront, WallEntranceGrabFront);
      spot.y = this.pos.y;
      const toHer = hold.body.position.clone().sub(spot);
      toHer.y = 0;
      if (toHer.lengthSq() > 0.0004) yaw = Math.atan2(toHer.x, toHer.z);
      speed = WallEntranceWalkSpeed;
    } else if (entrant && this.wallQuery?.isWallEntranceCalled && !this.wallAssistReadyFlag) {
      spot = hold.body.position.clone()
        .addScaledVector(RightVec, this.wallAssistSide * WallEntranceGrabLateral)
        .addScaledVector(herFront, WallEntranceGrabFront);
      spot.y = this.pos.y;
      const toHer = hold.body.position.clone().sub(spot);
      toHer.y = 0;
      if (toHer.lengthSq() > 0.0004) yaw = Math.atan2(toHer.x, toHer.z);
      speed = WallEntranceWalkSpeed;
      turnRate = 6;
      const travel = spot.clone().sub(this.pos);
      travel.y = 0;
      if (travel.length() > 0.55) yaw = Math.atan2(travel.x, travel.z);
    } else if (entrant && this.wallAssistReadyFlag && (this.wallQuery?.splitWeightR ?? 1) < 0.99) {
      speed = 1.2;
    }

    this.pos.copy(MoveTowardsVec(this.pos, spot, speed * dt));
    const d = (yaw - this.yaw) % (Math.PI * 2);
    const wrapped = d > Math.PI ? d - Math.PI * 2 : d < -Math.PI ? d + Math.PI * 2 : d;
    this.yaw += wrapped * (1 - Math.exp(-turnRate * dt));

    if (!waiting && !this.wallAssistReadyFlag && this.pos.distanceToSquared(spot) < 0.02) {
      this.wallAssistReadyFlag = true;
      this.world.log?.(`[WallSplit] assist ${this.name} ready`);
    }
  }

  /** 二人がかり中の拘束役。彼女の左側（+X）へ回り込む。 */
  protected updateWallSplitCaptor(dt: number, hold: PlayerGrapple<any>): void {
    const { spot, yaw } = this.resolveWallPunchSlot(hold, 1);
    let speed = Math.max(hold.session.gangActive || hold.session.splitWeight < 0.99 ? 2.0 : 1.2, this.moveSpeed);
    if (hold.session.gangActive) speed = Math.max(speed, 2.4);
    this.pos.copy(MoveTowardsVec(this.pos, spot, speed * dt));
    const d = (yaw - this.yaw) % (Math.PI * 2);
    const wrapped = d > Math.PI ? d - Math.PI * 2 : d < -Math.PI ? d + Math.PI * 2 : d;
    this.yaw += wrapped * (1 - Math.exp(-10 * dt));
  }

  // ------------------------------------------------------------------ 開始・終了の後始末
  /** 見た目の踏み込み分を位置へ吸収し、root を 0 に戻す。 */
  protected absorbLungeOffset(): void {
    const lunge = this.world.lungeOffset?.(this) ?? 0;
    if (lunge <= 0.001) return;
    this.pos.x += (this.forward.x >= 0 ? 1 : -1) * lunge;
    this.world.clearLungeOffset?.(this);
  }

  protected clearTransientAttackState(): void {
    this.endPush();
    this.heldThrowCaptor = null;
    this.heldThrowPullUntil = 0;
    this.tagPunchPending = false;
    this.tagPunchSwing = false;
    this.tagBellyLeftOverride = null;
    this.bellyPunchPendingHold = 0;
    this.punchPoseHoldSeconds = 0;
    this.punchPoseHoldTotal = 0;
    this.pinPending = false;
    this.bearHugPending = false;
    this.wristPullPending = false;
  }

  protected cancelWindup(): void {
    this.absorbLungeOffset();
    this.hideTelegraph();
    this.clearTransientAttackState();
    this.releaseToken();
    this.attackReadyAt = this.now + Math.max(0, this.attackCooldown);
    this.windupProgress = 0;
    this.phase = EnemyPhase.Chase;
  }

  protected isRedundantGrab(): boolean {
    if (this.run.id !== AttackId.Grab || !this.player) return false;
    const grapple = this.hold;
    if (this.isPreparingHeldThrow) return !this.canTargetHeldThrow() || grapple?.captor !== this.heldThrowCaptor;
    return !!grapple && grapple.isGrappled;
  }

  protected endRecover(): void {
    this.absorbLungeOffset();
    this.releaseToken();
    this.attackReadyAt = this.now + Math.max(0, this.attackCooldown);
    this.isHolding = false;
    this.clearGrappleState();
    this.phase = EnemyPhase.Chase;
  }

  protected endStagger(): void {
    this.staggerProgress = 0;
    this.staggerWeight = 1;
    this.attackReadyAt = this.now + Math.max(0, this.attackCooldown);
    this.phase = EnemyPhase.Chase;
  }

  /** 死亡（EnemyBrain.Lifecycle.Die）。死体を障害物にしないため、コライダー相当を無効にしてグループから抜ける。 */
  protected die(): void {
    if (this.phase === EnemyPhase.Dead) return;
    this.phase = EnemyPhase.Dead;
    this.hideTelegraph();
    this.isHolding = false;
    this.clearGrappleState(true);
    this.pinOrder = false;
    this.bearHugOrder = false;
    this.releaseToken();
    this.unregisterGroup();
    this.isActiveAndEnabled = false;
    this.world.onDied?.(this);
    this.world.log?.(`[Enemy] die ${this.name}`);
  }

  /** 外部から怯ませる（振りほどかれた時など）。 */
  forceStagger(seconds: number): void {
    if (this.phase === EnemyPhase.Dead) return;
    this.absorbLungeOffset();
    this.hideTelegraph();
    this.riseTimer = 0;
    this.isHolding = false;
    this.clearGrappleState(true);
    this.releaseToken();
    this.timer = Math.max(0.05, seconds);
    this.staggerTotal = this.timer;
    this.staggerProgress = 1;
    this.staggerElapsed = 0;
    this.staggerWeight = 1.6;
    this.phase = EnemyPhase.Stagger;
    this.world.log?.(`[Enemy] force stagger ${this.name} ${seconds.toFixed(2)}s`);
  }

  protected clearGrappleState(clearAttackState = false, resetKneeTimer = false): void {
    if (this.isWallPinning) {
      this.isWallPinning = false;
      this.wallReturn = WallReturnSeconds;
      this.wallReturnX = this.pos.x;
      this.wallReturnZ = this.pos.z;
    }
    this.evadeActive = false;
    this.evadeTargetOffset = 0;
    this.evadeTargetLateral = 0;
    this.evadeOffset = 0;
    this.evadeLateral = 0;
    this.isPinning = false;
    this.isBearHugging = false;
    this.pinKneesLeft = 0;
    this.squeezeActive = false;
    if (resetKneeTimer) this.pinNextKneeAt = 0;
    if (clearAttackState) this.clearTransientAttackState();
  }

  /** 演出用: 背後からの掴みを開始させる。 */
  forceStartBackGrab(kind: GrappleKind): boolean {
    const grapple = this.player ? this.hold : null;
    if (!grapple || grapple.isGrappled) return false;
    this.clearGrappleState(true);
    grapple.beginContact(this, kind);
    this.currentAttack = AttackId.Grab;
    this.phase = EnemyPhase.Recover;
    this.timer = C.GrappleLimitSeconds + 0.2;
    this.isHolding = true;
    this.releaseToken();
    return true;
  }

  /** 演出用: 正面の押さえつけ（レーン／壁）を開始させる。 */
  forceStartPin(wall: boolean): boolean {
    const grapple = this.player ? this.hold : null;
    const target = this.target;
    if (!grapple || grapple.isGrappled || !target) return false;
    let started: boolean;
    if (wall) {
      const site = this.wallQuery?.nearest(target.position) ?? null;
      started = !!site && this.tryWallPin(site);
    } else {
      started = this.tryBeginFrontGrapple(GrappleKind.Pin).ok;
      if (started) {
        this.clearGrappleState();
        this.isPinning = true;
        this.pinKneesLeft = Math.max(1, C.PinKneeCount);
        this.pinNextKneeAt = this.now + C.FrontGrappleEscapeSeconds;
      }
    }
    if (!started) return false;
    this.currentAttack = AttackId.Grab;
    this.phase = EnemyPhase.Recover;
    this.timer = C.GrappleLimitSeconds + 0.2;
    this.isHolding = true;
    this.releaseToken();
    return true;
  }

  /** 演出用: ベアハッグを開始させる。 */
  forceStartBearHug(): boolean {
    if (!this.tryBearHug()) return false;
    this.currentAttack = AttackId.Grab;
    this.phase = EnemyPhase.Recover;
    this.timer = C.BearHugLimitSeconds + 0.2;
    this.isHolding = true;
    this.releaseToken();
    return true;
  }

  // ------------------------------------------------------------------ 被弾・死亡・立ち上がり（EnemyBrain.Lifecycle）

  /** 被弾の演出側イベント（Unity の Hit / Died）。 */
  onHit?: (result: HitResult) => void;
  onDied?: () => void;

  /** ダメージを受ける。解決は DamageResolver に任せ、怯みが出たら攻撃をキャンセルする。 */
  takeHit(attacker: CombatState, attack: AttackData): HitResult {
    if (this.phase === EnemyPhase.Dead) return new HitResult();

    const result = DamageResolver.resolve(attacker, attack, this.state);
    this.onHit?.(result);
    this.world.onHit?.(this, result);

    if (!this.state.isAlive) { this.die(); return result; }
    if (result.stagger !== StaggerTier.None) this.enterStagger(result.stagger, attack.targetPart);
    return result;
  }

  /** 怯みに入る。掴んでいた相手を離し、攻撃の予約とトークンを返す。 */
  enterStagger(tier: StaggerTier, part: BodyPart = BodyPart.Torso): void {
    if (this.isHolding && this.player) {
      const hold = this.hold;
      if (hold && hold.isGrappled && hold.captor === this) hold.release();
      this.isHolding = false;
    }
    this.absorbLungeOffset();
    this.hideTelegraph();
    this.clearGrappleState(true);
    this.releaseToken();

    this.phase = EnemyPhase.Stagger;
    this.timer = Math.max(0, this.staggerSecondsOf(tier));
    this.staggerTotal = Math.max(0.01, this.timer);
    this.staggerProgress = 1;
    this.staggerElapsed = 0;
    this.staggerPart = part;
    this.staggerWeight = tier === StaggerTier.Large ? 1.8 : tier === StaggerTier.Medium ? 1.4 : 1;
  }

  private staggerSecondsOf(tier: StaggerTier): number {
    const S = this.settings;
    switch (tier) {
      case StaggerTier.Small: return S.StaggerSecondsSmall > 0 ? S.StaggerSecondsSmall : C.StunSmall;
      case StaggerTier.Medium: return S.StaggerSecondsMedium > 0 ? S.StaggerSecondsMedium : C.StunMedium;
      case StaggerTier.Large: return S.StaggerSecondsLarge > 0 ? S.StaggerSecondsLarge : C.StunLarge;
      default: return 0;
    }
  }

  /** 倒れた敵を立て直す（波ごとの再出現）。同じ個体を使い回すので参照が切れない。 */
  revive(): void {
    if (this.phase !== EnemyPhase.Dead) return;
    this.state.restoreAll();
    this.timer = 0;
    this.attackReadyAt = this.now + Math.max(0, this.attackCooldown);
    this.run = { id: AttackId.Jab, data: null, range: 0, windup: 0, fromHeldThrow: false };
    this.feinted = false;
    this.windupProgress = 0;

    this.isHolding = false;
    this.clearGrappleState(true, true);
    this.pinOrder = false;
    this.bearHugOrder = false;
    this.riseTimer = this.settings.RiseSeconds * (1 + (this.world.random() * 0.4)); // Random.Range(1f, 1.4f)
    this.phase = EnemyPhase.Chase;
    this.isActiveAndEnabled = true;
    this.registerGroup();
    this.world.log?.(`[Enemy] revive ${this.name} hp=${this.state.hp.toFixed(0)} rise=${this.settings.RiseSeconds.toFixed(2)}s`);
  }

  /** モーション監視用に、演出の残りを全部消して立ちの状態へ戻す。 */
  resetForMotionPreview(): void {
    if (this.phase === EnemyPhase.Dead) this.revive();
    else this.state.restoreAll();

    this.isActiveAndEnabled = true;
    this.riseTimer = 0;
    this.timer = 0;
    this.punchVisualTimer = 0;
    this.handOffLockUntil = 0;
    this.plantedUntil = 0;
    this.attackReadyAt = this.now;
    this.forceGrab = false;
    this.pinOrder = false;
    this.bearHugOrder = false;
    this.holdsBellyPunchGuard = false;
    this.windupProgress = 0;
    this.staggerProgress = 0;
    this.staggerWeight = 1;
    this.stopFlanking();
    this.absorbLungeOffset();
    this.hideTelegraph();
    this.releaseWallAssist();
    this.isHolding = false;
    this.evadeActive = false;
    this.evadeTargetOffset = 0;
    this.evadeTargetLateral = 0;
    this.evadeOffset = 0;
    this.evadeLateral = 0;
    this.clearGrappleState(true, true);
    this.wallReturn = 0;
    this.releaseToken();
    this.phase = EnemyPhase.Chase;
  }

  /** プレビュー用に構えをすぐ解除する。 */
  clearPreviewHold(): void {
    this.attackReadyAt = this.now;
    this.clearPlanted();
  }

  // ------------------------------------------------------------------ 予告の見た目（EnemyBrain.Presentation）

  protected showTelegraph(): void { this.world.telegraph?.show(this); }

  protected hideTelegraph(): void { this.world.telegraph?.hide(this); }

  /** 予備動作の進みに合わせて球を拡大し、色を変える（Unity の ApplyTelegraphVisual）。 */
  protected applyTelegraphVisual(t: number): void {
    const tg = this.world.telegraph;
    if (!tg) return;
    const grow = Mathf.smoothStep(0, 1, Mathf.clamp01(t));
    const maxScale = Math.max(0.01, this.settings.TelegraphMaxScale);
    const minScale = Mathf.clamp(this.settings.TelegraphStartScale, 0.01, maxScale);
    let scale = Mathf.lerp(minScale, maxScale, grow);
    if (this.timer <= Math.max(0, this.settings.TelegraphMaxHoldSeconds)) scale = maxScale;

    const a = this.settings.TelegraphStartColor, b = this.settings.TelegraphColor;
    tg.setVisual(this, scale, {
      r: Mathf.lerp(a.r, b.r, grow),
      g: Mathf.lerp(a.g, b.g, grow),
      b: Mathf.lerp(a.b, b.b, grow),
    });
  }
}

function lerpYawLocal(a: number, b: number, t: number): number {
  let d = (b - a) % (Math.PI * 2);
  if (d > Math.PI) d -= Math.PI * 2;
  else if (d < -Math.PI) d += Math.PI * 2;
  return a + d * Mathf.clamp01(t);
}
