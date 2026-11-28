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

  test('脚の左右は C# の MountLeg と同じ（Unity 右 = hipR、左 = hipL）', () => {
    // progress 0.10 では lead ≈ 0.45・trail = 0・kneel/seated = 0。
    // 敵のプリミティブ骨は VRM ではなく Unity と同じ側なので、lead と legRPitch/kneeRAngle は hipR へ入る。
    for (const [label, pitch] of [['仰向け', 0], ['うつ伏せ', Math.PI]] as const) {
      const { joints } = buildEnemyFigure();
      const holder = new THREE.Group();
      holder.rotation.set(pitch, 0, 0);
      holder.add(joints.root);
      holder.updateWorldMatrix(true, true);
      const P = (v: THREE.Vector3) => holder.localToWorld(v.clone());
      const Dir = (v: THREE.Vector3) => v.clone().applyQuaternion(holder.quaternion);
      applyGroundMount(joints, base({
        progress: 0.10,
        myRight: Dir(v3(1, 0, 0)), myForward: Dir(v3(0, 0, 1)), myUp: Dir(v3(0, 1, 0)),
        strikeTarget: P(v3(0, 1.3, 0)), herHips: P(v3(0, 0.9, 0)), herChest: P(v3(0, 1.2, 0)),
        herUpperArmL: P(v3(-0.2, 1.3, 0)), herUpperArmR: P(v3(0.2, 1.3, 0)),
        legRPitch: 50, legLPitch: -30, kneeRAngle: 80, kneeLAngle: 5,
      }));
      holder.updateWorldMatrix(true, true);
      const local = (o: THREE.Object3D) => holder.worldToLocal(o.getWorldPosition(new THREE.Vector3()));
      expect(joints.hipR.rotation.x, label).toBeGreaterThan(joints.hipL.rotation.x);
      expect(joints.kneeR.rotation.x, label).toBeGreaterThan(joints.kneeL.rotation.x);
      // swing で膝が前に出ても、敵の局所で見た左右の並びは入れ替わらない。
      expect(local(joints.kneeR).x - local(joints.kneeL).x, label).toBeGreaterThan(0);
      expect(local(joints.ankleR).x - local(joints.ankleL).x, label).toBeGreaterThan(0);
    }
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

describe('馬乗りの脚は彼女の胴を跨ぎ、脛を後ろへ畳む（脛が胸・顔を横切る回帰）', () => {
  // 彼女の胴（enemyFigure.ts の Torso カプセル）の半径。halfWidth = h * 0.106。
  const H = 1.75;
  const TORSO_HALF_WIDTH = H * 0.106;
  // 彼女の胴の中心線。ローカル（ホルダー）座標では鉛直で、herHips → herChest。
  const HER_HIPS = v3(0, 0.9, 0);
  const HER_CHEST = v3(0, 1.2, 0);
  const HER_FACE = v3(0, 1.3, 0); // strikeTarget（顔）
  const STAGES = [MountBeat.Mount, MountBeat.Roll, MountBeat.Windup,
    MountBeat.Strike, MountBeat.Recover, MountBeat.Dismount];

  const mount = (stage: MountBeat, pitch: number) => {
    const { joints } = buildEnemyFigure();
    const holder = new THREE.Group();
    holder.rotation.set(pitch, 0, 0);
    holder.add(joints.root);
    holder.updateWorldMatrix(true, true);
    const P = (v: THREE.Vector3) => holder.localToWorld(v.clone());
    const Dir = (v: THREE.Vector3) => v.clone().applyQuaternion(holder.quaternion);
    applyGroundMount(joints, base({
      stage,
      // Mount は跨ぎ切ったところ、Dismount は降り始め（t = 0）でまだ脚が乗っている。
      progress: stage === MountBeat.Mount ? 1 : stage === MountBeat.Dismount ? 0 : 0.5,
      myPos: P(v3(0, 0, 0)),
      myRight: Dir(v3(1, 0, 0)), myForward: Dir(v3(0, 0, -1)), myUp: Dir(v3(0, 1, 0)),
      strikeTarget: P(HER_FACE), herHips: P(HER_HIPS), herChest: P(HER_CHEST),
      herUpperArmL: P(v3(-0.2, 1.3, 0)), herUpperArmR: P(v3(0.2, 1.3, 0)),
    }));
    holder.updateWorldMatrix(true, true);
    const local = (o: THREE.Object3D) => holder.worldToLocal(o.getWorldPosition(new THREE.Vector3()));
    const foot = (ankle: THREE.Object3D) => {
      const mesh = ankle.getObjectByName('Foot');
      if (!mesh) throw new Error('Foot がない');
      return local(mesh);
    };
    return { joints, local, foot };
  };

  // 彼女の正中面（herHips → herChest の線を含み、myRight に垂直な面）からの左右の隔たり。
  // このローカル座標では彼女の胴は x = 0 に立っている。
  const lateral = (p: THREE.Vector3) => Math.abs(p.x - HER_HIPS.x);
  // 彼女の股元より前（顔側、-myForward 側）へ出た量。myForward = (0, 0, -1)。
  const inFront = (p: THREE.Vector3, hips: THREE.Vector3) => p.clone().sub(hips).dot(v3(0, 0, -1));

  for (const stage of STAGES) {
    for (const [pose, pitch] of [['仰向け', 0], ['うつ伏せ', Math.PI]] as const) {
      test(`${MountBeat[stage]}・${pose}: 膝・足首・足は彼女の胴の半幅より外、足首は膝より下で胸・顔より上に来ない`, () => {
        const { joints, local, foot } = mount(stage, pitch);
        const hipsLocal = local(joints.hips);
        const legs = [
          ['右', local(joints.kneeR), local(joints.ankleR), foot(joints.ankleR)],
          ['左', local(joints.kneeL), local(joints.ankleL), foot(joints.ankleL)],
        ] as const;
        for (const [label, knee, ankle, footPoint] of legs) {
          // 膝・足首・足は彼女の胴の半幅より外（彼女の正中面から見て外股）。
          expect(lateral(knee), `${label}膝`).toBeGreaterThan(TORSO_HALF_WIDTH);
          expect(lateral(ankle), `${label}足首`).toBeGreaterThan(TORSO_HALF_WIDTH);
          expect(lateral(footPoint), `${label}足`).toBeGreaterThan(TORSO_HALF_WIDTH);
          // 脛は後ろ（-myForward）へ畳む。膝より上へ跳ね上げない。
          expect(ankle.y, `${label}足首は膝より下`).toBeLessThan(knee.y);
          expect(inFront(ankle, hipsLocal), `${label}足首は股元より後ろ`).toBeLessThan(0);
          expect(inFront(footPoint, hipsLocal), `${label}足は股元より後ろ`).toBeLessThan(0);
          // 足首は彼女の胸（0, 1.2, 0）・顔（0, 1.3, 0）より上に来ない。
          expect(ankle.y, `${label}足首は胸より下`).toBeLessThan(HER_CHEST.y);
          expect(ankle.y, `${label}足首は顔より下`).toBeLessThan(HER_FACE.y);
        }
        // 左右が入れ替わらない（右 = +x 側、左 = -x 側）。
        expect(local(joints.ankleR).x).toBeGreaterThan(0);
        expect(local(joints.ankleL).x).toBeLessThan(0);
      });
    }
  }
});
