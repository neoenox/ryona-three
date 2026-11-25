// ?walladapter の結線確認: EnemyBrain を WallDirector の敵として回すと、
// 壁の段階 → 膝 → 二人がかり → 三人がかり → 投げ捨て → ダウン → 起き上がりまで進むこと。
import { describe, expect, test } from 'vitest';
import * as THREE from 'three';
import { EnemyBrain, type EnemyWorld } from '../../src/game/enemyBrain';
import { EnemyRole } from '../../src/core';
import { RyonaConfig } from '../../src/game/config/ryonaConfig';
import { PlayerGrapple } from '../../src/game/playerGrapple';
import { PlayerMotor } from '../../src/game/playerMotor';
import { PlayerStats } from '../../src/game/playerStats';
import { LaunchOptions } from '../../src/game/launchOptions';
import { WallDirectorAdapter } from '../../src/game/wallDirectorAdapter';
import { v3 } from '../../src/unity/math';

const DT = 1 / 60;

describe('WallDirectorAdapter と EnemyBrain の結線', () => {
  test('三人がかりまで進み、onHit と onToss が呼ばれる', () => {
    const stats = new PlayerStats<EnemyBrain>(new LaunchOptions([]));
    const body = { position: v3(0.55, 0, 0.95), yaw: 0.7, faceTowards() {} };
    const g = new PlayerGrapple<EnemyBrain>(stats, body, { AnkleStandoff: 0.85, AnkleLimitSeconds: 1.6, AnkleMashInputs: 8 });
    const motor = new PlayerMotor(stats);
    const site = {
      faceZ: -0.17, x: 0, name: 'wall',
      beginRise() {}, setRise() {}, retractAfterRelease() {},
    };
    let now = 0;
    const world: EnemyWorld<EnemyBrain> = {
      target: { get position() { return g.body.position; }, get forward() { return new THREE.Vector3(0, 0, 1); } },
      player: stats, grapple: g, group: null, time: () => now, random: Math.random,
    };
    const brains = [0, 1, 2].map(i => {
      const b = new EnemyBrain(world, RyonaConfig.instance.Enemy, null);
      b.name = String(i);
      b.role = EnemyRole.Striker;
      // 二体目・三人目は彼女の右側の持ち場へ歩いて来られる位置から始める。
      const spots = [v3(1.1, 0, 1.4), v3(-0.65, 0, 1.45), v3(-1.45, 0, 1.45)];
      b.place(spots[i], 0);
      return b;
    });
    const a = new WallDirectorAdapter<EnemyBrain>({
      grapple: g, stats, motor, site,
      startPosition: v3(0.55, 0, 0.95), startYaw: 0.7,
      pinSpot: v3(0, 0, 0), pinYaw: 0, wallNormal: v3(0, 0, 1), faceZ: -0.17,
      captor: brains[0], assist: brains[1],
      env: {
        enemies: () => brains, sites: [site],
        motor: { laneZ: 0, setLaneZOverride() {}, clearLaneZOverride() {}, snapToLaneFacing() {} },
      },
    });
    world.wall = a.director;
    let hits = 0;
    let tosses = 0;
    a.onHit = () => { hits++; };
    a.onToss = () => { tosses++; };
    a.start();

    const stages = new Set<number>();
    for (let i = 0; i < 2400; i++) {
      now += DT;
      g.update(DT, now);
      for (const b of brains) { b.update(DT); b.lateUpdate(DT); }
      a.update(DT);
      stages.add(g.session.stage);
    }

    expect(hits).toBeGreaterThan(6); // 二人がかり 6 発 + 三人がかり
    expect(tosses).toBe(1);
    expect(a.phase).toBe('done');
    expect(stages.has(8)).toBe(true); // Held
    expect(stages.has(9)).toBe(true); // TossWindup
  });
});
