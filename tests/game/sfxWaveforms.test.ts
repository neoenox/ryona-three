// Feel/ProceduralSfx.cs の波形合成のテスト。期待値は C# の式・定数から出した。
import { describe, expect, test } from 'vitest';
import { SfxId, SampleRate, ClipPeak } from '../../src/game/feel/proceduralSfx';
import {
  newBuffer, fadeEdges, normalize, finish, buildSwing, buildImpact, buildWallSlam,
  buildGuard, buildStagger, buildBreak, buildPipe, buildStep, buildBodyDrop,
  buildTell, buildClear, buildAllWaveforms,
} from '../../src/game/feel/sfxWaveforms';

function measure(data: Float32Array) {
  let peak = 0, sumSq = 0, crossings = 0;
  for (let i = 0; i < data.length; i++) {
    peak = Math.max(peak, Math.abs(data[i]));
    sumSq += data[i] * data[i];
    if (i > 0 && (data[i - 1] <= 0) !== (data[i] <= 0)) crossings++;
  }
  return { peak, rms: Math.sqrt(sumSq / data.length), brightness: crossings / Math.max(1, data.length - 1) };
}

describe('波形の補助', () => {
  test('長さは seconds * 44100（最小 1）', () => {
    expect(newBuffer(0.1).length).toBe(Math.ceil(0.1 * SampleRate));
    expect(newBuffer(0).length).toBe(1);
  });

  test('FadeEdges で両端が 0 になる', () => {
    const d = new Float32Array(1000).fill(1);
    fadeEdges(d, 0.01);
    expect(d[0]).toBe(0);
    expect(d[999]).toBe(0);
    expect(d[500]).toBe(1);
  });

  test('Normalize で peak が 0.9（ほぼ無音はそのまま、ゲイン 8 上限）', () => {
    const d = new Float32Array([0.2, -0.5, 0.1]);
    normalize(d);
    expect(measure(d).peak).toBeCloseTo(ClipPeak, 6);
    const silent = new Float32Array(10);
    normalize(silent);
    expect(measure(silent).peak).toBe(0);
  });
});

describe('各効果音の波形', () => {
  const cases: [string, () => Float32Array, number][] = [
    ['Swing', buildSwing, 0.14],
    ['Impact', buildImpact, 0.16],
    ['WallSlam', buildWallSlam, 0.44],
    ['Guard', buildGuard, 0.11],
    ['Stagger', buildStagger, 0.22],
    ['Break', buildBreak, 0.25],
    ['Pipe', buildPipe, 0.42],
    ['Step', buildStep, 0.07],
    ['BodyDrop', buildBodyDrop, 0.45],
    ['Clear', buildClear, 0.95],
  ];
  for (const [name, build, seconds] of cases) {
    test(`${name}: 長さとピークが C# どおり（無音でない）`, () => {
      const data = build();
      expect(data.length).toBe(Math.ceil(seconds * SampleRate));
      const m = measure(data);
      expect(m.peak).toBeCloseTo(ClipPeak, 5);
      expect(m.rms).toBeGreaterThan(0.001);
      expect(data[0]).toBeCloseTo(0, 3);
      expect(data[data.length - 1]).toBeCloseTo(0, 3);
    });
  }

  test('Tell は from/to のカットオフと踏み込み周波数で明るさが変わる', () => {
    const small = buildTell(0.34, 900, 3400, 72, 0.30, 11011);
    const heavy = buildTell(0.52, 420, 1800, 48, 0.55, 12012);
    expect(small.length).toBeLessThan(heavy.length);
    expect(measure(small).brightness).toBeGreaterThan(measure(heavy).brightness);
  });

  test('BuildAllWaveforms は声以外 12 種を作る', () => {
    const clips = buildAllWaveforms();
    expect(clips.size).toBe(12);
    expect(clips.has(SfxId.Swing)).toBe(true);
    expect(clips.has(SfxId.TellHeavy)).toBe(true);
    expect(clips.has(SfxId.Clear)).toBe(true);
    expect(clips.has(SfxId.HurtSmall)).toBe(false); // 録音素材
  });

  test('波形は決定論的（同じ seed なら同じサンプル）', () => {
    const a = buildImpact(), b = buildImpact();
    expect(Array.from(a).slice(0, 100)).toEqual(Array.from(b).slice(0, 100));
  });
});
