/**
 * サンドボックス（?sandbox）で、彼女のアニメータを「指定の状態に留める」ための操り手。
 *
 * CharacterAnimator は毎フレーム、彼女の状態（PlayerStats）・攻撃（CombatView）・掴み（GrappleView）から
 * 状態を決め直す。内部の _state を書き換えるだけだと、次のフレームで Idle に戻る
 * （Walk は動いていない、Attack は攻撃中でない、Grabbed は掴まれていない、と判定されるため）。
 * ここではゲームと同じ入口（本物の PlayerStats の forceDown / staggered、攻撃と掴みの見せかけ）を使い、
 * アニメータ自身の遷移でその状態へ入れる。ゲームロジック（敵 AI・拘束の進行・カメラ）は動かさない。
 *
 * DOM や描画には触らない（テストで状態が保たれるかを確かめるため）。
 */
import * as THREE from 'three';
import { AttackData, AttackLibrary, GrappleKind, HitResult, StaggerTier } from './core';
import { PlayerStats } from './game/playerStats';
import { Signal } from './game/signal';
import { AnimState, CharacterAnimator, CombatView, GrappleView } from './rig/characterAnimator';
import { UTransform } from './unity/transform';

export const ATTACK_LIGHT = 0;
export const ATTACK_HEAVY = 1;
export const ATTACK_BREAK = 2;

/** 攻撃の種類（J / K / L）ごとの本物の攻撃データ。 */
const attackFactories: Record<number, () => AttackData> = {
  [ATTACK_LIGHT]: AttackLibrary.light,
  [ATTACK_HEAVY]: AttackLibrary.heavy,
  [ATTACK_BREAK]: AttackLibrary.breakAttack,
};

/** 攻撃を 1 回振り終えてから、次を振るまでの間（秒）。 */
const AttackGapSeconds = 0.45;
/** 怯みが解けてから、次の被弾までの間（秒）。 */
const StaggerGapSeconds = 2.0;
/** 倒れる動きを繰り返し見るときの 1 周（秒）。倒れ終えて床に留まる姿も見えるだけ取る。 */
const DownCycleSeconds = 3.5;
/** 起き上がりを見るとき、倒れてから起き上がりを頼むまで（秒）。 */
const GetUpRequestAfter = 1.2;
/** 起き上がり終えてから、次に倒れるまで（秒）。 */
const GetUpIdleSeconds = 0.8;
/** 歩きの速さ（m/s）と、往復する範囲（原点から ±m）。 */
const WalkSpeed = 1.1;
const WalkRange = 2.5;

/** 移植側に入口が無く、サンドボックスでも作れない状態。 */
export const UnsupportedStates: ReadonlySet<AnimState> = new Set([AnimState.Guard]);

/** 掴みの見せかけ。PoseGrabbed が読む値だけを持つ（重みはすべて 0 = レーンの拘束）。 */
class GrappleStub implements GrappleView {
  isGrappled = false;
  isHandingOff = false;
  kind = GrappleKind.Back;
  pushPulse = 0;
  wallPinWeight = 0;
  isWallTransition = false;
  wallSplitWeight = 0;
  wallGangWeight = 0;
  captor: unknown | null = null;
  strugglePulse = 0;
}

/** 攻撃の見せかけ。 */
class CombatStub implements CombatView {
  isAttacking = false;
  currentAttack: AttackData | null = null;
  readonly attackStarted = new Signal<AttackData>();
}

export class SandboxPuppet {
  readonly stats: PlayerStats;
  readonly grapple = new GrappleStub();
  readonly combat = new CombatStub();

  /** いま見せている状態（アニメータの実際の状態とは別。Down を見ていても途中は GetUp になる等）。 */
  motion: AnimState = AnimState.Idle;
  attackKind = ATTACK_LIGHT;
  staggerTier: StaggerTier = StaggerTier.Small;
  grabKind: GrappleKind = GrappleKind.Back;
  /** ダウンで前へ崩れるか（false は後ろへ倒れる）。 */
  downForward = false;

  private _timer = 0;
  private _idleFor = 0;
  private _lastDt = 0;
  private _walkSign = 1;

  constructor(readonly animator: CharacterAnimator, readonly model: UTransform, stats?: PlayerStats) {
    this.stats = stats ?? new PlayerStats();
    animator.stats = this.stats;
    animator.grapple = this.grapple;
    animator.combat = this.combat;
  }

  /** 見せる状態を切り替える。前の状態の名残（ダウン・怯み・掴み）はすべて解く。 */
  set(motion: AnimState): void {
    this.motion = motion;
    this.reset();
    this.enter();
  }

  /** 同じ状態のまま最初からやり直す（攻撃の種類・怯み段階・掴みの種類を変えたとき）。 */
  restart(): void {
    this.set(this.motion);
  }

  get unsupported(): boolean {
    return UnsupportedStates.has(this.motion);
  }

  /** 1 フレーム分。アニメータの lateUpdate より前に呼ぶ。 */
  tick(dt: number): void {
    this.stats.update(dt);
    this._timer += dt;
    this._lastDt = dt;
    this.grapple.strugglePulse = Math.max(0, this.grapple.strugglePulse - dt * 4);

    switch (this.motion) {
      case AnimState.Walk: this.tickWalk(dt); break;
      case AnimState.Stagger:
        if (!this.stats.isStunned && this._timer >= StaggerGapSeconds) this.hit();
        break;
      case AnimState.Down:
        if (this._timer >= DownCycleSeconds) this.restart();
        break;
      case AnimState.GetUp: this.tickGetUp(); break;
      case AnimState.Attack: this.tickAttack(); break;
      default: break;
    }
  }

  /** もがきの脈（掴まれているときだけ効く）。 */
  struggle(): void {
    if (this.grapple.isGrappled) this.grapple.strugglePulse = 1;
  }

  // ---------------------------------------------------------------- 内部

  private reset(): void {
    this._timer = 0;
    this._idleFor = 0;
    this.stats.restoreAll();
    this.stats.isMoving = false;
    this.grapple.isGrappled = false;
    this.grapple.strugglePulse = 0;
    this.combat.isAttacking = false;
    this.combat.currentAttack = null;
    // 倒れたまま別の状態へ移ると、アニメータの「倒れている時間」（9999 秒で入れた）が残って床に寝たままになる。
    // ゲームの復帰と同じ合図で倒れを切り上げ、通常の起き上がりを経て次の状態へ入れる。
    if (this.animator.current === AnimState.Down) this.stats.revived.emit();
    const p = this.model.position;
    if (p.x !== 0 || p.z !== 0) {
      this.model.position = new THREE.Vector3(0, p.y, 0);
      this.animator.teleported();
    }
  }

  private enter(): void {
    switch (this.motion) {
      case AnimState.Walk:
        this._walkSign = 1;
        this.stats.isMoving = true;
        break;
      case AnimState.Stagger:
        this.hit();
        break;
      case AnimState.Down:
        this.stats.forceDown({ seconds: 9999, reason: 'sandbox', forward: this.downForward, launchDistance: 0 });
        break;
      case AnimState.GetUp:
        this.stats.forceDown({ seconds: GetUpRequestAfter, reason: 'sandbox', forward: this.downForward, launchDistance: 0 });
        break;
      case AnimState.Attack:
        this.swing();
        break;
      case AnimState.Grabbed:
        this.grapple.kind = this.grabKind;
        this.grapple.isGrappled = true;
        break;
      default:
        break;
    }
  }

  private hit(): void {
    this._timer = 0;
    // damage を 0 にすると PlayerFace が表情をスキップする（if (result.damage > 0)）。
    // 怯みの段階に応じたダメージを入れて、体と顔が一緒に反応するようにする。
    const damage = this.staggerTier === StaggerTier.Small ? 8
      : this.staggerTier === StaggerTier.Medium ? 18
      : this.staggerTier === StaggerTier.Large ? 30 : 42;
    const result = new HitResult(damage, this.staggerTier);
    // stun は Unity の既定のまま。1.2 秒にすると hit() が繰り返され、
    // 表情がリセットされ続けて「ずっと目を閉じたまま」になる。
    // 目を閉じる長さは PlayerFace の hurtEyesClosedSeconds が持つ。
    this.stats.addStun(result.stunSeconds);
    this.stats.staggered.emit(result);
    this.stats.hitReceived.emit(result);
  }

  private swing(): void {
    this._timer = 0;
    const attack = (attackFactories[this.attackKind] ?? AttackLibrary.light)();
    this.combat.currentAttack = attack;
    this.combat.isAttacking = true;
    this.combat.attackStarted.emit(attack);
  }

  private tickAttack(): void {
    const attack = this.combat.currentAttack;
    if (this.combat.isAttacking) {
      if (attack && this._timer >= attack.totalSeconds) {
        this.combat.isAttacking = false;
        this._timer = 0;
      }
    } else if (this._timer >= AttackGapSeconds) {
      this.swing();
    }
  }

  private tickGetUp(): void {
    if (this.stats.isDown) {
      this._idleFor = 0;
      if (!this.stats.isGettingUp && this._timer >= GetUpRequestAfter) this.stats.requestGetUp();
      return;
    }
    // 起き上がり終えて構えに戻ったら、少し立たせてからもう一度倒す。
    if (this.animator.current !== AnimState.Idle) return;
    this._idleFor += this._lastDt;
    if (this._idleFor >= GetUpIdleSeconds) this.restart();
  }

  private tickWalk(dt: number): void {
    const p = this.model.position;
    let z = p.z + this._walkSign * WalkSpeed * dt;
    if (Math.abs(z) > WalkRange) {
      // 端で向きを変えると歩き姿の確認にならないので、反対端へ戻す（その 1 フレームは移動として数えない）。
      z = -this._walkSign * WalkRange;
      this.model.position = new THREE.Vector3(p.x, p.y, z);
      this.animator.teleported();
      return;
    }
    this.model.position = new THREE.Vector3(p.x, p.y, z);
  }
}
