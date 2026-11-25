import { describe, expect, test } from 'vitest';
import { bearHugFocus, driveBearHugCamera } from '../../src/game/feel/bearHugCamera';

function setup() {
  const calls: { args: unknown[] }[] = [];
  const rig = { holdFocus: (...args: unknown[]) => { calls.push({ args }); } };
  return { rig, calls };
}

describe('ベアハッグの寄り（BearHugPose.LateUpdate の HoldFocus）', () => {
  test('締め付けが 0 のとき: 距離 0.25・注視点 +0.30m・彼女の正面へ 0.16m・0.5 秒・見下ろし +3°・ヨー −24°', () => {
    const f = bearHugFocus(-6, 1, 0);
    expect(f.distanceScale).toBeCloseTo(0.25, 6);
    expect(f.pivotMeters).toBeCloseTo(0.30, 6);
    expect(f.x).toBeCloseTo(-6 + 0.16, 6);
    expect(f.seconds).toBeCloseTo(0.5, 6);
    expect(f.pitchOffset).toBeCloseTo(3, 6);
    expect(f.yawOffset).toBeCloseTo(-24, 6);
  });

  test('締め付けが 1 のとき: 距離 0.21・注視点 +0.36m（C# の Lerp の端）', () => {
    const f = bearHugFocus(0, 1, 1);
    expect(f.distanceScale).toBeCloseTo(0.21, 6);
    expect(f.pivotMeters).toBeCloseTo(0.36, 6);
  });

  test('彼女が逆を向いていれば、ずらす向きとヨーも逆になる', () => {
    const back = bearHugFocus(-6, -1, 0);
    expect(back.x).toBeCloseTo(-6 - 0.16, 6);
    expect(back.yawOffset).toBeCloseTo(24, 6);
  });

  test('Unity と同じ実距離になる: 5.2 × 0.25 × BearHugDistanceScale(1.32) = 1.716m（寄りが無いと 6.864m）', () => {
    const f = bearHugFocus(0, 1, 0);
    const distance = 5.2 * f.distanceScale * 1.32;
    expect(distance).toBeCloseTo(1.716, 3);
    // 注視点の高さはベルトの 0.86m + 演出の 0.30m。
    expect(0.86 + f.pivotMeters).toBeCloseTo(1.16, 6);
  });

  test('抱えているあいだ、フレームごとに寄りを押し直す（0.5 秒で戻らない）', () => {
    const s = setup();
    driveBearHugCamera(s.rig, 2, 1, 0.4);
    expect(s.calls.length).toBe(1);
    expect(s.calls[0].args[3]).toBeCloseTo(0.5, 6);
    expect(s.calls[0].args[2]).toBeCloseTo(2.16, 6);
  });
});
