// BodyOverlap.cs の移植。2 キャラクターの体（部位ごとのカプセル）の食い込みを測る純粋幾何。

/** 重なり判定の対象にする体の部位（1 キャラクターあたり 10 本のカプセル）。 */
export enum OverlapPart {
  Torso = 0,
  Head = 1,
  UpperArmL = 2,
  UpperArmR = 3,
  ForearmL = 4,
  ForearmR = 5,
  ThighL = 6,
  ThighR = 7,
  ShinL = 8,
  ShinR = 9,
}

/** エンジン非依存の 3 次元ベクトル（three.js の Vector3 とも構造的に互換）。 */
export interface BodyVec3 {
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

export const vec3 = (x: number, y: number, z: number): BodyVec3 => ({ x, y, z });
const sub = (a: BodyVec3, b: BodyVec3) => vec3(a.x - b.x, a.y - b.y, a.z - b.z);
const add = (a: BodyVec3, b: BodyVec3) => vec3(a.x + b.x, a.y + b.y, a.z + b.z);
const scale = (a: BodyVec3, s: number) => vec3(a.x * s, a.y * s, a.z * s);
const dot = (a: BodyVec3, b: BodyVec3) => a.x * b.x + a.y * b.y + a.z * b.z;
const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);

/** 体の 1 部位を表すカプセル（線分 start〜end と半径 radius）。 */
export interface BodyCapsule {
  readonly part: OverlapPart;
  readonly start: BodyVec3;
  readonly end: BodyVec3;
  readonly radius: number;
}

export const capsule = (part: OverlapPart, start: BodyVec3, end: BodyVec3, radius: number): BodyCapsule =>
  ({ part, start, end, radius });

/** 部位ごとの日本語名と、身長 1.0 あたりの標準半径。 */
export const BodyPartSpecs = {
  labels: ['胴', '頭', '左二の腕', '右二の腕', '左前腕', '右前腕', '左太もも', '右太もも', '左すね', '右すね'] as const,

  // EnemyFigure.Build の実寸をベースに、楕円断面・肉付きを踏まえた有効半径を身長比で置く。
  heightRatios: [
    0.070, // Torso（密着誤検知を避けるためやや薄め）
    0.058, // Head
    0.028, 0.028, // UpperArm
    0.024, 0.024, // Forearm
    0.042, 0.042, // Thigh
    0.032, 0.032, // Shin
  ] as const,

  get count(): number { return BodyPartSpecs.labels.length; },

  labelOf(part: OverlapPart): string {
    const label = BodyPartSpecs.labels[part];
    if (label === undefined) throw new RangeError(`未定義の部位です: ${part}`);
    return label;
  },

  radiusForHeight(part: OverlapPart, heightMeters: number): number {
    const ratio = BodyPartSpecs.heightRatios[part];
    if (ratio === undefined) throw new RangeError(`未定義の部位です: ${part}`);
    return Math.max(0.01, heightMeters) * ratio;
  },
};

/** 2 キャラクターの部位ペア 1 組についての重なり計測結果。 */
export class BodyOverlapReading {
  readonly subjectA: string;
  readonly subjectB: string;

  constructor(
    subjectA: string | null, readonly partA: OverlapPart,
    subjectB: string | null, readonly partB: OverlapPart,
    /** カプセル表面同士が食い込んでいる深さ（m）。離れていれば負。 */
    readonly penetrationMeters: number,
    /** 接触・拘束の演出として許容するめり込みの余裕（m）。 */
    readonly slackMeters: number,
  ) {
    this.subjectA = subjectA ?? 'A';
    this.subjectB = subjectB ?? 'B';
  }

  /** 許容を超えた超過量（m）。違反していなければ 0。 */
  get excessMeters(): number {
    return this.penetrationMeters > this.slackMeters ? this.penetrationMeters - this.slackMeters : 0;
  }

  /** 許容を超える重なりが起きているか。 */
  get isViolation(): boolean {
    return this.penetrationMeters > this.slackMeters;
  }

  /** ログ用の説明（例: 「プレイヤーの胴 ↔ 敵1の胴 が 8.2cm 重なり（許容 4.0cm・4.2cm 超過）」）。 */
  describe(): string {
    const cm = (m: number) => (m * 100).toFixed(1);
    return `${this.subjectA}の${BodyPartSpecs.labelOf(this.partA)} ↔ ${this.subjectB}の${BodyPartSpecs.labelOf(this.partB)} ` +
      `が ${cm(this.penetrationMeters)}cm 重なり（許容 ${cm(this.slackMeters)}cm・${cm(this.excessMeters)}cm 超過）`;
  }
}

/** 既定の許容めり込み余裕（m）。表面が触れ合う程度（〜4cm）は許し、深い重なりだけを警告する。 */
const DefaultSlackMeters = 0.04;

export const BodyOverlap = {
  DefaultSlackMeters,

  /** 2 つのカプセルのめり込み量を測る。 */
  measure(subjectA: string, a: BodyCapsule, subjectB: string, b: BodyCapsule,
    slackMeters = DefaultSlackMeters): BodyOverlapReading {
    const centerDistance = BodyOverlap.segmentSegmentDistance(a.start, a.end, b.start, b.end);
    const penetration = a.radius + b.radius - centerDistance;
    return new BodyOverlapReading(subjectA, a.part, subjectB, b.part, penetration, slackMeters);
  },

  /** 2 つの線分 AB と CD の最短距離（m）。どちらかが点に縮退していても正しく計算する。 */
  segmentSegmentDistance(a: BodyVec3, b: BodyVec3, c: BodyVec3, d: BodyVec3): number {
    const Eps = 1e-8;
    const d1 = sub(b, a);
    const d2 = sub(d, c);
    const r = sub(a, c);
    const len1Sq = dot(d1, d1);
    const len2Sq = dot(d2, d2);
    let s: number;
    let t: number;

    if (len1Sq <= Eps && len2Sq <= Eps) return Math.sqrt(dot(r, r));

    if (len1Sq <= Eps) {
      s = 0;
      t = clamp01(dot(d2, r) / len2Sq);
    } else {
      const cDot = dot(d1, r);
      if (len2Sq <= Eps) {
        t = 0;
        s = clamp01(-cDot / len1Sq);
      } else {
        const bDot = dot(d1, d2);
        const fDot = dot(d2, r);
        const denom = len1Sq * len2Sq - bDot * bDot;
        s = denom > Eps ? clamp01((bDot * fDot - cDot * len2Sq) / denom) : 0;
        t = (bDot * s + fDot) / len2Sq;
        if (t < 0) {
          t = 0;
          s = clamp01(-cDot / len1Sq);
        } else if (t > 1) {
          t = 1;
          s = clamp01((bDot - cDot) / len1Sq);
        }
      }
    }

    const p1 = add(a, scale(d1, s));
    const p2 = add(c, scale(d2, t));
    const diff = sub(p1, p2);
    return Math.sqrt(dot(diff, diff));
  },
};

/** 重なり違反の最悪値と延べ回数を（キャラA, 部位A, キャラB, 部位B）ごとに記録する集計器。 */
export class BodyOverlapTally {
  private readonly worst = new Map<string, BodyOverlapReading>();
  private readonly counts = new Map<string, number>();
  private _violationSamples = 0;
  private _worstOverall: BodyOverlapReading | null = null;

  get trackedPairs(): number { return this.worst.size; }
  get violationSamples(): number { return this._violationSamples; }
  get worstReadings(): BodyOverlapReading[] { return [...this.worst.values()]; }
  get worstOverall(): BodyOverlapReading | null { return this._worstOverall; }

  add(reading: BodyOverlapReading): void {
    if (!reading.isViolation) return;
    this._violationSamples++;
    const key = BodyOverlapTally.keyOf(reading);
    this.counts.set(key, (this.counts.get(key) ?? 0) + 1);
    const w = this.worst.get(key);
    if (!w || reading.excessMeters > w.excessMeters) this.worst.set(key, reading);
    if (!this._worstOverall || reading.excessMeters > this._worstOverall.excessMeters) this._worstOverall = reading;
  }

  countOf(reading: BodyOverlapReading): number {
    return this.counts.get(BodyOverlapTally.keyOf(reading)) ?? 0;
  }

  clear(): void {
    this.worst.clear();
    this.counts.clear();
    this._violationSamples = 0;
    this._worstOverall = null;
  }

  /** A/B の入れ替えも区別するキー。 */
  static keyOf(r: BodyOverlapReading): string {
    return `${r.subjectA}:${r.partA}|${r.subjectB}:${r.partB}`;
  }
}
