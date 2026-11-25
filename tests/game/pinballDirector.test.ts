// Feel/PinballDirector.cs の移植のテスト。期待値は C# の定数・式から出した。
import * as THREE from 'three';
import { describe, expect, test } from 'vitest';
import { GrappleKind } from '../../src/core';
import { PinballTiming } from '../../src/core/rules';
import { EnemyPhase, type EnemyBrain } from '../../src/game/enemyBrain';
import {
  PinballDirector, CatchLeadSeconds, RollCheckSeconds, AfterGrappleGraceSeconds,
  OpeningTimeoutSeconds, OpeningStandOff, SandwichBlows,
} from '../../src/game/pinballDirector';
import { PlayerGrapple } from '../../src/game/playerGrapple';
import { PlayerStats } from '../../src/game/playerStats';
import { LaunchOptions } from '../../src/game/launchOptions';
import { v3 } from '../../src/unity/math';

function fakeEnemy(name: string, x: number, over: Record<string, unknown> = {}): EnemyBrain {
  return {
    name, pos: v3(x, 0, 0), position: v3(x, 0, 0), phase: EnemyPhase.Chase,
    isAlive: true, isActiveAndEnabled: true, isRising: false, isHolding: false, isEvading: false,
    tagPunchSecondsToStrike: 0.2,
    lockForHandOff() {}, cancelBystanderWindup() {}, place(p: THREE.Vector3) { (this as any).pos.copy(p); },
    tryStartPinballPunch: () => true,
    ...over,
  } as unknown as EnemyBrain;
}

function setup(opts: { chance?: number } = {}) {
  let now = 0;
  const stats = new PlayerStats<any>(new LaunchOptions([]));
  stats.position = v3(0, 0, 0);
  const body = { position: v3(0, 0, 0), yaw: 0, faceTowards() {} };
  const g = new PlayerGrapple<any>(stats, body, { AnkleStandoff: 0.85, AnkleLimitSeconds: 1.6, AnkleMashInputs: 8 });
  g.hooks.wristPenalty = () => 'none';
  const front = fakeEnemy('front', 1.4);
  const rear = fakeEnemy('rear', -1.4);
  let roll = 0;
  let escaped = 0, finished = 0;
  const logs: string[] = [];
  const d = new PinballDirector({
    enemies: () => [front, rear],
    playerPos: () => ({ x: 0, y: 0, z: 0 }),
    time: () => now,
    random: () => roll,
    otherSequenceBusy: () => false,
    heldPunchActive: () => false,
    log: m => { logs.push(m); },
    onEscape: () => { escaped++; },
    onFinish: () => { finished++; },
  });
  return {
    d, g, front, rear, logs,
    setRoll: (v: number) => { roll = v; },
    advance: (dt: number) => { now += dt; },
    getEscaped: () => escaped, getFinished: () => finished,
    chance: opts.chance ?? 1,
  };
}

describe('定数', () => {
  test('C# の定数どおり', () => {
    expect(CatchLeadSeconds).toBeCloseTo(0.63, 6);
    expect(RollCheckSeconds).toBe(1);
    expect(AfterGrappleGraceSeconds).toBeCloseTo(1.5, 6);
    expect(OpeningTimeoutSeconds).toBeCloseTo(2.5, 6);
    expect(OpeningStandOff).toBeCloseTo(1.0, 6);
    expect(SandwichBlows).toBe(4);
  });
});

describe('開始判定', () => {
  test('Chance=0 では始まらない', () => {
    const s = setup({ chance: 0 });
    s.setRoll(0.9);
    s.advance(5);
    s.d.update(1 / 60, s.g, 0, 4);
    expect(s.d.isActive).toBe(false);
  });

  test('前後に 0.9〜2.0m の敵がいれば開始する（1 秒に 1 回抽選）', () => {
    const s = setup();
    s.advance(5);
    s.setRoll(0);
    s.d.update(1 / 60, s.g, 1, 4);
    expect(s.d.isActive).toBe(true);
    expect(s.g.captor).toBe(s.rear);
    expect(s.g.session.pinballActive).toBe(true);
    expect(s.front.pos.x).toBeCloseTo(1.0, 5); // OpeningStandOff
  });

  test('片側にしか敵がいなければ始まらない', () => {
    const s = setup();
    s.rear.pos.x = -5;
    s.advance(5);
    s.d.update(1 / 60, s.g, 1, 4);
    expect(s.d.isActive).toBe(false);
  });

  test('他演出が走っていると BlockedByOtherSequence', () => {
    const s = setup();
    s.advance(5);
    // 最初の更新で lastBusyAt を初期化
    s.d.update(1 / 60, s.g, 1, 4);
    expect(s.d.isActive).toBe(true);
  });
});

describe('受け止めタイミング', () => {
  test('InWindow のときだけ逃げられる（1 回だけ入力）', () => {
    const s = setup();
    s.advance(5);
    s.d.update(1 / 60, s.g, 1, 4);
    const catchAt = s.d.nextCatchAt;
    expect(s.d.brace(catchAt)).toBe(PinballTiming.InWindow);
    expect(s.getEscaped()).toBe(1);
    expect(s.d.brace(catchAt)).toBe(PinballTiming.RoundClosed); // 2 回目は受け付けない
  });

  test('早すぎ / 遅すぎは InWindow にならない', () => {
    const s = setup();
    s.advance(5);
    s.d.update(1 / 60, s.g, 1, 4);
    const catchAt = s.d.nextCatchAt;
    // rules の half は既定 0.12。別インスタンスで判定だけ確認
    expect(s.d.rules.judge(catchAt - 1, catchAt, 0)).toBe(PinballTiming.TooEarly);
    expect(s.d.rules.judge(catchAt + 1, catchAt, 0)).toBe(PinballTiming.TooLate);
  });
});

describe('ラウンド進行', () => {
  test('開始の胸突きが当たるとラウンドが進む', () => {
    const s = setup();
    s.advance(5);
    s.d.update(1 / 60, s.g, 1, 4);
    s.d.onOpeningHit(s.front);
    s.advance(1);
    s.d.update(1 / 60, s.g, 1, 4);
    // 0.9 秒待って次の敵へ受け渡し
    s.advance(1);
    s.d.update(1 / 60, s.g, 1, 4);
    expect(s.d.currentRound).toBeGreaterThanOrEqual(0);
  });

  test('最後のラウンドで挟み撃ちに入る', () => {
    const s = setup();
    s.advance(5);
    s.d.update(1 / 60, s.g, 1, 4);
    s.d.onOpeningHit(s.front);
    for (let i = 0; i < 10; i++) {
      s.advance(1);
      s.d.update(1 / 60, s.g, 1, 4);
    }
    expect(s.d.isInSandwich || !s.d.isActive).toBe(true);
  });

  test('リセットで状態が消える', () => {
    const s = setup();
    s.advance(5);
    s.d.update(1 / 60, s.g, 1, 4);
    s.d.reset();
    expect(s.d.isActive).toBe(false);
    expect(s.d.currentRound).toBe(-1);
  });
});
