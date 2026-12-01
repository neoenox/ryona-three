// PlayerGrapple.Wall.cs の移植。壁押さえつけの段階進行（掴み → 引き上げ → 叩きつけ → … → 手首固定）と、
// 膝蹴り → 二体目の登場 → 猶予 → 二人がかりの腹パン → 猶予 → 3 人がかり → 投げ捨て、の流れ。
// Unity ではコルーチンだったものは、ジェネレータ（coroutines.ts）で同じ形に書く。敵・壁・演出は注入する。
import * as THREE from 'three';
import { CombatConstants as C } from '../core';
import { Coroutines, Routine } from './coroutines';
import { SplitStrike, WallStage } from './grappleSession';
import { GrappleCaptor, PlayerGrapple, ThrowExitSeconds, WallExitSeconds, lerpYaw } from './playerGrapple';
import { WallStageSeconds } from './wallSequence';
import { PunchZone } from './playerStats';
import { Mathf } from '../unity/math';

/** 壁の進行が動かす敵。Unity の EnemyBrain のうち、壁で触る部分。 */
export interface WallEnemy extends GrappleCaptor {
  readonly isRising?: boolean;
  readonly isHolding?: boolean;
  readonly isWallAssisting?: boolean;
  /** 持ち場に着いたか。 */
  readonly wallAssistReady?: boolean;
  /** 壁の二体目（アシスト・3 人目）として動き出す。 */
  beginWallAssist?(grapple: PlayerGrapple<any>): void;
  releaseWallAssist?(): void;
  /** 壁の腹パン・顔パン・膝・蹴り 1 発（拳を当てる。ダメージはここで彼女へ入る）。 */
  doWallSplitPunch?(scale: number, zone?: PunchZone): void;
}

/** 壁の押し出し（WallPinSite）。Unity の WallPinSite.FaceZ に相当する表面位置を持つ。 */
export interface WallPinSite {
  /** 壁の表面 z（Unity 空間）。 */
  readonly faceZ: number;
  /** 壁の中心 x。Find は彼女の x に一番近いものを選ぶ。 */
  readonly x: number;
  readonly name?: string;
  beginRise(): void;
  setRise(progress: number): void;
  retractAfterRelease(): void;
}

/**
 * 壁の探索と二体がかりの状態（Unity の WallPinSites / PlayerGrapple.WallThird など）。
 * EnemyBrain からは注入して使う（静的シーン検索の置き換え）。
 */
export interface WallQuery<B extends WallEnemy = WallEnemy> {
  /** 彼女の位置から押し出せる壁を探す（C# の WallPinSites.Find）。 */
  find(position: THREE.Vector3): WallPinSite | null;
  /** 最も近い壁（C# の Nearest）。 */
  nearest(position: THREE.Vector3): WallPinSite | null;
  /** 二人がかりのアシスト／三人目。 */
  readonly third: B | null;
  /** 二人がかりが始まったか。 */
  readonly splitStarted: boolean;
  /** 腹を打つ側が蹴っている最中か。 */
  readonly splitKick: boolean;
  /** 二人がかりの重み（0..1）。 */
  readonly splitWeight: number;
  /** アシスト側の重み（0..1）。 */
  readonly splitWeightR: number;
  /** 二人目が呼ばれたか／歩き出したか。 */
  readonly isWallEntranceCalled: boolean;
  readonly isWallEntranceWalking: boolean;
  /** 投げ捨てる向き（±1）。 */
  readonly wallTossSide: number;
  /** 三人がかりの持ち場。 */
  tryGetWallGangSlot(who: B | null): { lateral: number; depth: number } | null;
  /** 締めの膝の溜め・顔パンの踏み込み。 */
  wallSplitKneeWeight(who: B): number;
  wallSplitKneeThrust(who: B): number;
  wallSplitFaceStep(who: B): number;
  /** 既に三人目が居るか。 */
  readonly hasThird: boolean;
}

export interface WallMotor {
  readonly laneZ: number;
  setLaneZOverride(z: number): void;
  clearLaneZOverride(): void;
  snapToLaneFacing(): void;
}

export interface WallEnv<B extends WallEnemy> {
  /** 場にいる敵（EnemyRegistry.All）。 */
  enemies(): B[];
  /** 壁の場所（C# の WallPinSites.All）。EnemyBrain の壁サイト検索にも渡す。 */
  sites: WallPinSite[];
  motor?: WallMotor;
  sfx?(id: 'impact' | 'stagger' | 'hurtBelly' | 'swing' | 'bodyDrop', volume: number): void;
  feel?: { onWallSlam?(): void; onWallSplitFinisher?(): void; onWallGangHit?(strength: number): void };
  /** 彼女のアニメータ（腹パン・顔パンの被弾姿勢を重ねる）。 */
  animator?: {
    playHeldBellyPunch(seconds: number, fatigue: number, impact: number): void;
    playHeldFacePunch(seconds: number, pushDirection: THREE.Vector3, strength: number): void;
  };
  random?: () => number;
  /** 投げ捨てで前（うつ伏せ）へ崩れるかを固定する。null でランダム。 */
  forcedTossForward?: boolean | null;
  log?(message: string): void;
}

enum WallStrikeKind { Belly, Knee, Face, Kick }

/** 二体目が来るまでの溜め（Unity の 0.40 秒）。膝が終わってから呼び、一拍おいて歩き出す。 */
const WallEntranceBeatSeconds = 0.40;
/** 膝のあとの猶予。Unity の WallPauseSeconds と同じ 1.5 秒（二体目はこの間に歩いて来る）。 */
export const WallPauseAfterKneesSeconds = C.WallPauseSeconds;
const WallContactDepth = 0.10;
/** 投げ捨ての滞空時間（秒）。着地音の待ちに使う。 */
const ThrowFlightSeconds = 0.62;
/** 3 人がかりで打撃枠（2 枠）が空くのを待つ最大秒。 */
const StrikeSlotWaitSeconds = 0.35;
/** 3 人目の持ち場。Unity の 0.70/0.70 では蹴りの足が彼女の腹を突き抜けるので、外側・手前へずらす。 */
export const WallGangThirdSlot = { lateral: 0.82, depth: 0.78 };
/** 段階ごとの長さ（秒）。本体は wallSequence.ts の WallStageSeconds（Restrain を含む）。 */
export const StageSeconds = WallStageSeconds;

export class WallDirector<B extends WallEnemy = WallEnemy> implements WallQuery<B> {
  readonly coroutines = new Coroutines();

  private site: WallPinSite | null = null;
  private startPosition = new THREE.Vector3();
  private startYaw = 0;
  private pinSpot = new THREE.Vector3();
  private pinYaw = 0;
  private _pinNormal = new THREE.Vector3(0, 0, -1);
  private _faceZ = 0;
  private _tossSide = 1;

  private exitRemaining = 0;
  private exitFromZ = 0;
  private exitSeconds = WallExitSeconds;
  private throwExitSeconds = 0;

  private kneesDone = false;
  private seqRoutine: Routine | null = null;
  private splitRoutine: Routine | null = null;

  private entranceCalled = false;
  private entranceAge = 0;
  private grabAge = -1;

  /** いまのフレームの経過秒（コルーチンの Time.deltaTime）。 */
  private dt = 0;

  constructor(readonly grapple: PlayerGrapple<B>, readonly env: WallEnv<B>) {
    const g = grapple;
    g.hooks.endWallPin = () => this.endWallPin();
    g.hooks.endWallSplit = () => this.endWallSplit();
    g.hooks.clearWallExit = () => this.clearWallExit();
    g.hooks.beginWallToss = () => this.beginWallToss();
    g.hooks.tickWallTransition = dt => { this.dt = dt; this.tickWallTransition(dt); };
    g.hooks.tickWallToss = dt => { this.dt = dt; this.tickWallToss(dt); };
    g.hooks.tickWallVisual = dt => this.tickWallVisual(dt);
  }

  private get s() { return this.grapple.session; }
  private get stats() { return this.grapple.stats; }
  private log(m: string) { this.env.log?.(m); this.grapple.hooks.log?.(m); }

  // ------------------------------------------------------------------ 読み取り（GrappleView / 敵 / カメラが読む）
  get wallPinNormal(): THREE.Vector3 { return this._pinNormal; }
  get wallFaceZ(): number { return this._faceZ; }
  get wallTossSide(): number { return this._tossSide; }
  get hasWallFace(): boolean { return this.grapple.isWallPin || this.grapple.wallPinWeight > 0.001; }
  /** 登場してくる二体目（呼ぶ前は待機中の候補）。 */
  get wallEntrant(): B | null { return this.s.assist ?? this.s.assistCandidate; }
  get wallPauseRemaining(): number { return this.s.wallPauseActive ? Math.max(0, this.s.limitRemaining) : 0; }
  get isWallExiting(): boolean { return this.exitRemaining > 0; }

  // --- WallQuery（EnemyBrain から見る壁の状態） ---
  /** 彼女の位置から押し出せる壁（C# の WallPinSites.Find）。x が近い順。 */
  find(position: THREE.Vector3): WallPinSite | null {
    let best: WallPinSite | null = null;
    let bestDx = Number.POSITIVE_INFINITY;
    for (const site of this.env.sites) {
      const dx = Math.abs(site.x - position.x);
      if (dx < bestDx) { best = site; bestDx = dx; }
    }
    return best;
  }

  /** 最も近い壁（C# の Nearest）。 */
  nearest(position: THREE.Vector3): WallPinSite | null {
    let best: WallPinSite | null = null;
    let bestDist = Number.POSITIVE_INFINITY;
    for (const site of this.env.sites) {
      const dx = site.x - position.x;
      const dz = site.faceZ - position.z;
      const d = dx * dx + dz * dz;
      if (d < bestDist) { best = site; bestDist = d; }
    }
    return best;
  }

  get third(): B | null { return (this.s.third as B | null) ?? null; }
  get splitStarted(): boolean { return this.s.splitStarted; }
  get splitKick(): boolean { return this.s.splitKick; }
  get splitWeight(): number { return this.s.splitWeight; }
  get splitWeightR(): number { return this.s.splitWeightR; }
  get isWallEntranceCalled(): boolean { return this.entranceCalled; }
  get isWallEntranceWalking(): boolean { return this.entranceCalled && this.entranceAge >= 0; }
  get hasThird(): boolean { return this.s.third !== null; }

  /** 二体目に右手首を掴まれて「えっ？（なにするの？）」と、掴んだ相手へ顔を向ける重み 0..1。近づいて来る間は気付かない。 */
  get wallEntranceLook(): number {
    if (this.grabAge < 0 || !this.grapple.isWallPin) return 0;
    const turn = Mathf.smoothStep(0, 1, Mathf.inverseLerp(0.04, 0.26, this.grabAge));
    return turn * (1 - this.s.splitWeight);
  }
  /** 手首を掴まれた「えっ？」の戸惑い 0..1。掴まれた瞬間に跳ね上がり、最初の拳が入るまで残る。 */
  get wallEntranceSurprise(): number {
    if (this.grabAge < 0 || !this.grapple.isWallPin || this.s.splitHits > 0) return 0;
    return Mathf.smoothStep(0, 1, this.grabAge / 0.12) * (1 - 0.35 * this.s.splitWeight);
  }

  /** 3 人がかりでの持ち場。3 人目は画面右の手前の外側、拘束役はその奥へ下がる。アシストは二人がかりの位置のまま（false）。 */
  tryGetWallGangSlot(who: B | null): { lateral: number; depth: number } | null {
    if (!who) return null;
    if (who === this.s.third) {
      // 3 人目は彼女の左（+X）。アシストと同じ右側に置くと、待ち位置から歩いて来る間に
      // カメラと彼女の顔の間を横切る（実測: 猶予 f1120-1124 の 5 コマで顔が隠れた）。
      // resolveWallPunchSlot は side=-1（彼女の右）を掛けるので、ここでは符号を反転して返す。
      return { lateral: -WallGangThirdSlot.lateral, depth: WallGangThirdSlot.depth };
    }
    if (this.s.gangActive && who === this.grapple.captor) return { lateral: C.WallGangCaptorLateral, depth: C.WallGangCaptorDepth };
    return null;
  }

  /** 締めの膝入れの「溜め」（0..1）。who が打つ側のときだけ値を返す。 */
  wallSplitKneeWeight(who: B): number {
    const strike = this.s.strikeOf(who);
    if (!strike || !strike.finisher) return 0;
    const windup = strike.windup, t = strike.age;
    const coil = Mathf.smoothStep(0, 1, t / (windup * 0.7));
    const release = Mathf.smoothStep(0, 1, Mathf.inverseLerp(windup + 0.12, windup + 0.50, t));
    return coil * (1 - release);
  }

  /** 顔パンを打つ側の踏み込み（0..1）。振りかぶりの間に顔に届く位置まで踏み込み、打ったあとに戻る。 */
  wallSplitFaceStep(who: B): number {
    const strike = this.s.strikeOf(who);
    if (!strike || !strike.face) return 0;
    const up = Mathf.smoothStep(0, 1, strike.age / Math.max(0.01, strike.windup));
    const down = Mathf.smoothStep(0, 1, Mathf.inverseLerp(0.30, 0.50, strike.age));
    return up * (1 - down);
  }

  /** 締めの膝の突き上げ（0..1）。溜めたあと、当たる直前に素早く突き上げ、当たってから引く。 */
  wallSplitKneeThrust(who: B): number {
    const strike = this.s.strikeOf(who);
    if (!strike || !strike.finisher) return 0;
    const windup = strike.windup, t = strike.age;
    const up = Math.pow(Mathf.inverseLerp(windup - 0.22, windup, t), 2.2);
    const down = Mathf.smoothStep(0, 1, Mathf.inverseLerp(windup + 0.04, windup + 0.26, t));
    return up * (1 - down);
  }

  /** 二人がかりのカメラの寄りの目標（0..1）。段階が進むほど大きい。 */
  get wallSplitCameraPushTarget(): number {
    return C.wallSplitCameraPush(Math.min(this.s.splitHits, C.WallSplitPunchCount - 1));
  }

  // ------------------------------------------------------------------ 毎フレーム
  /** グラップルの update のあとに呼ぶ（Unity のコルーチンは Update のあとに進む）。壁の戻りの z もここで進める。 */
  update(dt: number): void {
    this.dt = dt;
    // 壁からレーンへ戻る。掴みが解けたあとも z を滑らかに戻さないと、1.4m 横へ瞬間移動したように見える。
    // 引き渡しは掴まれたままなので、IsGrappled では切らない。
    if (this.exitRemaining > 0) {
      this.exitRemaining = Math.max(0, this.exitRemaining - dt);
      const t = Mathf.clamp01(this.exitRemaining / this.exitSeconds);
      const motor = this.env.motor;
      if (motor) {
        // 戻り先はレーン（PlayerMotor が持つ本来の z）。0 を決め打ちすると、レーンが 0 以外になったときに壁際から別の場所へ滑る。
        if (this.exitRemaining > 0) motor.setLaneZOverride(Mathf.lerp(motor.laneZ, this.exitFromZ, Mathf.smoothStep(0, 1, t)));
        else motor.clearLaneZOverride();
      }
    }
    this.coroutines.update();
  }

  /** 二体目の登場と掴みの見た目（TickWallSplitWeight の前半）。 */
  private tickWallVisual(dt: number): void {
    const g = this.grapple, s = this.s;
    // 二体目が近づく段階で腕へ手を伸ばし、到着で握る。これがないと二体目が横に立った瞬間から既に掴んでいるように見える（実測）。
    if (this.entranceCalled) this.entranceAge += dt;

    // 二体目が右手首を掴んだ瞬間から数える（「えっ？」の起点）。
    if (g.isWallPin && s.splitWeightR > 0.001) {
      if (this.grabAge < 0) { this.grabAge = 0; this.log('[WallEntrance] grabbed right wrist'); }
      else this.grabAge += dt;
    } else {
      this.grabAge = -1;
    }

    let gripTarget = 0;
    const entrant = this.wallEntrant;
    if ((s.splitStarted || this.isWallEntranceWalking) && entrant && g.isWallPin) {
      const distance = entrant.position.distanceTo(g.body.position);
      gripTarget = s.splitReady ? 1 : Mathf.clamp01(1 - distance / 2.5) * 0.6;
    }
    g.wallAssistGrip = Mathf.moveTowards(g.wallAssistGrip, gripTarget, dt / 0.35);
  }

  // ------------------------------------------------------------------ 壁拘束の開始
  /**
   * 壁へ押し出しながら押さえつける。掴み方は Pin と同じで、立つ位置だけ壁の前に差し替える（もがき・膝蹴り・制限時間はそのまま）。
   * spot / yaw は壁の前の立ち位置と向き。wallNormal は壁の表面から室内側へ向く法線。
   */
  beginWallPin(captor: B, spot: THREE.Vector3, yaw: number, wallNormal: THREE.Vector3, faceZ: number, site: WallPinSite): void {
    const g = this.grapple;
    if (g.isGrappled || this.stats.isDead) return;

    this.site = site;
    this.startPosition = g.body.position.clone();
    this.startYaw = g.body.yaw;
    this.pinSpot = spot.clone();
    this.pinYaw = yaw;
    this._faceZ = faceZ;
    this._pinNormal = wallNormal.lengthSq() > 0.001 ? wallNormal.clone().normalize() : new THREE.Vector3(0, 0, -1);
    this.s.isWall = true;
    g.wallPinWeight = 0;
    this.exitRemaining = 0;

    // 押し出しの初速は今のレーン。接触のブレンドに合わせて少しずつ壁へ寄せる。
    this.env.motor?.setLaneZOverride(g.body.position.z);

    if (!g.beginWallHold(captor)) {
      // 手首ロックの猶予などで掴めていないのに壁だけが残ると、自由に動けるのに壁カメラ・姿勢だけが効き続ける。設定を巻き戻す。
      this.site = null;
      this.s.clearWall();
      g.wallPinWeight = 0;
      this.exitRemaining = 0;
      this.env.motor?.clearLaneZOverride();
      return;
    }
    g.clearGrabContact();
    this.site!.beginRise();
    this.setWallStage(WallStage.Grab);

    // 壁拘束の間、二体目は「退避」ではなく横で待たせる（二人がかりの準備）。
    this.pickWallAssistCandidate();
  }

  /** 壁拘束に加わる二体目を、拘束が始まった時点で選ぶ。 */
  private pickWallAssistCandidate(): void {
    this.s.assistCandidate = null;
    let bestDistance = 5;
    const pos = this.grapple.body.position;
    for (const enemy of this.env.enemies()) {
      if (!enemy || enemy === this.grapple.captor || !enemy.isActiveAndEnabled || !enemy.isAlive ||
        enemy.isRising || enemy.isHolding || enemy.isPinning || (enemy.moveSpeed ?? 1) <= 0) continue;
      const distance = enemy.position.distanceTo(pos);
      if (distance >= bestDistance) continue;
      bestDistance = distance;
      this.s.assistCandidate = enemy;
    }
    const cand = this.s.assistCandidate;
    if (cand) {
      cand.beginWallAssist?.(this.grapple);
      this.log(`[WallSplit] candidate ${cand.name ?? ''} dist=${bestDistance.toFixed(2)}`);
    }
  }

  private setWallStage(stage: WallStage): void {
    this.s.setStage(stage);
    this.log(`[WallSequence] ${WallStage[stage]}`);
  }

  // ------------------------------------------------------------------ 段階の進行（掴み → … → 手首固定）
  private tickWallTransition(dt: number): void {
    const g = this.grapple, s = this.s;
    const phase = s.stage;
    // tickWallTransition は Restrain までしか走らない（Held 以降は startWallSequence が進める）。
    const seconds = StageSeconds[phase]!;
    s.advanceStage(dt, seconds);
    const progress = Mathf.smoothStep(0, 1, s.stageProgress);
    if (!this.site) { g.release(); return; }
    if (phase === WallStage.Rise) this.site.setRise(progress);

    const contactSpot = this.pinSpot.clone().add(new THREE.Vector3(0, 0, WallContactDepth));
    if (phase === WallStage.Throw) {
      const p = s.stageProgress;
      const flight = p * (0.40 + 0.60 * p);
      const pos = this.startPosition.clone().lerp(contactSpot, flight);
      pos.y += 0.10 * Math.sin(Math.PI * p);
      g.body.position = pos;
      g.body.yaw = lerpYaw(this.startYaw, this.pinYaw, progress);
    } else if (phase >= WallStage.Slam) {
      g.body.position = contactSpot.clone().lerp(this.pinSpot, s.wallRestraintWeight);
      g.body.yaw = this.pinYaw;
    }

    this.env.motor?.setLaneZOverride(g.body.position.z);
    if (s.stageProgress < 1) return;

    if (phase === WallStage.Restrain) {
      this.setWallStage(WallStage.Held);
      s.heldSeconds = 0;
      g.captor?.takeOverHold?.(C.GrappleLimitSeconds + 4);
      this.startWallSequence();
      return;
    }

    this.setWallStage((s.stage + 1) as WallStage);
    if (s.stage === WallStage.Slam) {
      g.wallPinWeight = 1;
      // 壁へ叩きつける音は腹パンと同じ組み合わせ（打撃＋のけぞり＋腹の声）。専用の WallSlam は「軽い」と言われたのでやめた。
      this.env.sfx?.('impact', 0.9);
      this.env.sfx?.('stagger', 0.7);
      this.env.sfx?.('hurtBelly', 0.9);
      this.env.feel?.onWallSlam?.();
    }
  }

  private beginWallToss(): void {
    // 投げる向きは「彼女が元いた向き（進行方向）」＝アリーナの内側。壁の左右へ投げると、画面外やステージ端へ飛んでいく（実測）。
    // 拘束役ののけぞりもこの向きに合わせる（逆だと投げた側と反対へ倒れて見える）。
    const interior = Math.sin(this.startYaw);
    // 壁へ正面から向かっていて X 成分が無いときは向きが決められないので、+X をアリーナ内側とみなす。
    this._tossSide = Math.abs(interior) > 0.1 ? Math.sign(interior) : 1;
    this.setWallStage(WallStage.TossWindup);
  }

  private tickWallToss(dt: number): void {
    const g = this.grapple, s = this.s;
    s.advanceStage(dt, 0.26);

    // 壁から 0.10m 手前まで引き上げる。ここから放物線で投げ捨てる。
    const launch = this.pinSpot.clone().add(new THREE.Vector3(Math.sin(this.pinYaw), 0, Math.cos(this.pinYaw)).multiplyScalar(0.10));
    g.body.position = this.pinSpot.clone().lerp(launch, s.wallTossLower);
    this.env.motor?.setLaneZOverride(g.body.position.z);

    if (s.stageProgress < 1) return;

    // 引き上げてから投げ捨てる。空中の弧・着地・倒れはダウンの仕組み（ForceDown → PlayerMotor.LaunchBack）に任せる。
    const captor = g.captor;
    const throwDirection = { x: this._tossSide, y: 0, z: 0 };
    this.env.sfx?.('swing', 0.95);

    // 飛んでいる間に z をレーンへ戻す。壁の真上を飛ぶと壁の見た目をすり抜けるので、離脱は速め（着地より先にレーンへ出る）。
    this.throwExitSeconds = ThrowExitSeconds;

    // 腹ダメージの消化はここでは行わない。直後の ForceDown が投げ捨てのダウンを作るので、両方走らせると 1 フレームに 2 回ダウンする。
    g.fail(false);

    // うつ伏せ着地でも投げ飛ばす（壁の投げ捨ては「崩れ落ち」ではない）。
    const forward = this.env.forcedTossForward ?? ((this.env.random ?? Math.random)() < 0.5);

    // 拘束が終わるので、溜まった腹ダメージはここで消化する（ダウン自体は投げ捨てが起こす）。
    this.stats.clearHeldBellyDamage();
    this.stats.forceDown({
      seconds: C.DownDuration, reason: 'wall-toss',
      attacker: captor ? { position: { x: captor.position.x, y: captor.position.y, z: captor.position.z }, brain: captor } : null,
      launchDistance: 1.7, launchHeight: 0.95, forward, launchDirection: throwDirection, launchWhenForward: true,
    });
    this.coroutines.start(this.playBodyDropAfter(ThrowFlightSeconds));
  }

  private *playBodyDropAfter(seconds: number): Routine {
    let t = 0;
    while (t < seconds) { yield; t += this.dt; }
    // 待つ間に別の敵へ掴み直されたら、拘束中の効果音になるので鳴らさない。ダウンが解けている（着地ではない）ときも鳴らさない。
    if (this.grapple.isGrappled || !this.stats.isDown) return;
    this.env.sfx?.('bodyDrop', 0.8);
  }

  // ------------------------------------------------------------------ 壁の終わり・戻り
  /** 壁押さえつけを終える。すぐにレーンへ戻さず、戻りの秒数（通常 0.25、投げ捨ては 0.34）かけて z を戻す。 */
  private endWallPin(): void {
    const g = this.grapple;
    if (!g.isWallPin) return;

    this.stopWallSequence();

    this.site?.retractAfterRelease();
    this.site = null;

    // 二人がかりの途中で壁拘束が終わったら、二体目も持ち場から離す。
    this.s.assistCandidate?.releaseWallAssist?.();

    this.s.clearWall();
    this.s.clearSplit();
    this.exitFromZ = g.body.position.z;

    // 投げ捨てのときは、飛んでいる間に z をレーンへ戻す（壁の上をすり抜けない）。
    this.exitSeconds = this.throwExitSeconds > 0 ? this.throwExitSeconds : WallExitSeconds;
    this.throwExitSeconds = 0;
    this.exitRemaining = this.exitSeconds;

    const motor = this.env.motor;
    if (motor) {
      motor.setLaneZOverride(this.exitFromZ);
      motor.snapToLaneFacing();
    }
  }

  /** 壁からレーンへの戻りを打ち切る。引き渡しのように、掴まれたまま別の移動（押し出し・寄せ）が始まるときに使う。 */
  clearWallExit(): void {
    if (this.exitRemaining <= 0 && !this.env.motor) return;
    this.exitRemaining = 0;
    this.env.motor?.clearLaneZOverride();
  }

  // ------------------------------------------------------------------ 二体目の登場
  private callWallEntrance(): void {
    this.entranceCalled = true;
    this.entranceAge = -WallEntranceBeatSeconds;
    this.log(`[WallEntrance] call ${this.wallEntrant?.name ?? 'none'}`);
  }

  private clearWallEntrance(): void {
    this.entranceCalled = false;
    this.entranceAge = 0;
  }

  // ------------------------------------------------------------------ 二人がかり（Y 字）
  /**
   * 壁押さえつけ中に二体目が横へ入り、二人がかり（Y 字）になる。拘束役から、最初の膝蹴りのタイミングで呼ばれる。
   * 二体目が見つからなければ false（呼び出し側は従来の膝蹴りを続ける）。
   */
  tryBeginWallSplit(captor: B): boolean {
    const g = this.grapple, s = this.s;
    if (!g.isWallPin || s.stage !== WallStage.Held || s.splitStarted || g.isHandingOff) return false;
    if (g.captor !== captor || this.stats.isDown || this.stats.isDead) return false;

    // 壁拘束の開始時に選んでおいた二体目を優先する（すでに横で待っている）。
    let best: B | null = s.assistCandidate;
    if (best && (!best.isActiveAndEnabled || !best.isAlive || best.isHolding || best.isHandOffLocked || best.isPinning)) best = null;

    const pos = g.body.position;
    let bestDistance = best ? best.position.distanceTo(pos) : 5;
    if (!best) {
      for (const enemy of this.env.enemies()) {
        if (!enemy || enemy === captor || !enemy.isActiveAndEnabled || !enemy.isAlive || enemy.isRising || enemy.isHolding ||
          enemy.isHandOffLocked || enemy.isPinning || (enemy.moveSpeed ?? 1) <= 0) continue;
        const distance = enemy.position.distanceTo(pos);
        if (distance >= bestDistance) continue;
        bestDistance = distance;
        best = enemy;
      }
    }
    if (!best) return false;

    s.assistCandidate = best;
    s.assist = best;
    s.splitStarted = true;
    s.splitReady = !!best.wallAssistReady;
    s.splitHits = 0;
    s.splitAssistAge = 0;
    s.resetSplitWeight();
    s.splitPunchAge = -1;
    // 二人がかりの間は拘束時間を延ばす（膝 5 発ぶんの時間を使うため）。
    s.limitRemaining = Math.max(s.limitRemaining, 4.6);
    // WallPause の 10 入力のままにしない。HUD と実効値を一致させる。
    g.resetResistance(C.WallSplitEscapeInputs);
    if (!best.isWallAssisting) best.beginWallAssist?.(g);
    this.splitRoutine = this.coroutines.start(this.wallSplitRoutine());
    this.log(`[WallSplit] begin captor=${captor.name ?? ''} assist=${best.name ?? ''} dist=${bestDistance.toFixed(2)} ready=${s.splitReady} need=${C.WallSplitEscapeInputs.toFixed(0)}`);
    return true;
  }

  private *wallSplitRoutine(): Routine {
    const g = this.grapple, s = this.s;
    // アシストが横へ着くまで待つ（来なければ通常の膝蹴りへ戻す）。二人は彼女の正面側まで回り込むので、横に並ぶより距離がある（実測 1.7〜2.2m）。
    // 二体目はおもむろに歩いて来るので、待ちは長めに取る（呼んでから約 3 秒で着く）。
    while (s.splitAssistAge < 3.6 && !s.splitReady && s.assist && s.assist.isAlive && s.assist.isActiveAndEnabled) {
      s.splitAssistAge += this.dt;
      if (s.assist.wallAssistReady) { s.splitReady = true; break; }
      yield;
    }
    if (!s.splitReady) {
      // 膝はこの前に済んでいるので、膝へは戻らない。二人がかりを飛ばして次へ進む。
      this.log('[WallSplit] assist could not arrive - skip');
      this.endWallSplit();
      return;
    }

    // 手首を Y 字へ広げ、二人の持ち方へ移る（姿勢側は WallSplitWeight を見る）。
    while (s.splitWeight < 0.99 && s.isSplitActive && !this.stats.isDown) yield;
    if (!s.isSplitActive || this.stats.isDown) { this.endWallSplit(); return; }

    for (let i = 0; i < C.WallSplitPunchCount; i++) {
      if (!s.isSplitActive || !s.assist || this.stats.isDown) { this.endWallSplit(); return; }

      // アシストから始めて交互に打つ。6 発目（締め）も膝ではなく腹パン。カメラは既定でアシスト側にあるので、カメラから遠い拘束役が締めを打つと腹が見える。
      const puncher = i % 2 === 0 ? s.assist : g.captor;
      s.splitPuncher = puncher;
      // 拘束役は右で彼女の左腕を持つので空き手は左。アシストは左で右腕を持つので空き手は右。
      s.splitPunchLeft = puncher === g.captor;

      // 二人がかりは全発が拳。前の段階の脚打ちフラグが残らないように落とす。
      s.splitFinisher = false;
      s.splitPunchAge = 0;

      // 段階（序盤→中盤→締め）ごとに振りかぶり・間隔・重さが変わる。
      const windup = C.wallSplitHitWindup(i);
      const interval = C.wallSplitHitInterval(i);
      s.splitWindup = windup;

      let t = 0;
      while (t < windup) {
        if (!s.isSplitActive) { this.endWallSplit(); return; }
        t += this.dt;
        s.splitPunchAge = t;
        yield;
      }

      puncher?.doWallSplitPunch?.(C.wallSplitHitScale(i));

      // 壁に両腕を固定されたまま、腹で折れる被弾姿勢を重ねる。疲労（打った数）を渡すと、後半ほど戻りが遅く、折れが深くなる。
      const fatigue = s.splitHits / C.WallSplitPunchCount;
      this.env.animator?.playHeldBellyPunch(interval, fatigue, C.wallSplitHitImpact(i));
      if (C.isWallSplitFinisher(i)) this.env.feel?.onWallSplitFinisher?.();
      s.splitHits++;

      // 戻り（段階ごとの間隔）
      while (t < interval) {
        if (!s.isSplitActive) { this.endWallSplit(); return; }
        t += this.dt;
        s.splitPunchAge = t;
        yield;
      }
      s.splitPunchAge = -1;
    }

    // 6 発を打ち終えた。Y 字（二人で腕を持つ形）は次の猶予のあいだも続けるので、まだ解かない。解くのは 3 人がかりが終わったあと。
    s.splitPuncher = null;
    s.splitPunchAge = -1;
    s.splitPunchesDone = true;
  }

  /**
   * 二人がかりを終える。アシストには退避を指示する。
   * ただし段階進行が続いていて、まだ二人がかりが始まっていないときは、待機中の候補をそのまま残す。
   * 最終膝（EnemyBrain.doPinKnee）は「膝が終わった」の意味でこれを呼ぶので、ここで候補を捨てると
   * 直後の呼び出し（CallWallEntrance）が空振りし、猶予の間に別の敵が選び直されて到着が 5 秒遅れる
   * （実測: 最終膝 f616 で破棄 → f620 call none → f711 に 2.80m の別敵を再選 → f920 到着）。
   */
  endWallSplit(): void {
    this.splitRoutine = null;
    const s = this.s;
    const assist = s.assist, candidate = s.assistCandidate, third = s.third;
    const splitBegan = s.splitStarted || assist !== null;
    if (!splitBegan && s.wallSequenceActive && this.grapple.isWallPin) {
      // 二人がかりはまだ。候補は横で待たせたまま、続く CallWallEntrance で一緒に歩き出させる。
      third?.releaseWallAssist?.();
      if (this.grapple.isWallPin) this.grapple.restoreNormalResistance();
      return;
    }

    this.clearWallEntrance();
    s.clearSplit();
    third?.releaseWallAssist?.();
    assist?.releaseWallAssist?.();
    if (candidate && candidate !== assist) candidate.releaseWallAssist?.();

    // もがき必要数を通常へ戻す（腕の負傷の扱いは BeginHold と同じ）。
    if (this.grapple.isWallPin) this.grapple.restoreNormalResistance();
  }

  // ------------------------------------------------------------------ 壁拘束の段階進行
  // 壁拘束 → 膝蹴り（拘束役 1 人） → 猶予 → 二人がかりの腹パン → 猶予 → 3 人がかり → 解放（投げ捨て）。猶予では連打で抜けられる。

  /** 拘束役の膝蹴りが全部終わった。拘束役の敵から呼ばれる。 */
  onWallKneesFinished(): void { this.kneesDone = true; }

  /** 壁拘束の進行を続けられる状態か（拘束が解けた・倒れた・引き渡し中は止める）。 */
  private get wallSequenceAlive(): boolean {
    const g = this.grapple;
    return g.isGrappled && g.isWallPin && this.s.stage === WallStage.Held && g.captor !== null &&
      !this.stats.isDown && !this.stats.isDead && !g.isHandingOff;
  }

  private startWallSequence(): void {
    // 前回のコルーチンと進行フラグだけを止める。finishWallSequence を呼ぶと待機中の候補まで解放され、二人がかりが消えてしまう。
    this.coroutines.stop(this.seqRoutine);
    this.seqRoutine = null;
    this.s.wallSequenceActive = false;
    this.s.wallPauseActive = false;

    this.kneesDone = false;
    this.clearWallEntrance();
    this.s.wallSequenceActive = true;
    this.s.wallPauseActive = false;
    this.seqRoutine = this.coroutines.start(this.wallSequenceRoutine());
  }

  private stopWallSequence(): void {
    this.coroutines.stop(this.seqRoutine);
    this.seqRoutine = null;
    this.finishWallSequence();
  }

  /** 段階進行の後始末。正常終了・途中で抜けたのどちらでも通るので、何度呼んでも安全。WallSequenceActive を落とさないと時間切れの解放が止まったままになる。 */
  private finishWallSequence(): void {
    this.coroutines.stop(this.splitRoutine);
    this.splitRoutine = null;

    this.seqRoutine = null;
    this.s.wallSequenceActive = false;
    this.s.wallPauseActive = false;
    this.clearWallEntrance();

    // 二人がかりの最中にダウン・死亡・引き渡しで抜けた場合、EndWallGang だけではアシストが壁アシスト状態で残る。
    if (this.s.assist || this.s.assistCandidate || this.s.isSplitActive) this.endWallSplit();
    if (this.s.gangActive || this.s.third) this.endWallGang();
  }

  private *wallSequenceRoutine(): Routine {
    // 途中で抜けたときも後始末を必ず通す（try/finally）。
    try {
      yield* this.wallSequenceSteps();
    } finally {
      this.finishWallSequence();
    }
  }

  private *wallSequenceSteps(): Routine {
    const s = this.s;
    // 1〜2. 猶予（連打で逃げる）→ 膝蹴り。膝は拘束役の既存の処理が入れる。終わるまで待つ。
    // 膝は通知（OnWallKneesFinished）を待つが、通知が飛ばなくても膝の発数で進められるようにする。
    // タイムアウトはあくまで保険。短くしすぎると 5 発目より先へ進んで Unity の順序を壊す。
    // 膝の通知（OnWallKneesFinished）を待つが、通知が飛ばなくても膝の発数で進められるようにする。
    // タイムアウトはあくまで保険。短くしすぎると 5 発目より先へ進んで Unity の順序を壊す。
    const timeout = C.FrontGrappleEscapeSeconds + C.PinKneeCount * C.PinKneeInterval + 4;
    let waited = 0;
    while (this.wallSequenceAlive && !this.kneesDone && this.grapple.kneeCount < C.PinKneeCount && waited < timeout) {
      waited += this.dt;
      yield;
    }
    if (!this.wallSequenceAlive) return;
    // Unity と同じ順番: 膝 → 呼び出し → 猶予 → 二人がかり。膝のあとに呼ぶので、
    // 二体目が歩いて来る間（1.5 秒）が猶予になり、その間に連打で抜けられる。
    if (!this.entranceCalled) this.callWallEntrance();
    // 3. 拘束が続く（二体目が歩いて来る間）。
    yield* this.wallPause(C.WallPauseInputsAfterKnees, WallPauseAfterKneesSeconds);
    if (!this.wallSequenceAlive) return;

    // 4〜6. 二人がかりの腹パン → 拘束が続く → 3 人目が参戦。二体目が来なければ飛ばす。
    if (this.tryBeginWallSplit(this.grapple.captor!)) {
      while (s.splitStarted && !s.splitPunchesDone && this.wallSequenceAlive) yield;
      if (!this.wallSequenceAlive) return;

      // 二体目が来られなかったときは SplitStarted が落ちている（次へ進まず解放する）。
      if (s.splitStarted) {
        // 猶予のあいだに 3 人目を選び、待ち位置へ向かわせる（到着が間に合うように）。
        this.prepareWallThird();
        yield* this.wallPause(C.WallPauseInputsAfterSplit);
        if (!this.wallSequenceAlive) return;

        yield* this.wallGang();
        if (!this.wallSequenceAlive) return;
      }
      this.endWallSplit();
    }

    // 7. 解放（投げ捨て）。
    this.beginWallToss();
  }

  /** 3 人目に選ぶ敵（拘束役・アシスト以外で、いちばん近い敵）。 */
  private pickWallThird(): B | null {
    let best: B | null = null;
    // 画面内の敵なら歩いて来られる距離（歩きで約 4 秒）。
    let bestDistance = 10;
    const pos = this.grapple.body.position;
    for (const enemy of this.env.enemies()) {
      if (!enemy || enemy === this.grapple.captor || enemy === this.s.assist) continue;
      if (!enemy.isActiveAndEnabled || !enemy.isAlive || enemy.isRising || enemy.isHolding || enemy.isPinning ||
        enemy.isWallAssisting || enemy.isHandOffLocked || (enemy.moveSpeed ?? 1) <= 0) {
        this.log(`[WallGang] skip ${enemy.name ?? ''}: not available`);
        continue;
      }
      const distance = enemy.position.distanceTo(pos);
      if (distance >= bestDistance) { this.log(`[WallGang] skip ${enemy.name ?? ''}: too far ${distance.toFixed(1)}m`); continue; }
      bestDistance = distance;
      best = enemy;
    }
    return best;
  }

  /** 3 人目を選び、待ち位置へ向かわせる。居なければ何もしない（3 人がかりは飛ばされる）。 */
  private prepareWallThird(): void {
    const third = this.pickWallThird();
    if (!third) return;
    this.s.third = third;
    third.beginWallAssist?.(this.grapple);
    this.log(`[WallGang] third ${third.name ?? ''} heading to wait spot`);
  }

  /**
   * 3 人がかり（最後の段階）。画面左のアシストは片手首を持ち続け、拘束役は手を離す（彼女のその腕はだらんと下がる）。
   * 拘束役と 3 人目が入れ替わり立ち代わりで殴る蹴る。アシストは合間に、空いた手で腹パンを入れる。3 人目がいなければ飛ばす。
   */
  private *wallGang(): Routine {
    const s = this.s;
    const third = s.third;
    if (!third || !third.isAlive || !third.isActiveAndEnabled) { this.log('[WallGang] no third enemy - skip'); return; }

    s.gangTotal = C.WallGangStrikes;
    s.gangHits = 0;
    s.gangStriker = third;
    s.gangActive = true;

    // 彼女はグロッキーで、抵抗できない（連打は受け付けない）。ここへ来る前の猶予が最後の脱出の機会。
    // 制限時間は止めない。0 になっても、進行中は WallSequenceActive が時間切れの解放を止める。
    s.suppressRemaining = 999;
    this.log(`[WallGang] begin third=${third.name ?? ''}`);

    // 3 人目が持ち場へ着くまで待つ（来なければ飛ばす）。
    let arrive = 0;
    while (this.wallSequenceAlive && !third.wallAssistReady && arrive < 4) { arrive += this.dt; yield; }
    if (!this.wallSequenceAlive || !third.wallAssistReady) { this.endWallGang(); return; }

    // アシストと拘束役は腹パン・顔パン・膝を混ぜる。遠くに立つ 3 人目は蹴りだけ（拳は届かない）。
    // 1 巡 = アシスト・拘束役・3 人目。巡によってはアシストと拘束役が「同時に」入る（棒立ちの順番待ちに見えないように）。
    const K = WallStrikeKind;
    const assistKinds = [K.Belly, K.Face, K.Belly, K.Knee, K.Face];
    const captorKinds = [K.Face, K.Belly, K.Face, K.Belly, K.Knee];
    const thirdKinds = [K.Kick, K.Kick, K.Kick, K.Kick, K.Kick];
    // 2 巡目と 3 巡目で、アシストと拘束役が腹と顔へ同時に入る。
    const simultaneous = [false, true, true, false, false];

    const assist = s.assist;
    const holder = this.grapple.captor;
    const cycles = Math.min(simultaneous.length, assistKinds.length, captorKinds.length, thirdKinds.length);

    for (let cycle = 0; cycle < cycles && this.wallSequenceAlive; cycle++) {
      const baseIndex = cycle * 3;

      if (simultaneous[cycle] && assist && holder) {
        // 2 人同時。片方を別のコルーチンで走らせたまま、もう片方を待つ。
        s.gangStriker = assist;
        const other = this.coroutines.start(this.wallGangStrike(holder, captorKinds[cycle], false, baseIndex + 1));
        yield* this.wallGangStrike(assist, assistKinds[cycle], false, baseIndex);

        // 枠が空くまで待ってから次へ（打撃が重なり続けないように）。
        while (this.coroutines.isRunning(other) && this.wallSequenceAlive && s.strikeOf(holder)) yield;
      } else {
        s.gangStriker = assist;
        yield* this.wallGangStrike(assist, assistKinds[cycle], false, baseIndex);
        if (!this.wallSequenceAlive) break;

        s.gangStriker = holder;
        yield* this.wallGangStrike(holder, captorKinds[cycle], false, baseIndex + 1);
      }

      if (!this.wallSequenceAlive) break;

      s.gangStriker = third;
      yield* this.wallGangStrike(third, thirdKinds[cycle], cycle === cycles - 1, baseIndex + 2);
    }

    this.endWallGang();
  }

  /** 3 人がかりの 1 発。振りかぶり → 当たる → 間隔。 */
  private *wallGangStrike(puncher: B | null, kind: WallStrikeKind, finisher: boolean, index: number): Routine {
    if (!puncher) return;
    const s = this.s;

    // 膝と蹴りは同じ枠（溜め → 突き上げ）で動く。
    const legStrike = kind === WallStrikeKind.Knee || kind === WallStrikeKind.Kick;

    // 段階（序盤→中盤→締め）で振りかぶりと間隔が伸びる。序盤は詰めて畳みかけ、締めは溜めてから重く入れる。
    const windup = legStrike ? C.wallGangLegWindup(index) : C.wallGangWindup(index);
    const interval = legStrike ? C.wallGangLegInterval(index) : C.wallGangInterval(index);
    let scale: number;
    switch (kind) {
      case WallStrikeKind.Knee: scale = finisher ? C.WallGangFinisherScale : C.WallGangKneeScale; break;
      case WallStrikeKind.Kick: scale = finisher ? C.WallGangFinisherScale : C.WallGangKickScale; break;
      case WallStrikeKind.Face: scale = C.WallGangFaceScale; break;
      default: scale = C.WallGangBellyScale;
    }
    // 同時に打てるのは 2 人まで。空きが無ければ少しだけ待つ（他の打撃の枠は奪わない）。
    let strike: SplitStrike<B> | null = null;
    let slotWait = 0;
    while (!strike && this.wallSequenceAlive && slotWait < StrikeSlotWaitSeconds) {
      strike = s.claimStrike(puncher);
      if (!strike) { slotWait += this.dt; yield; }
    }
    if (!strike) { this.log(`[WallGang] no free strike slot - skip ${puncher.name ?? ''}`); return; }

    // 膝と蹴りは Finisher、蹴りは Kick、顔パンは Face を立てる（姿勢側がこの枠を見る）。
    strike.left = puncher === this.grapple.captor;
    strike.finisher = legStrike;
    strike.kick = kind === WallStrikeKind.Kick;
    strike.face = kind === WallStrikeKind.Face;
    strike.windup = windup;

    // 途中で抜けても枠を残さない（残すと次の打撃が「打ちっぱなし」になる）。
    try {
      let t = 0;
      while (t < windup) {
        if (!this.wallSequenceAlive) return;
        t += this.dt;
        strike.age = t;
        yield;
      }

      puncher.doWallSplitPunch?.(scale, kind === WallStrikeKind.Face ? PunchZone.Face : PunchZone.Body);

      // 1 発ごとに画面が応える（揺れ・ヒットストップ・フラッシュ）。段階が進むほど大きく応える（序盤は軽く、締めへ向けて重く）。
      const stageImpact = C.wallGangImpactScale(index);
      if (!finisher) {
        this.env.feel?.onWallGangHit?.((kind === WallStrikeKind.Belly ? 0.55 : kind === WallStrikeKind.Face ? 0.75 : 1.0) * stageImpact);
      }

      const anim = this.env.animator;
      const progress = s.gangTotal > 0 ? s.gangHits / s.gangTotal : 0;
      if (kind === WallStrikeKind.Face) {
        const push = this.grapple.body.position.clone().sub(puncher.position);
        push.y = 0;
        anim?.playHeldFacePunch(0.45, push, 1);
      } else {
        // 重さ: 腹パンでも深く折れる（実測: 0.9 だと「当たっている感」が無かった）。段階倍率を掛けるが、1.0 を下回らせない。
        let impact = (legStrike ? (finisher ? 1.7 : 1.6) : 1.15) * stageImpact;
        impact = Math.max(1.0, impact);
        anim?.playHeldBellyPunch(interval, Mathf.clamp01(0.5 + 0.5 * progress), impact);
        if (legStrike && finisher) this.env.feel?.onWallSplitFinisher?.();
      }
      s.gangHits++;

      while (t < interval) {
        if (!this.wallSequenceAlive) return;
        t += this.dt;
        strike.age = t;
        yield;
      }
    } finally {
      strike.reset();
    }
  }

  /** 3 人がかりを終える。3 人目を持ち場から離し、拘束役の手を戻す。 */
  private endWallGang(): void {
    const s = this.s;
    const third = s.third;
    s.clearStrikes();
    s.gangActive = false;
    s.gangStriker = null;
    s.suppressRemaining = 0;
    third?.releaseWallAssist?.();
    s.third = null;
  }

  /** 段階の間の猶予。脱出に必要な連打数を入れ直し、残り秒を数える。 */
  private *wallPause(inputs: number, seconds: number = C.WallPauseSeconds): Routine {
    const s = this.s;
    this.grapple.resetResistance(inputs);
    s.limitRemaining = seconds;
    s.wallPauseActive = true;
    this.log(`[WallSequence] pause ${seconds.toFixed(1)}s need=${inputs}`);

    while (this.wallSequenceAlive && s.limitRemaining > 0) yield;

    s.wallPauseActive = false;
  }
}
