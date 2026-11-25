// WallDirectorAdapter（WallDirector を WallSequence 相当の API で包む）のテスト。
import * as THREE from 'three';
import { describe, expect, test } from 'vitest';
import { AttackData, AttackKind, BodyPart, GrappleKind } from '../../src/core';
import { LaunchOptions } from '../../src/game/launchOptions';
import { GrappleBody, PlayerGrapple } from '../../src/game/playerGrapple';
import { PlayerMotor } from '../../src/game/playerMotor';
import { PlayerStats, PunchZone } from '../../src/game/playerStats';
import { WallPinSite, WallEnemy } from '../../src/game/wallDirector';
import { WallDirectorAdapter } from '../../src/game/wallDirectorAdapter';
import { WallStage } from '../../src/game/grappleSession';
import { v3 } from '../../src/unity/math';

const DT = 1 / 60;

class Enemy implements WallEnemy {
  isAlive = true; isActiveAndEnabled = true; isRising = false; isHolding = false;
  isPinning = false; isHandOffLocked = false; isWallAssisting = false; wallAssistReady = false;
  name = 'E'; moveSpeed = 3;
  position = v3(0, 0, 0); forward = v3(0, 0, 1);
  forceStagger() {} takeOverHold() {}
  beginWallAssist() { this.isWallAssisting = true; this.wallAssistReady = true; }
  releaseWallAssist() { this.isWallAssisting = false; this.wallAssistReady = false; }
  doWallSplitPunch(_scale: number, _zone?: PunchZone) {}
}

class Body implements GrappleBody {
  position = v3(0.55, 0, 0.95);
  yaw = Math.PI / 2;
  faceTowards() {}
}

function setup() {
  const stats = new PlayerStats<Enemy>(new LaunchOptions([]));
  const body = new Body();
  const g = new PlayerGrapple<Enemy>(stats, body, { AnkleStandoff: 0.85, AnkleLimitSeconds: 1.6, AnkleMashInputs: 8 });
  const captor = new Enemy();
  const motor = new PlayerMotor(stats);
  const site: WallPinSite = {
    faceZ: -0.17, x: 0, name: 'wall',
    beginRise() {}, setRise() {}, retractAfterRelease() {},
  };
  const a = new WallDirectorAdapter({
    grapple: g, stats, motor, site,
    startPosition: v3(0.55, 0, 0.95), startYaw: Math.PI / 2,
    env: { enemies: () => [captor], sites: [site], motor: {
      laneZ: 0, setLaneZOverride() {}, clearLaneZOverride() {}, snapToLaneFacing() {},
    } },
  });
  return { a, g, stats, body, captor, site };
}

describe('WallDirectorAdapter', () => {
  test('WallSequence 相当の読み取り口を提供する', () => {
    const { a, stats } = setup();
    expect(a.herPosition.x).toBeCloseTo(0.55, 6);
    expect(a.herPosition.z).toBeCloseTo(0.95, 6);
    expect(a.herYaw).toBeCloseTo(Math.PI / 2, 6);
    expect(a.player).toBe(stats.state);
    expect(a.session).toBe(a.grapple.session);
    expect(a.heldBelly).toBe(0);
    expect(a.punchesDone).toBe(false);
    expect(a.isDone).toBe(false);
  });

  test('start で位置と HP を戻す', () => {
    const { a, stats } = setup();
    a.grapple.body.position.set(2, 0, 2);
    stats.state.applyHpDamage(20);
    a.start();
    expect(a.herPosition.x).toBeCloseTo(0.55, 6);
    expect(stats.state.hp).toBe(stats.state.maxHp);
    expect(a.elapsed).toBe(0);
  });

  test('update で WallDirector の進行が動き、段階通知がくる', () => {
    const { a, g, captor, site } = setup();
    a.director.beginWallPin(captor as never, v3(0, 0, 0), 0, v3(0, 0, 1), -0.17, site);
    const stages: WallStage[] = [];
    a.onStage = s => { stages.push(s); };
    let now = 0;
    for (let i = 0; i < 90; i++) {
      now += DT;
      g.update(DT, now);
      a.update(DT);
    }
    expect(a.elapsed).toBeCloseTo(90 * DT, 5);
    expect(stages.length).toBeGreaterThan(0);
    expect(stages[0]).toBe(WallStage.Grab);
  });

  test('倒れて起き上がるまで phase が wall → down へ', () => {
    const { a, stats } = setup();
    expect(a.phase).toBe('wall');
    stats.forceDown({ seconds: 1, reason: 'test' });
    a.update(DT);
    expect(a.phase).toBe('down');
  });

  test('WallSequence 互換の追加 API（adhere / toss / strikeOf / 撮影フラグ）', () => {
    const { a } = setup();
    expect(typeof a.adhereWeight).toBe('number');
    expect(typeof a.tossSide).toBe('number');
    expect(a.strikeOf({} as never)).toBeNull();
    expect(a.downAge).toBe(0);
    expect(a.forcedTossForward).toBeNull();
    expect(a.autoGetUp).toBe(true);
    expect(a.random).toBeTypeOf('function');
    expect(a.isDone).toBe(false);
  });
});

/** 拘束役・二体目を明示したアダプタ（?walladapter の結線と同じ形）。 */
function setupWithEnemies() {
  const stats = new PlayerStats<Enemy>(new LaunchOptions([]));
  const body = new Body();
  const g = new PlayerGrapple<Enemy>(stats, body, { AnkleStandoff: 0.85, AnkleLimitSeconds: 1.6, AnkleMashInputs: 8 });
  const captor = new Enemy(); captor.name = '拘束役';
  const assist = new Enemy(); assist.name = '二体目';
  const motor = new PlayerMotor(stats);
  const site: WallPinSite = {
    faceZ: -0.17, x: 0, name: 'wall',
    beginRise() {}, setRise() {}, retractAfterRelease() {},
  };
  const a = new WallDirectorAdapter<Enemy>({
    grapple: g, stats, motor, site,
    startPosition: v3(0.55, 0, 0.95), startYaw: Math.PI / 2,
    pinSpot: v3(0, 0, 0), pinYaw: 0, wallNormal: v3(0, 0, 1), faceZ: -0.17,
    captor, assist,
    env: { enemies: () => [captor, assist], sites: [site], motor: {
      laneZ: 0, setLaneZOverride() {}, clearLaneZOverride() {}, snapToLaneFacing() {},
    } },
  });
  return { a, g, stats, body, captor, assist, site, motor };
}

describe('WallDirectorAdapter の WallSequence 互換の読み取り口（差し替え用）', () => {
  test('captor / assist が WallBrain 互換で読める', () => {
    const { a, captor, assist } = setupWithEnemies();
    expect(a.captor.name).toBe('拘束役');
    expect(a.assist.name).toBe('二体目');
  });

  test('motor.isAirborne がPlayerMotor の値を返す', () => {
    const { a, motor, stats } = setupWithEnemies();
    expect(a.motor.isAirborne).toBe(false);
    stats.onLaunch = (d, h, dir) => motor.launchBack(d, h, dir);
    stats.forceDown({ seconds: 1, reason: 'test', launchDistance: 1.7, launchHeight: 0.95 });
    expect(a.motor.isAirborne).toBe(true);
  });

  test('phase に pause が含まれ、猶予フラグから組み立てられる', () => {
    const { a, g } = setupWithEnemies();
    expect(a.phase).toBe('wall');
    g.session.wallPauseActive = true;
    a.update(DT);
    expect(a.phase).toBe('pause');
    g.session.wallPauseActive = false;
    a.update(DT);
    expect(a.phase).toBe('wall');
  });

  test('strikeOf がいまの打撃枠を返す', () => {
    const { a, g, captor } = setupWithEnemies();
    expect(a.strikeOf(captor)).toBeNull();
    const slot = g.session.claimStrike(captor);
    expect(slot).not.toBeNull();
    slot!.windup = 0.21;
    slot!.age = 0.07;
    expect(a.strikeOf(captor)).toEqual({ age: 0.07, windup: 0.21, interval: expect.any(Number) });
  });

  test('onHit が WallHit 互換の情報で呼ばれる', () => {
    const { a, stats } = setupWithEnemies();
    a.start(); // 掴まれている状態にして、腹ダメージが heldBelly に溜まるようにする
    const hits: { index: number; impact: number; damage: number }[] = [];
    a.onHit = h => { hits.push({ index: h.index, impact: h.impact, damage: h.damage }); };
    const punch = new AttackData({
      id: 'wall_split_punch', kind: AttackKind.Light, damage: 6,
      partDamage: 0, targetPart: BodyPart.Torso, flinch: 4,
      startupSeconds: 0, activeSeconds: 0, recoverySeconds: 0,
    });
    stats.receiveHit(stats.state, punch, null, 3);
    expect(hits).toHaveLength(1);
    expect(hits[0].index).toBe(0);
    expect(hits[0].impact).toBeGreaterThan(0);
    expect(hits[0].damage).toBeGreaterThan(0);
    expect(a.heldBelly).toBeGreaterThan(0);
  });

  test('投げ捨ての段階で onToss が 1 回だけ呼ばれる', () => {
    const { a, g } = setupWithEnemies();
    const tosses: { forward: boolean; side: number }[] = [];
    a.onToss = info => { tosses.push(info); };
    g.session.setStage(WallStage.TossWindup);
    a.update(DT);
    a.update(DT);
    expect(tosses).toHaveLength(1);
    expect(tosses[0].side).toBe(1);
  });

  test('start で WallDirector の壁拘束が始まる', () => {
    const { a, g, captor } = setupWithEnemies();
    a.start();
    expect(g.isGrappled).toBe(true);
    expect(g.isWallPin).toBe(true);
    expect(g.captor).toBe(captor);
    expect(a.elapsed).toBe(0);
  });

  test('forcedTossForward が WallDirector 側へ反映される', () => {
    const { a } = setupWithEnemies();
    a.forcedTossForward = true;
    expect(a.forcedTossForward).toBe(true);
    expect(a.director.env.forcedTossForward).toBe(true);
  });
});
