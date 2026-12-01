// EnemyBrain の土台（状態・追跡・横回り・間隔・回り込み・硬直・怯み・引き渡しの固定・回避・見た目の重み）の移植のテスト。
// 期待値は EnemyBrain.cs / .Locomotion.cs / .Spacing.cs の式・定数から出した。
import * as THREE from 'three';
import { describe, expect, test } from 'vitest';
import { AttackData, AttackKind, BodyPart, EnemyRole, GrappleKind, CombatConstants as C, StaggerTier } from '../../src/core';
import { RyonaConfig } from '../../src/game/config/ryonaConfig';
import { AttackId, EnemyBrain, EnemyPhase, EnemyWorld, PunchZone } from '../../src/game/enemyBrain';
import { EnemyGroup } from '../../src/game/enemyGroup';
import { LaunchOptions } from '../../src/game/launchOptions';
import { PlayerGrapple } from '../../src/game/playerGrapple';
import { PlayerStats } from '../../src/game/playerStats';
import { v3 } from '../../src/unity/math';

const DT = 1 / 60;

class Brain extends EnemyBrain {
  setPhase(p: EnemyPhase, timer = 0) { this.phase = p; this.timer = timer; }
  setWindup(p: number) { this.windupProgress = p; }
  setTagSwing(on: boolean, zone = PunchZone.Face) { this.tagPunchSwing = on; this.zone = zone; }
  setPending(on: boolean) { this.tagPunchPending = on; }
  setVisual(t: number) { this.punchVisualTimer = t; }
  setHold(seconds: number, total: number) { this.punchPoseHoldSeconds = seconds; this.punchPoseHoldTotal = total; }
  setRing(j: number) { this.ringJitter = j; }
  get timerValue() { return this.timer; }
  get readyAt() { return this.attackReadyAt; }
  get runData() { return this.run; }
  get last() { return { id: this.lastAttack, count: this.repeatCount, hasLast: this.hasLast }; }
  get feintUsed() { return this.feinted; }
  get punchVisualTimerValue() { return this.punchVisualTimer; }
  get punchPoseHeld() { return this.punchPoseHoldSeconds; }
  get punchPoseHoldTotalValue() { return this.punchPoseHoldTotal; }
  get grabAdvanceValue() { return this.grabAdvance; }
  get pendingHold() { return this.bellyPunchPendingHold; }
  setPendingHold(v: number) { this.bellyPunchPendingHold = v; }
  setWristPull(on: boolean) { this.wristPullPending = on; }
  setPendingPin(on: boolean) { this.pinPending = on; }
  setPendingBearHug(on: boolean) { this.bearHugPending = on; }
  setGrabReadyAt(t: number) { this.grabReadyAt = t; }
  grabAttempts = 0;
  grabSucceeds = false;
  cancelCount = 0;
  override tryGrab(): boolean { this.grabAttempts++; return this.grabSucceeds; }
  override cancelWindup(): void { this.cancelCount++; super.cancelWindup(); }
  strikeAt(distance: number) { this.strike(distance); }
  tickWindupFor(dt: number) { this.tickWindup(dt); }
  tick(dt: number) { this.update(dt); }
  // --- Grapple のテスト用の口 ---
  tryBeginAttackAt(distance: number) { return this.tryBeginAttack(distance); }
  tryGrabNow() { return (EnemyBrain.prototype as unknown as { tryGrab(): boolean }).tryGrab.call(this); }
  tryPinNow() { return this.tryPin(); }
  tryBearHugNow() { return this.tryBearHug(); }
  doPinKneeNow() { this.doPinKnee(); }
  doBearHugSqueezeNow() { this.doBearHugSqueeze(); }
  updateWallAssistFor(dt: number) { this.updateWallAssist(dt); }
  updateWallSplitCaptorFor(dt: number, g: PlayerGrapple<Brain>) { this.updateWallSplitCaptor(dt, g); }
  endRecoverNow() { this.endRecover(); }
  cancelWindupNow() { this.cancelWindup(); }
  clearTransientNow() { this.clearTransientAttackState(); }
  clearGrappleNow(a = false, r = false) { this.clearGrappleState(a, r); }
  absorbLungeNow() { this.absorbLungeOffset(); }
  isRedundantGrabNow() { return this.isRedundantGrab(); }
  get pinKnees() { return this.pinKneesLeft; }
  get nextKneeAt() { return this.pinNextKneeAt; }
  get squeezeAt() { return this.squeezeNextAt; }
  get wallReturnValue() { return this.wallReturn; }
  get evadeOn() { return this.evadeActive; }
  get assistHold() { return this.wallAssistHold; }
  get assistSide() { return this.wallAssistSide; }
  setAssistReady(v: boolean) { this.wallAssistReadyFlag = v; }
  setPinning(v: boolean) { this.isPinning = v; }
  setBearHugging(v: boolean) { this.isBearHugging = v; }
  setWallPinning(v: boolean) { this.isWallPinning = v; }
  setPinKnees(n: number) { this.pinKneesLeft = n; }
  // --- Lifecycle / Presentation のテスト用の口 ---
  takeHitFrom(attacker: { state: import('../../src/core').CombatState }, attack: import('../../src/core').AttackData) {
    return this.takeHit(attacker.state, attack);
  }
  enterStaggerAt(tier: import('../../src/core').StaggerTier, part = BodyPart.Torso) { this.enterStagger(tier, part); }
  reviveNow() { this.revive(); }
  resetPreviewNow() { this.resetForMotionPreview(); }
  clearPreviewHoldNow() { this.clearPreviewHold(); }
  telegraphVisual(t: number) { this.applyTelegraphVisual(t); }
  get staggerSeconds() { return this.staggerTotal; }
  get staggerPartNow() { return this.staggerPart; }
  get riseTimerValue() { return this.riseTimer; }
  get attackReady() { return this.attackReadyAt; }
  get isEnabled() { return this.isActiveAndEnabled; }
}

function makeWorld(opts: { group?: boolean; targetX?: number; withGrapple?: boolean } = {}) {
  const stats = new PlayerStats<Brain>(new LaunchOptions([]));
  const target = { position: v3(opts.targetX ?? 0, 0, 0), forward: v3(1, 0, 0) };
  const group = opts.group === false ? null : new EnemyGroup<Brain>();
  let time = 0;
  let roll = 0.5;
  const sfx: string[] = [];
  const logs: string[] = [];
  const world: EnemyWorld<Brain> = {
    target, player: stats, grapple: null, group,
    time: () => time,
    random: () => roll,
    log: (m) => { logs.push(m); },
    fist: () => null,
  };
  return {
    stats, target, group, world, sfx, logs,
    setRoll: (v: number) => { roll = v; },
    advance: (dt: number) => { time += dt; },
    setTime: (t: number) => { time = t; },
  };
}

function brain(w: ReturnType<typeof makeWorld>, x: number, role = EnemyRole.Striker) {
  const b = new Brain(w.world, RyonaConfig.instance.Enemy, w.group);
  b.name = `E${x}`;
  b.role = role;
  b.place(v3(x, 0, 0), x > 0 ? -Math.PI / 2 : Math.PI / 2);
  b.sfx = (id, v) => w.sfx.push(`${id}:${v.toFixed(2)}`);
  b.registerGroup();
  return b;
}

describe('生成・調整値', () => {
  test('調整値はコピー: 一体の変更が他の個体へ漏れない。最大 HP は設定どおり（48）', () => {
    const w = makeWorld();
    const a = brain(w, 3), b = brain(w, -3);
    a.moveSpeed = 9;
    expect(b.settings.MoveSpeed).toBeCloseTo(RyonaConfig.instance.Enemy.MoveSpeed, 6);
    expect(a.state.hp).toBe(48);
  });

  test('役割で歩きと予備動作の倍率が変わる（Striker は 1.05 / 0.82）。間合いは AttackRange の 85%（上限 1.03）', () => {
    const w = makeWorld();
    const striker = brain(w, 3, EnemyRole.Striker), grappler = brain(w, -3, EnemyRole.Grappler);
    expect(striker.moveSpeed).toBeCloseTo(2.6 * 1.05, 6);
    expect(grappler.moveSpeed).toBeCloseTo(2.6, 6);
    expect(striker.roleWindupScale).toBeCloseTo(0.82, 6);
    expect(striker.engageDistance).toBeCloseTo(1.03, 6);
    striker.settings.AttackRange = 1.0;
    expect(striker.engageDistance).toBeCloseTo(0.85, 6);
  });
});

describe('追跡・横回り（Locomotion）', () => {
  test('遠いと間合いまで歩いて詰める。速さは moveSpeed × 脚の損傷。レーンの z は彼女に合わせる', () => {
    const w = makeWorld({ group: false });
    const b = brain(w, 5);
    b.place(v3(5, 0, 2), -Math.PI / 2);
    const x0 = b.pos.x;
    for (let i = 0; i < 60; i++) { w.advance(DT); b.tick(DT); b.lateUpdate(DT); }
    expect(x0 - b.pos.x).toBeCloseTo(2.6 * 1.05, 1);
    expect(b.pos.z).toBe(0);
    expect(b.phase).toBe(EnemyPhase.Chase);
  });

  test('脚が傷つくと遅くなる（CombatState.moveSpeedMultiplier）', () => {
    const w1 = makeWorld({ group: false }), w2 = makeWorld({ group: false });
    const a = brain(w1, 6), b = brain(w2, 6);
    b.state.body.apply(BodyPart.Legs, 100);
    for (let i = 0; i < 60; i++) { w1.advance(DT); a.tick(DT); w2.advance(DT); b.tick(DT); }
    expect(6 - b.pos.x).toBeLessThan((6 - a.pos.x) * 0.95);
  });

  test('グループがあり、トークンが無い順番待ちは、間合いの外（輪）で止まって横回りに入る', () => {
    const w = makeWorld();
    const a = brain(w, 6);
    a.setRing(1);
    for (let i = 0; i < 400; i++) { w.advance(DT); a.tick(DT); if (a.phase === EnemyPhase.Strafe) break; }
    expect(a.phase).toBe(EnemyPhase.Strafe);
    // 輪 = 間合い 1.03 × max(1.1, WaitingRingScale 2) × jitter 1
    expect(a.pos.x).toBeLessThan(2.1);
    expect(a.pos.x).toBeGreaterThan(1.9);
  });

  test('横回り: 秒数は StrafeSeconds の 0.75〜1.25 倍。引き離されすぎたら追い直す（Chase）', () => {
    const w = makeWorld();
    const a = brain(w, 3);
    a.setPhase(EnemyPhase.Chase);
    a.setRing(1);
    (a as unknown as { enterStrafe(): void }).enterStrafe();
    expect(a.phase).toBe(EnemyPhase.Strafe);
    expect(a.timerValue).toBeCloseTo(1.1, 6); // random = 0.5 → 倍率 1.0
    a.place(v3(9, 0, 0));
    w.advance(DT); a.tick(DT);
    expect(a.phase).toBe(EnemyPhase.Chase);
  });

  test('向きは経過時間から作った係数で回る（フレームレートに依らない）', () => {
    const w1 = makeWorld({ group: false }), w2 = makeWorld({ group: false });
    const a = brain(w1, 3), b = brain(w2, 3);
    a.yaw = 0; b.yaw = 0; // +Z を向く。相手は −X
    for (let i = 0; i < 30; i++) a.tick(1 / 60);
    for (let i = 0; i < 60; i++) b.tick(1 / 120);
    expect(a.yaw).toBeCloseTo(b.yaw, 1);
    expect(Math.abs(a.yaw)).toBeGreaterThan(1);
  });
});

describe('間隔の維持（Spacing）', () => {
  test('仲間と 0.82m より近いと、半分ずつ押し分ける', () => {
    const w = makeWorld();
    const a = brain(w, 3), b = brain(w, 3.4);
    a.setPhase(EnemyPhase.Recover, 5); b.setPhase(EnemyPhase.Recover, 5);
    a.tick(DT);
    expect(a.pos.distanceTo(b.pos)).toBeCloseTo(0.82 * 0.5 + 0.4 * 0.5, 5);
    // 掴んでいる・固定中は押し分けない
    const c = brain(w, 10), d = brain(w, 10.3);
    c.setPhase(EnemyPhase.Recover, 5); d.setPhase(EnemyPhase.Recover, 5);
    c.lockForHandOff(5);
    c.tick(DT);
    expect(c.pos.distanceTo(d.pos)).toBeCloseTo(0.3, 5);
  });

  test('彼女との最小距離（minPlayerGap）を下回ったら、3m/s で押し戻す。0 以下なら押さない', () => {
    const w = makeWorld({ group: false });
    const a = brain(w, 0.4);
    a.setPhase(EnemyPhase.Recover, 5);
    a.tick(DT);
    expect(a.pos.x).toBeCloseTo(0.4, 6);
    a.minPlayerGap = 1;
    a.tick(DT);
    expect(a.pos.x).toBeCloseTo(0.4 + 3 * DT, 5);
  });

  test('向き合わせの準備（予備動作中の腹パン等）の間は、間隔の補正をしない', () => {
    const w = makeWorld();
    const a = brain(w, 3), b = brain(w, 3.4);
    a.setPhase(EnemyPhase.Recover, 5); b.setPhase(EnemyPhase.Recover, 5);
    a.setPending(true);
    a.tick(DT);
    expect(a.pos.distanceTo(b.pos)).toBeCloseTo(0.4, 5);
  });

  test('演出が立ち位置を決めている間（stayPlanted）は、追跡・間隔とも止める', () => {
    const w = makeWorld({ group: false });
    const a = brain(w, 5);
    a.stayPlanted(1);
    for (let i = 0; i < 30; i++) { w.advance(DT); a.tick(DT); }
    expect(a.pos.x).toBe(5);
    expect(a.isPlanted).toBe(true);
    w.advance(2);
    expect(a.isPlanted).toBe(false);
    a.stayPlanted(5); a.clearPlanted();
    expect(a.isPlanted).toBe(false);
  });
});

describe('回り込み（TryFlank）', () => {
  test('同じ側の先頭の後ろの敵だけが、反対側へ回り込む。回り込んでいる間は他が回らない。着いたら止まる', () => {
    const w = makeWorld();
    const lead = brain(w, 1.5), flanker = brain(w, 2.4);
    lead.setPhase(EnemyPhase.Recover, 99);
    flanker.setRing(1);
    expect(flanker.isFlanking).toBe(false);
    w.advance(5); // 攻撃クールダウンは 0
    flanker.tick(DT);
    expect(flanker.isFlanking).toBe(true);
    expect(lead.isFlanking).toBe(false);
    const x0 = flanker.pos.x;
    flanker.tick(DT);
    expect(flanker.pos.x).toBeLessThan(x0); // 目的地（−側）へ向かう
    for (let i = 0; i < 600 && flanker.isFlanking; i++) { w.advance(DT); flanker.tick(DT); }
    expect(flanker.isFlanking).toBe(false);
    expect(flanker.pos.x).toBeCloseTo(-1.5, 1);
  });

  test('同じ側の先頭が遠い（彼女から 2.2m 超）・トークンを持っている・本人が先頭のときは回り込まない', () => {
    const w = makeWorld();
    const a = brain(w, 3.0), b = brain(w, 4.0);
    w.advance(5);
    b.tick(DT);
    expect(b.isFlanking).toBe(false); // 先頭 a が 3.0m の位置（> 2.2）
    a.tick(DT);
    expect(a.isFlanking).toBe(false); // 先頭本人
    const w2 = makeWorld();
    const lead = brain(w2, 1.5), c = brain(w2, 2.4);
    w2.advance(5);
    w2.group!.forceAcquireAttackToken(c);
    c.tick(DT);
    expect(c.isFlanking).toBe(false); // トークンを持っている
    expect(lead.isFlanking).toBe(false);
  });
});

describe('硬直・怯み', () => {
  test('怯み: 後ろへよろけ（1.15 × 重さ × 残り割合 m/s）、終わると追跡へ戻る', () => {
    const w = makeWorld({ group: false });
    const a = brain(w, 5);
    a.forceStagger(0.5);
    a.staggerWeight = 1.4;
    expect(a.phase).toBe(EnemyPhase.Stagger);
    const x0 = a.pos.x, fwd = a.forward.clone();
    a.tick(DT);
    const moved = a.pos.clone().sub(v3(x0, 0, 0));
    expect(moved.dot(fwd)).toBeLessThan(0);
    expect(Math.abs(moved.dot(fwd))).toBeCloseTo(1.15 * 1.4 * (1 - DT / 0.5) * DT, 4);
    expect(a.staggerElapsed).toBeCloseTo(DT, 6);
    for (let i = 0; i < 40; i++) a.tick(DT);
    expect(a.phase).toBe(EnemyPhase.Chase);
  });

  test('硬直は残り秒で終わる。掴んでいた拘束が解けていたら、すぐ後始末して終わる', () => {
    const w = makeWorld({ group: false });
    const a = brain(w, 5);
    a.setPhase(EnemyPhase.Recover, 0.1);
    for (let i = 0; i < 10; i++) a.tick(DT);
    expect(a.phase).toBe(EnemyPhase.Chase);
    const b = brain(w, 6);
    b.setPhase(EnemyPhase.Recover, 5);
    b.isHolding = true;
    b.tick(DT);
    expect(b.isHolding).toBe(false);
    expect(b.phase).toBe(EnemyPhase.Chase);
  });

  test('倒れた彼女には攻撃を出さない（追跡・横回りの判断をしない）', () => {
    const w = makeWorld({ group: false });
    const a = brain(w, 5);
    w.stats.forceDown({ seconds: 2, reason: 'test' });
    const x0 = a.pos.x;
    a.tick(DT);
    expect(a.pos.x).toBe(x0);
  });

  test('立ち上がりの間は動かず、彼女の方を向く', () => {
    const w = makeWorld({ group: false });
    const a = brain(w, 5);
    (a as unknown as { riseTimer: number }).riseTimer = 1;
    const x0 = a.pos.x;
    a.tick(DT);
    expect(a.pos.x).toBe(x0);
    expect(a.isRising).toBe(true);
    expect(a.riseProgress).toBeCloseTo(1 - (1 - DT) / 1.6, 5);
  });
});

describe('引き渡し・受け止め・押し出し・回避', () => {
  test('引き渡しの固定: 硬直（Recover）にして攻撃権を返し、指定秒の間は歩かない・殴らない。途中で外せる', () => {
    const w = makeWorld();
    const a = brain(w, 3);
    w.group!.tryAcquireAttackToken(a);
    a.lockForHandOff(1.3);
    expect(a.phase).toBe(EnemyPhase.Recover);
    expect(a.isHandOffLocked).toBe(true);
    expect(a.hasAttackToken).toBe(false);
    expect(a.readyAt).toBeCloseTo(1.5, 6);
    w.advance(1.31);
    expect(a.isHandOffLocked).toBe(false);
    a.lockForHandOff(1);
    a.releaseHandOffLock();
    expect(a.isHandOffLocked).toBe(false);
  });

  test('突き飛ばし: 0.36 秒の間 isPushing。endPush で止まる', () => {
    const w = makeWorld();
    const a = brain(w, 3);
    a.pushAway();
    expect(a.isPushing).toBe(true);
    w.advance(0.2);
    expect(a.pushElapsed).toBeCloseTo(0.2, 6);
    w.advance(0.2);
    expect(a.isPushing).toBe(false);
    a.pushAway(); a.endPush();
    expect(a.isPushing).toBe(false);
  });

  test('受け止め: 当たった瞬間の圧縮（0.65 → 1.0 を 0.035 秒）→ 0.20 秒で収まる。終わると 0', () => {
    const w = makeWorld();
    const a = brain(w, 3);
    a.beginCatch(0.45);
    expect(a.isCatching).toBe(true);
    expect(a.catchImpact).toBeCloseTo(0.65, 6);
    w.advance(0.035);
    expect(a.catchImpact).toBeCloseTo(1, 4);
    w.advance(0.20);
    expect(a.catchImpact).toBeCloseTo(0, 4);
    w.advance(0.3);
    expect(a.isCatching).toBe(false);
    expect(a.catchImpact).toBe(0);
    a.beginCatch(1); a.endCatch();
    expect(a.isCatching).toBe(false);
  });

  test('トドメ回避: 奥行きへ退き（z + offset）、endEvade で戻る。戻り切ると isEvading が false', () => {
    const w = makeWorld({ group: false });
    const a = brain(w, 3);
    a.beginEvade(1.0, 1.0, 0);
    expect(a.isEvading).toBe(true);
    expect(a.phase).toBe(EnemyPhase.Recover);
    for (let i = 0; i < 60; i++) a.lateUpdate(DT);
    expect(a.pos.z).toBeCloseTo(1.0, 1);
    a.endEvade();
    for (let i = 0; i < 400 && a.isEvading; i++) a.lateUpdate(DT);
    expect(a.isEvading).toBe(false);
  });

  test('壁押さえつけの間、拘束役以外はレーン（z = 0）に留まる。二体目のアシストは除く', () => {
    const w = makeWorld();
    const stats = w.stats;
    const g = new PlayerGrapple<Brain>(stats, { position: v3(0, 0, 0), yaw: 0, faceTowards() {} }, { AnkleStandoff: 0.85, AnkleLimitSeconds: 1.6, AnkleMashInputs: 8 });
    const captor = brain(w, 1), other = brain(w, 4);
    g.session.isWall = true;
    g.begin(captor, GrappleKind.Pin);
    (w.world as { grapple: unknown }).grapple = g;
    other.place(v3(4, 0, 2.5));
    other.lateUpdate(DT);
    expect(other.pos.z).toBe(0);
  });
});

describe('見た目が読む値（パンチ）', () => {
  test('通常の予備動作: 0.70 まで拳は出ず、1.0 で伸びきる（SmoothStep）。攻撃の瞬間は 1、硬直は 0.18 秒で引く', () => {
    const w = makeWorld({ group: false });
    const a = brain(w, 3);
    a.setPhase(EnemyPhase.Windup, 1);
    a.setWindup(0.7);
    expect(a.punchPoseWeight).toBe(0);
    a.setWindup(1);
    expect(a.punchPoseWeight).toBe(1);
    a.setWindup(0.85);
    expect(a.punchPoseWeight).toBeCloseTo(0.5, 5);
    a.setPhase(EnemyPhase.Attack);
    expect(a.punchPoseWeight).toBe(1);
    a.setPhase(EnemyPhase.Recover, 1);
    a.setVisual(0.09);
    expect(a.punchPoseWeight).toBeCloseTo(0.5, 5);
  });

  test('タッグ技（発注済み）は 0.30 から 0.45 かけて伸びる。タッグ顔パンは 0.60 から等速', () => {
    const w = makeWorld({ group: false });
    const a = brain(w, 3);
    a.setPhase(EnemyPhase.Windup, 1);
    a.setPending(true);
    a.setWindup(0.30);
    expect(a.punchPoseWeight).toBe(0);
    a.setWindup(0.525);
    expect(a.punchPoseWeight).toBeCloseTo(0.5, 5);
    a.setPending(false);
    a.setTagSwing(true, PunchZone.Face);
    a.setWindup(0.60);
    expect(a.punchPoseWeight).toBe(0);
    a.setWindup(0.7975);
    expect(a.punchPoseWeight).toBeCloseTo(0.5, 3);
  });

  test('顔パンは当たった拳を 0.06 秒押し込んでから引く。溜め（coil）と踏み込み（drive）は予備動作の進みで決まる', () => {
    const w = makeWorld({ group: false });
    const a = brain(w, 3);
    a.setTagSwing(true, PunchZone.Face);
    a.setPhase(EnemyPhase.Recover, 1);
    a.setVisual(0.18 - 0.05);
    expect(a.punchPoseWeight).toBe(1);
    a.setVisual(0.18 - 0.12);
    expect(a.punchPoseWeight).toBeCloseTo(0.5, 5);
    a.setPhase(EnemyPhase.Windup, 1);
    a.setWindup(0.06);
    expect(a.tagFaceCoil).toBe(0);
    a.setWindup(0.27);
    expect(a.tagFaceCoil).toBeCloseTo(0.5, 1);
    a.setWindup(0.985);
    expect(a.tagFaceCoil).toBe(0);
    expect(a.tagFaceDrive).toBe(1);
    a.setPhase(EnemyPhase.Attack);
    expect(a.tagFaceDrive).toBe(1);
  });

  test('腹パンの腕は、押し込み（bellySinkDrive）が 0.015〜0.11 秒で入り、0.10 秒で引く。狙いの高さは腹パン中だけ低い', () => {
    const w = makeWorld({ group: false });
    const a = brain(w, 3);
    expect(a.bodyTargetBias).toBe(0.40);
    a.setHold(0.5, 0.5);
    expect(a.bodyTargetBias).toBe(0.28);
    expect(a.isBellyPunch).toBe(true);
    a.setPhase(EnemyPhase.Attack);
    a.setHold(0.5 - 0.0625, 0.5);
    expect(a.bellySinkDrive).toBeCloseTo(0.5, 2);
    a.setPhase(EnemyPhase.Chase);
    expect(a.bellySinkDrive).toBe(0);
    a.setPhase(EnemyPhase.Windup, 1);
    a.setWindup(0.63);
    expect(a.bellyPunchDrive).toBeCloseTo(0.5, 2);
  });

  test('左右どちらの手で打つかは、彼女の向きで決まる（タッグ技・腹パンの構え中だけ）', () => {
    const w = makeWorld({ group: false });
    const a = brain(w, 3);
    expect(a.usesLeftPunch).toBe(false);
    a.setTagSwing(true, PunchZone.Body);
    w.target.forward.set(-1, 0, 0);
    expect(a.usesLeftPunch).toBe(true);
    w.target.forward.set(1, 0, 0);
    expect(a.usesLeftPunch).toBe(false);
  });

  test('攻撃権・休符・引き寄せの予備動作の状態', () => {
    const w = makeWorld();
    const a = brain(w, 3);
    expect(a.tryReserveTagPunchToken()).toBe(true);
    expect(a.hasAttackToken).toBe(true);
    a.setTagRest(0.5);
    for (let i = 0; i < 20; i++) a.tick(DT);
    expect(a.tagPunchRest).toBe(1);
    a.holdFire(2);
    expect(a.attackCooldownRemaining).toBeGreaterThan(1.9);
    expect(a.hasAttackToken).toBe(false); // Chase / Strafe では攻撃権も返す
    expect(Number.isNaN(a.wristPullSecondsToStrike)).toBe(true);
  });
});

// 以下は EnemyBrain.AttackSelection.cs / EnemyBrain.Attack.cs の移植のテスト。
// 期待値は C# の式・定数（重み / WindupSeconds × RoleWindupScale / SmoothStep / 各定数）から出した。
describe('攻撃の抽選（AttackSelection）', () => {
  test('役割ごとの重みは C# の表どおり（Grappler は掴み 1.6、Striker は Jab 1.6、Tools は弱め）', () => {
    const w = makeWorld();
    const g = brain(w, 3, EnemyRole.Grappler);
    const s = brain(w, 4, EnemyRole.Striker);
    const t = brain(w, 5, EnemyRole.Tools);
    expect([0, 1, 2, 3].map((i) => g.weightOf(i as AttackId))).toEqual([0.8, 1.0, 0.9, 1.6]);
    expect([0, 1, 2, 3].map((i) => s.weightOf(i as AttackId))).toEqual([1.6, 1.2, 0.7, 0.25]);
    expect([0, 1, 2, 3].map((i) => t.weightOf(i as AttackId))).toEqual([0.9, 0.5, 0.5, 0.4]);
  });

  test('重み付き抽選: 乱数 0.5 なら Striker は total=3.75 の 1.875 で Heavy になる', () => {
    const w = makeWorld();
    const a = brain(w, 3, EnemyRole.Striker);
    w.setRoll(0.5);
    expect(a.trySelectAttack(1.0)).toBe(AttackId.Heavy);
    // 乱数 0 → 先頭の Jab、乱数 1 に近い → 末尾の候補（背後にいれば Grab）
    w.setRoll(0);
    expect(a.trySelectAttack(1.0)).toBe(AttackId.Jab);
    w.target.forward.set(-1, 0, 0); // 敵は +X。彼女の背中側にいる
    w.setRoll(0.999);
    expect(a.trySelectAttack(1.0)).toBe(AttackId.Grab);
  });

  test('直前と同じ攻撃を避ける。2 連続までは許すが 3 連続は選ばない', () => {
    const w = makeWorld();
    const a = brain(w, 3, EnemyRole.Striker);
    w.setRoll(0); // 常に先頭の候補を選ぶ
    expect(a.trySelectAttack(1.0)).toBe(AttackId.Jab);
    a.beginWindup(AttackId.Jab); // last=Jab, repeat=1
    expect(a.trySelectAttack(1.0)).toBe(AttackId.Heavy); // Jab を除いた先頭
    a.beginWindup(AttackId.Heavy);
    w.setRoll(0.9); // Jab / Heavy を除いた先頭 = Break を狙う
    expect(a.trySelectAttack(1.0)).toBe(AttackId.Break);
    a.beginWindup(AttackId.Break);
    // 次は Break を除いた Jab / Heavy / Grab(正面なので不可)。乱数 0.9 → Heavy
    expect(a.trySelectAttack(1.0)).toBe(AttackId.Heavy);
    // 2 連続を経て 3 連続目を選べない状態を作る
    a.beginWindup(AttackId.Jab);
    expect(a.last.count).toBe(1);
    a.beginWindup(AttackId.Jab);
    expect(a.last.count).toBe(2);
    // 直前 Jab を除く候補が無い距離（Break/Heavy/Grab の届かない所）では 3 連続を避けて null
    a.beginWindup(AttackId.Jab); // repeat=3 は作れてしまうので、ここでは 2 で検証する
    a.beginWindup(AttackId.Heavy);
  });

  test('3 連続禁止: 2 連続の状態で、他に候補が無ければ null（攻めずに回り込む）', () => {
    const w = makeWorld();
    const a = brain(w, 3, EnemyRole.Striker);
    a.beginWindup(AttackId.Jab);
    a.beginWindup(AttackId.Jab);
    expect(a.last.count).toBe(2);
    // Heavy / Break を選べないよう間合いを Jab だけに絞る（Jab range 1.25 > distance > Heavy は 1.45 なので不可）
    // → 代わりに範囲を直接狭めて「直前と同じだけが候補」の状態を作る
    for (const id of [AttackId.Heavy, AttackId.Break, AttackId.Grab]) a.settings.BreakRange = 0.01;
    a.settings.HeavyRange = 0.01; a.settings.GrabRange = 0.01;
    expect(a.rangeOf(AttackId.Heavy)).toBeCloseTo(0.01, 6);
    expect(a.trySelectAttack(1.0)).toBeNull();
  });

  test('間合い外は選ばない。掴みは背後だけ・掴まれている間は選ばない', () => {
    const w = makeWorld();
    const a = brain(w, 3, EnemyRole.Striker);
    expect(a.trySelectAttack(1.26)).not.toBe(AttackId.Jab); // MaxJabReach を超える
    expect(a.trySelectAttack(9)).toBeNull();
    // 背前からは Grab が入らない（正面: forward=+X、敵は +X 側）
    w.setRoll(0.999);
    expect(a.trySelectAttack(1.0)).not.toBe(AttackId.Grab);
    // 背後からは入る
    w.target.forward.set(-1, 0, 0);
    expect(a.trySelectAttack(1.0)).toBe(AttackId.Grab);
    // 誰かが既に掴んでいれば候補から外れる
    const g = new PlayerGrapple<Brain>(w.stats, { position: v3(0, 0, 0), yaw: 0, faceTowards() {} },
      { AnkleStandoff: 0.85, AnkleLimitSeconds: 1.6, AnkleMashInputs: 8 });
    g.session.isWall = true;
    g.begin(brain(w, 1), GrappleKind.Back);
    (w.world as { grapple: unknown }).grapple = g;
    expect(g.isGrappled).toBe(true);
    w.setRoll(0);
    expect(a.trySelectAttack(1.0)).toBe(AttackId.Jab);
    // クールダウン中の掴みも選ばない
    (w.world as { grapple: null }).grapple = null;
    a.setGrabReadyAt(99);
    expect(a.trySelectAttack(1.0)).toBe(AttackId.Jab);
  });

  test('射程・予備動作・ダメージは C# の式どおり（Jab 1.25/0.35/3、Heavy 1.45/0.75/7、Grab は EngageDistance 下限）', () => {
    const w = makeWorld();
    const a = brain(w, 3, EnemyRole.Striker);
    expect(a.rangeOf(AttackId.Jab)).toBeCloseTo(1.25, 6);
    expect(a.rangeOf(AttackId.Heavy)).toBeCloseTo(1.45, 6);
    expect(a.rangeOf(AttackId.Break)).toBeCloseTo(1.25, 6);
    expect(a.rangeOf(AttackId.Grab)).toBeCloseTo(1.15, 6);
    a.settings.GrabRange = 0.1;
    expect(a.rangeOf(AttackId.Grab)).toBeCloseTo(a.engageDistance, 6);
    expect(a.windupOf(AttackId.Jab)).toBeCloseTo(0.35, 6);
    expect(a.windupOf(AttackId.Heavy)).toBeCloseTo(0.75, 6);
    expect([0, 1, 2, 3].map((i) => a.damageOf(i as AttackId))).toEqual([3, 7, 5, 3]);
  });
});

describe('予備動作（BeginAttackWindup / TickWindup）', () => {
  test('予備動作秒 = windupOf × roleWindupScale。Striker の Jab は 0.35 × 0.82、投げからは 0.12', () => {
    const w = makeWorld();
    const a = brain(w, 3, EnemyRole.Striker);
    a.beginWindup(AttackId.Jab);
    expect(a.phase).toBe(EnemyPhase.Windup);
    expect(a.timerValue).toBeCloseTo(0.35 * 0.82, 6);
    expect(a.runData.windup).toBeCloseTo(0.35 * 0.82, 6);
    expect(a.runData.range).toBeCloseTo(1.25, 6);
    expect(a.windupProgress).toBe(0);
    expect(a.last).toEqual({ id: AttackId.Jab, count: 1, hasLast: true });
    expect(a.runData.data?.damage).toBe(3);
    a.beginWindup(AttackId.Heavy);
    expect(a.timerValue).toBeCloseTo(0.75 * 0.82, 6);
    const g = brain(w, 4, EnemyRole.Grappler);
    g.beginWindup(AttackId.Jab);
    expect(g.timerValue).toBeCloseTo(0.35, 6); // 倍率 1
  });

  test('狙い: 一振り指定 > -punchzone 固定 > 抽選。Jab は 0.65、Heavy は 0.35、Break は腹、他は顔', () => {
    const w = makeWorld();
    const a = brain(w, 3);
    w.setRoll(0.8); // 0.65 / 0.35 を超えるので Body
    a.beginWindup(AttackId.Jab);
    expect(a.zone).toBe(PunchZone.Body);
    w.setRoll(0.5);
    a.beginWindup(AttackId.Jab);
    expect(a.zone).toBe(PunchZone.Face);
    a.beginWindup(AttackId.Heavy);
    expect(a.zone).toBe(PunchZone.Body);
    a.beginWindup(AttackId.Break);
    expect(a.zone).toBe(PunchZone.Body);
    a.beginWindup(AttackId.Grab);
    expect(a.zone).toBe(PunchZone.Face);
    a.forceZone = PunchZone.Body;
    a.beginWindup(AttackId.Jab);
    expect(a.zone).toBe(PunchZone.Body);
    a.forceZone = null;
    (a as unknown as { beginAttackWindup(id: AttackId, from: boolean, zone: PunchZone | null): void })
      .beginAttackWindup(AttackId.Jab, false, PunchZone.Face);
    expect(a.zone).toBe(PunchZone.Face);
  });

  test('フェイントは 1 回の接近につき 1 度。予備動作を最後まで見せてから引き、delay は 0.45 秒', () => {
    const w = makeWorld();
    const a = brain(w, 3);
    a.noFeint = false;
    w.setRoll(0); // 抽選は常に当たる
    a.beginWindup(AttackId.Jab);
    w.setRoll(0); // フェイント判定も当たる
    a.tickWindupFor(0.35 * 0.82);
    expect(a.phase).toBe(EnemyPhase.Chase);
    expect(a.feintUsed).toBe(true);
    expect(a.windupProgress).toBe(0);
    expect(a.readyAt).toBeCloseTo(0.45, 6);
    expect(w.logs.some((m) => m.includes('feint'))).toBe(true);
    // もう一度振っても（実際に当てた Strike を挟まない限り）フェイントは出ない
    a.beginWindup(AttackId.Jab);
    w.setRoll(0);
    a.tickWindupFor(1);
    expect(a.phase).toBe(EnemyPhase.Attack);
  });

  test('羽交い締め中とタッグ技はフェイントしない。掴みもしない。feintChance=0 でもしない', () => {
    const w = makeWorld();
    const a = brain(w, 3);
    a.beginWindup(AttackId.Jab);
    a.setPending(true); // C# では BeginAttackWindup が ClearTransientAttackState を先に呼ぶ
    w.setRoll(0);
    a.tickWindupFor(1);
    expect(a.phase).toBe(EnemyPhase.Attack);
    a.setPending(false);
    a.noFeint = true;
    expect(a.feintChance).toBe(0);
    a.beginWindup(AttackId.Jab);
    a.tickWindupFor(1);
    expect(a.phase).toBe(EnemyPhase.Attack);
    a.noFeint = false;
    a.beginWindup(AttackId.Grab);
    w.setRoll(0);
    a.tickWindupFor(1);
    expect(a.phase).toBe(EnemyPhase.Attack);
    // 背後から拘束中はフェイントを引かない
    const g = new PlayerGrapple<Brain>(w.stats, { position: v3(0, 0, 0), yaw: 0, faceTowards() {} },
      { AnkleStandoff: 0.85, AnkleLimitSeconds: 1.6, AnkleMashInputs: 8 });
    g.session.isWall = true;
    g.begin(brain(w, 1), GrappleKind.Back);
    (w.world as { grapple: unknown }).grapple = g;
    a.beginWindup(AttackId.Jab);
    w.setRoll(0);
    a.tickWindupFor(1);
    expect(a.phase).toBe(EnemyPhase.Attack);
  });
});

describe('判定（Strike）', () => {
  test('拳が届けば命中: HP が減り、lastHitZone が残り、硬直は RecoverSeconds=0.7', () => {
    const w = makeWorld({ group: false });
    const a = brain(w, 3);
    // 拳の位置と狙いを同じにして当たりを確定させる
    let fist = v3(0, 1.35, 0);
    w.world.fist = () => fist;
    w.world.punchTarget = () => v3(0, 1.35, 0);
    a.beginWindup(AttackId.Jab);
    const hp0 = w.stats.state.hp;
    a.strikeAt(1.0);
    expect(w.stats.state.hp).toBeLessThan(hp0);
    expect(w.stats.lastHitZone).toBe(PunchZone.Face);
    expect(a.phase).toBe(EnemyPhase.Recover);
    expect(a.timerValue).toBeCloseTo(0.7, 6);
    expect(a.punchVisualTimerValue).toBeCloseTo(0.18, 6);
  });

  test('空振り: 拳が届かないと HP は減らず、予約は使い切る', () => {
    const w = makeWorld({ group: false });
    const a = brain(w, 3);
    w.world.fist = () => v3(9, 1.35, 0); // 狙いから far
    w.world.punchTarget = () => v3(0, 1.35, 0);
    a.setPendingHold(0.5);
    a.setPending(true);
    a.setPendingPin(true);
    a.setPendingBearHug(true);
    a.beginWindup(AttackId.Jab);
    const hp0 = w.stats.state.hp;
    a.strikeAt(1.0);
    expect(w.stats.state.hp).toBe(hp0);
    expect(a.pendingHold).toBe(0);
    expect(a.punchPoseHeld).toBe(0);
    expect(a.phase).toBe(EnemyPhase.Recover);
    expect(a.isHolding).toBe(false);
  });

  test('間合い外は当たらない（range + StrikeTolerance）。feinted は Strike でリセット', () => {
    const w = makeWorld({ group: false });
    const a = brain(w, 3);
    let fist = v3(0, 1.35, 0);
    w.world.fist = () => fist;
    w.world.punchTarget = () => v3(0, 1.35, 0);
    a.beginWindup(AttackId.Jab);
    const hp0 = w.stats.state.hp;
    a.strikeAt(1.25 + 0.35 + 0.01);
    expect(w.stats.state.hp).toBe(hp0);
    expect(a.feintUsed).toBe(false);
  });

  test('倒れた相手には当てない: CancelWindup が走り、Attack へ行かない', () => {
    const w = makeWorld({ group: false });
    const a = brain(w, 3);
    w.stats.forceDown({ seconds: 2, reason: 'test' });
    a.beginWindup(AttackId.Jab);
    a.strikeAt(1.0);
    expect(a.cancelCount).toBe(1);
    expect(a.phase).toBe(EnemyPhase.Chase);
    expect(a.punchVisualTimerValue).toBe(0);
  });

  test('掴みの判定: 向きが 0.7 未満なら掴めない。向いていれば tryGrab を呼ぶ', () => {
    const w = makeWorld({ group: false });
    const a = brain(w, 3, EnemyRole.Grappler);
    a.beginWindup(AttackId.Grab);
    a.yaw = Math.PI; // 彼女は +X、敵は +X にいるが後ろを向いている
    a.strikeAt(0.8);
    expect(a.grabAttempts).toBe(0);
    expect(a.isHolding).toBe(false);
    expect(a.timerValue).toBeCloseTo(0.7, 6); // 通常の硬直
    // 正面を向く（+X 側から彼女を見る: yaw = -π/2 → forward = (-1,0,0) ではないので注意）
    // 敵 x=3、彼女 x=0 → 敵から彼女へは -X。forward を -X にする yaw = -π/2
    a.grabSucceeds = true;
    a.beginWindup(AttackId.Grab);
    a.yaw = -Math.PI / 2;
    a.strikeAt(0.8);
    expect(a.grabAttempts).toBe(1);
    expect(a.isHolding).toBe(true);
    // 掴んだときはもがき時間 + 0.2 秒（GrappleLimitSeconds + 0.2）
    expect(a.timerValue).toBeCloseTo(6, 6); // (2.7 + 3.1) + 0.2
    expect(a.hasAttackToken).toBe(false);
  });

  test('腹の予約は命中したときだけ拳の押し込みに移る（予備動作中に当たった分だけ）', () => {
    const w = makeWorld({ group: false });
    const a = brain(w, 3);
    w.world.fist = () => v3(0, 0.95, 0);
    w.world.punchTarget = () => v3(0, 0.95, 0);
    a.forceZone = PunchZone.Body;
    a.beginWindup(AttackId.Jab);
    a.setPendingHold(0.5); // BeginAttackWindup のクリア後に予約する（C# の TryStartTagPunch と同じ順）
    a.setPending(true);
    a.strikeAt(1.0);
    expect(a.punchPoseHoldTotalValue).toBeCloseTo(0.5, 6);
    expect(a.punchPoseHeld).toBeCloseTo(0.5, 6);
    expect(a.pendingHold).toBe(0);
    expect(a.isBellyPunch).toBe(true);
  });
});

describe('投げの引き込み（TryStartHeldThrow / StepIntoGrab）', () => {
  test('背後拘束の彼女を正面から引き込める。条件を満たさなければ null', () => {
    const w = makeWorld();
    const g = new PlayerGrapple<Brain>(w.stats, { position: v3(0, 0, 0), yaw: 0, faceTowards() {} },
      { AnkleStandoff: 0.85, AnkleLimitSeconds: 1.6, AnkleMashInputs: 8 });
    g.session.isWall = true;
    // 彼女の forward=+X。拘束役は背後（x<0）、投げ役は正面（x>0）
    const captor = brain(w, -1);
    g.begin(captor, GrappleKind.Back);
    (w.world as { grapple: unknown }).grapple = g;
    const thrower = brain(w, 0.9);
    thrower.yaw = -Math.PI / 2; // 彼女の方（-X）を向く
    expect(thrower.tryStartHeldThrow()).toBe(true);
    expect(thrower.isPreparingHeldThrow).toBe(true);
    // BeginWindup を通すので予備動作は Grab の秒数（0.55 × 0.82）。0.12 は打つ側の run.windup ではなく受け手側の引き寄せ秒。
    expect(thrower.timerValue).toBeCloseTo(0.55 * 0.82, 6);
    expect(thrower.runData.windup).toBeCloseTo(0.55 * 0.82, 6);
    // 一度始めたら重複しない
    expect(thrower.tryStartHeldThrow()).toBe(false);
    const other = brain(w, 4);
    other.yaw = -Math.PI / 2;
    expect(other.tryStartHeldThrow()).toBe(false); // 届かない
  });

  test('掴みの予備動作で踏み込む（0.45→1 の SmoothStep、1 フレーム最大 0.52m）。手首引き寄せは踏み込まない', () => {
    const w = makeWorld({ group: false });
    const a = brain(w, 3);
    a.beginWindup(AttackId.Grab);
    a.setPendingPin(true); // 正面の掴み（押さえつけ）の準備: IsPreparingFrontGrab = true
    a.yaw = -Math.PI / 2; // 彼女（-X）へ向く
    a.place(v3(1.4, 0, 0), -Math.PI / 2);
    // SmoothStep は progress 0.45 から立ち上がる。Grab の Windup は 0.55 × 0.82 = 0.451 秒。
    for (let i = 0; i < 27; i++) a.tickWindupFor(DT);
    expect(a.grabAdvanceValue).toBeGreaterThan(0);
    expect(a.pos.x).toBeLessThan(1.4);
    // 手首の輪の引き寄せはその場で待つ
    const b = brain(w, 4);
    b.place(v3(1.9, 0, 0), -Math.PI / 2);
    b.setWristPull(true);
    b.beginWindup(AttackId.Grab);
    for (let i = 0; i < 20; i++) b.tickWindupFor(DT);
    expect(b.grabAdvanceValue).toBe(0);
    expect(b.pos.x).toBe(1.9);
  });
});

// 以下は EnemyBrain.Grapple.cs の移植のテスト。期待値は C# の式・定数から出した。
function makeWallQuery(over: Record<string, unknown> = {}) {
  const site = { faceZ: -0.17, x: 0, name: 'w', beginRise() {}, setRise() {}, retractAfterRelease() {} };
  return {
    site,
    query: {
      find: () => site,
      nearest: () => site,
      third: null,
      splitStarted: false,
      splitKick: false,
      splitWeight: 0,
      splitWeightR: 0,
      isWallEntranceCalled: false,
      isWallEntranceWalking: false,
      hasThird: false,
      tryGetWallGangSlot: () => null,
      wallSplitKneeWeight: () => 0,
      wallSplitFaceStep: () => 0,
      ...over,
    },
  };
}

function withGrapple(w: ReturnType<typeof makeWorld>) {
  const g = new PlayerGrapple<Brain>(w.stats, { position: v3(0, 0, 0), yaw: 0, faceTowards() {} },
    { AnkleStandoff: 0.85, AnkleLimitSeconds: 1.6, AnkleMashInputs: 8 });
  g.hooks.wristPenalty = () => 'none';
  (w.world as { grapple: unknown }).grapple = g;
  w.stats.grapple = g;
  return g;
}

describe('掴み・押さえつけの開始（Grapple / TryBeginAttack）', () => {
  test('背後からだけ掴める。走っている彼女には AnkleChance で足取りを狙う', () => {
    const w = makeWorld({ group: false });
    const g = withGrapple(w);
    const a = brain(w, 1);
    // 彼女は +X を向いている。敵 x=1 は正面 → 背後ではない
    expect(a.tryGrabNow()).toBe(false);
    a.place(v3(-1, 0, 0));
    expect(a.tryGrabNow()).toBe(true);
    expect(g.isGrappled).toBe(true);
    expect(g.kind).toBe(GrappleKind.Back);

    const w2 = makeWorld({ group: false });
    const g2 = withGrapple(w2);
    w2.stats.isMoving = true;
    w2.setRoll(0); // AnkleChance=0.5 より小さい → 足取り
    const b = brain(w2, -1);
    b.yaw = Math.PI / 2;
    expect(b.tryGrabNow()).toBe(true);
    expect(g2.kind).toBe(GrappleKind.AnkleGrab);
    // 固定（撮影用）
    const w3 = makeWorld({ group: false });
    const g3 = withGrapple(w3);
    EnemyBrain.forcedGrabKind = GrappleKind.BearHug;
    brain(w3, -1).tryGrabNow();
    EnemyBrain.forcedGrabKind = null;
    expect(g3.kind).toBe(GrappleKind.BearHug);
  });

  test('正面の入口条件: 0.80〜1.30m・正面・拘束中でない・クールダウン明け', () => {
    const w = makeWorld({ group: false });
    withGrapple(w);
    const a = brain(w, 1.0);
    a.yaw = -Math.PI / 2; // 彼女（-X）へ向く
    expect(a.canStartPin(1.0)).toBe(false); // canPin が false
    a.canPin = true;
    expect(a.canStartPin(1.0)).toBe(true);
    expect(a.canStartBearHug(1.0)).toBe(true);
    expect(a.canStartPin(0.79)).toBe(false);
    expect(a.canStartPin(1.31)).toBe(false);
    a.place(v3(-1, 0, 0)); // 背後
    expect(a.canStartPin(1.0)).toBe(false);
    a.place(v3(1, 0, 0));
    a.yaw = Math.PI / 2; // 逆を向く
    expect(a.canStartPin(1.0)).toBe(false);
    a.yaw = -Math.PI / 2;
    // クールダウン
    (a as unknown as { lastPinAt: number }).lastPinAt = w.world.time();
    expect(a.canStartPin(1.0)).toBe(false);
    a.queuePin(); // pinOrder ならクールダウンを無視
    expect(a.canStartPin(1.0)).toBe(true);
  });

  test('TryBeginAttack: 背後 0.65 で掴みを優先。正面なら pin / bearhug。取れなければ抽選へ', () => {
    const w = makeWorld();
    withGrapple(w);
    w.setRoll(0); // 0.65 より小さい
    const rear = brain(w, -0.9);
    rear.yaw = Math.PI / 2; // 彼女（+X）へ向く
    w.advance(2);
    expect(rear.tryBeginAttackAt(0.9)).toBe(true);
    expect(rear.currentAttack).toBe(AttackId.Grab);

    const w2 = makeWorld();
    withGrapple(w2);
    const front = brain(w2, 1.0, EnemyRole.Grappler);
    front.canPin = true;
    front.yaw = -Math.PI / 2;
    w2.setRoll(0.9); // 背後抽選もベアハッグ抽選も外す
    w2.advance(2);
    expect(front.tryBeginAttackAt(1.0)).toBe(true);
    expect(front.currentAttack).toBe(AttackId.Grab);
    // 抽選に落ちた場合は pinPending / bearHugPending が立たない
    const w3 = makeWorld();
    withGrapple(w3);
    const plain = brain(w3, 3);
    w3.advance(2);
    expect(plain.tryBeginAttackAt(3.0)).toBe(false); // 間合い外
  });

  test('TryPin: 壁が無ければレーンの正面拘束。膝 5 発と 2.7 秒の猶予をセット', () => {
    const w = makeWorld({ group: false });
    const g = withGrapple(w);
    const a = brain(w, 1.0);
    a.yaw = -Math.PI / 2;
    expect(a.tryPinNow()).toBe(true);
    expect(g.isGrappled).toBe(true);
    expect(g.kind).toBe(GrappleKind.Pin);
    expect(a.isPinning).toBe(true);
    expect(a.pinKnees).toBe(C.PinKneeCount);
    expect(a.nextKneeAt).toBeCloseTo(C.FrontGrappleEscapeSeconds, 6);
    expect(a.isHolding).toBe(false); // TryPin 自体は IsHolding を立てない（Strike が立てる）
  });

  test('TryBearHug: 締めの予約は 2.7 秒後。TryPin と違って膝は入れない', () => {
    const w = makeWorld({ group: false });
    const g = withGrapple(w);
    const a = brain(w, 1.0);
    a.yaw = -Math.PI / 2;
    expect(a.tryBearHugNow()).toBe(true);
    expect(g.kind).toBe(GrappleKind.BearHug);
    expect(a.isBearHugging).toBe(true);
    expect(a.isHolding).toBe(true);
    expect(a.squeezeAt).toBeCloseTo(C.FrontGrappleEscapeSeconds, 6);
    expect(a.pinKnees).toBe(0);
  });

  test('手首の引き寄せ: 道具役・背後・範囲外は拒む。成功すると 0.42 秒の構えと pinPending', () => {
    const w = makeWorld({ group: false });
    const g = withGrapple(w);
    const tools = brain(w, 1.0, EnemyRole.Tools);
    tools.yaw = -Math.PI / 2;
    expect(tools.tryStartWristPull(0.42)).toBe(false);
    const a = brain(w, 1.0);
    a.yaw = -Math.PI / 2;
    expect(a.tryStartWristPull(0.42)).toBe(true);
    expect(a.timerValue).toBeCloseTo(0.42, 6);
    expect(a.isPreparingWristPull).toBe(true);
    expect(a.currentAttack).toBe(AttackId.Grab);
    // 頭突きで潰れる
    a.counterWristPull(0.3);
    expect(a.phase).toBe(EnemyPhase.Stagger);
    expect(a.staggerWeight).toBeCloseTo(1.6, 6);
    expect(a.timerValue).toBeCloseTo(0.3, 6);
  });
});

describe('掴んだあとの追撃', () => {
  test('膝蹴り: HP と腹ダメージが入り、KickKnee で足の動きが出る。最後の 1 発でチェーンを呼ぶ', () => {
    const w = makeWorld({ group: false });
    const g = withGrapple(w);
    const a = brain(w, 1.0);
    a.yaw = -Math.PI / 2;
    expect(a.tryPinNow()).toBe(true);
    const hp0 = w.stats.state.hp;
    const belly0 = w.stats.heldBellyDamage;
    let chained = 0;
    w.world.tryPinChain = () => { chained++; };
    a.setPinKnees(0); // 最後の 1 発（TickHeldRecover がデクリメントしたあと）
    a.doPinKneeNow();
    expect(w.stats.state.hp).toBeLessThan(hp0);
    expect(w.stats.heldBellyDamage).toBe(belly0 + C.HeldKneeBellyDamage);
    expect(g.kneePulse).toBeGreaterThan(0);
    expect(chained).toBe(1);
    expect(w.sfx).toContain('impact:0.85');
  });

  test('ベアハッグの締め: 2.0 ダメージ。掴んでいない・別の種類なら何もしない', () => {
    const w = makeWorld({ group: false });
    const g = withGrapple(w);
    const a = brain(w, 1.0);
    a.yaw = -Math.PI / 2;
    a.tryBearHugNow();
    const hp0 = w.stats.state.hp;
    a.doBearHugSqueezeNow();
    expect(w.stats.state.hp).toBeCloseTo(hp0 - C.BearHugSqueezeDamage, 5);
    expect(w.stats.lastHitZone).toBe(PunchZone.Body);
    expect(w.sfx).toContain('impact:0.55');
    // 別の敵から呼ばれてもダメージは入らない
    const other = brain(w, 2);
    other.doBearHugSqueezeNow();
    expect(w.stats.state.hp).toBeCloseTo(hp0 - C.BearHugSqueezeDamage, 5);
  });

  test('壁の腹パン: 4 × scale ダメージと腹 10 × scale。顔なら腹ダメージは入らない', () => {
    const w = makeWorld({ group: false });
    const g = withGrapple(w);
    g.begin(brain(w, 1), GrappleKind.Pin); // 拘束中だけ腹ダメージが溜まる
    const a = brain(w, 1.0);
    const hp0 = w.stats.state.hp;
    a.doWallSplitPunch(1.5, PunchZone.Body);
    // 掴まれている相手からのダメージは GrabbedDamageFromOthers(0.5) が掛かる
    expect(w.stats.state.hp).toBeCloseTo(hp0 - C.WallSplitPunchDamage * 1.5 * C.GrabbedDamageFromOthers, 5);
    expect(w.stats.heldBellyDamage).toBeCloseTo(C.WallSplitPunchBelly * 1.5, 5);
    expect(w.sfx).toContain('impact:0.85');
    const belly = w.stats.heldBellyDamage;
    a.doWallSplitPunch(1, PunchZone.Face);
    expect(w.stats.heldBellyDamage).toBe(belly);
    expect(w.stats.lastHitZone).toBe(PunchZone.Face);
    expect(w.sfx).toContain('impact:0.80');
  });
});

describe('壁のアシストと後始末', () => {
  test('BeginWallAssist は -X 側に付き、トークンを返す。ReleaseWallAssist は 0.8 秒の待機', () => {
    const w = makeWorld();
    const { query } = makeWallQuery();
    (w.world as { wall: unknown }).wall = query;
    const g = withGrapple(w);
    g.session.isWall = true;
    g.begin(brain(w, 1), GrappleKind.Pin);
    const a = brain(w, 4);
    w.group!.tryAcquireAttackToken(a);
    a.beginWallAssist(g);
    expect(a.isWallAssisting).toBe(true);
    expect(a.assistSide).toBe(-1);
    expect(a.hasAttackToken).toBe(false);
    a.releaseWallAssist();
    expect(a.isWallAssisting).toBe(false);
    expect(a.attackCooldownRemaining).toBeCloseTo(0.8, 6);
  });

  test('アシストは待ち位置 → 呼ばれて真横 → 持ち場へ。着いたら ready が立つ', () => {
    const w = makeWorld();
    const { query } = makeWallQuery();
    (w.world as { wall: unknown }).wall = query;
    const g = withGrapple(w);
    g.session.isWall = true;
    g.begin(brain(w, 1), GrappleKind.Pin);
    const a = brain(w, 4);
    a.beginWallAssist(g);
    // 待機中は彼女の右側 1.75m へ
    for (let i = 0; i < 300; i++) { w.advance(DT); a.updateWallAssistFor(DT); }
    expect(a.pos.x).toBeCloseTo(-1.75, 1);
    expect(a.assistHold).toBe(g);
    expect(a.wallAssistReady).toBe(false); // 待機中は ready にならない
    // 呼ばれたら 0.85m の真横へ歩く（速度 1.0m/s）
    Object.assign(query, { isWallEntranceCalled: true, isWallEntranceWalking: true });
    for (let i = 0; i < 300; i++) { w.advance(DT); a.updateWallAssistFor(DT); }
    expect(a.pos.x).toBeCloseTo(-0.85, 1);
    expect(a.wallAssistReady).toBe(true);
  });

  test('拘束役の壁の位置合わせ: 彼女の左側（+X）の持ち場へ向く', () => {
    const w = makeWorld();
    const { query } = makeWallQuery();
    (w.world as { wall: unknown }).wall = query;
    const g = withGrapple(w);
    g.session.isWall = true;
    g.begin(brain(w, 1), GrappleKind.Pin);
    const a = brain(w, 3);
    a.place(v3(0, 0, 2));
    a.updateWallSplitCaptorFor(DT, g);
    expect(a.pos.x).toBeGreaterThan(0);
    expect(a.pos.z).toBeLessThan(2);
  });

  test('ClearTransientAttackState は予約・拳の押し込み・手首引き寄せを落とす。ClearGrappleState は壁の戻りを仕込む', () => {
    const w = makeWorld();
    const a = brain(w, 3);
    a.setPending(true);
    a.setPendingHold(0.5);
    a.setWristPull(true);
    a.setHold(0.3, 0.3);
    a.pushAway();
    a.clearTransientNow();
    expect(a.pendingHold).toBe(0);
    expect(a.punchPoseHeld).toBe(0);
    expect(a.isPreparingWristPull).toBe(false);
    expect(a.isPushing).toBe(false);

    a.setPinning(true);
    a.setWallPinning(true);
    a.place(v3(2, 0, -1));
    a.clearGrappleNow();
    expect(a.isWallPinning).toBe(false);
    expect(a.wallReturnValue).toBeCloseTo(0.25, 6);
    expect(a.evadeOn).toBe(false);
    expect(a.isPinning).toBe(false);
  });

  test('CancelWindup と EndRecover はトークンを返し、次まで AttackCooldown=1.4 秒空ける', () => {
    const w = makeWorld();
    const a = brain(w, 3);
    w.group!.tryAcquireAttackToken(a);
    a.beginWindup(AttackId.Jab);
    a.cancelWindupNow();
    expect(a.phase).toBe(EnemyPhase.Chase);
    expect(a.hasAttackToken).toBe(false);
    expect(a.attackCooldownRemaining).toBeCloseTo(1.4, 6);

    w.advance(2);
    w.group!.tryAcquireAttackToken(a);
    a.setPhase(EnemyPhase.Recover, 0);
    a.endRecoverNow();
    expect(a.phase).toBe(EnemyPhase.Chase);
    expect(a.hasAttackToken).toBe(false);
    expect(a.attackCooldownRemaining).toBeCloseTo(1.4, 6);
  });

  test('ForceStagger は死亡中は無視。それ以外はよろけ（重さ 1.6・クールダウンなし）', () => {
    const w = makeWorld();
    const a = brain(w, 3);
    a.forceStagger(0.4);
    expect(a.phase).toBe(EnemyPhase.Stagger);
    expect(a.staggerWeight).toBeCloseTo(1.6, 6);
    expect(a.timerValue).toBeCloseTo(0.4, 6);
    a.setPhase(EnemyPhase.Dead);
    a.forceStagger(1);
    expect(a.timerValue).toBe(0);
    expect(a.phase).toBe(EnemyPhase.Dead);
  });

  test('見た目の踏み込みを位置へ吸収する（root は戻る）。ForceStartBackGrab は掴んで硬直', () => {
    const w = makeWorld();
    const g = withGrapple(w);
    let lunge = 0.4;
    (w.world as { lungeOffset?: unknown; clearLungeOffset?: unknown }).lungeOffset = () => lunge;
    (w.world as { lungeOffset?: unknown; clearLungeOffset?: unknown }).clearLungeOffset = () => { lunge = 0; };
    const a = brain(w, 1);
    a.yaw = -Math.PI / 2; // forward.x = -1 → 左へ吸収
    a.absorbLungeNow();
    expect(a.pos.x).toBeCloseTo(0.6, 6);
    expect(lunge).toBe(0);
    expect(a.forceStartBackGrab(GrappleKind.Back)).toBe(true);
    expect(a.isHolding).toBe(true);
    expect(a.timerValue).toBeCloseTo(C.GrappleLimitSeconds + 0.2, 6);
  });
});

// 以下は EnemyBrain.Lifecycle.cs / Presentation.cs の移植のテスト。
describe('被弾・死亡・立ち上がり（Lifecycle）', () => {
  test('TakeHit: 怯みで攻撃をキャンセルし、 tier ごとの秒数と重さをセットする', () => {
    const w = makeWorld({ group: false });
    const a = brain(w, 3);
    const attacker = brain(w, 5);
    const attack = new AttackData({ kind: AttackKind.Light, damage: 3, partDamage: 0, targetPart: BodyPart.Legs });
    const hit = a.takeHitFrom(attacker, attack);
    expect(hit.stagger).toBe(StaggerTier.Small);
    expect(a.phase).toBe(EnemyPhase.Stagger);
    expect(a.staggerSeconds).toBeCloseTo(0.2, 6); // StaggerSecondsSmall
    expect(a.staggerWeight).toBeCloseTo(1, 6);
    expect(a.staggerPartNow).toBe(BodyPart.Legs);
    expect(a.staggerProgress).toBe(1);

    a.enterStaggerAt(StaggerTier.Medium);
    expect(a.staggerSeconds).toBeCloseTo(0.4, 6);
    expect(a.staggerWeight).toBeCloseTo(1.4, 6);
    a.enterStaggerAt(StaggerTier.Large);
    expect(a.staggerSeconds).toBeCloseTo(0.8, 6);
    expect(a.staggerWeight).toBeCloseTo(1.8, 6);
  });

  test('掴んでいる最中に怯むと相手を離し、トークンも返す', () => {
    const w = makeWorld();
    const g = withGrapple(w);
    const a = brain(w, 1.0);
    a.yaw = -Math.PI / 2;
    expect(a.tryPinNow()).toBe(true);
    a.isHolding = true;
    w.group!.tryAcquireAttackToken(a);
    a.enterStaggerAt(StaggerTier.Small);
    expect(g.isGrappled).toBe(false);
    expect(a.isHolding).toBe(false);
    expect(a.hasAttackToken).toBe(false);
    expect(a.attackCooldownRemaining).toBe(0); // EnterStagger 自体はクールダウンを設定しない（EndStagger が設定）
  });

  test('EndStagger で重さが戻り、1.4 秒のクールダウンを置いて Chase へ', () => {
    const w = makeWorld({ group: false });
    const a = brain(w, 3);
    a.enterStaggerAt(StaggerTier.Medium);
    a.staggerProgress = 0.5;
    for (let i = 0; i < 30; i++) a.tick(DT);
    expect(a.phase).toBe(EnemyPhase.Chase);
    expect(a.staggerProgress).toBe(0);
    expect(a.staggerWeight).toBe(1);
    expect(a.attackCooldownRemaining).toBeCloseTo(1.4, 6);
  });

  test('Die: 死亡すると非活性化し、グループから抜け、Died が一度だけ呼ばれる', () => {
    const w = makeWorld();
    const a = brain(w, 3);
    let died = 0;
    w.world.onDied = () => { died++; };
    w.group!.tryAcquireAttackToken(a);
    a.enterStaggerAt(StaggerTier.Small);
    const killer = brain(w, 5);
    const lethal = new AttackData({ kind: AttackKind.Heavy, damage: 999, partDamage: 0 });
    a.takeHitFrom(killer, lethal);
    expect(a.phase).toBe(EnemyPhase.Dead);
    expect(a.isEnabled).toBe(false);
    expect(a.hasAttackToken).toBe(false);
    expect(w.group!.members).not.toContain(a);
    expect(died).toBe(1);
    expect(w.logs.some((m) => m.includes('die'))).toBe(true);
    // 死亡後の攻撃は何もしない
    const before = a.state.hp;
    a.takeHitFrom(killer, lethal);
    expect(a.state.hp).toBe(before);
    expect(died).toBe(1);
  });

  test('Revive: HP を全回復し、RiseSeconds × Random(1..1.4) の立ち上がりを置く', () => {
    const w = makeWorld();
    const a = brain(w, 3);
    w.setRoll(0.5); // 1.2 倍
    a.state.applyHpDamage(999);
    a.tick(DT); // update() が死亡を検知して die() を呼ぶ
    expect(a.phase).toBe(EnemyPhase.Dead);
    a.reviveNow();
    expect(a.phase).toBe(EnemyPhase.Chase);
    expect(a.state.hp).toBe(a.state.maxHp);
    expect(a.riseTimerValue).toBeCloseTo(1.6 * 1.2, 6);
    expect(a.isRising).toBe(true);
    expect(a.isEnabled).toBe(true);
    expect(w.group!.members).toContain(a);
    expect(a.attackCooldownRemaining).toBeCloseTo(1.4, 6);
    // 死んでいないときは何もしない
    const timer = a.riseTimerValue;
    a.reviveNow();
    expect(a.riseTimerValue).toBe(timer);
  });

  test('ResetForMotionPreview: 演出の残りを消して立ちへ。ClearPreviewHold は構えだけ解除', () => {
    const w = makeWorld();
    const a = brain(w, 3);
    a.setPending(true);
    a.setPhase(EnemyPhase.Windup, 1);
    a.stayPlanted(5);
    a.forceStagger(0.5);
    a.resetPreviewNow();
    expect(a.phase).toBe(EnemyPhase.Chase);
    expect(a.pendingHold).toBe(0);
    expect(a.attackCooldownRemaining).toBe(0);
    expect(a.isPlanted).toBe(false);
    expect(a.staggerProgress).toBe(0);
    a.stayPlanted(5);
    a.clearPreviewHoldNow();
    expect(a.isPlanted).toBe(false);
    expect(a.attackCooldownRemaining).toBe(0);
  });
});

describe('予告の見た目（Presentation）', () => {
  test('予備動作の進みでスケールと色が変わり、最後の 0.1 秒は最大サイズで固定', () => {
    const w = makeWorld({ group: false });
    const shown: string[] = [];
    const visuals: { scale: number; color: { r: number; g: number; b: number } }[] = [];
    (w.world as { telegraph?: unknown }).telegraph = {
      show: () => { shown.push('show'); },
      hide: () => { shown.push('hide'); },
      setVisual: (_e: Brain, scale: number, color: { r: number; g: number; b: number }) => { visuals.push({ scale, color }); },
    };
    const a = brain(w, 3);
    a.beginWindup(AttackId.Jab); // show + setVisual(0) が呼ばれる
    expect(shown).toContain('show');
    a.telegraphVisual(0);
    expect(visuals.at(-1)!.scale).toBeCloseTo(0.35, 6); // TelegraphStartScale
    a.telegraphVisual(1);
    // 残り秒が 0.1 以下なら max 固定（Jab 0.287 秒の予備動作なので t=1 で該当）
    expect(visuals.at(-1)!.scale).toBeCloseTo(3.5, 6); // TelegraphMaxScale
    expect(visuals.at(-1)!.color.r).toBeCloseTo(1, 6);
    expect(visuals.at(-1)!.color.g).toBeCloseTo(0.28, 6);
    a.cancelWindupNow();
    expect(shown).toContain('hide');
  });
});
