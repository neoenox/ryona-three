// CameraDirector（戦闘の寄り引き・見下ろし）の移植のテスト。期待値は CameraDirector.cs の式・定数から出した。
import { describe, expect, test } from 'vitest';
import { HitResult, StaggerTier } from '../../src/core';
import { CameraDirector, CameraRig } from '../../src/game/feel/cameraDirector';
import { LaunchOptions } from '../../src/game/launchOptions';
import { PlayerStats } from '../../src/game/playerStats';
import { Signal } from '../../src/game/signal';

function setup() {
  const dist: [number, number][] = [];
  const pivot: [number, number][] = [];
  const rig: CameraRig = { pushDistance: (s, t) => dist.push([s, t]), pushPivot: (o, t) => pivot.push([o, t]), deathFramingActive: false };
  const stats = new PlayerStats<never>(new LaunchOptions([]));
  const combat = { hitLanded: new Signal<HitResult>() };
  const d = new CameraDirector(rig, stats, combat);
  return { dist, pivot, rig, stats, combat, d };
}

describe('寄り引き', () => {
  test('当てると寄る（0.90 倍を 0.20 秒）。空振りでは何もしない（hitLanded が来ないので）', () => {
    const h = setup();
    expect(h.dist.length).toBe(0);
    h.combat.hitLanded.emit(new HitResult(8, StaggerTier.Small));
    expect(h.dist).toEqual([[0.90, 0.20]]);
    expect(h.pivot.length).toBe(0);
  });

  test('殴られると引いて、注視点を下げる（1.10 倍 / 0.30 秒、−0.10m / 0.30 秒）', () => {
    const h = setup();
    h.stats.hitReceived.emit(new HitResult(3, StaggerTier.Small));
    h.stats.hitReceived.emit(new HitResult(5, StaggerTier.Medium));
    expect(h.dist).toEqual([[1.10, 0.30], [1.10, 0.30]]);
    expect(h.pivot).toEqual([[-0.10, 0.30], [-0.10, 0.30]]);
  });

  test('Large 以上の怯みは、被弾側では積まず、怯み側で強く引く（1.16 倍 / 0.45 秒、−0.18m / 0.45 秒）', () => {
    const h = setup();
    const large = new HitResult(9, StaggerTier.Large);
    h.stats.hitReceived.emit(large);
    expect(h.dist.length).toBe(0);
    h.stats.staggered.emit(large);
    expect(h.dist).toEqual([[1.16, 0.45]]);
    expect(h.pivot).toEqual([[-0.18, 0.45]]);
    h.stats.staggered.emit(new HitResult(3, StaggerTier.Medium)); // 小・中の怯みでは引かない
    expect(h.dist.length).toBe(1);
    h.stats.hitReceived.emit(new HitResult(9, StaggerTier.GuardBreak)); // 崩しも Large 以上
    expect(h.dist.length).toBe(1);
  });

  test('腹パンの連撃がカメラを動かしている間は、被弾・怯みの引きを積まない', () => {
    const h = setup();
    h.d.isHeldPunchCameraActive = () => true;
    h.stats.hitReceived.emit(new HitResult(3, StaggerTier.Small));
    h.stats.staggered.emit(new HitResult(9, StaggerTier.Large));
    expect(h.dist.length).toBe(0);
    h.combat.hitLanded.emit(new HitResult(8, StaggerTier.Small)); // こちらが当てた寄りは効く
    expect(h.dist.length).toBe(1);
  });

  test('購読を外す（disable）と反応しない。付け直す（subscribe）と戻る', () => {
    const h = setup();
    h.d.disable();
    h.combat.hitLanded.emit(new HitResult(8, StaggerTier.Small));
    expect(h.dist.length).toBe(0);
    h.d.subscribe();
    h.combat.hitLanded.emit(new HitResult(8, StaggerTier.Small));
    expect(h.dist.length).toBe(1);
  });
});

describe('死亡の見下ろし', () => {
  test('死ぬと 0.5 秒かけて見下ろし（−1.3m）へ smoothstep で寄せ、毎フレーム押し直して保持する。引きは通常距離で止める', () => {
    const h = setup();
    h.stats.state.applyHpDamage(1000);
    h.d.update(0.25); // k = 0.5 → ease 0.5
    expect(h.rig.deathFramingActive).toBe(true);
    // Unity の 1.25 は頭まで 6.3m で彼女が小さかった。three.js 版は通常距離（1.0）で頭打ち（実測 2026-12-05）。
    expect(h.dist[0][0]).toBeCloseTo(1, 6);
    expect(h.pivot[0][0]).toBeCloseTo(-1.3 * 0.5, 6);
    expect(h.dist[0][1]).toBe(0.5); // 押し直しの窓
    h.d.update(0.25);
    expect(h.dist[1][0]).toBeCloseTo(1, 6);
    expect(h.pivot[1][0]).toBeCloseTo(-1.3, 6);
    h.d.update(1.0); // そのまま保持（戻さない）
    expect(h.dist[2][0]).toBeCloseTo(1, 6);
  });

  test('押し直しの窓は最低 1 フレーム（0 を渡すと「即座に戻す」になる）。生き返ると解除する', () => {
    const h = setup();
    h.d.deathHoldSeconds = 0;
    h.stats.state.applyHpDamage(1000);
    h.d.update(1 / 60);
    expect(h.dist[0][1]).toBeCloseTo(1 / 60, 6);
    h.stats.state.restoreAll();
    h.d.update(1 / 60);
    expect(h.rig.deathFramingActive).toBe(false);
    const n = h.dist.length;
    h.d.update(1 / 60);
    expect(h.dist.length).toBe(n);
  });

  test('deathPivotSeconds が 0 なら即座に効き切る。参照が無くても落ちない', () => {
    const h = setup();
    h.d.deathPivotSeconds = 0;
    h.stats.state.applyHpDamage(1000);
    h.d.update(0.01);
    expect(h.dist[0][0]).toBeCloseTo(1, 6);
    expect(h.pivot[0][0]).toBeCloseTo(-1.3, 6);
    const none = new CameraDirector(null, null, null);
    none.update(0.1);
    expect(() => none.update(0.1)).not.toThrow();
  });
});
