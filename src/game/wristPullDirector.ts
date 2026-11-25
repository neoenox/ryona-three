// Feel/WristPullDirector.cs の移植。手首ロック連動の引き寄せ（道具役 × 打撃役・掴み役の連携）。
// InputReader / EnemyRegistry / PlayerWristLock は入力で受け取る。
import * as THREE from 'three';
import { CombatConstants as C, EnemyRole } from '../core';
import { EnemyBrain, WristPullReach } from './enemyBrain';
import type { PlayerGrapple } from './playerGrapple';

/** 引き寄せの構え（輪が付いてから掴む瞬間まで）の秒数。 */
export const PullWindupSeconds = 0.9;
/** 頭突きで押し返せる、掴む瞬間の前の幅（秒）。 */
export const CounterWindow = 0.16;
/** 押し返された敵がよろける秒数。 */
export const CounterStaggerSeconds = 0.9;
/** 候補が見つからないときの再試行の間隔。 */
export const RetrySeconds = 0.4;

export interface WristPullEnv {
  enemies(): readonly EnemyBrain[];
  herPos(): THREE.Vector3;
  herForward(): THREE.Vector3;
  time(): number;
  /** 入力（light/heavy/break のいずれか）。 */
  attackPressed(): boolean;
  log?(message: string): void;
}

/** 手首ロック連動の引き寄せ。 */
export class WristPullDirector {
  private puller: EnemyBrain | null = null;
  private nextTryAt = 0;
  private inputUsed = false;
  private pullsLanded = 0;
  private counters = 0;
  /** 検証用（-wristpulltest）: 輪が付いた瞬間に、引き寄せ役を正面 1.9m に置く。 */
  test = false;
  /** 検証用（-wristpullcounter）: 掴む瞬間の手前で自動で頭突きを入れる。 */
  testCounter = false;
  private testArranged = false;

  constructor(private readonly env: WristPullEnv) {}

  get currentPuller(): EnemyBrain | null { return this.puller; }
  get pullsLandedCount(): number { return this.pullsLanded; }
  get counterCount(): number { return this.counters; }

  /** 毎フレーム。 */
  update(dt: number, grapple: PlayerGrapple<any>, wristLocked: boolean, down: boolean, dead: boolean): void {
    void dt;
    if (this.puller) { this.tickPull(grapple); return; }
    if (!wristLocked) return;
    // 検証用の配置は輪が付いた瞬間に行う（待つ間に別の敵が掴むと引き寄せを撮れない）。
    if (this.test && !this.testArranged) { this.testArranged = true; this.arrangeTestPuller(); }
    if (grapple.isGrappled || grapple.isHandingOff || down || dead) return;
    if (this.env.time() < this.nextTryAt) return;
    this.tryStartPull();
  }

  private tickPull(grapple: PlayerGrapple<any>): void {
    const p = this.puller!;
    if (!p.isPreparingWristPull) {
      if (grapple.isGrappled && grapple.captor === p) {
        this.pullsLanded++;
        this.env.log?.(`[WristPull] pulled in by ${p.name} → 正面拘束`);
      }
      this.puller = null;
      return;
    }
    const left = p.wristPullSecondsToStrike;
    let pressed = this.env.attackPressed();
    if (this.testCounter && !Number.isNaN(left) && left <= CounterWindow * 0.5) pressed = true;
    if (pressed) this.tryCounter();
  }

  /** 頭突きで押し返す（掴む瞬間の手前 CounterWindow 秒以内、1 回だけ）。 */
  tryCounter(): boolean {
    if (!this.puller || this.inputUsed) return false;
    this.inputUsed = true;
    const left = this.puller.wristPullSecondsToStrike;
    if (Number.isNaN(left) || left > CounterWindow) {
      this.env.log?.(`[WristPull] counter too early left=${left.toFixed(2)}`);
      return false;
    }
    this.counters++;
    this.env.log?.(`[WristPull] headbutt counter left=${left.toFixed(2)} → ${this.puller.name} よろける`);
    this.puller.counterWristPull(CounterStaggerSeconds);
    this.puller = null;
    this.nextTryAt = this.env.time() + 1.2;
    return true;
  }

  /** 検証用の配置（C# の ArrangeTestPuller）。 */
  private arrangeTestPuller(): void {
    const her = this.env.herPos();
    const forward = this.env.herForward().clone().setY(0);
    if (forward.lengthSq() > 1e-4) forward.normalize(); else forward.set(1, 0, 0);
    let chosen: EnemyBrain | null = null;
    let index = 0;
    for (const e of this.env.enemies()) {
      if (!e || !e.isActiveAndEnabled || !e.isAlive) continue;
      if (!chosen && e.role !== EnemyRole.Tools) { chosen = e; continue; }
      // 引き寄せ役以外（輪を付けた道具役も）は止めて遠ざける。
      e.cancelBystanderWindup(0);
      e.lockForHandOff(12);
      const away = e.pos.clone().sub(her); away.y = 0;
      if (away.lengthSq() < 3 * 3) e.place(her.clone().addScaledVector(forward, -3.2).add(new THREE.Vector3(0.01 * ++index, 0, 0)), e.yaw);
    }
    if (!chosen) return;
    chosen.cancelBystanderWindup(0);
    const spot = her.clone().addScaledVector(forward, 1.9); spot.y = chosen.pos.y;
    chosen.place(spot, Math.atan2(-forward.x, -forward.z));
    this.env.log?.(`[WristPull] test arranged puller=${chosen.name} at 1.9m`);
  }

  /** 正面から引き込める最も近い敵を探して発注する。 */
  private tryStartPull(): void {
    const her = this.env.herPos();
    const forward = this.env.herForward().clone().setY(0);
    let best: EnemyBrain | null = null;
    let bestDistance = Infinity;
    for (const e of this.env.enemies()) {
      if (!e || !e.isActiveAndEnabled || !e.isAlive || e.role === EnemyRole.Tools) continue;
      const to = e.pos.clone().sub(her);
      to.y = 0;
      const distance = to.length();
      if (distance < C.PinMinDistance || distance > WristPullReach) continue;
      if (to.dot(forward) <= 0) continue; // 背中側は対象外
      if (distance < bestDistance) { bestDistance = distance; best = e; }
    }
    if (!best) { this.nextTryAt = this.env.time() + RetrySeconds; return; }
    best.cancelBystanderWindup(0);
    if (!best.tryStartWristPull(PullWindupSeconds)) {
      this.nextTryAt = this.env.time() + 0.1;
      return;
    }
    this.puller = best;
    this.inputUsed = false;
  }

  reset(): void {
    this.puller = null;
    this.inputUsed = false;
    this.nextTryAt = 0;
    this.testArranged = false;
    this.pullsLanded = 0;
    this.counters = 0;
  }
}
