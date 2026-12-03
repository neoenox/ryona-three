// ArenaPlanTests / EnemyRoleRulesTests / PinOwnerRulesTests / PinballRulesTests /
// WristLockRulesTests（Unity 版 EditMode）の移植。
import { describe, expect, test } from 'vitest';
import {
  ArenaPlan, CombatConstants as C, EnemyRole, EnemyRoleRules, PinballRules, PinballTiming,
  PinCandidate, PinOwnerRules, RoleCandidate, WristLockRules,
} from '../../src/core';
import { near } from './helpers';

describe('ArenaPlanTests', () => {
  test('アリーナ中心は開始地点から等間隔に並ぶ', () => {
    const plan = ArenaPlan.default;
    expect([0, 1, 2, 3, 4].map(i => plan.centerOf(i))).toEqual([-6, 4, 14, 24, 34]);
  });

  test('波はアリーナに二つずつ割り当てられる', () => {
    const plan = ArenaPlan.default;
    expect(plan.arenaOf(1)).toBe(0);
    expect(plan.arenaOf(2)).toBe(0);
    expect(plan.arenaOf(3)).toBe(1);
    expect(plan.arenaOf(10)).toBe(4);
  });

  test('無限モードでは最後のアリーナに留まる', () => {
    const plan = ArenaPlan.default;
    expect(plan.arenaOf(11)).toBe(4);
    expect(plan.isLastArenaOf(10)).toBe(true);
    expect(plan.isLastArenaOf(99)).toBe(true);
    expect(plan.isLastArenaOf(8)).toBe(false);
  });

  test('入場位置はアリーナ右端の外', () => {
    near(ArenaPlan.default.entryX(4, 2.29, 1), 34 + 2.29 + 1, 0.001);
  });
});

describe('EnemyRoleRulesTests', () => {
  const candidates: RoleCandidate[] = [
    { name: 'Enemy 1', height: 1.72 },
    { name: 'Enemy 2', height: 1.79 },
    { name: 'Enemy 3', height: 1.85 },
  ];

  test('背丈で掴み役打撃役道具役が決まる', () => {
    expect(EnemyRoleRules.roleOf(candidates, 2)).toBe(EnemyRole.Grappler);
    expect(EnemyRoleRules.roleOf(candidates, 1)).toBe(EnemyRole.Tools);
    expect(EnemyRoleRules.roleOf(candidates, 0)).toBe(EnemyRole.Striker);
  });

  test('列挙順を変えても同じ役割になる', () => {
    const shuffled = [candidates[2], candidates[0], candidates[1]];
    expect(EnemyRoleRules.roleOf(shuffled, 0)).toBe(EnemyRole.Grappler);
    expect(EnemyRoleRules.roleOf(shuffled, 1)).toBe(EnemyRole.Striker);
    expect(EnemyRoleRules.roleOf(shuffled, 2)).toBe(EnemyRole.Tools);
  });

  test('シーンで明示した掴み役を優先する', () => {
    const authored = [{ name: 'Enemy 1', height: 1.72, authoredGrappler: true }, candidates[1], candidates[2]];
    expect(EnemyRoleRules.roleOf(authored, 0)).toBe(EnemyRole.Grappler);
    expect(EnemyRoleRules.roleOf(authored, 2)).toBe(EnemyRole.Striker);
  });
});

describe('PinOwnerRulesTests', () => {
  const enemy = (name: string, height: number, canPin = false): PinCandidate => ({ name, height, canPin });

  test('CanPinが無ければ一番背の高い個体を選ぶ', () => {
    expect(PinOwnerRules.pick([enemy('Enemy 1', 1.72), enemy('Enemy 2', 1.79), enemy('Enemy 3', 1.85)])).toBe(2);
  });

  test('CanPinが立つ個体を背丈より優先する', () => {
    expect(PinOwnerRules.pick([enemy('Tall', 1.85), enemy('Short', 1.60, true)])).toBe(1);
  });

  test('CanPinが複数ならその中で一番背の高い個体を選ぶ', () => {
    expect(PinOwnerRules.pick([enemy('A', 1.72, true), enemy('B', 1.85, true), enemy('C', 1.90)])).toBe(1);
  });

  test('背丈が同じなら名前の序数順で決める', () => {
    // 序数比較では '1' < '2' なので "Enemy 10" が先。
    expect(PinOwnerRules.pick([enemy('Enemy 2', 1.80), enemy('Enemy 10', 1.80)])).toBe(1);
  });

  test('背丈の差が許容内なら名前で決める', () => {
    expect(PinOwnerRules.pick([enemy('B', 1.80005), enemy('A', 1.8)])).toBe(1);
  });

  test('候補が空なら担当なし', () => {
    expect(PinOwnerRules.pick([])).toBe(-1);
    expect(PinOwnerRules.pick(null)).toBe(-1);
  });
});

describe('PinballRulesTests', () => {
  test('往復ごとに距離と速さが増える', () => {
    const r = PinballRules.default;
    expect(r.distanceOf(0)).toBeLessThan(r.distanceOf(1));
    expect(r.distanceOf(1)).toBeLessThan(r.distanceOf(2));
    expect(r.speedOf(0)).toBeLessThan(r.speedOf(2));
  });

  test('受け止め窓は往復ごとに狭まる', () => {
    const r = PinballRules.default;
    expect(r.halfWindowOf(0)).toBeGreaterThan(r.halfWindowOf(1));
    expect(r.halfWindowOf(1)).toBeGreaterThan(r.halfWindowOf(2));
  });

  test('窓の内外と早遅を判定する', () => {
    const r = PinballRules.default;
    expect(r.judge(1.05, 1, 0)).toBe(PinballTiming.InWindow);
    expect(r.judge(0.80, 1, 0)).toBe(PinballTiming.TooEarly);
    expect(r.judge(1.20, 1, 0)).toBe(PinballTiming.TooLate);
    expect(r.judge(1, 1, 3)).toBe(PinballTiming.RoundClosed);
  });

  test('最後の往復は締めとみなす', () => {
    expect(PinballRules.default.isFinal(2)).toBe(true);
    expect(PinballRules.default.isFinal(1)).toBe(false);
  });
});


describe('WristLockRulesTests', () => {
  test('八回で割れる四秒で切れる', () => {
    const r = WristLockRules.default;
    expect(r.isBroken(7)).toBe(false);
    expect(r.isBroken(8)).toBe(true);
    expect(r.isExpired(3.9)).toBe(false);
    expect(r.isExpired(4)).toBe(true);
  });

  test('掴みとダウン中は付けない', () => {
    const r = WristLockRules.default;
    expect(r.canAttach(10, -1, false, false)).toBe(true);
    expect(r.canAttach(10, -1, true, false)).toBe(false);
    expect(r.canAttach(10, -1, false, true)).toBe(false);
  });

  test('解除後の猶予とクールタイム', () => {
    const r = WristLockRules.default;
    expect(r.isInGrace(10, 9)).toBe(true);
    expect(r.isInGrace(12, 9)).toBe(false);
    expect(r.canAttach(10, 9, false, false)).toBe(false);
    expect(r.canAttach(40, 9, false, false)).toBe(true);
  });

  test('掴まれたときの必要回数が増える', () => {
    expect(WristLockRules.default.scaledEscapeNeed(10)).toBeGreaterThan(10);
  });
});
