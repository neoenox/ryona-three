// Feel/WristPullDirector.cs の移植のテスト。期待値は C# の定数・条件から出した。
import * as THREE from 'three';
import { describe, expect, test } from 'vitest';
import { EnemyRole } from '../../src/core';
import { EnemyPhase, WristPullReach, type EnemyBrain } from '../../src/game/enemyBrain';
import {
  WristPullDirector, PullWindupSeconds, CounterWindow, CounterStaggerSeconds, RetrySeconds,
} from '../../src/game/wristPullDirector';
import { PlayerGrapple } from '../../src/game/playerGrapple';
import { PlayerStats } from '../../src/game/playerStats';
import { LaunchOptions } from '../../src/game/launchOptions';
import { v3 } from '../../src/unity/math';

function fakeEnemy(name: string, x: number, z: number, over: Record<string, unknown> = {}): EnemyBrain {
  return {
    name, pos: v3(x, 0, z), position: v3(x, 0, z), role: over.role ?? EnemyRole.Striker,
    phase: EnemyPhase.Chase, isAlive: true, isActiveAndEnabled: true,
    wristPullSecondsToStrike: 0.3, isPreparingWristPull: true,
    cancelBystanderWindup() {},
    tryStartWristPull: () => true,
    counterWristPull() {},
    ...over,
  } as unknown as EnemyBrain;
}

function setup() {
  let now = 0, pressed = false;
  const stats = new PlayerStats<any>(new LaunchOptions([]));
  stats.position = v3(0, 0, 0);
  const g = new PlayerGrapple<any>(stats, { position: v3(0, 0, 0), yaw: 0, faceTowards() {} },
    { AnkleStandoff: 0.85, AnkleLimitSeconds: 1.6, AnkleMashInputs: 8 });
  g.hooks.wristPenalty = () => 'none';
  const front = fakeEnemy('front', 0, 1.8);
  const behind = fakeEnemy('behind', 0, -1.8);
  const tools = fakeEnemy('tools', 0, 1.2, { role: EnemyRole.Tools });
  const d = new WristPullDirector({
    enemies: () => [front, behind, tools],
    herPos: () => v3(0, 0, 0),
    herForward: () => v3(0, 0, 1),
    time: () => now,
    attackPressed: () => pressed,
  });
  return {
    d, g, front, behind, tools,
    advance: (t: number) => { now += t; },
    press: (v = true) => { pressed = v; },
  };
}

describe('定数', () => {
  test('C# の定数どおり', () => {
    expect(PullWindupSeconds).toBeCloseTo(0.9, 6);
    expect(CounterWindow).toBeCloseTo(0.16, 6);
    expect(CounterStaggerSeconds).toBeCloseTo(0.9, 6);
    expect(RetrySeconds).toBeCloseTo(0.4, 6);
    expect(WristPullReach).toBeCloseTo(2.30, 6);
  });
});

describe('引き寄せの開始', () => {
  test('輪が付いていなければ何もしない', () => {
    const s = setup();
    s.advance(5);
    s.d.update(1 / 60, s.g, false, false, false);
    expect(s.d.currentPuller).toBeNull();
  });

  test('正面の最も近い敵を選ぶ（道具役・背後は除外）', () => {
    const s = setup();
    s.advance(5);
    s.d.update(1 / 60, s.g, true, false, false);
    expect(s.d.currentPuller).toBe(s.front);
  });

  test('拘束中・ダウン中は始めない', () => {
    const s = setup();
    s.advance(5);
    s.g.begin(fakeEnemy('captor', 0, -0.5), 0 as never);
    s.d.update(1 / 60, s.g, true, false, false);
    expect(s.d.currentPuller).toBeNull();
  });

  test('候補がいなければ 0.4 秒後に再試行', () => {
    const s = setup();
    s.front.pos.z = 5;
    s.advance(5);
    s.d.update(1 / 60, s.g, true, false, false);
    expect(s.d.currentPuller).toBeNull();
  });
});

describe('頭突きの押し返し', () => {
  test('掴む 0.16 秒前以内なら成功（一度だけ）', () => {
    const s = setup();
    s.advance(5);
    s.d.update(1 / 60, s.g, true, false, false);
    Object.defineProperty(s.front, 'wristPullSecondsToStrike', { value: 0.10, configurable: true });
    s.press();
    s.d.update(1 / 60, s.g, true, false, false);
    expect(s.d.counterCount).toBe(1);
    expect(s.d.currentPuller).toBeNull();
    // 2 回目は入力を使い切っているので効かない
    expect(s.d.tryCounter()).toBe(false);
  });

  test('早すぎる入力は失敗（その一回を使い切る）', () => {
    const s = setup();
    s.advance(5);
    s.d.update(1 / 60, s.g, true, false, false);
    Object.defineProperty(s.front, 'wristPullSecondsToStrike', { value: 0.5, configurable: true });
    s.press();
    s.d.update(1 / 60, s.g, true, false, false);
    expect(s.d.counterCount).toBe(0);
    expect(s.d.currentPuller).toBe(s.front); // 押し返されず引き寄せ継続
  });

  test('掴めたら pulled in が数えられる', () => {
    const s = setup();
    s.advance(5);
    s.d.update(1 / 60, s.g, true, false, false);
    Object.defineProperty(s.front, 'isPreparingWristPull', { value: false, configurable: true });
    s.g.begin(s.front, 0 as never);
    s.d.update(1 / 60, s.g, true, false, false);
    expect(s.d.pullsLandedCount).toBe(1);
  });
});
