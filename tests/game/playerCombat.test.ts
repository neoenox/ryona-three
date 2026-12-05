// PlayerCombat（攻撃の受付・先行入力・3 段コンボ・踏み込み・当たり）と PlayerMotor.lunge の移植のテスト。期待値は PlayerCombat.cs / PlayerMotor.cs の式・定数から出した。
import * as THREE from 'three';
import { describe, expect, test } from 'vitest';
import { AttackData, AttackLibrary, CombatState, GrappleKind, HitResult, StaggerTier } from '../../src/core';
import { LaunchOptions } from '../../src/game/launchOptions';
import { CombatAnimator, CombatEnemy, CombatInput, PlayerCombat } from '../../src/game/playerCombat';
import { GrappleBody, GrappleCaptor, PlayerGrapple } from '../../src/game/playerGrapple';
import { PlayerMotor } from '../../src/game/playerMotor';
import { PlayerStats } from '../../src/game/playerStats';
import { v3 } from '../../src/unity/math';

const DT = 1 / 60;

class Input implements CombatInput {
  light = false; heavy = false; brk = false; forceLeftPunch = false;
  lightPressed() { return this.light; }
  heavyPressed() { return this.heavy; }
  breakPressed() { return this.brk; }
  /** 1 フレームだけ押す。 */
  tap(kind: 'light' | 'heavy' | 'brk') { this[kind] = true; }
  clear() { this.light = this.heavy = this.brk = false; }
}

class Enemy implements CombatEnemy {
  isAlive = true;
  hits: AttackData[] = [];
  constructor(public position: THREE.Vector3) {}
  takeHit(_a: CombatState, attack: AttackData) { this.hits.push(attack); return new HitResult(attack.damage, StaggerTier.Small); }
}

class Anim implements CombatAnimator {
  ComboStep = -1;
  aims: number[] = [];
  cancelled = 0;
  stateTime = 0;
  rig = { Ready: true, LHand: { position: v3(0.5, 1.3, 0) }, RHand: { position: v3(0.5, 1.3, 0) } };
  cancelAim() { this.cancelled++; }
  aimAt(_p: THREE.Vector3, max: number) { this.aims.push(max); }
}

function setup(opts: { enemies?: Enemy[]; withMotor?: boolean } = {}) {
  const stats = new PlayerStats<never>(new LaunchOptions([]));
  const motor = opts.withMotor === false ? null : new PlayerMotor(stats);
  motor?.placeAt({ x: 0, y: 0, z: 0 });
  const input = new Input();
  const anim = new Anim();
  const body = { position: v3(0, 0, 0), forward: v3(1, 0, 0) };
  const enemies = opts.enemies ?? [new Enemy(v3(1.0, 0, 0))];
  const lines: string[] = [];
  const combat = new PlayerCombat({ stats, body, input, enemies: () => enemies, motor, anim, log: m => lines.push(m) });
  let now = 0;
  const step = (n = 1) => {
    for (let i = 0; i < n; i++) {
      now += DT;
      combat.update(DT, now);
      motor?.update(DT);
      input.clear();
    }
  };
  /** 弱を 1 回押して 1 フレーム進める。 */
  const press = (kind: 'light' | 'heavy' | 'brk' = 'light') => { input.tap(kind); step(); };
  return { stats, motor, input, anim, body, enemies, combat, step, press, lines, getNow: () => now };
}

describe('攻撃の開始', () => {
  test('弱を押すと攻撃が始まり、段数 0・コンボの受付期限が決まる。攻撃開始の通知が飛ぶ', () => {
    const h = setup();
    const started: string[] = [];
    h.combat.attackStarted.on(a => started.push(a.id));
    h.press('light');
    expect(h.combat.isAttacking).toBe(true);
    expect(h.combat.currentAttack!.id).toBe(AttackLibrary.light().id);
    expect(started).toEqual([AttackLibrary.light().id]);
    expect(h.combat.comboStep).toBe(0);
    expect(h.anim.ComboStep).toBe(0);
  });

  test('強・崩しも押せる（必ず 1 段目扱い）。入力が無ければ何も起きない', () => {
    const h = setup();
    h.step();
    expect(h.combat.isAttacking).toBe(false);
    h.press('heavy');
    expect(h.combat.currentAttack!.id).toBe(AttackLibrary.heavy().id);
    const b = setup();
    b.press('brk');
    expect(b.combat.currentAttack!.id).toBe(AttackLibrary.breakAttack().id);
    expect(b.combat.comboStep).toBe(0);
  });

  test('攻撃の出始めに、ベルトの向きを揃えて構え直す（オートエイムはベルトでは使わない）', () => {
    const h = setup();
    h.press('light');
    expect(h.anim.cancelled).toBe(1);
    expect(h.anim.aims.length).toBe(0);
    expect(h.combat.aimDistance).toBeCloseTo(1.0, 6);
    const b = setup();
    b.motor!.beltFacing = false;
    b.press('light');
    expect(b.anim.aims).toEqual([70]);
  });

  test('狙いの距離: 背中側の敵は狙わない。遠い敵（2.2m 超）は狙わない', () => {
    const behind = setup({ enemies: [new Enemy(v3(-1, 0, 0))] });
    behind.press('light');
    expect(behind.combat.aimDistance).toBe(0);
    const far = setup({ enemies: [new Enemy(v3(3, 0, 0))] });
    far.press('light');
    expect(far.combat.aimDistance).toBe(0);
    const near = setup({ enemies: [new Enemy(v3(2, 0, 0)), new Enemy(v3(1.2, 0, 0))] });
    near.press('light');
    expect(near.combat.aimDistance).toBeCloseTo(1.2, 6);
  });
});

describe('踏み込み（Lunge）', () => {
  test('相手までの距離から hitGap（0.90）を引いた分だけ、攻撃の上限まで踏み込む', () => {
    const h = setup({ enemies: [new Enemy(v3(1.2, 0, 0))] });
    h.press('light');
    h.step(Math.round((AttackLibrary.light().startupSeconds + AttackLibrary.light().activeSeconds) / DT) + 1);
    // 1.2 − 0.9 = 0.30（弱の上限 0.38 より小さい）
    expect(h.motor!.position.x).toBeCloseTo(0.30, 1);
    const far = setup({ enemies: [new Enemy(v3(2.0, 0, 0))] });
    far.press('light');
    far.step(Math.round((AttackLibrary.light().startupSeconds + AttackLibrary.light().activeSeconds) / DT) + 1);
    expect(far.motor!.position.x).toBeCloseTo(0.38, 1); // 上限
    const none = setup({ enemies: [] });
    none.press('light');
    none.step(Math.round((AttackLibrary.light().startupSeconds + AttackLibrary.light().activeSeconds) / DT) + 1);
    expect(none.motor!.position.x).toBeCloseTo(0.38, 1); // 相手がいなければ攻撃ごとの既定
  });

  test('踏み込みの足が戻るまで（lungeTravel）は次を受け付けない。戻ると受け付ける', () => {
    const h = setup();
    h.press('light');
    h.step(Math.round(AttackLibrary.light().totalSeconds / DT) + 1);
    expect(h.combat.isAttacking).toBe(false);
    // コンボの受付期限が切れるまで待つと、足の戻りを待つ
    h.step(Math.round(0.6 / DT));
    expect(h.motor!.lungeTravel).toBe(0);
    expect(h.combat.isRecovering).toBe(false);
    h.press('light');
    expect(h.combat.isAttacking).toBe(true);
  });

  test('モーターの lunge: 発生までに distance ぶん前へ出て（facingSign の向き）、終わると 0.22 秒で足が戻る。怯んだら止まる', () => {
    const stats = new PlayerStats<never>(new LaunchOptions([]));
    const m = new PlayerMotor(stats);
    m.placeAt({ x: 0, y: 0, z: 0 });
    m.facingSign = -1;
    m.lunge(0.4, 0.2, 'test');
    for (let i = 0; i < 12; i++) m.update(DT);
    expect(m.position.x).toBeCloseTo(-0.4, 6);
    expect(m.lungeTravel).toBeCloseTo(0.4, 6);
    m.update(0.11); // 戻しは distance/0.22 = 1.82 m/s
    expect(m.lungeTravel).toBeCloseTo(0.4 - (0.4 / 0.22) * 0.11, 3);
    m.update(0.2);
    expect(m.lungeTravel).toBe(0);
    // 距離 0・秒数が短すぎるときは何もしない
    m.lunge(0, 0.2);
    m.lunge(0.3, 0.005);
    m.update(DT);
    expect(m.lungeTravel).toBe(0);
    // 怯むと踏み込みは止まる
    stats.addStun(1);
    m.lunge(0.4, 0.2);
    m.update(DT);
    expect(m.position.x).toBeCloseTo(-0.4, 6);
  });

  test('掴まれると踏み込みの残りを切る', () => {
    const stats = new PlayerStats<GrappleCaptor>(new LaunchOptions([]));
    const m = new PlayerMotor(stats as unknown as PlayerStats);
    m.placeAt({ x: 0, y: 0, z: 0 });
    m.lunge(0.4, 0.2);
    m.update(DT);
    expect(m.lungeTravel).toBeGreaterThan(0);
    (stats as unknown as { grapple: unknown }).grapple = { isGrappled: true, captor: null };
    m.update(DT);
    expect(m.lungeTravel).toBe(0);
  });
});

describe('3 段コンボ（右 → 左 → 強）', () => {
  test('受付期限（攻撃秒 + 0.45）内に弱を押すと 右 → 左 → 強（Heavy）と進み、4 発目で 1 段目へ戻る', () => {
    const h = setup();
    const steps: number[] = [];
    const ids: string[] = [];
    h.combat.attackStarted.on(a => { steps.push(h.combat.comboStep); ids.push(a.id); });
    for (let i = 0; i < 4; i++) {
      h.input.tap('light');
      // 前の攻撃が終わるまで先行入力で待つ
      let guard = 0;
      while (!h.combat.isAttacking || steps.length <= i) {
        h.step();
        if (steps.length > i) break;
        if (++guard > 400) break;
        h.input.tap('light');
      }
      h.step(Math.round(0.05 / DT));
    }
    expect(steps.slice(0, 3)).toEqual([0, 1, 2]);
    expect(ids[2]).toBe(AttackLibrary.heavy().id); // 3 段目は強
  });

  test('時間が空くと 1 段目に戻る。検証用の forceLeftPunch は常に左（1 段目）', () => {
    const h = setup();
    h.press('light');
    expect(h.combat.comboStep).toBe(0);
    h.step(Math.round(2 / DT)); // 受付期限を過ぎる
    h.press('light');
    expect(h.combat.comboStep).toBe(0);
    const f = setup();
    f.input.forceLeftPunch = true;
    f.press('light');
    expect(f.combat.comboStep).toBe(1);
    expect(f.anim.ComboStep).toBe(1);
  });
});

describe('先行入力（バッファ）', () => {
  test('硬直中に押した攻撃を 1 つ覚え、空いた最初のフレームで撃つ。古いものは 0.15 秒で捨てる', () => {
    const h = setup();
    h.press('heavy');
    const first = h.combat.currentAttack!;
    // 先行入力は押してから 0.15 秒だけ覚える（攻撃の終わり際に押した分が、空いた最初のフレームで出る）
    h.step(Math.round((first.totalSeconds - 0.08) / DT));
    h.input.tap('brk');
    h.step();
    expect(h.combat.bufferedAttack!.id).toBe(AttackLibrary.breakAttack().id);
    const fired: string[] = [];
    h.combat.attackStarted.on(a => fired.push(a.id));
    h.step(Math.round(0.3 / DT));
    expect(fired[0]).toBe(AttackLibrary.breakAttack().id);

    const old = setup();
    old.press('heavy');
    old.step(2);
    old.input.tap('light');
    old.step();
    expect(old.combat.bufferedAttack).not.toBeNull();
    old.step(Math.round(0.2 / DT));
    expect(old.combat.bufferedAttack).toBeNull(); // 0.15 秒を過ぎて捨てた
  });

  test('先行入力の段数も一緒に使う（弱の左 / 強の漏れを防ぐ）', () => {
    const h = setup();
    h.press('light'); // 1 段目
    h.step(Math.round((AttackLibrary.light().totalSeconds - 0.08) / DT));
    h.input.tap('light'); // 硬直中 → 2 段目として覚える
    h.step();
    h.step(Math.round(0.3 / DT));
    expect(h.combat.comboStep).toBe(1);
  });
});

describe('当たり', () => {
  test('発生の瞬間に、拳の位置が敵の体（半径 0.36）と高さ（膝〜頭）に入っていれば 1 体だけ当たる', () => {
    const near = new Enemy(v3(0.7, 0, 0)), other = new Enemy(v3(0.8, 0, 0.1));
    const h = setup({ enemies: [near, other] });
    const results: HitResult[] = [];
    h.combat.hitLanded.on(r => results.push(r));
    h.press('light');
    h.step(Math.round(AttackLibrary.light().startupSeconds / DT) + 2);
    expect(results.length).toBe(1);
    expect(near.hits.length + other.hits.length).toBe(1);
    // 拳（0.5, 1.3, 0）に水平距離が近いほうだけ
    expect(near.hits.length).toBe(1);
  });

  test('高さが合わない（膝より下・頭より上）・遠い・倒れている敵には当たらない', () => {
    const h = setup({ enemies: [new Enemy(v3(0.5, 0, 0))] });
    expect(h.combat.inFistReach(v3(0.5, 0.2, 0), h.enemies[0])).toBe(false);
    expect(h.combat.inFistReach(v3(0.5, 1.7, 0), h.enemies[0])).toBe(false);
    expect(h.combat.inFistReach(v3(0.5, 1.3, 0), h.enemies[0])).toBe(true);
    expect(h.combat.inFistReach(v3(0.5 + 0.37, 1.3, 0), h.enemies[0])).toBe(false);
    expect(h.combat.inFistReach(v3(0.5 + 0.35, 1.3, 0), h.enemies[0])).toBe(true);
    const dead = new Enemy(v3(0.5, 0, 0));
    dead.isAlive = false;
    const g = setup({ enemies: [dead] });
    g.press('light');
    g.step(20);
    expect(dead.hits.length).toBe(0);
  });

  test('2 段目（左）は左手、それ以外は右手の位置で当たりを取る', () => {
    const h = setup();
    h.anim.rig.LHand.position.set(0.5, 1.3, 0);
    h.anim.rig.RHand.position.set(5, 1.3, 0);
    h.input.forceLeftPunch = true;
    h.press('light');
    expect(h.combat.fistPoint().x).toBe(0.5);
    const r = setup();
    r.anim.rig.LHand.position.set(5, 1.3, 0);
    r.anim.rig.RHand.position.set(0.5, 1.3, 0);
    r.press('light');
    expect(r.combat.fistPoint().x).toBe(0.5);
    const noRig = setup();
    noRig.anim.rig.Ready = false;
    expect(noRig.combat.fistPoint().distanceTo(v3(0, 0, 0))).toBe(0);
  });
});

describe('割り込み（怯み・拘束・ダウン・手首ロック）', () => {
  test('殴られてひるんだら振りを中断する（発生の時刻が来ても当たらない）', () => {
    const e = new Enemy(v3(0.7, 0, 0));
    const h = setup({ enemies: [e] });
    h.press('light');
    h.stats.addStun(0.5);
    h.step(20);
    expect(h.combat.isAttacking).toBe(false);
    expect(e.hits.length).toBe(0);
  });

  test('倒れている間・死亡中は何もできない（先行入力も捨てる）', () => {
    const h = setup();
    h.stats.forceDown({ seconds: 2, reason: 'test' });
    h.press('light');
    expect(h.combat.isAttacking).toBe(false);
    const d = setup();
    d.stats.state.applyHpDamage(1000);
    d.press('light');
    expect(d.combat.isAttacking).toBe(false);
  });

  test('掴まれると攻撃を打ち切る。解除の直後 0.12 秒は、もがきの連打を攻撃として拾わない', () => {
    const h = setup();
    const grapple = new PlayerGrapple<GrappleCaptor>(h.stats as unknown as PlayerStats<GrappleCaptor>,
      { position: v3(0, 0, 0), yaw: 0, faceTowards() {} } as GrappleBody, { AnkleStandoff: 0.85, AnkleLimitSeconds: 1.6, AnkleMashInputs: 8 });
    h.combat.grapple = grapple;
    h.press('light');
    expect(h.combat.isAttacking).toBe(true);
    const cap: GrappleCaptor = { isAlive: true, isActiveAndEnabled: true, position: v3(-1, 0, 0), forward: v3(1, 0, 0), forceStagger() {} };
    grapple.begin(cap, GrappleKind.Back);
    h.step();
    expect(h.combat.isAttacking).toBe(false);
    // 解除
    grapple.now = h.getNow();
    grapple.release();
    h.input.tap('light');
    h.step();
    expect(h.combat.isAttacking).toBe(false); // ロック中の押下は捨てる
    expect(h.combat.bufferedAttack).toBeNull();
    h.step(Math.round(0.2 / DT));
    h.press('light');
    expect(h.combat.isAttacking).toBe(true);
  });

  test('手首ロック中は攻撃ではなく輪を割る入力になる', () => {
    const stats = new PlayerStats<never>(new LaunchOptions([]));
    const input = new Input();
    let breaks = 0;
    const combat = new PlayerCombat({ stats, body: { position: v3(0, 0, 0), forward: v3(1, 0, 0) }, input, enemies: () => [],
      wristLock: { isLocked: true, breakInput: () => { breaks++; } } });
    input.tap('heavy');
    combat.update(DT, 1);
    expect(breaks).toBe(1);
    expect(combat.isAttacking).toBe(false);
  });
});
