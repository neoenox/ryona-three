// EnemyBrain.AttackSelection / EnemyBrain.Attack の移植のテスト。期待値は EnemyBrain.AttackSelection.cs / Attack.cs の式・定数から出した。
import * as THREE from 'three';
import { describe, expect, test } from 'vitest';
import { CombatConstants as C, EnemyRole, GrappleKind } from '../../src/core';
import { RyonaConfig } from '../../src/game/config/ryonaConfig';
import { AttackId, EnemyBrain, EnemyPhase, EnemyWorld, PunchZone } from '../../src/game/enemyBrain';
import { EnemyGroup } from '../../src/game/enemyGroup';
import { LaunchOptions } from '../../src/game/launchOptions';
import { PlayerGrapple } from '../../src/game/playerGrapple';
import { PlayerStats } from '../../src/game/playerStats';
import { v3 } from '../../src/unity/math';

const DT = 1 / 60;

class Brain extends EnemyBrain {
  grabResult = false;
  protected tryGrab(): boolean { return this.grabResult; }
  setPhase(p: EnemyPhase, timer = 0) { this.phase = p; this.timer = timer; }
  setLast(id: AttackId, repeat: number) { this.lastAttack = id; this.repeatCount = repeat; this.hasLast = true; }
  setTagPending(on: boolean, bellyHold = 0) { this.tagPunchPending = on; this.bellyPunchPendingHold = bellyHold; }
  get run_() { return this.run; }
  get timerValue() { return this.timer; }
  get readyAt() { return this.attackReadyAt; }
  get grabReady() { return this.grabReadyAt; }
  get hasFeinted() { return this.feinted; }
  get hold_() { return { total: this.punchPoseHoldTotal, seconds: this.punchPoseHoldSeconds }; }
  get visual() { return this.punchVisualTimer; }
  setGrabReadyAt(t: number) { this.grabReadyAt = t; }
  tickW(dt: number) { this.tickWindup(dt); }
  doStrike(distance: number) { this.strike(distance); }
  begin(id: AttackId, fromThrow = false, zone: PunchZone | null = null) { this.beginAttackWindup(id, fromThrow, zone); }
}

function makeWorld(opts: { random?: () => number; fist?: THREE.Vector3 | null } = {}) {
  const stats = new PlayerStats<Brain>(new LaunchOptions([]));
  const target = { position: v3(0, 0, 0), forward: v3(1, 0, 0) };
  const group = new EnemyGroup<Brain>();
  let time = 0;
  const ctl = { random: opts.random ?? (() => 0.5), fist: opts.fist === undefined ? v3(0, 1.35, 0) : opts.fist, log: [] as string[] };
  const world: EnemyWorld<Brain> = {
    target, player: stats, grapple: null, group,
    time: () => time, random: () => ctl.random(),
    fist: () => ctl.fist, punchTarget: () => v3(0, 1.35, 0),
    log: m => ctl.log.push(m),
  };
  return { stats, target, group, world, ctl, advance: (dt: number) => { time += dt; }, setTime: (t: number) => { time = t; } };
}

function brain(w: ReturnType<typeof makeWorld>, x: number, role = EnemyRole.Striker) {
  const b = new Brain(w.world, RyonaConfig.instance.Enemy, w.group);
  b.role = role;
  b.place(v3(x, 0, 0), x > 0 ? -Math.PI / 2 : Math.PI / 2);
  b.registerGroup();
  return b;
}

describe('攻撃の重みと間合い', () => {
  test('役割ごとの重み: 掴み役は掴みが最大、打撃役は Jab、道具役は弱め', () => {
    const w = makeWorld();
    const g = brain(w, 3, EnemyRole.Grappler), s = brain(w, 4, EnemyRole.Striker), t = brain(w, 5, EnemyRole.Tools);
    expect([0, 1, 2, 3].map(i => g.weightOf(i))).toEqual([0.8, 1.0, 0.9, 1.6]);
    expect([0, 1, 2, 3].map(i => s.weightOf(i))).toEqual([1.6, 1.2, 0.7, 0.25]);
    expect([0, 1, 2, 3].map(i => t.weightOf(i))).toEqual([0.9, 0.5, 0.5, 0.4]);
    expect(s.weightOf(9 as AttackId)).toBe(0);
  });

  test('間合い: 拳が届く上限（Jab 1.25 / Heavy 1.45 / Break 1.25）に切る。掴みは間合い（EngageDistance）以上', () => {
    const w = makeWorld();
    const a = brain(w, 3);
    expect(a.rangeOf(AttackId.Jab)).toBeCloseTo(1.25, 6);
    expect(a.rangeOf(AttackId.Heavy)).toBeCloseTo(1.45, 6);
    expect(a.rangeOf(AttackId.Break)).toBeCloseTo(1.25, 6);
    expect(a.rangeOf(AttackId.Grab)).toBeCloseTo(1.15, 6);
    a.settings.GrabRange = 0.5;
    expect(a.rangeOf(AttackId.Grab)).toBeCloseTo(a.engageDistance, 6);
    a.settings.JabRange = 0.9;
    expect(a.rangeOf(AttackId.Jab)).toBeCloseTo(0.9, 6);
    a.settings.JabRange = 0;
    expect(a.rangeOf(AttackId.Jab)).toBeCloseTo(1.25, 6); // 0 以下は AttackRange（1.45）→ 上限 1.25
  });

  test('予備動作・ダメージは設定から。Jab は jabSeconds、0 以下なら基準値へ', () => {
    const w = makeWorld();
    const a = brain(w, 3);
    expect(a.windupOf(AttackId.Jab)).toBe(0.35);
    expect(a.windupOf(AttackId.Heavy)).toBe(0.75);
    expect(a.windupOf(AttackId.Break)).toBe(0.55);
    expect(a.windupOf(AttackId.Grab)).toBe(0.55);
    a.jabSeconds = 0;
    expect(a.windupOf(AttackId.Jab)).toBe(a.settings.WindupSeconds);
    expect([0, 1, 2, 3].map(i => a.damageOf(i))).toEqual([3, 7, 5, 3]);
  });

  test('攻撃表: AttackLibrary を元に、ダメージだけ設定に持ち替える（id は enemy_*）', () => {
    const w = makeWorld();
    const a = brain(w, 3);
    a.settings.HeavyDamage = 11;
    a.begin(AttackId.Heavy);
    expect(a.run_.data!.id).toBe('enemy_heavy');
    expect(a.run_.data!.damage).toBe(11); // 開始のたびに設定を反映する
    a.begin(AttackId.Grab);
    expect(a.run_.data!.id).toBe('enemy_grab');
  });
});

describe('攻撃の抽選', () => {
  test('間合いの中の候補から重みで選ぶ（乱数 0 なら先頭、1 に近いと末尾）。掴みは背後からだけ', () => {
    const lo = makeWorld({ random: () => 0 }), hi = makeWorld({ random: () => 0.999 });
    const a = brain(lo, 3), b = brain(hi, 3);
    expect(a.trySelectAttack(0.8)).toBe(AttackId.Jab);
    expect(b.trySelectAttack(0.8)).toBe(AttackId.Break); // 正面の敵は Grab を選ばない
  });

  test('背中側の敵は掴みを選べる（正面からの掴みは無い）。誰かが掴んでいる間・クールダウン中は選ばない', () => {
    const w = makeWorld({ random: () => 0.999 });
    const behind = brain(w, -3);
    expect(behind.trySelectAttack(0.8)).toBe(AttackId.Grab);
    behind.setGrabReadyAt(10);
    expect(behind.trySelectAttack(0.8)).toBe(AttackId.Break);
    behind.setGrabReadyAt(0);
    const g = new PlayerGrapple<Brain>(w.stats, { position: v3(0, 0, 0), yaw: 0, faceTowards() {} }, { AnkleStandoff: 0.85, AnkleLimitSeconds: 1.6, AnkleMashInputs: 8 });
    g.begin(brain(w, 6), GrappleKind.Back);
    (w.world as { grapple: unknown }).grapple = g;
    expect(behind.trySelectAttack(0.8)).toBe(AttackId.Break);
  });

  test('間合いの外なら選ばない。遠い距離では届く攻撃だけ（1.3m は Heavy だけ）', () => {
    const w = makeWorld({ random: () => 0 });
    const a = brain(w, 3);
    expect(a.trySelectAttack(2.0)).toBeNull();
    expect(a.trySelectAttack(1.3)).toBe(AttackId.Heavy);
  });

  test('直前と同じ攻撃は避ける。候補がそれしか無ければ 2 連続まで許し、3 連続は作らない', () => {
    const w = makeWorld({ random: () => 0 });
    const a = brain(w, 3);
    a.setLast(AttackId.Jab, 1);
    expect(a.trySelectAttack(0.8)).toBe(AttackId.Heavy); // Jab を除いた先頭
    a.setLast(AttackId.Heavy, 1);
    expect(a.trySelectAttack(1.3)).toBe(AttackId.Heavy); // 1.3m は Heavy だけ。2 連続目は許す
    a.setLast(AttackId.Heavy, 2);
    expect(a.trySelectAttack(1.3)).toBeNull(); // 3 連続は作らない
  });

  test('重み付きの抽選: 十分な試行で Jab（1.6）が Break（0.7）より多い', () => {
    let seed = 1;
    const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
    const w = makeWorld({ random: rnd });
    const a = brain(w, 3);
    const counts = [0, 0, 0, 0];
    for (let i = 0; i < 3000; i++) { const id = a.trySelectAttack(0.8); if (id !== null) counts[id]++; }
    expect(counts[AttackId.Jab]).toBeGreaterThan(counts[AttackId.Break] * 1.8);
    expect(counts[AttackId.Grab]).toBe(0);
  });
});

describe('予備動作（BeginAttackWindup / TickWindup）', () => {
  test('予備動作に入る: 秒数は 設定 × 役割（Striker 0.82）。進み 0。投げから続けるなら 0.12 秒', () => {
    const w = makeWorld();
    const a = brain(w, 3, EnemyRole.Striker), g = brain(w, 4, EnemyRole.Grappler);
    a.begin(AttackId.Jab);
    expect(a.phase).toBe(EnemyPhase.Windup);
    expect(a.run_.windup).toBeCloseTo(0.35 * 0.82, 6);
    expect(a.timerValue).toBeCloseTo(0.35 * 0.82, 6);
    expect(a.windupProgress).toBe(0);
    expect(a.currentAttack).toBe(AttackId.Jab);
    g.begin(AttackId.Heavy);
    expect(g.run_.windup).toBeCloseTo(0.75, 6);
    g.begin(AttackId.Grab, true);
    expect(g.run_.windup).toBe(0.12);
    expect(g.run_.fromHeldThrow).toBe(true);
  });

  test('狙い: 崩しは腹、Jab は JabFaceChance で顔寄り、Heavy は HeavyFaceChance。検証用の固定とこの一振りの指定が優先される', () => {
    const face = makeWorld({ random: () => 0.1 }), body = makeWorld({ random: () => 0.9 });
    const a = brain(face, 3), b = brain(body, 3);
    a.begin(AttackId.Jab); expect(a.zone).toBe(PunchZone.Face);
    b.begin(AttackId.Jab); expect(b.zone).toBe(PunchZone.Body);
    a.begin(AttackId.Heavy); expect(a.zone).toBe(PunchZone.Face);
    b.begin(AttackId.Heavy); expect(b.zone).toBe(PunchZone.Body);
    a.begin(AttackId.Break); expect(a.zone).toBe(PunchZone.Body);
    a.begin(AttackId.Grab); expect(a.zone).toBe(PunchZone.Face);
    a.forceZone = PunchZone.Body;
    a.begin(AttackId.Jab); expect(a.zone).toBe(PunchZone.Body);
    a.begin(AttackId.Jab, false, PunchZone.Face); expect(a.zone).toBe(PunchZone.Face);
  });

  test('同じ攻撃が続くと連続回数が増え、別の攻撃で 1 に戻る。向きはベルトの左右（彼女の側）へ揃う', () => {
    const w = makeWorld();
    const a = brain(w, 3);
    a.yaw = 0.4;
    a.begin(AttackId.Jab);
    expect((a as unknown as { repeatCount: number }).repeatCount).toBe(1);
    a.begin(AttackId.Jab);
    expect((a as unknown as { repeatCount: number }).repeatCount).toBe(2);
    a.begin(AttackId.Heavy);
    expect((a as unknown as { repeatCount: number }).repeatCount).toBe(1);
    expect(a.yaw).toBeCloseTo(-Math.PI / 2, 6); // 彼女は −X 側にいる → −X を向く
  });

  test('予備動作が進み、終わると Attack へ。進みは 0..1', () => {
    const w = makeWorld();
    const a = brain(w, 3);
    a.noFeint = true;
    a.begin(AttackId.Jab);
    a.tickW(0.1);
    expect(a.windupProgress).toBeCloseTo(0.1 / (0.35 * 0.82), 5);
    a.tickW(0.5);
    expect(a.phase).toBe(EnemyPhase.Attack);
    expect(a.windupProgress).toBe(1);
  });

  test('フェイント: 見せたあと振らずに引く（Chase へ、攻撃権を返し、次の予備動作は遅らせる）。1 接近に 1 度だけ。タッグ技は必ず振る', () => {
    const w = makeWorld({ random: () => 0 }); // 乱数 0 < FeintChance
    const a = brain(w, 3);
    w.group.forceAcquireAttackToken(a);
    a.begin(AttackId.Jab);
    a.tickW(1);
    expect(a.phase).toBe(EnemyPhase.Chase);
    expect(a.hasFeinted).toBe(true);
    expect(a.windupProgress).toBe(0);
    expect(a.readyAt).toBeCloseTo(0.45, 6);
    expect(a.hasAttackToken).toBe(false);
    a.begin(AttackId.Jab);
    a.tickW(1);
    expect(a.phase).toBe(EnemyPhase.Attack); // 2 度目は振る

    const t = brain(w, 4);
    t.setTagPending(true);
    t.begin(AttackId.Jab);
    t.setTagPending(true);
    t.tickW(1);
    expect(t.phase).toBe(EnemyPhase.Attack);
    const g = brain(w, -4);
    g.begin(AttackId.Grab);
    g.tickW(1);
    expect(g.phase).toBe(EnemyPhase.Attack); // 掴みはフェイントしない
  });

  test('羽交い締め中の彼女への攻撃は、構えを途中で引かない（フェイントしない）', () => {
    const w = makeWorld({ random: () => 0 });
    const g = new PlayerGrapple<Brain>(w.stats, { position: v3(0, 0, 0), yaw: 0, faceTowards() {} }, { AnkleStandoff: 0.85, AnkleLimitSeconds: 1.6, AnkleMashInputs: 8 });
    g.begin(brain(w, 6), GrappleKind.Back);
    (w.world as { grapple: unknown }).grapple = g;
    const a = brain(w, 3);
    a.begin(AttackId.Jab);
    a.tickW(1);
    expect(a.phase).toBe(EnemyPhase.Attack);
  });

  test('feintChance が 0（-nofeint）なら引かない', () => {
    const w = makeWorld({ random: () => 0 });
    const a = brain(w, 3);
    a.noFeint = true;
    expect(a.feintChance).toBe(0);
    a.begin(AttackId.Jab);
    a.tickW(1);
    expect(a.phase).toBe(EnemyPhase.Attack);
  });
});

describe('判定（Strike）', () => {
  function striking(w: ReturnType<typeof makeWorld>, id = AttackId.Jab) {
    const a = brain(w, 1.0);
    a.noFeint = true;
    a.begin(id);
    a.setPhase(EnemyPhase.Attack);
    return a;
  }

  test('届いて拳が狙いの座標に触れたら当たり: ダメージが入り、硬直（RecoverSeconds）へ。拳は 0.18 秒かけて引く', () => {
    const w = makeWorld();
    const a = striking(w);
    a.forceZone = PunchZone.Face;
    a.begin(AttackId.Jab);
    a.setPhase(EnemyPhase.Attack);
    const hp = w.stats.state.hp;
    a.doStrike(1.0);
    expect(w.stats.state.hp).toBeLessThan(hp);
    expect(w.stats.lastHitZone).toBe(PunchZone.Face);
    expect(a.phase).toBe(EnemyPhase.Recover);
    expect(a.timerValue).toBeCloseTo(a.settings.RecoverSeconds, 6);
    expect(a.visual).toBeCloseTo(0.18, 6);
    expect(a.isHolding).toBe(false);
  });

  test('間合いの外（run.range + StrikeTolerance）や、拳が狙いから遠いときは当たらない。それでも硬直には入る', () => {
    const far = makeWorld();
    const a = striking(far);
    const hp = far.stats.state.hp;
    a.doStrike(1.25 + 0.35 + 0.01);
    expect(far.stats.state.hp).toBe(hp);
    expect(a.phase).toBe(EnemyPhase.Recover);

    const miss = makeWorld({ fist: v3(0, 0, 2) });
    const b = striking(miss);
    const hp2 = miss.stats.state.hp;
    b.doStrike(1.0);
    expect(miss.stats.state.hp).toBe(hp2);
    expect(b.phase).toBe(EnemyPhase.Recover);
    // 拳の位置が無い（見た目の骨格が無い）ときも当たらない
    const none = makeWorld({ fist: null });
    const c = striking(none);
    const hp3 = none.stats.state.hp;
    c.doStrike(1.0);
    expect(none.stats.state.hp).toBe(hp3);
  });

  test('拳が狙いの近く（PunchHitRadius 0.3m）なら当たる。背中を向いていると当たらない', () => {
    const near = makeWorld({ fist: v3(0, 1.35 + 0.29, 0) });
    const a = striking(near);
    const hp = near.stats.state.hp;
    a.doStrike(1.0);
    expect(near.stats.state.hp).toBeLessThan(hp);
    const back = makeWorld();
    const b = striking(back);
    b.yaw = Math.PI / 2; // 彼女に背を向ける
    const hp2 = back.stats.state.hp;
    b.doStrike(1.0);
    expect(back.stats.state.hp).toBe(hp2);
  });

  test('倒れた彼女は殴らず、予備動作を取り消す（Chase）。死亡中は何も当てない', () => {
    const w = makeWorld();
    const a = striking(w);
    w.stats.forceDown({ seconds: 2, reason: 'test' });
    const hp = w.stats.state.hp;
    a.doStrike(1.0);
    expect(a.phase).toBe(EnemyPhase.Chase);
    expect(w.stats.state.hp).toBe(hp);
  });

  test('タッグ腹パン: 腹に当たると腹ダメージ（HeldBellyPunchDamage）が入り、拳を腹に押し込む。予約は使い切る', () => {
    const w = makeWorld({ fist: v3(0, 1.35, 0) });
    const a = brain(w, 1.0);
    a.begin(AttackId.Jab, false, PunchZone.Body);
    a.setTagPending(true, 0.5);
    a.setPhase(EnemyPhase.Attack);
    a.doStrike(1.0);
    expect(w.stats.lastHitWasHeldBelly).toBe(true); // 腹ダメージは拘束中にだけ溜まる（PlayerStats 側）
    expect(w.stats.lastHitWasTagPunch).toBe(true);
    expect(a.hold_.total).toBe(0.5);
    expect(a.hold_.seconds).toBe(0.5);
    expect((a as unknown as { tagPunchPending: boolean }).tagPunchPending).toBe(false);
    expect((a as unknown as { bellyPunchPendingHold: number }).bellyPunchPendingHold).toBe(0);
    expect(C.HeldBellyPunchDamage).toBeGreaterThan(0);
  });

  test('掴みが決まると、もがき終わるまで硬直を伸ばして掴み続ける。次の掴みは 7.2 秒あと。攻撃権を返す', () => {
    const w = makeWorld();
    const a = brain(w, -1.0);
    a.grabResult = true;
    w.group.forceAcquireAttackToken(a);
    a.begin(AttackId.Grab);
    a.setPhase(EnemyPhase.Attack);
    a.doStrike(0.8);
    expect(a.isHolding).toBe(true);
    expect(a.timerValue).toBeCloseTo(C.GrappleLimitSeconds + 0.2, 6);
    expect(a.grabReady).toBeCloseTo(7.2, 6);
    expect(a.hasAttackToken).toBe(false);
    expect(a.visual).toBe(0);
    // 掴めなければ通常の硬直
    const b = brain(w, -2.0);
    b.begin(AttackId.Grab);
    b.setPhase(EnemyPhase.Attack);
    b.doStrike(0.8);
    expect(b.isHolding).toBe(false);
    expect(b.timerValue).toBeCloseTo(b.settings.RecoverSeconds, 6);
  });

  test('掴みは正面を向いていないと決まらない（内積 0.7 未満）。届く距離は GrabContactRange（0.88m）', () => {
    const w = makeWorld();
    const a = brain(w, -1.0);
    a.grabResult = true;
    a.begin(AttackId.Grab);
    a.setPhase(EnemyPhase.Attack);
    a.yaw = -Math.PI / 2; // 彼女（+X 側）と逆を向く
    a.doStrike(0.8);
    expect(a.isHolding).toBe(false);
    const b = brain(w, -1.0);
    b.grabResult = true;
    b.begin(AttackId.Grab);
    b.setPhase(EnemyPhase.Attack);
    b.doStrike(0.89); // 届かない
    expect(b.isHolding).toBe(false);
  });

  test('道具役は手首ロックを使う（確率・強制）。付けられなければ通常の掴みへ', () => {
    const w = makeWorld();
    const attached: number[] = [];
    (w.world as { wristLock: unknown }).wristLock = { chance: 1, force: false, tryAttach: () => { attached.push(1); return true; } };
    const t = brain(w, -1.0, EnemyRole.Tools);
    t.begin(AttackId.Grab);
    t.setPhase(EnemyPhase.Attack);
    t.doStrike(0.8);
    expect(attached.length).toBe(1);
    expect(t.isHolding).toBe(true);
    // 付けられないとき: 通常の掴み（grabResult）へ
    (w.world as { wristLock: unknown }).wristLock = { chance: 1, tryAttach: () => false };
    const u = brain(w, -2.0, EnemyRole.Tools);
    u.grabResult = true;
    u.begin(AttackId.Grab);
    u.setPhase(EnemyPhase.Attack);
    u.doStrike(0.8);
    expect(u.isHolding).toBe(true);
  });
});

describe('投げ（HeldThrow）と踏み込み', () => {
  function heldBack(w: ReturnType<typeof makeWorld>) {
    const g = new PlayerGrapple<Brain>(w.stats, { position: v3(0, 0, 0), yaw: 0, faceTowards() {} }, { AnkleStandoff: 0.85, AnkleLimitSeconds: 1.6, AnkleMashInputs: 8 });
    const captor = brain(w, -0.6);
    g.begin(captor, GrappleKind.Back);
    (w.world as { grapple: unknown }).grapple = g;
    return { g, captor };
  }

  test('羽交い締め中の彼女を、正面の別の敵が引き込める（背中側の敵・拘束役本人・遠い敵は不可）', () => {
    const w = makeWorld();
    const { captor } = heldBack(w);
    const front = brain(w, 0.9); // 彼女は +X を向く → 正面は +X 側
    front.yaw = -Math.PI / 2;
    expect(front.tryStartHeldThrow()).toBe(true);
    expect(front.phase).toBe(EnemyPhase.Windup);
    expect(front.isPreparingHeldThrow).toBe(true);
    expect(front.hasAttackToken).toBe(true);
    expect(captor.tryStartHeldThrow()).toBe(false);
    const far = brain(w, 5);
    far.yaw = -Math.PI / 2;
    expect(far.tryStartHeldThrow()).toBe(false);
    const behind = brain(w, -2);
    expect(behind.tryStartHeldThrow()).toBe(false);
  });

  test('投げが届くと着地を知らせる（ダメージは与えない）。引き込みの間（0.30 秒）は pull が立つ', () => {
    const w = makeWorld();
    const { g } = heldBack(w);
    const landed: Brain[] = [];
    g.heldThrowLanded.on(b => landed.push(b));
    const front = brain(w, 0.9);
    front.yaw = -Math.PI / 2;
    front.tryStartHeldThrow();
    front.setPhase(EnemyPhase.Attack);
    const hp = w.stats.state.hp;
    front.doStrike(0.7);
    expect(landed).toEqual([front]);
    expect(w.stats.state.hp).toBe(hp);
    expect(front.heldThrowPull).toBeCloseTo(1, 6);
    w.advance(0.2);
    expect(front.heldThrowPull).toBeCloseTo(1 - 0.2 / 0.30, 5);
  });

  test('掴みの予備動作は、手を伸ばす段階で相手へ踏み込む（最大 0.52m）。手首の引き寄せは踏み込まない', () => {
    const w = makeWorld();
    const a = brain(w, -2.0); // 背後
    a.noFeint = true;
    a.begin(AttackId.Grab);
    const x0 = a.pos.x;
    for (let i = 0; i < 60 && a.phase === EnemyPhase.Windup; i++) a.tickW(DT);
    const moved = a.pos.x - x0;
    expect(moved).toBeGreaterThan(0.1);
    expect(moved).toBeLessThanOrEqual(0.52 + 1e-6);
    expect(a.grabAdvance).toBeCloseTo(moved, 6);

    const b = brain(w, -2.0);
    b.begin(AttackId.Grab);
    (b as unknown as { wristPullPending: boolean }).wristPullPending = true;
    const bx = b.pos.x;
    for (let i = 0; i < 60 && b.phase === EnemyPhase.Windup; i++) b.tickW(DT);
    expect(b.pos.x).toBe(bx);
  });
});

describe('押さえつけの回り込み（TryApproachForPin）', () => {
  function withGrapple(w: ReturnType<typeof makeWorld>) {
    const g = new PlayerGrapple<Brain>(w.stats, { position: v3(0, 0, 0), yaw: 0, faceTowards() {} }, { AnkleStandoff: 0.85, AnkleLimitSeconds: 1.6, AnkleMashInputs: 8 });
    (w.world as { grapple: unknown }).grapple = g;
    return g;
  }

  test('押さえつけの準備ができている敵は、彼女の正面 1.0m へ歩く。すでに正面なら抽選に任せる', () => {
    const w = makeWorld();
    withGrapple(w);
    const a = brain(w, -2.5); // 背後
    a.canPin = true;
    const x0 = a.pos.x;
    w.advance(10);
    // update から呼ぶと追跡・間隔補正が混ざるので、回り込みだけを直接呼ぶ
    const moved = (a as unknown as { tryApproachForPin(dt: number): boolean }).tryApproachForPin(DT);
    expect(moved).toBe(true);
    expect(a.pos.x).toBeGreaterThan(x0);
    const front = brain(w, 1.0);
    front.canPin = true;
    expect((front as unknown as { tryApproachForPin(dt: number): boolean }).tryApproachForPin(DT)).toBe(false);
  });

  test('押さえつけできない敵・拘束中・クールダウン中・死亡中は回り込まない。指示（queuePin）はクールダウンを無視する', () => {
    const w = makeWorld();
    const g = withGrapple(w);
    const a = brain(w, -2.5);
    const approach = () => (a as unknown as { tryApproachForPin(dt: number): boolean }).tryApproachForPin(DT);
    expect(approach()).toBe(false); // canPin でない
    a.canPin = true;
    (a as unknown as { lastPinAt: number }).lastPinAt = 0;
    w.setTime(1);
    expect(approach()).toBe(false); // PinCooldown 2.5 秒の間
    a.queuePin();
    expect(approach()).toBe(true);
    g.begin(brain(w, 8), GrappleKind.Back);
    expect(approach()).toBe(false);
  });
});
