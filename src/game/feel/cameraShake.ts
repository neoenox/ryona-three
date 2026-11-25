// Feel/CameraShake.cs の移植。カメラの基準位置・回転に、そのフレーム分だけ揺れを足す。
// 前フレームで足した分を必ず戻すので、揺れは累積しない。
import * as THREE from 'three';
import { Mathf } from '../../unity/math';

/** Unity の Mathf.PerlinNoise（2D グレディエントノイズ、0..1）。 */
export function perlinNoise(x: number, y: number): number {
  const xi = Math.floor(x), yi = Math.floor(y);
  const xf = x - xi, yf = y - yi;
  const u = xf * xf * xf * (xf * (xf * 6 - 15) + 10);
  const v = yf * yf * yf * (yf * (yf * 6 - 15) + 10);
  const hash = (a: number, b: number) => {
    let n = Math.imul(a, 374761393) + Math.imul(b, 668265263);
    n = Math.imul(n ^ (n >>> 13), 1274126177);
    return ((n ^ (n >>> 16)) >>> 0) / 4294967295;
  };
  const a = hash(xi, yi), b = hash(xi + 1, yi);
  const c = hash(xi, yi + 1), d = hash(xi + 1, yi + 1);
  return Mathf.lerp(Mathf.lerp(a, b, u), Mathf.lerp(c, d, u), v);
}

export interface CameraShakeTuning {
  /** 揺れの大きさ 1m あたり何度傾けるか（既定 45）。 */
  rotationPerMeter: number;
  /** 上下の揺れの抑制（既定 0.6）。 */
  verticalScale: number;
  /** 1 秒あたりの振動数（既定 34）。 */
  frequency: number;
}

export const defaultShakeTuning: CameraShakeTuning = {
  rotationPerMeter: 45, verticalScale: 0.6, frequency: 34,
};

/** カメラの揺れ。 */
export class CameraShake {
  private amplitude = 0;
  private remaining = 0;
  private duration = 0;
  private noiseSeed: number;
  private appliedOffset = new THREE.Vector3();
  private appliedRotation = new THREE.Quaternion();

  constructor(tuning: Partial<CameraShakeTuning> = {}, random = 0.5) {
    this.tuning = { ...defaultShakeTuning, ...tuning };
    this.noiseSeed = random * 100;
  }
  readonly tuning: CameraShakeTuning;

  get isShaking(): boolean { return this.remaining > 0; }

  /** 複数要求は「振幅は大きい方・残り時間は長い方」で合成する。 */
  shake(amplitude: number, duration: number): void {
    if (amplitude <= 0 || duration <= 0) return;
    const live = this.amplitude * this.envelope();
    this.amplitude = Math.max(live, amplitude);
    this.remaining = Math.max(this.remaining, duration);
    this.duration = Math.max(this.duration, this.remaining);
  }

  /**
   * カメラの基準位置・回転に対して 1 フレーム分の揺れを適用する。
   * 呼び出し側は毎フレーム、基準を再計算してからこのメソッドを呼ぶ（内部で前回分を戻す）。
   */
  apply(camera: THREE.Camera, unscaledTime: number, unscaledDelta: number): void {
    this.revert(camera);
    if (this.remaining <= 0) return;
    this.remaining = Math.max(0, this.remaining - unscaledDelta);
    const strength = this.amplitude * this.envelope();
    if (strength <= 0) return;

    const n = unscaledTime * this.tuning.frequency;
    const nx = perlinNoise(this.noiseSeed, n) * 2 - 1;
    const ny = perlinNoise(this.noiseSeed + 13.7, n) * 2 - 1;
    const nz = perlinNoise(this.noiseSeed + 41.3, n) * 2 - 1;

    const { rotationPerMeter, verticalScale } = this.tuning;
    const offset = new THREE.Vector3(nx, ny * verticalScale, nz).multiplyScalar(strength);
    const rotation = new THREE.Quaternion().setFromEuler(new THREE.Euler(
      nz * strength * rotationPerMeter * Math.PI / 180,
      nx * strength * rotationPerMeter * Math.PI / 180,
      ny * strength * rotationPerMeter * Math.PI / 180,
    ));
    camera.position.add(offset);
    camera.quaternion.multiply(rotation);
    this.appliedOffset.copy(offset);
    this.appliedRotation.copy(rotation);
  }

  /** 前フレームで足した分を戻す。 */
  revert(camera: THREE.Camera): void {
    camera.position.sub(this.appliedOffset);
    camera.quaternion.multiply(this.appliedRotation.clone().invert());
    this.appliedOffset.set(0, 0, 0);
    this.appliedRotation.identity();
  }

  /** 無効化時に揺れが残らないようにする。 */
  disable(camera: THREE.Camera): void {
    this.revert(camera);
    this.amplitude = 0;
    this.remaining = 0;
    this.duration = 0;
  }

  /** 0..1 の減衰カーブ（2 乗）。 */
  private envelope(): number {
    if (this.duration <= 0) return 0;
    const t = Mathf.clamp01(this.remaining / this.duration);
    return t * t;
  }
}
