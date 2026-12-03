import { describe, expect, test } from 'vitest';
import { GrappleKind } from '../../src/core';
import { GrappleSession } from '../../src/game/grappleSession';
import { Mathf } from '../../src/game/mathf';
import { near } from '../core/helpers';

describe('Mathf（Unity 互換）', () => {
  test('SmoothStep は端で 0 と 1、中央で半分、範囲外は丸める', () => {
    expect(Mathf.smoothStep(0, 1, 0)).toBe(0);
    expect(Mathf.smoothStep(0, 1, 1)).toBe(1);
    near(Mathf.smoothStep(0, 1, 0.5), 0.5, 1e-9);
    near(Mathf.smoothStep(0, 1, 0.25), 0.15625, 1e-9);
    expect(Mathf.smoothStep(0, 1, -1)).toBe(0);
    expect(Mathf.smoothStep(0, 1, 2)).toBe(1);
    near(Mathf.smoothStep(2, 4, 0.5), 3, 1e-9);
  });

  test('MoveTowards は行き過ぎない', () => {
    near(Mathf.moveTowards(0, 1, 0.3), 0.3, 1e-9);
    expect(Mathf.moveTowards(0.9, 1, 0.3)).toBe(1);
    near(Mathf.moveTowards(1, 0, 0.3), 0.7, 1e-9);
    expect(Mathf.moveTowards(0.5, 0.5, 0.3)).toBe(0.5);
  });

  test('Lerp は t を丸める', () => {
    expect(Mathf.lerp(0, 10, 1.5)).toBe(10);
    expect(Mathf.lerp(0, 10, -1)).toBe(0);
    expect(Mathf.lerpUnclamped(0, 10, 1.5)).toBe(15);
  });
});

describe('GrappleSession', () => {
  test('拘束の共通状態だけを持ち、初期は空', () => {
    const s = new GrappleSession();
    expect(s.kind).toBe(GrappleKind.Back);
    expect(s.captor).toBeNull();
    expect(s.limitRemaining).toBe(0);
    expect(s.heldSeconds).toBe(0);
    expect(s.suppressRemaining).toBe(0);
    expect(s.pinballActive).toBe(false);
  });

  test('状態は種類や拘束役の入れ替えに使える', () => {
    const captor = { isAlive: true, isActiveAndEnabled: true };
    const s = new GrappleSession<typeof captor>();
    s.kind = GrappleKind.Pin;
    s.captor = captor;
    s.limitRemaining = 3;
    s.heldSeconds = 1;
    expect(s.kind).toBe(GrappleKind.Pin);
    expect(s.captor).toBe(captor);
    expect(s.limitRemaining).toBe(3);
  });
});
