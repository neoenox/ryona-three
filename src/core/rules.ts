// GrappleResistance.cs / EnemyRole.cs / PinOwnerRules.cs / PinballRules.cs / ArenaPlan.cs / WristLockRules.cs の移植。
import { CombatConstants as C } from './combatConstants';

/** C# の string.CompareOrdinal 相当（UTF-16 のコード単位で比べる）。 */
export const compareOrdinal = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

// ---------------------------------------------------------------- 掴み・抵抗

/**
 * 掴まれ方。正面からの「腕を回す掴み」は作らない（背後からのみ成立する）。
 * Pin（押さえつけ）は仕様書 §4.3 の 3 種目。
 */
export enum GrappleKind {
  Back = 0,
  Pin = 1,
  BearHug = 2,
  /** 足取り。逃げる彼女の足首を掴んで転ばせる。 */
  AnkleGrab = 3,
}

/** 掴まれた状態の「もがき」。仕様書 §4.3 の抵抗システム。 */
export class GrappleResistance {
  private readonly requiredInputs: number;
  private _inputCount = 0;
  private _progress = 0;

  constructor(readonly kind: GrappleKind, requiredInputs: number) {
    this.requiredInputs = requiredInputs < 1 ? 1 : requiredInputs;
  }

  get inputCount(): number { return this._inputCount; }
  get progress(): number { return this._progress; }

  /** 必要回数ぶんもがけたか。進捗の足し込みではなく回数で数える（浮動小数の誤差で逃げられなくなるため）。 */
  get isEscaped(): boolean {
    return this._inputCount >= Math.ceil(this.requiredInputs);
  }

  /** 1 回のレバガチャ入力。振りほどけたら true。 */
  registerInput(): boolean {
    if (this.isEscaped) return true;
    this._inputCount++;
    // 脱出判定と同じ切り上げ回数を分母にする（99.9% で逃げられない表示を防ぐ）。
    this._progress = Math.min(1, this._inputCount / Math.ceil(this.requiredInputs));
    return this.isEscaped;
  }
}

/** 必要入力数の算出。スキル「抵抗強化」と腕の損傷を反映する。 */
export const ResistanceMath = {
  /** 足取りの基礎入力回数。真実源は RyonaConfig.Grapple.AnkleMashInputs（ゲーム側が起動時に写す）。 */
  ankleMashInputs: 8,

  baseInputs(kind: GrappleKind): number {
    switch (kind) {
      case GrappleKind.Pin: return C.MashBasePin;
      case GrappleKind.BearHug: return C.MashBaseBearHug;
      case GrappleKind.AnkleGrab: return ResistanceMath.ankleMashInputs;
      default: return C.MashBaseBack;
    }
  },

  /**
   * @param upgradeMultiplier スキル「抵抗強化」で 0.80 を渡す。
   * @param armInjuryValue 腕の部位ダメージ 0..100。腕が傷むほど逃げにくい。
   */
  requiredInputs(kind: GrappleKind, upgradeMultiplier = 1, armInjuryValue = 0): number {
    const t = Math.min(1, Math.max(0, armInjuryValue / C.PartMax));
    const required = ResistanceMath.baseInputs(kind) * (1 + 0.25 * t) * upgradeMultiplier;
    return required < 1 ? 1 : required;
  },
};

// ---------------------------------------------------------------- 敵の役割

/** 敵の役割。背丈で決定的に割り当てる。 */
export enum EnemyRole {
  /** 一番背が高い: 押さえつけ・ベアハッグ・壁拘束・連行 */
  Grappler = 0,
  /** 中間: 手首ロック・膝裏蹴り */
  Tools = 1,
  /** 一番低い: ジャブ・強打が速い */
  Striker = 2,
}

export interface RoleCandidate {
  name: string;
  height: number;
  authoredGrappler?: boolean;
}

export const EnemyRoleRules = {
  HeightEpsilon: 0.0001,

  /** index の敵の役割。背丈（同点は名前）で決め、シーンで掴み役が明示されていればそれを優先する。 */
  roleOf(candidates: readonly RoleCandidate[] | null, index: number): EnemyRole {
    if (!candidates || index < 0 || index >= candidates.length) return EnemyRole.Striker;
    const eps = EnemyRoleRules.HeightEpsilon;
    const name = (c: RoleCandidate) => c.name ?? '';

    let authored = -1;
    for (let i = 0; i < candidates.length; i++) {
      if (!candidates[i].authoredGrappler) continue;
      // 複数いる場合は身長→名前で決め、列挙順に依存させない。
      if (authored < 0 ||
        candidates[i].height > candidates[authored].height + eps ||
        (Math.abs(candidates[i].height - candidates[authored].height) <= eps &&
          compareOrdinal(name(candidates[i]), name(candidates[authored])) < 0))
        authored = i;
    }
    if (authored >= 0) return index === authored ? EnemyRole.Grappler : EnemyRole.Striker;

    const order = candidates.map((_, i) => i).sort((a, b) => {
      const diff = candidates[b].height - candidates[a].height;
      if (Math.abs(diff) > eps) return diff > 0 ? 1 : -1;
      return compareOrdinal(name(candidates[a]), name(candidates[b]));
    });
    const rank = order.indexOf(index);
    if (rank === 0) return EnemyRole.Grappler;
    if (rank === 1 && candidates.length === 3) return EnemyRole.Tools;
    return EnemyRole.Striker;
  },
};

// ---------------------------------------------------------------- 押さえつけ担当

export interface PinCandidate {
  /** シーン上の名前。同点の決定にだけ使う。 */
  name: string;
  /** 背丈（m）。 */
  height: number;
  /** シーンで押さえつけ担当として指定されているか。 */
  canPin: boolean;
}

/** 押さえつけ担当を 1 体だけ決める。列挙順に依存しない（CanPin → 背丈 → 名前の序数順）。 */
export const PinOwnerRules = {
  HeightEpsilon: 0.0001,

  /** 選ばれた候補の添字。候補が無ければ -1。 */
  pick(candidates: readonly PinCandidate[] | null): number {
    if (!candidates || candidates.length === 0) return -1;
    const hasAuthored = candidates.some(c => c.canPin);
    let best = -1;
    for (let i = 0; i < candidates.length; i++) {
      const candidate = candidates[i];
      if (hasAuthored && !candidate.canPin) continue;
      if (best < 0) { best = i; continue; }
      const current = candidates[best];
      const diff = candidate.height - current.height;
      const taller = diff > PinOwnerRules.HeightEpsilon;
      const sameHeightButEarlierName =
        Math.abs(diff) <= PinOwnerRules.HeightEpsilon && compareOrdinal(candidate.name ?? '', current.name ?? '') < 0;
      if (taller || sameHeightButEarlierName) best = i;
    }
    return best;
  },
};

// ---------------------------------------------------------------- 挟み撃ちの突き飛ばし（ピンポン）

/** 踏みとどまり入力の判定。 */
export enum PinballTiming {
  TooEarly = 0,
  InWindow = 1,
  TooLate = 2,
  RoundClosed = 3,
}

export class PinballRules {
  readonly rounds: number;
  readonly baseDistance: number;
  readonly distanceGain: number;
  readonly baseSpeed: number;
  readonly speedGain: number;
  readonly windowHalfSeconds: number;
  readonly windowNarrowing: number;

  constructor(rounds: number, baseDistance: number, distanceGain: number,
    baseSpeed: number, speedGain: number, windowHalfSeconds: number, windowNarrowing: number) {
    this.rounds = Math.max(1, rounds);
    this.baseDistance = Math.max(0, baseDistance);
    this.distanceGain = Math.max(0, distanceGain);
    this.baseSpeed = Math.max(0.1, baseSpeed);
    this.speedGain = Math.max(0, speedGain);
    this.windowHalfSeconds = Math.max(0.01, windowHalfSeconds);
    this.windowNarrowing = Math.max(0, windowNarrowing);
  }

  static get default(): PinballRules {
    return new PinballRules(3, 1.15, 0.18, 3.2, 0.5, 0.12, 0.02);
  }

  /** 0 始まりの往復で飛ぶ距離（m）。 */
  distanceOf(round: number): number { return this.baseDistance + this.distanceGain * Math.max(0, round); }

  /** 0 始まりの往復の速さ（m/s）。 */
  speedOf(round: number): number { return this.baseSpeed + this.speedGain * Math.max(0, round); }

  /** 往復ごとに狭まる受け止め窓の半幅（秒）。 */
  halfWindowOf(round: number): number {
    return Math.max(0.03, this.windowHalfSeconds - this.windowNarrowing * Math.max(0, round));
  }

  /** 入力時刻と受け止め時刻の差から判定する。 */
  judge(inputTime: number, catchTime: number, round: number): PinballTiming {
    if (round < 0 || round >= this.rounds) return PinballTiming.RoundClosed;
    const delta = inputTime - catchTime;
    const half = this.halfWindowOf(round);
    if (delta < -half) return PinballTiming.TooEarly;
    if (delta > half) return PinballTiming.TooLate;
    return PinballTiming.InWindow;
  }

  isFinal(round: number): boolean { return round >= this.rounds - 1; }
}

// ---------------------------------------------------------------- アリーナ配置

/**
 * ウェーブ（アリーナ）の配置。1 アリーナに wavesPerArena 波。中心は startX から pitch ずつ並ぶ。
 * 最後のアリーナを超える波（無限モード）は最後のアリーナに留まる。
 */
export class ArenaPlan {
  readonly pitch: number;
  readonly wavesPerArena: number;
  readonly arenaCount: number;

  constructor(readonly startX: number, pitch: number, wavesPerArena: number, arenaCount: number) {
    this.pitch = pitch > 0 ? pitch : 10;
    this.wavesPerArena = Math.max(1, wavesPerArena);
    this.arenaCount = Math.max(1, arenaCount);
  }

  static get default(): ArenaPlan {
    return new ArenaPlan(-6, 10, 2, 5);
  }

  /** アリーナ arena（0 始まり）の中心 X。 */
  centerOf(arena: number): number { return this.startX + Math.max(0, arena) * this.pitch; }

  /** 波番号（1 始まり）が属するアリーナ。最後を超える場合は最後に留まる。 */
  arenaOf(wave: number): number {
    // C# の int 除算（0 方向への切り捨て）
    const index = Math.trunc((Math.max(1, wave) - 1) / this.wavesPerArena);
    return Math.min(index, this.arenaCount - 1);
  }

  /** この波が最後のアリーナか（無限モードで留まるか）。 */
  isLastArenaOf(wave: number): boolean { return this.arenaOf(wave) >= this.arenaCount - 1; }

  /** 敵が入ってくる X。アリーナ右端の少し外。 */
  entryX(arena: number, screenHalfWidth: number, extra: number): number {
    return this.centerOf(arena) + Math.max(0, screenHalfWidth) + Math.max(0, extra);
  }
}

// ---------------------------------------------------------------- 手首ロック

/** 手首ロック（拘束リング）の純粋ルール。 */
export class WristLockRules {
  readonly durationSeconds: number;
  readonly inputsToBreak: number;
  readonly moveScale: number;
  readonly escapeNeedScale: number;
  readonly cooldownSeconds: number;
  readonly graceSeconds: number;

  constructor(durationSeconds: number, inputsToBreak: number, moveScale: number,
    escapeNeedScale: number, cooldownSeconds: number, graceSeconds: number) {
    this.durationSeconds = durationSeconds > 0 ? durationSeconds : 4;
    this.inputsToBreak = inputsToBreak > 0 ? inputsToBreak : 8;
    this.moveScale = moveScale > 0 ? moveScale : 0.7;
    this.escapeNeedScale = escapeNeedScale > 0 ? escapeNeedScale : 1.3;
    this.cooldownSeconds = cooldownSeconds > 0 ? cooldownSeconds : 25;
    this.graceSeconds = graceSeconds > 0 ? graceSeconds : 1.5;
  }

  static get default(): WristLockRules {
    return new WristLockRules(4, 8, 0.7, 1.3, 25, 1.5);
  }

  isBroken(inputs: number): boolean { return inputs >= this.inputsToBreak; }
  isExpired(elapsed: number): boolean { return elapsed >= this.durationSeconds; }
  /** endedAt = -1 は「まだ一度も解除していない」のセンチネル。0 は時刻として有効なので使わない。 */
  isInGrace(now: number, endedAt: number): boolean { return endedAt >= 0 && now - endedAt < this.graceSeconds; }
  canAttach(now: number, endedAt: number, grappled: boolean, down: boolean): boolean {
    return !grappled && !down && !this.isInGrace(now, endedAt) &&
      (endedAt < 0 || now - endedAt >= this.cooldownSeconds);
  }
  scaledEscapeNeed(need: number): number { return need * this.escapeNeedScale; }
}
