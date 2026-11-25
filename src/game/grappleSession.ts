// GrappleSession.cs（Unity: RyonaGame/Runtime）の移植。
// 1 回の拘束の状態（誰が・どの種類で・どの段階か）を 1 か所に持つ。カメラ・ポーズ・HUD はここだけを見ればよい。
import { GrappleKind } from '../core';
import { Mathf } from './mathf';

/**
 * セッションが敵について知る必要があること（Unity では EnemyBrain）。
 * ゲーム側の敵クラスがこの形を満たせばよい。
 */
export interface SessionBrain {
  readonly isAlive: boolean;
  /** Unity の isActiveAndEnabled（場に出ていて動いている）。 */
  readonly isActiveAndEnabled: boolean;
}

/**
 * 二人がかり・3 人がかりの「いまの 1 発」。
 * 2 枠にして、2 人が同時に打てるようにする（1 枠だと順番待ちに見えた）。
 */
export class SplitStrike<B extends SessionBrain = SessionBrain> {
  puncher: B | null = null;
  age = -1;
  windup = 0.16;
  left = false;
  face = false;
  kick = false;
  finisher = false;

  /** この人がいま打っている最中か。 */
  isStriking(who: B | null): boolean {
    return who != null && this.puncher === who && this.age >= 0;
  }

  reset(): void {
    this.puncher = null;
    this.age = -1;
    this.windup = 0.16;
    this.left = false;
    this.face = false;
    this.kick = false;
    this.finisher = false;
  }
}

/** 壁拘束の段階。掴み → せり上がり → 叩きつけ → … → 手首固定 → 投げ捨て。並び順に意味がある（>= TossWindup）。 */
export enum WallStage {
  None = 0,
  Grab = 1,
  Rise = 2,
  Throw = 3,
  Slam = 4,
  Lean = 5,
  Regrip = 6,
  Restrain = 7,
  Held = 8,
  TossWindup = 9,
  TossAir = 10,
  TossLand = 11,
}

export class GrappleSession<B extends SessionBrain = SessionBrain> {
  /** 二体目が着いてから、右手首を取りにかかるまでの間（秒）。この間に拘束役が正面から横へ退く。 */
  static readonly SplitClearSeconds = 0.30;
  /** 二体目が右腕を引き出し終えてから、拘束役が左腕を取りにいくまでの間（秒）。 */
  static readonly SplitCaptorBeatSeconds = 0.35;

  /** 掴み方。引き渡しで変わる（背中・押さえつけ・ベアハッグ）。 */
  kind: GrappleKind = GrappleKind.Back;
  /** 拘束している敵。引き渡しで入れ替わる。 */
  captor: B | null = null;
  /** 拘束の残り秒（時間切れで解ける種類だけ意味がある）。 */
  limitRemaining = 0;
  /** 掴まれてからの経過秒（正面拘束の猶予に使う）。 */
  heldSeconds = 0;
  /** もがき入力を抑止している残り秒（演出中）。 */
  suppressRemaining = 0;
  /** 壁押さえつけ中か。 */
  isWall = false;
  /** 壁拘束の段階進行が動いているか。動いている間は時間切れで投げ捨てにしない。 */
  wallSequenceActive = false;
  /** 段階の間の猶予中か。このとき limitRemaining が猶予の残り秒になる。 */
  wallPauseActive = false;

  private _stage = WallStage.None;
  private _stageProgress = 0;
  private _stageElapsed = 0;

  /** 壁拘束の段階。None なら壁ではない。 */
  get stage(): WallStage { return this._stage; }
  /** 今の段階の進み具合（0..1）。 */
  get stageProgress(): number { return this._stageProgress; }
  /** 今の段階に入ってからの秒数。 */
  get stageElapsed(): number { return this._stageElapsed; }

  // --- 二体がかり（Y 字拘束） ---
  /** 壁で腕を掴んでいる二体目。 */
  assist: B | null = null;
  /** 壁拘束が始まった時点で横に残した二体目（まだ加わっていない）。 */
  assistCandidate: B | null = null;
  /** 二人がかりで入った腹パンの数（HUD 用）。 */
  splitHits = 0;
  /** 二体目が横に着いて、二人で押さえ始めたか。 */
  splitStarted = false;
  /** 二体目の位置合わせが終わったか。 */
  splitReady = false;
  /** ピンポン演出中。連打による離脱を止め、踏みとどまり入力だけを受ける。 */
  pinballActive = false;
  /** 二体目が横へ着くまでの経過秒。 */
  splitAssistAge = 0;
  /** 二人がかりの腹パンを打ち終えたか（Y 字はまだ解かない）。 */
  splitPunchesDone = false;

  private readonly _strikes: [SplitStrike<B>, SplitStrike<B>] = [new SplitStrike<B>(), new SplitStrike<B>()];

  /** 同時に打つ 2 枠。0 が従来の 1 発。 */
  get strikes(): readonly SplitStrike<B>[] { return this._strikes; }

  // 0 枠目への近道（Unity 版の SplitPuncher / SplitPunchAge / ... と同じ）
  get splitPuncher() { return this._strikes[0].puncher; }
  set splitPuncher(v: B | null) { this._strikes[0].puncher = v; }
  /** いまの 1 発の経過秒（0 = 振りかぶり開始、負 = 待ち）。 */
  get splitPunchAge() { return this._strikes[0].age; }
  set splitPunchAge(v: number) { this._strikes[0].age = v; }
  /** いまの 1 発の振りかぶり秒数（段階で変わる）。 */
  get splitWindup() { return this._strikes[0].windup; }
  set splitWindup(v: number) { this._strikes[0].windup = v; }
  /** 打つ手が左か（アシスト=右、拘束役=左）。 */
  get splitPunchLeft() { return this._strikes[0].left; }
  set splitPunchLeft(v: boolean) { this._strikes[0].left = v; }
  /** 3 人がかりの脚打ち（膝・蹴り）か。 */
  get splitFinisher() { return this._strikes[0].finisher; }
  set splitFinisher(v: boolean) { this._strikes[0].finisher = v; }
  /** いまの 1 発が顔パンか。 */
  get splitFace() { return this._strikes[0].face; }
  set splitFace(v: boolean) { this._strikes[0].face = v; }
  /** いまの 1 発が蹴りか。 */
  get splitKick() { return this._strikes[0].kick; }
  set splitKick(v: boolean) { this._strikes[0].kick = v; }

  /** この人がいま打っている枠（打っていなければ null）。 */
  strikeOf(who: B | null): SplitStrike<B> | null {
    return this._strikes.find(s => s.isStriking(who)) ?? null;
  }

  /**
   * 空いている枠を取って、この人の 1 発を始める。空きが無ければ null（呼び出し側で待たせる）。
   * 満杯のとき 0 枠目を使い回すと、進行中の 1 発を壊して腕が飛ぶ。
   */
  claimStrike(who: B): SplitStrike<B> | null {
    for (const s of this._strikes) {
      if (s.puncher != null && s.age >= 0) continue;
      s.reset();
      s.puncher = who;
      s.age = 0;
      return s;
    }
    return null;
  }

  /** すべての枠を空にする。 */
  clearStrikes(): void {
    for (const s of this._strikes) s.reset();
  }

  /** 壁の段階を進める。前の段階の進捗は捨てる。 */
  setStage(stage: WallStage): void {
    this._stage = stage;
    this._stageProgress = 0;
    this._stageElapsed = 0;
  }

  /** 今の段階の経過を進める。seconds はその段階の長さ。 */
  advanceStage(deltaSeconds: number, seconds: number): void {
    this._stageElapsed += deltaSeconds;
    this._stageProgress = seconds > 0 ? Mathf.clamp01(this._stageElapsed / seconds) : 1;
  }

  // --- 壁の見た目（カメラ・ポーズ・HUD が読む重み）。段階と進捗から決まる純粋な関数。 ---

  /** 壁の段階が変わっている途中（固定前）か。 */
  get isWallTransition(): boolean { return this.isWall && this._stage !== WallStage.Held; }

  /** 投げ捨ての段階に入っているか。 */
  get isWallToss(): boolean { return this.isWall && this._stage >= WallStage.TossWindup; }

  /** 壁に押さえつけられている強さ（0..1）。 */
  get wallRestraintWeight(): number {
    if (this._stage === WallStage.Restrain) return Mathf.smoothStep(0, 1, this._stageProgress);
    return this._stage === WallStage.Held || this._stage === WallStage.TossWindup ? 1 : 0;
  }

  /** 投げ捨てで壁から下ろされる度合い（0..1）。 */
  get wallTossLower(): number { return Mathf.smoothStep(0, 1, this._stageProgress); }

  /** 両手首を掴み直す度合い（0..1）。 */
  get wallGripWeight(): number {
    if (this._stage === WallStage.Regrip) return Mathf.smoothStep(0, 1, this._stageProgress);
    return this.wallRestraintWeight > 0 || this._stage === WallStage.Restrain ? 1 : 0;
  }

  /** 壁に沿ってずり落ちる度合い（0..1）。 */
  get wallSlideWeight(): number {
    switch (this._stage) {
      case WallStage.Lean: return Mathf.smoothStep(0, 1, this._stageProgress);
      case WallStage.Regrip: return 1;
      case WallStage.Restrain: return 1 - this.wallRestraintWeight;
      default: return 0;
    }
  }

  /** 拘束役が壁際まで詰める距離（0..1）。 */
  get wallCaptorTravel(): number {
    switch (this._stage) {
      case WallStage.Throw: return 0.55 * this._stageProgress;
      case WallStage.Slam:
      case WallStage.Lean: return 0.55;
      case WallStage.Regrip: return Mathf.lerp(0.55, 0.90, this.wallGripWeight);
      case WallStage.Restrain: return Mathf.lerp(0.90, 1, this.wallRestraintWeight);
      case WallStage.Held:
      case WallStage.TossWindup:
      case WallStage.TossAir:
      case WallStage.TossLand: return 1;
      default: return 0;
    }
  }

  // --- 3 人がかり（壁拘束の最後の段階） ---
  /** 3 人目。 */
  third: B | null = null;
  /** 3 人がかりの段階か。 */
  gangActive = false;
  /** いま前へ入って打つ側（拘束役か 3 人目）。 */
  gangStriker: B | null = null;
  /** この段階で入った打撃の数と、予定の数（HUD 用）。 */
  gangHits = 0;
  gangTotal = 0;
  private _gangWeight = 0;

  /** 拘束役が手を離して、彼女の腕が下がる見た目 0..1。 */
  get gangWeight(): number { return this._gangWeight; }

  tickGangWeight(dt: number): void {
    this._gangWeight = Mathf.moveTowards(this._gangWeight, this.gangActive ? 1 : 0, dt / 0.35);
  }

  clearGang(): void {
    this.third = null;
    this.gangActive = false;
    this.gangStriker = null;
    this.gangHits = 0;
    this.gangTotal = 0;
    this._gangWeight = 0;
  }

  // --- 二体がかりの見た目 ---
  private _splitWeight = 0;
  private _splitWeightPhase = 0;
  private _splitWeightR = 0;
  private _splitWeightPhaseR = 0;
  private _splitCaptorBeat = 0;
  private _splitClearAge = 0;

  /** Y 字拘束の見た目 0..1。拘束役の側（彼女の左腕）。二体目の右腕のあと一拍おいて上がる。 */
  get splitWeight(): number { return this._splitWeight; }
  /** 二体目の側（彼女の右腕）0..1。 */
  get splitWeightR(): number { return this._splitWeightR; }

  /** 二体目が着いて、二人で押さえ始めているか。 */
  get isSplitActive(): boolean {
    const a = this.assist;
    return this.isWall && this._stage === WallStage.Held &&
      a != null && this.splitReady && a.isAlive && a.isActiveAndEnabled;
  }

  /** 拘束役が左腕を取りに横へ回り込む段階に入ったか（二体目が右腕を取ったあと）。 */
  get isSplitCaptorShifting(): boolean {
    return this.isSplitActive && this._splitCaptorBeat >= GrappleSession.SplitCaptorBeatSeconds;
  }

  /**
   * Y 字の見た目を目標へ寄せる。位相を時間で動かして SmoothStep に通し、入りと抜きを滑らかにする
   * （線形 0.22 秒だと首が振れて前髪が顔を覆った）。
   * 腕は片方ずつ取る: 二体目が右腕（0.55 秒）→ 一拍 → 拘束役が左腕（0.6 秒）。
   */
  tickSplitWeight(dt: number): void {
    const active = this.isSplitActive;
    this._splitClearAge = active ? this._splitClearAge + dt : 0;
    const reach = active && this._splitClearAge >= GrappleSession.SplitClearSeconds;
    this._splitWeightPhaseR = Mathf.moveTowards(this._splitWeightPhaseR, reach ? 1 : 0, dt / 0.55);
    this._splitWeightR = Mathf.smoothStep(0, 1, this._splitWeightPhaseR);

    if (!active) this._splitCaptorBeat = 0;
    else if (this._splitWeightPhaseR >= 1) this._splitCaptorBeat += dt;

    const target = this.isSplitCaptorShifting ? 1 : 0;
    this._splitWeightPhase = Mathf.moveTowards(this._splitWeightPhase, target, dt / 0.60);
    this._splitWeight = Mathf.smoothStep(0, 1, this._splitWeightPhase);
  }

  /** 二人がかりの見た目を初期化する。 */
  resetSplitWeight(): void {
    this._splitWeight = 0;
    this._splitWeightPhase = 0;
    this._splitWeightR = 0;
    this._splitWeightPhaseR = 0;
    this._splitCaptorBeat = 0;
    this._splitClearAge = 0;
  }

  /** 壁拘束が終わった（PlayerGrapple の EndWallPin 相当）。 */
  clearWall(): void {
    this.isWall = false;
    this.wallSequenceActive = false;
    this.wallPauseActive = false;
    this._stage = WallStage.None;
    this._stageProgress = 0;
    this._stageElapsed = 0;
  }

  /** 二人がかりが終わった（EndWallSplit 相当）。腹パンの数も戻す。 */
  clearSplit(): void {
    this.assist = null;
    this.assistCandidate = null;
    this.clearStrikes();
    this.splitHits = 0;
    this.splitPunchesDone = false;
    this.clearGang();
    this.splitStarted = false;
    this.splitReady = false;
    this.splitAssistAge = 0;
    this.resetSplitWeight();
  }
}
