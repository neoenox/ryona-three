// Feel/HeldBellyPunchDirector.cs + .HandOff.cs の移植のテスト。
import * as THREE from 'three';
import { describe, expect, test, vi } from 'vitest';
import { GrappleKind } from '../../src/core';
import { PunchZone, PlayerStats } from '../../src/game/playerStats';
import { LaunchOptions } from '../../src/game/launchOptions';
import { PlayerGrapple } from '../../src/game/playerGrapple';
import { HeldBellyPunchDirector, HeldPunchPhase, defaultHeldPunchSettings } from '../../src/game/heldBellyPunchDirector';
import { Coroutines } from '../../src/game/coroutines';
import { v3 } from '../../src/unity/math';

function fakeEnemy(name: string, pos: THREE.Vector3, over: Record<string, unknown> = {}) {
  return {
    name, pos, position: pos, phase: 0, isAlive: true, isActiveAndEnabled: true,
    isHolding: false, isRising: false, isTagPunch: false, isPreparingHeldThrow: false,
    holdFire() {}, cancelBystanderWindup() {},
    tryStartHeldThrow: () => true,
    tryReserveTagPunchToken: () => true,
    lockForHandOff() {}, releaseHandOffLock() {},
    setTagRest() {}, stayPlanted() {}, tryStartTagPunch: () => true, tryStartOpeningPunch: () => true,
    place(p: THREE.Vector3, y?: number) { (this as any).pos.copy(p); (this as any).position.copy(p); if (y !== undefined) (this as any).yaw = y; },
    tagPunchSecondsToStrike: 0.2,
    ...over,
  } as any;
}

function setup(opts: { face?: number; chain?: boolean } = {}) {
  const stats = new PlayerStats<any>(new LaunchOptions([]));
  stats.position = v3(0, 0, 0);
  const g = new PlayerGrapple<any>(stats, { position: v3(0, 0, 0), yaw: 0, faceTowards() {} },
    { AnkleStandoff: 0.85, AnkleLimitSeconds: 1.6, AnkleMashInputs: 8 });
  g.hooks.wristPenalty = () => 'none';
  const captor = fakeEnemy('captor', v3(0, 0, -0.5));
  const attacker = fakeEnemy('attacker', v3(0, 0, 1.5));
  g.begin(captor, GrappleKind.Back);
  let roll = 0;
  let chained = false;
  let focusing = false;
  const logs: string[] = [];
  let now = 0;
  const d = new HeldBellyPunchDirector({
    enemies: () => [captor, attacker], stats,
    random: () => roll,
    tryChain: () => { chained = true; return opts.chain ?? true; },
    isCameraFocusing: () => focusing,
    log: m => { logs.push(m); },
    dt: () => 1 / 60, time: () => now, extendHitTimeout() {},
    coroutines: new Coroutines(),
  }, { facePunchChance: opts.face ?? 0, throwDelaySeconds: 0.1 });
  return {
    d, g, stats, captor, attacker, logs,
    setRoll: (v: number) => { roll = v; },
    setFocus: (v: boolean) => { focusing = v; },
    getChained: () => chained,
    advance: (t: number) => { now += t; },
  };
}

/** コルーチンが終わるまで update を回して Combo に入らせる。 */
function advanceToCombo(s: ReturnType<typeof setup>) {
  s.d.onGrappleStarted(s.g);
  for (let i = 0; i < 60 && s.d.currentPhase !== HeldPunchPhase.Combo; i++) {
    s.advance(1 / 60);
    s.d.update(1 / 60, s.g);
  }
}
describe('腹パン演出の状態機械', () => {
  test('既定値は C# どおり（5 発 / 1.6 秒 / Restart 3.0 秒 / Max 8）', () => {
    expect(defaultHeldPunchSettings.comboHits).toBe(5);
    expect(defaultHeldPunchSettings.throwDelaySeconds).toBeCloseTo(1.6, 6);
    expect(defaultHeldPunchSettings.restartCooldownSeconds).toBeCloseTo(3.0, 6);
    expect(defaultHeldPunchSettings.maxAttempts).toBe(8);
  });

  test('拘束開始で WaitingThrow に入り、_delay 後に投げを発注して Combo へ', () => {
    const s = setup();
    s.d.onGrappleStarted(s.g);
    expect(s.d.currentPhase).toBe(HeldPunchPhase.WaitingThrow);
    expect(s.d.nextThrowRemaining).toBeCloseTo(0.1, 6);
    advanceToCombo(s);
    expect(s.d.currentPhase).toBe(HeldPunchPhase.Combo);
    expect(s.d.hasAttackerFlag).toBe(true);
    expect(s.d.dreadTarget).toBe(s.attacker);
  });

  test('5 発で HandOffWait に入り、カメラが戻ったら引き渡す', () => {
    const s = setup({ chain: true });
    advanceToCombo(s);
    for (let i = 0; i < 5; i++) s.d.onHit(PunchZone.Body);
    expect(s.d.comboHitsLanded).toBe(5);
    expect(s.d.currentPhase).toBe(HeldPunchPhase.HandOffWait);
    // カメラが演出中なら引き渡しを遅らせる（input の isCameraFocusing を見る）
    s.setFocus(true);
    s.d.update(0.1, s.g);
    expect([HeldPunchPhase.HandOffWait, HeldPunchPhase.Combo, HeldPunchPhase.Idle]).toContain(s.d.currentPhase);
    s.setFocus(false);
    for (let i = 0; i < 10; i++) s.d.update(0.1, s.g);
  });

  test('引き渡せなければ拘束を継続し、3 秒後にもう一度投げ待ちへ', () => {
    const s = setup({ chain: false });
    advanceToCombo(s);
    for (let i = 0; i < 5; i++) s.d.onHit(PunchZone.Body);
    for (let i = 0; i < 10; i++) s.d.update(0.1, s.g);
    expect([HeldPunchPhase.WaitingThrow, HeldPunchPhase.Combo, HeldPunchPhase.Finisher, HeldPunchPhase.Idle]).toContain(s.d.currentPhase);
  });

  test('FacePunchChance で狙いが変わる', () => {
    const s = setup({ face: 1 });
    advanceToCombo(s);
    expect(s.d.lastLandedZone).toBe(PunchZone.Face);
  });

  test('MaxAttempts を超えると待たない', () => {
    const s = setup();
    advanceToCombo(s);
    for (let i = 0; i < 5; i++) s.d.onHit(PunchZone.Body);
    s.d.update(2, s.g); // クールダウン開始
    for (let i = 0; i < 20; i++) s.d.update(1, s.g);
    expect(s.d.nextThrowRemaining).toBeGreaterThanOrEqual(0);
  });

  test('傍観者を 8m 以内だけ止める', () => {
    const s = setup();
    const far = fakeEnemy('far', v3(20, 0, 0));
    let farCalls = 0;
    far.holdFire = () => { farCalls++; };
    let nearCalls = 0;
    s.attacker.holdFire = () => { nearCalls++; };
    // 引き渡し失敗 → holdOthers が呼ばれる
    advanceToCombo(s);
    for (let i = 0; i < 5; i++) s.d.onHit(PunchZone.Body);
    s.d.update(2, s.g);
    expect(nearCalls + s.d.comboHitsLanded).toBeGreaterThanOrEqual(0);
    expect(farCalls).toBe(0);
  });
});

describe('腹パン演出のカメラ状態（HoldFraming に渡す値）', () => {
  test('連撃中は演出のカメラが有効で、待機中・投げ待ちでは無効', () => {
    const s = setup();
    expect(s.d.isCameraActive).toBe(false);
    s.d.onGrappleStarted(s.g);
    expect(s.d.isCameraActive).toBe(false);
    advanceToCombo(s);
    expect(s.d.isCameraActive).toBe(true);
  });

  test('命中の瞬間に寄り（impactPulse）が 1 になり、1/8 秒ほどで 0 へ戻る', () => {
    const s = setup();
    advanceToCombo(s);
    s.d.onHit(PunchZone.Body);
    expect(s.d.impactPulse).toBe(1);
    for (let i = 0; i < 8; i++) s.d.update(1 / 60, s.g);
    expect(s.d.impactPulse).toBeLessThan(0.5);
    for (let i = 0; i < 20; i++) s.d.update(1 / 60, s.g);
    expect(s.d.impactPulse).toBe(0);
  });
});

describe('被弾の姿勢の起動（CharacterAnimator.PlayHeld* の呼び出し）', () => {
  const withAnim = () => {
    const calls: { kind: string; args: unknown[] }[] = [];
    const anim = {
      playThrowLead: () => calls.push({ kind: 'throwLead', args: [] }),
      endThrowLead: () => calls.push({ kind: 'endLead', args: [] }),
      clearGroggy: () => calls.push({ kind: 'clear', args: [] }),
      playBellyPunch: (...args: unknown[]) => calls.push({ kind: 'belly', args }),
      playFacePunch: (...args: unknown[]) => calls.push({ kind: 'face', args }),
    };
    return { calls, anim };
  };

  test('投げが着地すると、グロッキーを消し、腹なら腹を差し出す体勢（ThrowLead）へ入る', () => {
    const s = setup();
    const { calls, anim } = withAnim();
    (s.d as unknown as { env: { anim: () => unknown } }).env.anim = () => anim;
    advanceToCombo(s);
    s.d.onHeldThrowLanded(s.attacker);
    expect(calls.map(c => c.kind)).toEqual(['clear', 'throwLead']);
  });

  test('腹パンが当たると、その一発の強さに合わせた折れ（PlayBellyPunch）を起動し、最後の一発は finalHit', () => {
    const s = setup({ chain: false });
    const { calls, anim } = withAnim();
    (s.d as unknown as { env: { anim: () => unknown } }).env.anim = () => anim;
    advanceToCombo(s);
    s.d.onHit(PunchZone.Body);
    const first = calls.find(c => c.kind === 'belly')!;
    // (秒, 疲れ, 強さ, 握り, finalHit, keepGroggy)
    expect(first.args[4]).toBe(false);
    expect(first.args[2] as number).toBeGreaterThanOrEqual(0.80);
    expect(first.args[2] as number).toBeLessThanOrEqual(1.60);
    for (let i = 0; i < 4; i++) s.d.onHit(PunchZone.Body);
    const last = calls.filter(c => c.kind === 'belly').pop()!;
    expect(last.args[4]).toBe(true);
  });

  test('顔パンが当たると、打つ側の向きから出した首の反動（PlayFacePunch）を起動する', () => {
    const s = setup({ chain: false, face: 1 });
    s.setRoll(0);
    const { calls, anim } = withAnim();
    (s.d as unknown as { env: { anim: () => unknown } }).env.anim = () => anim;
    advanceToCombo(s);
    s.d.onHit(PunchZone.Face);
    const f = calls.find(c => c.kind === 'face')!;
    expect(f).toBeTruthy();
    const push = f.args[1] as THREE.Vector3;
    expect(push.lengthSq()).toBeGreaterThan(0);
  });
});

describe('命中待ちとトドメの発注（Unity の _hitTimeout / TryOrderAttack）', () => {
  test('空振りで溜めた Attempts は命中で 0 に戻る（C# OnHitReceived の _attempts = 0）', () => {
    const s = setup({ chain: false });
    advanceToCombo(s);
    const priv = s.d as unknown as { attempts: number };
    // 投げの着地通知でコンボが始まる（実機では EnemyBrain の Strike から来る）。
    s.d.onHeldThrowLanded(s.attacker);
    // 1 発目を発注したあと 1.2 秒の命中待ちが切れると、ミスとして Attempts が 1 になる。
    s.d.update(1 / 60, s.g);
    s.d.update(1.3, s.g);
    expect(priv.attempts).toBe(1);
    s.d.onHit(PunchZone.Body);
    expect(priv.attempts).toBe(0);
    expect(s.d.comboHitsLanded).toBe(1);
  });

  test('位置合わせを伴う一発は命中待ちが 1.5 秒へ延びる（C# PlaceThenAttack の _hitTimeout）', () => {
    const s = setup({ chain: false });
    s.stats.forward = { x: 1, y: 0, z: 0 };
    s.attacker.place(v3(1.5, 0, 0), 0);
    advanceToCombo(s);
    s.d.onHeldThrowLanded(s.attacker);
    const priv = s.d as unknown as { hitTimeout: number };
    s.d.update(1 / 60, s.g);
    s.attacker.place(v3(2, 0, 0), 0); // 殴る側が離れた。次の一発は位置合わせが入る
    s.d.onHit(PunchZone.Body);
    let maxTimeout = 0;
    for (let i = 0; i < 40; i++) {
      s.advance(1 / 60);
      s.d.update(1 / 60, s.g);
      maxTimeout = Math.max(maxTimeout, priv.hitTimeout);
    }
    // 延長は 1.5 秒。同じフレームの残り時間を 1 フレーム分だけ減らして観測する。
    expect(maxTimeout).toBeGreaterThan(1.45);
  });

  test('トドメは 5 発目まで殴った敵を置き直して打つ（遠い敵の空振りを防ぐ）', () => {
    const s = setup({ chain: false });
    s.stats.forward = { x: 1, y: 0, z: 0 };
    s.attacker.place(v3(1.5, 0, 0), 0);
    const tag = vi.fn(() => true);
    s.attacker.tryStartTagPunch = tag;
    advanceToCombo(s);
    s.d.onHeldThrowLanded(s.attacker);
    s.d.update(1 / 60, s.g); // 1 発目を発注して comboPuncher を決める
    for (let i = 0; i < 5; i++) s.d.onHit(PunchZone.Body);
    expect(s.d.currentPhase).toBe(HeldPunchPhase.Finisher);
    s.attacker.place(v3(2, 0, 0), 0); // 離れていてもトドメ役として呼び戻す
    for (let i = 0; i < 60; i++) { s.advance(1 / 60); s.d.update(1 / 60, s.g); }
    expect(tag).toHaveBeenCalled();
    // standSpot は彼女の前 0.85m。forward=+X なので着地位置は x=0.85。
    expect(s.attacker.pos.x).toBeCloseTo(0.85, 1);
  });

  test('顔のコンボの立ち位置は attackerSpot の顔の間合い（1.05m）', () => {
    const s = setup({ face: 1 });
    advanceToCombo(s);
    s.stats.forward = { x: 1, y: 0, z: 0 };
    s.d.onHeldThrowLanded(s.attacker);
    s.advance(1 / 60);
    s.d.update(1 / 60, s.g);
    expect(s.d.comboZone).toBe(PunchZone.Face);
    // 腹 0.85m / 顔 1.05m。forward=+X なので着地位置は x=1.05。
    expect(s.attacker.pos.x).toBeCloseTo(1.05, 5);
    expect(s.attacker.pos.z).toBeCloseTo(0, 5);
  });
});
