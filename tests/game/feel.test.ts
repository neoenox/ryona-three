// Feel/HitStop.cs / CameraShake.cs の移植のテスト。期待値は C# の式・定数から出した。
import * as THREE from 'three';
import { describe, expect, test } from 'vitest';
import { HitStop, type HitStopEnv } from '../../src/game/feel/hitStop';
import { CameraShake, perlinNoise } from '../../src/game/feel/cameraShake';

function env() {
  const state = { scale: 1, paused: false, title: false };
  const e: HitStopEnv = {
    timeScale: () => state.scale,
    setTimeScale: v => { state.scale = v; },
    isPaused: () => state.paused,
    hasTitleGate: () => state.title,
  };
  return { state, e };
}

describe('HitStop', () => {
  test('play で timeScale を 0 にし、unscaled 秒で復帰する', () => {
    const { e, state } = env();
    const h = new HitStop(e);
    h.play(0.1);
    expect(h.isActive).toBe(true);
    expect(state.scale).toBe(0);
    expect(h.tick(0.05)).toBe(true);
    expect(h.tick(0.06)).toBe(false);
    h.restoreNow();
    expect(state.scale).toBe(1);
  });

  test('連打では残り時間の長い方を採用する', () => {
    const { e } = env();
    const h = new HitStop(e);
    h.play(0.1);
    h.play(0.05);
    expect(h.tick(0.08)).toBe(true); // 0.1 - 0.08 = 0.02 > 0
  });

  test('止まっていないときの timeScale は保存しない（0 のときは 1 に倒す）', () => {
    const { e, state } = env();
    state.scale = 0.5;
    const h = new HitStop(e);
    h.play(0.05);
    h.restoreNow();
    expect(state.scale).toBeCloseTo(0.5, 6);
    state.scale = 0;
    h.play(0.05);
    h.restoreNow();
    expect(state.scale).toBe(1);
  });

  test('ポーズ中・タイトル中は timeScale を書き戻さない', () => {
    const { e, state } = env();
    const h = new HitStop(e);
    h.play(0.05);
    state.paused = true;
    h.restoreNow();
    expect(state.scale).toBe(0);
    state.paused = false;
    state.title = true;
    h.restoreNow();
    expect(state.scale).toBe(0);
    state.title = false;
    h.restoreNow();
    expect(state.scale).toBe(1);
  });

  test('update は復帰コルーチン 1 本相当（終わったら自然に戻る）', () => {
    const { e, state } = env();
    const h = new HitStop(e);
    h.play(0.05);
    h.update(0.06);
    expect(h.isActive).toBe(false);
    expect(state.scale).toBe(1);
  });
});

describe('PerlinNoise', () => {
  test('0..1 の範囲で連続（C# の Mathf.PerlinNoise 相当）', () => {
    for (let i = 0; i < 20; i++) {
      const v = perlinNoise(1.3 + i * 0.1, 2.7);
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThanOrEqual(1);
    }
    expect(Math.abs(perlinNoise(1.3, 2.7) - perlinNoise(1.31, 2.7))).toBeLessThan(0.05);
  });
});

describe('CameraShake', () => {
  test('shake の振幅は大きい方・残りは長い方（足し算しない）', () => {
    const s = new CameraShake({}, 0.5);
    s.shake(0.1, 0.4);
    s.shake(0.05, 0.2);
    expect(s.isShaking).toBe(true);
    s.shake(0, 1); // 無効な要求
    expect(s.isShaking).toBe(true);
  });

  test('apply で揺れを足し、revert で必ず戻る（累積しない）', () => {
    const cam = new THREE.PerspectiveCamera(60, 1.6, 0.1, 100);
    cam.position.set(1, 2, 3);
    const basePos = cam.position.clone();
    const baseRot = cam.quaternion.clone();
    const s = new CameraShake({}, 0.5);
    s.shake(0.2, 1);
    s.apply(cam, 0.1, 1 / 60);
    expect(cam.position.distanceTo(basePos)).toBeGreaterThan(0);
    s.revert(cam);
    expect(cam.position.distanceTo(basePos)).toBeLessThan(1e-6);
    expect(cam.quaternion.angleTo(baseRot)).toBeLessThan(1e-6);
  });

  test('上下の揺れは verticalScale で抑制される', () => {
    const a = new CameraShake({ verticalScale: 1 }, 0.5);
    const b = new CameraShake({ verticalScale: 0 }, 0.5);
    const ca = new THREE.PerspectiveCamera(), cb = new THREE.PerspectiveCamera();
    a.shake(0.3, 1); b.shake(0.3, 1);
    a.apply(ca, 0.1, 1 / 60); b.apply(cb, 0.1, 1 / 60);
    expect(Math.abs(ca.position.y)).toBeGreaterThan(Math.abs(cb.position.y));
  });

  test('時間経過で減衰し、disable で完全に戻る', () => {
    const cam = new THREE.PerspectiveCamera();
    const base = cam.position.clone();
    const s = new CameraShake({}, 0.5);
    s.shake(0.2, 0.1);
    for (let i = 0; i < 10; i++) s.apply(cam, i / 60, 1 / 60);
    expect(s.isShaking).toBe(false);
    s.disable(cam);
    expect(cam.position.distanceTo(base)).toBeLessThan(1e-6);
  });
});
