// IdlePose の呼吸（胸の揺れ）のテスト。期待値は IdlePose.cs の式（sin(time × 1.15) × 0.9°）から出した。
import * as THREE from 'three';
import { describe, expect, test } from 'vitest';
import { applyBreathing, breathAngle, BreathDegrees, BreathSpeed } from '../../src/rig/idlePose';
import { UTransform } from '../../src/unity/transform';

describe('呼吸', () => {
  test('角度 = sin(time × 1.15) × 0.9°。最大は ±0.9°', () => {
    expect(breathAngle(0)).toBe(0);
    expect(breathAngle(Math.PI / 2 / BreathSpeed)).toBeCloseTo(BreathDegrees, 6);
    expect(breathAngle(3 * Math.PI / 2 / BreathSpeed)).toBeCloseTo(-BreathDegrees, 6);
    expect(breathAngle(1.0)).toBeCloseTo(Math.sin(1.15) * 0.9, 6);
  });

  test('胸の局所回転へ X 軸まわりに掛ける（Unity の Euler(angle, 0, 0) と同じ向き）。基準の回転は保つ', () => {
    const node = new THREE.Object3D();
    node.quaternion.setFromEuler(new THREE.Euler(0, 0.3, 0));
    const chest = UTransform.of(node);
    const before = chest.localRotation.clone();
    const t = Math.PI / 2 / BreathSpeed;
    applyBreathing(chest, t);
    const after = chest.localRotation;
    // 掛けた差（before⁻¹ · after）が X 軸まわり 0.9°
    const delta = before.clone().invert().multiply(after);
    const angle = 2 * Math.acos(Math.min(1, Math.abs(delta.w))) * 180 / Math.PI;
    expect(angle).toBeCloseTo(BreathDegrees, 3);
    expect(Math.abs(delta.y)).toBeLessThan(1e-6);
    expect(Math.abs(delta.z)).toBeLessThan(1e-6);
  });

  test('無効・胸なしでは何もしない', () => {
    const node = new THREE.Object3D();
    const chest = UTransform.of(node);
    const before = chest.localRotation.clone();
    applyBreathing(chest, 1, false);
    applyBreathing(null, 1);
    expect(chest.localRotation.angleTo(before)).toBe(0);
  });
});
