// PlayerWristLock.cs の移植のテスト。期待値は C# の式・WristLockRules の既定値（4 秒 / 8 回 / 0.7 / 1.3 / 25 秒 / 1.5 秒）から出した。
import { describe, expect, test } from 'vitest';
import { PlayerWristLock } from '../../src/game/playerWristLock';
import { WristLockRules } from '../../src/core/rules';
import type { EnemyBrain } from '../../src/game/enemyBrain';

function setup(over: { grappled?: boolean; down?: boolean; dead?: boolean } = {}) {
  let now = 10;
  const countered: string[] = [];
  const logs: string[] = [];
  const w = new PlayerWristLock({
    time: () => now, isDead: () => !!over.dead, isDown: () => !!over.down, isGrappled: () => !!over.grappled,
    log: m => logs.push(m),
    counterHit: a => countered.push(a.name),
    distanceTo: () => 1.0,
  });
  const enemy = { name: 'T', role: 1 } as unknown as EnemyBrain;
  return { w, enemy, countered, logs, advance: (dt: number) => { now += dt; w.update(dt); }, setNow: (t: number) => { now = t; } };
}

describe('PlayerWristLock', () => {
  test('付く: 移動倍率 0.7・必要入力数の倍率 1.3', () => {
    const { w, enemy } = setup();
    expect(w.moveScale).toBe(1);
    expect(w.escapeNeedScale).toBe(1);
    expect(w.tryAttach(enemy)).toBe(true);
    expect(w.isLocked).toBe(true);
    expect(w.moveScale).toBeCloseTo(0.7);
    expect(w.escapeNeedScale).toBeCloseTo(1.3);
    expect(w.inputsToBreak).toBe(8);
  });

  test('規則は構築時に渡せる（RyonaConfig.WristLock）', () => {
    const rules = new WristLockRules(2, 3, 0.5, 2, 10, 0.5);
    const w = new PlayerWristLock({ time: () => 0, isDead: () => false, isDown: () => false, isGrappled: () => false }, rules);
    expect(w.rules).toBe(rules);
    expect([w.rules.durationSeconds, w.rules.inputsToBreak, w.rules.moveScale])
      .toEqual([2, 3, 0.5]);
    expect([w.rules.escapeNeedScale, w.rules.cooldownSeconds, w.rules.graceSeconds])
      .toEqual([2, 10, 0.5]);
    w.tryAttach(null);
    expect(w.remaining).toBeCloseTo(2, 9);
    expect(w.moveScale).toBeCloseTo(0.5, 9);
  });

  test('掴まれ中・ダウン中・死亡中は付かない／二重には付かない', () => {
    expect(setup({ grappled: true }).w.tryAttach(null)).toBe(false);
    expect(setup({ down: true }).w.tryAttach(null)).toBe(false);
    expect(setup({ dead: true }).w.tryAttach(null)).toBe(false);
    const { w, enemy } = setup();
    expect(w.tryAttach(enemy)).toBe(true);
    expect(w.tryAttach(enemy)).toBe(false);
  });

  test('8 回の入力で割れる。割ると近くの攻撃役へ反撃が返り、猶予（1.5 秒）の間は付き直らない', () => {
    const { w, enemy, countered, advance } = setup();
    let broken = 0;
    w.onBroken(() => broken++);
    w.tryAttach(enemy);
    for (let i = 0; i < 7; i++) w.breakInput();
    expect(w.isLocked).toBe(true);
    expect(w.inputs).toBe(7);
    w.breakInput();
    expect(w.isLocked).toBe(false);
    expect(broken).toBe(1);
    expect(countered).toEqual(['T']);
    expect(w.inGrace).toBe(true);
    expect(w.tryAttach(enemy)).toBe(false);
    advance(1.6);
    expect(w.inGrace).toBe(false);
    // 25 秒のクールタイムは割った時刻から数える
    expect(w.tryAttach(enemy)).toBe(false);
    advance(24);
    expect(w.tryAttach(enemy)).toBe(true);
  });

  test('割るとき攻撃役が 2.5m 以上離れていれば反撃しない', () => {
    let now = 5;
    const countered: string[] = [];
    const w = new PlayerWristLock({
      time: () => now, isDead: () => false, isDown: () => false, isGrappled: () => false,
      counterHit: a => countered.push(a.name), distanceTo: () => 3,
    });
    w.tryAttach({ name: 'far' } as unknown as EnemyBrain);
    for (let i = 0; i < 8; i++) w.breakInput();
    expect(countered).toEqual([]);
    void now;
  });

  test('4 秒で自然に外れる（割ったことにはならない）', () => {
    const { w, enemy, countered, advance } = setup();
    w.tryAttach(enemy);
    for (let i = 0; i < 239; i++) advance(1 / 60);
    expect(w.isLocked).toBe(true);
    expect(w.remaining).toBeGreaterThan(0);
    advance(1 / 60); advance(1 / 60);
    expect(w.isLocked).toBe(false);
    expect(countered).toEqual([]);
  });

  test('掴まれたら輪を外し、1.5 秒の間は必要入力数の倍率だけ残る（猶予中は付き直らない）', () => {
    const { w, enemy, advance } = setup();
    w.tryAttach(enemy);
    expect(w.grabPenalty()).toEqual({ escapeNeedScale: 1.3 });
    expect(w.isLocked).toBe(false);
    expect(w.hasGrabPenalty).toBe(true);
    expect(w.escapeNeedScale).toBeCloseTo(1.3);
    advance(1.6);
    expect(w.hasGrabPenalty).toBe(false);
    expect(w.escapeNeedScale).toBe(1);
  });

  test('輪が無く猶予中なら掴みを拒む（refuse）。それ以外は none', () => {
    const { w, enemy, advance } = setup();
    expect(w.grabPenalty()).toBe('none');
    w.tryAttach(enemy);
    for (let i = 0; i < 8; i++) w.breakInput();
    expect(w.grabPenalty()).toBe('refuse');
    advance(1.6);
    expect(w.grabPenalty()).toBe('none');
  });

  test('検証用の forceTest: 2 秒を過ぎたら道具役（Tools）へ付ける', () => {
    const { w, advance } = setup();
    const striker = { name: 'S', role: 2 } as unknown as EnemyBrain;
    const tools = { name: 'T', role: 1 } as unknown as EnemyBrain;
    w.forceTest = true;
    w.update(0.1, [striker, tools]);
    expect(w.isLocked).toBe(true); // time = 10 > 2
    expect(w.currentAttacher).toBe(tools);
    void advance;
  });
});
