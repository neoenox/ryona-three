// PlayerCombat.cs の移植。プレイヤーの攻撃。発生 / 判定 / 硬直を秒で管理する（仕様書 §4.5）。
// ダメージ計算は DamageResolver（EnemyBrain.takeHit）に丸投げし、ここは「いつ・誰に」だけを扱う。
// Unity の MonoBehaviour 依存（入力・敵の登録簿・アニメータ・モーター・拘束・手首ロック・時計）は、注入して持つ。
import * as THREE from 'three';
import { AttackData, AttackKind, AttackLibrary, CombatState, HitResult } from '../core';
import { RyonaConfig } from './config/ryonaConfig';
import { PlayerGrapple } from './playerGrapple';
import { PlayerMotor } from './playerMotor';
import { PlayerStats } from './playerStats';
import { Signal } from './signal';
import { Mathf } from '../unity/math';

/** 攻撃の入力（InputReader の Light / Heavy = パンチ / キック）。 */
export interface CombatInput {
  lightPressed(): boolean;
  heavyPressed(): boolean;
  /** 検証用: 常に左で打つ（-leftpunch）。 */
  readonly forceLeftPunch?: boolean;
}

/** 殴られる敵。 */
export interface CombatEnemy {
  readonly position: THREE.Vector3;
  readonly isAlive: boolean;
  readonly phase?: number;
  takeHit(attacker: CombatState, attack: AttackData): HitResult;
}

/** 彼女のアニメータのうち、戦闘が触る部分（CharacterAnimator がこの形を満たす）。 */
export interface CombatAnimator {
  /** 0 = 右パンチ、1 = 左パンチ。キックは 0。 */
  ComboStep: number;
  readonly stateTime?: number;
  readonly rig?: {
    readonly Ready: boolean;
    readonly LHand: { readonly position: THREE.Vector3 } | null;
    readonly RHand: { readonly position: THREE.Vector3 } | null;
    readonly RFoot?: { readonly position: THREE.Vector3 } | null;
  } | null;
  cancelAim(): void;
  aimAt(worldPoint: THREE.Vector3, maxDegrees: number): void;
}

/** 手首ロック（PlayerWristLock）のうち、戦闘が触る部分。 */
export interface CombatWristLock { readonly isLocked: boolean; breakInput(): void }

export interface PlayerCombatDeps {
  stats: PlayerStats<any>;
  /** 彼女の体（Unity 空間の位置と向き）。 */
  body: { readonly position: THREE.Vector3; readonly forward: THREE.Vector3 };
  input: CombatInput;
  enemies: () => readonly CombatEnemy[];
  motor?: PlayerMotor | null;
  grapple?: PlayerGrapple<any> | null;
  anim?: CombatAnimator | null;
  wristLock?: CombatWristLock | null;
  /** AttackOrigin（VRM の読み込み前に拳の代わりに使う目印）。 */
  attackOrigin?: () => THREE.Vector3 | null;
  log?: (message: string) => void;
}

export class PlayerCombat {
  // --- 当たり ---
  /** 拳の当たり半径（拳 + 少しの猶予）。判定は拳の位置で取る。 */
  fistRadius = 0.12;
  /** 相手の体の半径（見た目）。移動用カプセルの 0.40 は太すぎるので判定には使わない。 */
  bodyRadius = 0.24;
  /** 拳が届く間合い。ここまで踏み込んで殴る。 */
  hitGap = 0.90;
  /** キックが届く間合い。脚の方が長いので拳より広い。 */
  kickGap = 1.05;

  // --- オートエイム ---
  /** この距離までの敵には、攻撃の出始めに向きを合わせる。 */
  autoAimRange = 2.2;
  /** 振り向く最大角度。真後ろの敵までは回らない。 */
  autoAimMaxDegrees = 70;

  // --- 硬直・先行入力・コンボ ---
  /** 硬直が終わっても、踏み込みで出た足が体の下へ戻るまでは次の攻撃を受け付けない（足が床を滑るのを防ぐ）。 */
  settleEpsilon = 0.001;
  /** 硬直中に押された攻撃を覚えておく時間（先行入力）。0 にすると完全に無視。 */
  inputBufferSeconds = 0.15;
  /** パンチの左右を切り替える受付時間。この秒数内に J を押すと反対の腕で打つ。 */
  comboWindowSeconds = 0.45;
  /**
   * 拘束を解かれた直後に、新しい攻撃を受け付けない秒数。拘束中はもがきのために連打するので、解除の瞬間に押されていた分がそのまま攻撃になると、
   * 振りほどいた直後に勝手に殴ってしまう。先行入力とは目的が違い、「もがきの連打を攻撃として拾わない」ためのマスク（ロック中の押下は捨てる）。
   * 0.12 秒は体感での暫定値（連打の間隔が約 0.08〜0.10 秒）。
   */
  grappleReleaseLockSeconds = 0.12;
  /** 拳の軌跡を 1 フレームごとにログる（-hitlog）。 */
  traceFist = false;

  readonly stats: PlayerStats<any>;
  motor: PlayerMotor | null;
  grapple: PlayerGrapple<any> | null;
  anim: CombatAnimator | null;

  private attack: AttackData | null = null;
  private elapsed = 0;
  private hitDone = false;

  // 硬直中に押された攻撃（先行入力）。bufferedAge は押してからの経過秒。
  private buffered: AttackData | null = null;
  private bufferedAge = 0;
  private settleLogged = false;

  // 何段目か（0 = 右パンチ, 1 = 左パンチ）と、その切り替えを受け付ける期限。
  private bufferedStep = 0;
  private _comboStep = 0;
  private comboUntil = 0;
  /** 狙っている相手までの距離（0 = 誰もいない）。拳が相手の体にめり込まないよう、腕の伸びを止めるのに使う。 */
  aimDistance = 0;

  private now = 0;
  private dt = 0;

  /** 攻撃開始。SE・エフェクト・モーションはこれを見て再生する。 */
  readonly attackStarted = new Signal<AttackData>();
  /** ヒット時に発火。ヒットストップとカメラワークはここに繋ぐ。 */
  readonly hitLanded = new Signal<HitResult>();

  constructor(private readonly deps: PlayerCombatDeps) {
    this.stats = deps.stats;
    this.motor = deps.motor ?? null;
    this.grapple = deps.grapple ?? null;
    this.anim = deps.anim ?? null;
    this.applyConfig();
    RyonaConfig.onChanged(() => this.applyConfig());
  }

  /** 調整値は RyonaConfig.Combat が真実源。 */
  applyConfig(): void {
    const s = RyonaConfig.instance.Combat;
    this.autoAimRange = s.AutoAimRange;
    this.autoAimMaxDegrees = s.AutoAimMaxDegrees;
    this.settleEpsilon = s.SettleEpsilon;
    this.inputBufferSeconds = s.InputBufferSeconds;
    this.comboWindowSeconds = s.ComboWindowSeconds;
  }

  // ------------------------------------------------------------------ 読み取り
  get currentAttack(): AttackData | null { return this.attack; }
  get isAttacking(): boolean { return this.attack !== null; }
  get comboStep(): number { return this._comboStep; }
  /** 硬直中（攻撃の発生〜硬直、または踏み込みの足が戻るまで）。 */
  get isRecovering(): boolean { return this.attack !== null || this.feetNotSettled; }
  /** 踏み込みで出た足がまだ体の下へ戻り切っていない。 */
  private get feetNotSettled(): boolean { return !!this.motor && this.motor.lungeTravel > this.settleEpsilon; }
  /** 拘束を解かれた直後の猶予中か。解除時刻は PlayerGrapple.releasedAt が持つ。 */
  private get isGrappleReleaseLocked(): boolean { return !!this.grapple && this.now - this.grapple.releasedAt < this.grappleReleaseLockSeconds; }
  get bufferedAttack(): AttackData | null { return this.buffered; }

  private log(message: string): void { this.deps.log?.(message); }

  // ------------------------------------------------------------------ 毎フレーム
  update(dt: number, now: number): void {
    this.dt = dt;
    this.now = now;
    const input = this.deps.input;

    // 手首ロック中は攻撃ではなく輪を割る入力として扱う（バッファにも積まない）。
    const wrist = this.deps.wristLock;
    if (wrist && wrist.isLocked) {
      if (input.lightPressed() || input.heavyPressed()) wrist.breakInput();
      this.cancelAttack();
      this.buffered = null;
      return;
    }

    if (this.stats.isDead) { this.buffered = null; return; }

    // 倒れている間は何もできない（起き上がりは状態機械が戻す）。スタンだけを見ていると、短い怯みのダウン中に入力が通ってしまう。
    if (this.stats.state.isDown) { this.cancelAttack(); return; }

    // 掴まれている間は攻撃できない。入力はレバガチャに回る（PlayerGrapple 側）
    if (this.grapple && this.grapple.isGrappled) {
      // 殴っている最中に掴まれたら、拳を突き出したまま固まるので打ち切る。
      this.cancelAttack();
      return;
    }

    // 拘束を解かれた直後の入力ロック（Issue #55）。もがきの連打（J / K / L）の残りを攻撃として拾わない。先行入力にも積まない
    // （積むとロックが明けたフレームでまとめて出て、「解除直後に勝手に殴る」が 0.12 秒遅れて起きるだけになる）。
    if (this.isGrappleReleaseLocked) {
      this.buffered = null;
      this.bufferedStep = 0;
      this.bufferedAge = 0;
      return;
    }

    // 硬直中は次を受け付けない。押された分は先行入力として保持だけしておく。
    if (this.attack) {
      this.tickAttack();
      if (this.attack) this.bufferAttackInput();
    }

    if (this.attack) return;

    // コンボ受付時間外だけ踏み込みの足が戻るのを待つ（連打コンボ中は待たずに次段へ繋ぐ）。
    if (this.feetNotSettled && this.now > this.comboUntil) {
      if (!this.settleLogged) {
        this.settleLogged = true;
        this.log(`[Combat] settle travel=${this.motor!.lungeTravel.toFixed(3)}`);
      }
      this.bufferAttackInput();
      return;
    }

    this.settleLogged = false;

    if (this.stats.isStunned) { this.buffered = null; return; }

    // 硬直中に押されていた分を、空いたこのフレームで撃つ。
    if (this.tryConsumeBuffered()) return;

    if (input.lightPressed()) {
      const { attack, step } = this.resolvePunch();
      this.begin(attack, step);
    } else if (input.heavyPressed()) {
      this.begin(AttackLibrary.kick());
    }
  }

  /** パンチの腕を決める。受付時間内に続けて押すと右→左→右と入れ替わる。時間が空いたら右腕に戻る。 */
  private resolvePunch(): { attack: AttackData; step: number } {
    const step = this.now <= this.comboUntil ? (this._comboStep + 1) % 2 : 0;
    // 検証用: 常に左で打つ（-leftpunch）
    if (this.deps.input.forceLeftPunch) return { attack: AttackLibrary.punch(), step: 1 };
    return { attack: AttackLibrary.punch(), step };
  }

  /** 攻撃中／足の戻り待ちに押された攻撃を 1 つだけ覚えておく。古くなったものは捨てる（押しっぱなしで勝手に撃ち続けない）。 */
  private bufferAttackInput(): void {
    if (this.buffered) {
      this.bufferedAge += this.dt;
      if (this.bufferedAge > this.inputBufferSeconds) {
        // 段数も一緒に捨てる。残すと、次にキックを出したときに古い段数（＝左腕）が当たり判定と姿勢へ漏れる。
        this.buffered = null;
        this.bufferedStep = 0;
      }
    }

    let pressed: AttackData | null = null;
    let step = 0;
    const input = this.deps.input;

    if (input.lightPressed()) {
      // 連続で J を押すと 右 → 左 で打ち分ける。
      const r = this.resolvePunch();
      pressed = r.attack;
      step = r.step;
    } else if (input.heavyPressed()) {
      pressed = AttackLibrary.kick();
    }

    if (!pressed) return;

    this.buffered = pressed;
    this.bufferedStep = step;
    this.bufferedAge = 0;
    this.log(`[Combat] buffer ${pressed.id} step=${step} wait=${(this.isAttacking ? this.attack!.totalSeconds - this.elapsed : 0).toFixed(2)}`);
  }

  private tryConsumeBuffered(): boolean {
    if (!this.buffered) return false;
    const attack = this.buffered;
    this.buffered = null;
    const step = this.bufferedStep;
    this.bufferedStep = 0;
    this.log(`[Combat] buffer fire ${attack.id} step=${step}`);
    this.begin(attack, step);
    return true;
  }

  /**
   * 攻撃を始める。step はパンチの腕（0 = 右, 1 = 左）。キックは必ず 0。
   * 先行入力の段数をここで受け取らないと、時間切れした段数が残ってキックの当たり判定が左拳の位置で取られる（実測）。
   */
  begin(attack: AttackData, step = 0): void {
    this.attack = attack;
    this.elapsed = 0;
    this.hitDone = false;

    // 何段目かは姿勢の左右反転に使う。攻撃の種類が違えば必ず 1 段目扱い。
    this._comboStep = attack.kind === AttackKind.Kick ? 0 : Mathf.clamp(step, 0, 1);
    this.bufferedStep = 0;
    this.comboUntil = this.now + attack.totalSeconds + this.comboWindowSeconds;

    if (this.anim) this.anim.ComboStep = this._comboStep;

    if (this.motor && this.motor.beltFacing) {
      this.motor.snapToLaneFacing();
      this.anim?.cancelAim();
    }
    this.aimAtNearestEnemy();

    // 踏み込み。拳（または足）が届く間合いまでだけ詰める。距離を見ずに固定量だと、近いときに拳が体へ入り、遠いときに届かない。
    if (this.motor) {
      const gap = attack.kind === AttackKind.Kick ? this.kickGap : this.hitGap;
      let lunge = attack.lungeDistance;
      if (this.aimDistance > 0.01) lunge = Mathf.clamp(this.aimDistance - gap, 0, attack.lungeDistance);
      // 踏み込みは打撃の 1 コマあたりの移動を増やさないよう、発生＋持続に分けて運ぶ。
      this.motor.lunge(lunge, attack.startupSeconds + attack.activeSeconds + attack.recoverySeconds * 0.6, attack.id);
    }

    this.log(`[Combat] attack ${attack.id} step=${this._comboStep}`);
    this.attackStarted.emit(attack);
  }

  /**
   * 攻撃の出始めに相手へ向く（ソフトオートエイム）。止まったまま殴ると「前を向いたまま横の敵を殴って空振り」になるため、
   * 一番近い相手の方向へ体を向ける（回る角度には上限を置く）。
   */
  private aimAtNearestEnemy(): void {
    if (!this.anim) return;

    let best: CombatEnemy | null = null;
    let bestDist = this.autoAimRange;
    const pos = this.deps.body.position;

    for (const enemy of this.deps.enemies()) {
      if (!enemy || !enemy.isAlive) continue;

      const d = enemy.position.clone().sub(pos);
      d.y = 0;

      // 一列の戦闘では、背後の敵へ半端に振り向かない。
      if (this.motor && this.motor.beltFacing && d.x * this.motor.laneFacingSign <= 0) continue;

      const dist = d.length();
      if (dist >= bestDist) continue;
      best = enemy;
      bestDist = dist;
    }

    if (best) {
      if (!this.motor || !this.motor.beltFacing) this.anim.aimAt(best.position, this.autoAimMaxDegrees);
      this.aimDistance = bestDist;
    } else {
      this.aimDistance = 0;
    }
  }

  /** 掴まれた等で攻撃を続けられないとき、構えを打ち切りにする。放置すると「拳を突き出したまま固まる」画になる。 */
  cancelAttack(): void {
    this.attack = null;
    this.elapsed = 0;
    this.hitDone = false;
    this.buffered = null;
    this.bufferedStep = 0;
    this.bufferedAge = 0;
  }

  private tickAttack(): void {
    // 殴られてひるんだら振りは中断する。中断しないと、姿勢は「ひるみ」のまま判定だけが発生の時刻に来て、拳が伸びていないのに当たる（＝見た目とズレる）。
    if (this.stats.isStunned || this.stats.isDead) { this.cancelAttack(); return; }

    const attack = this.attack!;
    this.elapsed += this.dt;

    if (this.traceFist) this.logFist();

    if (!this.hitDone && this.elapsed >= attack.startupSeconds) {
      this.hitDone = true;
      this.resolveHit(attack);
    }

    if (this.elapsed >= attack.totalSeconds) {
      this.attack = null;
      this.elapsed = 0;
      this.hitDone = false;
    }
  }

  /**
   * 1 振りのヒット処理。**当てるのは 1 体だけ。** 拳の範囲内に複数入っていても、拳に一番近い 1 体を選んで終わる。
   * 範囲内の全員に当てていたころは、hitLanded が人数分発火してヒットストップ・カメラ揺れ・打撃音が重なり、1 発が「連打」に聞こえた。
   */
  private resolveHit(attack: AttackData): void {
    const fist = this.fistPoint();

    let hitEnemy: CombatEnemy | null = null;
    let nearestGap = Number.POSITIVE_INFINITY;

    for (const enemy of this.deps.enemies()) {
      if (!enemy || !enemy.isAlive) continue;
      if (!this.inFistReach(fist, enemy)) continue;

      // 範囲内に複数いるときは、拳の軸に一番近い体を 1 体だけ選ぶ。同距離なら列挙順で先に見つかったほうを残す（決定的）。
      const d = fist.clone().sub(enemy.position);
      d.y = 0;
      const gap = d.length();
      if (gap >= nearestGap) continue;

      nearestGap = gap;
      hitEnemy = enemy;
    }

    if (hitEnemy) {
      const result = hitEnemy.takeHit(this.stats.state, attack);
      this.log(`[Combat] hit ${attack.id} dmg=${result.damage.toFixed(0)} stagger=${result.stagger}`);
      this.hitLanded.emit(result);
    } else if (this.traceFist) {
      this.log(`[Combat] miss ${attack.id} fist=(${fist.x.toFixed(2)}, ${fist.y.toFixed(2)}, ${fist.z.toFixed(2)})`);
    }
  }

  /** 拳が相手の体に届いているか。相手を縦のカプセル（半径 bodyRadius）とみなし、拳との水平距離で判定する。高さは膝より上・頭より下に入っていること。 */
  inFistReach(fist: THREE.Vector3, enemy: CombatEnemy): boolean {
    const root = enemy.position;
    if (fist.y < root.y + 0.25 || fist.y > root.y + 1.60) return false;
    const d = fist.clone().sub(root);
    d.y = 0;
    return d.length() <= this.fistRadius + this.bodyRadius;
  }

  /** 攻撃が当たる点。パンチは拳、キックは右足。VRM の読み込み前は attackOrigin で代用する。 */
  fistPoint(): THREE.Vector3 {
    const rig = this.anim?.rig;
    if (rig && rig.Ready) {
      if (this.attack?.kind === AttackKind.Kick) {
        if (rig.RFoot) return rig.RFoot.position.clone();
      } else {
        const hand = this._comboStep === 1 ? rig.LHand : rig.RHand;
        if (hand) return hand.position.clone();
      }
    }
    return this.deps.attackOrigin?.() ?? this.deps.body.position.clone();
  }

  private logFist(): void {
    if (!this.attack) return;
    const f = this.fistPoint().sub(this.deps.body.position);
    this.log(`[Fist] ${this.attack.id} t=${this.elapsed.toFixed(3)} animT=${(this.anim?.stateTime ?? -1).toFixed(3)} dz=${f.z.toFixed(2)} y=${f.y.toFixed(2)} aim=${this.aimDistance.toFixed(2)}`);
  }
}
