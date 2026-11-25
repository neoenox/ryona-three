// PlayerWristLock.cs の移植。背中側で両手首をつなぐ拘束リング。連打で割る短時間の状態異常。
// 式・状態は C# を逐語で写す。Time / PlayerStats / PlayerGrapple / 敵への反撃（TakeHit）は注入する。
import { WristLockRules, EnemyRole } from '../core/rules';
import type { EnemyBrain } from './enemyBrain';

/** 手首ロックが外へ頼むこと。 */
export interface WristLockEnv {
  time(): number;
  isDead(): boolean;
  isDown(): boolean;
  isGrappled(): boolean;
  log?(message: string): void;
  /** 割ったとき、近くの攻撃役へ怯みだけの一撃を返す（C# の AttackLibrary.Light + flinch 12）。 */
  counterHit?(attacker: EnemyBrain): void;
  /** 割ったときの距離判定に使う、攻撃役と彼女の間の距離（m）。 */
  distanceTo?(attacker: EnemyBrain): number;
}

export class PlayerWristLock {
  readonly rules: WristLockRules;
  private locked = false;
  private elapsed = 0;
  private _inputs = 0;
  private endedAt = -1;
  private attacher: EnemyBrain | null = null;
  private penaltyUntil = -1;
  /** 検証用（-wristlocktest）: 2 秒後から、道具役の敵に必ず付けさせる。 */
  forceTest = false;
  private broken: Array<() => void> = [];

  constructor(private readonly env: WristLockEnv, rules: WristLockRules = WristLockRules.default) {
    this.rules = rules;
  }

  get isLocked(): boolean { return this.locked; }
  get remaining(): number { return Math.max(0, this.rules.durationSeconds - this.elapsed); }
  get remainingRatio(): number { return this.remaining / Math.max(0.01, this.rules.durationSeconds); }
  get inputs(): number { return this._inputs; }
  get inputsToBreak(): number { return this.rules.inputsToBreak; }
  get inGrace(): boolean { return this.rules.isInGrace(this.env.time(), this.endedAt); }
  get moveScale(): number { return this.locked ? this.rules.moveScale : 1; }
  get hasGrabPenalty(): boolean { return this.env.time() < this.penaltyUntil; }
  get escapeNeedScale(): number { return this.locked || this.hasGrabPenalty ? this.rules.escapeNeedScale : 1; }
  /** 輪を付けた敵（割ったときの反撃の相手）。 */
  get currentAttacher(): EnemyBrain | null { return this.attacher; }

  onBroken(fn: () => void): void { this.broken.push(fn); }

  /** 毎フレーム（C# の Update）。forceTest のときの付与は candidates から探す。 */
  update(dt: number, candidates: readonly EnemyBrain[] = []): void {
    if (!this.locked) {
      if (this.forceTest && this.env.time() > 2) {
        for (const e of candidates) {
          if (e && e.role === EnemyRole.Tools && this.tryAttach(e)) { this.forceTest = false; break; }
        }
      }
      return;
    }
    this.elapsed += dt;
    if (this.rules.isExpired(this.elapsed)) this.end(false);
  }

  tryAttach(attacker: EnemyBrain | null): boolean {
    if (this.locked || this.env.isDead() || this.env.isDown()) return false;
    if (!this.rules.canAttach(this.env.time(), this.endedAt, this.env.isGrappled(), this.env.isDown())) return false;
    this.locked = true;
    this.elapsed = 0;
    this._inputs = 0;
    this.attacher = attacker;
    this.env.log?.(`[WristLock] attached by ${attacker ? attacker.name : '?'}`);
    return true;
  }

  /** 攻撃入力を割る入力として受ける。 */
  breakInput(): void {
    if (!this.locked) return;
    this._inputs++;
    this.env.log?.(`[WristLock] break input ${this._inputs}/${this.rules.inputsToBreak}`);
    if (this.rules.isBroken(this._inputs)) this.end(true);
  }

  /** 掴まれたので輪を外す。必要回数への倍率だけ残す。 */
  detachOnGrab(): void {
    if (!this.locked) return;
    this.end(false, true);
  }

  /**
   * PlayerGrapple.Begin の手首ロック分岐（PlayerGrapple.Hold.cs）。
   * 猶予中は掴みを拒み、ロック中なら外して倍率を返す。
   */
  grabPenalty(): { escapeNeedScale: number } | 'none' | 'refuse' {
    if (!this.locked && this.inGrace) return 'refuse';
    let penalty = this.locked;
    if (penalty) this.detachOnGrab();
    else if (this.hasGrabPenalty) penalty = true;
    return penalty ? { escapeNeedScale: this.rules.escapeNeedScale } : 'none';
  }

  private end(broken: boolean, keepPenalty = false): void {
    this.locked = false;
    this.endedAt = this.env.time();
    this.elapsed = 0;
    this._inputs = 0;
    if (keepPenalty) this.penaltyUntil = this.env.time() + this.rules.graceSeconds;
    this.env.log?.(`[WristLock] end broken=${broken} penalty=${keepPenalty}`);
    const attacher = this.attacher;
    if (broken) {
      for (const fn of this.broken) fn();
      if (attacher && (this.env.distanceTo?.(attacher) ?? Infinity) < 2.5) this.env.counterHit?.(attacher);
    }
    this.attacher = null;
  }
}
