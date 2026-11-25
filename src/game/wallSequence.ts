// 壁拘束の進行（Unity: PlayerGrapple.Wall.cs の TickWallTransition / WallSplitRoutine / TickWallToss と、
// PlayerGrapple.cs の WallAdhereWeight・壁からの戻り）を、画面から独立して動かせる形で写したもの。
// 状態は GrappleSession に、被弾は PlayerStats.receiveHit（Core の CombatState / DamageResolver）に、
// 床の運動（投げ捨ての放物線・レーン）は PlayerMotor に置く。画面側はここを読むだけ。
//
// 流れ: Grab → Rise → Throw → Slam → Lean → Regrip → Restrain → Held（手首固定）
//       → 二体目が着く → 右腕（二体目）→ 一拍 → 左腕（拘束役）を Y 字へ → 腹パン 6 発を交互に
//       → 猶予 1.5 秒 → 引き上げ（TossWindup 0.26 秒）→ 投げ捨て（ForceDown + LaunchBack）→ ダウン → 起き上がり
// 省いたもの（Unity にあるが、この試作の対象外）: 膝蹴りの段階、猶予中の連打脱出、3 人がかり。
import { AttackData, AttackKind, BodyPart, CombatConstants as C, CombatState, GrappleKind, HitResult } from '../core';
import { GrappleSession, SessionBrain, WallStage } from './grappleSession';
import { Mathf } from './mathf';
import { PlayerMotor } from './playerMotor';
import { PlayerStats, PunchZone, Vec3 } from './playerStats';

export interface WallBrain extends SessionBrain {
  readonly name: string;
  isAlive: boolean;
  isActiveAndEnabled: boolean;
}

export const makeBrain = (name: string): WallBrain => ({ name, isAlive: true, isActiveAndEnabled: true });

/** 段階ごとの長さ（秒）。PlayerGrapple.Wall.cs の TickWallTransition と同じ値。 */
export const WallStageSeconds: Partial<Record<WallStage, number>> = {
  [WallStage.Grab]: 0.22,
  [WallStage.Rise]: 0.46,
  [WallStage.Throw]: 0.30,
  [WallStage.Slam]: 0.13,
  [WallStage.Lean]: 0.57,
  [WallStage.Regrip]: 0.28,
  [WallStage.Restrain]: 0.52,
};

/** 壁へ貼り付いた手首が立ち上がるまでの秒（PlayerGrapple.WallAdhereSeconds）。 */
export const WallAdhereSeconds = 0.40;

/**
 * 二体目が彼女の横へ着くまでの秒。Unity は敵が歩いて来るので約 3 秒（実際の移動に依存）。
 * この試作は敵の歩きを持たないので、位置を補間する時間として持つ。
 */
export const AssistArrivalSeconds = 1.6;

/** 彼女の位置。叩きつけられるまでは元いた場所、Throw で壁際へ飛び、押さえつけで壁へ寄る（Unity の TickWallTransition）。 */
export const START: Vec3 = { x: 0.55, y: 0, z: 0.95 };
export const START_YAW = 0.7;
export const PIN_SPOT: Vec3 = { x: 0, y: 0, z: 0 };
/** 壁から 0.10m 手前。叩きつけの接触点であり、投げ捨ての引き上げの終点。 */
export const CONTACT_SPOT: Vec3 = { x: 0, y: 0, z: 0.10 };

/** 投げ捨ての引き上げ（TossWindup）の長さ（PlayerGrapple.TickWallToss）。 */
export const TossWindupSeconds = 0.26;
/** 投げ捨てで壁からレーンへ抜けるまでの秒（滞空より短くする）。通常の戻りは WallExitSeconds（0.25）。 */
export const ThrowExitSeconds = 0.34;
/** 投げ捨ての飛距離・高さ（PlayerStats.forceDown に渡す値）。 */
export const TossLaunchDistance = 1.7;
export const TossLaunchHeight = 0.95;

/** 二人の立ち位置（彼女の左前・右前）。被弾と吹き飛ばしの向きを決めるのに使う。 */
const CAPTOR_POSITION: Vec3 = { x: C.WallSplitStandGap, y: 0, z: C.WallSplitStandFront };
const ASSIST_POSITION: Vec3 = { x: -C.WallSplitStandGap, y: 0, z: C.WallSplitStandFront };

/** 腹パン 1 発の当たり（画面側が表情・姿勢・揺れに使う）。 */
export interface WallHit {
  /** 0 始まりの発数。 */
  index: number;
  /** ダメージ・腹ダメージの倍率（序盤 0.75 / 中盤 1.0 / 締め 2.0）。 */
  scale: number;
  /** 被弾姿勢の重さ（序盤 0.85 / 中盤 1.1 / 締め 1.7）。 */
  impact: number;
  /** 打った敵。 */
  puncher: WallBrain;
  /** 打つ手が左か（拘束役 = 左、アシスト = 右）。 */
  left: boolean;
  finisher: boolean;
  /** この 1 発の HP ダメージ（拘束役以外の一撃は 0.5 倍に弱まったあとの値）。 */
  damage: number;
  /** PlayerStats.receiveHit の結果（怯みの種類・怯み時間）。 */
  result: HitResult;
  /** 疲労（これまでに入った数 / 総数）。後半ほど折れが深く戻りが遅い。 */
  fatigue: number;
  /** この 1 発から次までの間隔（秒）。 */
  interval: number;
}

export type WallPhase = 'wall' | 'pause' | 'toss' | 'down' | 'done';

export class WallSequence {
  readonly session = new GrappleSession<WallBrain>();
  /** プレイヤーの戦闘状態。壁の間は「掴まれている」ので、拘束役以外の一撃は弱まり、ひるみは溜まっても倒れない。 */
  readonly stats = new PlayerStats<WallBrain>();
  /** 床の運動（投げ捨ての放物線・レーン）。壁の間は位置を段階から決め、投げ捨てから運動に任せる。 */
  readonly motor = new PlayerMotor(this.stats);
  readonly captor = makeBrain('拘束役');
  readonly assist = makeBrain('二体目');
  /** 各敵の戦闘状態（腕の損傷などで与ダメージが変わる。ここでは無傷）。 */
  private readonly attackerState = new Map<WallBrain, CombatState>([[this.captor, new CombatState()], [this.assist, new CombatState()]]);

  get player(): CombatState { return this.stats.state; }

  /** 両手首を壁面へ貼り付ける見た目 0..1（Held になってから WallAdhereSeconds かけて立ち上がる）。 */
  adhereWeight = 0;
  /** 拘束中の腹パンだけで溜まる値（上限 MaxHeldBellyDamage）。投げ捨てで消化される。 */
  get heldBelly(): number { return this.stats.heldBellyDamage; }
  /** 開始からの経過秒。 */
  elapsed = 0;

  /** 進行の局面。wall = 壁の段階〜腹パン / pause = 猶予 / toss = 引き上げ / down = 投げ捨て後のダウンと起き上がり / done。 */
  phase: WallPhase = 'wall';
  /** 6 発を打ち終えた（Y 字のまま手首固定で止まっている。このあと猶予 → 投げ捨て）。 */
  get punchesDone(): boolean { return this.session.splitPunchesDone; }
  /** 投げ捨ててダウンし、起き上がるところまで終わった。 */
  get isDone(): boolean { return this.phase === 'done'; }

  /** 彼女の向き（Y 軸まわり、ラジアン）。 */
  herYaw = START_YAW;
  /** 投げる向き（X の符号）。元いた向き（アリーナの内側）。 */
  tossSide = 1;
  /** 倒れてからの経過秒（画面側が倒れる姿勢の進み具合に使う）。倒れていなければ 0。 */
  downAge = 0;
  /** テスト・撮影用: 投げ捨てで前（うつ伏せ）へ崩れるかを固定する。null で 50% ずつ（Unity の ForcedWallTossForward）。 */
  forcedTossForward: boolean | null = null;
  /** 起き上がりの入力を自動で出す（デモ用）。 */
  autoGetUp = true;
  random: () => number = Math.random;

  onHit: ((hit: WallHit) => void) | null = null;
  onStage: ((stage: WallStage) => void) | null = null;
  /** 投げ捨てを実行した瞬間。 */
  onToss: ((info: { forward: boolean; side: number }) => void) | null = null;

  /** 彼女の位置（床の x・z と高さ y）。 */
  get herPosition(): Vec3 { return this.motor.position; }

  private punchIndex = 0;
  private punchT = -1;
  private hitFired = false;
  private interval = 0;
  private pauseRemaining = 0;
  private exitRemaining = 0;
  private exitSeconds = ThrowExitSeconds;
  private exitFromZ = 0;
  private wasDown = false;

  constructor() {
    const session = this.session;
    // 壁の間は掴まれている（PlayerGrapple.IsGrappled / Captor）
    this.stats.grapple = { get isGrappled() { return session.isWall; }, get captor() { return session.captor; } };
    // ダウンの吹き飛ばしは PlayerMotor.launchBack へ（Unity: PlayerStats.ForceDown → PlayerMotor.LaunchBack）
    this.stats.onLaunch = (d, h, dir) => this.motor.launchBack(d, h, dir);
    this.start();
  }

  /** 拘束を最初からやり直す。 */
  start(): void {
    const s = this.session;
    s.clearSplit();
    s.clearWall();
    s.kind = GrappleKind.Pin;
    s.captor = this.captor;
    s.isWall = true;
    s.wallSequenceActive = true;
    this.assist.isAlive = true;
    this.assist.isActiveAndEnabled = true;
    this.stats.restoreAll();
    this.motor.placeAt(START);
    this.herYaw = START_YAW;
    // 投げる向きは「元いた向き（進行方向）」＝アリーナの内側。X 成分が無いときは +X（0 だと投げ方向がゼロになる）。
    this.tossSide = Math.abs(Math.sin(START_YAW)) > 0.1 ? Math.sign(Math.sin(START_YAW)) : 1;
    this.phase = 'wall';
    this.pauseRemaining = 0;
    this.exitRemaining = 0;
    this.wasDown = false;
    this.downAge = 0;
    this.adhereWeight = 0;
    this.elapsed = 0;
    this.punchIndex = 0;
    this.punchT = -1;
    this.hitFired = false;
    this.setStage(WallStage.Grab);
    s.assistCandidate = this.assist; // 拘束が始まった時点で横に残した二体目
  }

  private setStage(stage: WallStage): void {
    this.session.setStage(stage);
    this.onStage?.(stage);
  }

  update(dt: number): void {
    if (dt <= 0) return;
    const s = this.session;
    this.elapsed += dt;

    // 怯み・ひるみの減衰・時間。ダウンしたら（デモでは）自動でもがいて起き上がる。
    this.stats.update(dt, { strugglePressed: this.autoGetUp && this.stats.isDown });
    this.motor.update(dt);
    this.tickExit(dt);

    // ダウンの経過と、起き上がり終えたか
    const down = this.stats.isDown;
    if (down) this.downAge = this.wasDown ? this.downAge + dt : 0;
    else this.downAge = 0;
    if (this.phase === 'down' && this.wasDown && !down) this.phase = 'done';
    this.wasDown = down;

    // --- 壁の段階（Grab → … → Restrain → Held） ---
    const seconds = WallStageSeconds[s.stage];
    if (s.isWall && seconds !== undefined) {
      s.advanceStage(dt, seconds);
      if (s.stageProgress >= 1) {
        if (s.stage === WallStage.Restrain) {
          this.setStage(WallStage.Held);
          s.heldSeconds = 0;
          s.assist = this.assist;
          s.splitStarted = true; // 二体目が横から入ってくる
        } else {
          this.setStage((s.stage + 1) as WallStage);
        }
      }
    }

    // 掴まれてからの経過秒
    if (s.stage === WallStage.Held) s.heldSeconds += dt;

    // 両手首を壁面へ貼り付ける（Restrain が終わってから立ち上げる。投げ捨てでは 0.40 秒で抜ける）
    this.adhereWeight = Mathf.moveTowards(this.adhereWeight, s.stage === WallStage.Held ? 1 : 0, dt / WallAdhereSeconds);

    // 二体目が横へ着くまで
    if (s.stage === WallStage.Held && !s.splitReady) {
      s.splitAssistAge += dt;
      if (s.splitAssistAge >= AssistArrivalSeconds) s.splitReady = true;
    }

    // 二人がかり（Y 字）の腕の取り方
    s.tickSplitWeight(dt);

    // --- 腹パン（二人が交互に 6 発） ---
    if (s.isSplitActive && !s.splitPunchesDone && s.splitWeight >= 0.99) this.tickPunches(dt);

    // --- 6 発のあと: 猶予 → 引き上げ → 投げ捨て ---
    if (this.phase === 'wall' && s.splitPunchesDone) this.beginPause();
    else if (this.phase === 'pause') this.tickPause(dt);
    else if (this.phase === 'toss') this.tickToss(dt);

    // --- 壁の間の彼女の位置（段階から決まる）---
    if (s.isWall) this.placeHerOnWall();
  }

  /** 壁の段階から彼女の位置と向きを決める（Unity の TickWallTransition / TickWallToss）。 */
  private placeHerOnWall(): void {
    const s = this.session;
    const p = s.stageProgress;
    const pos = { ...START };
    let yaw = START_YAW;
    if (s.stage === WallStage.Throw) {
      // 壁へ飛ばされる（flight = p * (0.40 + 0.60 p)、弧を描く）
      const flight = p * (0.40 + 0.60 * p);
      pos.x = Mathf.lerp(START.x, CONTACT_SPOT.x, flight);
      pos.z = Mathf.lerp(START.z, CONTACT_SPOT.z, flight);
      pos.y = 0.10 * Math.sin(Math.PI * p);
      yaw = Mathf.lerp(START_YAW, 0, Mathf.smoothStep(0, 1, p));
    } else if (s.stage === WallStage.TossWindup) {
      // 壁から 0.10m 手前まで引き上げる
      pos.x = Mathf.lerp(PIN_SPOT.x, CONTACT_SPOT.x, s.wallTossLower);
      pos.z = Mathf.lerp(PIN_SPOT.z, CONTACT_SPOT.z, s.wallTossLower);
      pos.y = 0;
      yaw = 0;
    } else if (s.stage >= WallStage.Slam) {
      // 叩きつけのあと、押さえつけの強さに応じて壁際へ寄る
      const w = s.wallRestraintWeight;
      pos.x = Mathf.lerp(CONTACT_SPOT.x, PIN_SPOT.x, w);
      pos.z = Mathf.lerp(CONTACT_SPOT.z, PIN_SPOT.z, w);
      pos.y = 0;
      yaw = 0;
    }
    this.herYaw = yaw;
    this.motor.position.x = pos.x;
    this.motor.position.y = pos.y;
    this.motor.setLaneZOverride(pos.z);
    this.motor.position.z = pos.z;
  }

  private beginPause(): void {
    // 6 発のあとの猶予（Unity は連打で逃げられる。この試作は連打を持たないので待つだけ）。Y 字は続ける。
    this.phase = 'pause';
    this.pauseRemaining = C.WallPauseSeconds;
    this.session.limitRemaining = C.WallPauseSeconds;
    this.session.wallPauseActive = true;
  }

  private tickPause(dt: number): void {
    const s = this.session;
    this.pauseRemaining = Math.max(0, this.pauseRemaining - dt);
    s.limitRemaining = this.pauseRemaining;
    if (this.pauseRemaining > 0) return;

    // 二人がかりを終えて（EndWallSplit）、投げ捨てへ（BeginWallToss）。Y 字は一度に解ける。
    s.wallPauseActive = false;
    s.clearSplit();
    this.phase = 'toss';
    this.setStage(WallStage.TossWindup);
  }

  private tickToss(dt: number): void {
    const s = this.session;
    s.advanceStage(dt, TossWindupSeconds);
    if (s.stageProgress < 1) return;

    // 引き上げてから投げ捨てる。空中の弧・着地・倒れは、ダウンの仕組み（stats.forceDown → motor.launchBack）に任せる。
    // 先に拘束を解き（Fail → Release）、溜まった腹ダメージを捨ててから倒す。
    this.exitFromZ = this.motor.position.z;
    this.exitSeconds = ThrowExitSeconds; // 飛んでいる間に z をレーンへ戻す（壁の上をすり抜けない）
    this.exitRemaining = ThrowExitSeconds;
    s.clearWall();
    s.wallSequenceActive = false;
    this.motor.setLaneZOverride(this.exitFromZ);
    this.motor.snapToLaneFacing();

    // うつ伏せ着地でも投げ飛ばす（壁の投げ捨ては「崩れ落ち」ではない）
    const forward = this.forcedTossForward ?? (this.random() < 0.5);
    this.stats.clearHeldBellyDamage();
    this.stats.forceDown({
      seconds: C.DownDuration, reason: 'wall-toss', attacker: { position: CAPTOR_POSITION, brain: this.captor },
      launchDistance: TossLaunchDistance, launchHeight: TossLaunchHeight,
      forward, launchDirection: { x: this.tossSide, y: 0, z: 0 }, launchWhenForward: true,
    });
    this.phase = 'down';
    this.onToss?.({ forward, side: this.tossSide });
  }

  /** 壁からレーンへの戻り（PlayerGrapple.Update の _wallExitRemaining）。戻り先はレーン（モーターが持つ本来の z）。 */
  private tickExit(dt: number): void {
    if (this.exitRemaining <= 0) return;
    this.exitRemaining = Math.max(0, this.exitRemaining - dt);
    const t = Mathf.clamp01(this.exitRemaining / this.exitSeconds);
    if (this.exitRemaining > 0) {
      this.motor.setLaneZOverride(Mathf.lerp(this.motor.laneZ, this.exitFromZ, Mathf.smoothStep(0, 1, t)));
    } else {
      this.motor.clearLaneZOverride();
    }
  }

  private tickPunches(dt: number): void {
    const s = this.session;
    const i = this.punchIndex;

    if (this.punchT < 0) {
      // アシストから始めて交互に打つ。拘束役は右で彼女の左腕を持つので空き手は左、アシストは右。
      const puncher = i % 2 === 0 ? this.assist : this.captor;
      const slot = s.claimStrike(puncher);
      if (!slot) return; // 空きが無ければ待つ（Unity と同じ）
      s.splitPunchLeft = puncher === this.captor;
      s.splitFinisher = false; // 二人がかりは全発が拳
      s.splitWindup = C.wallSplitHitWindup(i);
      this.interval = C.wallSplitHitInterval(i);
      this.punchT = 0;
      this.hitFired = false;
    } else {
      this.punchT += dt;
      s.splitPunchAge = this.punchT;
    }

    const windup = C.wallSplitHitWindup(i);
    if (!this.hitFired && this.punchT >= windup) {
      this.hitFired = true;
      this.landHit(i);
    }

    if (this.punchT >= this.interval) {
      s.splitPunchAge = -1;
      s.clearStrikes();
      this.punchIndex++;
      this.punchT = -1;
      if (this.punchIndex >= C.WallSplitPunchCount) {
        // 6 発を打ち終えた。Y 字（二人で腕を持つ形）は次の猶予のあいだも続けるので、まだ解かない。
        s.splitPuncher = null;
        s.splitPunchAge = -1;
        s.splitPunchesDone = true;
      }
    }
  }

  private landHit(i: number): void {
    const s = this.session;
    const scale = C.wallSplitHitScale(i);
    const puncher = (s.splitPuncher ?? this.assist) as WallBrain;

    // Unity の EnemyBrain.DoWallSplitPunch と同じ攻撃。部位ダメージは与えない（腹ダメージは heldBelly として別に溜まる）。
    // 拘束役以外（二体目）の一撃は、PlayerStats が 0.5 倍に弱める（GrabbedDamageFromOthers）。
    const punch = new AttackData({
      id: 'wall_split_punch', kind: AttackKind.Light, damage: Math.max(0, C.WallSplitPunchDamage * scale),
      partDamage: 0, targetPart: BodyPart.Torso, flinch: 4 * scale,
      startupSeconds: 0, activeSeconds: 0, recoverySeconds: 0,
    });
    this.stats.lastHitZone = PunchZone.Body;
    const result = this.stats.receiveHit(this.attackerState.get(puncher)!, punch,
      { position: puncher === this.captor ? CAPTOR_POSITION : ASSIST_POSITION, brain: puncher },
      C.WallSplitPunchBelly * scale);
    s.splitHits++;

    this.onHit?.({
      index: i,
      scale,
      impact: C.wallSplitHitImpact(i),
      puncher,
      left: s.splitPunchLeft,
      finisher: C.isWallSplitFinisher(i),
      damage: result.damage,
      result,
      fatigue: s.splitHits / C.WallSplitPunchCount,
      interval: this.interval,
    });
  }

  /** この敵がいま打っている 1 発の経過秒（打っていなければ -1）と振りかぶり・間隔。 */
  strikeOf(who: WallBrain): { age: number; windup: number; interval: number } | null {
    const slot = this.session.strikeOf(who);
    if (!slot) return null;
    return { age: slot.age, windup: slot.windup, interval: this.interval };
  }
}
