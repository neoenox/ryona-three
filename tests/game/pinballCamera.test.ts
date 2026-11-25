import { describe, expect, test } from 'vitest';
import {
  PinballFocusMaxOffsetFromHer, PinballFinishDistanceScale, PinballFinishHoldSeconds,
  PinballShotDistanceScale, PinballShotPivot, PinballShotSeconds, pinballFocusX,
} from '../../src/game/feel/pinballCamera';

describe('挟み撃ちのカメラ（PinballDirector.FrameCamera）', () => {
  test('値は Unity のまま: 距離 0.46・注視点 0・0.3 秒・締めのあと 0.55 を 1.2 秒', () => {
    expect(PinballShotDistanceScale).toBeCloseTo(0.46, 6);
    expect(PinballShotPivot).toBeCloseTo(0, 6);
    expect(PinballShotSeconds).toBeCloseTo(0.3, 6);
    expect(PinballFinishDistanceScale).toBeCloseTo(0.55, 6);
    expect(PinballFinishHoldSeconds).toBeCloseTo(1.2, 6);
    // 実距離は 5.2 × 0.46 = 2.392m（Unity のシーンでも同じ設定アセット）。
    expect(5.2 * PinballShotDistanceScale).toBeCloseTo(2.392, 3);
  });

  test('前後の敵が近い（Unity の正常時）ときは、中間をそのまま映す', () => {
    // 彼女 -7.06、前 -6.06（+1.0m）、後 -7.40（−0.34m）→ mid = -6.73（彼女から 0.33m）。
    const x = pinballFocusX(-6.06, -7.40, -7.06);
    expect(x).toBeCloseTo((-6.06 + -7.40) / 2, 6);
    expect(Math.abs(x - -7.06)).toBeLessThan(PinballFocusMaxOffsetFromHer);
  });

  test('後ろの敵が離れても、中心は彼女から 0.6m までしか離さない（顔が枠に触れない）', () => {
    // 実測: 後ろの敵が彼女から 2.8m 離れたコマ（彼女 -6.30、前 -6.06、後 -9.12）。
    // Unity の式そのままだと mid = -7.59（彼女から 1.29m）で、彼女は画の幅の 0.90 まで寄る（実測）。
    expect(pinballFocusX(-6.06, -9.12, -6.30)).toBeCloseTo(-6.30 - PinballFocusMaxOffsetFromHer, 6);
    expect(pinballFocusX(-6.06, -9.12, -6.30)).toBeGreaterThan((-6.06 + -9.12) / 2);
  });

  test('前後が左右どちらにずれても上限は対称', () => {
    expect(pinballFocusX(20, 10, 12)).toBeCloseTo(12 + PinballFocusMaxOffsetFromHer, 6);
    expect(pinballFocusX(2, -2, 12)).toBeCloseTo(12 - PinballFocusMaxOffsetFromHer, 6);
  });

  test('画面の横の半分（2.392m・画角 40°・16:9）に対して、上限 0.6m は 0.39 に収まる', () => {
    const halfWidth = 2.392 * Math.tan((40 * Math.PI) / 360) * (16 / 9);
    expect(halfWidth).toBeCloseTo(1.546, 2);
    expect(PinballFocusMaxOffsetFromHer / halfWidth).toBeLessThan(0.4);
  });
});
