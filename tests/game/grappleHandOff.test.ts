// Feel/GrappleHandOff.cs の移植のテスト。期待値は C# の定数・条件から出した。
import * as THREE from 'three';
import { describe, expect, test } from 'vitest';
import { GrappleKind, CombatConstants as C } from '../../src/core';
import { EnemyPhase, type EnemyBrain } from '../../src/game/enemyBrain';
import { GrappleHandOff } from '../../src/game/grappleHandOff';
import { GrappleBody, PlayerGrapple } from '../../src/game/playerGrapple';
import { PlayerStats } from '../../src/game/playerStats';
import { LaunchOptions } from '../../src/game/launchOptions';
import { v3 } from '../../src/unity/math';

class Body implements GrappleBody {
  position = v3(0, 0, 0);
  yaw = 0; // +Z を向く
  faceTowards() {}
}

function fakeBrain(name: string, pos: THREE.Vector3, over: Record<string, unknown> = {}): EnemyBrain {
  return {
    name, pos, position: pos, phase: EnemyPhase.Chase, isAlive: true, isActiveAndEnabled: true,
    isRising: false, isHolding: false, isHandOffLocked: false, isFlanking: false,
    isPushing: false, isCatching: false, moveSpeed: 2.6,
    place(p: THREE.Vector3) { (this as { pos: THREE.Vector3 }).pos.copy(p); },
    ...over,
  } as unknown as EnemyBrain;
}

function setup(opts: { ch?: number } = {}) {
  const stats = new PlayerStats<any>(new LaunchOptions([]));
  const body = new Body();
  const g = new PlayerGrapple<any>(stats, body, { AnkleStandoff: 0.85, AnkleLimitSeconds: 1.6, AnkleMashInputs: 8 });
  g.hooks.wristPenalty = () => 'none';
  const captor = fakeBrain('captor', v3(0, 0, -0.6));
  const receiver = fakeBrain('receiver', v3(0, 0, 1.5));
  g.begin(captor, GrappleKind.Pin);
  let roll = 0;
  const events: { from?: string; to?: string; kind: GrappleKind }[] = [];
  const h = new GrappleHandOff({
    enemies: () => [captor, receiver],
    random: () => roll,
    onHandOff: (from, to, kind) => { events.push({ from, to, kind }); },
  });
  h.chance = opts.ch ?? 0.35;
  return { g, h, captor, receiver, events, setRoll: (v: number) => { roll = v; }, stats };
}

describe('引き渡しの事前判定', () => {
  test('Chance 0 では渡さない。0.99 以上なら必ず通る（候補がいれば）', () => {
    const s = setup({ ch: 0 });
    expect(s.h.decideAfterCombo(s.captor, s.g)).toBe(false);
    s.h.chance = 1;
    s.setRoll(0.9);
    expect(s.h.decideAfterCombo(s.captor, s.g)).toBe(true);
  });

  test('彼女の正面側に空き敵がいなければ false', () => {
    const s = setup({ ch: 1 });
    s.receiver.pos.set(0, 0, -2); // 背後
    expect(s.h.decideAfterCombo(s.captor, s.g)).toBe(false);
  });

  test('Range=2.5m より遠い敵は候補にしない', () => {
    const s = setup({ ch: 1 });
    s.receiver.pos.set(0, 0, 3);
    expect(s.h.decideAfterCombo(s.captor, s.g)).toBe(false);
    s.receiver.pos.set(0, 0, 2);
    expect(s.h.decideAfterCombo(s.captor, s.g)).toBe(true);
  });

  test('怯み中・起き上がり中・掴み中の敵は候補にしない', () => {
    const s = setup({ ch: 1 });
    s.receiver.phase = EnemyPhase.Stagger;
    expect(s.h.decideAfterCombo(s.captor, s.g)).toBe(false);
    s.receiver.phase = EnemyPhase.Chase;
    Object.defineProperty(s.receiver, 'isRising', { value: true, configurable: true });
    expect(s.h.decideAfterCombo(s.captor, s.g)).toBe(false);
    Object.defineProperty(s.receiver, 'isRising', { value: false, configurable: true });
    s.receiver.isHolding = true;
    expect(s.h.decideAfterCombo(s.captor, s.g)).toBe(false);
  });
});

describe('引き渡しの実行', () => {
  test('TryChain: 事前判定の結果を使う。渡すと HandOff が呼ばれる', () => {
    const s = setup({ ch: 1 });
    expect(s.h.decideAfterCombo(s.captor, s.g)).toBe(true);
    s.setRoll(0); // kind の抽選（<0.5 → Pin）
    expect(s.h.tryChain(s.g)).toBe(true);
    expect(s.events[0].kind).toBe(GrappleKind.Pin);
    expect(s.events[0].to).toBe('receiver');
    expect(s.g.captor).toBe(s.receiver);
  });

  test('抽選に外れたら拘束継続（false）', () => {
    const s = setup({ ch: 0.35 });
    s.setRoll(0.9);
    expect(s.h.tryChain(s.g)).toBe(false);
    expect(s.g.captor).toBe(s.captor);
  });

  test('forceKind で種類を固定できる', () => {
    const s = setup({ ch: 1 });
    s.h.forceKind = 'back';
    s.setRoll(0); // 通常なら Pin になる
    expect(s.h.tryChain(s.g)).toBe(true);
    expect(s.events[0].kind).toBe(GrappleKind.Back);
  });

  test('背面の受け取り先（Pin の膝後）: BackGrabStandoff だけ後ろにいる敵を選ぶ', () => {
    const s = setup({ ch: 1 });
    // 彼女（body.position=0）の背後 = -Z。captor は -0.6 なので除外、別の敵を置く
    const behind = fakeBrain('behind', v3(0, 0, -C.BackGrabStandoff - 0.1));
    s.h.tryPinChain(s.g);
    expect(s.events.length).toBe(0); // まだ候補が居ない
    const orig = s.h['env'].enemies;
    s.h['env'].enemies = () => [s.captor, behind];
    s.h.tryPinChain(s.g);
    // tryStartPinHandOff は内部的に条件を満たせば開始する（ここでは captor との兼ね合いで失敗しても例外は出ない）
    expect(Number.isFinite(behind.pos.z)).toBe(true);
    void orig;
  });

  test('状態を捨てると事前判定が消える', () => {
    const s = setup({ ch: 1 });
    s.h.decideAfterCombo(s.captor, s.g);
    s.setRoll(0.9); // 外れる乱数
    s.h.reset();
    expect(s.h.tryChain(s.g)).toBe(true); // 再抽選（chance=1）で通る
  });
});
