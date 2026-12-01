// Feel/HeldBellyPunchDirector.Attack.cs の PlaceThenAttack / BeginOrderedAttack の移植。
// コルーチンは src/game/coroutines.ts のジェネレータ（stop は finally を走らせない）を使う。
import * as THREE from 'three';
import { Mathf } from '../unity/math';
import { GrappleKind } from '../core';
import { PunchZone } from './playerStats';
import type { EnemyBrain } from './enemyBrain';
import type { PlayerGrapple } from './playerGrapple';
import { placementSeconds, choosePunchSide, fistHoldSeconds, finisherPower, bellyPunchPower, facePunchPower, beatAt, BellyWindupBeats, FaceWindupBeats } from './heldBellyPunchAttack';
import { HeldPunchPhase } from './heldBellyPunchDirector';

/** 位置合わせ・発注の依存。 */
export interface PlacementEnv {
  dt(): number;
  time(): number;
  log?(message: string): void;
  /** ヒット待ちのタイムアウトを延長する（C# の _hitTimeout）。演出側が自分の時計を持つときだけ渡す。 */
  extendHitTimeout?(seconds: number): void;
}

/** 位置合わせが続けてよいか（C# の CanContinuePlacement）。 */
export function canContinuePlacement(enemy: EnemyBrain | null, captor: EnemyBrain | null,
  grapple: PlayerGrapple<any> | null, openingThrow: boolean, thrower: EnemyBrain | null,
  phase: number): boolean {
  return !!enemy && enemy.isActiveAndEnabled && enemy.isAlive &&
    !!grapple && grapple.isGrappled && !grapple.isHandingOff &&
    grapple.kind === GrappleKind.Back && grapple.captor === captor &&
    (openingThrow ? thrower === enemy : (phase === HeldPunchPhase.Combo || phase === HeldPunchPhase.Finisher));
}

/**
 * 攻撃役を短く歩かせてから、投げまたはパンチを指示する（C# の PlaceThenAttack）。
 * stop されたときは finally が走らないので、呼び出し側が releaseLock を呼ぶこと。
 */
export function* placeThenAttack(
  enemy: EnemyBrain, captor: EnemyBrain | null, spot: THREE.Vector3, yaw: number,
  zone: PunchZone, moveDistance: number, openingThrow: boolean, isFinisher: boolean,
  env: PlacementEnv,
  canContinue: () => boolean,
  begin: () => boolean,
  onSettled: (started: boolean) => void,
): Generator<void, void, void> {
  const from = enemy.pos.clone();
  const fromYaw = enemy.yaw;
  const seconds = placementSeconds(moveDistance);
  let t = 0;
  while (t < seconds) {
    t += env.dt();
    if (!canContinue()) { onSettled(false); return; }
    const k = Mathf.smoothStep(0, 1, Mathf.clamp01(t / seconds));
    enemy.place(from.clone().lerp(spot, k), fromYaw + (yaw - fromYaw) * k);
    yield;
  }
  if (!canContinue()) { onSettled(false); return; }
  enemy.place(spot.clone(), yaw);

  // トークンが埋まっていても少し待つ（0.5 秒）
  const orderUntil = env.time() + 0.5;
  let started = false;
  while (!started && env.time() < orderUntil) {
    if (!canContinue()) { onSettled(false); return; }
    started = begin();
    if (!started) yield;
  }
  if (started) {
    if (!openingThrow) env.extendHitTimeout?.(isFinisher ? 1.8 : 1.5);
    env.log?.(`[HeldPunch] placed ${enemy.name} dist=${moveDistance.toFixed(2)}m t=${seconds.toFixed(2)}s`);
  } else {
    env.log?.(`[HeldPunch] place order failed ${enemy.name} phase=${enemy.phase} dist=${moveDistance.toFixed(2)}m`);
  }
  onSettled(started);
}

/** 次の一発を始める（C# の BeginOrderedAttack）。 */
export function beginOrderedAttack(enemy: EnemyBrain, zone: PunchZone, openingThrow: boolean,
  isFinisher: boolean, hitIndex: number, cameraOnHerRight: boolean,
  fistHoldBase: number, env: PlacementEnv): boolean {
  enemy.setTagRest(0);
  enemy.stayPlanted(2.6);
  if (openingThrow) return enemy.tryStartHeldThrow(true);

  const punchLeft = choosePunchSide(cameraOnHerRight, hitIndex);
  const power = isFinisher ? finisherPower(zone)
    : (zone === PunchZone.Face ? facePunchPower(hitIndex) : bellyPunchPower(hitIndex));
  const hold = fistHoldSeconds(zone, hitIndex, isFinisher, fistHoldBase);
  const beats = zone === PunchZone.Body ? BellyWindupBeats : FaceWindupBeats;
  const windupScale = isFinisher
    ? (zone === PunchZone.Face ? 1.38 : 1.48)
    : beatAt(beats, hitIndex);
  return enemy.tryStartTagPunch(zone, true, hold, punchLeft, power, windupScale);
}
