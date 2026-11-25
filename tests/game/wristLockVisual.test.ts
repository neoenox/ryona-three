// Feel/WristLockVisual.cs の移植のテスト。期待値は C# の定数・式から出した。
import * as THREE from 'three';
import { describe, expect, test } from 'vitest';
import { WristLockVisual, RingColor, RingEmission, RingScale, BarRadius } from '../../src/game/feel/wristLockVisual';
import { v3 } from '../../src/unity/math';

const hand = (x: number, y: number, z: number) => ({
  position: v3(x, y, z),
  quaternion: new THREE.Quaternion(),
});

describe('手首ロックの見た目', () => {
  test('色と寸法は C# どおり', () => {
    const v = new WristLockVisual();
    expect(RingColor).toBe(0x40d9ff);
    expect(RingEmission).toBe(0x26a6ff);
    expect(v.material.emissiveIntensity).toBe(2);
    expect(RingScale.x).toBeCloseTo(0.16, 6);
    expect(RingScale.y).toBeCloseTo(0.03, 6);
    expect(BarRadius).toBeCloseTo(0.02, 6);
    v.dispose();
  });

  test('ロックが付いていなければ非表示', () => {
    const v = new WristLockVisual();
    v.update(false, true, hand(-0.2, 1, 0), hand(0.2, 1, 0));
    expect(v.isVisible).toBe(false);
    expect(v.ringL.visible).toBe(false);
    expect(v.bar.visible).toBe(false);
    v.update(true, false, hand(-0.2, 1, 0), hand(0.2, 1, 0));
    expect(v.isVisible).toBe(false);
  });

  test('ロック中は両手首に輪を置き、間をつなぐ棒の長さは手首間距離の半分', () => {
    const v = new WristLockVisual();
    const l = hand(-0.2, 1, 0), r = hand(0.2, 1, 0);
    v.update(true, true, l, r);
    expect(v.isVisible).toBe(true);
    expect(v.ringL.position.distanceTo(l.position)).toBeLessThan(1e-6);
    expect(v.ringR.position.distanceTo(r.position)).toBeLessThan(1e-6);
    expect(v.ringL.quaternion.angleTo(l.quaternion)).toBeLessThan(1e-6);
    expect(v.ringL.scale.x).toBeCloseTo(0.16, 6);
    expect(v.bar.position.distanceTo(v3(0, 1, 0))).toBeLessThan(1e-6);
    expect(v.bar.scale.y).toBeCloseTo(0.4 * 0.5, 6);
    // 棒は Y 軸を手首方向へ向ける
    expect(v.bar.quaternion.angleTo(new THREE.Quaternion())).toBeGreaterThan(1);
  });

  test('手首が重なっても破綻しない（棒は既定の向き）', () => {
    const v = new WristLockVisual();
    const p = hand(0, 1, 0);
    v.update(true, true, p, p);
    expect(v.bar.scale.y).toBeCloseTo(0, 6);
    expect(Number.isFinite(v.bar.quaternion.x)).toBe(true);
  });
});
