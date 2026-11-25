// Unity 互換の数学と UTransform（x 反転の境界）のテスト。期待値は Unity の定義から出した。
import * as THREE from 'three';
import { describe, expect, test } from 'vitest';
import {
  Vec, angleAxis, angleBetween, cross, euler, fromToRotation, lookRotation, projectOnPlane, quatAngle, reflect,
  rotate, rotateTowards, signedAngle, v3,
} from '../../src/unity/math';
import { UTransform } from '../../src/unity/transform';

const closeV = (a: THREE.Vector3, b: THREE.Vector3, d = 1e-6) => expect(a.distanceTo(b)).toBeLessThan(d);

describe('Unity 互換の数学', () => {
  test('Cross(up, forward) = right（Unity の左手系の定義）', () => {
    closeV(cross(Vec.up(), Vec.forward()), Vec.right());
    closeV(cross(Vec.forward(), Vec.right()), Vec.up());
  });

  test('SignedAngle(forward, right, up) = +90、逆は −90', () => {
    expect(signedAngle(Vec.forward(), Vec.right(), Vec.up())).toBeCloseTo(90);
    expect(signedAngle(Vec.right(), Vec.forward(), Vec.up())).toBeCloseTo(-90);
  });

  test('Angle は 0..180 度', () => {
    expect(angleBetween(Vec.right(), Vec.left())).toBeCloseTo(180);
    expect(angleBetween(Vec.right(), v3())).toBe(0);
  });

  test('AngleAxis(90, up) で forward が right へ回る', () => {
    closeV(rotate(angleAxis(90, Vec.up()), Vec.forward()), Vec.right());
    closeV(rotate(angleAxis(90, Vec.right()), Vec.up()), Vec.forward());
    closeV(rotate(angleAxis(-90, Vec.right()), Vec.up()), Vec.back());
  });

  test('Euler は Z → X → Y の順（q = qY · qX · qZ）', () => {
    // Euler(0, 90, 0) * forward = right
    closeV(rotate(euler(0, 90, 0), Vec.forward()), Vec.right());
    // Euler(90, 90, 0) * forward: X で forward→(0,-1,0)... Unity は X が先: forward を X 軸まわり 90° → down、Y 軸まわり 90° では down のまま
    closeV(rotate(euler(90, 90, 0), Vec.forward()), Vec.down());
    // 順序を入れ替えると違う答えになる（Y を先に回すと right → X 軸まわりでは動かない）
    closeV(rotate(angleAxis(90, Vec.up()).multiply(angleAxis(90, Vec.right())), Vec.forward()), Vec.down());
    closeV(rotate(angleAxis(90, Vec.right()).multiply(angleAxis(90, Vec.up())), Vec.forward()), Vec.right());
  });

  test('LookRotation(right) で forward が right を向く。up は保たれる', () => {
    const q = lookRotation(Vec.right());
    closeV(rotate(q, Vec.forward()), Vec.right());
    closeV(rotate(q, Vec.up()), Vec.up());
    const q2 = lookRotation(v3(0, 0, 1), v3(1, 0, 0));
    closeV(rotate(q2, Vec.up()), Vec.right());
  });

  test('FromToRotation は from を to へ回す', () => {
    const q = fromToRotation(Vec.forward(), v3(1, 1, 0));
    closeV(rotate(q, Vec.forward()), v3(1, 1, 0).normalize());
  });

  test('ProjectOnPlane・Reflect', () => {
    closeV(projectOnPlane(v3(1, 2, 3), Vec.up()), v3(1, 0, 3));
    closeV(reflect(v3(1, -1, 0), Vec.up()), v3(1, 1, 0));
  });

  test('RotateTowards は最大角で止まる', () => {
    const a = new THREE.Quaternion();
    const b = angleAxis(90, Vec.up());
    expect(quatAngle(a, rotateTowards(a, b, 30))).toBeCloseTo(30, 3);
    expect(quatAngle(a, rotateTowards(a, b, 120))).toBeCloseTo(90, 3);
  });
});

describe('UTransform（x を反転して Unity 空間で読み書きする）', () => {
  const make = () => {
    const root = new THREE.Object3D();
    const a = new THREE.Object3D(); a.position.set(0.5, 1, 0); root.add(a);
    const b = new THREE.Object3D(); b.position.set(0, 1, 0.3); a.add(b);
    root.updateMatrixWorld(true);
    return { root, a, b };
  };

  test('位置は x が反転して見える（three.js の +X = Unity の −X）', () => {
    const { a } = make();
    closeV(UTransform.of(a).position, v3(-0.5, 1, 0));
    closeV(UTransform.of(a).localPosition, v3(-0.5, 1, 0));
  });

  test('向き: 根は +Z を向き、右は Unity の +X', () => {
    const { root } = make();
    const t = UTransform.of(root);
    closeV(t.forward, Vec.forward());
    closeV(t.right, Vec.right());
    closeV(t.up, Vec.up());
  });

  test('Unity の Euler(0, 90, 0) で根を回すと、forward が Unity の +X へ向く', () => {
    const { root } = make();
    const t = UTransform.of(root);
    t.rotation = euler(0, 90, 0);
    closeV(t.forward, Vec.right());
    closeV(t.right, Vec.back()); // 右（+X）は −Z（後ろ）へ回る
    // three.js 側の実体では、forward (+Z) が −X へ向いている（鏡像）
    closeV(new THREE.Vector3(0, 0, 1).applyQuaternion(root.quaternion), v3(-1, 0, 0));
  });

  test('位置・回転を書いて読み戻せる（親が回っていても）', () => {
    const { root, a, b } = make();
    UTransform.of(root).rotation = euler(10, 40, -20);
    const tb = UTransform.of(b);
    const p = v3(0.3, 0.7, -0.2), q = euler(15, -30, 45);
    tb.position = p;
    tb.rotation = q;
    closeV(tb.position, p, 1e-5);
    expect(quatAngle(tb.rotation, q)).toBeLessThan(1e-3);
    // 親（a）はそのまま
    closeV(UTransform.of(a).localPosition, v3(-0.5, 1, 0));
  });

  test('ローカル回転は親の向きと合成される', () => {
    const { a, b } = make();
    const ta = UTransform.of(a), tb = UTransform.of(b);
    ta.rotation = euler(0, 90, 0);
    tb.localRotation = euler(30, 0, 0);
    const expected = ta.rotation.multiply(euler(30, 0, 0));
    expect(quatAngle(tb.rotation, expected)).toBeLessThan(1e-4);
  });

  test('座標変換: InverseTransformPoint と TransformPoint は逆', () => {
    const { b } = make();
    const t = UTransform.of(b);
    const w = v3(0.2, 0.9, 0.1);
    closeV(t.transformPoint(t.inverseTransformPoint(w)), w, 1e-5);
    closeV(t.inverseTransformDirection(t.transformDirection(Vec.right())), Vec.right(), 1e-5);
  });

  test('同じ Object3D には同じ UTransform（Map のキーに使える）', () => {
    const { a } = make();
    expect(UTransform.of(a)).toBe(UTransform.of(a));
    expect(UTransform.of(null)).toBeNull();
  });

  test('階層: IsChildOf・Find・childCount', () => {
    const { root, a, b } = make();
    a.name = 'A'; b.name = 'B';
    expect(UTransform.of(b).isChildOf(UTransform.of(root))).toBe(true);
    expect(UTransform.of(root).isChildOf(UTransform.of(b))).toBe(false);
    expect(UTransform.of(root).find('B')).toBe(UTransform.of(b));
    expect(UTransform.of(a).childCount).toBe(1);
    expect(UTransform.of(a).getChild(0)).toBe(UTransform.of(b));
  });
});
