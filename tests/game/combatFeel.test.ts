// CombatFeel（戦闘の手触りの演出ディレクター）の移植のテスト。期待値は CombatFeel.cs の式・定数から出した。
import { describe, expect, test } from 'vitest';
import { AttackData, AttackKind, AttackLibrary, HitResult, StaggerTier } from '../../src/core';
import { CombatFeel, CombatFeelEnv } from '../../src/game/feel/combatFeel';
import { SfxId } from '../../src/game/feel/proceduralSfx';
import { LaunchOptions } from '../../src/game/launchOptions';
import { PlayerStats, PunchZone } from '../../src/game/playerStats';
import { Signal } from '../../src/game/signal';

function setup(random = 0.9) {
  const calls = { shake: [] as [number, number][], stop: [] as number[], flash: [] as number[], sfx: [] as [SfxId, number][] };
  let time = 0, rnd = random, groundPunch = false;
  const env: CombatFeelEnv = {
    shake: (a, d) => calls.shake.push([a, d]),
    hitStop: s => calls.stop.push(s),
    flash: a => calls.flash.push(a),
    playSfx: (id, v = 1) => calls.sfx.push([id, v]),
    time: () => time,
    random: () => rnd,
    isApplyingGroundPunch: () => groundPunch,
  };
  const combat = { attackStarted: new Signal<AttackData>(), hitLanded: new Signal<HitResult>() };
  const stats = new PlayerStats<never>(new LaunchOptions([]));
  const feel = new CombatFeel(env, combat, stats);
  return { calls, combat, stats, feel, setTime: (t: number) => { time = t; }, setRandom: (r: number) => { rnd = r; }, setGround: (g: boolean) => { groundPunch = g; } };
}

describe('こちらの攻撃', () => {
  test('振った音。当てると打撃音・揺れ・ヒットストップ。重い一撃は揺れ ×1.4、止まり ×1.3', () => {
    const h = setup();
    h.combat.attackStarted.emit(AttackLibrary.light());
    expect(h.calls.sfx[0]).toEqual([SfxId.Swing, 1]);
    h.combat.hitLanded.emit(new HitResult(8, StaggerTier.Small));
    expect(h.calls.sfx[1]).toEqual([SfxId.Impact, 1]);
    expect(h.calls.shake[0][0]).toBeCloseTo(0.06, 6);
    expect(h.calls.shake[0][1]).toBeCloseTo(0.16, 6);
    expect(h.calls.stop[0]).toBeCloseTo(0.065, 6);
    h.combat.attackStarted.emit(AttackLibrary.heavy());
    h.combat.hitLanded.emit(new HitResult(20, StaggerTier.Medium));
    expect(h.calls.shake[1][0]).toBeCloseTo(0.06 * 1.4, 6);
    expect(h.calls.stop[1]).toBeCloseTo(0.065 * 1.3, 6);
    // 直近の種別だけを見る（弱に戻れば通常）
    h.combat.attackStarted.emit(new AttackData({ kind: AttackKind.Light }));
    h.combat.hitLanded.emit(new HitResult(8, StaggerTier.Small));
    expect(h.calls.shake[2][0]).toBeCloseTo(0.06, 6);
  });

  test('購読を外す（dispose）と反応しない', () => {
    const h = setup();
    h.feel.dispose();
    h.combat.attackStarted.emit(AttackLibrary.light());
    h.combat.hitLanded.emit(new HitResult(8, StaggerTier.Small));
    expect(h.calls.sfx.length).toBe(0);
  });
});

describe('被弾（OnHitReceived）', () => {
  test('強さで重みが変わる: 小 0.75 / 中 1.0 / 大 1.35（揺れとヒットストップの倍率、打撃音の音量は大だけ 1.0）', () => {
    const small = setup(), mid = setup(), large = setup();
    small.stats.lastHitZone = PunchZone.Face;
    mid.stats.lastHitZone = PunchZone.Face;
    large.stats.lastHitZone = PunchZone.Face;
    small.feel.onHitReceived(new HitResult(3, StaggerTier.Small));
    mid.feel.onHitReceived(new HitResult(5, StaggerTier.Medium));
    large.feel.onHitReceived(new HitResult(9, StaggerTier.Large));
    expect(small.calls.shake[0][0]).toBeCloseTo(0.12 * 0.75, 6);
    expect(mid.calls.shake[0][0]).toBeCloseTo(0.12, 6);
    expect(large.calls.shake[0][0]).toBeCloseTo(0.12 * 1.35, 6);
    expect(small.calls.shake[0][1]).toBeCloseTo(0.26, 6);
    expect(small.calls.stop[0]).toBeCloseTo(0.07 * 0.75, 6);
    expect(large.calls.stop[0]).toBeCloseTo(0.07 * 1.35, 6);
    expect(small.calls.sfx[0]).toEqual([SfxId.Impact, 0.8]);
    expect(mid.calls.sfx[0]).toEqual([SfxId.Impact, 0.8]);
    expect(large.calls.sfx[0]).toEqual([SfxId.Impact, 1]);
    expect(small.calls.sfx[1]).toEqual([SfxId.Stagger, 0.7]);
  });

  test('拘束中の顔パン（タッグ）は、揺れを強め（×1.55）短く（×0.60）、止まりは 0.035 秒の短いもの。音は強め', () => {
    const h = setup();
    h.stats.lastHitWasTagPunch = true;
    h.stats.lastHitZone = PunchZone.Face;
    h.feel.onHitReceived(new HitResult(5, StaggerTier.Small));
    expect(h.calls.shake[0][0]).toBeCloseTo(0.12 * 1.55, 6);
    expect(h.calls.shake[0][1]).toBeCloseTo(0.26 * 0.60, 6);
    expect(h.calls.stop[0]).toBe(0.035);
    expect(h.calls.sfx[0]).toEqual([SfxId.Impact, 1]);
    // ダメージが 0 なら顔パンの扱いにしない
    const z = setup();
    z.stats.lastHitWasTagPunch = true;
    z.stats.lastHitZone = PunchZone.Face;
    z.feel.onHitReceived(new HitResult(0, StaggerTier.Small));
    expect(z.calls.shake[0][0]).toBeCloseTo(0.12 * 0.75, 6);
  });

  test('床の上で殴られている間（馬乗り）は、ヒットストップを 0.025 秒に短くする', () => {
    const h = setup();
    h.setGround(true);
    h.stats.lastHitZone = PunchZone.Face;
    h.feel.onHitReceived(new HitResult(3, StaggerTier.Medium));
    expect(h.calls.stop[0]).toBeCloseTo(0.025, 6);
  });

  test('声: 腹は腹用（拘束中の腹パンは乱数で半々に強い被弾用）、顔は強さで小 / 大 / 崩し = 大、中は半々', () => {
    const belly = setup(0.9);
    belly.stats.lastHitZone = PunchZone.Body;
    belly.feel.onHitReceived(new HitResult(5, StaggerTier.Medium));
    expect(belly.calls.sfx[2][0]).toBe(SfxId.HurtBelly);
    const held = setup(0.1);
    held.stats.lastHitZone = PunchZone.Body;
    held.stats.lastHitWasHeldBelly = true;
    held.feel.onHitReceived(new HitResult(5, StaggerTier.Medium));
    expect(held.calls.sfx[2][0]).toBe(SfxId.HurtLarge);
    const heldHigh = setup(0.9);
    heldHigh.stats.lastHitZone = PunchZone.Body;
    heldHigh.stats.lastHitWasHeldBelly = true;
    heldHigh.feel.onHitReceived(new HitResult(5, StaggerTier.Medium));
    expect(heldHigh.calls.sfx[2][0]).toBe(SfxId.HurtBelly);
    const voiceOf = (tier: StaggerTier, r = 0.9) => {
      const h2 = setup(r);
      h2.stats.lastHitZone = PunchZone.Face;
      h2.feel.onHitReceived(new HitResult(5, tier));
      return h2.calls.sfx[2][0];
    };
    expect(voiceOf(StaggerTier.Small)).toBe(SfxId.HurtSmall);
    expect(voiceOf(StaggerTier.Large)).toBe(SfxId.HurtLarge);
    expect(voiceOf(StaggerTier.GuardBreak)).toBe(SfxId.HurtLarge);
    expect(voiceOf(StaggerTier.Medium, 0.1)).toBe(SfxId.HurtSmall);
    expect(voiceOf(StaggerTier.Medium, 0.9)).toBe(SfxId.HurtLarge);
  });

  test('被弾の声は 0.55 秒あけて鳴らす（連続で殴られても「あっあっあっ」にしない）。音（打撃・のけぞり）は毎回鳴る', () => {
    const h = setup();
    h.stats.lastHitZone = PunchZone.Face;
    h.setTime(10);
    h.feel.onHitReceived(new HitResult(3, StaggerTier.Small));
    h.setTime(10.3);
    h.feel.onHitReceived(new HitResult(3, StaggerTier.Small));
    h.setTime(10.6);
    h.feel.onHitReceived(new HitResult(3, StaggerTier.Small));
    const voices = h.calls.sfx.filter(([id]) => id === SfxId.HurtSmall);
    expect(voices.length).toBe(2); // 10.0 と 10.6
    expect(h.calls.sfx.filter(([id]) => id === SfxId.Impact).length).toBe(3);
    // 間隔 0 なら毎回
    const z = setup();
    z.feel.hurtVoiceInterval = 0;
    z.stats.lastHitZone = PunchZone.Face;
    z.feel.onHitReceived(new HitResult(3, StaggerTier.Small));
    z.feel.onHitReceived(new HitResult(3, StaggerTier.Small));
    expect(z.calls.sfx.filter(([id]) => id === SfxId.HurtSmall).length).toBe(2);
  });

  test('PlayerStats の被弾イベントを購読して反応する', () => {
    const h = setup();
    h.stats.hitReceived.emit(new HitResult(5, StaggerTier.Large));
    expect(h.calls.shake.length).toBe(1);
    expect(h.calls.stop.length).toBe(1);
  });
});

describe('壁の演出', () => {
  test('叩きつけ: 揺れ 0.22 / 0.30 秒。3 人がかり: 重みで揺れ・止まり・フラッシュが強まる（0.7 以上でフラッシュ）。締め: 大きく揺れ、止まり、光る', () => {
    const h = setup();
    h.feel.onWallSlam();
    expect(h.calls.shake[0]).toEqual([0.22, 0.30]);
    h.feel.onWallGangHit(0.5);
    expect(h.calls.shake[1][0]).toBeCloseTo(0.08 + 0.16 * 0.5, 6);
    expect(h.calls.shake[1][1]).toBe(0.20);
    expect(h.calls.stop[0]).toBeCloseTo(0.04 + 0.05 * 0.5, 6);
    expect(h.calls.flash.length).toBe(0);
    h.feel.onWallGangHit(1.0);
    expect(h.calls.flash[0]).toBeCloseTo(0.5, 6);
    h.feel.onWallSplitFinisher();
    expect(h.calls.shake[3]).toEqual([0.30, 0.45]);
    expect(h.calls.stop[2]).toBe(0.16);
    expect(h.calls.flash[1]).toBe(0.7);
  });

  test('wallFeel は WallDirector の feel にそのまま渡せる', () => {
    const h = setup();
    h.feel.wallFeel.onWallSlam();
    h.feel.wallFeel.onWallGangHit(0.8);
    h.feel.wallFeel.onWallSplitFinisher();
    expect(h.calls.shake.length).toBe(3);
  });
});
