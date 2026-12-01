// PlayerGrapple.cs / .Hold.cs / .Escape.cs / .Release.cs / .BearHug.cs の移植。掴まれた状態（仕様書 §4.3 の抵抗システム）。
// 数値の本体は RyonaCore の GrappleResistance が持っていて、ここは「入力を受け取る・時間切れで解放する・演出に知らせる」だけを担当する。
// 掴まれたら連打で必要回数ぶんもがくと振りほどける。後ろ拘束（Back）は時間切れで解けない。
// 未移植（別の段で足す）: 引き渡し（HandOff）、壁の段階進行（Wall。いまは WallSequence が持つ）、二体目の登場・3 人がかり。
// Unity の MonoBehaviour への依存（敵・手首ロック・音・モーター）は hooks / 注入されたインターフェースへ寄せた。
import * as THREE from 'three';
import { BodyPart, CombatConstants as C, GrappleKind, GrappleResistance, ResistanceMath } from '../core';
import { GrappleSession, SessionBrain, WallStage } from './grappleSession';
import { Mathf } from '../unity/math';
import { PlayerStats } from './playerStats';
import { Signal } from './signal';

/** 拘束している敵。Unity の EnemyBrain のうち、ここが触る部分。 */
export interface GrappleCaptor extends SessionBrain {
  readonly name?: string;
  /** 位置（Unity 空間）。 */
  readonly position: THREE.Vector3;
  /** 向き（Unity 空間）。 */
  readonly forward: THREE.Vector3;
  /** 振りほどかれてよろける。 */
  forceStagger(seconds: number): void;
  /** 引き渡しの受け止めを終える。 */
  endCatch?(): void;
  /** 拘束が解けた直後に、追撃しないよう待たせる。 */
  holdFire?(seconds: number): void;

  // --- 引き渡し（HandOff）で触る部分。引き渡しを使わない呼び出しでは省略してよい ---
  /** よろけている最中か（Phase == Stagger）。 */
  readonly isStaggering?: boolean;
  /** 相手を突き飛ばす姿勢の最中か。 */
  readonly isPushing?: boolean;
  /** 正面から押さえつけている最中か。 */
  readonly isPinning?: boolean;
  /** 引き渡しのために動きを固められているか。 */
  readonly isHandOffLocked?: boolean;
  /** 歩く速さ（状態の倍率込み。m/s）。 */
  readonly moveSpeed?: number;
  lockForHandOff?(seconds: number): void;
  releaseHandOffLock?(): void;
  pushAway?(): void;
  endPush?(): void;
  beginCatch?(seconds: number): void;
  /** 受け手が拘束を引き継ぐ。 */
  takeOverHold?(seconds: number): void;
  /** 置く（水平の向きは yaw、Unity 空間）。 */
  place?(position: THREE.Vector3, yaw?: number): void;
  /** 向きだけ（yaw）。 */
  readonly yaw?: number;
  /** 受け止められる側が受ける衝撃（0..1）。姿勢が膝を折る量に使う。 */
  readonly isCatching?: boolean;
  readonly catchImpact?: number;
}

/** 突き飛ばしの接触待ち（EnemyBrain.PushContactSeconds）。送り手が両手を背に付けるまで、その場で踏ん張る。 */
export const PushContactSeconds = 0.13;
/** 突き飛ばされたあとの着地の割合。 */
export const ShoveLandingFraction = 0.8;

/** 彼女の体（位置と向き）。掴まれた瞬間の引き寄せで動かす。 */
export interface GrappleBody {
  position: THREE.Vector3;
  /** この向き（水平）を向かせる。 */
  faceTowards(direction: THREE.Vector3): void;
  /** 今の向き（引き寄せのブレンドで元へ戻すのに控える）。 */
  yaw: number;
}

export enum HugStage { Rest, Pull, Contact, Release }

/** 外へ出す効果（音・手首ロック・壁・敵の列挙）。省略すると何もしない。 */
export interface GrappleHooks {
  playSfx?(id: 'impact' | 'guard', volume: number): void;
  log?(message: string): void;
  /** 手首ロックの罰（掴まれたとき）。ロックされていれば外し、必要入力数に掛ける倍率を返す。null なら掴みを拒む（猶予中）。 */
  wristPenalty?(): { escapeNeedScale: number } | 'none' | 'refuse';
  /** 壁押さえつけを終える（壁の外し・二体目を離す・戻りの開始）。 */
  endWallPin?(): void;
  endWallSplit?(): void;
  /** 壁からレーンへの戻りを打ち切る（引き渡しで、掴まれたまま別の移動が始まるとき）。 */
  clearWallExit?(): void;
  /** 壁の段階が Held のまま時間切れ → 投げ捨てへ。 */
  beginWallToss?(): void;
  /** 壁の見た目の毎フレーム（二体目の登場・掴みの経過・手の伸び）。 */
  tickWallVisual?(dt: number): void;
  /** 壁の移動中・投げ捨て中の毎フレームの進行。 */
  tickWallToss?(dt: number): void;
  tickWallTransition?(dt: number): void;
  /** 拘束を解いた直後に追撃を止める対象（彼女の周り 6m）。 */
  nearbyEnemies?(): GrappleCaptor[];
}

/** 掴みの調整値（RyonaConfig.Grapple）。 */
export interface GrappleSettings {
  AnkleStandoff: number;
  AnkleLimitSeconds: number;
  AnkleMashInputs: number;
}

const GrabContactSeconds = 0.18;
/** 手首の輪を掴んで引き寄せる時間（秒）。 */
export const WristPullSeconds = 0.42;
export const ThrowExitSeconds = 0.34;
/** 壁からレーンへ戻る通常の秒（投げ捨ては ThrowExitSeconds）。 */
export const WallExitSeconds = 0.25;
/** 壁へ貼り付いた手首が立ち上がるまでの秒。 */
export const WallAdhereSeconds = 0.40;
const KneeHoldSeconds = 0.18;
/** 密着 → 少し離れる → 密着 の周期。 */
const HugPullSeconds = 0.12;
const HugContactSeconds = 0.10;
const HugReleaseSeconds = 0.30;
/** 密着しているときの距離の詰め（m）。胸が触れる距離まで寄せる。 */
const HugTightInset = 0.16;
/** まだ一度も拘束が解けていないことを表す時刻。 */
export const NeverReleased = -999;

export class PlayerGrapple<B extends GrappleCaptor = GrappleCaptor> {
  /** この拘束の状態（誰が・どの種類で・どの段階か）。カメラ・ポーズ・HUD はここだけを見ればよい。 */
  readonly session = new GrappleSession<B>();

  readonly started = new Signal<GrappleKind>();
  readonly escaped = new Signal();
  readonly failed = new Signal();
  readonly released = new Signal();
  /** 羽交い締め中の彼女を、別の敵が正面から引き込んだ（投げの着地）。 */
  readonly heldThrowLanded = new Signal<B>();
  notifyHeldThrowLanded(attacker: B): void { this.heldThrowLanded.emit(attacker); }

  hooks: GrappleHooks = {};
  now = 0;

  private resistance: GrappleResistance | null = null;
  private hugStage = HugStage.Rest;
  private hugTime = 0;
  private hugPhase = 0;
  private kneeHold = 0;
  private frontEffortHold = 0;
  private grabContactRemaining = 0;
  private grabContactTotal = GrabContactSeconds;
  private grabContactFrom = new THREE.Vector3();
  private grabContactYaw = 0;

  // --- 引き渡し（HandOff）。Unity ではコルーチンだったものを、毎フレーム進める状態にした ---
  private shoveSender: B | null = null;
  private shoveCompleted = false;
  private shove: ShoveState<B> | null = null;
  private pinReceiver: B | null = null;
  private pinReceiverGrip = 0;
  private pinReceiverElapsed = 0;
  private pinReceiverGripTime = 0;
  /** 突き飛ばされた向き（水平、Unity 空間）。姿勢の傾きに使う。 */
  pushDirection = new THREE.Vector3();
  recoveryStep = 0;
  recoveryTravel = 0;
  recoveryLift = 0;
  recoveryPoseWeight = 0;
  handOffTurn = 0;
  recoveryDistance = 0;

  /** 二体目が近づいて腕を掴むまでの見た目（0..1）。壁の進行が書く。 */
  wallAssistGrip = 0;
  isGrappled = false;
  isHandingOff = false;
  /** 最後に拘束が解けた時刻。解除の直後は、もがきの連打がそのまま攻撃として出てしまうので、攻撃入力を少し止めるのに使う。 */
  releasedAt = NeverReleased;
  /** 引き起こしから直接入った拘束か。入った直後は腕を下ろしたままにする。 */
  haulHandoff = false;
  haulHandoffSource = false;
  requiredInputs = 0;

  /** もがいた瞬間の 0..1。見た目の震えに使う。 */
  strugglePulse = 0;
  /** 押さえつけ中に入る膝蹴りの 0..1。1 から 0 へ減衰する。 */
  kneePulse = 0;
  kneeCount = 0;
  /** ベアハッグの密着度 0..1。 */
  squeezePulse = 0;
  /** 引き寄せられている勢い 0..1（中盤で最大、密着で 0）。 */
  pullPulse = 0;
  /** 抱え上げられている度合い 0..1。 */
  liftPulse = 0;
  /** 突き飛ばされた瞬間の 0..1。 */
  pushPulse = 0;
  frontEscapeEffort = 0;
  /** 壁押さえつけの見た目 0..1。姿勢のブレンドに使う。 */
  wallPinWeight = 0;
  /** 両手首を壁面へ貼り付けた見た目 0..1。Held に入ってから WallAdhereSeconds かけて立ち上がる。 */
  wallAdhereWeight = 0;

  constructor(readonly stats: PlayerStats<B>, readonly body: GrappleBody, readonly settings: GrappleSettings) {
    // 足取りの入力回数は RyonaCore から RyonaConfig が見えないので、ここで写す。
    ResistanceMath.ankleMashInputs = settings.AnkleMashInputs;
  }

  // ------------------------------------------------------------------ 読み取り
  get captor(): B | null { return this.session.captor; }
  get kind(): GrappleKind { return this.session.kind; }
  get isWallPin(): boolean { return this.session.isWall; }
  get progress(): number { return this.resistance ? this.resistance.progress : 0; }
  get inputCount(): number { return this.resistance ? this.resistance.inputCount : 0; }
  get heldSeconds(): number { return this.session.heldSeconds; }
  /** 時間切れで解ける拘束か。後ろ拘束（Back）だけが false。 */
  get hasTimeLimit(): boolean { return this.kind !== GrappleKind.Back; }
  /** 掴まれている残り時間。後ろ拘束は時間切れが無いので 0。 */
  get remaining(): number { return this.hasTimeLimit ? Math.max(0, this.session.limitRemaining) : 0; }
  get suppressRemaining(): number { return Math.max(0, this.session.suppressRemaining); }

  get frontEscapeRemaining(): number {
    return this.isGrappled && !this.isHandingOff && this.hasTimeLimit && this.kind !== GrappleKind.AnkleGrab
      ? Math.max(0, C.FrontGrappleEscapeSeconds - this.session.heldSeconds) : 0;
  }
  get frontEscapePoseWeight(): number {
    return Mathf.smoothStep(0, 1, Math.min(this.session.heldSeconds / 0.18, this.frontEscapeRemaining / 0.20));
  }

  /** 腹パン演出などで、もがき入力を一時的に止めているか。 */
  get isStruggleSuppressed(): boolean {
    const s = this.session;
    return this.isHandingOff || s.suppressRemaining > 0 || s.isWallToss ||
      (s.isWallTransition && s.stage >= WallStage.Throw && s.stage <= WallStage.Lean);
  }

  /** 膝蹴りと膝蹴りの合間に、押さえ役が彼女の両肩を引き起こして腹を晒させる度合い（0..1）。 */
  get kneeResetLift(): number {
    return this.isGrappled && this.kind === GrappleKind.Pin && !this.isWallPin && this.kneeCount > 0 && this.kneeCount < C.PinKneeCount
      ? Mathf.smoothStep(0, 1, Mathf.inverseLerp(0.45, 0.08, this.kneePulse)) : 0;
  }
  /** 5 発の膝蹴りを食らい切ったあとの脱力・膝崩れ度合い（0..1）。 */
  get kneeExhaustion(): number {
    return this.isGrappled && this.kind === GrappleKind.Pin && !this.isWallPin && this.kneeCount >= C.PinKneeCount
      ? Mathf.smoothStep(0, 1, Mathf.inverseLerp(0.55, 0.10, this.kneePulse)) : 0;
  }

  /** いま「密着して締め付けている」瞬間か（ダメージはこの瞬間に入れる）。 */
  get isBearHugContact(): boolean { return this.isGrappled && this.kind === GrappleKind.BearHug && this.hugStage === HugStage.Contact; }
  get hugStageNow(): HugStage { return this.hugStage; }
  get grabContactWeight(): number { return Mathf.smoothStep(0, 1, this.grabContactRemaining / Math.max(0.01, this.grabContactTotal)); }
  /** いま手首の輪を掴まれて引き寄せられている最中か。 */
  get isBeingPulled(): boolean { return this.grabContactRemaining > 0 && this.grabContactTotal > GrabContactSeconds; }

  /** 拘束の制限時間。足取りは RyonaConfig.Grapple の値を使う。 */
  holdDuration(kind: GrappleKind): number {
    switch (kind) {
      case GrappleKind.Back: return Number.POSITIVE_INFINITY;
      case GrappleKind.BearHug: return C.BearHugLimitSeconds;
      case GrappleKind.AnkleGrab: return this.settings.AnkleLimitSeconds;
      default: return C.GrappleLimitSeconds;
    }
  }

  // ------------------------------------------------------------------ 掴まれる
  /** 掴まれる。外部（敵の掴み攻撃）から呼ぶ。 */
  begin(captor: B, kind: GrappleKind = GrappleKind.Back): boolean { return this.beginHold(captor, kind, false); }
  beginContact(captor: B, kind: GrappleKind): boolean { return this.beginHold(captor, kind, true); }
  /** 手首の輪を掴まれ、離れた位置から相手の前へ引き寄せられる。 */
  beginPull(captor: B, kind: GrappleKind): boolean { return this.beginHold(captor, kind, true, WristPullSeconds); }

  private beginHold(captor: B, kind: GrappleKind, blendContact: boolean, contactSeconds = GrabContactSeconds): boolean {
    // 先にガードを通す。拘束中・死亡中に他敵が触れただけで手首ロックを解除してしまうと、後で本来のペナルティが消える。
    if (this.isGrappled || this.stats.isDead) return false;

    const wrist = this.hooks.wristPenalty?.() ?? 'none';
    if (wrist === 'refuse') return false;

    // haulHandoffSource は呼び出し側（引き起こし）が begin の前に立てる。成否は成功時に確定する。
    this.haulHandoff = false;
    this.session.captor = captor;

    if (blendContact) {
      this.grabContactFrom = this.body.position.clone();
      this.grabContactYaw = this.body.yaw;
      this.grabContactTotal = contactSeconds;
      this.grabContactRemaining = contactSeconds;
    } else {
      this.snapToCaptor(captor, kind);
    }

    // 腕が壊れているほど逃げにくい（仕様書 §4.3）
    const armInjury = this.stats.state.body.get(BodyPart.Arms);
    this.requiredInputs = ResistanceMath.requiredInputs(kind, 1, armInjury);
    if (wrist !== 'none') this.requiredInputs *= wrist.escapeNeedScale;

    this.resistance = new GrappleResistance(kind, this.requiredInputs);
    this.session.kind = kind;
    this.session.limitRemaining = this.holdDuration(kind);
    this.session.heldSeconds = 0;
    this.session.suppressRemaining = 0;
    this.isGrappled = true;
    // 掴まれた瞬間は「解除」ではないので releasedAt は更新しない（更新すると、掴まれた直後の攻撃入力に逆にロックがかかる）。
    this.strugglePulse = 0;
    this.frontEscapeEffort = 0;
    this.frontEffortHold = 0;
    this.kneePulse = 0;
    this.kneeCount = 0;
    if (kind === GrappleKind.BearHug) {
      this.hugStage = HugStage.Rest;
      this.hugTime = 0;
      this.hugPhase = 0;
      this.squeezePulse = 0;
      this.pullPulse = 0;
    }

    // 掴まれている間は移動できない
    this.stats.isMoving = false;
    this.hooks.playSfx?.('impact', 0.9);
    this.hooks.log?.(`[Grapple] begin kind=${GrappleKind[kind]} need=${this.requiredInputs.toFixed(1)} ` +
      `limit=${this.hasTimeLimit ? this.session.limitRemaining.toFixed(2) + 's' : 'none'} arm=${armInjury.toFixed(0)} captor=${captor.name ?? 'none'}`);
    this.started.emit(kind);
    // 引き起こしから入った拘束は、腕を下ろしたままの姿勢にする（Unity の TakeOverHold）。一度だけ使う。
    this.haulHandoff = this.haulHandoffSource;
    this.haulHandoffSource = false;
    return true;
  }

  /** 壁押さえつけで掴まれる（壁の進行が呼ぶ）。立つ位置は壁の前に差し替わる。掴めなければ false。 */
  beginWallHold(captor: B): boolean { return this.beginHold(captor, GrappleKind.Pin, true); }
  /** 接触のブレンドを打ち切る（壁は位置を段階が決める）。 */
  clearGrabContact(): void { this.grabContactRemaining = 0; }
  /** もがきの必要数を入れ直す（段階の間の猶予・二人がかり）。 */
  resetResistance(inputs: number): void {
    this.requiredInputs = inputs;
    this.resistance = new GrappleResistance(this.kind, inputs);
  }
  /** 腕の負傷を反映した、通常の必要入力数へ戻す。 */
  restoreNormalResistance(): void {
    this.requiredInputs = ResistanceMath.requiredInputs(this.kind, 1, this.stats.state.body.get(BodyPart.Arms));
  }

  /** 掴まれる位置（相手から見て、掴み方に応じた距離）。突き飛ばしと瞬間的な寄せの両方で同じ計算を使う。 */
  grabSpot(captor: B, kind: GrappleKind): THREE.Vector3 {
    const pos = this.body.position;
    const dir = pos.clone().sub(captor.position);
    dir.y = 0;
    if (dir.lengthSq() < 1e-4) {
      dir.copy(captor.forward).negate();
      dir.y = 0;
    }
    if (dir.lengthSq() < 1e-4) return pos.clone();
    dir.normalize();

    // 羽交い締めは密着させる。押さえつけは腕を伸ばす余地を残し、ベアハッグは胴を抱えるので少しだけ近い。
    let distance: number;
    switch (kind) {
      case GrappleKind.Back: distance = C.BackGrabStandoff; break;
      case GrappleKind.BearHug: distance = C.BearHugStandoff; break;
      case GrappleKind.AnkleGrab: distance = this.settings.AnkleStandoff; break;
      default: distance = C.GrabStandoff;
    }
    const spot = captor.position.clone().addScaledVector(dir, distance);
    spot.y = pos.y;
    return spot;
  }

  /** 掴まれた瞬間の引き寄せ。相手の体の前に、掴み方に応じた距離まで詰める（これをしないと腕だけ伸びて手が届かない）。 */
  snapToCaptor(captor: B | null, kind: GrappleKind): void {
    if (!captor) return;
    // 壁押さえつけは「捕まえた相手の前」ではなく「壁の前」に立つ（位置は壁の段階進行が決める）。
    if (this.isWallPin) return;

    const spot = this.grabSpot(captor, kind);
    this.body.position = spot;

    // 羽交い締め・頭上拘束は背中を向けたまま掴まれる（向きは変えない）。押さえつけ / ベアハッグは正面から掴まれるので、相手の方を向かせる。
    if (kind !== GrappleKind.Back && kind !== GrappleKind.AnkleGrab) {
      const look = captor.position.clone().sub(spot);
      look.y = 0;
      if (look.lengthSq() > 1e-4) this.body.faceTowards(look.normalize());
    }
  }

  // ------------------------------------------------------------------ もがく・解ける
  /** もがく。入力を待たずに呼べる（テストと自動操作のため）。必要回数に届いたらその場で振りほどく。 */
  struggle(): void {
    if (!this.isGrappled || this.isStruggleSuppressed || !this.resistance) return;
    this.strugglePulse = 1;
    if (this.frontEscapeRemaining > 0) this.frontEffortHold = 0.36;
    if (this.resistance.registerInput()) this.escape();
  }

  /** 指定秒だけ、もがき入力を受け付けない（腹パンで「く」の字になっている間）。拘束そのものは続く。 */
  suppressStruggle(seconds: number): void {
    if (seconds > 0) this.session.suppressRemaining = Math.max(this.session.suppressRemaining, seconds);
  }
  /** もがきの抑制をすぐ解除する（抑制が残ったままだと、5 発のあと数秒間は連打しても抜けられない）。 */
  clearStruggleSuppression(): void { this.session.suppressRemaining = 0; }
  /** 突き飛ばしの見た目を立てる。 */
  pushOff(): void { this.pushPulse = 1; }

  /** 押さえつけ中に膝蹴りの見た目を立てる（押さえる側から呼ぶ）。 */
  kickKnee(): void {
    this.kneeHold = KneeHoldSeconds;
    this.kneePulse = 1;
    this.kneeCount++;
  }

  /** 締め付けを始める（掴んでいる側から呼ぶ）。体を引き寄せ、密着した瞬間に isBearHugContact が true になる。 */
  squeeze(): void {
    if (!this.isGrappled || this.kind !== GrappleKind.BearHug || this.hugStage !== HugStage.Rest) return;
    this.hugStage = HugStage.Pull;
    this.hugTime = 0;
  }

  /** 振りほどけた。 */
  escape(): void {
    this.hooks.endWallPin?.();
    const captor = this.captor;
    const inputs = this.inputCount;
    const spent = this.session.heldSeconds;

    this.clearPinHandOff();
    this.isGrappled = false;

    // 振りほどきも解除のひとつ。連打の最後の 1 発がそのまま攻撃にならないよう時刻を残す（Issue #55）。
    this.releasedAt = this.now;
    this.session.limitRemaining = 0;
    this.session.suppressRemaining = 0;
    this.session.captor = null;
    this.hugStage = HugStage.Rest;
    this.hugTime = 0;
    this.hugPhase = 0;

    this.hooks.playSfx?.('guard', 0.9);
    // 振りほどいた側に反撃の隙を作る（掴んでいた側がよろける）
    captor?.forceStagger(C.GrappleEscapeStun);
    this.hooks.log?.(`[Grapple] escape inputs=${inputs} need=${this.requiredInputs.toFixed(1)} t=${spent.toFixed(2)}s`);
    this.escaped.emit();
  }

  /**
   * 押さえつけ（Pin）の時間切れ。後ろ拘束では呼ばない。壁では投げてから解放する。
   * resolveBellyDown: 拘束中に溜まった腹ダメージをダウンとして消化するか（壁の投げ捨ては自分でダウンを起こすので false）。
   */
  fail(resolveBellyDown = true): void {
    if (this.isWallPin && this.session.stage === WallStage.Held && !this.stats.isDown) {
      this.hooks.endWallSplit?.();
      this.hooks.beginWallToss?.();
      return;
    }

    const captor = this.captor;
    const inputs = this.inputCount;
    const kind = this.kind;
    const ankleTrip = kind === GrappleKind.AnkleGrab;
    this.release();

    // 足取りは、振りほどけなければ前へ転ぶ（うつ伏せ。飛ばさず、足を取られて崩れる）。
    if (ankleTrip) {
      this.stats.forceDown({ seconds: C.DownDuration, reason: 'ankle-trip', attacker: captor ? { position: captor.position } as never : null, forward: true });
    } else if (resolveBellyDown) {
      this.stats.resolveHeldBellyDown();
    }

    // 拘束を解いた直後に、別の敵から即座に追撃されないようにする。
    for (const enemy of this.hooks.nearbyEnemies?.() ?? []) {
      if (enemy === captor || !enemy.isAlive) continue;
      if (enemy.position.distanceTo(this.body.position) > 6) continue;
      enemy.holdFire?.(C.GrappleReleaseGraceSeconds);
    }

    this.hooks.log?.(`[Grapple] release kind=${GrappleKind[kind]} inputs=${inputs} need=${this.requiredInputs.toFixed(1)}`);
    this.failed.emit();
  }

  /** 罰なしで解放する（相手が倒れた・プレイヤーが倒れた・腹パン演出が終わった）。 */
  release(): void {
    this.hooks.endWallSplit?.();
    this.hooks.endWallPin?.();
    const wasGrappled = this.isGrappled;
    this.clearPinHandOff();

    if (this.isHandingOff) {
      this.captor?.endCatch?.();
      this.isHandingOff = false;
      this.endShove();
    }

    this.isGrappled = false;

    // 解除時刻を残す（もがきの連打が攻撃として暴発しないように。Issue #55）。実際に解けたときだけ時刻を進める。
    if (wasGrappled) this.releasedAt = this.now;

    this.haulHandoff = false;
    this.haulHandoffSource = false;
    this.frontEscapeEffort = 0;
    this.frontEffortHold = 0;
    this.grabContactRemaining = 0;
    this.session.limitRemaining = 0;
    this.session.suppressRemaining = 0;
    this.session.captor = null;
    this.hugStage = HugStage.Rest;
    this.hugTime = 0;
    this.hugPhase = 0;
    this.kneeCount = 0;
    this.pullPulse = 0;

    if (wasGrappled) this.released.emit();
  }

  /** プレビュー用のリセット。 */
  resetForMotionPreview(): void {
    this.release();
    this.wallPinWeight = 0;
    this.wallAdhereWeight = 0;
    this.kneePulse = 0;
    this.kneeCount = 0;
    this.squeezePulse = 0;
    this.pullPulse = 0;
    this.liftPulse = 0;
    this.pushPulse = 0;
    this.strugglePulse = 0;
  }

  // ------------------------------------------------------------------ 毎フレーム
  /** 毎フレーム（Unity の Update）。strugglePressed はこのフレームのもがき入力。 */
  update(dt: number, now: number, strugglePressed = false): void {
    this.now = now;
    const s = this.session;

    // 壁押さえつけの見た目は、掴まれていなくても抜けきるまで減衰させる（姿勢だけ先に抜けると、位置が壁際に残って立ち姿で横滑りする）。
    const wallTarget = this.isGrappled && this.isWallPin && s.stage >= WallStage.Slam ? 1 : 0;
    this.wallPinWeight = Mathf.moveTowards(this.wallPinWeight, wallTarget, dt / WallExitSeconds);

    // 両手首を壁面へ貼り付ける見た目。引き上げ（Restrain）が終わってからゆっくり立ち上げる。
    const adhereTarget = this.isWallPin && s.stage === WallStage.Held ? 1 : 0;
    this.wallAdhereWeight = Mathf.moveTowards(this.wallAdhereWeight, adhereTarget, dt / WallAdhereSeconds);

    // 二体がかり（Y 字）の見た目。二人そろってから手首を広げる。
    this.hooks.tickWallVisual?.(dt);
    s.tickSplitWeight(dt);
    s.tickGangWeight(dt);

    if (this.strugglePulse > 0) this.strugglePulse = Math.max(0, this.strugglePulse - dt * 4);

    // 二人目が腕を掴みに来る瞬間だけ、小さく身をゆらす（連打の加算はしない）。
    const grip = this.wallAssistGrip;
    if (grip > 0.12 && grip < 0.99 && this.isGrappled) this.strugglePulse = Math.max(this.strugglePulse, 0.30 * (0.5 + 0.5 * Math.sin(now * 20)));

    // 膝蹴りの見た目は掴まれていなくても抜けきるまで減衰させる（解放された直後に残らない）
    if (this.kneeHold > 0) {
      // 姿勢の補間が追いつくまで形を保つ。すぐ減衰させると腿が上がりきらない。
      this.kneeHold -= dt;
      this.kneePulse = 1;
    } else if (this.kneePulse > 0) {
      this.kneePulse = Math.max(0, this.kneePulse - dt * 4);
    }

    // 引き渡し中は、移動と同じ時計で押された姿勢を進める。
    if (!this.isHandingOff && this.pushPulse > 0) this.pushPulse = Math.max(0, this.pushPulse - dt * 4);

    // ベアハッグ以外では密着度・引き寄せを抜く（演出の取りこぼし防止）。
    if (!this.isGrappled || this.kind !== GrappleKind.BearHug) {
      this.squeezePulse = Mathf.moveTowards(this.squeezePulse, 0, dt * 4);
      this.pullPulse = Mathf.moveTowards(this.pullPulse, 0, dt * 10);
    }

    // 抱え上げ。掴まれてベアハッグの間だけ上がり、解放されると下がる。
    const liftTarget = this.isGrappled && this.kind === GrappleKind.BearHug &&
      (this.frontEscapeRemaining <= 0 || this.hugStage !== HugStage.Rest) ? 1 : 0;
    this.liftPulse = Mathf.moveTowards(this.liftPulse, liftTarget, dt * (liftTarget > this.liftPulse ? 2.5 : 4.5));

    this.tickPinHandOff(dt);

    if (!this.isGrappled) return;

    // 掴んだ相手が倒れた／消えたら、そのまま解放する（罰は与えない）
    const captor = this.captor;
    if (!captor || !captor.isAlive) {
      this.release();
      this.hooks.log?.('[Grapple] 掴んでいた相手が倒れたので解放');
      return;
    }
    if (this.stats.isDead) { this.release(); return; }
    if (this.isHandingOff) { this.tickShove(dt); return; }

    if (s.isWallToss) { this.hooks.tickWallToss?.(dt); return; }
    if (s.isWallTransition) {
      this.hooks.tickWallTransition?.(dt);
      if (!this.isStruggleSuppressed && strugglePressed) this.struggle();
      return;
    }

    // ベアハッグ: 体を引き寄せて密着させ、少し離してからまた締める。
    if (this.grabContactRemaining > 0) {
      this.grabContactRemaining = Math.max(0, this.grabContactRemaining - dt);
      const weight = this.grabContactWeight;
      this.snapToCaptor(captor, this.kind);
      this.body.position = this.body.position.lerp(this.grabContactFrom, weight);
      this.body.yaw = Mathf.lerp(this.body.yaw, this.grabContactYaw, weight);
    } else if (this.kind === GrappleKind.BearHug) {
      this.tickBearHugBody(dt);
    }

    s.heldSeconds += dt;
    this.frontEffortHold = Math.max(0, this.frontEffortHold - dt);
    const pressing = this.frontEffortHold > 0 && this.frontEscapeRemaining > 0;
    this.frontEscapeEffort = Mathf.moveTowards(this.frontEscapeEffort, pressing ? 1 : 0, dt / (pressing ? 0.30 : 0.45));

    // ピンポン中は連打を無効化し、踏みとどまりは演出側が受ける。
    if (s.pinballActive) return;

    // 腹パンで「く」の字になっている間は、もがき入力を受け付けない。拘束は続くので、演出が終わればまた連打できる。
    if (s.suppressRemaining > 0) {
      s.suppressRemaining = Math.max(0, s.suppressRemaining - dt);
      this.strugglePulse = Math.max(0, this.strugglePulse - dt * 6);
      return;
    }

    // 後ろ拘束は時間切れで解けない。
    if (this.hasTimeLimit) {
      s.limitRemaining = Math.max(0, s.limitRemaining - dt);
      // 壁拘束の段階進行が動いている間は、進行が自分で次へ進める（時間切れで投げ捨てにしない）。
      if (s.limitRemaining <= 0 && !s.wallSequenceActive) {
        this.fail();
        return;
      }
    }

    if (strugglePressed) this.struggle();
  }

  /** ベアハッグ中、掴み位置を「密着 → 少し離れる → 密着」と動かす。ダメージは密着した瞬間（isBearHugContact）だけに入れる。 */
  tickBearHugBody(dt: number): void {
    const captor = this.captor;
    if (!captor) return;

    switch (this.hugStage) {
      case HugStage.Pull: {
        this.hugTime += dt;
        const x = Mathf.clamp01(this.hugTime / HugPullSeconds);
        // 最初の 35% はほとんど動かず（相手が体重を預けて粘る）、残りで一気に引き込む。等速で寄せると「滑っている」ように見える。
        this.hugPhase = x < 0.35 ? 0.05 * (x / 0.35) : 0.05 + 0.95 * Mathf.smoothStep(0, 1, (x - 0.35) / 0.65);
        // 引き寄せの勢いは中盤で最大。密着の瞬間には 0 へ戻る。
        this.pullPulse = Math.sin(Math.PI * x);
        if (this.hugTime >= HugPullSeconds) {
          // 引き込みの勢いで少し行き過ぎてから戻る（ぶつかる感じ）。
          this.hugPhase = 1.08;
          this.pullPulse = 0;
          this.hugStage = HugStage.Contact;
          this.hugTime = 0;
        }
        break;
      }
      case HugStage.Contact: // 密着（ここでダメージ）
        this.hugTime += dt;
        this.hugPhase = Mathf.moveTowards(this.hugPhase, 1, dt * 0.8);
        this.pullPulse = Mathf.moveTowards(this.pullPulse, 0, dt * 12);
        if (this.hugTime >= HugContactSeconds) {
          this.hugStage = HugStage.Release;
          this.hugTime = 0;
        }
        break;
      case HugStage.Release: // 少し離す
        this.hugTime += dt;
        this.hugPhase = 1 - Mathf.smoothStep(0, 1, Mathf.clamp01(this.hugTime / HugReleaseSeconds));
        this.pullPulse = Mathf.moveTowards(this.pullPulse, 0, dt * 10);
        if (this.hugTime >= HugReleaseSeconds) {
          this.hugPhase = 0;
          this.hugStage = HugStage.Rest;
          this.hugTime = 0;
        }
        break;
      default: break;
    }

    this.squeezePulse = Mathf.clamp01(this.hugPhase);

    // 掴み位置の基準（BearHugStandoff）から、密着度に応じて前後させる。方向は「相手から見た彼女」の向きを使い、横へは流れないようにする。
    const pos = this.body.position;
    const dir = pos.clone().sub(captor.position);
    dir.y = 0;
    if (dir.lengthSq() < 1e-4) { dir.copy(captor.forward).negate(); dir.y = 0; }
    if (dir.lengthSq() < 1e-4) return;
    dir.normalize();

    const distance = C.BearHugStandoff - HugTightInset * this.hugPhase;
    const spot = captor.position.clone().addScaledVector(dir, distance);
    spot.y = pos.y;
    this.body.position = spot;
  }

  // ------------------------------------------------------------------ 引き渡し（HandOff）
  /** 拘束を別の敵へ引き渡す（たらい回し）。掴まれたまま相手だけが入れ替わる。もがきの進捗と制限時間はやり直し。 */
  handOff(next: B, kind: GrappleKind = GrappleKind.Back, shove = false): void {
    if (!this.isGrappled || this.isHandingOff || !next || !next.isAlive || next === this.captor || this.stats.isDead) return;

    this.hooks.endWallPin?.();

    // 引き渡しは掴まれたままなので、解除時刻（releasedAt）は更新しない（更新すると、たらい回しの途中で攻撃入力にロックがかかる）。
    const previous = this.captor;
    if (shove && (!previous || !previous.isAlive)) return;

    this.session.captor = next;
    this.frontEscapeEffort = 0;
    this.frontEffortHold = 0;
    this.grabContactRemaining = 0;

    if (shove) {
      // 接触待ち・二歩・受け止めの間は両者を固定する。
      const lockSeconds = 1.30;
      this.isHandingOff = true;
      this.shoveSender = previous;
      previous!.lockForHandOff?.(lockSeconds);
      previous!.pushAway?.();
      next.lockForHandOff?.(lockSeconds);
      this.shoveCompleted = false;
      this.beginShove(next, kind);
      return;
    }

    // 押し出しの経路は戻り補間へ任せる。即座に寄せる経路は snapToCaptor が位置を決めるので、戻り補間が残ると置いた位置から壁際へ引き戻される。ここで打ち切る。
    this.hooks.clearWallExit?.();

    this.snapToCaptor(next, kind);
    this.applyHandOffHold(kind);
    this.started.emit(kind);
  }

  private applyHandOffHold(kind: GrappleKind): void {
    this.requiredInputs = ResistanceMath.requiredInputs(kind, 1, this.stats.state.body.get(BodyPart.Arms));
    this.resistance = new GrappleResistance(kind, this.requiredInputs);
    this.session.kind = kind;
    this.session.limitRemaining = this.holdDuration(kind);
    this.session.suppressRemaining = 0;
  }

  get isPreparingPinHandOff(): boolean { return this.pinReceiver !== null; }
  pinHandOffGrip(enemy: B): number { return this.pinReceiver === enemy ? this.pinReceiverGrip : 0; }

  /** 正面の押さえつけから、受け手が後ろから腕を取って羽交い締めへ渡す準備を始める。 */
  tryStartPinHandOff(receiver: B): boolean {
    if (this.pinReceiver || this.isHandingOff || !this.captor) return false;
    this.pinReceiver = receiver;
    this.pinReceiverElapsed = 0;
    this.pinReceiverGrip = 0;
    this.pinReceiverGripTime = 0;
    receiver.lockForHandOff?.(1.2);
    return true;
  }

  private clearPinHandOff(): void {
    if (this.pinReceiver) {
      // 待機中に拘束が解けたら、受け手の固定を残さない。
      this.pinReceiver.releaseHandOffLock?.();
    }
    this.pinReceiver = null;
    this.pinReceiverGrip = 0;
  }

  /** 受け手が後ろから腕を取るまで、正面の押さえつけともがき入力を維持する（ReceiveFromPinCore）。 */
  private tickPinHandOff(dt: number): void {
    const receiver = this.pinReceiver;
    if (!receiver) return;
    const sender = this.captor;
    const body = this.body;
    const alive = this.isGrappled && this.kind === GrappleKind.Pin && sender !== null && sender.isActiveAndEnabled && sender.isAlive &&
      sender.isPinning !== false && receiver.isActiveAndEnabled && receiver.isAlive && !receiver.isStaggering &&
      receiver.isHandOffLocked !== false && !this.stats.isDead && !this.stats.isDown && !this.stats.hasHeldBellyDown &&
      this.pinReceiverElapsed < 1.05;
    if (!alive) {
      // 条件が崩れたら、固定を残さず打ち切る（クラスの後始末は clearPinHandOff が受け持つ）。
      this.clearPinHandOff();
      return;
    }

    const forward = this.bodyForward();
    const spot = body.position.clone().addScaledVector(forward, -C.BackGrabStandoff);
    spot.y = receiver.position.y;
    const speed = (receiver.moveSpeed ?? 3) * dt;
    const to = spot.clone().sub(receiver.position);
    const next = to.length() <= speed ? spot.clone() : receiver.position.clone().addScaledVector(to.normalize(), speed);
    receiver.place?.(next, Math.atan2(forward.x, forward.z));

    if (this.pinReceiverElapsed >= KneeHoldSeconds && next.distanceToSquared(spot) < 0.0025) {
      this.pinReceiverGripTime += dt;
      this.pinReceiverGrip = Mathf.smoothStep(0, 1, this.pinReceiverGripTime / 0.16);
      if (this.pinReceiverGripTime >= 0.23) {
        // 両側から腕を取る短い間を置き、受け手だけの拘束へ切り替える。
        receiver.place?.(spot, Math.atan2(forward.x, forward.z));
        this.pinReceiver = null; // 受け手の固定は takeOverHold が引き継ぐので、clearPinHandOff の解除は通さない
        this.pinReceiverGrip = 0;
        this.session.captor = receiver;
        this.applyHandOffHold(GrappleKind.Back);
        this.session.heldSeconds = 0;
        this.frontEscapeEffort = 0;
        this.frontEffortHold = 0;
        this.grabContactRemaining = 0;
        receiver.takeOverHold?.(C.GrappleLimitSeconds + 4);
        sender!.lockForHandOff?.(0.24);
        this.hooks.log?.(`[HandOff] pin → back ${sender!.name ?? ''} → ${receiver.name ?? ''}`);
        this.started.emit(this.kind);
        return;
      }
    }
    this.pinReceiverElapsed += dt;
  }

  private bodyForward(): THREE.Vector3 {
    return new THREE.Vector3(Math.sin(this.body.yaw), 0, Math.cos(this.body.yaw));
  }

  /** 突き飛ばしの状態を戻す。 */
  private endShove(): void {
    this.shoveSender?.endPush?.();
    this.shoveSender = null;
    this.shove = null;
    this.pushPulse = 0;
    this.pushDirection.set(0, 0, 0);
    this.recoveryStep = 0;
    this.recoveryTravel = 0;
    this.recoveryLift = 0;
    this.recoveryPoseWeight = 0;
    this.handOffTurn = 0;
    this.recoveryDistance = 0;
  }

  private canContinueHandOff(next: B): boolean {
    if (!this.isHandingOff || this.captor !== next) return false;
    if (next && next.isAlive && !next.isStaggering && !this.stats.isDead && !this.stats.isDown) return true;
    this.release();
    return false;
  }

  /** 突き飛ばし → 受け止め（ShoveCore）。掴み位置まで一続きに移動する（行き過ぎた後に戻る動きが「ワープ」に見えるので、最初から終点へ運ぶ）。 */
  private beginShove(next: B, kind: GrappleKind): void {
    const fromPos = this.body.position.clone();
    const toPos = this.grabSpot(next, kind);
    const toNext = next.position.clone().sub(toPos);
    toNext.y = 0;
    // どちらの拘束でも、受け手に正面から当たってから掴みに移る。
    const towardReceiver = toNext.lengthSq() > 0 ? toNext.clone().normalize() : new THREE.Vector3();
    const behindHold = kind === GrappleKind.Back;
    const catchPos = toPos.clone().addScaledVector(towardReceiver, behindHold ? -0.015 : 0.24);
    const lookDir = behindHold ? toNext.clone().negate() : toNext.clone();

    const fromYaw = this.body.yaw;
    const targetYaw = lookDir.lengthSq() > 1e-4 ? Math.atan2(lookDir.x, lookDir.z) : fromYaw;
    const distance = fromPos.distanceTo(catchPos);
    if (toNext.lengthSq() > 1e-4) next.place?.(next.position, Math.atan2(-toNext.x, -toNext.z));

    this.shove = {
      next, kind, phase: 'contact', t: 0, fromPos, toPos, catchPos, fromYaw, targetYaw, towardReceiver, behindHold, distance,
      travelYaw: fromYaw, catchSeconds: behindHold ? 0.45 : 0.32, catchYaw: fromYaw, receiverStart: new THREE.Vector3(), receiverYaw: 0,
      recoil: new THREE.Vector3(),
    };
  }

  private tickShove(dt: number): void {
    const sh = this.shove;
    if (!sh) return;
    const next = sh.next;
    if (!this.canContinueHandOff(next)) { this.finishShoveAborted(next); return; }

    const pushSeconds = 0.18, impactSeconds = 0.13, supportedSeconds = 0.22;
    const flightSeconds = 0.33, followThroughSeconds = 0.17, recoverySeconds = flightSeconds + followThroughSeconds;

    if (sh.phase === 'contact') {
      sh.t += dt;
      if (!this.shoveSender || !this.shoveSender.isAlive || this.shoveSender.isPushing === false) {
        this.release();
        this.finishShoveAborted(next);
        return;
      }
      if (sh.t < PushContactSeconds) return;
      // 接触した。押し飛ばしへ。
      const dir = sh.catchPos.clone().sub(sh.fromPos);
      dir.y = 0;
      this.pushDirection = dir.lengthSq() > 0 ? dir.normalize() : new THREE.Vector3();
      sh.travelYaw = this.pushDirection.lengthSq() > 0 ? Math.atan2(this.pushDirection.x, this.pushDirection.z) : sh.fromYaw;
      this.pushPulse = 1;
      this.recoveryDistance = sh.distance;
      sh.phase = 'flight';
      sh.t = 0;
      return;
    }

    if (sh.phase === 'flight') {
      sh.t += dt;
      const t = sh.t;
      const pushProgress = Mathf.clamp01(t / pushSeconds);
      this.pushPulse = 1 - pushProgress;
      const flight = Mathf.clamp01(t / flightSeconds);
      const followThrough = Mathf.inverseLerp(flightSeconds, recoverySeconds, t);
      this.recoveryStep = flight + followThrough;
      this.recoveryPoseWeight = Mathf.smoothStep(0, 1, Mathf.inverseLerp(0, 0.18, this.recoveryStep));
      // 着地の前後で水平速度が急に変わらないようにする。
      const drivenFlight = flight * (1.50 - 0.50 * flight);
      const travel = ShoveLandingFraction * drivenFlight + (1 - ShoveLandingFraction) * followThrough;
      // 押された体が先に動き、足が遅れて床を離れる。
      const airborne = Mathf.inverseLerp(0.12, 1, flight);
      this.recoveryLift = 0.075 * (4 * airborne * (1 - airborne)) * Mathf.inverseLerp(0.1, 0.8, sh.distance);
      this.recoveryTravel = sh.distance * travel;
      const pos = sh.fromPos.clone().lerp(sh.catchPos, Mathf.clamp01(travel));
      pos.y += this.recoveryLift;
      this.body.position = pos;
      this.body.yaw = lerpYaw(sh.fromYaw, sh.travelYaw, Mathf.smoothStep(0, 1, pushProgress));
      if (t >= recoverySeconds) {
        next.beginCatch?.(sh.catchSeconds);
        this.hooks.log?.(`[HandOff] catch ${next.name ?? ''} kind=${GrappleKind[sh.kind]}`);
        sh.phase = 'catch';
        sh.t = 0;
        sh.catchYaw = this.body.yaw;
        sh.receiverStart = next.position.clone();
        sh.receiverYaw = next.yaw ?? 0;
        // 受け手の後退は、接触までに残った速度に合わせる。
        sh.recoil = sh.towardReceiver.clone().multiplyScalar(Math.min(0.16, sh.distance * 0.073));
      }
      return;
    }

    // catch: 受け止められる
    sh.t += dt;
    const t = sh.t;
    const recoilTime = Mathf.clamp01(t / impactSeconds);
    const recoilProgress = recoilTime * (2 - recoilTime);
    const nextPos = sh.receiverStart.clone().addScaledVector(sh.recoil, recoilProgress);

    // 衝突後はまず踏ん張って支える。後ろ拘束への回転は、それから二人で行う。
    const settle = Mathf.smoothStep(0, 1, Mathf.inverseLerp(supportedSeconds, sh.catchSeconds, t));
    this.handOffTurn = sh.behindHold ? settle : 0;
    const pivotDeg = 18 * this.handOffTurn;
    next.place?.(nextPos, sh.receiverYaw + pivotDeg * Math.PI / 180);
    const offset = sh.catchPos.clone().lerp(sh.toPos, settle).sub(sh.receiverStart);
    offset.applyAxisAngle(new THREE.Vector3(0, 1, 0), pivotDeg * Math.PI / 180);
    this.body.position = nextPos.clone().add(offset);
    this.body.yaw = lerpYaw(sh.catchYaw, sh.targetYaw + pivotDeg * Math.PI / 180, settle);
    this.recoveryPoseWeight = 1 - Mathf.smoothStep(0, 1, Mathf.inverseLerp(impactSeconds, sh.catchSeconds, t));

    if (t >= sh.catchSeconds) {
      this.endShove();
      this.applyHandOffHold(sh.kind);
      this.session.heldSeconds = 0;
      next.takeOverHold?.(this.session.pinballActive ? 0.65 : C.GrappleLimitSeconds + 4);
      this.isHandingOff = false;
      this.shoveCompleted = true;
      this.started.emit(sh.kind);
    }
  }

  /** 突き渡しが途中で切れても、両者の固定と押し出し状態を戻す。 */
  private finishShoveAborted(next: B): void {
    if (this.shoveCompleted) return;
    this.shoveSender?.releaseHandOffLock?.();
    next.releaseHandOffLock?.();
    if (this.isHandingOff) {
      this.endShove();
      this.isHandingOff = false;
    }
    this.shove = null;
  }
}

interface ShoveState<B> {
  next: B; kind: GrappleKind; phase: 'contact' | 'flight' | 'catch'; t: number;
  fromPos: THREE.Vector3; toPos: THREE.Vector3; catchPos: THREE.Vector3;
  fromYaw: number; targetYaw: number; travelYaw: number; catchYaw: number;
  towardReceiver: THREE.Vector3; behindHold: boolean; distance: number; catchSeconds: number;
  receiverStart: THREE.Vector3; receiverYaw: number; recoil: THREE.Vector3;
}

/** 向き（yaw、ラジアン）を、近い側へ回して補間する。 */
export function lerpYaw(a: number, b: number, t: number): number {
  let d = (b - a) % (Math.PI * 2);
  if (d > Math.PI) d -= Math.PI * 2;
  else if (d < -Math.PI) d += Math.PI * 2;
  return a + d * t;
}
