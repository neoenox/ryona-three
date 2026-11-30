// Feel/HeldBellyPunchDirector.cs と .HandOff.cs の移植（状態機械の骨組み）。
// 背後拘束中の腹パン演出: 投げ待ち → 5 発コンボ → カメラ戻り → 引き渡し or 継続。
// Unity の MonoBehaviour / Camera / EnemyRegistry / 音 依存は入力（Env）で受け取る。
import * as THREE from 'three';
import { Mathf } from '../unity/math';
import { GrappleKind } from '../core';
import { PunchZone, type PlayerStats } from './playerStats';
import type { PlayerGrapple } from './playerGrapple';
import { EnemyPhase, type EnemyBrain } from './enemyBrain';
import { Coroutines } from './coroutines';
import { beginOrderedAttack, placeThenAttack, canContinuePlacement, type PlacementEnv } from './heldBellyPunchPlacement';
import { gapAfter, attackerSpot, chooseComboZone, bellyPunchPower, facePunchPower, choosePunchSide, fistHoldSeconds } from './heldBellyPunchAttack';

/** 演出の段階（C# の HeldBellyPunchDirector.Phase）。 */
export enum HeldPunchPhase {
  Idle = 0,
  WaitingThrow = 1,
  Combo = 2,
  HandOffWait = 3,
  Finisher = 4,
  Collapse = 5,
  FinisherDodge = 6,
}

export interface HeldPunchSettings {
  throwDelaySeconds: number;
  comboHits: number;
  facePunchChance: number;
  comboIntervalSeconds: number;
  hitPoseSeconds: number;
  fistHoldSeconds: number;
  comboTailSeconds: number;
  finisherHoistSeconds: number;
  handOffDelaySeconds: number;
  releaseGraceSeconds: number;
  retrySeconds: number;
  restartCooldownSeconds: number;
  maxAttempts: number;
  attackerSearchRange: number;
  /** 顔トドメの回避を始めるリード秒。 */
  evadeLeadSeconds: number;
  /** トドメ命中後の崩れを保持する秒。 */
  collapseHoldSeconds: number;
  /** トドメで倒すときの飛距離・高さ。 */
  finisherLaunchDistance: number;
  finisherLaunchHeight: number;
}

export const defaultHeldPunchSettings: HeldPunchSettings = {
  throwDelaySeconds: 1.6,
  comboHits: 5,
  facePunchChance: 0.5,
  comboIntervalSeconds: 0.68,
  hitPoseSeconds: 0.80,
  fistHoldSeconds: 0.24,
  comboTailSeconds: 0.35,
  finisherHoistSeconds: 0.55,
  handOffDelaySeconds: 1,
  releaseGraceSeconds: 0.6,
  retrySeconds: 0.6,
  restartCooldownSeconds: 3.0,
  maxAttempts: 8,
  attackerSearchRange: 2.5,
  evadeLeadSeconds: 0.42,
  collapseHoldSeconds: 0.46,
  finisherLaunchDistance: 0.45,
  finisherLaunchHeight: 0.08,
};

/** 彼女のアニメータへの呼び出し（C# の CharacterAnimator.PlayHeld* / EndHeldThrowLead など）。被弾の姿勢（折れ・首の反動・グロッキー）を起動する。 */
export interface HeldPunchAnim {
  playThrowLead(): void;
  endThrowLead(): void;
  clearGroggy(): void;
  playBellyPunch(seconds: number, fatigue: number, impact: number, holdSeconds: number, finalHit: boolean, keepGroggy: boolean): void;
  playFacePunch(seconds: number, push: THREE.Vector3, strength: number, fatigue: number, finalHit: boolean, keepGroggy: boolean): void;
}

/** 外部依存（Unity の FindFirstObjectByType 相当）。 */
export interface HeldPunchEnv extends PlacementEnv {
  enemies(): readonly EnemyBrain[];
  stats: PlayerStats<any>;
  random(): number;
  /** 引き渡しを試す（GrappleHandOff.TryChain）。 */
  tryChain(): boolean;
  /** カメラが演出用の構図に fighting いるか（Hold 中は引き渡しを遅らせる）。 */
  isCameraFocusing(): boolean;
  onPerformed?(): void;
  /** カメラが彼女の右側にあるか（殴る腕の選択）。 */
  cameraOnHerRight?(): boolean;
  /** 位置合わせコルーチンを進める。 */
  coroutines: Coroutines;
  /** 彼女の被弾姿勢（アニメータ）。無ければ姿勢は起動しない（ヘッドレス）。 */
  anim?: () => HeldPunchAnim | null;
  /** トドメの一発を発注する（EnemyBrain.TryStartTagPunch）。 */
  tryOrderFinisherAttack?(zone: PunchZone): boolean;
  /** トドメの構えを始める（CharacterAnimator.SetFinisherHoist）。 */
  setFinisherHoist?(on: boolean): void;
  /** 崩れかたの姿勢を始める（CharacterAnimator.SetFinisherBuckle）。 */
  setFinisherBuckle?(seconds: number, depth: number): void;
  /** 拘束役を退かせる（EnemyBrain.BeginEvade）。 */
  beginCaptorEvade?(distance: number, seconds: number): void;
  /** トドメ命中で倒す（PlayerStats.forceDown）。 */
  forceDownForFinisher?(zone: PunchZone, distance: number, height: number): void;
  /** ヒットストップ・揺れ（演出）。 */
  onFinisherImpact?(zone: PunchZone): void;
}

/** 背後拘束中の腹パン演出。 */
export class HeldBellyPunchDirector {
  readonly settings: HeldPunchSettings;
  private phase = HeldPunchPhase.Idle;
  private throwTimer = 0;
  private guardTimer = 0;
  private handOffTimer = 0;
  private cooldown = 0;
  private hits = 0;
  private attempts = 0;
  private zone: PunchZone = PunchZone.Body;
  private hasAttacker = false;
  private thrower: EnemyBrain | null = null;
  private dreadEnemy: EnemyBrain | null = null;
  private comboPuncher: EnemyBrain | null = null;
  private nextPunchTimer = 0;
  private impactPulseValue = 0;
  private bellyHits = 0;
  private orderPower = 1;
  private orderHold = 0.24;
  private finisherShotBlendValue = 0;
  private punchInFlight = false;
  private throwLanded = false;
  private hitTimeout = 0;
  // --- トドメ（C# の Phase.Finisher / FinisherDodge / Collapse） ---
  private finisherHoistTimer = 0;
  private finisherOrdered = false;
  private finisherPunchInFlight = false;
  private finisherDodge = false;
  private dodgeTimeout = 0;
  private collapseTimer = 0;

  private get coroutines(): Coroutines { return this.env.coroutines; }

  /** 位置合わせが終わってから発注するため、演出側の命中待ちも延ばす（C# の _hitTimeout）。 */
  private placementEnv(): PlacementEnv {
    const env = this.env;
    return {
      dt: () => env.dt(),
      time: () => env.time(),
      log: message => env.log?.(message),
      extendHitTimeout: seconds => { this.hitTimeout = Math.max(this.hitTimeout, seconds); },
    };
  }

  constructor(private readonly env: HeldPunchEnv, settings: Partial<HeldPunchSettings> = {}) {
    this.settings = { ...defaultHeldPunchSettings, ...settings };
  }

  get currentPhase(): HeldPunchPhase { return this.phase; }
  get isPerforming(): boolean { return this.phase === HeldPunchPhase.Combo; }
  /** カメラが演出の構図で寄る段階か（連撃・トドメ・崩れ。C# の IsCameraActive）。 */
  get isCameraActive(): boolean {
    return this.phase === HeldPunchPhase.Combo || this.phase === HeldPunchPhase.Finisher ||
      this.phase === HeldPunchPhase.FinisherDodge || this.phase === HeldPunchPhase.Collapse;
  }
  /** 連撃の狙い（腹 / 顔）。カメラの構図が分かれる。 */
  get comboZone(): PunchZone { return this.zone; }
  /** 当たった瞬間の寄り（1 から 0 へ戻る）。 */
  get impactPulse(): number { return this.impactPulseValue; }
  /** 決めの全身ショットへの切り替え（0 = 寄り、1 = 全身）。 */
  get finisherShotBlend(): number { return this.finisherShotBlendValue; }
  get comboHitsLanded(): number { return this.hits; }
  get comboHitsTotal(): number { return Math.max(1, this.settings.comboHits); }
  get lastLandedZone(): PunchZone { return this.zone; }
  get nextThrowRemaining(): number {
    return this.phase === HeldPunchPhase.WaitingThrow ? Math.max(0, this.throwTimer) : 0;
  }
  get hasAttackerFlag(): boolean { return this.hasAttacker; }
  get dreadTarget(): EnemyBrain | null { return this.dreadEnemy; }
  /** 連撃で殴っている敵（透かし処理が、殴打役を近接フェードから守るのに使う）。 */
  get currentPuncher(): EnemyBrain | null { return this.comboPuncher; }

  /** 狙いを決めて構い始める相手を設定する。 */
  setDreadTarget(enemy: EnemyBrain | null): void {
    if (this.dreadEnemy === enemy) return;
    this.dreadEnemy = enemy;
  }

  /** 背後拘束が始まった（Unity の Start 相当）。 */
  onGrappleStarted(grapple: PlayerGrapple<any> | null): void {
    if (!grapple) return;
    this.phase = HeldPunchPhase.WaitingThrow;
    this.throwTimer = this.settings.throwDelaySeconds;
    this.attempts = 0;
    this.hits = 0;
  }

  /** 拘束が解けた。 */
  onGrappleEnded(): void {
    this.phase = HeldPunchPhase.Idle;
    this.thrower = null;
    this.dreadEnemy = null;
    this.hasAttacker = false;
  }

  /** 投げが着地した（C# の OnHeldThrowLanded）。次の更新で同じ敵が一発目を打つ。 */
  onHeldThrowLanded(attacker: EnemyBrain | null): void {
    if (this.phase !== HeldPunchPhase.Combo || this.throwLanded) return;
    if (attacker) this.thrower = attacker;
    this.throwLanded = true;
    this.punchInFlight = false;
    this.attempts = 0;
    this.nextPunchTimer = 0;
    this.bellyHits = 0;
    // 投げは「食らい」でなく腹パン体勢への移行。顔パンのときは腹を差し出さない（前傾したまま顔が隠れる）。
    const anim = this.env.anim?.();
    anim?.clearGroggy();
    if (this.zone === PunchZone.Body) anim?.playThrowLead();
  }

  /** 直近の update に渡された拘束（releaseWithFinisherDown が解放に使う）。 */
  private lastGrapple: PlayerGrapple<any> | null = null;

  /** 毎フレーム。 */
  update(dt: number, grapple: PlayerGrapple<any> | null): void {
    this.lastGrapple = grapple;
    if (this.cooldown > 0) this.cooldown = Math.max(0, this.cooldown - dt);
    if (this.guardTimer > 0) this.guardTimer = Math.max(0, this.guardTimer - dt);
    this.env.coroutines.update();
    if (this.impactPulseValue > 0) this.impactPulseValue = Math.max(0, this.impactPulseValue - dt * 8);
    {
      const finishing = this.phase === HeldPunchPhase.Finisher || this.phase === HeldPunchPhase.FinisherDodge || this.phase === HeldPunchPhase.Collapse ||
        (this.phase === HeldPunchPhase.Combo && this.hits >= this.comboHitsTotal);
      const target = finishing ? 1 : 0;
      this.finisherShotBlendValue = Mathf.moveTowards(this.finisherShotBlendValue, target,
        dt / (target > 0.5 ? Math.max(0.12, 0.35) : 0.25));
      if (this.phase === HeldPunchPhase.Idle || this.phase === HeldPunchPhase.WaitingThrow) this.finisherShotBlendValue = 0;
    }

    switch (this.phase) {
      case HeldPunchPhase.WaitingThrow:
        this.throwTimer -= dt;
        if (this.throwTimer <= 0 && this.attempts < this.settings.maxAttempts) {
          this.attempts++;
          this.tryOrderThrow(grapple);
        }
        break;
      case HeldPunchPhase.Combo:
        // 実際の命中は EnemyBrain の Strike → PlayerStats.ReceiveHit が行い、
        // このクラスはイベントを購読して hits を数える（onHit）。ここは打つ側を順に発注する。
        this.updateCombo(dt, grapple);
        break;
      case HeldPunchPhase.HandOffWait:
        this.updateHandOff(dt, grapple);
        break;
      case HeldPunchPhase.Finisher:
        this.updateFinisher(dt);
        break;
      case HeldPunchPhase.FinisherDodge:
        this.updateFinisherDodge(dt);
        break;
      case HeldPunchPhase.Collapse:
        this.collapseTimer -= dt;
        if (this.collapseTimer <= 0) this.releaseWithFinisherDown();
        break;
      default:
        break;
    }
  }

  /** 正面の敵に投げを発注する（見つかれば Combo へ進む）。 */
  private tryOrderThrow(grapple: PlayerGrapple<any> | null): void {
    if (!grapple || !grapple.isGrappled) { this.phase = HeldPunchPhase.Idle; return; }
    const captor = grapple.captor;
    const her = this.env.stats.position;
    let best: EnemyBrain | null = null;
    let bestDist = this.settings.attackerSearchRange;
    for (const enemy of this.env.enemies()) {
      if (!enemy || !enemy.isAlive || !enemy.isActiveAndEnabled || enemy === captor ||
        enemy.isHolding || enemy.isRising || enemy.isFlanking || enemy.isHandOffLocked) continue;
      if (enemy.phase === EnemyPhase.Windup || enemy.phase === EnemyPhase.Attack || enemy.phase === EnemyPhase.Stagger) continue;
      const off = enemy.pos.clone().sub(her);
      off.y = 0;
      if (off.dot(this.env.stats.forward) <= 0.05) continue; // 正面寄りだけ
      const d = enemy.pos.distanceTo(her);
      if (d >= bestDist) continue;
      best = enemy; bestDist = d;
    }
    if (!best) { this.throwTimer = this.settings.retrySeconds; return; }

    this.zone = chooseComboZone(this.settings.facePunchChance, this.env.random());
    this.thrower = best;
    this.hasAttacker = true;
    best.cancelBystanderWindup(0);
    if (!best.tryReserveTagPunchToken()) {
      this.hasAttacker = false;
      this.throwTimer = 0.3;
      return;
    }
    this.setDreadTarget(best);
    // 起点の立ち位置は彼女の前方 0.82m。z は彼女に合わせる（C# の OpeningStandOff）。
    const herVec = her as unknown as { x: number; y: number; z: number };
    const goalVec = new THREE.Vector3(herVec.x + 0.82, best.pos.y, herVec.z);
    const yaw = Math.atan2(-1, 0);
    const moveDistance = best.pos.distanceTo(goalVec);
    const begin = () => beginOrderedAttack(best, this.zone, true, false, 0,
      this.env.cameraOnHerRight?.() ?? false, this.settings.fistHoldSeconds, this.placementEnv());
    const canGo = () => canContinuePlacement(best, captor, grapple, true, best, this.phase as number);
    if (moveDistance <= 0.05) {
      best.place(goalVec, yaw);
      if (begin()) { this.hits = 0; this.phase = HeldPunchPhase.Combo; this.throwLanded = false; this.punchInFlight = false; }
      else { this.setDreadTarget(null); this.throwTimer = this.settings.retrySeconds; }
      return;
    }
    best.lockForHandOff(0.9, false);
    // Unity の UpdateOpeningThrow:581 どおり、発注したら次の試行まで待つ。待たないと位置合わせ中に毎フレーム発注し直す。
    this.throwTimer = Math.max(0.2, this.settings.retrySeconds);
    this.coroutines.start(placeThenAttack(best, captor, goalVec, yaw, this.zone, moveDistance,
      true, false, this.placementEnv(), canGo, begin, started => {
        if (started) { this.hits = 0; this.phase = HeldPunchPhase.Combo; this.throwLanded = false; this.punchInFlight = false; }
        else { this.setDreadTarget(null); this.throwTimer = this.settings.retrySeconds; }
      }));
  }

  /** 彼女の前の立ち位置と向き（C# の PlaceForOpeningPunch / TryOrderAttack の standOff）。 */
  private standSpot(puncher: EnemyBrain): { spot: THREE.Vector3; yaw: number } {
    const h = this.env.stats.position;
    const f = this.env.stats.forward;
    const len = Math.hypot(f.x, f.z);
    const nx = len > 1e-4 ? f.x / len : 1;
    const nz = len > 1e-4 ? f.z / len : 0;
    // 立ち位置の式は heldBellyPunchAttack.attackerSpot と 1 つ（腹 0.85m / 顔 1.05m）。
    // 高さだけは従来どおり、殴る敵の足元（puncher.pos.y）に合わせる。
    const spot = attackerSpot(new THREE.Vector3(h.x, puncher.pos.y, h.z), new THREE.Vector3(f.x, 0, f.z),
      this.zone, false, 0.85, 1.05);
    return { spot, yaw: Math.atan2(-nx, -nz) };
  }

  /** コンボ中の 1 発ずつの発注（C# の UpdateCombo）。 */
  private updateCombo(dt: number, grapple: PlayerGrapple<any> | null): void {
    if (!this.throwLanded) return;
    if (this.hits >= this.comboHitsTotal) return;
    if (!grapple || !grapple.isGrappled) return;

    if (this.thrower) {
      const puncher = this.thrower;
      this.comboPuncher = puncher;
      this.thrower = null;
      const { spot, yaw } = this.standSpot(puncher);
      puncher.place(spot, yaw);
      puncher.stayPlanted(1.2);
      const left = choosePunchSide(this.env.cameraOnHerRight?.() ?? false, 0);
      const power = this.zone === PunchZone.Face ? facePunchPower(0) : bellyPunchPower(0);
      this.orderPower = power;
      this.orderHold = this.settings.fistHoldSeconds;
      if (puncher.tryStartOpeningPunch(this.zone, this.settings.fistHoldSeconds, power, left)) {
        this.punchInFlight = true;
        this.hitTimeout = 1.2;
        return;
      }
    }

    if (this.punchInFlight) {
      this.hitTimeout -= dt;
      if (this.hitTimeout <= 0) {
        this.punchInFlight = false;
        this.nextPunchTimer = Math.max(0.2, this.settings.retrySeconds);
        this.attempts++;
      }
      return;
    }

    this.nextPunchTimer -= dt;
    if (this.nextPunchTimer > 0) return;
    if (this.orderNextPunch(grapple)) { this.punchInFlight = true; this.hitTimeout = 1.2; return; }

    this.attempts++;
    if (this.attempts >= Math.max(1, this.settings.maxAttempts)) { this.beginHandOffWait(); return; }
    this.nextPunchTimer = 0.25;
  }

  /** コンボ中、次の一発を発注する（C# の TryOrderAttack(openingThrow: false)）。始められたら true。 */
  private orderNextPunch(grapple: PlayerGrapple<any> | null): boolean {
    const captor = grapple?.captor ?? null;
    const puncher = this.comboPuncher;
    if (!grapple || !puncher || !puncher.isAlive || puncher.isHandOffLocked || puncher.isHolding) return false;
    const { spot, yaw } = this.standSpot(puncher);
    const begin = () => {
      this.orderPower = this.zone === PunchZone.Face ? facePunchPower(this.hits) : bellyPunchPower(this.hits);
      this.orderHold = fistHoldSeconds(this.zone, this.hits, false, this.settings.fistHoldSeconds);
      return beginOrderedAttack(puncher, this.zone, false, false, this.hits,
        this.env.cameraOnHerRight?.() ?? false, this.settings.fistHoldSeconds, this.placementEnv());
    };
    const canGo = () => canContinuePlacement(puncher, captor, grapple, false, null, this.phase as number);
    const moveDistance = puncher.pos.distanceTo(spot);
    if (moveDistance <= 0.05) { puncher.place(spot, yaw); return begin(); }
    puncher.lockForHandOff(0.8, false);
    this.coroutines.start(placeThenAttack(puncher, captor, spot, yaw, this.zone, moveDistance,
      false, false, this.placementEnv(), canGo, begin, () => {}));
    return true;
  }

  /** 1 発が当たった（EnemyBrain の命中イベントから呼ぶ）。 */
  onHit(zone: PunchZone): void {
    if (this.phase !== HeldPunchPhase.Combo || this.hits >= this.comboHitsTotal) return;
    this.hits++;
    // Unity の OnHitReceived（HeldBellyPunchDirector.cs:692）どおり、空振りで溜めた回数を次の一発へ持ち越さない。
    this.attempts = 0;
    this.zone = zone;
    this.impactPulseValue = 1;
    this.env.onPerformed?.();
    this.punchInFlight = false;
    let liftBeat = 0;
    if (zone === PunchZone.Body) this.bellyHits++;
    const finalHit = this.hits >= this.comboHitsTotal;
    const gap = finalHit ? 0 : gapAfter(this.hits, this.zone, this.settings.comboIntervalSeconds);
    const anim = this.env.anim?.();
    if (anim) {
      if (zone === PunchZone.Face) {
        anim.endThrowLead();
        // フックは打つ腕の外側から内側へ入る。首も拳が進む側へ振る（C# の OnHitReceived）。
        const faceFatigue = Mathf.inverseLerp(1, 4, this.hits);
        const faceSeconds = !finalHit
          ? Math.max(this.settings.hitPoseSeconds, gapAfter(this.hits, zone, this.settings.comboIntervalSeconds) + 0.70)
          : Math.max(this.settings.hitPoseSeconds, this.settings.comboTailSeconds + 0.25);
        anim.playFacePunch(faceSeconds, this.pushDirection(), facePunchPower(Math.max(0, this.hits - 1)), faceFatigue, finalHit, false);
      } else {
        const fatigue = Mathf.inverseLerp(1, 4, this.bellyHits);
        const basePose = this.settings.hitPoseSeconds + 0.32 * fatigue;
        // 折れの長さは次の一発の間隔から逆算し、拘束役が腹を差し出す拍と必ず一致させる。
        const poseSeconds = finalHit
          ? Math.max(basePose, this.settings.comboTailSeconds + 0.25)
          : Math.max(basePose, (gap + 0.26) / 0.72);
        // 折れの深さは打たれた回数ではなく、その一発の強さに合わせる。
        const impact = Mathf.lerp(0.80, 1.60, Mathf.inverseLerp(0.74, 1.50, this.orderPower));
        anim.playBellyPunch(poseSeconds, fatigue, impact, this.orderHold, finalHit, false);
        if (!finalHit) liftBeat = poseSeconds * 0.72 - 0.26;
      }
    }
    this.nextPunchTimer = Math.max(0.1, gap, liftBeat);
    if (this.hits >= this.comboHitsTotal) this.beginHandOffWait();
  }

  /** 顔パンの首の振れる向き（C# の push: 打つ側の前 × 0.55 − 外側）。 */
  private pushDirection(): THREE.Vector3 {
    const p = this.comboPuncher;
    if (!p) return new THREE.Vector3(this.env.stats.forward.x, 0, this.env.stats.forward.z);
    const fwd = new THREE.Vector3(Math.sin(p.yaw), 0, Math.cos(p.yaw));
    const outside = new THREE.Vector3(Math.cos(p.yaw), 0, -Math.sin(p.yaw)).multiplyScalar(p.usesLeftPunch ? -1 : 1);
    return fwd.multiplyScalar(0.55).sub(outside);
  }

  /** コンボ終了: 引き渡せれば HandOffWait、否则トドメ（C# の FinishCombo）。 */
  private beginHandOffWait(): void {
    if (this.env.tryChain()) {
      this.phase = HeldPunchPhase.HandOffWait;
      this.handOffTimer = Math.max(0, this.settings.handOffDelaySeconds);
      return;
    }
    this.beginFinisher();
  }

  /** トドメ: グロッキーのあと抱え上げ、顔なら回避を挟む。 */
  private beginFinisher(): void {
    this.phase = HeldPunchPhase.Finisher;
    this.finisherHoistTimer = Math.max(0.05, this.settings.finisherHoistSeconds);
    this.finisherOrdered = false;
    this.finisherPunchInFlight = false;
    this.finisherDodge = false;
    this.attempts = 0;
    this.env.onPerformed?.();
    this.env.setFinisherHoist?.(true);
    this.env.log?.('[HeldPunch] combo → groggy → hoist for finisher');
  }

  /**
   * トドメ役を選んで発注する（C# の TryOrderAttack(isFinisher: true)）。
   * 5 発目まで殴った敵を再利用し、必要なら立ち位置まで歩かせる。別の遠い敵に
   * その場でジャブを振らせると届かず、トドメだけ空振りして消える。
   */
  private tryOrderFinisher(): boolean {
    const grapple = this.lastGrapple;
    if (!grapple?.isGrappled) return false;
    const captor = grapple.captor as EnemyBrain | null;
    const eligible = (e: EnemyBrain | null | undefined): e is EnemyBrain => !!e && e.isAlive && e.isActiveAndEnabled &&
      !e.isHolding && !e.isRising && !e.isFlanking && !e.isHandOffLocked && e !== captor &&
      e.phase !== EnemyPhase.Windup && e.phase !== EnemyPhase.Attack && e.phase !== EnemyPhase.Stagger;

    let best = eligible(this.comboPuncher) ? this.comboPuncher : null;
    if (!best) {
      const her = this.env.stats.position;
      let bestDist = Math.max(1, this.settings.attackerSearchRange);
      for (const enemy of this.env.enemies()) {
        if (!eligible(enemy)) continue;
        const off = enemy.pos.clone().sub(her);
        off.y = 0;
        if (off.lengthSq() < 1e-4 || off.normalize().dot(this.env.stats.forward) < -0.2) continue;
        const d = enemy.pos.distanceTo(her);
        if (d >= bestDist) continue;
        best = enemy;
        bestDist = d;
      }
    }
    if (!best || !best.tryReserveTagPunchToken()) return false;

    const { spot, yaw } = this.standSpot(best);
    const begin = () => beginOrderedAttack(best, this.zone, false, true, this.comboHitsTotal,
      this.env.cameraOnHerRight?.() ?? false, this.settings.fistHoldSeconds, this.placementEnv());
    const canGo = () => canContinuePlacement(best, captor, grapple, false, null, this.phase as number);
    this.setDreadTarget(best);
    const moveDistance = best.pos.distanceTo(spot);
    if (moveDistance <= 0.05) {
      best.place(spot, yaw);
      return begin();
    }
    best.lockForHandOff(0.8, false);
    this.coroutines.start(placeThenAttack(best, captor, spot, yaw, this.zone, moveDistance,
      false, true, this.placementEnv(), canGo, begin, started => {
        if (!started) {
          best.releaseToken();
          this.finisherOrdered = false;
          this.finisherPunchInFlight = false;
          this.setDreadTarget(null);
        }
      }));
    return true;
  }
  private updateFinisher(dt: number): void {
    if (this.finisherHoistTimer > 0) { this.finisherHoistTimer -= dt; return; }
    // 顔トドメは命中直前に拘束役を退かせ、彼女を崩れかからせる。
    if (!this.finisherDodge && this.zone === PunchZone.Face && this.comboPuncher) {
      const seconds = this.comboPuncher.tagPunchSecondsToStrike ?? Infinity;
      if (Number.isFinite(seconds) && seconds <= this.settings.evadeLeadSeconds) {
        this.beginFaceFinisherDodge();
        return;
      }
    }
    if (this.finisherPunchInFlight) {
      this.hitTimeout -= dt;
      if (this.hitTimeout <= 0) {
        this.finisherPunchInFlight = false;
        if (++this.attempts >= 3) this.releaseWithFinisherDown();
      }
      return;
    }
    if (this.finisherOrdered) return;
    if (this.tryOrderFinisher() || this.env.tryOrderFinisherAttack?.(this.zone)) {
      this.finisherOrdered = true;
      this.finisherPunchInFlight = true;
      this.hitTimeout = 1.6;
      return;
    }
    if (++this.attempts >= 4) this.releaseWithFinisherDown();
  }

  private beginFaceFinisherDodge(): void {
    this.finisherDodge = true;
    this.dodgeTimeout = Math.max(0.1, this.settings.evadeLeadSeconds) + 0.12;
    this.env.beginCaptorEvade?.(0.95, 0.28);
    this.env.setFinisherHoist?.(false);
    this.env.setFinisherBuckle?.(0.42, 1);
    this.phase = HeldPunchPhase.FinisherDodge;
    this.env.log?.('[HeldPunch] face dodge begin');
  }

  private updateFinisherDodge(dt: number): void {
    this.dodgeTimeout -= dt;
    if (this.dodgeTimeout > 0) return;
    // 命中が来なければ保険の解放ダウンへ（詰み防止）。
    this.releaseWithFinisherDown();
  }

  /** トドメの命中を受け取る（EnemyBrain の Strike → PlayerStats.ReceiveHit から呼ぶ）。 */
  onFinisherHit(zone: PunchZone): void {
    if (this.phase !== HeldPunchPhase.Finisher && this.phase !== HeldPunchPhase.FinisherDodge) return;
    this.env.setFinisherHoist?.(false);
    const wasDodge = this.phase === HeldPunchPhase.FinisherDodge;
    this.zone = zone;
    this.env.onFinisherImpact?.(zone);
    // 崩れの姿勢は Down 移行の SnapshotPose に残す（ここで消すと腰が跳ねる）。keepGroggy で保つ。
    const anim = this.env.anim?.();
    if (anim) {
      anim.endThrowLead();
      if (wasDodge || zone === PunchZone.Face) {
        anim.playFacePunch(wasDodge ? 0.42 : 0.85, this.pushDirection(), 1.45, 1, true, true);
      } else {
        anim.playBellyPunch(1.00, 1, 1.95, 0.48, true, true);
      }
    }
    this.releaseWithFinisherDown();
  }

  private releaseWithFinisherDown(): void {
    // Unity の ReleaseWithFinisherDown（HeldBellyPunchDirector.cs:1122-1165）と同じ順: 拘束役を 0.55 秒止めて拘束を解き、
    // それからダウンさせる。解かないと、ダウンと馬乗りが進む間も彼女が後ろから抱えられた立ち姿のまま残る
    // （facemount #469 以降 grappled=true のまま、#600 / #1091 で立った彼女の足元で馬乗りが進んでいた）。
    const grapple = this.lastGrapple;
    if (grapple?.isGrappled) {
      (grapple.captor as { lockForHandOff?(seconds: number): void } | null)?.lockForHandOff?.(0.55);
      grapple.release();
    }
    this.env.forceDownForFinisher?.(this.zone, this.settings.finisherLaunchDistance, this.settings.finisherLaunchHeight);
    this.env.log?.(`[HeldPunch] finisher → down (${this.zone === PunchZone.Face ? 'face' : 'belly'})`);
    this.reset();
    this.onGrappleEnded();
  }

  private updateHandOff(dt: number, grapple: PlayerGrapple<any> | null): void {
    // カメラが演出中なら引き渡しを遅らせる
    if (this.env.isCameraFocusing()) {
      this.handOffTimer = Math.max(0, this.settings.handOffDelaySeconds);
      return;
    }
    this.handOffTimer -= dt;
    if (this.handOffTimer > 0) return;

    this.phase = HeldPunchPhase.Idle;
    const hits = this.hits;
    if (this.env.tryChain()) {
      this.env.log?.(`[HeldPunch] combo end ${hits}/${this.comboHitsTotal} → hand off`);
      this.holdOthers(this.settings.releaseGraceSeconds);
      return;
    }
    this.continueHold(grapple);
  }

  /** 引き渡さず拘束を継続する。 */
  private continueHold(grapple: PlayerGrapple<any> | null): void {
    if (grapple?.isGrappled) grapple.hooks.clearWallExit?.();
    this.env.log?.(`[HeldPunch] combo end ${this.hits}/${this.comboHitsTotal} → hold continues`);
    this.holdOthers(this.settings.releaseGraceSeconds);
    this.startComboCooldown(grapple);
    this.hasAttacker = false;
  }

  /** 次のコンボまでクールタイムを置く。背面拘束なら投げ待ちへ戻る。 */
  private startComboCooldown(grapple: PlayerGrapple<any> | null): void {
    this.attempts = 0;
    this.cooldown = Math.max(0.1, this.settings.restartCooldownSeconds);
    if (!grapple || !grapple.isGrappled || grapple.kind !== GrappleKind.Back) {
      this.phase = HeldPunchPhase.Idle;
      return;
    }
    this.phase = HeldPunchPhase.WaitingThrow;
    this.throwTimer = this.cooldown;
  }

  /** 8m 以内の敵の追撃を控えさせる。 */
  private holdOthers(seconds: number): void {
    const her = this.env.stats.position;
    for (const enemy of this.env.enemies()) {
      if (!enemy || !enemy.isAlive) continue;
      if (enemy.pos.distanceTo(her) > 8) continue;
      enemy.holdFire(seconds);
    }
  }

  /** 待機中の傍観者が構い始めるのを止める。 */
  suppressBystanders(seconds: number, grapple: PlayerGrapple<any> | null): void {
    const captor = grapple?.captor ?? null;
    const her = this.env.stats.position;
    for (const enemy of this.env.enemies()) {
      if (!enemy || !enemy.isAlive || enemy === captor || enemy === this.dreadEnemy ||
        enemy === this.thrower || enemy.isTagPunch || enemy.isPreparingHeldThrow) continue;
      if (enemy.pos.distanceTo(her) > 8) continue;
      enemy.cancelBystanderWindup(seconds);
    }
  }

  reset(): void {
    this.phase = HeldPunchPhase.Idle;
    this.hits = 0;
    this.attempts = 0;
    this.thrower = null;
    this.dreadEnemy = null;
    this.hasAttacker = false;
  }
}

