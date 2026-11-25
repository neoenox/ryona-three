// Feel/HeldBellyPunchDirector.Attack.cs の PlaceThenAttack / BeginOrderedAttack のテスト。
import * as THREE from 'three';
import { describe, expect, test } from 'vitest';
import { GrappleKind } from '../../src/core';
import { Coroutines } from '../../src/game/coroutines';
import { EnemyPhase, type EnemyBrain } from '../../src/game/enemyBrain';
import { PunchZone, PlayerStats } from '../../src/game/playerStats';
import { PlayerGrapple } from '../../src/game/playerGrapple';
import { LaunchOptions } from '../../src/game/launchOptions';
import {
  canContinuePlacement, placeThenAttack, beginOrderedAttack, type PlacementEnv,
} from '../../src/game/heldBellyPunchPlacement';
import { v3 } from '../../src/unity/math';

function fakeEnemy(name: string): EnemyBrain {
  return {
    name, pos: v3(1, 0, 0), position: v3(1, 0, 0), yaw: 0, phase: EnemyPhase.Chase,
    isAlive: true, isActiveAndEnabled: true, isHolding: false,
    setTagRest() {}, stayPlanted() {},
    tryStartHeldThrow: () => true,
    tryStartTagPunch: () => true,
    place(p: THREE.Vector3, y?: number) { (this as any).pos.copy(p); if (y !== undefined) (this as any).yaw = y; },
  } as unknown as EnemyBrain;
}

function setup() {
  let now = 0;
  const env: PlacementEnv = {
    dt: () => 1 / 60, time: () => now,
    extendHitTimeout() {}, log() {},
  };
  const stats = new PlayerStats<any>(new LaunchOptions([]));
  const g = new PlayerGrapple<any>(stats, { position: v3(0, 0, 0), yaw: 0, faceTowards() {} },
    { AnkleStandoff: 0.85, AnkleLimitSeconds: 1.6, AnkleMashInputs: 8 });
  g.hooks.wristPenalty = () => 'none';
  const enemy = fakeEnemy('puncher'), captor = fakeEnemy('captor');
  g.begin(captor, GrappleKind.Back);
  return { env, g, enemy, captor, advance: (t: number) => { now += t; } };
}

describe('CanContinuePlacement', () => {
  test('背後拘束が続いている間だけ true', () => {
    const s = setup();
    expect(canContinuePlacement(s.enemy, s.captor, s.g, false, null, 2 /* Combo */)).toBe(true);
    s.g.release();
    expect(canContinuePlacement(s.enemy, s.captor, s.g, false, null, 2 /* Combo */)).toBe(false);
  });

  test('起点の投げは thrower 本人だけ', () => {
    const s = setup();
    expect(canContinuePlacement(s.enemy, s.captor, s.g, true, s.enemy, EnemyPhase.Chase)).toBe(true);
    expect(canContinuePlacement(s.enemy, s.captor, s.g, true, s.captor, EnemyPhase.Chase)).toBe(false);
  });
});

describe('PlaceThenAttack', () => {
  test('0.08 + dist*0.10 秒（0.10〜0.30）で目的地へ歩き、発注する', () => {
    const s = setup();
    const co = new Coroutines();
    let started = false;
    co.start(placeThenAttack(s.enemy, s.captor, v3(0, 0, 1.2), 0,
      PunchZone.Body, 1.2, false, false, s.env,
      () => true, () => true, v => { started = v; }));
    for (let i = 0; i < 40; i++) co.update();
    expect(started).toBe(true);
    expect(s.enemy.pos.distanceTo(v3(0, 0, 1.2))).toBeLessThan(1e-6);
  });

  test('途中で拘束が解けたら中断し、発注しない', () => {
    const s = setup();
    const co = new Coroutines();
    let started = false;
    co.start(placeThenAttack(s.enemy, s.captor, v3(0, 0, 1.2), 0,
      PunchZone.Body, 1.2, false, false, s.env,
      () => s.g.isGrappled, () => true, v => { started = v; }));
    s.g.release();
    for (let i = 0; i < 40; i++) co.update();
    expect(started).toBe(false);
  });

  test('発注が失敗しても 0.5 秒だけ待つ', () => {
    const s = setup();
    const co = new Coroutines();
    let attempts = 0, started = true;
    co.start(placeThenAttack(s.enemy, s.captor, v3(0, 0, 1.2), 0,
      PunchZone.Body, 0.01, false, false, s.env,
      () => true, () => { attempts++; return false; }, v => { started = v; }));
    for (let i = 0; i < 60; i++) { s.advance(1 / 60); co.update(); }
    expect(attempts).toBeGreaterThan(1);
    expect(started).toBe(false);
  });
});

describe('BeginOrderedAttack', () => {
  test('起点の投げは tryStartHeldThrow(positioned: true)', () => {
    const s = setup();
    expect(beginOrderedAttack(s.enemy, PunchZone.Body, true, false, 0, true, 0.24, s.env)).toBe(true);
  });

  test('打撃は左右交互・強さは打数で変わる・windup は段の表', () => {
    const calls: any[] = [];
    const e = fakeEnemy('p');
    e.tryStartTagPunch = (...args: any[]) => { calls.push(args); return true; };
    beginOrderedAttack(e, PunchZone.Body, false, false, 4, true, 0.24, s_env());
    expect(calls[0][3]).toBe(false); // forceLeft（cameraOnHerRight=true, 5 発目）
    expect(calls[0][4]).toBeCloseTo(1.48, 6); // BellyPowerBeats[4]
    expect(calls[0][5]).toBeCloseTo(1.30, 6); // BellyWindupBeats[4]

    const c2: any[] = [];
    e.tryStartTagPunch = (...args: any[]) => { c2.push(args); return true; };
    beginOrderedAttack(e, PunchZone.Face, false, true, 0, true, 0.24, s_env());
    expect(c2[0][4]).toBeCloseTo(1.45, 6); // トドメ顔
    expect(c2[0][5]).toBeCloseTo(1.38, 6);
  });
});

function s_env(): PlacementEnv {
  return { dt: () => 1 / 60, time: () => 0, extendHitTimeout() {}, log() {} };
}
