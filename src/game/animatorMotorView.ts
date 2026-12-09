import type * as THREE from 'three';
import type { MotorView } from '../rig/characterAnimator';

/** アニメータへ渡す移動の読み取り先（PlayerMotor の見えている部分）。 */
export interface MotorSource {
  readonly motor: {
    readonly lungeTravel: number;
    readonly isAirborne: boolean;
    readonly beltFacing: boolean;
    readonly laneFacingSign: number;
  };
}

/**
 * アニメータ用の MotorView を作る。
 *
 * 踏み込み量をそのまま渡すのが要点。ここを 0 で固定すると、攻撃中に
 * `pose.Foot* - lungeTravel` の滑り止めが効かず、両足が体と一緒に
 * 0.021m/コマ 滑る（実測）。
 */
export function animatorMotorView(source: MotorSource, forward: () => THREE.Vector3): MotorView {
  return {
    get lungeTravel() { return source.motor.lungeTravel; },
    get forward() { return forward(); },
    get isAirborne() { return source.motor.isAirborne; },
    get beltFacing() { return source.motor.beltFacing; },
    get laneFacingSign() { return source.motor.laneFacingSign; },
  };
}
