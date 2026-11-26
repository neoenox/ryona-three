import { describe, it, expect, vi } from 'vitest';
import { PunchZone } from '../../src/game/playerStats';
import { Coroutines } from '../../src/game/coroutines';
import { HeldBellyPunchDirector, HeldPunchPhase } from '../../src/game/heldBellyPunchDirector';

const enterCombo = (d: HeldBellyPunchDirector) => {
  (d as unknown as { phase: HeldPunchPhase }).phase = HeldPunchPhase.Combo;
};

const baseEnv = () => ({
  dt: () => 1 / 60,
  time: () => 0,
  extendHitTimeout: vi.fn(),
  enemies: () => [],
  stats: {} as any,
  random: () => 0.4,
  tryChain: () => false,
  isCameraFocusing: () => false,
  coroutines: new Coroutines(),
  setFinisherHoist: vi.fn(),
  setFinisherBuckle: vi.fn(),
  beginCaptorEvade: vi.fn(),
  forceDownForFinisher: vi.fn(),
  holdCamera: vi.fn(),
  onFinisherImpact: vi.fn(),
  tryOrderFinisherAttack: vi.fn().mockReturnValue(true),
  log: vi.fn(),
});

describe('HeldBellyPunchDirector のトドメ', () => {
  it('コンボ完了で引き渡せなければ Finisher に入り、抱え上げる', () => {
    const env = baseEnv();
    const d = new HeldBellyPunchDirector(env as any);
    d.onGrappleStarted({ isGrappled: true, captor: null } as any);
    enterCombo(d);
    for (let i = 0; i < 5; i++) d.onHit(PunchZone.Body);
    expect(d.currentPhase).toBe(HeldPunchPhase.Finisher);
    expect(env.setFinisherHoist).toHaveBeenCalledWith(true);
  });

  it('抱え上げのあとトドメを発注し、命中で倒す', () => {
    const env = baseEnv();
    const d = new HeldBellyPunchDirector(env as any);
    d.onGrappleStarted({ isGrappled: true, captor: null } as any);
    enterCombo(d);
    for (let i = 0; i < 5; i++) d.onHit(PunchZone.Body);
    // FinisherHoistSeconds = 0.55。1 回目でホイストを消費し、2 回目で発注する。
    d.update(0.6, null);
    d.update(0.01, null);
    expect(env.tryOrderFinisherAttack).toHaveBeenCalledWith(PunchZone.Body);
    d.onFinisherHit(PunchZone.Body);
    expect(env.onFinisherImpact).toHaveBeenCalledWith(PunchZone.Body);
    expect(env.forceDownForFinisher).toHaveBeenCalledWith(PunchZone.Body, 0.45, 0.08);
  });

  it('トドメ役が見つからなければ保険のダウンへ落とす', () => {
    const env = baseEnv();
    env.tryOrderFinisherAttack.mockReturnValue(false);
    const d = new HeldBellyPunchDirector(env as any);
    d.onGrappleStarted({ isGrappled: true, captor: null } as any);
    enterCombo(d);
    for (let i = 0; i < 5; i++) d.onHit(PunchZone.Body);
    for (let i = 0; i < 6; i++) d.update(0.6, null);
    expect(env.forceDownForFinisher).toHaveBeenCalled();
  });

  it('トドメのダウンは、拘束役を 0.55 秒止めて拘束を解いてから（Unity の ReleaseWithFinisherDown と同じ順）', () => {
    // 解かないと、ダウンと馬乗りが進む間も彼女が後ろから抱えられた立ち姿のまま残った（facemount #469〜#1139）。
    const env = baseEnv();
    env.tryOrderFinisherAttack.mockReturnValue(false);
    const d = new HeldBellyPunchDirector(env as any);
    const captor = { lockForHandOff: vi.fn() };
    const grapple = { isGrappled: true, captor, release: vi.fn(() => { grapple.isGrappled = false; }) };
    d.onGrappleStarted(grapple as any);
    enterCombo(d);
    for (let i = 0; i < 5; i++) d.onHit(PunchZone.Body);
    for (let i = 0; i < 6; i++) d.update(0.6, grapple as any);
    expect(env.forceDownForFinisher).toHaveBeenCalled();
    expect(grapple.release).toHaveBeenCalledTimes(1);
    expect(captor.lockForHandOff).toHaveBeenCalledWith(0.55);
    expect(grapple.release.mock.invocationCallOrder[0]!)
      .toBeLessThan(env.forceDownForFinisher.mock.invocationCallOrder[0]!);
  });

  it('顔トドメは拘束役を退かせて崩れかからせる', () => {
    const env = baseEnv();
    // comboPuncher が予備動作の終わり際にいる想定
    const d = new HeldBellyPunchDirector(env as any, { facePunchChance: 1 });
    d.onGrappleStarted({ isGrappled: true, captor: null } as any);
    enterCombo(d);
    env.random = () => 0; // Face を選ぶ
    for (let i = 0; i < 5; i++) d.onHit(PunchZone.Face);
    expect(d.currentPhase).toBe(HeldPunchPhase.Finisher);
  });
});
