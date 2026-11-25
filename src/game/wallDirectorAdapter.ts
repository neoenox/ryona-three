// WallDirector を WallSequence（簡易版）と同じ API で扱えるようにする橋渡し。
// main.ts の ?walladapter の壁の場面で、WallSequence の代わりに WallDirector を差し込めるようにする。
// 読み取り口（herPosition / herYaw / stats / session / captor / assist / phase / strikeOf / onHit など）を
// WallSequence と同じ形で提供するので、画面側は WallSequence のときと同じコードで動く。
import * as THREE from 'three';
import { CombatConstants as C } from '../core';
import { WallDirector, type WallEnv, type WallEnemy, type WallPinSite } from './wallDirector';
import { PlayerGrapple } from './playerGrapple';
import { WallStage } from './grappleSession';
import type { PlayerStats } from './playerStats';
import { PlayerMotor } from './playerMotor';
import { makeBrain, type WallBrain, WallHit, WallPhase } from './wallSequence';

export interface WallAdapterDeps<B extends WallEnemy> {
  grapple: PlayerGrapple<B>;
  stats: PlayerStats<B>;
  motor: PlayerMotor;
  env: WallEnv<B>;
  site: WallPinSite;
  /** 彼女の開始位置と向き。 */
  startPosition: THREE.Vector3;
  startYaw: number;
  /** 壁の前の立ち位置（既定: 原点）。WallDirector.beginWallPin へ渡す。 */
  pinSpot?: THREE.Vector3;
  /** 壁際で向く yaw（既定: 0）。 */
  pinYaw?: number;
  /** 壁の表面から室内側へ向く法線（既定: +Z）。 */
  wallNormal?: THREE.Vector3;
  /** 壁の表面 z（既定: site.faceZ）。 */
  faceZ?: number;
  /** 拘束役。無ければ WallBrain 互換のダミーを使う（従来のテスト용）。 */
  captor?: B;
  /** 二体目。無ければ WallBrain 互換のダミーを使う。 */
  assist?: B;
}

/**
 * WallDirector を WallSequence 相当の表面で包む。
 *
 * captor を渡した場合は start() で WallDirector.beginWallPin を呼び、三人がかりまでの
 * 完全な進行が動く。captor を渡さない従来の使い方でも、読み取り口と段階通知は動く。
 */
export class WallDirectorAdapter<B extends WallEnemy = WallEnemy> {
  readonly director: WallDirector<B>;
  readonly grapple: PlayerGrapple<B>;
  readonly stats: PlayerStats<B>;
  /** WallSequence の motor と同じ読み取り口（isAirborne など）を提供する。 */
  readonly motor: PlayerMotor;
  readonly site: WallPinSite;
  /** 拘束役（WallBrain 互換）。 */
  readonly captor: WallBrain;
  /** 二体目（WallBrain 互換）。 */
  readonly assist: WallBrain;
  private readonly realCaptor: B | null;
  private readonly realAssist: B | null;
  private startPosition = new THREE.Vector3();
  private startYaw = 0;
  elapsed = 0;
  phase: WallPhase = 'wall';
  onStage: ((stage: WallStage) => void) | null = null;
  onHit: ((hit: WallHit) => void) | null = null;
  onToss: ((info: { forward: boolean; side: number }) => void) | null = null;

  /** 倒れてからの経過秒（WallSequence 互換）。 */
  downAge = 0;
  /** 撮影用の前倒し固定（WallSequence 互換）。WallDirector 側へも反映する。 */
  private _forcedTossForward: boolean | null = null;
  get forcedTossForward(): boolean | null { return this._forcedTossForward; }
  set forcedTossForward(v: boolean | null) {
    this._forcedTossForward = v;
    this.director.env.forcedTossForward = v;
  }
  /** 起き上がりの入力を自動で出す（デモ用・WallSequence 互換）。 */
  autoGetUp = true;
  /** 乱数（WallSequence 互換）。 */
  random: () => number = Math.random;
  /** 投げる向き（X の符号）。 */
  tossSide = 1;
  /** 壁へ貼り付いた手首の重み（WallSequence 互換）。 */
  adhereWeight = 0;
  /** adhereWeight の別名（呼び出し側の表記ゆれ用）。 */
  get adheringWeight(): number { return this.adhereWeight; }

  private lastStage: WallStage = WallStage.None;
  private lastSplitHits = 0;
  private lastDown = false;
  private tossReported = false;
  private kneesReported = false;
  private lastHitIndex = 0;
  private pinSpot: THREE.Vector3;
  private pinYaw: number;
  private wallNormal: THREE.Vector3;
  private faceZ: number;
  private started = false;

  constructor(deps: WallAdapterDeps<B>) {
    this.grapple = deps.grapple;
    this.stats = deps.stats;
    this.motor = deps.motor;
    this.site = deps.site;
    this.startPosition.copy(deps.startPosition);
    this.startYaw = deps.startYaw;
    this.grapple.body.position.copy(deps.startPosition);
    this.grapple.body.yaw = deps.startYaw;
    deps.motor.placeAt({ x: deps.startPosition.x, y: deps.startPosition.y, z: deps.startPosition.z });
    this.pinSpot = (deps.pinSpot ?? new THREE.Vector3()).clone();
    this.pinYaw = deps.pinYaw ?? 0;
    this.wallNormal = (deps.wallNormal ?? new THREE.Vector3(0, 0, 1)).clone();
    this.faceZ = deps.faceZ ?? deps.site.faceZ;
    this.realCaptor = deps.captor ?? deps.env.enemies()[0] ?? null;
    this.realAssist = deps.assist ?? deps.env.enemies()[1] ?? null;
    this.captor = (this.realCaptor as unknown as WallBrain) ?? makeBrain('拘束役');
    this.assist = (this.realAssist as unknown as WallBrain) ?? makeBrain('二体目');

    this.director = new WallDirector(deps.grapple, {
      ...deps.env,
      forcedTossForward: deps.env.forcedTossForward ?? null,
      random: deps.env.random ?? (() => this.random()),
    });
    this.tossSide = Math.abs(Math.sin(this.startYaw)) > 0.1 ? Math.sign(Math.sin(this.startYaw)) : 1;

    // WallSequence と同じく、掴まれている間の被弾の扱いを PlayerStats へ渡す。
    // これが無いと腹パンでひるんで倒れ、壁の進行が途中で止まる。
    const session = this.grapple.session;
    this.stats.grapple = {
      get isGrappled() { return session.isWall; },
      get captor() { return session.captor; },
    } as typeof this.stats.grapple;
    // ForceDown の吹き飛ばしを PlayerMotor へ渡す。
    this.stats.onLaunch = (d, h, dir) => this.motor.launchBack(d, h, dir);
    // 敵の doWallSplitPunch が stats.receiveHit を通すので、ここから演出側へ onHit を出す。
    this.stats.hitReceived.on(result => this.fireHit(result.damage));
  }

  /** 彼女の位置（WallSequence の herPosition 相当）。壁の間は掴みの体、投げ捨て後はモーターが持つ。 */
  get herPosition(): { x: number; y: number; z: number } {
    const p = this.grapple.session.isWall ? this.grapple.body.position : this.motor.position;
    return { x: p.x, y: p.y, z: p.z };
  }

  get herYaw(): number { return this.grapple.body.yaw; }
  get player() { return this.stats.state; }
  get session() { return this.grapple.session; }
  get heldBelly(): number { return this.stats.heldBellyDamage; }
  get punchesDone(): boolean { return this.grapple.session.splitPunchesDone; }
  get isDone(): boolean { return this.phase === 'done'; }
  /** 壁へ貼り付いた手首の重み（PlayerGrapple が毎フレーム更新する値）。 */
  get wallAdhereWeight(): number { return this.grapple.wallAdhereWeight; }
  /** 壁の投げ捨ての向き（WallDirector が接続時に決める）。 */
  get wallTossSide(): number { return this.director.wallTossSide; }

  /** 最初からやり直す。captor があれば WallDirector に壁拘束を開始させる。 */
  start(): void {
    // beginWallPin は現在の体の位置を「壁へ飛ぶ前の位置」として覚えるので、先に戻す。
    this.grapple.body.position.copy(this.startPosition);
    this.grapple.body.yaw = this.startYaw;
    this.motor.placeAt({ x: this.startPosition.x, y: this.startPosition.y, z: this.startPosition.z });
    this.stats.restoreAll();
    if (this.realCaptor) {
      this.director.beginWallPin(
        this.realCaptor, this.pinSpot, this.pinYaw, this.wallNormal, this.faceZ, this.site,
      );
      this.started = true;
    }
    this.elapsed = 0;
    this.downAge = 0;
    this.phase = 'wall';
    this.lastStage = WallStage.None;
    this.lastSplitHits = 0;
    this.lastDown = false;
    this.tossReported = false;
    this.kneesReported = false;
    this.lastHitIndex = 0;
    this.forcedTossForward = null;
    this.adhereWeight = 0;
    this.tossSide = Math.abs(Math.sin(this.startYaw)) > 0.1 ? Math.sign(Math.sin(this.startYaw)) : 1;
    // beginWallPin が掴めなかった場合は体を元に戻す（壁だけ残らないように）。
    if (this.realCaptor && !this.grapple.isWallPin) {
      this.started = false;
      this.grapple.body.position.copy(this.startPosition);
      this.grapple.body.yaw = this.startYaw;
    }
  }

  update(dt: number): void {
    if (this.phase === 'done' || dt <= 0) return;
    this.elapsed += dt;

    // WallSequence と同じく、ダウンの時間・起き上がり・床の運動はここで進める。
    this.stats.update(dt, { strugglePressed: this.autoGetUp && this.stats.isDown });
    this.motor.update(dt);
    // 膝 → 二人がかり → 三人がかり → 投げ捨てのコルーチンを進める（WallDirector.update）。
    this.director.update(dt);

    const s = this.grapple.session;
    const down = this.stats.isDown;
    if (down) this.downAge = this.lastDown ? this.downAge + dt : 0;
    else this.downAge = 0;

    // onToss: 投げ捨ての段階に入ったか、投げ捨てでダウンした最初のフレーム。
    // WallDirector は fail() で s.clearWall() するため isWallToss が立たないことがある。
    const tossing = s.stage >= WallStage.TossWindup || s.isWallToss;
    if (!this.tossReported && (tossing || (down && !this.lastDown && this.lastStage >= WallStage.Held))) {
      this.tossReported = true;
      this.onToss?.({ forward: this.stats.downIsForward, side: this.director.wallTossSide || this.tossSide });
    }

    // phase: WallSequence と同じ 5 状態を、GrappleSession のフラグから組み立てる。
    if (down) this.phase = 'down';
    else if (tossing) this.phase = 'toss';
    else if (s.wallPauseActive) this.phase = 'pause';
    else if (this.phase === 'down' || this.phase === 'toss') this.phase = 'done';
    else this.phase = 'wall';

    // EnemyBrain が膝を打ち切ったことを WallDirector へ伝える（C# の OnWallKneesFinished に相当する結線）。
    // これが無いと膝待ちのタイムアウトまで進まず、二人がかりが始まる前に拘束時間が切れる。
    if (!this.kneesReported && s.isWall && s.stage === WallStage.Held && this.grapple.kneeCount >= C.PinKneeCount) {
      this.kneesReported = true;
      this.director.onWallKneesFinished();
    }

    // adhereWeight: 壁の手首固定に合わせて 0..1 へ近づける（WallSequence の WallAdhereSeconds）。
    const adhereTarget = s.isWall && s.stage === WallStage.Held ? 1 : 0;
    this.adhereWeight += Math.sign(adhereTarget - this.adhereWeight) *
      Math.min(Math.abs(adhereTarget - this.adhereWeight), dt / 0.40);

    // 段階の通知（WallSequence の onStage 相当）。
    if (s.stage !== this.lastStage) {
      this.lastStage = s.stage;
      this.onStage?.(s.stage);
    }
    this.lastDown = down;
  }

  /** WallSequence 互換: この敵が打っている 1 発の経過秒・振りかぶり・間隔。 */
  strikeOf(who: WallBrain | B | null): { age: number; windup: number; interval: number } | null {
    const slot = this.grapple.session.strikeOf(who as never);
    if (!slot) return null;
    return { age: slot.age, windup: slot.windup, interval: C.wallSplitHitInterval(Math.max(0, this.lastHitIndex)) };
  }

  /** hitReceived から WallHit を作る。index / impact は腹パンの段階から割り出す。 */
  private fireHit(damage: number): void {
    if (!this.onHit) return;
    const s = this.grapple.session;
    const index = Math.min(s.splitHits, C.WallSplitPunchCount - 1);
    const scale = C.wallSplitHitScale(index);
    const puncher = (s.splitPuncher ?? this.captor) as unknown as WallBrain;
    this.lastHitIndex = index;
    this.onHit({
      index,
      scale,
      impact: C.wallSplitHitImpact(index),
      puncher,
      left: s.splitPunchLeft,
      finisher: C.isWallSplitFinisher(index),
      damage,
      result: { damage } as WallHit['result'],
      fatigue: s.splitHits / C.WallSplitPunchCount,
      interval: C.wallSplitHitInterval(index),
    });
  }
}
