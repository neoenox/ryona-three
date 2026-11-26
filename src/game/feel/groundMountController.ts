// Feel/GroundMountAttack.cs の状態遷移部分（Update / Advance / Begin / Struggle / LateUpdate の当たり）。
// カメラ候補の全探索（約 600 行）は対象外。姿勢値は groundMount.ts の純粋関数をそのまま使う。
import { AttackLibrary } from '../../core';
import { Mathf } from '../../unity/math';
import type { PlayerStats } from '../playerStats';
import { FeetRadius, MaxPunches, MountBeat, RemountDelay, ResettleSeconds, progress as mountProgressOf, newGroundMountState, type GroundMountState } from './groundMount';

/** 馬乗りする敵（EnemyBrain の必要な部分だけ）。 */
export interface MountAttacker {
  readonly position: { x: number; y: number; z: number };
  readonly moveSpeed: number;
  readonly isAlive: boolean;
  readonly state?: unknown;
  forceStagger(strength: number): void;
  /** 跨りが終わった直後に追撃しないよう待たせる（C# の HoldFire(0.8)）。 */
  holdFire?(seconds: number): void;
  /** 向き（水平、ラジアン。前 = (sin, cos)）。跨りの移動で読み書きする。 */
  readonly yaw?: number;
  /** 位置と向きを置く（C# の transform.SetPositionAndRotation）。無ければ敵は動かさない。 */
  place?(position: { x: number; y: number; z: number }, yaw?: number): void;
}

export interface MountEnv {
  now(): number;
  /** 彼女の骨（TargetRig）。無い間は馬乗りを始めない。 */
  targetRigReady(): boolean;
  /** 彼女の腰・頭の位置（Unity 空間）。 */
  hips(): { x: number; y: number; z: number };
  head(): { x: number; y: number; z: number };
  /** 彼女の右（水平の向き）。跨る側（左右）を決める。無ければ +X。 */
  herRight?(): { x: number; z: number };
  /** 倒れているか・起き上がり中か。 */
  isDown(): boolean;
  isDead(): boolean;
  isGettingUp(): boolean;
  downIsForward(): boolean;
  /** 起き上がりの要求。 */
  getUpRequested(): boolean;
  requestGetUp(): void;
  /** もがき入力（押された瞬間）。 */
  strugglePressed(): boolean;
  /** 攻撃が当たったときの通知。 */
  onPunch?(info: { zone: 'face'; left: boolean; damage: number }): void;
  /** 脱出・終了の通知。 */
  onEnd?(escaped: boolean): void;
  /**
   * 選んだ敵が、寝技の代わりに引き起こすか（Unity の FindAttacker 内の Haul.ShouldHaul → Haul.Begin）。
   * true なら引き起こしへ渡したので、馬乗りは始めない。
   */
  tryHaul?(enemy: MountAttacker): boolean;
  log?(message: string): void;
}

const ApproachSearchDelay = 0.75;
const SearchInterval = 0.20;
const EscapeStun = 1.2;

/** 馬乗りの状態機械（Unity の GroundMountAttack）。 */
export class GroundMountController {
  readonly s: GroundMountState = newGroundMountState();
  attacker: MountAttacker | null = null;
  /** 脱出した（Dismount で敵をよろめかせて起き上がる）。 */
  escaped = false;
  /** 打撃が当たった（HasTakenPunch）。 */
  hasTakenPunch = false;
  /** 打たれた瞬間のSide。 */
  impactSide = 1;
  impactWasLeftPunch = false;
  /** もがきの視覚的なパルス。 */
  strugglePulse = 0;
  /** 床に倒れてからの秒。 */
  private downTime = 0;
  private nextSearch = 0;
  private resettling = false;
  // --- 位置の補間（C# の _fromPosition / _fromRotation / _approachSpot / _resettle*） ---
  private fromPos = { x: 0, y: 0, z: 0 };
  private fromYaw = 0;
  private approachSpot = { x: 0, y: 0, z: 0 };
  private resettleElapsed = 0;
  private resettleFromPos = { x: 0, y: 0, z: 0 };
  private resettleFromYaw = 0;

  constructor(readonly stats: PlayerStats<any>, readonly env: MountEnv) {
    const controller = this;
    stats.groundMount = {
      get blocksGetUp() { return (controller.s.attackerPresent && controller.s.stage >= MountBeat.Mount) || controller.s.haulActive; },
      resetKnockdown: () => this.resetKnockdown(),
    };
  }

  get active(): boolean { return this.attacker !== null; }
  get stage(): MountBeat { return this.s.stage; }

  /** PlayerStats の resetKnockdown から呼ばれる（public にして GameSession からも触れる）。 */
  resetKnockdown(): void {
    if (this.s.stage !== MountBeat.Idle) this.end();
    this.downTime = 0;
  }

  private begin(stage: MountBeat, duration: number): void {
    this.s.stage = stage;
    this.s.elapsed = 0;
    this.s.duration = duration;
    this.s.attackerPresent = this.attacker !== null;
    if (this.attacker) {
      this.fromPos = { x: this.attacker.position.x, y: this.attacker.position.y, z: this.attacker.position.z };
      this.fromYaw = this.attacker.yaw ?? 0;
    }
  }

  private end(): void {
    const escaped = this.escaped;
    // 実際に跨っていた（いた）ときだけ、次の探索まで間を空ける（RemountDelay 2.5 秒）。
    // これが無いと、離れた敵がその場で（0.02 秒後に）また跨ってしまう。resetKnockdown 側で消さないこと。
    if (this.s.stage !== MountBeat.Idle) this.nextSearch = this.env.now() + RemountDelay;
    if (this.attacker && this.attacker.isAlive) this.attacker.holdFire?.(0.8);
    this.s.stage = MountBeat.Idle;
    this.s.elapsed = 0;
    this.s.duration = 0;
    this.s.attackerPresent = false;
    this.attacker = null;
    this.escaped = false;
    this.hasTakenPunch = false;
    this.resettling = false;
    // Unity の End()（GroundMountAttack.cs:1147-1153）と同じく、殴った回数・反応・もがき・当たった側も戻す。
    // 戻さないと 2 回目以降の馬乗りが 1 発で降り（punches が MaxPunches のまま）、顔は気絶のまま残る。
    this.s.punches = 0;
    this.s.struggles = 0;
    this.s.reactionAge = Infinity;
    this.strugglePulse = 0;
    this.impactSide = 1;
    this.impactWasLeftPunch = false;
    this.env.onEnd?.(escaped);
  }

  /** 敵を探す（0.2 秒ごと、倒れて 0.75 秒たってから）。 */
  findAttacker(candidates: MountAttacker[]): void {
    const hips = this.env.hips();
    let best = 3 * 3;
    for (const e of candidates) {
      if (!e.isAlive || e.moveSpeed <= 0) continue;
      const dx = e.position.x - hips.x, dz = e.position.z - hips.z;
      const d = dx * dx + dz * dz;
      if (d >= best) continue;
      best = d;
      this.attacker = e;
    }
    if (!this.attacker) return;
    // 寝技の代わりに引き起こす（Unity: GroundMountAttack.cs:335-341）。判定は探索 1 回につき、選んだ 1 体だけ。
    if (this.env.tryHaul?.(this.attacker)) { this.attacker = null; return; }
    this.beginApproach();
  }

  /** 彼女の腰から頭への水平の向き（C# の BodyAxis）。 */
  private bodyAxis(): { x: number; z: number } {
    const h = this.env.head(), p = this.env.hips();
    const dx = h.x - p.x, dz = h.z - p.z;
    const len = Math.hypot(dx, dz);
    return len > 1e-6 ? { x: dx / len, z: dz / len } : { x: 0, z: 0 };
  }
  private mountSpot(): { x: number; z: number } {
    const h = this.env.hips(), a = this.bodyAxis();
    return { x: h.x + a.x * 0.06, z: h.z + a.z * 0.06 };
  }
  private feetSpot(): { x: number; z: number } {
    const h = this.env.hips(), a = this.bodyAxis();
    return { x: h.x - a.x * FeetRadius, z: h.z - a.z * FeetRadius };
  }

  private beginApproach(): void {
    const hips = this.env.hips();
    const a = this.attacker!;
    // 今いる側から腰へ向かう。頭側と足側では体の端で止まり、跨る動きにつなげる（C# の SetApproachSpot）。
    const start = a.position;
    const fx = start.x - hips.x, fz = start.z - hips.z;
    const flen = Math.hypot(fx, fz);
    const axis = this.bodyAxis();
    const alongBody = flen > 1e-6 ? Math.abs((fx / flen) * axis.x + (fz / flen) * axis.z) : 0;
    const clearance = Mathf.lerp(0.60, 0.86, alongBody);
    const k = flen > clearance ? clearance / flen : 1;
    this.approachSpot = { x: hips.x + fx * k, y: start.y, z: hips.z + fz * k };
    this.s.approachDistance = Math.hypot(start.x - this.approachSpot.x, start.z - this.approachSpot.z);
    this.s.approachTravel = 0;
    // 跨る側（左右）: 敵が彼女の右にいれば +1。
    const right = this.env.herRight?.() ?? { x: 1, z: 0 };
    this.s.side = fx * right.x + fz * right.z < 0 ? -1 : 1;
    this.begin(MountBeat.Approach, 0);
  }

  // ------------------------------------------------------------------ 敵の移動（C# の WalkToMountSpot / MoveTowardsPose / StayOnMountSpot / TickResettle）
  private lerpYaw(from: number, to: number, t: number): number {
    let d = to - from;
    while (d > Math.PI) d -= 2 * Math.PI;
    while (d <= -Math.PI) d += 2 * Math.PI;
    return from + d * t;
  }

  private walkToMountSpot(): void {
    const a = this.attacker;
    if (!a || !a.place || this.s.approachDistance <= 0.001) return;
    const p = Mathf.clamp01(this.s.approachTravel / this.s.approachDistance);
    const dx = this.approachSpot.x - this.fromPos.x, dz = this.approachSpot.z - this.fromPos.z;
    const facing = Math.atan2(dx, dz);
    a.place({
      x: Mathf.lerp(this.fromPos.x, this.approachSpot.x, p), y: this.fromPos.y, z: Mathf.lerp(this.fromPos.z, this.approachSpot.z, p),
    }, this.lerpYaw(this.fromYaw, facing, Mathf.smoothStep(0, 1, p)));
  }

  private moveTowardsPose(spot: { x: number; z: number }, lookAt: { x: number; z: number }, progress: number): void {
    const a = this.attacker;
    if (!a || !a.place) return;
    const fx = lookAt.x - spot.x, fz = lookAt.z - spot.z;
    const blend = Mathf.smoothStep(0, 1, progress);
    const yaw = fx * fx + fz * fz > 0.001 ? Math.atan2(fx, fz) : this.fromYaw;
    a.place({
      x: Mathf.lerp(this.fromPos.x, spot.x, blend), y: this.fromPos.y, z: Mathf.lerp(this.fromPos.z, spot.z, blend),
    }, this.lerpYaw(this.fromYaw, yaw, blend));
  }

  /**
   * 殴っている間（振りかぶり〜戻り）も跨る位置に留まる。跨った後に彼女の体が動いても敵が取り残されないよう、
   * 5cm を超えたずれだけ滑らかに詰める（反動の小さな揺れまで追うと敵が揺れる）。
   */
  private stayOnMountSpot(dt: number): void {
    const a = this.attacker;
    if (!a || !a.place) return;
    const spot = this.mountSpot();
    const pos = a.position;
    const dx = spot.x - pos.x, dz = spot.z - pos.z;
    const drift = Math.hypot(dx, dz);
    const k = 1 - Math.exp(-8 * dt);
    let x = pos.x, z = pos.z;
    if (drift > 0.05) { x += dx * k; z += dz * k; }
    const head = this.env.head();
    const lx = head.x - x, lz = head.z - z;
    let yaw = a.yaw ?? 0;
    if (lx * lx + lz * lz > 0.0004) yaw = this.lerpYaw(yaw, Math.atan2(lx, lz), k);
    a.place({ x, y: pos.y, z }, yaw);
  }

  /** ロール明けに新しい頭側へ跨り直す（リグが 180° 反転するので、実際の頭の位置を取り直しながら 0.18 秒で向きを合わせる）。 */
  private beginResettle(): void {
    const a = this.attacker;
    if (!a) return;
    this.resettling = true;
    this.resettleElapsed = 0;
    this.resettleFromPos = { x: a.position.x, y: a.position.y, z: a.position.z };
    this.resettleFromYaw = a.yaw ?? 0;
  }

  private tickResettle(dt: number): void {
    const a = this.attacker;
    if (!a) { this.resettling = false; return; }
    this.resettleElapsed += dt;
    const blend = Mathf.smoothStep(0, 1, Mathf.clamp01(this.resettleElapsed / ResettleSeconds));
    const spot = this.mountSpot();
    const head = this.env.head();
    const lx = head.x - spot.x, lz = head.z - spot.z;
    const yaw = lx * lx + lz * lz > 0.0004 ? Math.atan2(lx, lz) : this.resettleFromYaw;
    a.place?.({
      x: Mathf.lerp(this.resettleFromPos.x, spot.x, blend), y: this.resettleFromPos.y, z: Mathf.lerp(this.resettleFromPos.z, spot.z, blend),
    }, this.lerpYaw(this.resettleFromYaw, yaw, blend));
    if (blend >= 1) this.resettling = false;
  }

  /** もがき（EscapeInputs 回で脱出）。 */
  struggle(): void {
    const s = this.s;
    if (s.stage < MountBeat.Mount || s.stage >= MountBeat.Dismount || this.env.downIsForward()) return;
    this.strugglePulse = 1;
    if (++s.struggles >= 6) {
      this.escaped = true;
      this.begin(MountBeat.Dismount, 0.40);
    }
  }

  private advance(): void {
    const s = this.s;
    switch (s.stage) {
      case MountBeat.Approach:
        this.begin(MountBeat.Mount, 0.68);
        break;
      case MountBeat.Mount:
        if (this.env.downIsForward()) this.begin(MountBeat.Roll, 1.00);
        else this.begin(MountBeat.Windup, 0.53);
        break;
      case MountBeat.Roll:
        this.begin(MountBeat.Windup, 0.53);
        this.beginResettle();
        break;
      case MountBeat.Windup:
        this.begin(MountBeat.Strike, 0.14);
        break;
      case MountBeat.Recover:
        if (s.punches + 1 >= MaxPunches) this.begin(MountBeat.Dismount, 0.42);
        else { s.punches++; this.begin(MountBeat.Windup, 0.30); }
        break;
      case MountBeat.Dismount: {
        const escaped = this.escaped;
        const enemy = this.attacker;
        this.end();
        if (escaped) {
          enemy?.forceStagger(EscapeStun);
          this.env.requestGetUp();
        }
        break;
      }
    }
  }

  /** 1 フレーム進める（Unity の Update）。 */
  update(dt: number, candidates: MountAttacker[]): void {
    const env = this.env;
    if (!env.isDown() || env.isDead() || env.isGettingUp()) { this.resetKnockdown(); return; }
    if (dt <= 0) return;
    this.downTime += dt;
    this.strugglePulse = Mathf.moveTowards(this.strugglePulse, 0, dt * 4);
    this.s.reactionAge += dt;

    if (!this.attacker) {
      if (this.s.stage !== MountBeat.Idle) this.end();
      if (this.downTime >= ApproachSearchDelay && env.now() >= this.nextSearch &&
        !env.getUpRequested() && env.targetRigReady()) {
        this.nextSearch = env.now() + SearchInterval;
        this.findAttacker(candidates);
      }
      return;
    }
    if (!env.targetRigReady() || (this.s.stage >= MountBeat.Mount && env.getUpRequested())) {
      this.end();
      return;
    }
    if (this.s.stage >= MountBeat.Mount && this.s.stage < MountBeat.Dismount && env.strugglePressed()) this.struggle();

    this.s.elapsed += dt;
    if (this.resettling && this.s.stage >= MountBeat.Windup && this.s.stage < MountBeat.Dismount) this.tickResettle(dt);

    if (this.s.stage === MountBeat.Approach) {
      const speed = this.attacker.moveSpeed;
      if (speed <= 0) { this.end(); return; }
      this.s.approachTravel = Math.min(this.s.approachTravel + speed * dt, this.s.approachDistance);
      this.walkToMountSpot();
      if (this.s.approachTravel >= this.s.approachDistance) this.advance();
      return;
    } else if (this.s.stage === MountBeat.Mount) {
      this.moveTowardsPose(this.mountSpot(), this.env.head(), Mathf.inverseLerp(0.04, 0.94, mountProgressOf(this.s)));
    } else if (this.s.stage === MountBeat.Dismount) {
      const feet = this.feetSpot();
      const axis = this.bodyAxis();
      const retreat = this.escaped ? { x: feet.x - axis.x * 0.45, z: feet.z - axis.z * 0.45 } : feet;
      this.moveTowardsPose(retreat, this.env.head(), mountProgressOf(this.s));
    } else if (this.s.stage >= MountBeat.Windup && !this.resettling) {
      this.stayOnMountSpot(dt);
    }
    if (this.s.elapsed >= this.s.duration && this.s.stage !== MountBeat.Strike && this.s.stage !== MountBeat.Roll) this.advance();
  }

  /**
   * 打撃の当たり判定（Unity の LateUpdate）。拳が頭に届いたら実際のダメージを与える。
   * fistDistance は敵の拳から彼女の頭までの距離（呼び出し側の骨から計算）。
   */
  lateUpdate(fistDistance: number, leftPunch: boolean): void {
    if (!this.attacker || this.s.stage === MountBeat.Idle) return;
    if (this.s.stage === MountBeat.Roll && this.s.elapsed >= this.s.duration) { this.advance(); return; }
    if (this.s.stage === MountBeat.Strike && this.s.elapsed >= this.s.duration) {
      if (fistDistance < 0.20) {
        this.impactSide = leftPunch ? -1 : 1;
        this.impactWasLeftPunch = leftPunch;
        this.s.reactionAge = 0;
        this.hasTakenPunch = true;
        const punch = AttackLibrary.light();
        punch.flinch = 0;
        this.env.onPunch?.({ zone: 'face', left: leftPunch, damage: punch.damage });
      }
      this.begin(MountBeat.Recover, 0.33);
    }
  }

  /** 姿勢側が読む MountView（groundMount.ts の純粋関数を束ねる）。 */
  view() {
    const s = this.s;
    return {
      stage: s.stage,
      progress: s.stage === MountBeat.Approach
        ? (s.approachDistance > 0 ? Mathf.inverseLerp(0, s.approachDistance, s.approachTravel) : 0)
        : (s.duration > 0 ? Mathf.clamp01(s.elapsed / s.duration) : 0),
      fear: this.fear(),
      shoulderRoll: Mathf.smoothStep(0, 1, Mathf.inverseLerp(0.20, 0.77, s.duration > 0 ? s.elapsed / s.duration : 0)),
      punchCount: s.punches,
      fatigue: Mathf.clamp01(s.punches / MaxPunches),
      side: s.side,
      downIsForward: this.env.downIsForward(),
    };
  }

  private fear(): number {
    const s = this.s;
    const p = s.duration > 0 ? Mathf.clamp01(s.elapsed / s.duration) : 0;
    switch (s.stage) {
      case MountBeat.Mount: return this.env.downIsForward() ? 0 : Mathf.smoothStep(0, 1, p);
      case MountBeat.Windup:
      case MountBeat.Strike:
      case MountBeat.Recover: return 1;
      case MountBeat.Dismount: return 1 - Mathf.smoothStep(0, 1, p);
      default: return 0;
    }
  }
}

/** Unity の GrappleEscapeStun（脱出時のよろけ）。 */
export const GrappleEscapeStun = EscapeStun;
