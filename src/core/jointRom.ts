// JointRom.cs の移植。人体の関節の可動域テーブルと、逸脱の判定・集計。

/** 可動域チェックの対象にする関節。左右は JointSide で分ける。 */
export enum JointId {
  /** ひじ。屈曲 0〜145°（0 = 伸展）。負は逆方向へ曲がっている。 */
  Elbow = 0,
  /** ひざ。屈曲 0〜150°（0 = 伸展）。負は逆方向へ曲がっている。 */
  Knee = 1,
  /** 股関節の前後。正 = 腿を前へ上げる。 */
  HipFlexion = 2,
  /** 股関節の開き。正 = 外へ開く。左右とも外転を正にそろえる。 */
  HipAbduction = 3,
  /** 肩の前後。正 = 腕を前へ上げる。 */
  ShoulderFlexion = 4,
  /** 肩の開き。正 = 腕を横へ上げる。左右とも外転を正にそろえる。 */
  ShoulderAbduction = 5,
  /** 体幹の前後。正 = 前へ折る。 */
  SpinePitch = 6,
  /** 体幹のひねり。 */
  SpineYaw = 7,
  /** 体幹の側屈。 */
  SpineRoll = 8,
  /** 首の前後。正 = うつむく。 */
  NeckPitch = 9,
  /** 首のひねり。 */
  NeckYaw = 10,
  /** 首の側屈。 */
  NeckRoll = 11,
}

/** 関節の左右。体幹・首は Center。 */
export enum JointSide {
  Center = 0,
  Left = 1,
  Right = 2,
}

/** 可動域チェックの判定。 */
export enum JointRomVerdict {
  /** 人の可動域（＋余裕）に収まっている。 */
  Within = 0,
  /** 曲げすぎ。 */
  OverFlexed = 1,
  /** 逆方向へ曲がっている。 */
  ReverseBend = 2,
}

/**
 * 1 関節ぶんの人の可動域（度）。min / max は解剖学的なおおよその可動域、
 * slackLow / slackHigh は手続きアニメの誇張を許す「超えてから警告するまで」の余裕。
 */
export class JointLimit {
  constructor(
    readonly id: JointId,
    readonly label: string,
    readonly min: number,
    readonly max: number,
    readonly slackLow: number,
    readonly slackHigh: number,
  ) {}

  /** これより小さい角度で警告する。 */
  get warnBelow(): number { return this.min - this.slackLow; }
  /** これより大きい角度で警告する。 */
  get warnAbove(): number { return this.max + this.slackHigh; }
  /** 表示用の可動域（例: 「0〜145°」）。 */
  get rangeText(): string { return `${this.min.toFixed(0)}〜${this.max.toFixed(0)}°`; }
}

const StandardSlack = 10;

// JointId の数値がそのまま添字になるように並べる（テストで検査している）。
const JointTable: readonly JointLimit[] = [
  // ひじ・ひざは「0 = まっすぐ」。逆曲がりは負で来るので下限側の余裕を広めに取る。
  new JointLimit(JointId.Elbow, 'ひじ', 0, 145, 20, StandardSlack),
  new JointLimit(JointId.Knee, 'ひざ', 0, 150, 20, StandardSlack),
  new JointLimit(JointId.HipFlexion, '股関節(曲げ)', -25, 120, 15, StandardSlack),
  new JointLimit(JointId.HipAbduction, '股関節(開き)', -30, 50, StandardSlack, 20),
  new JointLimit(JointId.ShoulderFlexion, '肩(前後)', -70, 180, 25, 15),
  new JointLimit(JointId.ShoulderAbduction, '肩(開き)', -45, 180, 15, 15),
  // 体幹は胸を腰から見た角度。実際の脊柱の曲がりは姿勢パラメータより大きく出るので上限は広め。
  new JointLimit(JointId.SpinePitch, '体幹(前後)', -35, 90, 15, 20),
  new JointLimit(JointId.SpineYaw, '体幹(ひねり)', -50, 50, 20, 20),
  new JointLimit(JointId.SpineRoll, '体幹(左右)', -45, 45, 15, 15),
  new JointLimit(JointId.NeckPitch, '首(前後)', -60, 50, 15, 15),
  new JointLimit(JointId.NeckYaw, '首(ひねり)', -80, 80, 15, 15),
  new JointLimit(JointId.NeckRoll, '首(左右)', -45, 45, 15, 15),
];

/** 人体の主要な関節の可動域テーブル（リハビリ系の一般的な ROM 値を丸めたもの）。 */
export const HumanJointLimits = {
  StandardSlack,
  all: JointTable,
  get count(): number { return JointTable.length; },

  of(joint: JointId): JointLimit {
    const limit = Number.isInteger(joint) ? JointTable[joint] : undefined;
    if (!limit) throw new RangeError(`未定義の関節です: ${joint}`);
    return limit;
  },

  isKnown(joint: JointId): boolean {
    return Number.isInteger(joint) && joint >= 0 && joint < JointTable.length;
  },
};

/** 1 回ぶんの関節角度の計測結果。JointRom.read で作る。 */
export class JointRomReading {
  constructor(
    readonly joint: JointId,
    readonly side: JointSide,
    /** 測った角度（度）。 */
    readonly degrees: number,
    readonly limit: JointLimit,
  ) {}

  get isViolation(): boolean { return this.verdict !== JointRomVerdict.Within; }

  get verdict(): JointRomVerdict {
    if (this.degrees > this.limit.warnAbove) return JointRomVerdict.OverFlexed;
    if (this.degrees < this.limit.warnBelow) return JointRomVerdict.ReverseBend;
    return JointRomVerdict.Within;
  }

  /** 警告のしきい値をどれだけ超えたか（度）。正常なら 0。 */
  get excess(): number {
    if (this.degrees > this.limit.warnAbove) return this.degrees - this.limit.warnAbove;
    if (this.degrees < this.limit.warnBelow) return this.limit.warnBelow - this.degrees;
    return 0;
  }

  /** ログ用の説明（例: 「右ひざ 168°（可動域 0〜150°・曲げすぎ）」）。 */
  describe(): string {
    return `${JointRom.sideName(this.side)}${this.limit.label} ${this.degrees.toFixed(0)}°` +
      `（可動域 ${this.limit.rangeText}・${JointRom.verdictName(this.verdict)}）`;
  }
}

export const JointRom = {
  read: (joint: JointId, side: JointSide, degrees: number) =>
    new JointRomReading(joint, side, degrees, HumanJointLimits.of(joint)),

  sideName: (side: JointSide) => (side === JointSide.Left ? '左' : side === JointSide.Right ? '右' : ''),

  verdictName: (v: JointRomVerdict) =>
    v === JointRomVerdict.OverFlexed ? '曲げすぎ' : v === JointRomVerdict.ReverseBend ? '逆方向' : '正常',
};

/** 関節ごとの「最悪値」と逸脱回数を貯める集計。1 フレームに何十件出ても関節ごとに 1 件に畳む。 */
export class JointRomTally {
  private readonly worst = new Map<number, JointRomReading>();
  private readonly counts = new Map<number, number>();
  private _violationSamples = 0;
  private _worstOverall: JointRomReading | null = null;

  get violationSamples(): number { return this._violationSamples; }
  get trackedKeys(): number { return this.worst.size; }
  get worstReadings(): JointRomReading[] { return [...this.worst.values()]; }
  get worstOverall(): JointRomReading | null { return this._worstOverall; }

  add(reading: JointRomReading): void {
    if (!reading.isViolation) return;
    this._violationSamples++;
    const key = keyOf(reading.joint, reading.side);
    this.counts.set(key, (this.counts.get(key) ?? 0) + 1);
    const w = this.worst.get(key);
    if (!w || reading.excess > w.excess) this.worst.set(key, reading);
    if (!this._worstOverall || reading.excess > this._worstOverall.excess) this._worstOverall = reading;
  }

  countOf(joint: JointId, side: JointSide): number {
    return this.counts.get(keyOf(joint, side)) ?? 0;
  }

  /** この関節の最悪値（逸脱していなければ undefined）。C# の TryGetWorst に当たる。 */
  worstOf(joint: JointId, side: JointSide): JointRomReading | undefined {
    return this.worst.get(keyOf(joint, side));
  }

  clear(): void {
    this.worst.clear();
    this.counts.clear();
    this._violationSamples = 0;
    this._worstOverall = null;
  }
}

const keyOf = (joint: JointId, side: JointSide) => joint * 3 + side;

/** 1 件の関節警告。表示は呼び出し側が行う（このファイルは判定と重複抑止だけを持つ）。 */
export interface JointWarningEvent {
  /** 警告の出た対象（'player' / 'enemy0' など、呼び出し側が付けるラベル）。 */
  readonly subject: string;
  readonly reading: JointRomReading;
  readonly atSeconds: number;
  /** 同じ関節の何回目の警告か（1 = 初回）。 */
  readonly times: number;
  /** 表示用（例: 「enemy0 右ひざ 180°（可動域 0〜150°・曲げすぎ）」）。 */
  readonly message: string;
}

/** 警告の重複抑止。1 つの逸脱が続いている間は 1 回だけ出す。 */
export interface JointRomWarningOptions {
  /** 再警告までの秒数。既定 1.5 秒。回復（可動域内に戻る）したら即座に再警告できる。 */
  cooldownSeconds?: number;
  /** true なら同じ関節は 1 回きり（clear するまで再警告しない）。 */
  oncePerJoint?: boolean;
}

/** 関節逸脱の警告を、対象 × 関節 × 左右ごとに畳んで出す。副作用は持たない。 */
export class JointRomWarnings {
  private readonly last = new Map<string, { at: number; times: number }>();

  constructor(private readonly options: JointRomWarningOptions = {}) {}

  /**
   * 1 フレームぶんの計測を渡し、このフレームで新しく警告すべきものだけ返す。
   * 同じ関節が継続して逸脱している間はクールダウンで黙り、可動域内へ戻ると状態を捨てる。
   */
  report(subject: string, readings: readonly JointRomReading[], atSeconds = 0): JointWarningEvent[] {
    const events: JointWarningEvent[] = [];
    const active = new Set<string>();
    const cooldown = this.options.cooldownSeconds ?? 1.5;
    const once = this.options.oncePerJoint === true;

    for (const reading of readings) {
      if (!reading.isViolation) continue;
      const key = warningKey(subject, reading.joint, reading.side);
      active.add(key);
      const prev = this.last.get(key);
      if (prev && (once || (atSeconds >= prev.at && atSeconds - prev.at < cooldown))) continue;
      const event: JointWarningEvent = {
        subject, reading, atSeconds, times: (prev?.times ?? 0) + 1,
        message: `${subject} ${reading.describe()}`,
      };
      events.push(event);
      this.last.set(key, { at: atSeconds, times: event.times });
    }

    // 回復した関節の状態を消す（同じ関節が別の局面で曲がり直したら、すぐ警告するため）。
    const prefix = `${subject}\u0000`;
    for (const key of [...this.last.keys()]) {
      if (key.startsWith(prefix) && !active.has(key)) this.last.delete(key);
    }
    return events;
  }

  /** 同じ関節をこれまでに何回警告したか。 */
  timesOf(subject: string, joint: JointId, side: JointSide): number {
    return this.last.get(warningKey(subject, joint, side))?.times ?? 0;
  }

  /** subject を指定するとその対象だけ、省略すると全部の警告履歴を捨てる。 */
  clear(subject?: string): void {
    if (subject === undefined) { this.last.clear(); return; }
    const prefix = `${subject}\u0000`;
    for (const key of [...this.last.keys()]) if (key.startsWith(prefix)) this.last.delete(key);
  }
}

const warningKey = (subject: string, joint: JointId, side: JointSide) => `${subject}\u0000${joint}/${side}`;
