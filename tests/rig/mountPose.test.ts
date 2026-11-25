// EnemyFigure.Mount.cs の移植のテスト。期待値は C# の式・定数から出した。
import * as THREE from 'three';
import { describe, expect, test } from 'vitest';
import { buildEnemyFigure } from '../../src/rig/enemyFigure';
import { applyGroundMount, MountBeat, type MountInput } from '../../src/rig/mountPose';
import { v3 } from '../../src/unity/math';

const D = Math.PI / 180;
const right = v3(1, 0, 0), forward = v3(0, 0, -1), up = v3(0, 1, 0);

const base = (over: Partial<MountInput> = {}): MountInput => ({
  stage: MountBeat.Mount, progress: 0.6, side: 1, leftPunch: false,
  cock: 0, drive: 0, strugglePulse: 0, nextArmWindup: 0, armWindup: 0,
  escaped: false, shoulderRoll: 0, rollLeftShoulder: false,
  rollPhase: () => 0, strikeTarget: v3(0, 1.3, 0),
  herHips: v3(0, 0.9, 0), herChest: v3(0, 1.2, 0),
  herUpperArmL: v3(-0.2, 1.3, 0), herUpperArmR: v3(0.2, 1.3, 0),
  time: 0, myPos: v3(0, 0, 1), myRight: right, myForward: forward, myUp: up,
  baseHips: v3(0, 0.9, 0), torsoPitch: 0, torsoYaw: 0, torsoRoll: 0,
  legRPitch: 0, legLPitch: 0, kneeRAngle: 10, kneeLAngle: 10,
  setWeaponVisible() {},
  ...over,
});

const run = (input: MountInput) => {
  const { joints } = buildEnemyFigure();
  joints.root.updateMatrixWorld(true);
  applyGroundMount(joints, input);
  joints.root.updateMatrixWorld(true);
  return joints;
};

describe('馬乗りの腰・胸（ApplyGroundMount）', () => {
  test('Approach では何もしない', () => {
    const joints = run(base({ stage: MountBeat.Approach }));
    expect(joints.hips.position.distanceTo(v3(0, 0.9, 0))).toBeLessThan(0.01);
  });

  test('Mount では腰が沈み（0.48→0.39）、胸が前へ倒れる（53°→32°）', () => {
    const early = run(base({ progress: 0.35 }));
    const late = run(base({ progress: 0.95 }));
    // progress 0.35 では kneel ≈ 0.13 なので、まだ腰は高い（C# の補間どおり）
    expect(early.hips.position.y).toBeLessThan(0.9);
    expect(late.hips.position.y).toBeLessThan(early.hips.position.y);
    expect(late.hips.position.y).toBeCloseTo(0.39, 1);
    // 胸の前傾は kneel と seated の両方で決まる。序盤は基本姿勢に近く、終盤は 32° へ寄る
    expect(late.chest.rotation.x).toBeGreaterThan(early.chest.rotation.x);
  });

  test('突きの溜め・振り抜き・もがきで上体のひねりが変わる', () => {
    const cock = run(base({ cock: 1 }));
    const drive = run(base({ drive: 1 }));
    expect(cock.chest.rotation.y).toBeGreaterThan(0);
    expect(drive.chest.rotation.y).toBeLessThan(0);
    const struggle = run(base({ strugglePulse: 1, time: 0.03 }));
    expect(Number.isFinite(struggle.chest.rotation.y)).toBe(true);
  });

  test('振りほどかれると上体が跳ね上がる（knockArc = sin(πt)）', () => {
    const normal = run(base({ stage: MountBeat.Dismount, progress: 0.5 }));
    const knocked = run(base({ stage: MountBeat.Dismount, progress: 0.5, escaped: true }));
    expect(knocked.chest.rotation.x).not.toBeCloseTo(normal.chest.rotation.x, 5);
  });
});

describe('馬乗りの脚・腕', () => {
  test('両膝を開いて脛を後ろへ畳む（膝 0〜132°）', () => {
    const joints = run(base({ progress: 1 }));
    expect(joints.hipR.quaternion.angleTo(new THREE.Quaternion())).toBeGreaterThan(0.1);
    expect(joints.kneeR.rotation.x).toBeGreaterThan(0);
    expect(joints.kneeR.rotation.x).toBeLessThan(132 * D + 0.01);
    expect(joints.ankleR.rotation.x).toBeCloseTo(-12 * D, 5);
  });

  test('拳を振りかぶってから頬の外側を通って当てる（Strike）', () => {
    const cock = run(base({ armWindup: 1 }));
    const strike = run(base({ stage: MountBeat.Strike, drive: 1 }));
    cock.root.updateMatrixWorld(true);
    strike.root.updateMatrixWorld(true);
    expect(cock.wristR.getWorldPosition(new THREE.Vector3()).distanceTo(
      strike.wristR.getWorldPosition(new THREE.Vector3()))).toBeGreaterThan(0.01);
  });

  test('転がすときは肩と胸を掴む方へ手を寄せる', () => {
    const normal = run(base({ progress: 1 }));
    const rolling = run(base({
      stage: MountBeat.Roll, progress: 0.4,
      rollPhase: (a, b) => (a === 0 ? 1 : 0),
      shoulderRoll: 0.5,
    }));
    normal.root.updateMatrixWorld(true);
    rolling.root.updateMatrixWorld(true);
    expect(normal.wristR.getWorldPosition(new THREE.Vector3()).distanceTo(
      rolling.wristR.getWorldPosition(new THREE.Vector3()))).toBeGreaterThan(0.01);
  });

  test('武器を隠す', () => {
    let visible = true;
    run(base({ setWeaponVisible: v => { visible = v; } }));
    expect(visible).toBe(false);
  });
});

describe('馬乗りの姿勢は親が回っていても同じ形になる（world → local の取り違えの回帰）', () => {
  const holderOf = (yaw: number) => {
    const holder = new THREE.Group();
    holder.position.set(-5.3, 0, 0.1);
    holder.rotation.set(0, yaw, 0);
    holder.updateWorldMatrix(true, true);
    return holder;
  };
  const measure = (yaw: number) => {
    const { joints } = buildEnemyFigure();
    const holder = holderOf(yaw);
    holder.add(joints.root);
    holder.updateWorldMatrix(true, true);
    const P = (v: THREE.Vector3) => holder.localToWorld(v.clone());
    const Dir = (v: THREE.Vector3) => v.clone().applyQuaternion(holder.quaternion);
    applyGroundMount(joints, base({
      stage: MountBeat.Strike, progress: 0.5, drive: 0.6, cock: 0.3, strikeTarget: P(v3(0.1, 0.9, 0.5)),
      herHips: P(v3(0, 0.4, 0.5)), herChest: P(v3(0, 0.6, 0.55)), herUpperArmL: P(v3(-0.2, 0.7, 0.5)), herUpperArmR: P(v3(0.2, 0.7, 0.5)),
      myPos: P(v3(0, 0, 0)), myRight: Dir(v3(1, 0, 0)), myForward: Dir(v3(0, 0, 1)), myUp: Dir(v3(0, 1, 0)),
    }));
    holder.updateWorldMatrix(true, true);
    const local = (n: THREE.Object3D) => holder.worldToLocal(n.getWorldPosition(new THREE.Vector3()));
    return { wristL: local(joints.wristL), wristR: local(joints.wristR), kneeL: local(joints.kneeL), kneeR: local(joints.kneeR) };
  };

  test('敵の局所で測った手首・膝の位置が、親の向きによらず同じ', () => {
    const base0 = measure(0);
    for (const yaw of [-Math.PI / 2, 1.1, Math.PI]) {
      const r = measure(yaw);
      for (const k of ['wristL', 'wristR', 'kneeL', 'kneeR'] as const) {
        expect(r[k].distanceTo(base0[k])).toBeLessThan(0.02);
      }
    }
  });
});
