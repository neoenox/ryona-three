// M1 の確認: ?game の playerRig と同じ経路（実モデルの T ポーズから作った正規化ボーン + ProceduralRig）で
// buildJointSkeleton が骨・Rest・蝶番軸を揃えて返すことと、measureJoints が 12 関節を測れることを固定する。
import { describe, expect, test } from 'vitest';
import { JointId, JointSide } from '../../src/core/jointRom';
import { buildJointSkeleton, measureJoints } from '../../src/rig/jointProbe';
import { buildSkeleton } from './skeleton';

describe('実リグ由来の JointSkeleton', () => {
  test('?game と同じ ProceduralRig から骨・Rest・蝶番軸が揃う', () => {
    // buildSkeleton() は tests/fixtures/mio-humanoid.json（実モデルの T ポーズ）から
    // three-vrm の正規化ボーンと同じ階層を組み、gameMain.ts:337 と同じ ProceduralRig を作る。
    const sk = buildSkeleton();
    expect(sk.rig.Ready).toBe(true);

    const s = buildJointSkeleton(sk.rig);
    expect(s).not.toBeNull();
    if (!s) return;

    // 判定基準 3 条件（lead 承認の読み替え: 生ボーン名ではなく正規化ボーンで判定）
    expect(!!(s.root && s.hips && s.chest && s.head)).toBe(true);
    expect(s.hasRestRotations).toBe(true);
    expect(s.hasHinges).toBe(true);

    // 蝶番軸 3 つ（肘左右・膝左右）が非ゼロで単位長
    for (const [name, axis] of [
      ['elbowL', s.elbowHingeLocalL],
      ['elbowR', s.elbowHingeLocalR],
      ['kneeL', s.kneeHingeLocalL],
      ['kneeR', s.kneeHingeLocalR],
    ] as const) {
      expect(axis.length(), name).toBeGreaterThan(0.9);
      expect(axis.length(), name).toBeLessThan(1.1);
    }
  });

  test('実リグ由来の骨格から 12 関節すべての角度が読める', () => {
    const s = buildJointSkeleton(buildSkeleton().rig)!;
    const results = measureJoints(s);

    const key = (joint: JointId, side: JointSide) => `${joint}/${side}`;
    const found = new Set(results.map(r => key(r.joint, r.side)));

    const expected: [JointId, JointSide][] = [
      [JointId.Elbow, JointSide.Left], [JointId.Elbow, JointSide.Right],
      [JointId.Knee, JointSide.Left], [JointId.Knee, JointSide.Right],
      [JointId.HipFlexion, JointSide.Left], [JointId.HipFlexion, JointSide.Right],
      [JointId.HipAbduction, JointSide.Left], [JointId.HipAbduction, JointSide.Right],
      [JointId.ShoulderFlexion, JointSide.Left], [JointId.ShoulderFlexion, JointSide.Right],
      [JointId.ShoulderAbduction, JointSide.Left], [JointId.ShoulderAbduction, JointSide.Right],
      [JointId.SpinePitch, JointSide.Center], [JointId.SpineYaw, JointSide.Center], [JointId.SpineRoll, JointSide.Center],
      [JointId.NeckPitch, JointSide.Center], [JointId.NeckYaw, JointSide.Center], [JointId.NeckRoll, JointSide.Center],
    ];
    // 肩(前後)だけは射影が短いと測らない仕様（ShoulderSagittalMin=0.5）なので、最低 16 件を要求する。
    const missing = expected.filter(([j, side]) => !found.has(key(j, side)))
      .map(([j, side]) => key(j, side));
    expect(results.length).toBeGreaterThanOrEqual(16);
    expect(missing.filter(k => !k.startsWith(`${JointId.ShoulderFlexion}/`))).toEqual([]);
  });
});
