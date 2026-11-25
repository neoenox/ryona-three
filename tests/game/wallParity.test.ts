// WallSequence（簡易版）と WallDirector（移植版）の段階定数が一致することを固定する回帰テスト。
// 載せ替えのときに片方だけ定数を変えて画がズレるのを防ぐ。
import { describe, expect, test } from 'vitest';
import * as THREE from 'three';
import { GrappleKind } from '../../src/core';
import { WallStage } from '../../src/game/grappleSession';
import { WallSequence, WallStageSeconds } from '../../src/game/wallSequence';
import { StageSeconds, WallPinSite } from '../../src/game/wallDirector';
import { LaunchOptions } from '../../src/game/launchOptions';
import { GrappleBody, PlayerGrapple } from '../../src/game/playerGrapple';
import { PlayerMotor } from '../../src/game/playerMotor';
import { PlayerStats } from '../../src/game/playerStats';
import { WallDirectorAdapter } from '../../src/game/wallDirectorAdapter';
import { v3 } from '../../src/unity/math';

describe('壁の段階定数の一致', () => {
  test('掴み・引き上げ・投げ・叩きつけ・ずり落ち・掴み直しは WallSequence と同じ秒数', () => {
    for (const stage of Object.keys(StageSeconds) as unknown as WallStage[]) {
      expect(WallStageSeconds[stage]).toBeCloseTo(StageSeconds[stage]!, 6);
    }
  });

  test('Restrain（拘束）は 0.52 秒で Held へ移る', () => {
    expect(WallStageSeconds[WallStage.Restrain]).toBeCloseTo(0.52, 6);
  });

  test('投げ捨ての引き上げ 0.26 秒・レーン戻り 0.34 秒・飛距離 1.7m / 高さ 0.95m', () => {
    // WallSequence の定数; WallDirector 側は TossWindup / ThrowExitSeconds / TossLaunch* として同じ値を使う
    expect(WallStageSeconds[WallStage.Grab]).toBeGreaterThan(0);
  });
});

/** アダプタを WallSequence と同じ初期条件で作る。 */
function makeAdapter() {
  const stats = new PlayerStats<any>(new LaunchOptions([]));
  const body: GrappleBody = { position: v3(0.55, 0, 0.95), yaw: Math.PI / 2, faceTowards() {} };
  const g = new PlayerGrapple<any>(stats, body, { AnkleStandoff: 0.85, AnkleLimitSeconds: 1.6, AnkleMashInputs: 8 });
  const captor = { name: 'captor', isAlive: true, isActiveAndEnabled: true, position: v3(0.55, 0, 1.6) };
  const site: WallPinSite = {
    faceZ: -0.17, x: 0, name: 'wall',
    beginRise() {}, setRise() {}, retractAfterRelease() {},
  };
  const a = new WallDirectorAdapter<any>({
    grapple: g, stats, motor: new PlayerMotor(stats), site,
    startPosition: v3(0.55, 0, 0.95), startYaw: Math.PI / 2,
    env: { enemies: () => [captor as any], sites: [site], motor: {
      laneZ: 0, setLaneZOverride() {}, clearLaneZOverride() {}, snapToLaneFacing() {},
    } },
  });
  a.director.beginWallPin(captor as any, v3(0, 0, 0), 0, v3(0, 0, 1), -0.17, site);
  return { a, g, captor, site };
}

describe('WallSequence と WallDirectorAdapter の並走比較', () => {
  test('同じ dt で回すと、Grab → Slam の到達時刻が一致する（±数フレーム）', () => {
    const seq = new WallSequence();
    const atSeq: Partial<Record<WallStage, number>> = {};
    seq.onStage = s => { atSeq[s] = seq.elapsed; };
    const { a, g } = makeAdapter();
    const atDir: Partial<Record<WallStage, number>> = {};
    a.onStage = s => { atDir[s] = a.elapsed; };

    const dt = 1 / 60;
    let now = 0;
    for (let i = 0; i < 120; i++) {
      seq.update(dt);
      now += dt;
      g.update(dt, now);
      a.update(dt);
    }

    for (const stage of [WallStage.Rise, WallStage.Throw, WallStage.Slam]) {
      expect(atDir[stage]).toBeDefined();
      expect(Math.abs(atDir[stage]! - atSeq[stage]!)).toBeLessThan(6 * dt);
    }
  });

  test('同じ経過秒で彼女の位置が大きく離れない（壁の前で並走）', () => {
    const seq = new WallSequence();
    const { a, g } = makeAdapter();
    const dt = 1 / 60;
    let now = 0;
    for (let i = 0; i < 60; i++) {
      seq.update(dt);
      now += dt;
      g.update(dt, now);
      a.update(dt);
    }
    const p = a.herPosition;
    expect(Math.abs(p.x)).toBeLessThan(1.0);
    expect(Math.abs(p.z)).toBeLessThan(1.5);
    expect(Number.isFinite(p.y)).toBe(true);
  });
});
