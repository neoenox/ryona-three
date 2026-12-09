import { describe, it, expect } from 'vitest';
import * as THREE from 'three';
import { EncounterDirector, StartX, EntrySpacing, bestTimeKeyFor, type EncounterHost } from '../../src/game/encounterDirector';
import { BeltScreenLock } from '../../src/game/beltScreenLock';
import { LaunchOptions } from '../../src/game/launchOptions';
import { EnemyRole } from '../../src/core';
import type { EnemyBrain } from '../../src/game/enemyBrain';

class FakeEnemy {
  position = new THREE.Vector3(100, 0, 0);
  yaw = 0;
  isAlive = true;
  canPin = false;
  role: EnemyRole = EnemyRole.Striker;
  revived = 0;
  constructor(public name: string) {}
  place(p: THREE.Vector3, yaw?: number) { this.position.copy(p); if (yaw !== undefined) this.yaw = yaw; }
  revive() { this.isAlive = true; this.revived++; }
  kill() { this.isAlive = false; }
}

function setup(opts: { enemies?: FakeEnemy[]; options?: LaunchOptions } = {}) {
  const enemies = opts.enemies ?? [new FakeEnemy('A'), new FakeEnemy('B'), new FakeEnemy('C')];
  const player = { position: new THREE.Vector3(-6, 0, 0) };
  const motor = { forwardLimitX: Infinity, backLimitX: -Infinity, position: player.position };
  const camera = { currentX: -6, gateMaxX: Infinity, gateMinX: -Infinity, snapTo(x: number) { this.currentX = x; }, screenHalfWidth: (_z: number) => 5 };
  const lock = new BeltScreenLock(camera, motor);
  const store = new Map<string, string>();
  const sounds: string[] = [];
  let now = 0;
  const host: EncounterHost = {
    now: () => now, player, camera, screenLock: lock,
    heightOf: b => ({ A: 1.6, B: 1.8, C: 1.7 } as Record<string, number>)[b.name] ?? 0,
    playBodyDrop: (_p, v) => sounds.push(`drop:${v}`),
    playEntry: () => sounds.push('entry'),
    playClear: () => sounds.push('clear'),
    storage: { getItem: k => store.get(k) ?? null, setItem: (k, v) => { store.set(k, v); } },
  };
  const dir = new EncounterDirector(host, opts.options);
  const brains = enemies as unknown as EnemyBrain[];
  const tick = (dt: number, n = 1) => { for (let i = 0; i < n; i++) { now += dt; dir.update(dt); } };
  const killAll = () => { for (const e of enemies) { if (e.isAlive) { e.kill(); dir.onDied(e as unknown as EnemyBrain); } } };
  return { dir, enemies, brains, player, motor, camera, lock, store, sounds, tick, killAll, setNow: (t: number) => { now = t; } };
}

describe('BeltScreenLock', () => {
  it('lockAt(initial) でカメラを寄せ、lateUpdate で歩ける幅とゲートを入れる', () => {
    const s = setup();
    s.lock.lockAt(-6, true);
    expect(s.camera.currentX).toBe(-6);
    s.lock.lateUpdate();
    // 半幅 5 - 余白 0.5 = 4.5
    expect(s.motor.forwardLimitX).toBeCloseTo(-1.5, 6);
    expect(s.motor.backLimitX).toBeCloseTo(-10.5, 6);
    // ゲートは歩ける幅（± 4.5）＋揺れ幅（0.5）まで開く。固定 ±0.5 だと端で体が切れた（2026-12-05）。
    expect(s.camera.gateMaxX).toBeCloseTo(-1, 6);
    expect(s.camera.gateMinX).toBeCloseTo(-11, 6);
  });
  it('release で制限を戻し、未ロックなら何もしない', () => {
    const s = setup();
    s.lock.release();
    expect(s.lock.isLocked).toBe(false);
    s.lock.lockAt(0);
    s.lock.lateUpdate();
    s.lock.release();
    expect(s.lock.isLocked).toBe(false);
    expect(s.motor.forwardLimitX).toBe(Infinity);
    expect(s.camera.gateMinX).toBe(-Infinity);
  });
  it('画面が極端に狭くても歩ける幅は片側 0.2m 以上', () => {
    const s = setup();
    s.camera.screenHalfWidth = () => 0.3;
    s.lock.lockAt(0);
    s.lock.lateUpdate();
    expect(s.motor.forwardLimitX).toBeCloseTo(0.2, 6);
  });
});

describe('EncounterDirector', () => {
  it('start で最初のアリーナをロックし、第一波を右端の外へ 1.6m 間隔で入れる', () => {
    const s = setup();
    s.dir.start(s.brains);
    expect(s.lock.isLocked).toBe(true);
    expect(s.lock.lockX).toBe(StartX);
    expect(s.dir.wave).toBe(1);
    // edge = max(center + half(5) + 1, playerX + 2.2) = -6 + 6 = 0
    expect(s.dir.lastEntryX).toBeCloseTo(0, 6);
    s.enemies.forEach((e, i) => {
      expect(e.position.x).toBeCloseTo(i * EntrySpacing, 6);
      expect(e.yaw).toBeCloseTo(-Math.PI / 2, 6);
      expect(e.revived).toBe(1);
    });
    expect(s.sounds).toContain('entry');
  });

  it('役割は背丈で決まる（一番高い B が掴み役、真ん中 C が道具役、A が打撃役）', () => {
    const s = setup();
    s.dir.start(s.brains);
    expect(s.enemies[1].role).toBe(EnemyRole.Grappler);
    expect(s.enemies[1].canPin).toBe(true);
    expect(s.enemies[2].role).toBe(EnemyRole.Tools);
    expect(s.enemies[0].role).toBe(EnemyRole.Striker);
    expect(s.enemies[0].canPin).toBe(false);
  });

  it('敵が居なければロックも波も出さない', () => {
    const s = setup({ enemies: [] });
    s.dir.start([]);
    expect(s.lock.isLocked).toBe(false);
    expect(s.dir.wave).toBe(0);
  });

  it('同じアリーナの次の波は、全滅から waveGap(1.2 秒) 後に出る', () => {
    const s = setup();
    s.dir.start(s.brains);
    s.killAll();
    expect(s.dir.kills).toBe(3);
    expect(s.dir.cleared).toBe(true);
    s.tick(0.5, 2); // 1.0 秒
    expect(s.dir.wave).toBe(1);
    s.tick(0.5); // 1.5 秒
    expect(s.dir.wave).toBe(2);
    expect(s.dir.alive).toBe(3);
    expect(s.lock.isLocked).toBe(true);
  });

  it('生きている敵が居る間は次の波を出さない', () => {
    const s = setup();
    s.dir.start(s.brains);
    s.enemies[0].kill();
    s.dir.onDied(s.brains[0]);
    s.tick(1, 5);
    expect(s.dir.wave).toBe(1);
    expect(s.dir.alive).toBe(2);
  });

  it('アリーナの最後の波を片付けるとロックが外れ、入場地点まで歩くと次をロックして入る', () => {
    const s = setup();
    s.dir.start(s.brains);
    s.killAll();
    s.tick(2); // 波 2（同じアリーナ）
    expect(s.dir.wave).toBe(2);
    expect(s.dir.arenaMovingNext).toBe(true);
    s.killAll();
    expect(s.lock.isLocked).toBe(false); // 次は別アリーナなので解除
    s.tick(2, 3);
    expect(s.dir.wave).toBe(2); // まだ歩いていない
    // 次のアリーナ中心 4、入場 X = 4 - 2 = 2
    expect(s.dir.nextTriggerX).toBeCloseTo(2, 6);
    s.player.position.x = 1.9;
    s.tick(0.1);
    expect(s.dir.wave).toBe(2);
    s.player.position.x = 2.0;
    s.tick(0.1);
    expect(s.dir.wave).toBe(3);
    expect(s.lock.lockX).toBeCloseTo(4, 6);
  });

  it('入場位置は彼女の目の前（minSpawnGap 2.2m 未満）にならない', () => {
    const s = setup();
    s.dir.start(s.brains);
    s.killAll();
    s.player.position.x = 3; // アリーナ 0 の edge(0) より右に居る
    s.tick(2);
    expect(s.dir.lastEntryX).toBeCloseTo(3 + 2.2, 6);
  });

  it('決められた波数を片付けるとステージクリア（時間を記録し、ロック解除・クリア音）', () => {
    const s = setup();
    s.dir.maxWaves = 1;
    s.dir.start(s.brains);
    s.tick(10);
    s.killAll();
    s.tick(0.1);
    expect(s.dir.stageCleared).toBe(true);
    expect(s.dir.clearTimeSeconds).toBeCloseTo(10.1, 5);
    expect(s.dir.bestClearSeconds).toBeCloseTo(10.1, 5);
    expect(s.store.get(bestTimeKeyFor(3))).toBeDefined();
    expect(s.sounds).toContain('clear');
    expect(s.lock.isLocked).toBe(false);
    const runAfter = s.dir.runSeconds;
    s.tick(1);
    expect(s.dir.runSeconds).toBe(runAfter); // クリア後は時間が進まない
  });

  it('ベストより遅いクリアは記録を更新しない。保存済みのベストを読み込む', () => {
    const s = setup();
    s.store.set(bestTimeKeyFor(3), '5');
    s.dir.maxWaves = 1;
    s.dir.start(s.brains);
    expect(s.dir.bestClearSeconds).toBe(5);
    s.tick(10);
    s.killAll();
    s.tick(0.1);
    expect(s.dir.bestClearSeconds).toBe(5);
    expect(s.store.get(bestTimeKeyFor(3))).toBe('5');
  });

  it('検証用の起動引数（-maxwaves / -screenspan）では記録を更新しない。値は差し替わる', () => {
    const s = setup({ options: LaunchOptions.fromArgs(['-maxwaves=1', '-screenspan=7']) });
    expect(s.dir.maxWaves).toBe(1);
    expect(s.dir.arenaPitch).toBe(7);
    s.dir.start(s.brains);
    s.killAll();
    s.tick(0.1);
    expect(s.dir.stageCleared).toBe(true);
    expect(s.store.has(bestTimeKeyFor(3))).toBe(false);
  });

  it('-maxwaves=0 は無限（クリアしない）で、最後のアリーナに留まる', () => {
    const s = setup({ options: LaunchOptions.fromArgs(['-maxwaves=0']) });
    s.dir.start(s.brains);
    for (let i = 0; i < 14; i++) {
      s.killAll();
      s.player.position.x = 1000;
      s.tick(2);
    }
    expect(s.dir.stageCleared).toBe(false);
    expect(s.dir.wave).toBeGreaterThan(10);
  });

  it('撃破の着地音は bodyDropDelay(0.7 秒) 後に鳴る', () => {
    const s = setup();
    s.dir.start(s.brains);
    s.enemies[0].kill();
    s.dir.onDied(s.brains[0]);
    s.tick(0.5);
    expect(s.sounds.filter(x => x.startsWith('drop'))).toHaveLength(0);
    s.tick(0.3);
    expect(s.sounds.filter(x => x.startsWith('drop'))).toEqual(['drop:0.95']);
    s.tick(1);
    expect(s.sounds.filter(x => x.startsWith('drop'))).toHaveLength(1);
  });

  it('波数は ArenaCount × WavesPerArena に追従する（既定 10）', () => {
    expect(setup().dir.maxWaves).toBe(10);
  });

  it('start は 1 度だけ効く', () => {
    const s = setup();
    s.dir.start(s.brains);
    s.dir.start(s.brains);
    expect(s.dir.wave).toBe(1);
    expect(s.enemies[0].revived).toBe(1);
  });
});
