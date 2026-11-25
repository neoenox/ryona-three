// Feel/GrappleHandOff.cs の移植。拘束の「引き渡し（たらい回し）」。
// Unity の MonoBehaviour / EnemyRegistry / Random / 撮影バースト依存は入力で受け取る。
import * as THREE from 'three';
import { GrappleKind, CombatConstants as C } from '../core';
import { EnemyPhase, type EnemyBrain } from './enemyBrain';
import type { PlayerGrapple } from './playerGrapple';

export interface HandOffEnv {
  /** 場にいる敵（EnemyRegistry.All）。 */
  enemies(): readonly EnemyBrain[];
  random(): number;
  log?(message: string): void;
  onHandOff?(from: string | undefined, to: string | undefined, kind: GrappleKind): void;
}

/** 引き渡しの判定と実行。 */
export class GrappleHandOff {
  /** 引き渡せる距離（既定 2.5m）。 */
  range = 2.5;
  /** コンボ後の引き渡し確率（既定 0.35）。 */
  chance = 0.35;
  /** 抽選の固定（検証用）。 */
  forceKind: 'pin' | 'back' | null = null;
  private preRolled: boolean | null = null;
  private grapple: PlayerGrapple<any> | null = null;

  constructor(private readonly env: HandOffEnv) {}

  /** コンボ後に 3 体目へ引き渡すか事前判定する。 */
  decideAfterCombo(comboPuncher: EnemyBrain | null, hold: PlayerGrapple<any> | null): boolean {
    this.preRolled = null;
    this.grapple = hold;
    if (!hold || !hold.isGrappled || hold.isHandingOff) return false;
    const chance = Math.max(0, Math.min(1, this.chance));
    if (chance <= 0) return false;
    const exclude = chance >= 0.99 ? null : comboPuncher;
    if (!this.hasReceiverCandidate(hold, exclude)) return false;
    const pass = chance >= 0.99 || this.env.random() < chance;
    this.preRolled = pass;
    return pass;
  }

  /** 受け取り候補がいるか（彼女の正面側・Range 以内・空き状態）。 */
  private hasReceiverCandidate(hold: PlayerGrapple<any>, exclude: EnemyBrain | null): boolean {
    for (const enemy of this.env.enemies()) {
      if (!enemy || !enemy.isActiveAndEnabled || enemy === hold.captor || enemy === exclude ||
        !enemy.isAlive || enemy.isRising || enemy.isHolding) continue;
      if (enemy.phase === EnemyPhase.Stagger) continue;
      const offset = enemy.pos.clone().sub(hold.body.position);
      const facing = new THREE.Vector3(Math.sin(hold.body.yaw), 0, Math.cos(hold.body.yaw));
      if (offset.dot(facing) <= 0.05) continue;
      if (offset.length() < this.range) return true;
    }
    return false;
  }

  /** コンボ後に通常の構図へ戻ってから抽選する。渡せたら true。 */
  tryChain(hold: PlayerGrapple<any> | null): boolean {
    this.grapple = hold;
    if (!hold || !hold.isGrappled || hold.isHandingOff) {
      this.preRolled = null;
      return false;
    }
    const roll = this.preRolled ?? (this.env.random() < Math.max(0, Math.min(1, this.chance)));
    this.preRolled = null;
    const handed = roll && this.tryHandOff(hold);
    this.env.log?.(`[HandOff] roll chance=${this.chance.toFixed(2)} → ` +
      (handed ? '渡した' : roll ? '渡し先なし（拘束継続）' : '渡さない（拘束継続）'));
    return handed;
  }

  private tryHandOff(hold: PlayerGrapple<any>): boolean {
    const captor = hold.captor;
    if (!captor) return false;
    const best = this.findReceiver(hold, false);
    if (!best) return false;
    const kind = this.forceKind === 'pin' ? GrappleKind.Pin
      : this.forceKind === 'back' ? GrappleKind.Back
        : this.env.random() < 0.5 ? GrappleKind.Pin : GrappleKind.Back;
    hold.handOff(best, kind, true);
    this.env.onHandOff?.(captor.name, best.name, kind);
    this.env.log?.(`[HandOff] ${captor.name} → ${best.name} kind=${kind} ` +
      `dist=${best.pos.distanceTo(hold.body.position).toFixed(2)}`);
    return true;
  }

  /** 押さえつけの膝 5 発のあと、背面拘束へ引き渡す。 */
  tryPinChain(hold: PlayerGrapple<any>): void {
    if (!hold.isGrappled || hold.kind !== GrappleKind.Pin ||
      !hold.stats || hold.stats.isDead || hold.stats.isDown || hold.stats.hasHeldBellyDown) return;
    const receiver = this.findReceiver(hold, true);
    if (receiver && hold.tryStartPinHandOff(receiver)) {
      this.env.onHandOff?.(hold.captor?.name, receiver.name, GrappleKind.Back);
    }
  }

  /** 受け取り先を選ぶ（最も近い敵）。 */
  private findReceiver(hold: PlayerGrapple<any>, behind: boolean): EnemyBrain | null {
    let best: EnemyBrain | null = null;
    let bestDistance = this.range;
    for (const enemy of this.env.enemies()) {
      if (!enemy || enemy === hold.captor || !enemy.isAlive || enemy.isRising) continue;
      if (behind && (!enemy.isActiveAndEnabled || enemy.isHandOffLocked || enemy.isFlanking ||
        enemy.isPushing || enemy.isCatching || enemy.moveSpeed <= 0)) continue;
      if (enemy.phase === EnemyPhase.Windup || enemy.phase === EnemyPhase.Attack ||
        enemy.phase === EnemyPhase.Stagger || enemy.isHolding) continue;
      const offset = enemy.pos.clone().sub(hold.body.position);
      const facing = new THREE.Vector3(Math.sin(hold.body.yaw), 0, Math.cos(hold.body.yaw));
      const forward = offset.dot(facing);
      if (behind ? forward > -C.BackGrabStandoff : forward <= 0.05) continue;
      const d = offset.length();
      if (d >= bestDistance) continue;
      best = enemy;
      bestDistance = d;
    }
    return best;
  }

  /** 状態を捨てる（再読み込み時）。 */
  reset(): void {
    this.preRolled = null;
    this.grapple = null;
  }
}
