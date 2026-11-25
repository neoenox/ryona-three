// Feel/EnemyReaction.cs の移植のテスト。
import * as THREE from 'three';
import { describe, expect, test } from 'vitest';
import { StaggerTier } from '../../src/core';
import { EnemyReaction, tierWeight } from '../../src/game/feel/enemyReaction';
import { v3 } from '../../src/unity/math';

function setup() {
  const obj = new THREE.Group();
  obj.scale.set(1, 1, 1);
  obj.position.set(2, 0, 0);
  const mat = new THREE.MeshStandardMaterial({ color: 0xffffff });
  mat.emissive.setHex(0x000000);
  const r = new EnemyReaction(obj, [mat]);
  return { r, obj, mat };
}

describe('怯み段階の強さ', () => {
  test('None は 0（無反応）、Small 0.5 / Medium 1 / Large 1.6 / GuardBreak 2', () => {
    expect(tierWeight(StaggerTier.None)).toBe(0);
    expect(tierWeight(StaggerTier.Small)).toBeCloseTo(0.5, 6);
    expect(tierWeight(StaggerTier.Medium)).toBeCloseTo(1, 6);
    expect(tierWeight(StaggerTier.Large)).toBeCloseTo(1.6, 6);
    expect(tierWeight(StaggerTier.GuardBreak)).toBeCloseTo(2, 6);
  });
});

describe('EnemyReaction', () => {
  test('None では何も起きない', () => {
    const { r, obj, mat } = setup();
    r.onHit(StaggerTier.None, false, v3(0, 0, 0));
    expect(r.isFlashing).toBe(false);
    expect(r.isSquashing).toBe(false);
    expect(obj.scale.x).toBe(1);
    expect(mat.emissive.getHex()).toBe(0);
  });

  test('Medium で y=0.86 / xz=1.08 につぶれ、0.12 秒で戻る', () => {
    const { r, obj } = setup();
    r.onHit(StaggerTier.Medium, false, null);
    expect(obj.scale.y).toBeCloseTo(0.86, 5);
    expect(obj.scale.x).toBeCloseTo(1.08, 5);
    expect(r.isSquashing).toBe(true);
    for (let i = 0; i < 11; i++) r.update(0.012);
    expect(r.isSquashing).toBe(false);
    expect(obj.scale.y).toBeCloseTo(1, 6);
  });

  test('死亡時は 2.5 倍つぶれ、戻りも 2.5 倍遅い', () => {
    const { r, obj } = setup();
    r.onHit(StaggerTier.Large, true, null);
    expect(obj.scale.y).toBeCloseTo(1 - 0.14 * 2.4, 5); // dead の weight は 2.4
    expect(r.isSquashing).toBe(true);
    r.update(0.2);
    expect(r.isSquashing).toBe(true); // 0.12*2.5=0.3 秒まだ残る
  });

  test('フラッシュは gain 1.2〜2.4 の白で光り、unscaled 0.08 秒で戻る', () => {
    const { r, mat } = setup();
    r.onHit(StaggerTier.Medium, false, null);
    expect(r.isFlashing).toBe(true);
    expect(mat.emissive.r).toBeGreaterThan(1); // HDR
    r.update(0.09);
    expect(r.isFlashing).toBe(false);
    expect(mat.emissive.getHex()).toBe(0);
  });

  test('ノックバックは彼女の反対方向へ 0.06 * weight（真上なら押さない）', () => {
    const { r, obj } = setup();
    r.onHit(StaggerTier.Medium, false, v3(0, 0, 0));
    expect(obj.position.x).toBeCloseTo(2.06, 6);

    const b = setup();
    b.obj.position.set(0, 0, 0);
    b.r.onHit(StaggerTier.Medium, false, v3(0, 0, 0));
    expect(b.obj.position.length()).toBeCloseTo(0, 6);
  });

  test('restoreVisual で途中でも元に戻る', () => {
    const { r, obj, mat } = setup();
    r.onHit(StaggerTier.Large, false, null);
    r.restoreVisual();
    expect(obj.scale.x).toBeCloseTo(1, 6);
    expect(mat.emissive.getHex()).toBe(0);
    expect(r.isFlashing).toBe(false);
    expect(r.isSquashing).toBe(false);
  });
});
