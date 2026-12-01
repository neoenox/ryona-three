// BearHugPose.BracePlayerArm の移植テスト。実モデルと同じ階層の骨で、彼女の手が拘束役の胸へ向かうことを確かめる。
import * as THREE from 'three';
import { describe, expect, test } from 'vitest';
import { braceBearHugArms } from '../../src/rig/bearHugBrace';
import { buildSkeleton } from './skeleton';

const env = { squeeze: 0, struggle: 0, yank: 0, waiting: 0, height: 1.75 };
const forward = new THREE.Vector3(0, 0, 1);

const setup = () => {
  const sk = buildSkeleton();
  const chest = new THREE.Object3D();
  chest.position.set(0, 1.20, 0.55); // 敵は彼女と向かい合う（forward = +Z の彼女の正面）
  sk.root.add(chest);
  sk.root.updateMatrixWorld(true);
  return { sk, chest };
};

describe('羽交い締めの腕の接触', () => {
  test('手を拘束役の胸へ寄せ、左右を交差させない', () => {
    const { sk, chest } = setup();
    const goal = new THREE.Vector3(0.078 * env.height, 1.20 + 0.073 * env.height, 0.55 - 0.055 * env.height);
    const before = sk.rig.LHand!.node.getWorldPosition(new THREE.Vector3()).distanceTo(goal);

    braceBearHugArms(sk.rig, chest, forward, env);
    sk.root.updateMatrixWorld(true);
    const handL = sk.rig.LHand!.node.getWorldPosition(new THREE.Vector3());
    const handR = sk.rig.RHand!.node.getWorldPosition(new THREE.Vector3());
    expect(handL.distanceTo(goal)).toBeLessThan(before);
    expect(handL.x).toBeGreaterThan(0);
    expect(handR.x).toBeLessThan(0);
    expect(Number.isFinite(handL.y) && Number.isFinite(handR.y)).toBe(true);
  });

  test('締め付けが強いほど手が上へ移る', () => {
    const loose = setup();
    braceBearHugArms(loose.sk.rig, loose.chest, forward, env);
    loose.sk.root.updateMatrixWorld(true);
    const tight = setup();
    braceBearHugArms(tight.sk.rig, tight.chest, forward, { ...env, squeeze: 1 });
    tight.sk.root.updateMatrixWorld(true);
    expect(tight.sk.rig.LHand!.node.getWorldPosition(new THREE.Vector3()).y)
      .toBeGreaterThan(loose.sk.rig.LHand!.node.getWorldPosition(new THREE.Vector3()).y);
  });
});
