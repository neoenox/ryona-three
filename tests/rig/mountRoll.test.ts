// MountRoll（馬乗りの反応・うつ伏せロール）の移植のテスト。期待値は CharacterAnimator.MountRoll.cs の式・定数から出した。
import * as THREE from 'three';
import { describe, expect, test } from 'vitest';
import { LaunchOptions } from '../../src/game/launchOptions';
import { PlayerStats } from '../../src/game/playerStats';
import { CharacterAnimator } from '../../src/rig/characterAnimator';
import {
  MountBeat, MountView, applyGroundMountReaction, armGoalAboveFloor, atReach, blendRollArm, keepRollArmInFront, mirrorPoint,
} from '../../src/rig/mountRoll';
import { v3 } from '../../src/unity/math';
import { UTransform } from '../../src/unity/transform';
import { buildSkeleton } from './skeleton';

const mount = (o: Partial<MountView> = {}): MountView => ({
  stage: MountBeat.Windup, strugglePulse: 0, headRecoil: 0, torsoRecoil: 0, legRecoil: 0, fear: 1, cock: 0,
  strikeSide: v3(1, 0, 0), impactSide: v3(1, 0, 0), escaped: false, progress: 0, impactWasLeftPunch: false,
  leftHookCentering: 0, hasTakenPunch: true, attackerHead: v3(0, 2, 0), armRecoil: 0, mountFatigue: 0, drive: 0,
  shotOffset: v3(0, 0, -1), side: 1, shoulderRoll: 0, rollProgress: 0, rollLeftShoulder: true,
  rollPhase: (a, b) => 0, ...o,
});

/** 仰向けに寝かせる（体の軸が水平になる）。 */
function lying() {
  const sk = buildSkeleton();
  const stats = new PlayerStats(new LaunchOptions([]));
  const anim = new CharacterAnimator({ rig: sk.rig, model: UTransform.of(sk.root), stats });
  anim.lateUpdate({ time: 0.1, deltaTime: 1 / 60 });
  sk.rig.layBody(-90, 0);
  return { sk, R: sk.rig };
}

describe('馬乗りの反応（ApplyGroundMountReaction）', () => {
  test('怯え（fear）が 0 なら何もしない', () => {
    const { R } = lying();
    const before = R.Chest!.rotation;
    applyGroundMountReaction({ rig: R, time: 1, groundY: 0 }, mount({ fear: 0, torsoRecoil: 1 }));
    expect(R.Chest!.rotation.angleTo(before)).toBe(0);
  });

  test('胴の反動（torsoRecoil）で胸が回り、腰がずれる', () => {
    const { R } = lying();
    const chest = R.Chest!.rotation, hips = R.Hips!.position;
    applyGroundMountReaction({ rig: R, time: 1, groundY: 0 }, mount({ torsoRecoil: 1 }));
    expect(R.Chest!.rotation.angleTo(chest)).toBeGreaterThan(0.1);
    expect(R.Hips!.position.distanceTo(hips)).toBeGreaterThan(0.02);
  });

  test('頭の反動（headRecoil）で頬を向ける。反動が無ければ頭は大きく動かない（怯えの固定の頬向きのみ）', () => {
    const a = lying(), b = lying();
    applyGroundMountReaction({ rig: a.R, time: 1, groundY: 0 }, mount({ headRecoil: 1 }));
    applyGroundMountReaction({ rig: b.R, time: 1, groundY: 0 }, mount({ headRecoil: 0 }));
    expect(a.R.Head!.rotation.angleTo(b.R.Head!.rotation)).toBeGreaterThan(0.3);
  });

  test('脚の反動（legRecoil）で膝が曲がり、足先は床に残る', () => {
    const { R } = lying();
    const foot = R.LFoot!.position;
    const knee = R.LLowerLeg!.localRotation;
    applyGroundMountReaction({ rig: R, time: 1, groundY: 0 }, mount({ legRecoil: 1 }));
    expect(R.LLowerLeg!.localRotation.angleTo(knee)).toBeGreaterThan(0.02);
    expect(R.LFoot!.position.distanceTo(foot)).toBeLessThan(0.2);
  });

  test('守りの腕: 両手が頭の横（顔の高さ）に来て、指を握る（0.68）', () => {
    const { R } = lying();
    applyGroundMountReaction({ rig: R, time: 1, groundY: 0 }, mount({ cock: 0.5 }));
    const head = R.Head!.position;
    expect(R.RHand!.position.distanceTo(head)).toBeLessThan(0.45);
    expect(R.LHand!.position.distanceTo(head)).toBeLessThan(0.45);
  });

  test('ロール中のポーズも数値が壊れない（NaN を出さない）', () => {
    const { R } = lying();
    for (const p of [0, 0.2, 0.5, 0.8, 1]) {
      applyGroundMountReaction({ rig: R, time: 1, groundY: 0 }, mount({
        stage: MountBeat.Roll, side: 1, rollProgress: p, shoulderRoll: Math.min(1, p + 0.3),
        rollPhase: (a, b) => Math.min(1, Math.max(0, (p - a) / (b - a))),
      }));
      for (const t of [R.Hips!, R.Chest!, R.LHand!, R.RHand!, R.LFoot!]) {
        expect(Number.isFinite(t.position.x + t.position.y + t.position.z)).toBe(true);
      }
    }
  });
});

describe('ロール・腕の幾何の部品', () => {
  test('mirrorPoint: 平面（点と法線）で鏡映する。2 回で元へ戻る', () => {
    const p = v3(1, 2, 3), pp = v3(0, 0, 0), n = v3(1, 0, 0);
    const m = mirrorPoint(p, pp, n);
    expect(m.x).toBeCloseTo(-1, 6);
    expect(mirrorPoint(m, pp, n).distanceTo(p)).toBeLessThan(1e-9);
  });

  test('atReach: 向きはそのまま距離だけ reach へ。同じ点なら動かさない', () => {
    const r = atReach(v3(0, 0, 0), v3(3, 0, 4), 1);
    expect(r.length()).toBeCloseTo(1, 6);
    expect(r.z / r.x).toBeCloseTo(4 / 3, 6);
    expect(atReach(v3(1, 1, 1), v3(1, 1, 1), 1).distanceTo(v3(1, 1, 1))).toBe(0);
  });

  test('armGoalAboveFloor: 床より下へ行かず、肩からの距離は保つ（向きだけを上へ回す）', () => {
    const shoulder = v3(0, 0.2, 0);
    const g = armGoalAboveFloor(shoulder, v3(0, -1, 0), 0.4, 0.05);
    expect(g.y).toBeGreaterThanOrEqual(0.05 - 1e-6);
    expect(g.distanceTo(shoulder)).toBeCloseTo(0.4, 6);
    // 床の上なら向きどおり
    const free = armGoalAboveFloor(v3(0, 1, 0), v3(0, -1, 0), 0.4, 0);
    expect(free.y).toBeCloseTo(0.6, 6);
  });

  test('blendRollArm: enter 0 / exit 0 なら今の手、enter 1 なら床の手、exit 1 ならガード（距離も向きも）', () => {
    const { R } = lying();
    const sh = R.LUpperArm!;
    const o = sh.position;
    const carried = o.clone().add(v3(0, 0, 0.3)), roll = o.clone().add(v3(0, -0.28, 0)), guard = o.clone().add(v3(0.2, 0.1, 0));
    const pole = (v: THREE.Vector3) => v.clone();
    const a = blendRollArm(sh, carried, pole(o), roll, pole(o), guard, pole(o), 0, 0);
    expect(a.goal.distanceTo(carried)).toBeLessThan(1e-6);
    const b = blendRollArm(sh, carried, pole(o), roll, pole(o), guard, pole(o), 1, 0);
    expect(b.goal.distanceTo(roll)).toBeLessThan(1e-6);
    const c = blendRollArm(sh, carried, pole(o), roll, pole(o), guard, pole(o), 1, 1);
    expect(c.goal.distanceTo(guard)).toBeLessThan(1e-6);
  });

  test('keepRollArmInFront: 胸の真上より後ろへ行く目標は、後ろ成分を落として真上で止める。前側はそのまま', () => {
    const { R } = lying();
    const sh = R.LUpperArm!.position;
    const chest = R.Chest!;
    const front = sh.clone().add(chest.transformDirection(v3(0, 0.1, 0.2)));
    expect(keepRollArmInFront(R, true, front).distanceTo(front)).toBeLessThan(1e-9);
    const back = sh.clone().add(chest.transformDirection(v3(0, 0.2, -0.2)));
    const fixed = keepRollArmInFront(R, true, back);
    const local = chest.inverseTransformDirection(fixed.clone().sub(sh));
    expect(local.z).toBeCloseTo(0, 6);
    expect(fixed.distanceTo(sh)).toBeCloseTo(back.distanceTo(sh), 6);
  });
});
