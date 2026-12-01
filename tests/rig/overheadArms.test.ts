// OverheadArms（壁押さえつけの腕 IK）の移植のテスト。期待値は CharacterAnimator.OverheadArms.cs の式・定数から出した。
import * as THREE from 'three';
import { afterEach, describe, expect, test } from 'vitest';
import { CombatConstants as C, GrappleKind } from '../../src/core';
import { LaunchOptions } from '../../src/game/launchOptions';
import { PlayerStats } from '../../src/game/playerStats';
import { WallStage } from '../../src/game/grappleSession';
import { CharacterAnimator, GrappleView } from '../../src/rig/characterAnimator';
import { WallHandGap, WallStickHeight, wallSurfacePoint } from '../../src/rig/overheadArms';
import { v3 } from '../../src/unity/math';
import { UTransform } from '../../src/unity/transform';
import { buildSkeleton } from './skeleton';

const DT = 1 / 60;
const FACE_Z = -0.25; // 壁は彼女の背中側（−Z）。部屋側の法線は +Z（腕は頭の上から後ろの壁へ届く）

function view(extra: Partial<GrappleView> = {}): GrappleView {
  const base = {
    isGrappled: true, isHandingOff: false, kind: GrappleKind.Pin, pushPulse: 0, wallPinWeight: 1, // 壁へ背中を預けた姿勢（腰 −0.12・反り −3°）で腕の届く高さになる
   
    isWallTransition: false, wallSplitWeight: 0, wallGangWeight: 0, captor: null,
    isWallPin: true, wallRestraintWeight: 1, wallAdhereWeight: 1, hasWallFace: true,
    wallPinNormal: v3(0, 0, 1), wallFaceZ: FACE_Z, wallTossLower: 0,
  };
  return Object.defineProperties(base, Object.getOwnPropertyDescriptors(extra)) as GrappleView;
}

function run(grapple: GrappleView, seconds = 1.0) {
  const sk = buildSkeleton();
  const stats = new PlayerStats(new LaunchOptions([]));
  const anim = new CharacterAnimator({ rig: sk.rig, model: UTransform.of(sk.root), stats, grapple });
  let time = 0;
  for (let t = 0; t < seconds; t += DT) { time += DT; stats.update(DT); anim.lateUpdate({ time, deltaTime: DT }); }
  return { sk, anim, L: sk.rig.LHand!.position, R: sk.rig.RHand!.position };
}

afterEach(() => { WallHandGap.value = 0.075; });

describe('OverheadArms: 壁の腕 IK', () => {
  test('wallSurfacePoint は、壁の表面から法線方向へ gap だけ離した点を返す', () => {
    const p = wallSurfacePoint(v3(0.3, 1.6, 0.2), v3(0, 0, 1), FACE_Z, 0.075);
    expect(p.z).toBeCloseTo(FACE_Z + 0.075, 6);
    expect(p.x).toBeCloseTo(0.3, 6);
    expect(p.y).toBeCloseTo(1.6, 6);
  });

  test('両手首が壁へ貼り付く: 高さ 1.62、壁から gap（0.075）だけ手前、左右 ±0.20', () => {
    const { L, R } = run(view());
    expect(L.y).toBeCloseTo(WallStickHeight, 1);
    expect(R.y).toBeCloseTo(WallStickHeight, 1);
    expect(L.z).toBeCloseTo(FACE_Z + 0.075, 1);
    expect(R.z).toBeCloseTo(FACE_Z + 0.075, 1);
    expect(L.x).toBeCloseTo(-0.20, 1);
    expect(R.x).toBeCloseTo(0.20, 1);
  });

  test('手首と壁の距離（WallHandGap）を変えると、手首の位置が追従する', () => {
    WallHandGap.value = 0.12;
    const { L } = run(view());
    expect(L.z).toBeCloseTo(FACE_Z + 0.12, 1);
    WallHandGap.value = 9; // 0.03〜0.15 に丸める
    expect(WallHandGap.value).toBe(0.15);
  });

  test('壁拘束でない（isWallPin が偽）か、重みが 0 なら、この IK は掛からない', () => {
    const off = run(view({ isWallPin: false }));
    const zero = run(view({ wallRestraintWeight: 0 }));
    expect(Math.abs(off.L.y - WallStickHeight)).toBeGreaterThan(0.2);
    expect(Math.abs(zero.L.y - WallStickHeight)).toBeGreaterThan(0.2);
  });

  test('二人がかり（Y 字）: 手首を壁から離して正面へ出し、左右へ ±0.48 に広げる', () => {
    const { L, R } = run(view({ wallSplitWeight: 1, wallSplitWeightR: 1 }));
    // 腕の長さが足りないぶんは手前で止まる。向きと、壁から離れて正面へ出ることを確かめる
    expect(L.x).toBeLessThan(-0.3);
    expect(R.x).toBeGreaterThan(0.3);
    expect(L.x).toBeGreaterThan(-C.WallSplitHandHalf - 0.05);
    expect(L.z).toBeLessThan(0.5); // 壁から離れ、正面 0.34m の近く
    expect(L.y).toBeGreaterThan(1.2);
  });

  test('右腕（二人目）が先に広がる: 右だけ wallSplitWeightR = 1 のとき、左はまだ壁', () => {
    const { L, R } = run(view({ wallSplitWeight: 0, wallSplitWeightR: 1 }));
    expect(R.z).toBeLessThan(0.5);
    expect(L.z).toBeLessThan(R.z - 0.2); // 左はまだ壁（背中側）
  });

  test('3 人がかり（グロッキー）: 両腕がだらんと下がる（手の高さ 0.46）', () => {
    const { L, R } = run(view({ wallGangWeight: 1, wallAdhereWeight: 0 }));
    expect(L.y).toBeLessThan(0.7);
    expect(R.y).toBeLessThan(0.7);
  });

  test('投げ捨ての引き上げ（TossWindup）では、手が胸の前まで下りる', () => {
    const up = run(view({ wallPhase: WallStage.Held, wallTossLower: 0 }));
    const low = run(view({ wallPhase: WallStage.TossWindup, wallTossLower: 1, wallTossSide: 1, wallAdhereWeight: 0 }));
    expect(low.L.y).toBeLessThan(up.L.y - 0.3);
  });
});
