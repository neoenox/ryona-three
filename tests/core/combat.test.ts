// DamageResolverTests.cs / FlinchTests.cs の移植。仕様書 SPEC.md §4 の挙動を固定する。
import { describe, expect, test } from 'vitest';
import {
  AttackData, AttackKind, AttackLibrary, BodyPart, CombatConstants, CombatState, DamageResolver,
  GrappleKind, GrappleResistance, ResistanceMath, StaggerTier,
} from '../../src/core';
import { near } from './helpers';

const newCombatant = () => new CombatState();

describe('DamageResolverTests', () => {
  test('無傷の弱攻撃は基礎ダメージを与える', () => {
    const attacker = newCombatant();
    const defender = newCombatant();
    const result = DamageResolver.resolve(attacker, AttackLibrary.light(), defender);
    near(result.damage, 8, 0.001);
    near(defender.hp, 92, 0.001);
    expect(result.stagger).toBe(StaggerTier.Small);
  });

  test('腕が限界まで傷むと与ダメージが七五パーセントになる', () => {
    const attacker = newCombatant();
    attacker.body.apply(BodyPart.Arms, 100);
    const result = DamageResolver.resolve(attacker, AttackLibrary.light(), newCombatant());
    near(result.damage, 6, 0.001);
  });

  test('脚が限界まで傷むと移動速度が七十パーセントになる', () => {
    const c = newCombatant();
    c.body.apply(BodyPart.Legs, 100);
    near(c.moveSpeedMultiplier, 0.70, 0.001);
  });

  test('部位ダメージは百で頭打ちになる', () => {
    const c = newCombatant();
    c.body.apply(BodyPart.Legs, 60);
    c.body.apply(BodyPart.Legs, 60);
    near(c.body.get(BodyPart.Legs), 100, 0.001);
  });

  test('怯み時間は仕様どおり', () => {
    near(CombatConstants.stunSeconds(StaggerTier.Small), 0.20, 0.001);
    near(CombatConstants.stunSeconds(StaggerTier.Medium), 0.40, 0.001);
    near(CombatConstants.stunSeconds(StaggerTier.Large), 0.80, 0.001);
  });

  test('個体ごとの最大HPを変えられる', () => {
    const c = newCombatant();
    near(c.hp, CombatConstants.MaxHp, 0.001);

    c.setMaxHp(48);
    near(c.hp, 48, 0.001);
    near(c.maxHp, 48, 0.001);

    // 超過ダメージは 0 で止まる
    c.applyHpDamage(100);
    near(c.hp, 0, 0.001);

    // 復帰は個体の最大 HP に戻す（100 に戻らない）
    c.restoreAll();
    near(c.hp, 48, 0.001);
  });

  test('ダメージ倍率を掛けられる', () => {
    const attacker = newCombatant();
    const full = newCombatant();
    const damped = newCombatant();
    const attack = AttackLibrary.light();
    const startHp = damped.hp;

    const a = DamageResolver.resolve(attacker, attack, full);
    const b = DamageResolver.resolve(attacker, attack, damped, 0.5);

    near(b.damage, a.damage * 0.5, 0.001);
    near(damped.hp, startHp - b.damage, 0.001);
  });
});

describe('GrappleResistanceTests', () => {
  test('背面の掴みは十回でもがけば振りほどける', () => {
    const r = new GrappleResistance(GrappleKind.Back, ResistanceMath.requiredInputs(GrappleKind.Back));
    let escaped = false;
    for (let i = 0; i < 9; i++) escaped = r.registerInput();
    expect(escaped).toBe(false);

    escaped = r.registerInput();
    expect(escaped).toBe(true);
    expect(r.isEscaped).toBe(true);
  });

  test('腕が傷むと振りほどくのに多く入力が要る', () => {
    const healthy = ResistanceMath.requiredInputs(GrappleKind.Back, 1, 0);
    const injured = ResistanceMath.requiredInputs(GrappleKind.Back, 1, 100);
    near(healthy, 10, 0.001);
    near(injured, 12.5, 0.001);
    expect(injured).toBeGreaterThan(healthy);
  });

  test('抵抗強化スキルで必要入力が二割減る', () => {
    near(ResistanceMath.requiredInputs(GrappleKind.Back, 1, 0), 10, 0.001);
    near(ResistanceMath.requiredInputs(GrappleKind.Back, 0.8, 0), 8, 0.001);
  });

  test('押さえつけは最も重い', () => {
    expect(ResistanceMath.requiredInputs(GrappleKind.Pin))
      .toBeGreaterThan(ResistanceMath.requiredInputs(GrappleKind.Back));
  });
});

describe('FlinchTests', () => {
  test('攻撃のひるみ値は種類ごとに決まっている', () => {
    near(AttackLibrary.light().flinchValue, 12, 0.001);
    near(AttackLibrary.heavy().flinchValue, 26, 0.001);
    near(AttackLibrary.breakAttack().flinchValue, 34, 0.001);
    near(AttackLibrary.grappleAttack().flinchValue, 6, 0.001);
  });

  test('その場で組んだ攻撃も種類からひるみ値が出る', () => {
    // 押さえつけの膝のように AttackData を直に組む経路でも 0 にならない
    const knee = new AttackData({ id: 'pin_knee', kind: AttackKind.Light });
    near(knee.flinchValue, 12, 0.001);

    // 明示すればそちらが優先される
    knee.flinch = 8;
    near(knee.flinchValue, 8, 0.001);
  });

  test('軽い攻撃は九発でダウンする', () => {
    const defender = newCombatant();
    const attack = AttackLibrary.light();
    let hits = 0;
    while (hits < 20 && !defender.addFlinch(attack.flinchValue)) hits++;

    // 100 / 12 = 8.33 → 9 発目で閾値に届く
    expect(hits, '8 発目までは倒れない').toBe(8);
    near(defender.flinch, CombatConstants.MaxFlinch, 0.001);
  });

  test('重い攻撃は四発でダウンする', () => {
    const defender = newCombatant();
    const attack = AttackLibrary.heavy();
    let hits = 0;
    while (hits < 20 && !defender.addFlinch(attack.flinchValue)) hits++;
    expect(hits, '4 発目で倒れる').toBe(3);
  });

  test('ひるみは最後の被弾からしばらく減らない', () => {
    const c = newCombatant();
    c.addFlinch(50);

    // 待ち時間（1.5 秒）の間は減らない
    c.tick(CombatConstants.FlinchDecayDelay - 0.1);
    near(c.flinch, 50, 0.001);

    // 過ぎたら 10/秒で抜ける
    c.tick(1);
    near(c.flinch, 50 - CombatConstants.FlinchDecayPerSecond, 0.01);
  });

  test('殴られている間はひるみが減らない', () => {
    const c = newCombatant();
    // 0.5 秒おきに 5 発（毎回待ち時間をリセット）→ 合計 60
    for (let i = 0; i < 5; i++) {
      c.addFlinch(12);
      c.tick(0.5);
    }
    near(c.flinch, 60, 0.001, '殴られ続けている間は抜けない');
  });

  test('ダウンでひるみはゼロに戻る', () => {
    const c = newCombatant();
    c.addFlinch(CombatConstants.MaxFlinch);
    c.resetFlinch();
    near(c.flinch, 0, 0.001);
  });

  test('ダウン時間は倒れと起き上がりの合計と揃っている', () => {
    // 倒れ 1.2 秒 + 起き上がり 0.8 秒 = 2.0 秒
    near(CombatConstants.DownDuration, CombatConstants.stunSeconds(StaggerTier.GuardBreak) + 0.80, 0.001);
  });
});
