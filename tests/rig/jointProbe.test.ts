// JointRomProbe / BodyOverlapProbe の移植のテスト。数式の単体と、移植した姿勢が人体の可動域に収まっているか（診断として使う）。
import * as THREE from 'three';
import { describe, expect, test } from 'vitest';
import { AttackLibrary, GrappleKind } from '../../src/core';
import { JointRomVerdict } from '../../src/core/jointRom';
import { LaunchOptions } from '../../src/game/launchOptions';
import { PlayerStats } from '../../src/game/playerStats';
import { AnimState, CharacterAnimator, GrappleView } from '../../src/rig/characterAnimator';
import {
  bendAngles, buildCapsules, buildJointSkeleton, estimateHeight, measureJoints, measureViolations, planarAngle, twistDegrees, wrapDegrees,
} from '../../src/rig/jointProbe';
import { Vec, angleAxis, v3 } from '../../src/unity/math';
import { UTransform } from '../../src/unity/transform';
import { buildSkeleton } from './skeleton';

const DT = 1 / 60;

function run(grapple: GrappleView | null, seconds: number, hook?: (a: CharacterAnimator) => void) {
  const sk = buildSkeleton();
  const stats = new PlayerStats(new LaunchOptions([]));
  const anim = new CharacterAnimator({ rig: sk.rig, model: UTransform.of(sk.root), stats, grapple });
  hook?.(anim);
  let t = 0;
  for (; t < seconds; t += DT) { stats.update(DT); anim.lateUpdate({ time: t, deltaTime: DT }); }
  return { sk, anim };
}

const view = (kind: GrappleKind): GrappleView => ({
  isGrappled: true, isHandingOff: false, kind, pushPulse: 0, wallPinWeight: 0, isWallTransition: false,
  wallSplitWeight: 0, wallGangWeight: 0, captor: null,
});

describe('数式の部品', () => {
  test('bendAngles: 右軸まわりの 30° は前後 30°、上軸まわりの 40° はひねり 40°、前軸まわりは左右（符号は右が正）', () => {
    const p = bendAngles(angleAxis(30, Vec.right()));
    expect(p.x).toBeCloseTo(30, 4);
    expect(Math.abs(p.y) + Math.abs(p.z)).toBeLessThan(1e-3);
    const y = bendAngles(angleAxis(40, Vec.up()));
    expect(y.y).toBeCloseTo(40, 4);
    expect(Math.abs(y.x) + Math.abs(y.z)).toBeLessThan(1e-3);
    const r = bendAngles(angleAxis(20, Vec.forward()));
    expect(r.z).toBeCloseTo(-20, 4);
  });

  test('深い前屈（100°）にひねり（30°）を足しても、左右が 180° に化けない', () => {
    const q = angleAxis(30, Vec.up()).multiply(angleAxis(100, Vec.right()));
    const a = bendAngles(q);
    expect(Math.abs(a.z)).toBeLessThan(30);
    expect(Math.abs(a.x)).toBeGreaterThan(80);
  });

  test('twistDegrees / wrapDegrees / planarAngle', () => {
    expect(twistDegrees(angleAxis(50, Vec.up()), Vec.up())).toBeCloseTo(50, 4);
    expect(twistDegrees(new THREE.Quaternion(), Vec.up())).toBe(0);
    expect(wrapDegrees(190)).toBeCloseTo(-170, 6);
    expect(wrapDegrees(-190)).toBeCloseTo(170, 6);
    expect(wrapDegrees(720)).toBeCloseTo(0, 6);
    expect(planarAngle(Vec.forward(), Vec.up(), Vec.right())!).toBeCloseTo(-90, 4); // 右軸まわり: 前 → 上
    expect(planarAngle(Vec.up(), Vec.up(), Vec.up())).toBeNull(); // 軸と平行で潰れる
  });
});

describe('骨格を測る', () => {
  test('骨がそろっていれば骨の組を作れる。蝶番軸も求まる', () => {
    const s = buildJointSkeleton(buildSkeleton().rig)!;
    expect(s).not.toBeNull();
    expect(s.hasRestRotations).toBe(true);
    expect(s.hasHinges).toBe(true);
    expect(s.kneeHingeLocalL.length()).toBeCloseTo(1, 5);
  });

  test('立ち（構え）の姿勢は、すべての関節が可動域に収まる', () => {
    const { sk } = run(null, 0.6);
    const bad = measureJoints(buildJointSkeleton(sk.rig)!).filter(r => r.verdict !== JointRomVerdict.Within);
    expect(bad.map(r => `${r.joint}/${r.side}=${r.degrees.toFixed(0)}`)).toEqual([]);
  });

  test('拘束の姿勢（羽交い締め・押さえつけ・ベアハッグ）で、肘と膝が逆方向に曲がらない', () => {
    for (const kind of [GrappleKind.Back, GrappleKind.Pin, GrappleKind.BearHug]) {
      const { sk, anim } = run(view(kind), 1.0);
      expect(anim.current).toBe(AnimState.Grabbed);
      const reverse = measureJoints(buildJointSkeleton(sk.rig)!).filter(r => r.verdict === JointRomVerdict.ReverseBend);
      expect(reverse.map(r => `${GrappleKind[kind]}:${r.joint}/${r.side}=${r.degrees.toFixed(0)}`)).toEqual([]);
    }
  });

  test('腹パンで折れた瞬間も、肘と膝は逆方向に曲がらない', () => {
    const { sk } = run(view(GrappleKind.Back), 1.2, a => a.playHeldBellyPunch(1.0, 0.5, 1.2, 0.3));
    const reverse = measureJoints(buildJointSkeleton(sk.rig)!).filter(r => r.verdict === JointRomVerdict.ReverseBend);
    expect(reverse.length).toBe(0);
  });
});

describe('体の重なり', () => {
  test('部位カプセルは 10 本。身長の推定は 1.2〜2.3m に収まる', () => {
    const s = buildJointSkeleton(buildSkeleton().rig)!;
    expect(buildCapsules(s).length).toBe(10);
    const h = estimateHeight(s);
    expect(h).toBeGreaterThanOrEqual(1.2);
    expect(h).toBeLessThanOrEqual(2.3);
  });

  test('同じ場所に 2 体いると重なりが出る。2m 離せば出ない', () => {
    const s = buildJointSkeleton(buildSkeleton().rig)!;
    const a = buildCapsules(s);
    expect(measureViolations('A', a, 'B', a).length).toBeGreaterThan(0);
    const far = a.map(c => ({ ...c, start: { ...c.start, x: c.start.x + 2 }, end: { ...c.end, x: c.end.x + 2 } }));
    expect(measureViolations('A', a, 'B', far).length).toBe(0);
  });
});

describe('移植した姿勢の一巡: 人体の可動域に収まる', () => {
  const cases: [string, (a: CharacterAnimator, combat: { isAttacking: boolean; currentAttack?: unknown }, g: Record<string, unknown>) => void, number][] = [
    ['弱攻撃', (_a, c) => { c.isAttacking = true; c.currentAttack = AttackLibrary.light(); }, 0.12],
    ['強攻撃', (_a, c) => { c.isAttacking = true; c.currentAttack = AttackLibrary.heavy(); }, 0.2],
    ['羽交い締め + 腹パン', (a, _c, g) => { g.isGrappled = true; g.kind = GrappleKind.Back; a.playHeldBellyPunch(0.8, 0.5, 1.2, 0.3); }, 0.7],
    ['羽交い締め + 最終打（グロッキー）', (a, _c, g) => { g.isGrappled = true; g.kind = GrappleKind.Back; a.playHeldBellyPunch(0.8, 0.5, 1.2, 0.3, true); }, 1.4],
    ['押さえつけ + 膝', (_a, _c, g) => { g.isGrappled = true; g.kind = GrappleKind.Pin; g.kneePulse = 1; }, 0.7],
    ['ベアハッグ（抱え上げ・締め付け）', (_a, _c, g) => { g.isGrappled = true; g.kind = GrappleKind.BearHug; g.liftPulse = 1; g.squeezePulse = 1; }, 1.2],
    ['足取り', (_a, _c, g) => { g.isGrappled = true; g.kind = GrappleKind.AnkleGrab; }, 1.2],
  ];
  for (const [name, setup, secs] of cases) {
    test(`${name}: すべての関節が可動域内`, () => {
      const sk = buildSkeleton();
      const stats = new PlayerStats(new LaunchOptions([]));
      const combat = { isAttacking: false } as { isAttacking: boolean; currentAttack?: unknown };
      const g = { isGrappled: false, isHandingOff: false, kind: 0, pushPulse: 0, wallPinWeight: 0, isWallTransition: false, wallSplitWeight: 0, wallGangWeight: 0, captor: null } as Record<string, unknown>;
      const anim = new CharacterAnimator({ rig: sk.rig, model: UTransform.of(sk.root), stats, combat: combat as never, grapple: g as never });
      setup(anim, combat, g);
      for (let t = 0; t < secs; t += DT) { stats.update(DT); anim.lateUpdate({ time: t, deltaTime: DT }); }
      const bad = measureJoints(buildJointSkeleton(sk.rig)!).filter(r => r.verdict !== JointRomVerdict.Within);
      expect(bad.map(r => `${r.joint}/${r.side}=${r.degrees.toFixed(0)}`)).toEqual([]);
    });
  }
});
