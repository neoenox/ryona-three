// PlayerStats の移植のテスト。
// Unity の PlayMode/DownRuntimeTests.cs のうち、状態機械そのもの（ダウン・起き上がり・ゴッドモード・復帰・ひるみ）を、
// シーンも描画も無しで確かめる。残りは PlayerStats.cs のコードから期待値を出した。
import { describe, expect, test } from 'vitest';
import { AttackData, AttackKind, AttackLibrary, CombatConstants as C, CombatState, StaggerTier } from '../../src/core';
import { LaunchOptions } from '../../src/game/launchOptions';
import { Attacker, PlayerStats, PunchZone, Vec3 } from '../../src/game/playerStats';
import { near } from '../core/helpers';

type Brain = { name: string };
const captor: Brain = { name: 'captor' };
const other: Brain = { name: 'other' };

const none = new LaunchOptions([]);
const make = () => new PlayerStats<Brain>(none);

/** 正面（前方 +Z）にいる敵 / 背後にいる敵 */
const inFront = (brain?: Brain): Attacker<Brain> => ({ position: { x: 0, y: 0, z: 1 }, brain });
const behind = (brain?: Brain): Attacker<Brain> => ({ position: { x: 0, y: 0, z: -1 }, brain });

const hit = (s: PlayerStats<Brain>, a: Attacker<Brain> | null = inFront(), attack = AttackLibrary.light(), belly = 0) =>
  s.receiveHit(new CombatState(), attack, a, belly);

/** ダウンするまで軽い攻撃を当てる。当てた回数を返す。 */
function hitUntilDown(s: PlayerStats<Brain>, a = inFront()): number {
  let n = 0;
  while (n < 30 && !s.state.isDown) { hit(s, a); n++; s.update(1 / 60); }
  return n;
}

const run = (s: PlayerStats<Brain>, seconds: number, input = {}) => {
  for (let t = 0; t < seconds - 1e-9; t += 1 / 60) s.update(1 / 60, input);
};

describe('ダウン', () => {
  test('軽い攻撃を当て続けると 9 発でダウンする。正面からなら仰向け', () => {
    const s = make();
    expect(hitUntilDown(s)).toBe(9);
    expect(s.state.isDown).toBe(true);
    expect(s.downIsForward, '正面からの一撃で仰向けに倒れる').toBe(false);
    near(s.state.flinch, 0, 0.001, 'ダウンでひるみは 0 に戻る');
    near(s.downRemaining, C.DownDuration, 0.05); // 最後の一発のあとに 1 フレーム進めている
  });

  test('ダウンは後ろへ放物線で飛ぶ（攻撃者と反対へ 0.35m・0.16m）', () => {
    const s = make();
    const launches: [number, number, Vec3][] = [];
    s.onLaunch = (d, h, dir) => launches.push([d, h, dir]);
    hitUntilDown(s);
    expect(launches).toHaveLength(1);
    near(launches[0][0], C.DownLaunchDistance, 1e-9);
    near(launches[0][1], C.DownLaunchHeight, 1e-9);
    expect(launches[0][2], '攻撃者（前）の反対 = 後ろ').toEqual({ x: 0, y: 0, z: -1 });
  });

  test('ダウン中はひるみが溜まらない', () => {
    const s = make();
    hitUntilDown(s);
    for (let i = 0; i < 3; i++) { hit(s); s.update(1 / 60); }
    near(s.state.flinch, 0, 0.001, 'ダウン中にひるみが溜まっている（起き上がるそばから倒れ続ける）');
  });

  test('正面からの蓄積でも最後が背後からなら前へ崩れ、飛ばない', () => {
    const s = make();
    const launches: number[] = [];
    s.onLaunch = d => launches.push(d);
    for (let i = 0; i < 8; i++) hit(s, inFront());
    expect(s.isDown).toBe(false);
    hit(s, behind());
    expect(s.isDown).toBe(true);
    expect(s.downIsForward, '最後の一撃が背後なのに前へ崩れていない').toBe(true);
    expect(launches, '前へ崩れるときに飛ばしている').toEqual([]);
  });


  test('攻撃者が分からなければ後ろ向きへ（プレイヤーの後ろ）飛ぶ', () => {
    const s = make();
    let dir: Vec3 | null = null;
    s.onLaunch = (_d, _h, v) => { dir = v; };
    s.forceDown({ reason: 'x' });
    expect(dir).toEqual({ x: -0, y: -0, z: -1 });
    expect(s.downIsForward).toBe(false);
  });

  test('?downlaunch で飛距離の倍率を変えられる（撮り比べ用）', () => {
    const s = new PlayerStats<Brain>(LaunchOptions.fromArgs(['-downlaunch=0.5']));
    let d = 0;
    s.onLaunch = v => { d = v; };
    s.forceDown({ reason: 'x', attacker: inFront() });
    near(d, C.DownLaunchDistance * 0.5, 1e-9);
    expect(new PlayerStats<Brain>(LaunchOptions.fromArgs(['-downlaunch=-1'])).launchScale, '0 以下は無視').toBe(1);
  });

  test('死んでいるときは倒せない', () => {
    const s = make();
    s.state.applyHpDamage(1000);
    s.forceDown({ reason: 'x' });
    expect(s.isDown).toBe(false);
  });

  test('HP が尽きたら、立ったままでもダウン相当になる（もがいても起き上がらない）', () => {
    const s = make();
    s.state.applyHpDamage(1000);
    expect(s.isDead).toBe(true);
    s.update(1 / 60);
    expect(s.isDown, '死亡はダウン扱い').toBe(true);
    run(s, 2, { strugglePressed: true });
    expect(s.isDown, '死んでいる間は倒れたまま').toBe(true);
    expect(s.isGettingUp).toBe(false);
    s.restoreAll();
    expect(s.isDown, '復帰でダウンが解ける').toBe(false);
  });

  test('拘束されたまま HP が尽きてもダウン相当になる', () => {
    const s = make();
    s.grapple = { isGrappled: true, captor };
    hit(s, inFront(captor), new AttackData({ kind: AttackKind.Light, damage: 1000 }));
    expect(s.isDead).toBe(true);
    expect(s.isDown, '拘束中に死んだら倒れ扱い').toBe(true);
  });
});

describe('起き上がり', () => {
  test('もがく（または移動入力）と、ダウンが明けたあと 0.8 秒で起き上がる', () => {
    const s = make();
    hitUntilDown(s);
    run(s, C.DownDuration + 0.1); // ダウンが明ける（入力なし）
    expect(s.isDown, '入力しない間は倒れたまま').toBe(true);
    expect(s.downRemaining).toBe(0);

    s.update(1 / 60, { strugglePressed: true });
    expect(s.isGettingUp, 'もがいたら起き上がりが始まる').toBe(true);
    near(s.downRemaining, 0.8, 0.05);
    run(s, 0.9);
    expect(s.isDown).toBe(false);
    expect(s.isGettingUp).toBe(false);
  });

  test('ダウンが明ける前に入力しても、明けるまでは起き上がらない', () => {
    const s = make();
    hitUntilDown(s);
    s.update(1 / 60, { moveSqrMagnitude: 1 });
    expect(s.getUpRequested).toBe(true);
    expect(s.isGettingUp).toBe(false);
    run(s, C.DownDuration + 0.1, { moveSqrMagnitude: 1 });
    expect(s.isGettingUp || !s.isDown).toBe(true);
  });

  test('移動入力が小さいうちは起き上がろうとしない（0.04 以下）', () => {
    const s = make();
    hitUntilDown(s);
    run(s, C.DownDuration + 0.1, { moveSqrMagnitude: 0.04 });
    expect(s.getUpRequested).toBe(false);
  });

  test('馬乗り（GroundMount）されている間は起き上がれない', () => {
    const s = make();
    let blocked = true;
    s.groundMount = { get blocksGetUp() { return blocked; }, resetKnockdown() {} };
    hitUntilDown(s);
    run(s, C.DownDuration + 0.2, { strugglePressed: true });
    expect(s.getUpRequested).toBe(false);
    expect(s.isDown).toBe(true);
    blocked = false;
    run(s, 1.2, { strugglePressed: true });
    expect(s.isDown).toBe(false);
  });

  test('起き上がりの再生があるときは、再生側が beginGetUp を呼ぶまで始めない', () => {
    const s = make();
    s.hasGetUpAnimator = () => true;
    hitUntilDown(s);
    run(s, C.DownDuration + 0.1, { strugglePressed: true });
    expect(s.getUpRequested).toBe(true);
    expect(s.isGettingUp).toBe(false);
    s.beginGetUp(1.0);
    expect(s.isGettingUp).toBe(true);
    run(s, 1.1);
    expect(s.isDown).toBe(false);
  });

  test('一時停止中は入力を受け付けない', () => {
    const s = make();
    hitUntilDown(s);
    run(s, C.DownDuration + 0.1, { strugglePressed: true, paused: true });
    expect(s.getUpRequested).toBe(false);
  });

  test('起き上がった直後は 1 秒ひるみが溜まらない（無限ダウンの防止）', () => {
    const s = make();
    hitUntilDown(s);
    run(s, C.DownDuration + 0.1);
    s.update(1 / 60, { strugglePressed: true });
    run(s, 0.8);
    expect(s.isDown).toBe(false);

    hit(s);
    near(s.state.flinch, 0, 0.001, '猶予の間は溜まらない');
    run(s, C.DownImmunitySeconds + 0.05);
    hit(s);
    near(s.state.flinch, 12, 0.001, '猶予が過ぎたら溜まる');
  });

  test('引きずり起こしはその場でダウンを終え、1 秒の猶予が付く', () => {
    const s = make();
    hitUntilDown(s);
    s.endDownByHaul();
    expect(s.isDown).toBe(false);
    expect(s.downRemaining).toBe(0);
    hit(s);
    near(s.state.flinch, 0, 0.001);
    s.update(C.DownImmunitySeconds + 0.01);
    hit(s);
    near(s.state.flinch, 12, 0.001);
  });
});

describe('HP ゼロ・復帰・ゴッドモード', () => {
  const lethal = (kind = AttackKind.Light) => new AttackData({ kind, damage: C.MaxHp * 10 });

  test('致死ダメージで死に、復帰すると HP が戻って revived が発火する', () => {
    const s = make();
    let revived = 0;
    s.revived.on(() => revived++);
    hit(s, inFront(), lethal());
    expect(s.isDead).toBe(true);
    s.restoreAll();
    near(s.state.hp, s.state.maxHp, 1e-9);
    expect(s.isDead).toBe(false);
    expect(revived).toBe(1);
    s.restoreAll();
    expect(revived, '生きているときの復帰は発火しない').toBe(1);
  });

  test('ゴッドモード中は致死ダメージでも死なず、体力が自動回復する（40/秒）', () => {
    const s = make();
    s.setGodMode(true);
    hit(s, inFront(), lethal(AttackKind.Heavy));
    expect(s.isDead).toBe(false);
    expect(s.state.hp).toBeGreaterThanOrEqual(1);
    const before = s.state.hp;
    run(s, 0.25);
    expect(s.state.hp).toBeGreaterThan(before);
    near(s.state.hp - before, 40 * 0.25, 0.7);
    s.setGodMode(false);
    expect(s.godMode).toBe(false);
  });

  test('死んでいる間にゴッドモードを入れると、その場で復帰する', () => {
    const s = make();
    let revived = 0;
    s.revived.on(() => revived++);
    hit(s, inFront(), lethal());
    s.setGodMode(true);
    expect(s.isDead).toBe(false);
    expect(revived).toBe(1);
    near(s.state.hp, s.state.maxHp, 1e-9);
  });

  test('G キーで切り替わる（一時停止中は効かない）', () => {
    const s = make();
    s.update(1 / 60, { godPressed: true });
    expect(s.godMode).toBe(true);
    s.update(1 / 60, { godPressed: true, paused: true });
    expect(s.godMode, '一時停止中は切り替わらない').toBe(true);
    s.update(1 / 60, { godPressed: true });
    expect(s.godMode).toBe(false);
  });
});

describe('怯み（スタン）', () => {
  test('怯みの種類ごとに怯み時間が入る（軽 0.2 / 重 0.4）', () => {
    const s = make();
    const r = hit(s);
    expect(r.stagger).toBe(StaggerTier.Small);
    near(s.stunRemaining, 0.2, 1e-9);
    s.update(0.4); // 怯み直後の猶予（0.35 秒）を過ぎてから
    expect(s.isStunned).toBe(false);
    hit(s, inFront(), AttackLibrary.heavy());
    near(s.stunRemaining, 0.4, 1e-9);
  });

  test('怯み直後 0.35 秒は、次の怯みで怯み時間を上書きしない（ダメージは入る）', () => {
    const s = make();
    hit(s, inFront(), AttackLibrary.light());       // 0.2 秒
    s.update(0.05);
    const hpBefore = s.state.hp;
    hit(s, inFront(), AttackLibrary.heavy());       // 猶予内: 怯みは 0.4 にならない
    expect(s.stunRemaining).toBeLessThanOrEqual(0.2);
    expect(s.state.hp).toBeLessThan(hpBefore);
    s.update(C.HitStunGrace);
    hit(s, inFront(), AttackLibrary.heavy());       // 猶予が過ぎたら延びる
    near(s.stunRemaining, 0.4, 1e-9);
  });

  test('怯みは延長だけできる（短くはならない）', () => {
    const s = make();
    s.addStun(1);
    s.addStun(0.3);
    s.addStun(-1);
    near(s.stunRemaining, 1, 1e-9);
  });

  test('被弾と怯みの事象が発火する', () => {
    const s = make();
    const got: string[] = [];
    s.hitReceived.on(r => got.push(`hit:${r.damage}`));
    s.staggered.on(r => got.push(`stagger:${StaggerTier[r.stagger]}`));
    hit(s);
    expect(got).toEqual(['hit:8', 'stagger:Small']);
  });

  test('最後に殴った相手と場所を控える', () => {
    const s = make();
    const a = inFront(other);
    s.lastHitZone = PunchZone.Face;
    s.receiveHit(new CombatState(), AttackLibrary.light(), a, 0, true);
    expect(s.lastAttacker).toBe(a);
    expect(s.lastAttackerBrain).toBe(other);
    expect(s.lastHitZone).toBe(PunchZone.Face);
    expect(s.lastHitWasTagPunch).toBe(true);
    expect(s.lastHitWasHeldBelly).toBe(false);
    s.receiveHit(new CombatState(), AttackLibrary.light(), null, 5);
    expect(s.lastHitWasHeldBelly).toBe(true);
    expect(s.lastAttackerBrain, '攻撃者が無い被弾では控えを消さない').toBe(other);
  });

  test('部位を渡さない一撃（掴み・馬乗り・投げの保険）は、前の一撃の部位を残さない', () => {
    const s = make();
    s.lastHitZone = PunchZone.Face;
    s.receiveHit(new CombatState(), AttackLibrary.light(), inFront(other));
    expect(s.lastHitZone).toBe(PunchZone.Face);
    // 部位を書かない経路（PlayerGrapple / GroundMount / PinballDirector の保険）は、前の部位を引き継がない。
    s.receiveHit(new CombatState(), AttackLibrary.light(), null, 5);
    expect(s.lastHitZone).toBeNull();
    // 次の一撃が部位を書けば、また控えられる。
    s.lastHitZone = PunchZone.Body;
    s.receiveHit(new CombatState(), AttackLibrary.light(), inFront(other));
    expect(s.lastHitZone).toBe(PunchZone.Body);
  });
});

describe('掴まれている間', () => {
  const grappled = () => {
    const s = make();
    s.grapple = { isGrappled: true, captor };
    return s;
  };

  test('掴んでいる本人の一撃は等倍、それ以外は 0.5 倍', () => {
    const s = grappled();
    const a = hit(s, inFront(captor));
    near(a.damage, 8, 1e-9);
    const b = hit(s, inFront(other));
    near(b.damage, 8 * C.GrabbedDamageFromOthers, 1e-9);
    const c = hit(s, null);
    near(c.damage, 4, 1e-9);
    near(s.state.hp, 100 - 8 - 4 - 4, 1e-9);
  });

  test('掴まれていなければ誰の一撃も等倍', () => {
    const s = make();
    s.grapple = { isGrappled: false, captor };
    near(hit(s, inFront(other)).damage, 8, 1e-9);
  });

  test('掴まれている間は、ひるみが上限に達しても倒れない（溜まったまま）', () => {
    const s = grappled();
    s.state.addFlinch(C.MaxFlinch - 1);
    hit(s, inFront(captor));
    expect(s.isDown).toBe(false);
    near(s.state.flinch, C.MaxFlinch, 1e-9);
  });

  test('拘束中の腹パンは腹ダメージが溜まる（ダメージが 0 なら溜まらない）', () => {
    const s = grappled();
    hit(s, inFront(captor), AttackLibrary.light(), 10);
    near(s.heldBellyDamage, 10, 1e-9);
    hit(s, inFront(captor), new AttackData({ damage: 0 }), 10);
    near(s.heldBellyDamage, 10, 1e-9);
    for (let i = 0; i < 20; i++) hit(s, inFront(captor), AttackLibrary.light(), 10);
    near(s.heldBellyDamage, C.MaxHeldBellyDamage, 1e-9);
    expect(s.hasHeldBellyDown).toBe(true);
  });

  test('掴まれていないときの腹ダメージは溜めない', () => {
    const s = make();
    hit(s, inFront(), AttackLibrary.light(), 10);
    expect(s.heldBellyDamage).toBe(0);
  });

  test('腹ダメージが満ちたら、拘束が解けたあとにだけ前へ崩れてダウンする', () => {
    const s = grappled();
    // 20 発打っても HP が尽きないよう、ダメージの小さい腹パン（4 前後）にする
    const punch = new AttackData({ kind: AttackKind.Light, damage: 1 });
    for (let i = 0; i < 20; i++) hit(s, inFront(captor), punch, 10);
    expect(s.hasHeldBellyDown).toBe(true);
    expect(s.isDead).toBe(false);

    s.resolveHeldBellyDown();
    expect(s.isDown, '掴まれている間は倒さない').toBe(false);

    s.grapple = { isGrappled: false, captor: null };
    s.resolveHeldBellyDown();
    expect(s.isDown).toBe(true);
    expect(s.downIsForward, '腹ダウンは前へ崩れる').toBe(true);
    expect(s.heldBellyDamage).toBe(0);
    near(s.downRemaining, C.DownDuration, 1e-9);
  });

  test('腹ダメージが満ちていなければ何もしない・復帰で消える', () => {
    const s = grappled();
    hit(s, inFront(captor), AttackLibrary.light(), 10);
    s.grapple = null;
    s.resolveHeldBellyDown();
    expect(s.isDown).toBe(false);
    s.restoreAll();
    expect(s.heldBellyDamage).toBe(0);
    hit(s, null);
    s.clearHeldBellyDamage();
    expect(s.heldBellyDamage).toBe(0);
  });
});

describe('ログ', () => {
  test('?statlog のときだけ 1 秒ごとに [Stat] を出す', () => {
    const lines: string[] = [];
    const s = new PlayerStats<Brain>(LaunchOptions.fromArgs(['-statlog']));
    s.log = m => lines.push(m);
    run(s, 2.5);
    const stats = lines.filter(l => l.startsWith('[Stat]'));
    expect(stats.length).toBeGreaterThanOrEqual(2);
    expect(stats[0]).toMatch(/hp=100 flinch=0 stun=0\.00 arms=0 legs=0 down=0/);

    const quiet: string[] = [];
    const q = make();
    q.log = m => quiet.push(m);
    run(q, 2.5);
    expect(quiet).toEqual([]);
  });

  test('ダウンの理由と状態が [Down] に出る', () => {
    const lines: string[] = [];
    const s = make();
    s.log = m => lines.push(m);
    hitUntilDown(s);
    expect(lines.some(l => /^\[Down\] flinch 2\.00s flinch=0 hp=\d+ forward=0 immune=1\.0s$/.test(l))).toBe(true);
  });
});
