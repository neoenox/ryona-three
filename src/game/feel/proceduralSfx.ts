// Feel/ProceduralSfx.cs の移植。効果音の種類・音量・ピッチ揺らぎと、波形生成の共通部。
// 実際の再生（AudioClip / AudioSource）は Web Audio API を注入して使う。
import { Mathf } from '../../unity/math';

/** 手触り用の効果音の種類（C# の SfxId）。 */
export enum SfxId {
  Swing = 0,
  Impact = 1,
  Guard = 2,
  Stagger = 3,
  Break = 4,
  Tell = 5,
  TellHeavy = 6,
  Pipe = 7,
  Step = 8,
  BodyDrop = 9,
  Clear = 10,
  HurtSmall = 11,
  HurtLarge = 12,
  HurtBelly = 13,
  WallSlam = 14,
}

/** サンプリングレート（C# の SampleRate）。 */
export const SampleRate = 44100;
/** 生成した波形のピーク（1 にすると耳に痛い）。 */
export const ClipPeak = 0.9;
/** 同時再生数（2D / 3D）。 */
export const Voices = 6;
export const SpatialVoices = 4;

/** 音ごとの基準音量（C# の Gain 表）。 */
export function gain(id: SfxId): number {
  switch (id) {
    case SfxId.Swing: return 0.38;
    case SfxId.Impact: return 0.95;
    case SfxId.WallSlam: return 1.35;
    case SfxId.Guard: return 0.80;
    case SfxId.Stagger: return 1.00;
    case SfxId.Break: return 1.00;
    case SfxId.Tell: return 0.40;
    case SfxId.TellHeavy: return 0.52;
    case SfxId.Pipe: return 0.95;
    case SfxId.Step: return 0.30;
    case SfxId.BodyDrop: return 0.85;
    case SfxId.Clear: return 0.60;
    case SfxId.HurtSmall: return 0.70;
    case SfxId.HurtLarge: return 0.75;
    case SfxId.HurtBelly: return 0.80;
    default: return 1;
  }
}

/** 同じ音の連打を避けるためのピッチ揺らぎの幅（±比率）。 */
export function pitchJitter(id: SfxId): number {
  switch (id) {
    case SfxId.Step: return 0.09;
    case SfxId.Swing: return 0.07;
    case SfxId.Impact: return 0.05;
    case SfxId.Guard: return 0.05;
    case SfxId.Stagger: return 0.04;
    case SfxId.HurtSmall: return 0.05;
    case SfxId.HurtLarge: return 0.05;
    case SfxId.HurtBelly: return 0.05;
    default: return 0;
  }
}

/** 決定論的なノイズ（C# の Noise(RNG) 相当、範囲 -1..1）。 */
export function noise(seed: number): number {
  // 32bit の LCG（C# の System.Random と同じ系統の簡易版）
  const n = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
  return (n / 4294967295) * 2 - 1;
}

/** 1 次ローパス（C# の `a = 1 - Exp(-2π*cutoff/SampleRate)`）。 */
export function lowPassCoefficient(cutoff: number): number {
  return 1 - Math.exp((-2 * Math.PI * cutoff) / SampleRate);
}

/** バンドパス的な帯域（high - low）。C# の Hurt 系で使う係数。 */
export function bandPassCoefficients(cutoff: number): { high: number; low: number } {
  return {
    high: 1 - Math.exp((-2 * Math.PI * cutoff) / SampleRate),
    low: 1 - Math.exp((-2 * Math.PI * (cutoff * 0.35)) / SampleRate),
  };
}

/**
 * 波形をピーク正規化して返す（C# の ClampWave 相当）。
 * ほぼ無音のときに過大なゲインを掛けないよう scale は 8 で頭を押さえる。
 */
export function normalizeWave(data: Float32Array): Float32Array {
  let max = 0;
  for (let i = 0; i < data.length; i++) max = Math.max(max, Math.abs(data[i]));
  let scale = max > 1e-6 ? ClipPeak / max : 1;
  scale = Math.min(scale, 8);
  const out = new Float32Array(data.length);
  for (let i = 0; i < data.length; i++) out[i] = data[i] * scale;
  return out;
}

/** 再生時に使う音量（マスタ × 音ごとの基準 × 呼び出し側の倍率 × ピッチ揺らぎ）。 */
export function playbackGain(id: SfxId, master: number, volume: number, jitter: number): number {
  return Mathf.clamp01(master) * gain(id) * Math.max(0, volume) * (1 + jitter);
}
