import { describe, it, expect } from 'vitest';
import * as THREE from 'three';
import { ContactShadow } from '../../src/game/feel/contactShadow';

const v = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);
const stand = () => ({
  hips: v(0, 0.9, 0), head: v(0, 1.6, 0),
  lHand: v(-0.3, 0.8, 0), rHand: v(0.3, 0.8, 0),
  lFoot: v(-0.1, 0, 0.05), rFoot: v(0.1, 0, -0.05),
});
const lie = () => ({
  hips: v(0, 0.2, 0), head: v(-0.5, 0.15, 0),
  lHand: v(0.2, 0.1, 0.3), rHand: v(0.2, 0.1, -0.3),
  lFoot: v(0.7, 0, 0), rFoot: v(0.7, 0, 0),
});

describe('ContactShadow', () => {
  it('立っているときは足元だけを範囲にする（低い骨だけ）', () => {
    const s = new ContactShadow();
    const shape = s.update(stand(), 1 / 60);
    expect(shape.visible).toBe(true);
    // 足だけなら x の広がりは 0.1 + padding 0.16 = 0.26、z は 0.05 + 0.16 = 0.21。
    expect(shape.cx).toBeCloseTo(0, 5);
    expect(shape.rx).toBeCloseTo(0.26, 5);
    expect(shape.rz).toBeCloseTo(0.21, 5);
    // C# と同じく highest=0（足の高さ）なら t=0 で LyingAlpha。
    expect(shape.alpha).toBeCloseTo(0.44, 5);
  });

  it('倒れているときは全身が広く影になる（高い骨が入ると濃くなる）', () => {
    const s = new ContactShadow();
    const shape = s.update(lie(), 1 / 60);
    expect(shape.rx).toBeGreaterThan(0.5);
    // 低い骨の最高 y=0.2 なので t=0.5、alpha は中間。
    expect(shape.alpha).toBeGreaterThan(0.44);
    expect(shape.alpha).toBeLessThan(0.46);
  });

  it('追従は followSeconds で決まり、最初は即座に形状を決める', () => {
    const s = new ContactShadow();
    const first = s.update(stand(), 1 / 60);
    expect(first.rx).toBeCloseTo(0.26, 5);
    // k = 1 - exp(-dt/0.1) ≈ 0.154。1 フレームでは 0.26 → 0.35 までしか動かない。
    const next = s.update(lie(), 1 / 60);
    expect(next.rx).toBeLessThan(0.40);
    // 十分待てば追いつく。
    let after = next;
    for (let i = 0; i < 60; i++) after = s.update(lie(), 1 / 60);
    expect(after.rx).toBeGreaterThan(0.6);
  });

  it('rig が無ければ見えない', () => {
    const s = new ContactShadow();
    expect(s.update(null, 1 / 60).visible).toBe(false);
  });
});
