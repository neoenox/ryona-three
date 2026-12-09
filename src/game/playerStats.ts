// PlayerStats.cs（Unity: RyonaGame/Runtime）の移植。プレイヤーの戦闘状態（HP・ひるみ・ダウン・起き上がり・ゴッドモード）。
// 数値の本体は Core の CombatState。ここはその上の「ダウンして起き上がるまでの状態機械」と、被弾の入口 receiveHit。
//
// Unity の MonoBehaviour が外へ触れていた所は、差し込み口にした:
//   時間（Time.time / deltaTime）  → update(dt) で内部の time を進める
//   入力（InputReader / PauseMenu） → update(dt, input) で渡す
//   掴まれているか（PlayerGrapple） → grapple = { isGrappled, captor }
//   床での攻撃（GroundMountAttack）  → groundMount = { blocksGetUp, resetKnockdown() }
//   起き上がりの再生（CharacterAnimator）→ hasGetUpAnimator() が true の間は、アニメ側が beginGetUp を呼ぶ
//   吹き飛ばし（PlayerMotor.LaunchBack）→ onLaunch(distance, height, direction)
//   ログ（GameLog）                → log
import {
  AttackData, BodyPart, CombatConstants as C, CombatState, DamageResolver, HitResult, StaggerTier,
} from '../core';
import { LaunchOptions } from './launchOptions';
import { Signal } from './signal';

export interface Vec3 { x: number; y: number; z: number }

/** 最後に殴られた場所（顔 / 腹）。被弾の見た目が使う。 */
export enum PunchZone {
  Face = 0,
  Body = 1,
}

/** 殴ってきた相手。Unity では Transform と EnemyBrain。 */
export interface Attacker<B = unknown> {
  position: Vec3;
  /** 相手の本体（掴み役かどうかの判定と、被弾の向き直りに使う）。 */
  brain?: B | null;
}

/** 掴まれ判定（Unity: PlayerGrapple の IsGrappled / Captor）。 */
export interface GrappleContext<B = unknown> {
  readonly isGrappled: boolean;
  readonly captor: B | null;
  /** 最後に拘束が解けた時刻（PlayerGrapple.releasedAt）。解除直後の回り込み抑止に使う。 */
  readonly releasedAt?: number;
}

/** 床での攻撃（Unity: GroundMountAttack）。馬乗り中は起き上がれない。 */
export interface GroundMountLike {
  readonly blocksGetUp: boolean;
  resetKnockdown(): void;
}

/** 1 フレームぶんの入力（Unity: InputReader / PauseMenu）。 */
export interface PlayerInput {
  paused?: boolean;
  godPressed?: boolean;
  /** 移動入力の二乗の長さ（0.04 を超えたら「動こうとしている」）。 */
  moveSqrMagnitude?: number;
  strugglePressed?: boolean;
}

export interface ForceDownOptions<B = unknown> {
  seconds?: number;
  reason: string;
  attacker?: Attacker<B> | null;
  launchDistance?: number;
  launchHeight?: number;
  /** 前へ崩れるか。省略すると、攻撃者が背後にいるときだけ前へ崩れる。 */
  forward?: boolean | null;
  launchDirection?: Vec3 | null;
}

/** ゴッドモードの回復速度（HP/秒）。 */
const GodHealPerSecond = 40;
/** 起き上がりの再生が無いときの起き上がりの長さ（秒）。 */
const FallbackGetUpSeconds = 0.8;
/** [Stat] ログの間隔（秒）。 */
const StatLogSeconds = 1;

const dot = (a: Vec3, b: Vec3) => a.x * b.x + a.y * b.y + a.z * b.z;
const sub = (a: Vec3, b: Vec3): Vec3 => ({ x: a.x - b.x, y: a.y - b.y, z: a.z - b.z });

export class PlayerStats<B = unknown> {
  readonly state = new CombatState();

  // --- 差し込み口 ---
  /** プレイヤーの位置と前方向（攻撃者が背後かの判定と、吹き飛ばしの向きに使う）。 */
  position: Vec3 = { x: 0, y: 0, z: 0 };
  forward: Vec3 = { x: 0, y: 0, z: 1 };
  grapple: GrappleContext<B> | null = null;
  groundMount: GroundMountLike = { blocksGetUp: false, resetKnockdown: () => {} };
  hasGetUpAnimator: () => boolean = () => false;
  onLaunch: ((distance: number, height: number, direction: Vec3) => void) | null = null;
  log: ((message: string) => void) | null = null;

  /** 移動入力があるか。歩き / 待機の姿勢切替に使う。 */
  isMoving = false;

  // --- 事象 ---
  /** 被弾したときに発火。演出はこれを見て反応モーションを選ぶ。 */
  readonly hitReceived = new Signal<HitResult>();
  /** 怯みが発生したときに発火。 */
  readonly staggered = new Signal<HitResult>();
  /** HP 0 から復帰したときに発火。 */
  readonly revived = new Signal();

  // --- 状態 ---
  private _time = 0;
  private _stunRemaining = 0;
  private _godMode = false;
  private _downRemaining = 0;
  private _gettingUp = false;
  private _getUpRequested = false;
  private _downIsForward = false;
  private _heldBellyDamage = 0;
  private _downImmuneUntil = 0;
  private _lastStaggerAt = -10;
  private _statTimer = 0;
  private _lastAttacker: Attacker<B> | null = null;
  private _lastAttackerBrain: B | null = null;

  /** 最後に殴られた場所。null は「殴られた場所が無い」＝ 掴み失敗の投げなど、パンチ以外で怯んだ場合。 */
  private _lastHitZone: PunchZone | null = null;
  /** この一撃で部位が渡されたか。殴った側は receiveHit の前に lastHitZone へ書く（Unity の EnemyBrain と同じ経路）。 */
  private _hitZoneGiven = false;
  get lastHitZone(): PunchZone | null { return this._lastHitZone; }
  set lastHitZone(zone: PunchZone | null) {
    this._lastHitZone = zone;
    this._hitZoneGiven = true;
  }
  lastHitWasTagPunch = false;
  lastHitWasHeldBelly = false;

  /** ダウンの飛距離の倍率（?downlaunch=0.7）。撮り比べ用。既定は 1。 */
  launchScale: number;
  /** 状態ログを出すか（?statlog）。 */
  statLog: boolean;

  constructor(options: LaunchOptions = LaunchOptions.current) {
    const scale = options.tryFloat('downlaunch');
    this.launchScale = scale !== undefined && scale > 0 ? scale : 1;
    this.statLog = options.has('statlog');
  }

  // ---------------------------------------------------------------- 読み取り
  /** 内部の時間（Unity の Time.time に当たる。update で進む）。 */
  get time(): number { return this._time; }
  get stunRemaining(): number { return this._stunRemaining; }
  get isStunned(): boolean { return this._stunRemaining > 0; }
  /** ゴッドモード中は HP が減り切らず、毎秒自動で回復する。 */
  get godMode(): boolean { return this._godMode; }
  get isDead(): boolean { return !this.state.isAlive; }
  get isDown(): boolean { return this.state.isDown; }
  get isGettingUp(): boolean { return this._gettingUp; }
  get getUpRequested(): boolean { return this._getUpRequested; }
  /** ダウンが明けるまでの残り秒（演出側が「倒れ」の長さを決めるのに使う）。 */
  get downRemaining(): number { return this._downRemaining; }
  /** 今のダウンが「前へ崩れる」か。背後からの一撃か腹ダメージの蓄積で倒れたときは前へ倒れる。 */
  get downIsForward(): boolean { return this._downIsForward; }
  get heldBellyDamage(): number { return this._heldBellyDamage; }
  get hasHeldBellyDown(): boolean { return this._heldBellyDamage >= C.MaxHeldBellyDamage; }
  /** 最後に殴ってきた相手。被弾したときにその方向へ向き直るために使う。 */
  get lastAttacker(): Attacker<B> | null { return this._lastAttacker; }
  get lastAttackerBrain(): B | null { return this._lastAttackerBrain; }

  // ---------------------------------------------------------------- ゴッドモード・怯み
  /** ゴッドモードを切り替える。死亡中に有効化したら、その場で復帰する。 */
  setGodMode(enabled: boolean): void {
    if (this._godMode === enabled) return;
    this._godMode = enabled;
    if (enabled) {
      // restoreAll が revived を発火できるよう、HP を戻す前に呼ぶ（MaxHp まで回復するので ensureHpAtLeast は不要）。
      if (this.isDead) this.restoreAll();
      else this.state.ensureHpAtLeast(1);
    }
    this.log?.(`[God] ${enabled ? 'ON（体力自動回復）' : 'OFF'}`);
  }

  /** 怯み時間を延長する。起き上がり中は動けないようにするために使う。 */
  addStun(seconds: number): void {
    if (seconds > 0) this._stunRemaining = Math.max(this._stunRemaining, seconds);
  }

  // ---------------------------------------------------------------- 毎フレーム
  update(dt: number, input: PlayerInput = {}): void {
    this._time += dt;

    if (!input.paused && input.godPressed) this.setGodMode(!this._godMode);

    if (this._godMode) {
      this.state.ensureHpAtLeast(1);
      this.state.healHp(GodHealPerSecond * dt);
    }

    if (this._stunRemaining > 0) this._stunRemaining = Math.max(0, this._stunRemaining - dt);

    if (this._downRemaining > 0) {
      this._downRemaining = Math.max(0, this._downRemaining - dt);
      if (this._gettingUp && this._downRemaining <= 0) {
        this._gettingUp = false;
        this.state.isDown = false;
      }
    }

    // HP が尽きていたら、立ったまま・拘束中でも「倒れた」状態に揃える（死亡はダウン相当）。
    this.enterDeadDown();

    if (this.isDown && !this.isDead && !this._gettingUp && !this.groundMount.blocksGetUp && !input.paused && dt > 0) {
      if ((input.moveSqrMagnitude ?? 0) > 0.04 || input.strugglePressed) this.requestGetUp();
      // 起き上がりの再生が無いときは、自分で 0.8 秒の起き上がりを始める（再生があるなら再生側が beginGetUp を呼ぶ）。
      if (this._getUpRequested && this._downRemaining <= 0 && !this.hasGetUpAnimator())
        this.beginGetUp(FallbackGetUpSeconds);
    }

    this.state.tick(dt);

    // 難易度調整用の状態ログ（1 秒ごと）
    this._statTimer -= dt;
    if (this.statLog && this._statTimer <= 0) {
      this._statTimer = StatLogSeconds;
      const b = this.state.body;
      this.log?.(`[Stat] hp=${this.state.hp.toFixed(0)} flinch=${this.state.flinch.toFixed(0)} ` +
        `stun=${this._stunRemaining.toFixed(2)} arms=${b.get(BodyPart.Arms).toFixed(0)} legs=${b.get(BodyPart.Legs).toFixed(0)} ` +
        `down=${this.state.isDown ? 1 : 0}`);
    }
  }

  // ---------------------------------------------------------------- ダウン・起き上がり
  requestGetUp(): void {
    if (this.isDown && !this.isDead && !this._gettingUp && !this.groundMount.blocksGetUp) this._getUpRequested = true;
  }

  beginGetUp(seconds: number): void {
    if (!this.isDown || this.isDead || this._gettingUp || this.groundMount.blocksGetUp) return;
    this._getUpRequested = false;
    this._gettingUp = true;
    this._downRemaining = seconds;
    this._downImmuneUntil = this._time + seconds + C.DownImmunitySeconds;
  }

  /**
   * HP が尽きたらダウン相当（倒れたまま）として扱う。立ったまま・拘束中に死んだ場合も、
   * 姿勢・カメラ・HUD の扱いをダウンへ揃える（起き上がりは isDead で止まるので、ここから立て直すことはない）。
   * 復帰は restoreAll が isDown を戻す。
   */
  private enterDeadDown(): void {
    if (!this.isDead) return;
    this._gettingUp = false;
    this._getUpRequested = false;
    if (this.state.isDown) return;
    this.state.isDown = true;
    this.state.resetFlinch();
    this.log?.('[Down] 死亡 → 倒れたまま（ダウン相当）');
  }

  /** 引きずり起こし（GroundHaulUp）で立たされた。起き上がりの動きを挟まず、その場でダウンを終える。 */
  endDownByHaul(): void {
    if (!this.isDown || this.isDead) return;
    this._getUpRequested = false;
    this._gettingUp = false;
    this._downRemaining = 0;
    this.state.isDown = false;
    this._downImmuneUntil = this._time + C.DownImmunitySeconds;
  }

  finishGroundRoll(): void {
    this._downIsForward = false;
  }

  clearHeldBellyDamage(): void {
    this._heldBellyDamage = 0;
  }

  /** コンボを途中で切らず、自然に拘束が解けるときだけ腹ダウンを消化する。 */
  resolveHeldBellyDown(): void {
    if (!this.hasHeldBellyDown || this.isDead || this.isGrappledNow) return;
    this._heldBellyDamage = 0;
    this.forceDown({ seconds: C.DownDuration, reason: 'held-belly', forward: true });
  }

  /**
   * ひるみを溜めてよいか。ダウン中と起き上がり直後は溜めない
   * （溜めると「起き上がるそばからまた倒れる」になり、何もできなくなる）。
   * 掴まれている最中も溜める（腹パン・膝蹴りの蓄積）が、掴まれている間は倒さない（姿勢が壊れる）。
   */
  private get canTakeFlinch(): boolean {
    if (this.state.isDown || this.isDead) return false;
    if (this._time < this._downImmuneUntil) return false;
    return true;
  }

  private get isGrappledNow(): boolean {
    return this.grapple?.isGrappled ?? false;
  }

  /**
   * 強制的にダウンさせる。攻撃してきた相手が分かれば、その反対側へ放物線で吹き飛ばす。
   * 攻撃者が背後なら前へ、正面なら後ろへ倒れる。前へ崩れるときは飛ばさない（腹を抱えて膝から落ちる動きになる）。
   */
  forceDown(o: ForceDownOptions<B>): void {
    if (this.isDead) return;

    this.groundMount.resetKnockdown();
    const attacker = o.attacker ?? null;
    this._downIsForward = o.forward ??
      (attacker != null && dot(this.forward, sub(attacker.position, this.position)) < 0);

    const length = o.seconds !== undefined && o.seconds > 0 ? o.seconds : C.DownDuration;
    this._downRemaining = this._gettingUp ? length : Math.max(this._downRemaining, length);
    this._gettingUp = false;
    this._getUpRequested = false;
    this.state.isDown = true;
    this.state.resetFlinch();
    this._downImmuneUntil = this._time + length + C.DownImmunitySeconds;

    // 前へ崩れるときは飛ばさない（飛ぶと「腹を殴られたのに吹き飛んだ」ように見える）。
    let distance = o.launchDistance ?? C.DownLaunchDistance;
    let height = o.launchHeight ?? C.DownLaunchHeight;
    if (this._downIsForward) distance = 0;

    distance *= this.launchScale;
    height *= this.launchScale;

    if (distance > 0) {
      const dir = o.launchDirection ??
        (attacker ? sub(this.position, attacker.position) : { x: -this.forward.x, y: -this.forward.y, z: -this.forward.z });
      this.onLaunch?.(distance, height, dir);
    }

    this.log?.(`[Down] ${o.reason} ${length.toFixed(2)}s flinch=${this.state.flinch.toFixed(0)} ` +
      `hp=${this.state.hp.toFixed(0)} forward=${this._downIsForward ? 1 : 0} immune=${C.DownImmunitySeconds.toFixed(1)}s`);
  }

  // ---------------------------------------------------------------- 被弾
  /** 攻撃を受ける。プレイヤー側の被弾はすべてここを通る。 */
  receiveHit(attacker: CombatState, attack: AttackData, attackerInfo: Attacker<B> | null = null,
    heldBellyDamage = 0, isTagPunch = false): HitResult {
    // 部位を渡さない一撃（掴み・馬乗り・投げの保険）は、前の一撃の部位を残さない。
    // 部位は殴った側が先に lastHitZone へ書いてからここへ来るので、この一撃で書かれたかだけを見る。
    if (!this._hitZoneGiven) this._lastHitZone = null;
    this._hitZoneGiven = false;

    const scale = this.damageScaleAgainst(attackerInfo);
    const result = DamageResolver.resolve(attacker, attack, this.state, scale);

    // ゴッドモードでは致死ダメージでも HP を 1 で踏みとどめる（update で回復する）。
    if (this._godMode) this.state.ensureHpAtLeast(1);
    // 死んだらその場でダウン相当へ（姿勢側が同じフレームで倒れ姿勢に入れるよう、イベントより先に立てる）。
    this.enterDeadDown();

    if (attackerInfo) {
      this._lastAttacker = attackerInfo;
      this._lastAttackerBrain = attackerInfo.brain ?? null;
    }
    this.lastHitWasTagPunch = isTagPunch;
    this.lastHitWasHeldBelly = heldBellyDamage > 0;

    if (result.stagger !== StaggerTier.None) {
      // 怯み直後に続けて殴られても、怯み時間は上書きしない（ダメージはそのまま）。
      // 3 人に囲まれると怯みが切れ目なく続き、何もできないまま HP が溶けるため。
      if (this._time - this._lastStaggerAt >= C.HitStunGrace)
        this._stunRemaining = Math.max(this._stunRemaining, result.stunSeconds);
      this._lastStaggerAt = this._time;
    }

    if (this.canTakeFlinch) {
      const grappled = this.isGrappledNow;
      if (grappled && heldBellyDamage > 0 && result.damage > 0)
        this._heldBellyDamage = Math.min(C.MaxHeldBellyDamage, this._heldBellyDamage + heldBellyDamage);

      if (this.state.addFlinch(attack.flinchValue) && !grappled)
        this.forceDown({ seconds: C.DownDuration, reason: 'flinch', attacker: attackerInfo });
    }

    this.hitReceived.emit(result);
    if (result.stagger !== StaggerTier.None) this.staggered.emit(result);
    return result;
  }

  restoreAll(): void {
    const wasDead = this.isDead;
    this.groundMount.resetKnockdown();
    this.state.restoreAll();
    this._stunRemaining = 0;
    this._downRemaining = 0;
    this._gettingUp = false;
    this._getUpRequested = false;
    this._downImmuneUntil = 0;
    this._heldBellyDamage = 0;
    this._lastHitZone = null;
    this._hitZoneGiven = false;
    this.state.isDown = false;
    if (wasDead) this.revived.emit();
  }

  /**
   * 掴まれている最中は、掴んでいる本人以外からの一撃を弱める（短時間で包囲側に袋叩きにされると
   * 1 回の掴みで HP が半分飛ぶため）。掴んでいる本人の一撃は等倍のまま。
   */
  private damageScaleAgainst(attacker: Attacker<B> | null): number {
    const g = this.grapple;
    if (!g || !g.isGrappled) return 1;
    if (g.captor != null && attacker != null && attacker.brain === g.captor) return 1;
    this.log?.(`[Grapple] damped hit scale=${C.GrabbedDamageFromOthers.toFixed(2)}`);
    return C.GrabbedDamageFromOthers;
  }
}

