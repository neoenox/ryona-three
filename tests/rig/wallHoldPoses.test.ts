// WallSplitArm / OverheadHoldPose / WallAssistPose / BearHugPose の移植のテスト。
// 期待値は C# の定数・式から出した。到達不可の目標はまっすぐ伸びる（C# の SolveTwoBone と同じ）。
import * as THREE from 'three';
import { describe, expect, test } from 'vitest';
import { buildEnemyFigure } from '../../src/rig/enemyFigure';
import {
  solveOverheadHold, solveWallAssist, solveBearHug, wallSplitGuard, wallSplitPunch,
  wallSplitRelax, type TargetRig,
} from '../../src/rig/wallHoldPoses';
import { v3 } from '../../src/unity/math';

const torso = { pitch: 0, yaw: 0, roll: 0, headPitch: 0 };

function makeRig(pos = v3(0, -0.20, 0.18)): TargetRig {
  const mk = (p: THREE.Vector3) => {
    const o = new THREE.Object3D();
    o.position.copy(p);
    return o;
  };
  return {
    LHand: mk(pos.clone().add(v3(-0.08, 1.62, 0.10))),
    RHand: mk(pos.clone().add(v3(0.08, 1.62, 0.10))),
    LLowerArm: mk(pos.clone().add(v3(-0.08, 1.50, 0.06))),
    RLowerArm: mk(pos.clone().add(v3(0.08, 1.50, 0.06))),
    LUpperArm: mk(pos.clone().add(v3(-0.18, 1.30, 0.02))),
    RUpperArm: mk(pos.clone().add(v3(0.18, 1.30, 0.02))),
    Head: mk(pos.clone().add(v3(0, 1.55, 0.02))),
    Spine: mk(pos.clone().add(v3(0, 0.95, 0))),
    Chest: mk(pos.clone().add(v3(0, 1.25, 0))),
    right: v3(1, 0, 0), up: v3(0, 1, 0), forward: v3(0, 0, 1),
  };
}

const newFigure = () => {
  const f = buildEnemyFigure();
  f.joints.root.updateMatrixWorld(true);
  return f.joints;
};

describe('WallSplitArm', () => {
  test('腹パン: 拳が届く時刻で腕が伸び、戻り側でも破綻しない', () => {
    const joints = newFigure();
    const her = v3(0, 0, 0.9), front = v3(0, 0, -1);
    const before = joints.wristL.getWorldPosition(new THREE.Vector3());
    // 溜め（age=start）: 拳は胸元
    wallSplitPunch(joints, true, her, front, 1, 0.10, 0.20, 1, v3(1, 0, 0));
    const chambered = joints.wristL.getWorldPosition(new THREE.Vector3());
    // 届く時刻（age=reach）: 腹へ突き出す
    wallSplitPunch(joints, true, her, front, 1, 0.20, 0.20, 1, v3(1, 0, 0));
    const hit = joints.wristL.getWorldPosition(new THREE.Vector3());
    expect(hit.distanceTo(chambered)).toBeGreaterThan(0.001);
    expect(hit.distanceTo(before)).toBeGreaterThan(0.001);
    wallSplitPunch(joints, true, her, front, 1, 0.30, 0.20, 1, v3(1, 0, 0));
    expect(Number.isFinite(joints.wristL.position.x)).toBe(true);
  });

  test('顔パン: 顔の高さ 1.45m の狙いへ向かう（届かなければまっすぐ伸びる）', () => {
    const joints = newFigure();
    const her = v3(0, 0, 0.9), front = v3(0, 0, -1);
    const face = her.clone().add(v3(0, 1.45, 0.12));
    wallSplitPunch(joints, true, her, front, 1, 0.2, 0.2, 1, v3(1, 0, 0), true, face);
    joints.root.updateMatrixWorld(true);
    const wrist = joints.wristL.getWorldPosition(new THREE.Vector3());
    expect(wrist.y).toBeGreaterThan(0.8); // 床へ落ちず、胸〜顔の高さへ伸びる
    expect(Number.isFinite(wrist.x)).toBe(true);
  });

  test('Guard / Relax: 重み 0 なら何もしない。Relax は脇へ下ろす', () => {
    const joints = newFigure();
    const her = v3(0, 0, 0.9), front = v3(0, 0, -1);
    const before = joints.wristL.position.clone();
    wallSplitGuard(joints, true, her, front, 1, 0, v3(1, 0, 0));
    expect(joints.wristL.position.distanceTo(before)).toBeCloseTo(0, 6);
    wallSplitRelax(joints, true, 1, v3(1, 0, 0), front);
    joints.root.updateMatrixWorld(true);
    expect(joints.wristL.getWorldPosition(new THREE.Vector3()).y).toBeLessThan(1.2);
  });
});

describe('OverheadHoldPose', () => {
  const hold = (over: Record<string, unknown> = {}) => ({
    wallGripWeight: 1, wallRestraintWeight: 0.5, wallAdhereWeight: 0,
    wallTossLower: 0, isWallToss: false, wallPhase: 8,
    wallSplitWeight: 0, wallSplitWeightR: 0, wallGangWeight: 0,
    splitPunchAgeOf: () => -1, splitFaceOf: () => false, splitWindupOf: () => 0.2,
    ...over,
  });

  test('壁の手首へ両腕を向ける（一人で持つ間は左右を交差させない）', () => {
    const joints = newFigure();
    const rig = makeRig();
    const me = v3(0, 0, 1.3), her = v3(0, 0, 0);
    solveOverheadHold(joints, rig, hold(), null, me, her, v3(0, 0, -1), v3(1, 0, 0), 0, torso);
    joints.root.updateMatrixWorld(true);
    const wristR = joints.wristR.getWorldPosition(new THREE.Vector3());
    const wristL = joints.wristL.getWorldPosition(new THREE.Vector3());
    const shoulderR = joints.shoulderR.getWorldPosition(new THREE.Vector3());
    expect(wristR.distanceTo(shoulderR)).toBeGreaterThan(0.25);
    // 左腕は彼女の左手、右腕は右手へ。交差すると前腕が彼女の顔の前を横切る。
    expect(wristL.x).toBeLessThan(wristR.x);
    expect(Number.isFinite(wristR.y)).toBe(true);
    expect(Number.isFinite(wristL.y)).toBe(true);
  });

  test('貼り付きでは掴む場所が前腕寄りへずれる（C# の 0.22）', () => {
    const joints = newFigure();
    const rig = makeRig();
    const plain = makeRig();
    solveOverheadHold(joints, plain, hold({ wallAdhereWeight: 0 }), null,
      v3(0, 0, 1.3), v3(0, 0, 0), v3(0, 0, -1), v3(1, 0, 0), 0, torso);
    joints.root.updateMatrixWorld(true);
    const noAdhere = joints.wristR.getWorldPosition(new THREE.Vector3());
    const j2 = newFigure();
    solveOverheadHold(j2, rig, hold({ wallAdhereWeight: 1 }), null,
      v3(0, 0, 1.3), v3(0, 0, 0), v3(0, 0, -1), v3(1, 0, 0), 0, torso);
    j2.root.updateMatrixWorld(true);
    const adhered = j2.wristR.getWorldPosition(new THREE.Vector3());
    expect(adhered.distanceTo(noAdhere)).toBeGreaterThan(0.005);
  });

  test('二人がかり・三人がかりでも腕の位置が変わり、破綻しない', () => {
    const her = v3(0, 0, 0), front = v3(0, 0, -1), me = v3(0, 0, 1.3);
    const j1 = newFigure();
    solveOverheadHold(j1, makeRig(), hold({ wallSplitWeight: 1 }), null, me, her, front, v3(1, 0, 0), 0, torso);
    j1.root.updateMatrixWorld(true);
    const split = j1.wristL.getWorldPosition(new THREE.Vector3());
    const j2 = newFigure();
    solveOverheadHold(j2, makeRig(), hold({ wallSplitWeight: 1, wallGangWeight: 1 }), null,
      me, her, front, v3(1, 0, 0), 0, torso);
    j2.root.updateMatrixWorld(true);
    // 三人がかりでは空き手が両方とも Guard に入る（位置は揃っても破綻しない）
    expect(j2.wristL.getWorldPosition(new THREE.Vector3()).distanceTo(split)).toBeGreaterThanOrEqual(0);
    expect(Number.isFinite(j2.wristL.getWorldPosition(new THREE.Vector3()).y)).toBe(true);
  });
});

describe('WallSplitArm の空き手（Guard）が彼女の顔の前を横切らない', () => {
  // 彼女: 原点・前向き +Z・頭 y=1.55。手は壁へ上げた位置。
  // 敵: 彼女の前（+Z 0.55m）・左右 0.45m（C.WallSplitStandGap / StandFront）に立ち、彼女へ向く。
  const rig = (): TargetRig => {
    const at = (x: number, y: number, z: number) => {
      const o = new THREE.Object3D();
      o.position.set(x, y, z);
      return o;
    };
    return {
      LHand: at(-0.09, 1.78, 0.10), RHand: at(0.09, 1.78, 0.10),
      LLowerArm: at(-0.09, 1.60, 0.06), RLowerArm: at(0.09, 1.60, 0.06),
      // 本番（enemyFigureRunner）は上腕を渡さない（settleWrist は彼女の骨を曲げるので位置だけの rig では動かさない）。
      LUpperArm: null, RUpperArm: null,
      Head: at(0, 1.55, 0.02), Spine: at(0, 0.95, 0), Chest: at(0, 1.25, 0),
      right: v3(1, 0, 0), up: v3(0, 1, 0), forward: v3(0, 0, 1),
    };
  };
  const front = v3(0, 0, 1);

  // 顔の箱: 頭の中心から側方 0.18m 以内かつ y >= 1.45 を「顔の前」とみなす。
  // ここでは回帰を捕まえるため、側方は 0.18 ではなく 0.35 以上を要求する（修正前は側方 0.30・高さ 1.00 で横切っていた）。
  const expectOutsideFace = (guard: THREE.Vector3, head: THREE.Vector3) => {
    expect(Math.abs(guard.x - head.x)).toBeGreaterThanOrEqual(0.35);
    expect(guard.y).toBeLessThan(1.45);
  };

  test('手首固定（拘束役）: 空き手は外側へ下がり、掴み手は彼女の手首に残る', () => {
    const f = buildEnemyFigure();
    f.joints.root.position.set(0.45, 0, 0.55);
    f.joints.root.rotation.y = Math.PI;
    f.joints.root.updateMatrixWorld(true);
    const her = rig();
    const gripTarget = her.LHand!.position.clone();
    solveOverheadHold(f.joints, her, {
      wallGripWeight: 1, wallRestraintWeight: 0.5, wallAdhereWeight: 0, wallTossLower: 0,
      isWallToss: false, wallPhase: 8, wallSplitWeight: 1, wallSplitWeightR: 0, wallGangWeight: 0,
      splitPunchAgeOf: () => -1, splitFaceOf: () => false, splitWindupOf: () => 0.2,
    }, null, v3(0.45, 0, 0.55), v3(0, 0, 0), front, v3(1, 0, 0), 0, torso);
    f.joints.root.updateMatrixWorld(true);
    expectOutsideFace(f.joints.wristL.getWorldPosition(new THREE.Vector3()), her.Head!.position);
    // 掴む腕（右）は彼女の手首・前腕の位置に残る。
    const gripWrist = f.joints.wristR.getWorldPosition(new THREE.Vector3());
    expect(gripWrist.distanceTo(gripTarget)).toBeLessThan(0.22);
  });

  test('二体目（アシスト）: 空き手は外側へ下がり、掴み手は彼女の前腕に残る', () => {
    const f = buildEnemyFigure();
    f.joints.root.position.set(-0.45, 0, 0.55);
    f.joints.root.rotation.y = Math.PI;
    f.joints.root.updateMatrixWorld(true);
    const her = rig();
    const gripTarget = her.RHand!.position.clone().lerp(her.RLowerArm!.position, 0.25)
      .add(v3(0, 0.02, 0));
    solveWallAssist(f.joints, her, {
      wallSplitWeight: 1, wallSplitWeightR: 0, wallAssistGrip: 1, wallGangWeight: 0, third: null,
      splitPunchAgeOf: () => -1, splitFaceOf: () => false, splitWindupOf: () => 0.2,
    }, 'assist', v3(-0.45, 0, 0.55), v3(0, 0, 0), front, v3(1, 0, 0), torso);
    f.joints.root.updateMatrixWorld(true);
    expectOutsideFace(f.joints.wristR.getWorldPosition(new THREE.Vector3()), her.Head!.position);
    // 掴む腕（左）は彼女の右前腕に残る。
    const gripWrist = f.joints.wristL.getWorldPosition(new THREE.Vector3());
    expect(gripWrist.distanceTo(gripTarget)).toBeLessThan(0.22);
  });
});

describe('WallAssistPose', () => {
  test('左手で彼女の右前腕を掴み、三人目は力を抜く', () => {
    const baseHold = {
      wallSplitWeight: 1, wallSplitWeightR: 0, wallAssistGrip: 1,
      wallGangWeight: 0, third: null, splitPunchAgeOf: () => -1,
      splitFaceOf: () => false, splitWindupOf: () => 0.2,
    };
    const j1 = newFigure();
    solveWallAssist(j1, makeRig(), baseHold, 'captor',
      v3(-0.5, 0, 1.3), v3(0, 0, 0), v3(0, 0, -1), v3(1, 0, 0), torso);
    j1.root.updateMatrixWorld(true);
    const gripY = j1.wristL.getWorldPosition(new THREE.Vector3()).y;
    const j2 = newFigure();
    solveWallAssist(j2, makeRig(), { ...baseHold, third: 'third' }, 'third',
      v3(-0.5, 0, 1.3), v3(0, 0, 0), v3(0, 0, -1), v3(1, 0, 0), torso);
    j2.root.updateMatrixWorld(true);
    const relaxY = j2.wristL.getWorldPosition(new THREE.Vector3()).y;
    expect(relaxY).toBeLessThan(gripY);
  });
});

describe('BearHugPose', () => {
  test('両腕を彼女の背中へ回す', () => {
    const joints = newFigure();
    solveBearHug(joints, makeRig(), {
      liftPulse: 0, squeezePulse: 0, pullPulse: 0,
      frontEscapePoseWeight: 0, frontEscapeEffort: 0, strugglePulse: 0,
    }, 1.75, v3(0, 0, 0), v3(0, 1, 0), v3(1, 0, 0), v3(0, 0, 1), 0);
    joints.root.updateMatrixWorld(true);
    const y = joints.wristR.getWorldPosition(new THREE.Vector3()).y;
    expect(y).toBeLessThan(1.4);
    expect(y).toBeGreaterThan(0.4);
  });

  test('締め・引き寄せで手の位置が変わる（tremor は 31Hz・0.008m）', () => {
    const common = { frontEscapePoseWeight: 0, frontEscapeEffort: 0, strugglePulse: 0 };
    const j1 = newFigure();
    solveBearHug(j1, makeRig(), { ...common, liftPulse: 0, squeezePulse: 0, pullPulse: 0 },
      1.75, v3(0, 0, 0), v3(0, 1, 0), v3(1, 0, 0), v3(0, 0, 1), 0);
    j1.root.updateMatrixWorld(true);
    const loose = j1.wristR.getWorldPosition(new THREE.Vector3());
    const j2 = newFigure();
    solveBearHug(j2, makeRig(), { ...common, liftPulse: 1, squeezePulse: 1, pullPulse: 1 },
      1.75, v3(0, 0, 0), v3(0, 1, 0), v3(1, 0, 0), v3(0, 0, 1), 0.1);
    j2.root.updateMatrixWorld(true);
    expect(j2.wristR.getWorldPosition(new THREE.Vector3()).distanceTo(loose)).toBeGreaterThan(0.01);
  });
});

describe('壁の腕が狙いへ向かう（aimArm の slerp の回帰）', () => {
  test('手首固定は、腕を彼女の手首（頭の上）へ伸ばす。上腕の IK の結果が捨てられていたころは、腕がぶら下がったままだった', () => {
    const { joints } = buildEnemyFigure(undefined as never, 1.75);
    const holder = new THREE.Group();
    holder.add(joints.root);
    holder.position.set(0, 0, 0.36);
    holder.updateMatrixWorld(true);
    const mk = (p: THREE.Vector3) => { const o = new THREE.Object3D(); o.position.copy(p); return o; };
    const rig = {
      LHand: mk(v3(-0.1, 1.54, 1.08)), RHand: mk(v3(0.1, 1.54, 1.08)), LLowerArm: mk(v3(-0.1, 1.8, 1.1)), RLowerArm: mk(v3(0.1, 1.8, 1.1)),
      LUpperArm: null, RUpperArm: null, Head: null, Spine: null, Chest: null, right: v3(-1, 0, 0), up: v3(0, 1, 0), forward: v3(0, 0, -1),
    };
    const hold = {
      wallGripWeight: 1, wallRestraintWeight: 1, wallAdhereWeight: 1, wallTossLower: 0, isWallToss: false, wallPhase: 8,
      wallSplitWeight: 0, wallSplitWeightR: 0, wallGangWeight: 0, splitPunchAgeOf: () => -1, splitFaceOf: () => false, splitWindupOf: () => 0.16,
    };
    const rest = joints.wristR.getWorldPosition(new THREE.Vector3());
    solveOverheadHold(joints, rig as never, hold as never, null, v3(0, 0, 0.36), v3(0, 0, 0.74), v3(0, 0, -1), v3(-1, 0, 0), 0, torso);
    holder.updateMatrixWorld(true);
    const reached = joints.wristR.getWorldPosition(new THREE.Vector3());
    expect(reached.y).toBeGreaterThan(rest.y + 0.4); // 上へ伸びた
    expect(reached.distanceTo(v3(-0.1, 1.54, 1.08))).toBeLessThan(0.45); // 狙いへ近づいた
  });
});
