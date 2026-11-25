// Feel/ProceduralSfx.cs の移植のテスト。期待値は C# の表・定数から出した。
import { describe, expect, test } from 'vitest';
import {
  SfxId, SampleRate, ClipPeak, Voices, SpatialVoices, gain, pitchJitter,
  noise, lowPassCoefficient, bandPassCoefficients, normalizeWave, playbackGain,
} from '../../src/game/feel/proceduralSfx';

describe('効果音の定義', () => {
  test('SfxId は C# の並びどおり', () => {
    expect(SfxId.Swing).toBe(0);
    expect(SfxId.Impact).toBe(1);
    expect(SfxId.Tell).toBe(5);
    expect(SfxId.WallSlam).toBe(14);
  });

  test('定数（44.1kHz・ピーク 0.9・ボイス 6/4）', () => {
    expect(SampleRate).toBe(44100);
    expect(ClipPeak).toBeCloseTo(0.9, 6);
    expect(Voices).toBe(6);
    expect(SpatialVoices).toBe(4);
  });

  test('音量の表（Swing は 3dB 下、WallSlam は 1.35、Step 0.30）', () => {
    expect(gain(SfxId.Swing)).toBeCloseTo(0.38, 6);
    expect(gain(SfxId.Impact)).toBeCloseTo(0.95, 6);
    expect(gain(SfxId.WallSlam)).toBeCloseTo(1.35, 6);
    expect(gain(SfxId.Stagger)).toBeCloseTo(1.00, 6);
    expect(gain(SfxId.Step)).toBeCloseTo(0.30, 6);
    expect(gain(SfxId.HurtBelly)).toBeCloseTo(0.80, 6);
  });

  test('ピッチ揺らぎは Step が最大、Impact は 0.05、Clear は 0', () => {
    expect(pitchJitter(SfxId.Step)).toBeCloseTo(0.09, 6);
    expect(pitchJitter(SfxId.Swing)).toBeCloseTo(0.07, 6);
    expect(pitchJitter(SfxId.Impact)).toBeCloseTo(0.05, 6);
    expect(pitchJitter(SfxId.Clear)).toBe(0);
  });
});

describe('波形生成の共通部', () => {
  test('ノイズは -1..1 の決定論値', () => {
    for (let i = 0; i < 20; i++) {
      const v = noise(i);
      expect(v).toBeGreaterThanOrEqual(-1);
      expect(v).toBeLessThanOrEqual(1);
      expect(noise(i)).toBe(v);
    }
  });

  test('ローパス係数は C# の式どおり', () => {
    expect(lowPassCoefficient(1100)).toBeCloseTo(1 - Math.exp((-2 * Math.PI * 1100) / 44100), 9);
    const b = bandPassCoefficients(1100);
    expect(b.low).toBeCloseTo(1 - Math.exp((-2 * Math.PI * (1100 * 0.35)) / 44100), 9);
  });

  test('正規化するとピークが 0.9（無音ならそのまま）', () => {
    const loud = new Float32Array([0.5, -1, 0.25]);
    const out = normalizeWave(loud);
    expect(Math.max(...Array.from(out).map(Math.abs))).toBeCloseTo(ClipPeak, 6);
    const silent = normalizeWave(new Float32Array(4));
    expect(Array.from(silent).every(v => v === 0)).toBe(true);
  });

  test('正規化のゲインは 8 で頭を押さえる', () => {
    const tiny = new Float32Array([0.01, -0.01]);
    const out = normalizeWave(tiny);
    expect(Math.max(...Array.from(out).map(Math.abs))).toBeCloseTo(0.08, 6);
  });

  test('再生音量は master × gain × volume × (1+jitter)', () => {
    expect(playbackGain(SfxId.Impact, 0.4, 1, 0)).toBeCloseTo(0.4 * 0.95, 6);
    expect(playbackGain(SfxId.Impact, 0.4, 0.5, 0.05)).toBeCloseTo(0.4 * 0.95 * 0.5 * 1.05, 6);
    expect(playbackGain(SfxId.Impact, 2, 1, 0)).toBeLessThanOrEqual(1);
  });
});
