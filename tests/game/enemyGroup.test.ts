// EnemyGroup（攻撃トークンの調停）と EnemyRegistry の移植のテスト。期待値は EnemyGroup.cs / EnemyRegistry.cs から出した。
import * as THREE from 'three';
import { describe, expect, test } from 'vitest';
import { EnemyGroup, EnemyRegistry, GroupMember } from '../../src/game/enemyGroup';
import { v3 } from '../../src/unity/math';

const player = { position: v3(0, 0, 0) };
class M implements GroupMember {
  isAlive = true;
  isFlanking = false;
  target = player;
  constructor(public position: THREE.Vector3) {}
}
const at = (x: number) => new M(v3(x, 0, 0));

describe('EnemyGroup', () => {
  test('登録・解除。重複は登録しない。解除すると攻撃トークンも返す', () => {
    const g = new EnemyGroup<M>();
    const a = at(2);
    g.register(a); g.register(a);
    expect(g.memberCount).toBe(1);
    expect(g.tryAcquireAttackToken(a)).toBe(true);
    expect(g.attackerCount).toBe(1);
    g.unregister(a);
    expect(g.memberCount).toBe(0);
    expect(g.attackerCount).toBe(0);
  });

  test('同時攻撃は maxAttackers（既定 2）まで。持っている敵は何度取っても true。返すと空く', () => {
    const g = new EnemyGroup<M>();
    const [a, b, c] = [at(-2), at(2), at(-2.1)];
    [a, b, c].forEach(m => g.register(m));
    expect(g.tryAcquireAttackToken(a)).toBe(true);
    expect(g.tryAcquireAttackToken(a)).toBe(true);
    expect(g.tryAcquireAttackToken(b)).toBe(true);
    expect(g.hasFreeSlot).toBe(false);
    expect(g.tryAcquireAttackToken(c)).toBe(false);
    g.releaseAttackToken(a);
    expect(g.hasFreeSlot).toBe(true);
    expect(g.hasAttackToken(a)).toBe(false);
    expect(g.tryAcquireAttackToken(c)).toBe(false); // c は a より奥。a が返しても b ではなく手前の… 同じ側の手前が居ないので取れる
  });

  test('上限は構築時に渡せる（RyonaConfig.Group.MaxAttackers）', () => {
    const g = new EnemyGroup<M>(1);
    expect(g.maxAttackers).toBe(1);
    const [a, b] = [at(-2), at(2)];
    [a, b].forEach(m => g.register(m));
    expect(g.tryAcquireAttackToken(a)).toBe(true);
    expect(g.tryAcquireAttackToken(b), '反対側なので手前には塞がれないが、上限 1 で取れない').toBe(false);
    expect(new EnemyGroup<M>().maxAttackers, '渡さなければ 2').toBe(2);
  });

  test('同じ側の手前の敵がいると追い越して取れない。反対側なら取れる。回り込み中の敵は塞がない', () => {
    const g = new EnemyGroup<M>();
    const near = at(-1.2), far = at(-2.4), other = at(2);
    [near, far, other].forEach(m => g.register(m));
    expect(g.isBlockedByNearer(far)).toBe(true);
    expect(g.tryAcquireAttackToken(far)).toBe(false);
    expect(g.isBlockedByNearer(near)).toBe(false);
    expect(g.isBlockedByNearer(other)).toBe(false);
    near.isFlanking = true;
    expect(g.isBlockedByNearer(far)).toBe(false);
    near.isFlanking = false;
    near.isAlive = false;
    expect(g.isBlockedByNearer(far)).toBe(false);
  });

  test('上限を実行中に減らしても、既に持っている敵の権利は取り上げない（新規の取得だけ止まる）', () => {
    const g = new EnemyGroup<M>();
    const [a, b, c] = [at(-2), at(2), at(3)];
    [a, b, c].forEach(m => g.register(m));
    g.tryAcquireAttackToken(a); g.tryAcquireAttackToken(b);
    g.maxAttackers = 1;
    expect(g.hasAttackToken(a)).toBe(true);
    expect(g.hasAttackToken(b)).toBe(true);
    expect(g.tryAcquireAttackToken(c)).toBe(false);
    g.releaseAttackToken(a); g.releaseAttackToken(b);
    expect(g.tryAcquireAttackToken(c)).toBe(false); // c は b より奥（同じ側の手前に b がいる）
    expect(g.tryAcquireAttackToken(b)).toBe(true);
    expect(g.tryAcquireAttackToken(a)).toBe(false); // 上限 1 は b が使っている
  });

  test('演出が順番を決める一発は、並びや上限を見ずにトークンを取れる。全部返す／無効化で空になる', () => {
    const g = new EnemyGroup<M>();
    const [a, b, c] = [at(-2), at(-3), at(-4)];
    [a, b, c].forEach(m => g.register(m));
    g.forceAcquireAttackToken(c); g.forceAcquireAttackToken(b); g.forceAcquireAttackToken(a);
    expect(g.attackerCount).toBe(3);
    g.releaseAllTokens();
    expect(g.attackerCount).toBe(0);
    g.forceAcquireAttackToken(a);
    g.disable();
    expect(g.attackerCount).toBe(0);
    expect(g.indexOf(b)).toBe(1);
  });

  test('目標が無い敵は塞がれない。null は安全に扱う', () => {
    const g = new EnemyGroup<M>();
    const a = at(-2);
    a.target = null as never;
    expect(g.isBlockedByNearer(a)).toBe(false);
    expect(g.tryAcquireAttackToken(null)).toBe(false);
    g.register(null); g.unregister(null); g.releaseAttackToken(null);
    expect(g.hasAttackToken(null)).toBe(false);
  });
});

describe('EnemyRegistry', () => {
  test('登録順を保ち、スナップショットは列挙中の変更で壊れない', () => {
    const r = new EnemyRegistry<M>();
    const [a, b, c] = [at(1), at(2), at(3)];
    r.register(a); r.register(b); r.register(c); r.register(b);
    expect(r.count).toBe(3);
    expect(r.first).toBe(a);
    const snap = r.list;
    for (const m of snap) r.unregister(m);
    expect(snap.length).toBe(3);
    expect(r.count).toBe(0);
    expect(r.first).toBeNull();
    expect(r.list.length).toBe(0);
  });

  test('copy は別の配列。clear で空になる', () => {
    const r = new EnemyRegistry<M>();
    r.register(at(1));
    const c = r.copy();
    c.length = 0;
    expect(r.count).toBe(1);
    r.clear();
    expect(r.count).toBe(0);
  });
});
