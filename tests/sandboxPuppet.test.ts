// サンドボックス（?sandbox）の操り手が、指定した状態にアニメータを留められるか。
// 以前は内部の _state を書き換えるだけで、Walk / Attack / Grabbed は次のフレームで Idle に戻っていた。
import { describe, expect, test } from 'vitest';
import { AttackKind, GrappleKind } from '../src/core';
import { LaunchOptions } from '../src/game/launchOptions';
import { PlayerStats } from '../src/game/playerStats';
import { AnimState, CharacterAnimator } from '../src/rig/characterAnimator';
import { ATTACK_KICK, ATTACK_PUNCH, SandboxPuppet } from '../src/sandboxPuppet';
import { UTransform } from '../src/unity/transform';
import { buildSkeleton } from './rig/skeleton';

const DT = 1 / 60;

function setup() {
  const sk = buildSkeleton();
  const model = UTransform.of(sk.root);
  const anim = new CharacterAnimator({ rig: sk.rig, model });
  const puppet = new SandboxPuppet(anim, model, new PlayerStats(new LaunchOptions([])));
  return { anim, puppet, time: 0 };
}

/** seconds 秒進めて、各状態にいたフレームの割合を返す。 */
function run(h: ReturnType<typeof setup>, seconds: number): Map<AnimState, number> {
  const counts = new Map<AnimState, number>();
  const frames = Math.round(seconds / DT);
  for (let i = 0; i < frames; i++) {
    h.time += DT;
    h.puppet.tick(DT);
    h.anim.lateUpdate({ time: h.time, deltaTime: DT });
    counts.set(h.anim.current, (counts.get(h.anim.current) ?? 0) + 1);
  }
  for (const [k, v] of counts) counts.set(k, v / frames);
  return counts;
}

describe('SandboxPuppet: 指定の状態に留める', () => {
  test.each([
    ['Walk', AnimState.Walk, 0.95],
    ['Grabbed', AnimState.Grabbed, 0.99],
    ['Down', AnimState.Down, 0.99],
  ])('%s はほぼずっとその状態にいる', (_name, state, ratio) => {
    const h = setup();
    h.puppet.set(state);
    const share = run(h, 3).get(state) ?? 0;
    expect(share).toBeGreaterThanOrEqual(ratio);
  });

  test('Attack は振り終えるたびに振り直す（構えに戻るのは間だけ）', () => {
    const h = setup();
    h.puppet.set(AnimState.Attack);
    const share = run(h, 4);
    expect(share.get(AnimState.Attack) ?? 0).toBeGreaterThan(0.3);
    expect((share.get(AnimState.Attack) ?? 0) + (share.get(AnimState.Idle) ?? 0)).toBeGreaterThan(0.99);
  });

  test('攻撃の種類（J パンチ / K キック）が本物の攻撃データとしてアニメータへ渡る', () => {
    const h = setup();
    h.puppet.attackKind = ATTACK_KICK;
    h.puppet.set(AnimState.Attack);
    expect(h.puppet.combat.currentAttack?.kind).toBe(AttackKind.Kick);
    h.puppet.attackKind = ATTACK_PUNCH;
    h.puppet.restart();
    expect(h.puppet.combat.currentAttack?.kind).toBe(AttackKind.Light);
  });

  test('Stagger は怯みが解けるたびに次の被弾を受ける', () => {
    const h = setup();
    h.puppet.set(AnimState.Stagger);
    const share = run(h, 4);
    // 2 秒間隔で hit() が入り、その都度 stunSeconds だけ怯む（4 秒で 2 回）。
    expect(share.get(AnimState.Stagger) ?? 0).toBeGreaterThan(0);
    expect(share.get(AnimState.Down) ?? 0).toBe(0); // 怯みの蓄積で倒れない
  });

  test('GetUp は 倒れる → 起き上がる → 構え を繰り返す', () => {
    const h = setup();
    h.puppet.set(AnimState.GetUp);
    const share = run(h, 8);
    expect(share.get(AnimState.Down) ?? 0).toBeGreaterThan(0.1);
    expect(share.get(AnimState.GetUp) ?? 0).toBeGreaterThan(0.05);
    expect(share.get(AnimState.Idle) ?? 0).toBeGreaterThan(0.05);
  });

  test('掴みの種類を替えると、拘束の種類がアニメータへ渡る', () => {
    const h = setup();
    h.puppet.grabKind = GrappleKind.BearHug;
    h.puppet.set(AnimState.Grabbed);
    run(h, 0.5);
    expect(h.anim.current).toBe(AnimState.Grabbed);
    expect(h.puppet.grapple.kind).toBe(GrappleKind.BearHug);
  });

  test('状態を切り替えると前の状態の名残（ダウン・掴み・攻撃）が残らない', () => {
    const h = setup();
    h.puppet.set(AnimState.Grabbed);
    run(h, 0.5);
    h.puppet.set(AnimState.Down);
    run(h, 0.5);
    h.puppet.set(AnimState.Walk);
    const share = run(h, 2);
    expect(h.puppet.grapple.isGrappled).toBe(false);
    expect(h.puppet.stats.isDown).toBe(false);
    // 倒れた姿から歩きへ戻る間（起き上がり）は除き、ほぼ歩いている
    expect(share.get(AnimState.Walk) ?? 0).toBeGreaterThan(0.5);
  });

  test('Guard は移植側に入口が無いので「未対応」と分かる', () => {
    const h = setup();
    h.puppet.set(AnimState.Guard);
    expect(h.puppet.unsupported).toBe(true);
  });
});

