// Feel/HeldBellyPunchDirector.Camera.cs の移植のテスト。期待値は C# の式・定数から出した。
import { describe, expect, test } from 'vitest';
import { PunchZone } from '../../src/game/playerStats';
import { HeldPunchCamera, defaultHeldPunchCameraSettings, type HeldPunchCameraInput } from '../../src/game/heldBellyPunchCamera';

const base = (over: Partial<HeldPunchCameraInput> = {}): HeldPunchCameraInput => ({
  zone: PunchZone.Body, herX: 0, facingX: 1, impactPulse: 0, finisherShotBlend: 0,
  pose: { bodyFold: 0, bodyFatigue: 0, bodyLift: 0, bodyDangle: 0, finisherHoist: 0 },
  ...over,
});

describe('腹パン中のカメラ設定', () => {
  test('既定値は C# どおり（腹 0.27/-4/-32、顔 0.22/1.5/-36、決め 0.42）', () => {
    expect(defaultHeldPunchCameraSettings.cameraDistanceScale).toBeCloseTo(0.27, 6);
    expect(defaultHeldPunchCameraSettings.cameraPitchOffset).toBe(-4);
    expect(defaultHeldPunchCameraSettings.cameraYawOffset).toBe(-32);
    expect(defaultHeldPunchCameraSettings.faceCameraDistanceScale).toBeCloseTo(0.22, 6);
    expect(defaultHeldPunchCameraSettings.faceCameraPitchOffset).toBeCloseTo(1.5, 6);
    expect(defaultHeldPunchCameraSettings.faceCameraYawOffset).toBe(-36);
    expect(defaultHeldPunchCameraSettings.finisherCameraDistanceScale).toBeCloseTo(0.42, 6);
  });

  test('当たった瞬間に寄り、疲労で更に寄る', () => {
    const c = new HeldPunchCamera();
    const normal = c.effectiveDistanceScale(base());
    const impact = c.effectiveDistanceScale(base({ impactPulse: 1 }));
    const fatigue = c.effectiveDistanceScale(base({
      pose: { bodyFold: 0, bodyFatigue: 1, bodyLift: 0, bodyDangle: 0, finisherHoist: 0 },
    }));
    expect(normal).toBeCloseTo(0.27, 6);
    expect(impact).toBeCloseTo(0.27 * 0.95, 6);
    expect(fatigue).toBeCloseTo(0.27 * 0.96, 6);
  });

  test('顔パンチは別のカメラ（距離・ピッチ・ヨー）', () => {
    const c = new HeldPunchCamera();
    const face = base({ zone: PunchZone.Face });
    expect(c.zoneDistanceScale(face)).toBeCloseTo(0.22, 6);
    expect(c.zonePitch(face)).toBeCloseTo(1.5, 6);
    expect(c.zoneYaw(face)).toBe(-36);
  });

  test('左右でヨーの符号が反転する（いつも正面側から）', () => {
    const c = new HeldPunchCamera();
    expect(c.focusYaw(base({ facingX: 1 }))).toBe(-32);
    expect(c.focusYaw(base({ facingX: -1 }))).toBe(32);
  });

  test('画面中心の横オフセットは距離倍率に比例する', () => {
    const c = new HeldPunchCamera();
    expect(c.focusX(base({ herX: 2, facingX: 1 }))).toBeCloseTo(2 + 0.15 * (0.27 / 0.32), 6);
    expect(c.focusX(base({ herX: 2, facingX: -1 }))).toBeCloseTo(2 - 0.15 * (0.27 / 0.32), 6);
    expect(c.focusX(base({ herX: 2, zone: PunchZone.Face }))).toBeCloseTo(
      2 + 0.30 * (0.22 / 0.31), 6);
  });

  test('腹の折れ・疲労・だらり・持ち上げがピボットに効く', () => {
    const c = new HeldPunchCamera();
    const pose = { bodyFold: 1, bodyFatigue: 1, bodyLift: 1, bodyDangle: 1, finisherHoist: 1 };
    // 0.34 + 0.03 - (0.05 + 0.02 + 0.04 - 0.015) = 0.275
    expect(c.comboCameraPivot(base({ pose }))).toBeCloseTo(0.275, 5);
  });

  test('決めの全身ショットでは引いて注視点と俯角を下げる', () => {
    const c = new HeldPunchCamera();
    const i = base({ finisherShotBlend: 1 });
    expect(c.shotDistanceScale(i)).toBeCloseTo(0.42, 6);
    expect(c.shotPivot(i)).toBeCloseTo(0.34 - 0.12, 6);
    expect(c.shotPitch(i)).toBeCloseTo(-4 - 6, 6);
  });
});
