// アニメータへ渡す移動の配線。lungeTravel を 0 で固定すると攻撃中に足が滑る（実測 0.021m/コマ）。
import * as THREE from 'three';
import { describe, expect, test } from 'vitest';
import { animatorMotorView } from '../../src/game/animatorMotorView';

describe('animatorMotorView', () => {
  test('踏み込み量を PlayerMotor からそのまま読む（0 固定にしない）', () => {
    const motor = { lungeTravel: 0.12, isAirborne: false, beltFacing: false, laneFacingSign: 1 };
    const view = animatorMotorView({ motor }, () => new THREE.Vector3(0, 0, 1));
    expect(view.lungeTravel).toBe(0.12);
    motor.lungeTravel = 0.34;
    expect(view.lungeTravel).toBe(0.34);
  });

  test('向き・空中・レーンは毎回読み直す', () => {
    const motor = { lungeTravel: 0, isAirborne: false, beltFacing: false, laneFacingSign: 1 };
    const forward = new THREE.Vector3(1, 0, 0);
    const view = animatorMotorView({ motor }, () => forward);
    expect(view.forward.x).toBe(1);
    forward.set(0, 0, -1);
    expect(view.forward.z).toBe(-1);
    motor.isAirborne = true;
    motor.beltFacing = true;
    motor.laneFacingSign = -1;
    expect(view.isAirborne).toBe(true);
    expect(view.beltFacing).toBe(true);
    expect(view.laneFacingSign).toBe(-1);
  });
});
