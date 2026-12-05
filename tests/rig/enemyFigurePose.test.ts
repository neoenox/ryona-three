// EnemyFigure.Step.cs / AttackPose.cs の移植のテスト（基本姿勢・歩行・補間・倒れ）。
// 期待値は C# の式・定数から出した。拘束・タッグの分岐はまだ対象外。
import * as THREE from 'three';
import { describe, expect, test } from 'vitest';
import { AttackId, EnemyPhase } from '../../src/game/enemyBrain';
import { buildEnemyFigure } from '../../src/rig/enemyFigure';
import {
  applyPhasePose, buildPhasePose, Cock, footPath, jogAmount, neutralPose,
  newEnemyPoseState, newFigureMotion, Strike, tickMotion, walkDutyFor, walkReach, WalkDuty,
} from '../../src/rig/enemyFigurePose';
import { Mathf, v3 } from '../../src/unity/math';

const input = (over: Partial<Parameters<typeof buildPhasePose>[1] & { instant?: boolean; isTagFacePunch?: boolean }> = {}) => ({
  phase: EnemyPhase.Chase, speed: 0, height: 1.75, dt: 1 / 60,
  windup: 0, attack: AttackId.Jab, swingTime: -1,
  staggerElapsed: 0, staggerProgress: 1, staggerWeight: 1,
  random: 0.5, time: 0, ...over,
});

describe('歩行の補助関数（C# の定数）', () => {
  test('接地割合は 0.62 → 0.44、歩幅は 0.13〜0.40m', () => {
    expect(WalkDuty).toBeCloseTo(0.62, 6);
    expect(walkDutyFor(0)).toBeCloseTo(0.62, 6);
    expect(walkDutyFor(10)).toBeCloseTo(0.44, 6);
    expect(jogAmount(1.1)).toBeCloseTo(0, 6);
    expect(jogAmount(2.3)).toBeCloseTo(1, 6);
    // 歩幅は C# から意図的に拡大（速度に対し歩数が多く滑って見えたため）
    expect(walkReach(0)).toBeCloseTo(0.13, 6);
    expect(walkReach(10)).toBeCloseTo(0.40, 6);
    expect(walkReach(1.5)).toBeCloseTo(0.12 + 1.5 * 0.14, 6);
  });

  test('FootPath: 接地中は一定速度で後ろへ、遊脚は弧を描いて戻る', () => {
    const duty = 0.62, reach = 0.2, lift = 0.16;
    const a = footPath(0, reach, duty, lift);
    expect(a.sweep).toBeCloseTo(reach, 6);
    expect(a.lift).toBeCloseTo(0.008, 6);
    const b = footPath(duty, reach, duty, lift);
    expect(b.sweep).toBeCloseTo(-reach, 6);
    expect(b.lift).toBeCloseTo(0.008, 6);
    const mid = footPath(duty + (1 - duty) * 0.5, reach, duty, lift);
    expect(mid.sweep).toBeCloseTo(0, 6);
    expect(mid.lift).toBeGreaterThan(0.1);
    const end = footPath(1, reach, duty, lift);
    expect(end.sweep).toBeCloseTo(reach, 6);
    expect(end.lift).toBeCloseTo(0.008, 6);
  });

  test('振りかぶり・振り切りの値は攻撃の種類ごとに違う（C# の表）', () => {
    expect(Cock.Arm(AttackId.Break)).toBe(92);
    expect(Cock.Arm(AttackId.Heavy)).toBe(36);
    expect(Cock.Arm(AttackId.Jab)).toBe(34);
    expect(Cock.Elbow(AttackId.Heavy)).toBe(72);
    expect(Cock.Yaw(AttackId.Break)).toBe(52);
    expect(Cock.Pitch(AttackId.Heavy)).toBe(-14);
    expect(Strike.Arm(AttackId.Heavy)).toBe(-78);
    expect(Strike.Arm(AttackId.Break)).toBe(-84);
    expect(Strike.Elbow(AttackId.Break)).toBe(2);
    expect(Strike.Yaw(AttackId.Jab)).toBe(34);
    expect(Strike.Pitch(AttackId.Break)).toBe(16);
    expect(Strike.Hips(AttackId.Heavy)).toBeCloseTo(0.145, 6);
  });
});

describe('フェーズ別の基本姿勢', () => {
  test('静止（Chase, speed 0）: 拳を軽く構え、半身になり、呼吸で揺れる', () => {
    const motion = newFigureMotion();
    const pose = neutralPose(1.75);
    buildPhasePose(pose, input({ phase: EnemyPhase.Chase, time: 0 }), motion);
    expect(pose.LegsExact).toBe(true);
    // 拳を構える分（肘を曲げて腰の前に手を保つ。水平に突き出すとゾンビに見える）
    expect(pose.ArmRPitch).toBeCloseTo(-8, 0);
    // 腕振りの分（肘 14 + 8）と構えの分（+46/+36）が重なる
    expect(pose.ElbowR).toBeCloseTo(14 + 8 + 46, 0);
    expect(pose.ArmLPitch).toBeCloseTo(-5, 0);
    expect(pose.ElbowL).toBeCloseTo(14 + 8 + 36, 0);
    expect(pose.TorsoYaw).toBeGreaterThan(-9);
    expect(pose.TorsoYaw).toBeLessThan(-3); // -6 + 呼吸 ±2.6
    expect(motion.idlePhase).toBeCloseTo(0.5 * 6.283, 6);
    // 呼吸で少し変わる（時間を進める）
    const pose2 = neutralPose(1.75);
    buildPhasePose(pose2, input({ phase: EnemyPhase.Chase, time: 0.4 }), motion);
    expect(pose2.ArmRPitch).not.toBeCloseTo(pose.ArmRPitch, 6);
  });

  test('静止でも間合いの外にいる敵は腕を下ろす（menace 0）', () => {
    const motion = newFigureMotion();
    const pose = neutralPose(1.75);
    buildPhasePose(pose, input({ phase: EnemyPhase.Chase, time: 0, menace: 0 }), motion);
    // 構え（-20 / +30 / -13 / +24）が乗らない。呼吸のゆれだけ
    expect(pose.ArmRPitch).toBeGreaterThan(-6);
    expect(pose.ElbowR).toBeLessThan(48);
    expect(pose.TorsoPitch).toBeLessThan(3);
  });

  test('歩き（speed 1.2）: 腕を振り、腰が上下し、足首の目標が前後に振れる', () => {
    const motion = newFigureMotion();
    const pose = neutralPose(1.75);
    buildPhasePose(pose, input({ phase: EnemyPhase.Chase, speed: 1.2 }), motion);
    expect(motion.walkPhase).toBeGreaterThanOrEqual(0);
    expect(motion.walkPhase).toBeLessThan(1);
    expect(pose.legTargetR).toBeDefined();
    expect(pose.legTargetL).toBeDefined();
    // bob = cos(4πu) が入るので、基本高さ ±0.020 の範囲
    expect(pose.HipsY).toBeGreaterThan(1.75 * 0.455 + 1.75 * 0.030 - 0.021);
    expect(pose.HipsY).toBeLessThan(1.75 * 0.455 + 0.020 + 1.75 * 0.030 + 0.021);
    // 右足と左足は半周期ずれる
    expect(pose.legTargetR!.z).not.toBeCloseTo(pose.legTargetL!.z, 3);
  });

  test('移動の速さは位置の差分から求まり、フレームレートに依らない', () => {
    const a = newFigureMotion(), b = newFigureMotion();
    tickMotion(a, v3(0, 0, 0), 1 / 60, 0);
    tickMotion(b, v3(0, 0, 0), 1 / 120, 0);
    for (let i = 0; i < 60; i++) tickMotion(a, v3(0, 0, i * 0.05), 1 / 60, 0);
    for (let i = 0; i < 120; i++) tickMotion(b, v3(0, 0, i * 0.025), 1 / 120, 0);
    expect(a.speed).toBeCloseTo(b.speed, 1);
    expect(a.speed).toBeCloseTo(3, 1);
    expect(a.walkDirY).toBeCloseTo(1, 3);
  });

  test('体の向きと逆へ歩くと進行方向（walkDirY）が反転する', () => {
    // 向きが反転しないと、後退中に接地足が体と同じ向きへ掃けて 2 倍速で滑る。
    const motion = newFigureMotion();
    for (let i = 0; i < 30; i++) tickMotion(motion, v3(0, 0, i * 0.03), 1 / 60, 0);
    expect(motion.walkDirY).toBeGreaterThan(0.9);
    for (let i = 30; i < 90; i++) tickMotion(motion, v3(0, 0, 0.9 - (i - 30) * 0.03), 1 / 60, 0);
    expect(motion.walkDirY).toBeLessThan(-0.9);
    expect(Math.hypot(motion.walkDirX, motion.walkDirY)).toBeCloseTo(1, 6);
  });

  test('立ち止まりから逆方向へ動き出した瞬間に進行方向が切り替わる', () => {
    const motion = newFigureMotion();
    for (let i = 0; i < 30; i++) tickMotion(motion, v3(0, 0, i * 0.03), 1 / 60, 0);
    // 立ち止まって speed が落ちるまで待つ
    for (let i = 0; i < 20; i++) tickMotion(motion, v3(0, 0, 0.87), 1 / 60, 0);
    expect(motion.speed).toBeLessThan(0.3);
    // 動き出した 1 フレームで向きが決まる
    tickMotion(motion, v3(0, 0, 0.84), 1 / 60, 0);
    expect(motion.walkDirY).toBeLessThan(0);
  });

  test('予備動作: 0.55 秒で引き切り、0.88 から打ち込み始める', () => {
    const motion = newFigureMotion();
    const early = neutralPose(1.75);
    buildPhasePose(early, input({ phase: EnemyPhase.Windup, windup: 0.2, attack: AttackId.Heavy }), motion);
    expect(early.ArmRPitch).toBeGreaterThan(-8); // 引き始め
    const cocked = neutralPose(1.75);
    buildPhasePose(cocked, input({ phase: EnemyPhase.Windup, windup: 0.7, attack: AttackId.Heavy }), motion);
    expect(cocked.ArmRPitch).toBeCloseTo(Cock.Arm(AttackId.Heavy), 3);
    const released = neutralPose(1.75);
    buildPhasePose(released, input({ phase: EnemyPhase.Windup, windup: 1, attack: AttackId.Heavy }), motion);
    expect(released.ArmRPitch).toBeCloseTo(Strike.Arm(AttackId.Heavy), 3);
    expect(released.HipsZ).toBeCloseTo(Strike.Hips(AttackId.Heavy), 3);
  });

  test('攻撃の判定フレームは腕を伸ばし切る。硬直は 0.055 で振り切り 0.24 から戻す', () => {
    const motion = newFigureMotion();
    const hit = neutralPose(1.75);
    buildPhasePose(hit, input({ phase: EnemyPhase.Attack, attack: AttackId.Break }), motion);
    expect(hit.ArmRPitch).toBeCloseTo(Strike.Arm(AttackId.Break), 6);
    expect(hit.ElbowR).toBeCloseTo(Strike.Elbow(AttackId.Break), 6);
    expect(hit.HipsY).toBeCloseTo(1.75 * 0.515 - 0.10, 6);
    expect(hit.HeadPitch).toBe(7);

    const mid = neutralPose(1.75);
    buildPhasePose(mid, input({ phase: EnemyPhase.Recover, swingTime: 0.15, attack: AttackId.Jab }), motion);
    expect(mid.ArmRPitch).toBeCloseTo(Strike.Arm(AttackId.Jab), 6);
    const late = neutralPose(1.75);
    buildPhasePose(late, input({ phase: EnemyPhase.Recover, swingTime: 0.33, attack: AttackId.Jab }), motion);
    // s = 1 - smooth(0.09/0.18) = 0.5 → 振り切りと構えの中間へ戻る
    expect(late.ArmRPitch).toBeCloseTo((Cock.Arm(AttackId.Jab) + Strike.Arm(AttackId.Jab)) / 2, 3);
  });

  test('怯み: 頭と腕が遅れて付き、重い一撃は 0.14 秒後から腹を抱える', () => {
    const motion = newFigureMotion();
    const light = neutralPose(1.75);
    buildPhasePose(light, input({ phase: EnemyPhase.Stagger, staggerElapsed: 0, staggerWeight: 1 }), motion);
    expect(light.TorsoPitch).toBeCloseTo(4 - 31, 5);
    expect(light.HeadPitch).toBeCloseTo(2, 5); // lagHead = 0
    expect(light.ArmRPitch).toBeCloseTo(24, 5); // lagArm = 0

    const heavy = neutralPose(1.75);
    buildPhasePose(heavy, input({ phase: EnemyPhase.Stagger, staggerElapsed: 0.25, staggerWeight: 1.8 }), motion);
    // 重い一撃は back が 1.8 倍なので、折れが入っても light より深く反る
    expect(heavy.TorsoPitch).toBeLessThan(light.TorsoPitch);
    expect(heavy.KneeR).toBeGreaterThan(light.KneeR); // 二段目で膝も折れる
    const late = neutralPose(1.75);
    buildPhasePose(late, input({ phase: EnemyPhase.Stagger, staggerElapsed: 0.8, staggerWeight: 1.8 }), motion);
    expect(late.TorsoPitch).toBeLessThan(heavy.TorsoPitch);
  });

  test('死亡: 0.5 秒で倒れ、膝が途中で一番深く畳む', () => {
    const motion = newFigureMotion();
    const early = neutralPose(1.75);
    buildPhasePose(early, input({ phase: EnemyPhase.Dead, dt: 0.1 }), motion);
    expect(motion.deadProgress).toBeCloseTo(0.2, 6);
    expect(early.Fall).toBeCloseTo(-84, 6);
    const mid = neutralPose(1.75);
    buildPhasePose(mid, input({ phase: EnemyPhase.Dead, dt: 0.25 }), motion);
    // deadProgress は 0.2 + 0.25/0.5 = 0.7
    expect(mid.KneeR).toBeCloseTo(12 + 66 * Math.sin(0.7 * Math.PI), 1);
    for (let i = 0; i < 5; i++) buildPhasePose(neutralPose(1.75), input({ phase: EnemyPhase.Dead, dt: 0.5 }), motion);
    expect(motion.deadProgress).toBeCloseTo(1, 6);
    const end = neutralPose(1.75);
    buildPhasePose(end, input({ phase: EnemyPhase.Dead, dt: 0 }), motion);
    expect(end.HipsY).toBeCloseTo(1.75 * 0.515 * 0.35, 6);
    expect(end.KneeR).toBeCloseTo(12, 6); // 寝たら伸びる
  });
});

describe('関節への適用', () => {
  test('instant なら目標値がそのまま入り、通常は exp(-14*dt) で補間される', () => {
    const { joints } = buildEnemyFigure();
    const state = newEnemyPoseState(1.75);
    const pose = neutralPose(1.75);
    pose.TorsoPitch = 40;
    const inp = input({ instant: true });
    applyPhasePose(joints, pose, state, inp, 1 / 60);
    expect(state.torsoPitch).toBeCloseTo(40, 6);
    // 胸の X 回転は -TorsoPitch（Unity 空間、度）
    expect(joints.chest.rotation.x).toBeCloseTo(-40 * Math.PI / 180, 6);

    const pose2 = neutralPose(1.75);
    pose2.TorsoPitch = 0;
    applyPhasePose(joints, pose2, state, input(), 1 / 60);
    const k = 1 - Math.exp(-14 / 60);
    expect(state.torsoPitch).toBeCloseTo(40 * (1 - k), 6);
  });

  test('肩の位置は既定の左右 ±shoulderX にオフセットを足したもの', () => {
    const { joints } = buildEnemyFigure();
    const state = newEnemyPoseState(1.75);
    const pose = neutralPose(1.75);
    pose.ShoulderROffset.set(0.05, -0.02, 0.01);
    applyPhasePose(joints, pose, state, input({ instant: true }), 1 / 60);
    const d = 1.75 * 0.115;
    expect(joints.shoulderR.position.x).toBeCloseTo(d + 0.05, 6);
    expect(joints.shoulderR.position.y).toBeCloseTo(1.75 * 0.200 - 0.02, 6);
    expect(joints.shoulderL.position.x).toBeCloseTo(-d, 6);
  });

  test('死亡時は root が倒れ、通常は補間係数が変わる', () => {
    const { joints } = buildEnemyFigure();
    const state = newEnemyPoseState(1.75);
    const pose = neutralPose(1.75);
    pose.Fall = -84;
    applyPhasePose(joints, pose, state, input({ phase: EnemyPhase.Dead }), 0.5);
    const k = 1 - Math.exp(-4 * 0.5);
    expect(state.fallAngle).toBeCloseTo(-84 * k, 6);
    expect(joints.root.rotation.x).toBeCloseTo(-84 * k * Math.PI / 180, 6);
  });
});
