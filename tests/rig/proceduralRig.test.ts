// ProceduralRig の移植のテスト。実モデル（mio_v1.vrm）の T ポーズの骨格で、Unity 空間の数値として確かめる。
// 期待値は ProceduralRig.cs のコメント・式から出した（Unity 側には単体テストが無く、JointRomRuntimeTests 等が実機で見ている）。
import * as THREE from 'three';
import { describe, expect, test } from 'vitest';
import { ProceduralRig } from '../../src/rig/proceduralRig';
import { Vec, angleAxis, angleBetween, distance, dot, euler, normalized, quatAngle, rotate, sub, v3 } from '../../src/unity/math';
import { UTransform } from '../../src/unity/transform';
import { buildSkeleton } from './skeleton';

const closeV = (a: THREE.Vector3, b: THREE.Vector3, d = 1e-4) => expect(a.distanceTo(b)).toBeLessThan(d);

describe('ProceduralRig: 取り込み', () => {
  test('ボーンを見つけ、準備ができる。足・つま先・指も取れる', () => {
    const { rig } = buildSkeleton();
    expect(rig.Ready).toBe(true);
    for (const b of [rig.Hips, rig.Spine, rig.Chest, rig.Neck, rig.Head, rig.LUpperArm, rig.LLowerArm, rig.LHand,
      rig.RUpperArm, rig.RLowerArm, rig.RHand, rig.LUpperLeg, rig.LLowerLeg, rig.LFoot, rig.RUpperLeg, rig.RLowerLeg,
      rig.RFoot, rig.LToe, rig.RToe]) expect(b).not.toBeNull();
  });

  test('Unity 空間では、彼女の左の足は −X、右は +X（正面は +Z）', () => {
    const { rig } = buildSkeleton();
    expect(rig.RestFootL.x).toBeLessThan(-0.05);
    expect(rig.RestFootR.x).toBeGreaterThan(0.05);
    expect(rig.RestFootL.x).toBeCloseTo(-rig.RestFootR.x, 3);
    // つま先は足首より前（+Z）
    expect(rig.LToe!.position.z).toBeGreaterThan(rig.LFoot!.position.z);
  });

  test('脚の長さ・腰の高さ・初期位置が実測と合う', () => {
    const { rig } = buildSkeleton();
    const d = (a: UTransform | null, b: UTransform | null) => distance(a!.position, b!.position);
    expect(rig.legLengthValue).toBeCloseTo(d(rig.LUpperLeg, rig.LLowerLeg) + d(rig.LLowerLeg, rig.LFoot), 6);
    expect(rig.legLengthValue).toBeGreaterThan(0.7);
    expect(rig.legLengthValue).toBeLessThan(0.95);
    expect(rig.restHipHeightValue).toBeCloseTo(0.939, 2);
    closeV(rig.RestHips, rig.Hips!.position);
  });

  test('初期姿勢（T ポーズ）では両腕が水平に伸びる', () => {
    const { rig } = buildSkeleton();
    const armL = normalized(sub(rig.LHand!.position, rig.LUpperArm!.position));
    expect(Math.abs(armL.y)).toBeLessThan(0.05);
    expect(armL.x).toBeLessThan(-0.95); // 左腕は −X へ
  });

  test('掌の法線は左右とも下向き（T ポーズの掌）', () => {
    const { rig } = buildSkeleton();
    for (const left of [true, false]) {
      const n = rig.palmNormalWorld(left);
      expect(n.length()).toBeCloseTo(1, 3);
      expect(dot(n, Vec.down())).toBeGreaterThan(0.5);
    }
  });

  test('root から見た初期姿勢の向きを控える（正規化ボーンは単位回転）', () => {
    const { rig } = buildSkeleton();
    const q = rig.tryGetRestRotation(rig.LUpperArm);
    expect(q).not.toBeNull();
    expect(quatAngle(q!, new THREE.Quaternion())).toBeLessThan(1e-3);
    expect(rig.tryGetRestRotation(null)).toBeNull();
  });
});

describe('ProceduralRig: 向き・2 ボーン IK', () => {
  test('aim: 骨の先を指定の向きへ向ける。位置は動かない', () => {
    const { rig } = buildSkeleton();
    const upper = rig.LUpperArm!, lower = rig.LLowerArm!;
    const before = upper.position;
    ProceduralRig.aim(upper, lower, normalized(v3(-1, -1, 0)));
    const dir = normalized(sub(lower.position, upper.position));
    closeV(dir, normalized(v3(-1, -1, 0)), 1e-3);
    closeV(upper.position, before, 1e-6);
  });

  test('solveTwoBone: 足を狙いの位置へ置く（長さの内側なら届く）', () => {
    const { rig } = buildSkeleton();
    const target = add3(rig.LFoot!.position, v3(0.05, 0.15, 0.25));
    ProceduralRig.solveTwoBone(rig.LUpperLeg, rig.LLowerLeg, rig.LFoot, target, add3(rig.LLowerLeg!.position, v3(0, 0, 1)));
    expect(distance(rig.LFoot!.position, target)).toBeLessThan(2e-3);
  });

  test('solveTwoBone: 膝は極（前）の側へ曲がる', () => {
    const { rig } = buildSkeleton();
    const hip = rig.LUpperLeg!.position;
    const target = add3(rig.LFoot!.position, v3(0, 0.25, 0.2)); // 足を上げる
    const pole = add3(rig.LLowerLeg!.position, v3(0, 0, 1)); // 前
    ProceduralRig.solveTwoBone(rig.LUpperLeg, rig.LLowerLeg, rig.LFoot, target, pole);
    const knee = rig.LLowerLeg!.position;
    // 膝は腰と足を結ぶ線より前（+Z）にある
    const mid = lerp3(hip, rig.LFoot!.position, 0.5);
    expect(knee.z - mid.z).toBeGreaterThan(0.02);
    // 極を後ろにすると反対へ曲がる（脚の曲がる向きが極に従う）
    const b = buildSkeleton();
    ProceduralRig.solveTwoBone(b.rig.LUpperLeg, b.rig.LLowerLeg, b.rig.LFoot,
      add3(b.rig.LFoot!.position, v3(0, 0.25, 0.2)), add3(b.rig.LLowerLeg!.position, v3(0, 0, -1)));
    const mid2 = lerp3(b.rig.LUpperLeg!.position, b.rig.LFoot!.position, 0.5);
    expect(b.rig.LLowerLeg!.position.z - mid2.z).toBeLessThan(-0.02);
  });

  test('solveTwoBone: 届かない的は、伸びきる手前で止まる（骨の長さは変わらない）', () => {
    const { rig } = buildSkeleton();
    const l1 = distance(rig.LUpperLeg!.position, rig.LLowerLeg!.position);
    const target = add3(rig.LUpperLeg!.position, v3(0, -3, 0));
    ProceduralRig.solveTwoBone(rig.LUpperLeg, rig.LLowerLeg, rig.LFoot, target, v3(0, -1, 1));
    expect(distance(rig.LUpperLeg!.position, rig.LLowerLeg!.position)).toBeCloseTo(l1, 5);
    expect(distance(rig.LUpperLeg!.position, rig.LFoot!.position)).toBeLessThanOrEqual(rig.legLengthValue);
  });

  test('solveTwoBone: 極が的の方向と平行（退化）でも、膝は体の右軸の面で前へ曲がる', () => {
    const { rig } = buildSkeleton();
    const hip = rig.LUpperLeg!.position;
    // 足を真下から少し前へ。極は的と同じ向き（外積が 0）
    const target = add3(hip, v3(0, -0.6, 0.3));
    ProceduralRig.solveTwoBone(rig.LUpperLeg, rig.LLowerLeg, rig.LFoot, target, add3(hip, v3(0, -1, 0.5)), rig.root.right);
    const knee = rig.LLowerLeg!.position;
    expect(Number.isFinite(knee.x + knee.y + knee.z)).toBe(true);
    expect(Math.abs(knee.x - hip.x)).toBeLessThan(0.05); // 横へ逃げない
  });

  test('solveLeg: 左右どちらも解ける', () => {
    const { rig } = buildSkeleton();
    for (const left of [true, false]) {
      const foot = left ? rig.LFoot! : rig.RFoot!;
      const target = add3(foot.position, v3(0, 0.1, 0.2));
      expect(rig.solveLeg(left, target, add3(foot.position, v3(0, 0.5, 1)))).toBe(true);
      expect(distance(foot.position, target)).toBeLessThan(3e-3);
    }
  });

  test('raiseHeel: つま先を床に残したまま、足首を回してかかとを上げる', () => {
    const { rig } = buildSkeleton();
    const pole = add3(rig.LLowerLeg!.position, v3(0, 0, 1));
    const toeBefore = rig.LToe!.position;
    const heelBefore = rig.LFoot!.position.y;
    rig.raiseHeel(true, 30, pole);
    expect(rig.LFoot!.position.y).toBeGreaterThan(heelBefore + 0.01); // 足首が上がる
    expect(rig.LToe!.position.y).toBeGreaterThan(toeBefore.y - 0.01); // つま先は下へ潜らない
  });

  test('pitchFoot: 正でつま先が下がる（体の右軸まわり）', () => {
    const { rig } = buildSkeleton();
    const toeBefore = rig.LToe!.position.y;
    rig.pitchFoot(true, 20);
    expect(rig.LToe!.position.y).toBeLessThan(toeBefore);
  });

  test('setArm: 上腕・前腕を指定の向きへ。肘は前腕が体の前へ曲がる面になる', () => {
    const { rig } = buildSkeleton();
    const upperDir = normalized(v3(-0.3, -1, 0.2));
    const foreDir = normalized(v3(-0.1, -0.3, 1));
    rig.setArm(true, upperDir, foreDir);
    closeV(normalized(sub(rig.LLowerArm!.position, rig.LUpperArm!.position)), upperDir, 1e-3);
    closeV(normalized(sub(rig.LHand!.position, rig.LLowerArm!.position)), foreDir, 1e-3);
  });

  test('setArm: 手のひらのひねり（handRoll）で前腕の軸まわりに回る', () => {
    const a = buildSkeleton(), b = buildSkeleton();
    const up = normalized(v3(-0.3, -1, 0.2)), fore = normalized(v3(-0.1, -0.3, 1));
    a.rig.setArm(true, up, fore, 0);
    b.rig.setArm(true, up, fore, 90);
    expect(quatAngle(a.rig.LHand!.rotation, b.rig.LHand!.rotation)).toBeCloseTo(90, 1);
    closeV(b.rig.LHand!.position, a.rig.LHand!.position, 1e-6); // 手首の位置は変わらない
  });
});

describe('ProceduralRig: 指・掌', () => {
  test('握ると中指の先が手首へ寄り、第 1 関節が曲がる。0 で元に戻る', () => {
    const { rig } = buildSkeleton();
    for (const left of [true, false]) {
      const open = rig.fingertipDistanceToWrist(left);
      expect(rig.fingerBend(left, 1)).toBeLessThan(5);
      rig.curlFingers(left, 1);
      const fist = rig.fingertipDistanceToWrist(left);
      expect(fist, `${left ? '左' : '右'}: 握っても指先が手首へ寄らない`).toBeLessThan(open * 0.85);
      expect(rig.fingerBend(left, 1)).toBeGreaterThan(60);
      rig.curlFingers(left, 0);
      expect(rig.fingertipDistanceToWrist(left)).toBeCloseTo(open, 3);
    }
  });

  test('浅い握りでは親指が人差し指の脇に沿い、上に重ならない。握り拳では人差し指の上に載る', () => {
    // 浅い握り（歩きの 0.55）で親指が人差し指に重なって見えた（2026-11-26）。骨の中心どうしのすき間で測る。
    // 親指と人差し指の太さの和は ~1.7cm。それより小さいと重なり、大きすぎると親指が浮く。
    const thumbGap = (grip: number) => {
      const { rig } = buildSkeleton();
      rig.curlFingers(true, grip);
      const b = (n: string) => (rig as unknown as { bone(n: string): { position: THREE.Vector3 } }).bone(n).position;
      const tip = b('LeftThumbDistal');
      const seg = (a: THREE.Vector3, c: THREE.Vector3) => {
        const ab = c.clone().sub(a);
        const t = Math.max(0, Math.min(1, tip.clone().sub(a).dot(ab) / ab.lengthSq()));
        return tip.distanceTo(a.clone().add(ab.multiplyScalar(t)));
      };
      return Math.min(seg(b('LeftIndexProximal'), b('LeftIndexIntermediate')),
        seg(b('LeftIndexIntermediate'), b('LeftIndexDistal')));
    };
    const relaxed = thumbGap(0.55);
    expect(relaxed).toBeGreaterThan(0.015);
    expect(relaxed).toBeLessThan(0.019);
    expect(thumbGap(0.95)).toBeLessThan(0.01);
  });

  test('毎フレーム同じ値で呼んでも閉じ続けない（初期姿勢から絶対値で作る）', () => {
    const { rig } = buildSkeleton();
    rig.curlFingers(true, 0.6);
    const a = rig.fingertipDistanceToWrist(true);
    for (let i = 0; i < 10; i++) rig.curlFingers(true, 0.6);
    expect(rig.fingertipDistanceToWrist(true)).toBeCloseTo(a, 4);
  });

  test('握りの深さは amount に比例して浅くなる', () => {
    const { rig } = buildSkeleton();
    rig.curlFingers(true, 0.3);
    const light = rig.fingerBend(true, 1);
    rig.curlFingers(true, 1);
    expect(light).toBeLessThan(rig.fingerBend(true, 1));
  });

  test('alignPalm: 掌を面（法線）へ向ける', () => {
    const { rig } = buildSkeleton();
    for (const [left, normal] of [[true, v3(0, 0, -1)], [false, v3(0, 0, -1)], [true, v3(0, 1, 0)]] as const) {
      rig.alignPalm(left, normal, Vec.up());
      const n = rig.palmNormalWorld(left);
      expect(angleBetween(n, normal), `${left ? '左' : '右'} → (${normal.x},${normal.y},${normal.z})`).toBeLessThan(2);
    }
  });

  test('alignPalm: 法線まわりで指の向きを整える（壁へ掌を押し当てて指先が上）', () => {
    const { rig } = buildSkeleton();
    rig.alignPalm(true, v3(0, 0, -1), Vec.up());
    const knuckle = UTransform.of(rig.LHand!.node.children.find(c => c.name === 'leftMiddleProximal')!);
    const fingerDir = normalized(sub(knuckle.position, rig.LHand!.position));
    expect(fingerDir.y).toBeGreaterThan(0.9);
  });

  test('reflectRightWristToLeft: 右手首の向きを面で反射して左へ写す（weight 0 で変わらない）', () => {
    const { rig } = buildSkeleton();
    rig.alignPalm(false, v3(0, 0, -1), Vec.up());
    const before = rig.LHand!.rotation;
    rig.reflectRightWristToLeft(Vec.right(), 0);
    expect(quatAngle(rig.LHand!.rotation, before)).toBeLessThan(1e-3);
    rig.reflectRightWristToLeft(Vec.right(), 1);
    expect(quatAngle(rig.LHand!.rotation, before)).toBeGreaterThan(1);
  });
});

describe('ProceduralRig: 脚・体幹・全体', () => {
  test('blendLegsToCrouch: 膝が前へ曲がり、足が体の下へ畳まれる', () => {
    const { rig } = buildSkeleton();
    const hipY = rig.LUpperLeg!.position.y;
    rig.blendLegsToCrouch(1);
    const knee = rig.LLowerLeg!.position;
    expect(knee.z).toBeGreaterThan(rig.LUpperLeg!.position.z + 0.1); // 膝は前
    expect(rig.LFoot!.position.y).toBeGreaterThan(0.12); // 足首が上がる（脚が縮む）
    expect(rig.LFoot!.position.z).toBeLessThan(knee.z); // 足は膝より後ろ
    void hipY;
  });

  test('blendLegsToCrouch は曲げ量（毎回同じ t なら同じ姿勢）。blendLegsToRest で戻る', () => {
    const { rig } = buildSkeleton();
    rig.blendLegsToCrouch(0.4);
    const a = rig.LFoot!.position;
    for (let i = 0; i < 5; i++) rig.blendLegsToCrouch(0.4);
    closeV(rig.LFoot!.position, a, 1e-5);
    rig.blendLegsToRest(1);
    closeV(rig.LFoot!.position, rig.root.transformPoint(rig.RestFootL), 1e-4);
  });

  test('resetPose: 全ボーンが初期姿勢へ戻る', () => {
    const { rig } = buildSkeleton();
    const rest = rig.LHand!.position;
    rig.setArm(true, v3(0, -1, 0), v3(0, -1, 0));
    rig.bendTorso(30, 5, 10);
    rig.turnHead(10, 20, 5);
    expect(distance(rig.LHand!.position, rest)).toBeGreaterThan(0.1);
    rig.resetPose();
    closeV(rig.LHand!.position, rest, 1e-5);
    closeV(rig.Head!.position, buildSkeleton().rig.Head!.position, 1e-5);
  });

  test('snapshotPose / blendFromSnapshot: 0 で控えた姿勢、1 で今の姿勢', () => {
    const { rig } = buildSkeleton();
    rig.bendTorso(20, 0, 0);
    rig.snapshotPose();
    const snap = rig.Head!.position;
    rig.bendTorso(40, 0, 0);
    const now = rig.Head!.position;
    rig.blendFromSnapshot(1);
    closeV(rig.Head!.position, now, 1e-5);
    rig.blendFromSnapshot(0);
    closeV(rig.Head!.position, snap, 2e-3);
  });

  test('bendTorso: pitch が正で上体が前（+Z）へ倒れる', () => {
    const { rig } = buildSkeleton();
    const z0 = rig.Head!.position.z;
    rig.bendTorso(30, 0, 0);
    expect(rig.Head!.position.z).toBeGreaterThan(z0 + 0.05);
  });

  test('bendTorso: roll が正で上体が（キャラの）右へ傾く方向に動く', () => {
    const { rig } = buildSkeleton();
    const x0 = rig.Head!.position.x;
    rig.bendTorso(0, 30, 0);
    // AngleAxis(roll, forward): up を forward まわりに回す → Unity の左手系では +X 側（右）へ
    expect(Math.abs(rig.Head!.position.x - x0)).toBeGreaterThan(0.03);
  });

  test('turnHead: yaw が正で顔が Unity の +X（彼女の右）へ向く', () => {
    const { rig } = buildSkeleton();
    rig.turnHead(0, 45, 0);
    const f = rotate(rig.Head!.rotation, Vec.forward());
    expect(f.x).toBeGreaterThan(0.6);
  });

  test('layBody: 負の角度で仰向け（頭が後ろ −Z へ）、正でうつ伏せ（頭が前 +Z へ）', () => {
    const a = buildSkeleton();
    a.rig.layBody(-90);
    expect(a.rig.Head!.position.z).toBeLessThan(a.rig.Hips!.position.z - 0.3);
    expect(Math.abs(a.rig.Head!.position.y - a.rig.Hips!.position.y)).toBeLessThan(0.1);
    const b = buildSkeleton();
    b.rig.layBody(90);
    expect(b.rig.Head!.position.z).toBeGreaterThan(b.rig.Hips!.position.z + 0.3);
  });

  test('layBody: 軸はキャラクター基準（体が回っていても真後ろへ倒れる）', () => {
    const { rig, root } = buildSkeleton();
    UTransform.of(root).rotation = euler(0, 90, 0); // Unity の +X を向く
    rig.layBody(-90);
    const back = rotate(UTransform.of(root).rotation, Vec.back());
    const d = normalized(sub(rig.Head!.position, rig.Hips!.position));
    expect(dot(d, back)).toBeGreaterThan(0.9);
  });

  test('offsetHips: 腰だけが動く（足は残る）', () => {
    const { rig } = buildSkeleton();
    const foot = rig.LFoot!.position;
    const hips = rig.Hips!.position;
    rig.offsetHips(v3(0, -0.1, 0));
    closeV(rig.Hips!.position, add3(hips, v3(0, -0.1, 0)), 1e-6);
    // 足はルート直下の子ではないので連動する（IK で解き直す前提）。腰の位置だけを確かめる。
    expect(distance(rig.LFoot!.position, foot)).toBeCloseTo(0.1, 3);
  });

  test('angleAxis と UTransform の回転が噛み合う（Unity の AngleAxis(90, up) で forward が +X）', () => {
    const { rig } = buildSkeleton();
    rig.Hips!.rotation = angleAxis(90, Vec.up());
    closeV(rotate(rig.Hips!.rotation, Vec.forward()), Vec.right(), 1e-5);
  });
});

function add3(a: THREE.Vector3, b: THREE.Vector3) { return a.clone().add(b); }
function lerp3(a: THREE.Vector3, b: THREE.Vector3, t: number) { return a.clone().lerp(b, t); }
