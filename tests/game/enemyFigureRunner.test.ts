// EnemyFigureRunner（EnemyBrain → 各姿勢関数の結線）のテスト。
import * as THREE from 'three';
import { describe, expect, test } from 'vitest';
import { AttackId, EnemyBrain, EnemyPhase, PunchZone } from '../../src/game/enemyBrain';
import { EnemyGroup } from '../../src/game/enemyGroup';
import { LaunchOptions } from '../../src/game/launchOptions';
import { EnemyFigureRunner } from '../../src/game/enemyFigureRunner';
import { buildEnemyFigure } from '../../src/rig/enemyFigure';
import { PlayerStats } from '../../src/game/playerStats';
import { RyonaConfig } from '../../src/game/config/ryonaConfig';
import { v3 } from '../../src/unity/math';
import { MountBeat, newGroundMountState } from '../../src/game/feel/groundMount';
import { HaulBeat, newHaulState } from '../../src/game/feel/groundHaul';

function setup() {
  const stats = new PlayerStats<any>(new LaunchOptions([]));
  const target = { position: v3(0, 0, 0), forward: v3(1, 0, 0) };
  const group = new EnemyGroup<any>();
  let time = 0;
  const world = {
    target, player: stats, grapple: null as never, group,
    time: () => time,
    random: () => 0.5,
    fist: () => v3(0, 1.35, 0),
    punchTarget: () => v3(0, 1.35, 0),
  };
  const brain = new EnemyBrain(world, RyonaConfig.instance.Enemy, group);
  brain.place(v3(2, 0, 0), -Math.PI / 2);
  brain.registerGroup();
  const { joints } = buildEnemyFigure(brain.role, 1.75);
  const runner = new EnemyFigureRunner(joints, 1.75);
  const env = {
    herPos: v3(0, 0, 0), herForward: v3(1, 0, 0),
    random: 0.5, time: 0,
  };
  return { brain, runner, env, world, target, stats, advance: (dt: number) => { time += dt; } };
}

describe('結線 runner', () => {
  test('位置と向きは holder（敵の GameObject）が持ち、joints.root は倒れ角だけ（実機で位置が 0 に戻っていた不具合の回帰）', () => {
    const s = setup();
    s.brain.place(v3(-4.5, 0, 0.3), -Math.PI / 2);
    s.advance(1 / 60);
    s.runner.update(s.brain, s.env, 1 / 60);
    expect(s.runner.holder.position.x).toBeCloseTo(-4.5, 6);
    expect(s.runner.holder.position.z).toBeCloseTo(0.3, 6);
    expect(s.runner.holder.rotation.y).toBeCloseTo(-Math.PI / 2, 6);
    expect(s.runner.joints.root.parent).toBe(s.runner.holder);
    expect(s.runner.joints.root.position.x).toBe(0);
    expect(s.runner.joints.root.rotation.y).toBe(0);
    // ワールドでの腰の位置が敵の位置の近くにある
    s.runner.holder.updateWorldMatrix(true, true);
    const hips = new THREE.Vector3().setFromMatrixPosition(s.runner.joints.hips.matrixWorld);
    expect(Math.abs(hips.x + 4.5)).toBeLessThan(0.3);
  });


  test('Chase の数フレームで関節が有限のまま動く（例外なし）', () => {
    const s = setup();
    const before = s.runner.joints.hips.position.clone();
    for (let i = 0; i < 30; i++) {
      s.advance(1 / 60);
      s.brain.update(1 / 60);
      s.runner.update(s.brain, s.env, 1 / 60);
    }
    const after = s.runner.joints.hips.position;
    expect(Number.isFinite(after.x)).toBe(true);
    expect(Number.isFinite(after.y)).toBe(true);
    expect(after.distanceTo(before)).toBeGreaterThanOrEqual(0);
    expect(s.runner.walkPhase).toBeGreaterThanOrEqual(0);
  });

  test('Chase で歩き続けると肩の振りが毎フレーム変わる（骨の寄せが姿勢を固定して直立不動になる回帰）', () => {
    const s = setup();
    s.brain.phase = EnemyPhase.Chase;
    s.runner.holder.position.set(-1.5, 0, 0);
    s.brain.place(v3(-1.5, 0, 0), -Math.PI / 2);
    s.env.herPos = v3(-10, 0, 0);
    const pitches: number[] = [];
    for (let i = 0; i < 45; i++) {
      s.brain.pos.x -= 2.6 / 60;
      s.advance(1 / 60);
      s.runner.update(s.brain, s.env, 1 / 60);
      pitches.push(s.runner.joints.shoulderL.rotation.x);
    }
    const range = Math.max(...pitches) - Math.min(...pitches);
    expect(range, `肩の振りの幅が ${range.toFixed(3)} rad（直立不動）`).toBeGreaterThan(0.15);
  });

  test('Windup → Attack → Recover でも例外なく姿勢が変わる', () => {
    const s = setup();
    const phases = [EnemyPhase.Windup, EnemyPhase.Attack, EnemyPhase.Recover, EnemyPhase.Chase];
    for (const phase of phases) {
      s.brain.phase = phase;
      s.brain.currentAttack = AttackId.Heavy;
      s.brain.zone = PunchZone.Body;
      s.brain.windupProgress = phase === EnemyPhase.Windup ? 0.5 : 1;
      s.advance(1 / 60);
      s.runner.update(s.brain, s.env, 1 / 60);
      expect(Number.isFinite(s.runner.joints.chest.rotation.x)).toBe(true);
    }
  });

  test('Stagger / Dead でも例外なく姿勢が作れる', () => {
    const s = setup();
    s.brain.phase = EnemyPhase.Stagger;
    s.brain.staggerElapsed = 0.1;
    s.brain.staggerProgress = 0.5;
    s.brain.staggerWeight = 1.8;
    s.runner.update(s.brain, s.env, 1 / 60);
    expect(Number.isFinite(s.runner.joints.chest.rotation.x)).toBe(true);
    s.brain.phase = EnemyPhase.Dead;
    s.runner.update(s.brain, s.env, 1 / 60);
    expect(Number.isFinite(s.runner.joints.root.rotation.x)).toBe(true);
  });

  test('Frozen なら dt=0 でも姿勢を作り直す', () => {
    const s = setup();
    s.brain.phase = EnemyPhase.Windup;
    s.brain.windupProgress = 1;
    s.runner.update(s.brain, { ...s.env, frozen: true }, 0);
    expect(Number.isFinite(s.runner.joints.shoulderR.rotation.x)).toBe(true);
  });

});

describe('馬乗り・引き起こしの姿勢の結線（EnemyFigure.Mount / HaulUpPose の呼び出し）', () => {
  const rigAt = () => ({
    head: v3(0, 0.15, 0.8), neck: v3(0, 0.15, 0.65), hips: v3(0, 0.2, 0), chest: v3(0, 0.22, 0.4), spine: v3(0, 0.21, 0.2),
    lUpperArm: v3(-0.2, 0.18, 0.5), rUpperArm: v3(0.2, 0.18, 0.5), lLowerArm: v3(-0.3, 0.1, 0.3), rLowerArm: v3(0.3, 0.1, 0.3),
    lHand: v3(-0.3, 0.05, 0.1), rHand: v3(0.3, 0.05, 0.1), lFoot: v3(-0.1, 0.05, -0.8),
  });
  const wristsNear = (r: EnemyFigureRunner, p: THREE.Vector3) => {
    r.holder.updateWorldMatrix(true, true);
    return Math.min(
      r.joints.wristL.getWorldPosition(new THREE.Vector3()).distanceTo(p),
      r.joints.wristR.getWorldPosition(new THREE.Vector3()).distanceTo(p));
  };
  const place = (s: ReturnType<typeof setup>) => { s.brain.place(v3(0.1, 0, 0.9), Math.PI); };

  test('跨り（Strike の打ち込み）では、拳が彼女の頭へ届く。跨っていない敵は動かさない', () => {
    const run = (withMount: boolean) => {
      const s = setup();
      place(s);
      const st = newGroundMountState();
      st.stage = MountBeat.Strike; st.duration = 0.14; st.elapsed = 0.14 * 0.97; st.attackerPresent = true; st.side = 1;
      const env = { ...s.env, herPos: v3(0, 0, 0), targetRig: rigAt(), groundMount: withMount ? { attacker: s.brain, s: st, escaped: false, strugglePulse: 0 } : null };
      for (let i = 0; i < 4; i++) { s.advance(1 / 60); s.runner.update(s.brain, env, 1 / 60); }
      return wristsNear(s.runner, rigAt().head);
    };
    const mounted = run(true), idle = run(false);
    expect(mounted).toBeLessThan(0.35);
    expect(mounted).toBeLessThan(idle - 0.1);
  });

  test('馬乗りの当事者でない敵（attacker が別）には、跨りの姿勢を当てない', () => {
    const s = setup();
    place(s);
    const st = newGroundMountState();
    st.stage = MountBeat.Strike; st.duration = 0.14; st.elapsed = 0.14; st.attackerPresent = true;
    const other = { attacker: {}, s: st, escaped: false, strugglePulse: 0 };
    const withOther = { ...s.env, targetRig: rigAt(), groundMount: other };
    const without = { ...s.env, targetRig: rigAt() };
    s.runner.update(s.brain, withOther, 1 / 60);
    const a = s.runner.joints.wristR.getWorldPosition(new THREE.Vector3());
    const s2 = setup(); place(s2);
    s2.runner.update(s2.brain, without, 1 / 60);
    expect(a.distanceTo(s2.runner.joints.wristR.getWorldPosition(new THREE.Vector3()))).toBeLessThan(1e-6);
  });

  test('引き起こしでは、両腕を彼女の肩（脇の下）へ入れる。grip が 0 なら何もしない', () => {
    // 起こされて上体が立ってきた彼女（肩の高さ 1.25m）を、敵が正面から抱える。
    const upright = () => ({
      head: v3(0, 1.5, 0), neck: v3(0, 1.38, 0), hips: v3(0, 0.9, 0), chest: v3(0, 1.2, 0), spine: v3(0, 1.0, 0),
      lUpperArm: v3(-0.2, 1.25, 0), rUpperArm: v3(0.2, 1.25, 0), lLowerArm: v3(-0.25, 1.0, 0.05), rLowerArm: v3(0.25, 1.0, 0.05),
      lHand: v3(-0.28, 0.8, 0.1), rHand: v3(0.28, 0.8, 0.1), lFoot: v3(-0.1, 0.05, 0),
    });
    const run = (grip: number) => {
      const s = setup();
      s.brain.place(v3(0, 0, 0.5), Math.PI);
      const h = newHaulState();
      h.active = true; h.stage = HaulBeat.Haul; h.grip = grip; h.lift = 0.5; h.duration = 2.2; h.elapsed = 1.2;
      const env = { ...s.env, herPos: v3(0, 0, 0), targetRig: upright(), groundHaul: { attacker: s.brain, s: h } };
      for (let i = 0; i < 4; i++) { s.advance(1 / 60); s.runner.update(s.brain, env, 1 / 60); }
      const r = upright();
      return Math.min(wristsNear(s.runner, r.lUpperArm), wristsNear(s.runner, r.rUpperArm));
    };
    expect(run(1)).toBeLessThan(0.30);
    expect(run(1)).toBeLessThan(run(0) - 0.05);
  });
});
