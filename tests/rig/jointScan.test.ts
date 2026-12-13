// M4 第2回: Unity の走査テスト「既存の全ポーズで曲がらない向きに折れる関節が無い」
// （JointRomRuntimeTests.cs:343-490）と同じ姿勢・同じ時刻の刻みを、実リグ（実モデルの T ポーズ → ProceduralRig）に当てる。
// 姿勢の作り方は Unity の ForceState（CharacterAnimator.Preview.cs:40-57）と同じ: 状態・時刻・長さ・段・歩きの位相
// （time × 2π）・速さ 1.4・ブレンド 1 を入れて applyPose を 1 回。
// 走査の詳細（群ごとの角度の範囲）は Verify/qa/joint-scan.mjs で出せる。
import { describe, expect, test } from 'vitest';
import { AttackLibrary, StaggerTier } from '../../src/core';
import { JointId, JointRomVerdict, JointSide } from '../../src/core/jointRom';
import { LaunchOptions } from '../../src/game/launchOptions';
import { PlayerStats, PunchZone } from '../../src/game/playerStats';
import { AnimState, CharacterAnimator } from '../../src/rig/characterAnimator';
import { buildJointSkeleton, measureJoints } from '../../src/rig/jointProbe';
import { UTransform } from '../../src/unity/transform';
import { buildSkeleton } from './skeleton';

function scan() {
  const sk = buildSkeleton();
  const stats = new PlayerStats(new LaunchOptions([]));
  const anim = new CharacterAnimator({ rig: sk.rig, model: UTransform.of(sk.root), stats, grapple: null, combat: null });
  const skel = buildJointSkeleton(sk.rig)!;
  const a = anim as unknown as Record<string, unknown> & { applyPose(): void };
  const force = (state: AnimState, time: number, duration: number, tier: StaggerTier) => {
    a._state = state; a._stateTime = time; a._stateDuration = duration; a._tier = tier;
    a._walkPhase = time * Math.PI * 2; a._planarSpeed = 1.4; a._blend = 1;
    // 1 姿勢だけを評価する走査なので、直前の姿勢から寄せる補間（PoseJump）は切る。
    a._appliedPose = null; a._poseCatchUp = 0;
    a.applyPose();
  };
  const reverse: string[] = [];
  const ranges = new Map<string, { min: number; max: number }>();
  let poses = 0;
  const measure = (group: string, label: string) => {
    poses++;
    for (const r of measureJoints(skel)) {
      const k = `${group}|${JointId[r.joint]}|${JointSide[r.side]}`;
      const g = ranges.get(k) ?? { min: Infinity, max: -Infinity };
      g.min = Math.min(g.min, r.degrees); g.max = Math.max(g.max, r.degrees); ranges.set(k, g);
      if (r.verdict === JointRomVerdict.ReverseBend) reverse.push(`${label}: ${JointId[r.joint]}/${JointSide[r.side]} ${r.degrees.toFixed(0)}°`);
    }
  };

  for (let t = 0.2; t <= 2.01; t += 0.3) { force(AnimState.Idle, t, 2, StaggerTier.None); measure('Idle', `Idle ${t.toFixed(1)}`); }
  for (let t = 0; t <= 1.001; t += 0.1) { force(AnimState.Walk, t, 1, StaggerTier.None); measure('Walk', `Walk ${t.toFixed(2)}`); }
  for (let t = 0; t <= 1.001; t += 0.25) { force(AnimState.Guard, t, 1, StaggerTier.None); measure('Guard', `Guard ${t.toFixed(2)}`); }
  for (let t = 0; t <= 1.501; t += 0.15) { force(AnimState.Grabbed, t, 3, StaggerTier.None); measure('Grabbed', `Grabbed ${t.toFixed(2)}`); }
  for (const [name, data] of [['Light', AttackLibrary.light()], ['Heavy', AttackLibrary.heavy()], ['Break', AttackLibrary.breakAttack()]] as const) {
    anim.AttackOverride = data; anim.ComboStep = name === 'Light' ? 1 : 0;
    const duration = data.totalSeconds;
    for (let t = 0; t <= duration + 1e-4; t += 0.02) { force(AnimState.Attack, t, duration, StaggerTier.None); measure('Attack', `Attack ${name} ${t.toFixed(2)}`); }
  }
  anim.AttackOverride = null; anim.ComboStep = 0;
  for (const [tier, duration] of [[StaggerTier.Small, 0.35], [StaggerTier.Medium, 0.5], [StaggerTier.Large, 0.7], [StaggerTier.GuardBreak, 1.2]] as const) {
    for (const zone of [null, PunchZone.Face, PunchZone.Body]) {
      for (const side of [0, 1, -1]) {
        for (let u = 0.1; u <= 0.91; u += 0.4) {
          anim.PreviewHitZone = zone; a._hurtSide = side;
          force(AnimState.Stagger, u * duration, duration, tier);
          measure('Stagger', `Stagger ${StaggerTier[tier]} ${zone === null ? 'none' : PunchZone[zone]} ${side} ${u.toFixed(1)}`);
        }
      }
    }
  }
  anim.PreviewHitZone = null; a._hurtSide = 0;
  for (let t = 0.3; t <= 2.01; t += 0.1) { force(AnimState.Down, t, 2, StaggerTier.GuardBreak); measure('Down', `Down ${t.toFixed(2)}`); }
  for (let u = 0.05; u <= 1.001; u += 0.1) { force(AnimState.GetUp, u * 1.2, 1.2, StaggerTier.GuardBreak); measure('GetUp', `GetUp ${u.toFixed(2)}`); }
  return { poses, reverse, ranges };
}

describe('実リグの全ポーズ走査（Unity の JointRomRuntimeTests と同じ姿勢・刻み）', () => {
  const r = scan();

  test('走査が空振りしていない（Unity と同じく 50 姿勢超）', () => {
    expect(r.poses).toBeGreaterThan(50);
  });

  test('曲がらない向きに折れる関節が無い', () => {
    expect(r.reverse).toEqual([]);
  });

  test('姿勢が実際に動いている（歩きのひざ・立ち上がりのひざが 30° 以上振れる）', () => {
    const span = (k: string) => { const g = r.ranges.get(k)!; return g.max - g.min; };
    expect(span('Walk|Knee|Left')).toBeGreaterThan(30);
    expect(span('GetUp|Knee|Left')).toBeGreaterThan(30);
  });
});
