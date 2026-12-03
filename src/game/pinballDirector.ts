// Feel/PinballDirector.cs の移植（挟み撃ちの突き飛ばし）。
// 式・定数は C# を逐語で写す。Unity の InputReader / ThirdPersonCamera / 音は入力で受け取る。
import * as THREE from 'three';
import { AttackLibrary, GrappleKind } from '../core';
import { PinballRules, PinballTiming } from '../core/rules';
import { EnemyPhase, type EnemyBrain } from './enemyBrain';
import type { PlayerGrapple } from './playerGrapple';
import { BlowHitDeadlineSeconds, BlowFoldSeconds, HandOffWaitSeconds, RearResetSeconds, FinishWindupScale, FinishHitDeadlineSeconds, stepInGoal, stepInBlend, sandwichHandOffKind, FinishFallbackDamage, FinishFallbackPartDamage, FinishFallbackHeldBelly } from './pinballFinish';

export const CatchLeadSeconds = 0.63;   // 0.13 + 0.33 + 0.17
/** 受け止めの窓から受け渡しまでの間（C# RunRounds の WaitForSeconds(CatchLeadSeconds + 0.12f) の 0.12）。 */
export const HandOffBeatSeconds = 0.12;
/** 受け渡しから次の往復が始まるまでの待ち（C# RunRounds の WaitForSeconds(0.9f)）。 */
export const RoundRestSeconds = 0.9;
/** 1 往復の所要（受け止め 0.63 ＋ 間 0.12 ＋ 待ち 0.9）。C# RunRounds と同値。 */
export const RoundSeconds = CatchLeadSeconds + HandOffBeatSeconds + RoundRestSeconds;
export const RollCheckSeconds = 1;
export const AfterGrappleGraceSeconds = 1.5;
export const OpeningTimeoutSeconds = 2.5;
export const OpeningStandOff = 1.0;
export const SandwichBlows = 4;
/** C# StepIn の const float stepSeconds = 0.25f（:502）。 */
const StepInSeconds = 0.25;

/** C# の StepIn の 1 回分（from/to を固定して SmoothStep で補間する）。 */
interface StepInState {
  who: EnemyBrain;
  from: THREE.Vector3;
  fromYaw: number;
  to: THREE.Vector3;
  toYaw: number;
  elapsed: number;
}

/** 最短経路で yaw を補間する（C# の Quaternion.Slerp 相当）。 */
function blendYaw(from: number, to: number, s: number): number {
  let d = (to - from) % (Math.PI * 2);
  if (d > Math.PI) d -= Math.PI * 2;
  else if (d < -Math.PI) d += Math.PI * 2;
  return from + d * s;
}

/** 外部依存（Unity の InputReader / Camera / Registry）。 */
export interface PinballEnv {
  enemies(): readonly EnemyBrain[];
  playerPos(): { x: number; y: number; z: number };
  time(): number;
  random(): number;
  /** 別の演出が走っているか（HeldBellyPunch.CurrentPhase != Idle など）。 */
  otherSequenceBusy(): boolean;
  heldPunchActive(): boolean;
  log?(message: string): void;
  onEscape?(): void;
  onFinish?(): void;
}

/** 挟み撃ちのディレクタ（開始判定・ラウンド進行・入力判定）。 */
export class PinballDirector {
  readonly rules: PinballRules;
  private active = false;
  private round = -1;
  private roundsRunning = false;
  private inputUsed = false;
  private nextAllowed = 0;
  private initialized = false;
  private nextRollAt = 0;
  private catchAt = 0;
  private front: EnemyBrain | null = null;
  private rear: EnemyBrain | null = null;
  private lastBusyAt = -Infinity;
  private openingDeadline = 0;
  private finishPending = false;
  private finishDeadline = 0;
  private sandwichStep = 0;
  private sandwichNextAt = 0;
  private sandwichHitterLeft = false;
  private sandwichHitter: EnemyBrain | null = null;
  /** 挟み撃ちで打ち終えた本数（C# の Sandwich の for の i）。命中数とは別に数える。 */
  private sandwichBlow = 0;
  private sandwichLanded = 0;
  private inSandwich = false;
  /** 現在时刻（ラウンド進行用、update で進める）。 */
  private now = 0;
  /** いまの往復に入ったか（C# RunRounds の for の周回の頭まで来たか）。 */
  private roundStarted = false;
  /** 受け渡し（最終ラウンドなら挟み撃ち）を行う時刻。C# の WaitForSeconds(CatchLeadSeconds + 0.12f) の明け。 */
  private handOffAt = 0;
  /** 受け渡し後、次の往復が始まる時刻。C# の WaitForSeconds(0.9f) の明け。 */
  private roundRestUntil = 0;
  /** ピンポンを掛けている相手（解除でピンポン中フラグを戻すため保持する。C# の _grapple）。 */
  private grappled: PlayerGrapple<any> | null = null;
  /** 進行中の StepIn（C# の :491-516 の for ループ相当）。 */
  private stepInState: StepInState | null = null;
  /** この StepIn が終わったら締めの構えへ入る（C# の FinishPunch の yield return StepIn）。 */
  private finishStepIn = false;

  constructor(private readonly env: PinballEnv, rules: PinballRules = PinballRules.default) {
    this.rules = rules;
  }

  get isActive(): boolean { return this.active; }
  get currentRound(): number { return this.round; }
  get nextCatchAt(): number { return this.catchAt; }
  get blockedByOtherSequence(): boolean { return this.isOtherSequenceBusy(); }
  /** 前後の 2 体（カメラが二人の中間を映すのに使う）。 */
  get frontEnemy(): EnemyBrain | null { return this.front; }
  get rearEnemy(): EnemyBrain | null { return this.rear; }
  get isInSandwich(): boolean { return this.inSandwich; }
  get sandwichLandedCount(): number { return this.sandwichLanded; }

  /** 最初の開始を seconds 秒あとにする（C# の Start: _nextAllowed = Time.time + 4）。 */
  delayFirstStart(seconds: number): void { this.nextAllowed = this.env.time() + seconds; }

  private testArranged = false;
  get isTestArranged(): boolean { return this.testArranged; }

  /**
   * 検証用（-pinballtest）: 敵が前後に揃うのを待たず、自分で並べて必ず始める。
   * 開始直後に敵がまだ湧いていないこともあるので、成功するまで再試行する（C# の Update の該当部分）。
   */
  updateTest(grapple: PlayerGrapple<any>, cooldownSeconds: number, down: boolean, dt = 1 / 60): void {
    this.now = this.env.time();
    // dt を 0 で渡すと、挟み撃ち・締めの StepIn（elapsed += dt）が進まず、挟み撃ちの最初の一発の手前で止まる
    // （?pinballtest の撮影で #272 の sandwich begin のあと、前の敵が 1.91m 先で止まったままだった）。
    if (this.active) { this.update(dt, grapple, 0, cooldownSeconds); return; }
    if (this.testArranged || this.now < 2 || grapple.isGrappled || down) return;
    const pair = this.arrangeTestPair();
    if (pair) { this.testArranged = true; this.startPinball(pair.front, pair.rear, grapple, cooldownSeconds); }
  }

  /** 先頭 2 体を彼女の前 1.4m・後ろ 1.4m に置く。残りは遠ざけて固定する。 */
  private arrangeTestPair(): { front: EnemyBrain; rear: EnemyBrain } | null {
    const list = this.env.enemies().filter(e => e && e.isActiveAndEnabled && e.isAlive);
    if (list.length < 2) return null;
    const p = this.env.playerPos();
    const front = list[0], rear = list[1];
    front.cancelBystanderWindup(0);
    rear.cancelBystanderWindup(0);
    front.place(new THREE.Vector3(p.x + 1.4, 0, p.z), -Math.PI / 2);
    rear.place(new THREE.Vector3(p.x - 1.4, 0, p.z), Math.PI / 2);
    for (let i = 2; i < list.length; i++) {
      list[i].place(new THREE.Vector3(p.x + 8 + i, 0, p.z), list[i].yaw);
      list[i].lockForHandOff(12);
    }
    this.env.log?.(`[Pinball] test arranged front=${front.name} rear=${rear.name}`);
    return { front, rear };
  }

  /** 確率判定付きの自動開始（Update の該当部分）。 */
  update(dt: number, grapple: PlayerGrapple<any>, chance: number, cooldownSeconds: number): void {
    this.now = this.env.time();
    if (!grapple) return;

    if (this.active) {
      // 演出の途中で例外が出ても、ピンポン中フラグを残さない（背後に掴まれたまま固まるのを防ぐ）。
      try {
        // 挟み撃ち・締めの進行
        if (this.inSandwich) { this.tickSandwich(grapple, dt); return; }
        // 締めの StepIn（C# FinishPunch の yield return StepIn）。dt は scaled（HitStop 中は 0 で止まる）。
        if (this.stepInState && this.finishStepIn) {
          if (!this.tickStepIn(dt)) return;
          this.finishStepIn = false;
          this.armFinishPunch(grapple);
          return;
        }
        if (this.finishPending && this.now >= this.finishDeadline) { this.finishFallback(grapple); return; }
        // 起点の胸突きが当たらないまま待ち続けない
        if (this.round === 0 && !this.roundsRunning && this.now >= this.openingDeadline) {
          this.env.log?.('[Pinball] cancel: 起点の胸突きが当たらない（時間切れ）');
          grapple.release();
          this.cancel();
          return;
        }
        this.tickRounds(grapple);
      } catch (err) {
        this.abortAfterError(grapple, err);
      }
      return;
    }

    if (grapple.isGrappled) this.lastBusyAt = this.now;
    if (this.now < this.nextAllowed || this.isOtherSequenceBusy()) return;
    if (this.now < this.nextRollAt) return;
    this.nextRollAt = this.now + RollCheckSeconds;
    if (this.env.random() > chance) return;
    const pair = this.findPair();
    if (pair) this.startPinball(pair.front, pair.rear, grapple, cooldownSeconds);
  }

  /** 別の演出（拘束・腹パン・マウント・ダウン）が走っているか。 */
  private isOtherSequenceBusy(): boolean {
    const busy = this.env.otherSequenceBusy() || this.env.heldPunchActive();
    if (busy) { this.lastBusyAt = this.now; return true; }
    return this.now - this.lastBusyAt < AfterGrappleGraceSeconds;
  }

  /** 彼女から 0.9〜2.0m の前後にいる敵を一組探す。 */
  private findPair(): { front: EnemyBrain; rear: EnemyBrain } | null {
    const px = this.env.playerPos().x;
    let front: EnemyBrain | null = null, rear: EnemyBrain | null = null;
    let bestGap = Infinity;
    for (const e of this.env.enemies()) {
      if (!e || !e.isActiveAndEnabled || !e.isAlive || e.isRising || e.isHolding || e.isEvading ||
        e.phase === EnemyPhase.Windup || e.phase === EnemyPhase.Attack || e.phase === EnemyPhase.Stagger) continue;
      const dx = e.pos.x - px;
      const gap = Math.abs(dx);
      if (gap < 0.9 || gap > 2.0) continue;
      if (dx > 0 && (!front || gap < bestGap)) { front = e; bestGap = gap; }
      else if (dx < 0 && (!rear || gap < bestGap)) rear = e;
    }
    return front && rear ? { front, rear } : null;
  }

  /** ピンポンを始める。 */
  startPinball(front: EnemyBrain, rear: EnemyBrain, grapple: PlayerGrapple<any>, cooldownSeconds: number): void {
    this.front = front;
    this.rear = rear;
    this.active = true;
    this.roundsRunning = false;
    this.roundStarted = false;
    this.roundRestUntil = 0;
    this.handOffAt = 0;
    this.round = 0;
    this.inputUsed = false;
    this.nextAllowed = this.now + Math.max(4, cooldownSeconds) + 3;
    // C# の SetPinball(true)。解除は必ず cancel（C# の Cancel → SetPinball(false)）を通すので、相手を覚えておく。
    this.grappled = grapple;
    grapple.session.pinballActive = true;

    try {
      grapple.begin(rear, GrappleKind.Back);

      for (const e of this.env.enemies()) {
        if (e && e !== front && e !== rear) e.lockForHandOff(4);
      }

      // 起点の胸突きは 1.0m（ジャブの届く 1.25m の内側）
      const her = this.env.playerPos();
      let side = Math.sign(front.pos.x - her.x);
      if (Math.abs(side) < 0.5) side = 1;
      front.cancelBystanderWindup(0);
      front.place(new THREE.Vector3(her.x + OpeningStandOff * side, 0, her.z), side > 0 ? -Math.PI / 2 : Math.PI / 2);
      if (!front.tryStartPinballPunch()) {
        this.env.log?.(`[Pinball] cancel: ${front.name} が胸突きを始められない phase=${front.phase}`);
        grapple.release();
        this.cancel();
        return;
      }
      this.catchAt = this.now + front.tagPunchSecondsToStrike + CatchLeadSeconds;
      this.openingDeadline = this.now + OpeningTimeoutSeconds;
      this.env.log?.(`[Pinball] start front=${front.name} rear=${rear.name}`);
    } catch (err) {
      this.abortAfterError(grapple, err);
    }
  }

  /** 受け止めの入力（C# の Brace / Update の入力判定共通）。 */
  brace(time = this.env.time()): PinballTiming {
    if (!this.active || this.inputUsed) return PinballTiming.RoundClosed;
    this.inputUsed = true;
    const timing = this.rules.judge(time, this.catchAt, this.round);
    if (timing === PinballTiming.InWindow) this.escape();
    return timing;
  }

  /** 逃げる（受け止め成功）。C# の Escape は最後に Cancel を呼ぶ（＝SetPinball(false)）。 */
  private escape(): void {
    this.env.onEscape?.();
    this.cancel();
  }

  /** 開始の胸突きが当たった（OnHitReceived）。 */
  onOpeningHit(attacker: EnemyBrain | null): void {
    if (!this.active || this.round !== 0 || this.roundsRunning || attacker !== this.front) return;
    this.env.log?.('[Pinball] opening punch landed');
    this.roundsRunning = true;
    // C# は胸突きが当たった時点で RunRounds を起こし、最初の周回の頭で受け止めを 0.63 秒先に置き直す。
    this.beginRound();
  }

  /** 往復の頭（C# RunRounds の for の周回の頭）。もがき受け付けを戻し、受け止めの窓を 0.63 秒先に置く。 */
  private beginRound(): void {
    this.roundStarted = true;
    this.inputUsed = false;
    this.catchAt = this.now + CatchLeadSeconds;
    this.handOffAt = this.catchAt + HandOffBeatSeconds;
  }

  /** ラウンド進行（コルーチン RunRounds の毎フレーム版）。 */
  private tickRounds(grapple: PlayerGrapple<any>): void {
    if (!this.roundsRunning) return;

    // 受け渡しのあと 0.9 秒待ってから次の周に入る（C# の yield return new WaitForSeconds(0.9f)）。
    if (!this.roundStarted) {
      if (this.now < this.roundRestUntil) return;
      this.beginRound();
      return;
    }

    // 受け止めの窓（0.63 秒）＋ 受け渡しまでの間（0.12 秒）。C# の WaitForSeconds(CatchLeadSeconds + 0.12f)。
    if (this.now < this.handOffAt) return;

    if (this.rules.isFinal(this.round)) {
      this.inSandwich = true;
      this.sandwichLanded = 0;
      this.sandwichBlow = 0;
      this.inputUsed = true;   // C# の Sandwich 冒頭: 挟み撃ちの間は踏みとどまりも効かない
      this.env.log?.('[Pinball] sandwich begin');
      // 開始時の固定（4 秒）は挟み撃ちの途中で切れ、残りの敵が歩いて来て前後の敵のあいだに割り込む。締めまで固定し直す
      // （Unity の Sandwich :413-419。spike の撮影 #524 / #656 で 3 体目が割り込んでいた）。
      for (const e of this.env.enemies()) {
        if (e && e !== this.front && e !== this.rear) e.lockForHandOff(SandwichBlows * 1.8 + 3);
      }
      // finishPending はここでは立てない（Unity の Sandwich :406-419 も立てない。立てるのは締めの構え :539 だけ）。
      // 立てると、前の敵が当てた挟み撃ちの 1 発目を onFinishHit が締めと取り違えて倒していた。
      this.roundsRunning = false;
      return;
    }
    const next = this.round % 2 === 0 ? this.front : this.rear;
    if (!next) { this.cancel(); return; }
    const kind = this.round % 2 === 0 ? GrappleKind.Pin : GrappleKind.Back;
    grapple.handOff(next, kind, true);
    this.env.log?.(`[Pinball] round=${this.round + 1} → ${next.name}`);
    this.round++;
    // 次の周は受け渡しの 0.9 秒後。その頭で受け止めを置き直す（1 往復 = 0.63 + 0.12 + 0.9 = 1.65 秒）。
    this.roundStarted = false;
    this.roundRestUntil = this.now + RoundRestSeconds;
  }

  /** 挟み撃ちの一発が当たった（C# の OnHitReceived）。数えるのは Sandwich の待ち側だけで、ここでは数えない。 */
  onSandwichHit(attacker: EnemyBrain | null): void {
    if (!this.active || attacker !== this.sandwichHitter) return;
    this.sandwichHitter = null;
    // C# :452-455 は命中した瞬間に待ちを抜ける（外したときだけ 1.4 秒待つ）。
    // 次フレームの tickSandwich が this.now >= sandwichNextAt で即座に次へ進むようにする。
    if (this.sandwichStep === 1) this.sandwichNextAt = this.now;
    this.env.log?.(`[Pinball] sandwich blow landed by ${attacker?.name}`);
  }

  /** 最後の一発が当たった。 */
  onFinishHit(attacker: EnemyBrain | null): void {
    if (!this.active || !this.finishPending || attacker !== this.front) return;
    // C# の FinishOnHit: 拘束を解いて倒し、最後に Cancel（＝SetPinball(false)）する。
    this.env.onFinish?.();
    this.cancel();
  }

  /**
   * C# の StepIn（:491-516）。位置と向きを固定の from/to で SmoothStep 補間する。
   * dt は scaled を受け取る（HitStop 中は 0 で止まる）。
   */
  private startStepIn(who: EnemyBrain, sideHint: number, finish = false): void {
    const her = this.env.playerPos();
    const goal = stepInGoal(her.x, her.z, who.pos.x, who.pos.y, sideHint);
    this.stepInState = {
      who,
      from: new THREE.Vector3(who.pos.x, who.pos.y, who.pos.z),
      fromYaw: who.yaw,
      to: new THREE.Vector3(goal.pos.x, goal.pos.y, goal.pos.z),
      toYaw: goal.yaw,
      elapsed: 0,
    };
    this.finishStepIn = finish;
    who.cancelBystanderWindup(0);
  }

  /** StepIn を 1 フレーム進める。完了したら true（C# の for を抜けて SetPositionAndRotation(to, face) まで実行）。 */
  private tickStepIn(dt: number): boolean {
    const s = this.stepInState;
    if (!s) return true;
    s.elapsed += Math.max(0, dt);
    const sBlend = stepInBlend(s.elapsed);
    s.who.place(s.from.clone().lerp(s.to, sBlend), blendYaw(s.fromYaw, s.toYaw, sBlend));
    if (s.elapsed >= StepInSeconds) {
      s.who.place(s.to.clone(), s.toYaw);
      this.stepInState = null;
      return true;
    }
    return false;
  }

  /** 挟み撃ちの進行（C# の Sandwich コルーチンを毎フレーム版にしたもの）。 */
  private tickSandwich(grapple: PlayerGrapple<any>, dt: number): void {
    // StepIn の最中は命中待ちの deadline を進めない（C# の yield return StepIn のあとで deadline を置く）。
    const justFinishedStepIn = this.stepInState !== null && !this.finishStepIn;
    if (justFinishedStepIn && !this.tickStepIn(dt)) return;
    if (this.now < this.sandwichNextAt) return;
    const holder = grapple.captor;
    if (!holder || !this.front || !this.rear || !this.front.isAlive || !this.rear.isAlive) {
      this.inSandwich = false;
      this.stepInState = null;
      return;
    }
    const hitter = holder === this.rear ? this.front : this.rear;
    if (this.sandwichStep === 0 && !justFinishedStepIn) {
      // 掴んでいない方が 0.25 秒かけて詰めてから構える（攻撃権は強制取得）
      const sideHint = hitter === this.front ? 1 : -1;
      this.startStepIn(hitter, sideHint);
      return;
    }
    if (this.sandwichStep === 0) {
      // StepIn 完了後に構えさせる（C# の yield return StepIn の続き）。
      if (hitter.tryStartPinballPunch(0.8, true)) {
        this.sandwichHitter = hitter;
        this.sandwichNextAt = this.now + BlowHitDeadlineSeconds;
        this.sandwichStep = 1;
      } else {
        this.env.log?.(`[Pinball] sandwich: ${hitter.name} が構えられない phase=${hitter.phase}`);
        this.sandwichNextAt = this.now + 0.1;
      }
      return;
    }
    if (this.sandwichStep === 1) {
      // 命中は onSandwichHit が受ける。deadline で諦める。
      if (this.sandwichHitter) {
        this.sandwichHitter = null;
        this.env.log?.(`[Pinball] sandwich blow missed by ${hitter.name}`);
      } else {
        this.sandwichLanded++;
      }
      this.sandwichStep = 2;
      this.sandwichNextAt = this.now + BlowFoldSeconds;
      return;
    }
    if (this.sandwichStep === 2) {
      // 1 発を打ち終えた（C# の for の i++）。C# は命中数ではなく打った本数で締めへ入る。
      this.sandwichBlow++;
      if (this.sandwichBlow < SandwichBlows) {
        const nextHolderIsRear = hitter === this.rear;
        grapple.handOff(hitter, sandwichHandOffKind(!nextHolderIsRear) === 'pin' ? GrappleKind.Pin : GrappleKind.Back, true);
        this.sandwichStep = 0;
        this.sandwichNextAt = this.now + HandOffWaitSeconds;
      } else {
        // 締めは前の敵が打つので、後ろに掴まれた形へ戻す
        if (grapple.captor !== this.rear && this.rear.isAlive) {
          grapple.handOff(this.rear, GrappleKind.Back, true);
          this.sandwichNextAt = this.now + RearResetSeconds;
        }
        this.inSandwich = false;
        this.beginFinish(grapple);
      }
    }
  }

  /** 締めの一発を前の敵に構えさせる。C# FinishPunch と同じく StepIn を 0.25 秒かけてから構える。 */
  private beginFinish(grapple: PlayerGrapple<any>): void {
    if (!this.front || !this.front.isAlive) { this.finishFallback(grapple); return; }
    this.startStepIn(this.front, 1, true);
  }

  /** StepIn 完了後に締めの構えを取る（C# の FinishPunch の StepIn のあと）。 */
  private armFinishPunch(grapple: PlayerGrapple<any>): void {
    if (!this.front || !this.front.isAlive) { this.finishFallback(grapple); return; }
    if (!this.front.tryStartPinballPunch(FinishWindupScale, true)) { this.finishFallback(grapple); return; }
    this.finishPending = true;
    this.finishDeadline = this.now + FinishHitDeadlineSeconds;
    this.env.log?.(`[Pinball] finish punch windup ${this.front.name}`);
  }

  /** 締めが当たらなかった保険（ダメージだけ与えて倒す。C# :568-583）。 */
  private finishFallback(grapple: PlayerGrapple<any>): void {
    this.finishPending = false;
    // C# は AttackLibrary.Heavy() に id/damage/partDamage を入れ、腹 26 を渡してから倒す。
    // spike では DamageResolver / CombatState 経由の PlayerStats.receiveHit が同じ経路。
    const front = this.front;
    if (front?.player) {
      const attack = AttackLibrary.heavy();
      attack.id = 'pinball_finish';
      attack.damage = FinishFallbackDamage;
      attack.partDamage = FinishFallbackPartDamage;
      front.player.receiveHit(front.state, attack,
        { position: { x: front.position.x, y: front.position.y, z: front.position.z }, brain: front },
        FinishFallbackHeldBelly, false);
    }
    grapple.release();
    this.env.log?.('[Pinball] finish fallback → prone down');
    this.env.onFinish?.();
    this.cancel();
  }
  /**
   * 演出の途中で例外が出たときの後始末。
   * ピンポン中フラグを必ず戻し、背後に掴まれたまま固まらないように拘束も解く。
   */
  private abortAfterError(grapple: PlayerGrapple<any>, err: unknown): void {
    this.env.log?.(`[Pinball] cancel: 例外 ${err instanceof Error ? err.message : String(err)}`);
    try {
      grapple.release();
    } catch {
      // 後始末そのものが失敗しても、フラグの解除だけは通す。
    }
    this.cancel();
  }

  /** 強制終了。C# の Cancel と同じく、最後にピンポン中フラグを必ず戻す（SetPinball(false)）。 */
  cancel(): void {
    const grapple = this.grappled;
    this.grappled = null;
    this.active = false;
    this.roundsRunning = false;
    this.roundStarted = false;
    this.roundRestUntil = 0;
    this.handOffAt = 0;
    this.front = null;
    this.rear = null;
    this.sandwichHitter = null;
    this.sandwichStep = 0;
    this.sandwichNextAt = 0;
    this.sandwichBlow = 0;
    this.finishPending = false;
    this.inSandwich = false;
    this.stepInState = null;
    this.finishStepIn = false;
    // 正常終了・キャンセル・例外のどこから来ても通す（C# の Cancel → SetPinball(false)）。
    // もがきの抑制は消さない: スパイクは pinballActive の早期 return でもがきを止めているので、
    // ここで clearStruggleSuppression を呼ぶと、演出側が立てた抑制まで巻き戻ってしまう。
    if (grapple) grapple.session.pinballActive = false;
  }

  reset(): void {
    this.cancel();
    this.nextAllowed = Infinity;
    this.lastBusyAt = -Infinity;
    this.round = -1;
  }
}
