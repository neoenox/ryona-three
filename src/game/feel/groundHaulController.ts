// Feel/GroundHaulUp.cs の状態遷移部分（Update / Begin / Advance / Struggle）。
// カメラ検索・音・顔演出は対象外。姿勢値は groundHaul.ts の純粋関数をそのまま使う。
import * as THREE from 'three';
import { Mathf } from '../../unity/math';
import type { PlayerStats } from '../playerStats';
import { CombatConstants } from '../../core';
import {
  MinHeadGap, MinChestGap, MaxHeadPush, MaxHeadPushSupine,
  EscapeInputs, GrabSeconds, HaulSeconds, ReleaseSeconds, SettleSeconds, StandBeyondHead, SupineHugBack, embraceWeight,
  HaulBeat, newHaulState, tickGrabValues, tickHaulValues, tickReleaseValues, tickSettleValues,
  type HaulState,
} from './groundHaul';

/** 引き起こし・ダウンの画を引く倍率（近すぎて敵が画面を覆うのを避ける）。 */
export const DownShotPullback = 1.18;

/** 引き起こす敵（EnemyBrain の必要な部分だけ）。 */
export interface HaulAttacker {
  readonly position: { x: number; y: number; z: number };
  readonly moveSpeed: number;
  readonly isAlive: boolean;
  forceStagger(strength: number): void;
  /** 向き（水平、ラジアン。前 = (sin, cos)）。 */
  readonly yaw?: number;
  /** 位置と向きを置く（C# の transform.SetPositionAndRotation）。無ければ敵は動かさない。 */
  place?(position: { x: number; y: number; z: number }, yaw?: number): void;
}

export interface HaulEnv {
  targetRigReady(): boolean;
  hips(): { x: number; y: number; z: number };
  head(): { x: number; y: number; z: number };
  isDead(): boolean;
  isDown(): boolean;
  isGettingUp(): boolean;
  getUpRequested(): boolean;
  strugglePressed(): boolean;
  /** うつ伏せ（前へ倒れた）か。うつ伏せは正面から、仰向けは背後から抱える。 */
  downIsForward?(): boolean;
  /** カメラ（固定ショットの要求先）。無ければ撮らない。 */
  camera?: { requestCinematicShot(position: THREE.Vector3, target: THREE.Vector3, cut?: boolean, fov?: number, sharpness?: number): void };
  /** 敵の頭の位置（注視点の寄せ先）。分からなければ敵の位置 + 1m。 */
  attackerHead?(): { x: number; y: number; z: number } | null;
  /** 敵の胸の位置（KeepHeadsApart が、彼女の頭が敵の胸に埋まらないよう間合いを保つのに使う）。 */
  attackerChest?(): { x: number; y: number; z: number } | null;
  /** 彼女の根の位置と向き（水平）。拘束へ移る位置を決める。 */
  herRoot?(): { x: number; z: number; forwardX: number; forwardZ: number };
  /** 掴みを開始したときの通知（EnemyBrain の Grapple へ渡す）。 */
  onBegin?(enemy: HaulAttacker): void;
  onEnd?(escaped: boolean): void;
  /** 引き起こしが最後まで終わった（C# の Finish）。仰向けは背後拘束、うつ伏せは前方拘束（押さえつけ）へ直接つなぐ。 */
  onFinish?(enemy: HaulAttacker, prone: boolean): void;
  log?(message: string): void;
}

/** 引き起こしの状態機械（Unity の GroundHaulUp）。 */
export class GroundHaulController {
  readonly s: HaulState = newHaulState();
  attacker: HaulAttacker | null = null;
  escaped = false;
  private approachDistance = 0;
  private approachTravel = 0;

  constructor(readonly stats: PlayerStats<any>, readonly env: HaulEnv) {
    const controller = this;
    stats.groundMount = {
      get blocksGetUp() { return controller.s.active && controller.s.stage >= HaulBeat.Grab; },
      resetKnockdown: () => { if (controller.s.active) controller.end(false); },
    };
  }

  get active(): boolean { return this.s.active; }
  get stage(): HaulBeat { return this.s.stage; }

  /** PlayerStats の resetKnockdown から呼ばれる。 */
  resetForKnockdown(): void { if (this.s.active) this.end(false); }

  /** EnemyBrain が呼ぶ。2.2m 以内の敵だけ／確率で選ぶ。 */
  shouldHaul(enemy: HaulAttacker, chance = 0.35, random = Math.random, forced = false): boolean {
    if (this.active || !enemy.isAlive) return false;
    if (!forced) {
      const h = this.env.hips();
      if (Math.hypot(enemy.position.x - h.x, enemy.position.z - h.z) > 2.2) return false;
    }
    return forced || random() < chance;
  }

  begin(enemy: HaulAttacker): void {
    if (!this.env.targetRigReady()) return;
    this.attacker = enemy;
    this.s.struggles = 0;
    this.s.strugglePulse = 0;
    this.s.yank = 0;
    this.s.secondYank = false;
    this.s.crouch = this.s.lean = this.s.grip = this.s.lift = this.s.armPull = 0;
    this.firstShot = true;
    const head = this.env.head(), hips = this.env.hips();
    this.s.prone = this.env.downIsForward?.() ?? false;
    let ax = head.x - hips.x, az = head.z - hips.z;
    const al = Math.hypot(ax, az);
    if (al > 0.1) { ax /= al; az /= al; } else {
      const root = this.env.herRoot?.();
      ax = -(root?.forwardX ?? 0); az = -(root?.forwardZ ?? 1);
    }
    this.axis = { x: ax, z: az };
    // 敵のいる側の腰の脇へ立つ（Cross(up, axis) = (az, -ax)）。
    const sx = az, sz = -ax;
    const sign = (enemy.position.x - hips.x) * sx + (enemy.position.z - hips.z) * sz < 0 ? -1 : 1;
    this.flank = { x: sx * sign, z: sz * sign };
    const sp = this.spot(0);
    this.approachSpot = { x: sp.x, y: enemy.position.y, z: sp.z };
    this.approachDistance = Math.hypot(enemy.position.x - this.approachSpot.x, enemy.position.z - this.approachSpot.z);
    this.approachTravel = 0;
    this.beginStage(HaulBeat.Approach, 0);
    this.s.active = true;
    this.env.onBegin?.(enemy);
  }

  private approachSpot = { x: 0, y: 0, z: 0 };
  private firstShot = true;
  /** 間合いのために敵を水平に押し下げた量（Haul の間だけ持ち越す）。 */
  private headPush = { x: 0, z: 0 };
  private fromPos = { x: 0, y: 0, z: 0 };
  private fromYaw = 0;
  /** 腰から頭への水平の向き（敵は頭の向こう側＝この向きへ立つ）と、敵のいる側の脇。 */
  private axis = { x: 0, z: 1 };
  private flank = { x: 0, z: 0 };

  private lerpYaw(from: number, to: number, t: number): number {
    let d = to - from;
    while (d > Math.PI) d -= 2 * Math.PI;
    while (d <= -Math.PI) d += 2 * Math.PI;
    return from + d * t;
  }

  /** 敵が立つ位置（C# の Spot）。頭の向こう側（仰向けなら背後、うつ伏せなら正面）。足元の高さは敵のまま。pull だけ離れる。 */
  private spot(pull: number): { x: number; z: number } {
    const head = this.env.head();
    const k = StandBeyondHead - pull;
    return { x: head.x + this.axis.x * k, z: head.z + this.axis.z * k };
  }

  /** 目標へ滑らかに寄り、彼女の方（lookHead が 0 なら腰、1 なら頭）を向く（C# の Follow）。 */
  private follow(spot: { x: number; z: number }, dt: number, sharpness = 12, lookHead = 0): void {
    const a = this.attacker;
    if (!a || !a.place) return;
    const k = 1 - Math.exp(-sharpness * dt);
    const x = a.position.x + (spot.x - a.position.x) * k;
    const z = a.position.z + (spot.z - a.position.z) * k;
    const h = this.env.hips(), hd = this.env.head();
    const ax = Mathf.lerp(h.x, hd.x, lookHead), az = Mathf.lerp(h.z, hd.z, lookHead);
    const dx = ax - x, dz = az - z;
    let yaw = a.yaw ?? 0;
    if (dx * dx + dz * dz > 0.001) yaw = this.lerpYaw(yaw, Math.atan2(dx, dz), 1 - Math.exp(-10 * dt));
    a.place({ x, y: a.position.y, z }, yaw);
  }

  private tickApproachMove(): void {
    const a = this.attacker;
    if (!a || !a.place) return;
    const t = this.approachDistance > 0.001 ? this.approachTravel / this.approachDistance : 1;
    const x = Mathf.lerp(this.fromPos.x, this.approachSpot.x, t), z = Mathf.lerp(this.fromPos.z, this.approachSpot.z, t);
    // 歩いている間は進む方向を向き、着く手前（残り 3 割）で彼女の方へ向き直る（横向きのままカニ歩きして見えない）。
    const tx = this.approachSpot.x - this.fromPos.x, tz = this.approachSpot.z - this.fromPos.z;
    const walk = tx * tx + tz * tz > 1e-4 ? Math.atan2(tx, tz) : this.fromYaw;
    const faceHer = Math.atan2(-this.axis.x, -this.axis.z);
    const turnToWalk = Mathf.smoothStep(0, 1, Mathf.inverseLerp(0, 0.2, t));
    const turnToHer = Mathf.smoothStep(0, 1, Mathf.inverseLerp(0.7, 1, t));
    a.place({ x, y: this.fromPos.y, z }, this.lerpYaw(this.lerpYaw(this.fromYaw, walk, turnToWalk), faceHer, turnToHer));
  }

  /**
   * 抱え直しの間、敵の頭・胸が彼女の頭に重ならないよう、敵を水平に押し下げる（C# の KeepHeadsApart）。
   * 位置の補間だけでは、彼女が起き上がる弧と敵の前傾が交わる区間で頭どうしが 0.13m まで近づく（計測 2026-11-22）。頭の位置は直前フレームの姿勢で測る。
   * 押し下げは敵の真後ろへだけ（食い込んだ向き=斜めへ押すと横へずれが溜まり、彼女の頭が敵の片方の肩に寄る）。
   */
  private keepHeadsApart(dt: number): void {
    const a = this.attacker;
    const ah = this.env.attackerHead?.();
    if (!a || !ah) return;
    const herHead = this.env.head();
    let deficit = MinHeadGap - Math.hypot(ah.x - herHead.x, ah.y - herHead.y, ah.z - herHead.z);
    const ac = this.env.attackerChest?.();
    if (ac) {
      const chestDeficit = MinChestGap - Math.hypot(ac.x - herHead.x, ac.y - herHead.y, ac.z - herHead.z);
      if (chestDeficit > deficit) deficit = chestDeficit;
    }
    if (deficit <= 0) {
      const k = Math.exp(-1.5 * dt);
      this.headPush = { x: this.headPush.x * k, z: this.headPush.z * k };
      return;
    }
    const yaw = a.yaw ?? 0;
    const flat = { x: -Math.sin(yaw), z: -Math.cos(yaw) };
    // 位置は毎フレーム follow が目標へ引き戻すので、押し下げ量は目標側に足し込んで持ち越す。
    let px = this.headPush.x + flat.x * (deficit * 0.6), pz = this.headPush.z + flat.z * (deficit * 0.6);
    const limit = this.s.prone ? MaxHeadPush : MaxHeadPushSupine;
    const len = Math.hypot(px, pz);
    if (len > limit) { px *= limit / len; pz *= limit / len; }
    this.headPush = { x: px, z: pz };
  }

  /** 抱え直し（Haul）の立ち位置: 仰向けは彼女の背後（腰から SupineHugBack）、うつ伏せは腰から頭の向きへ 0.5m。 */
  private hugSpot(): { x: number; z: number } {
    const h = this.env.hips();
    const root = this.env.herRoot?.();
    if (this.s.prone) return { x: h.x + this.axis.x * 0.50, z: h.z + this.axis.z * 0.50 };
    const fx = root?.forwardX ?? 0, fz = root?.forwardZ ?? 1;
    return { x: h.x - fx * SupineHugBack, z: h.z - fz * SupineHugBack };
  }

  /** 離したあと、仰向けなら背後へ、うつ伏せなら前方へ回って拘束位置へ（C# の TickSettle）。 */
  private tickSettleMove(): void {
    const a = this.attacker;
    if (!a || !a.place) return;
    const root = this.env.herRoot?.();
    if (!root) return;
    const prone = this.s.prone;
    const dir = prone ? 1 : -1;
    const hold = { x: root.x + root.forwardX * dir * CombatConstants.BackGrabStandoff, z: root.z + root.forwardZ * dir * CombatConstants.BackGrabStandoff };
    const p = this.s.duration > 0 ? Mathf.clamp01(this.s.elapsed / this.s.duration) : 1;
    const t = Mathf.smoothStep(0, 1, p);
    const facing = Math.atan2(root.forwardX * (prone ? -1 : 1), root.forwardZ * (prone ? -1 : 1));
    a.place({ x: Mathf.lerp(this.fromPos.x, hold.x, t), y: this.fromPos.y, z: Mathf.lerp(this.fromPos.z, hold.z, t) }, this.lerpYaw(this.fromYaw, facing, t));
  }

  private beginStage(stage: HaulBeat, duration: number): void {
    this.s.stage = stage;
    if (stage !== HaulBeat.Haul) this.headPush = { x: 0, z: 0 };
    this.s.elapsed = 0;
    this.s.duration = duration;
    if (this.attacker) {
      this.fromPos = { x: this.attacker.position.x, y: this.attacker.position.y, z: this.attacker.position.z };
      this.fromYaw = this.attacker.yaw ?? 0;
    }
  }

  private end(escaped: boolean): void {
    const wasActive = this.s.active;
    this.escaped = escaped;
    this.s.stage = HaulBeat.Idle;
    this.s.active = false;
    this.s.elapsed = 0;
    this.s.duration = 0;
    this.s.struggles = 0;
    this.attacker = null;
    if (wasActive) this.env.onEnd?.(escaped);
  }

  /** もがき（EscapeInputs 回で振りほどく）。 */
  struggle(): void {
    if (this.s.stage !== HaulBeat.Grab && this.s.stage !== HaulBeat.Haul) return;
    this.s.strugglePulse = 1;
    if (++this.s.struggles >= EscapeInputs) this.end(true);
  }

  private advance(): void {
    switch (this.s.stage) {
      case HaulBeat.Approach: this.beginStage(HaulBeat.Grab, GrabSeconds); break;
      case HaulBeat.Grab: this.beginStage(HaulBeat.Haul, HaulSeconds); break;
      case HaulBeat.Haul: this.beginStage(HaulBeat.Release, ReleaseSeconds); break;
      case HaulBeat.Release: this.beginStage(HaulBeat.Settle, SettleSeconds); break;
      case HaulBeat.Settle: this.finish(); break;
    }
  }

  /** 引き起こしが終わって、拘束へつなぐ（C# の GroundHaulUp.Finish）。 */
  private finish(): void {
    const enemy = this.attacker;
    const prone = this.env.downIsForward?.() ?? false;
    this.end(false);
    if (enemy) this.env.onFinish?.(enemy, prone);
  }

  update(dt: number): void {
    const a = this.attacker;
    if (!a) return;
    if (dt <= 0) return;
    if (this.env.isDead() || !a.isAlive || !this.env.targetRigReady() || !this.env.isDown() ||
      (this.s.stage === HaulBeat.Approach && (this.env.getUpRequested() || this.env.isGettingUp()))) {
      this.end(false);
      return;
    }
    this.s.strugglePulse = Mathf.moveTowards(this.s.strugglePulse, 0, dt * 4);
    // ぐいっ（yank）は 1 コマで 1 にすると、lift と頭の姿勢が同じコマで跳ぶ（実測: 頭が 1 コマで 16cm・上体 6.5°）。
    // 抱え上げの「ぐいっ」は 0.1 秒かけて立ち上げ、0.12 秒だけ立ててから 5.5/s で抜く。
    const yankTarget = this.s.secondYank && this.s.stage === HaulBeat.Haul
      && this.s.elapsed <= this.s.duration * 0.58 + 0.12 ? 1 : 0;
    this.s.yank = Mathf.moveTowards(this.s.yank, yankTarget, dt * (yankTarget > 0 ? 12 : 5.5));
    this.s.elapsed += dt;
    if ((this.s.stage === HaulBeat.Grab || this.s.stage === HaulBeat.Haul) && this.env.strugglePressed()) this.struggle();
    if (!this.attacker) return;

    switch (this.s.stage) {
      case HaulBeat.Approach: {
        const speed = a.moveSpeed;
        if (speed <= 0) { this.end(false); return; }
        this.approachTravel = Math.min(this.approachTravel + speed * dt, this.approachDistance);
        this.tickApproachMove();
        if (this.approachTravel >= this.approachDistance) this.advance();
        break;
      }
      case HaulBeat.Grab:
        this.follow(this.spot(0), dt);
        tickGrabValues(this.s);
        if (this.s.elapsed >= this.s.duration) this.advance();
        break;
      case HaulBeat.Haul: {
        // 体を起こす間、抱え直しの位置へ寄る（embrace の重み）。腰ではなく頭の方を向く（仰向け）。
        const w = embraceWeight(this.s);
        const base = this.spot(0), hug = this.hugSpot();
        this.follow({ x: Mathf.lerp(base.x, hug.x, w) + this.headPush.x, z: Mathf.lerp(base.z, hug.z, w) + this.headPush.z }, dt, 26, this.s.prone ? 0 : w);
        // うつ伏せ（正面から抱える）でも、起こされた彼女の頭が敵の顔・胸に埋まる。向きによらず間合いを保つ。
        this.keepHeadsApart(dt);
        tickHaulValues(this.s);
        if (this.s.elapsed >= this.s.duration) this.advance();
        break;
      }
      case HaulBeat.Release:
        this.follow(this.spot(0), dt, 12);
        tickReleaseValues(this.s);
        if (this.s.elapsed >= this.s.duration) this.advance();
        break;
      case HaulBeat.Settle:
        this.tickSettleMove();
        tickSettleValues(this.s);
        if (this.s.elapsed >= this.s.duration) this.advance();
        break;
    }
    // カメラは Update で頼む（LateUpdate のあとだと次のフレームに反映され、拘束へ移ったコマが 1 枚だけ引き起こしの画角で見える）。
    if (this.attacker) this.requestShot();
  }

  /**
   * 引き起こしの固定ショット（C# の RequestShot）。彼女の顔が映ることが前提（AGENTS.md）。敵は彼女の頭側の脇で屈んで抱えるので、
   * 敵と反対の斜め前（彼女の足の先の方向）から撮る。構図は引き上げの進み（Lift）で連続に変わる。段ごとに別のカメラへ切り替えない。
   *   仰向け: 足元の斜め上から顔を見下ろす。立つほど正面へ回り、目の高さへ下りる。
   *   うつ伏せ: 顔を画面中央に、敵と反対の脇から低めに撮る。
   */
  private requestShot(): void {
    const a = this.attacker;
    const cam = this.env.camera;
    if (!a || !cam || this.s.stage < HaulBeat.Grab) return;
    // 引き起こしの画は近すぎて敵の上半身が画面を覆うため、少し引く（2026-12-15 フィードバック）。
    const up = new THREE.Vector3(0, 1, 0);
    const headPos = this.env.head(), hipsPos = this.env.hips();
    const face = new THREE.Vector3(headPos.x, headPos.y, headPos.z);
    const hips = new THREE.Vector3(hipsPos.x, hipsPos.y, hipsPos.z);
    const ah = this.env.attackerHead?.();
    const enemyChest = ah ? new THREE.Vector3(ah.x, ah.y - 0.35, ah.z) : new THREE.Vector3(a.position.x, a.position.y + 1, a.position.z);
    const prone = this.s.prone;
    const lift = Mathf.smoothStep(0, 1, this.s.lift);
    const progress = this.s.duration > 0 ? Mathf.clamp01(this.s.elapsed / this.s.duration) : 0;
    const grabIn = this.s.stage === HaulBeat.Grab ? Mathf.smoothStep(0, 1, progress) : 1;
    const front = new THREE.Vector3(-this.axis.x, 0, -this.axis.z);
    const flank = new THREE.Vector3(this.flank.x, 0, this.flank.z);
    const chest = hips.clone().lerp(face, 0.8);

    let target: THREE.Vector3;
    let offset: THREE.Vector3;
    if (prone) {
      // 顔を画面中央に置き、敵の肩越しにならないよう反対の脇へ少し離す。
      target = face.clone().lerp(enemyChest, 0.15);
      offset = flank.clone().multiplyScalar(-2.60).addScaledVector(front, 0.65).addScaledVector(up, 0.85 + 0.12 * this.s.lift);
    } else {
      target = face.clone().lerp(chest, 0.35).lerp(enemyChest, 0.20 + 0.10 * lift);
      offset = flank.clone().multiplyScalar(-Mathf.lerp(0.85, 0.35, lift))
        .addScaledVector(front, Mathf.lerp(1.45, 1.95, lift)).addScaledVector(up, Mathf.lerp(1.50, 1.10, lift));
    }
    // 掴む瞬間にぐっと寄る（出だしだけ少し遠く、掴んだら本来の距離）。
    // 引き起こし全体は水平方向だけ 1.18 倍引く（高さは上げない。上げると見下ろしが強くなりすぎる）。
    offset.multiplyScalar(Mathf.lerp(1.12, 1.0, grabIn));
    offset.x *= DownShotPullback;
    offset.z *= DownShotPullback;
    cam.requestCinematicShot(target.clone().add(offset), target, this.firstShot);
    this.firstShot = false;
  }

  /** 姿勢側が読む HaulView。 */
  view() {
    const s = this.s;
    const p = s.duration > 0 ? Mathf.clamp01(s.elapsed / s.duration) : 0;
    return {
      posesHer: s.active && s.stage >= HaulBeat.Grab,
      lift: s.lift,
      grabbedLeftSide: s.grabbedLeftSide,
      yank: s.yank,
      strugglePulse: s.strugglePulse,
      crouch: s.crouch,
      lean: s.lean,
      grip: s.grip,
      armPull: s.armPull,
      embraceWeight: s.stage === HaulBeat.Haul ? Mathf.smoothStep(0, 1, Mathf.inverseLerp(0.34, 0.62, p))
        : s.stage === HaulBeat.Settle ? 1 : 0,
      progress: p,
      prone: s.prone,
      stage: s.stage,
    };
  }
}
