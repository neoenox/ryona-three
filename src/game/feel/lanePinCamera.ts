// AI/PinHoldPose.cs の、レーンの押さえつけ（壁以外）のカメラの移植。
// 通常は彼女を少し画面の端へずらした寄り（HoldFocus）、膝が続く間は「二人の中点を斜め前から見る」固定ショット、
// 背後から次の敵が来る引き渡しの準備中は、彼女を中心に置いた寄り。顔は常に画へ入れる（AGENTS.md の原則）。
import * as THREE from 'three';
import { Mathf } from '../../unity/math';

/** 膝の演出カメラ。寄りは腹パンと同じ 0.28 だが、前傾する彼女の体の真ん中あたり（+0.05）へ注視点を下げる。 */
export const KneeCamDistance = 0.28;
export const KneeCamPivot = 0.05;
export const KneeCamPitch = 2;
export const KneeCamYawDefault = -32;

export interface LanePinCameraRig {
  readonly position: THREE.Vector3;
  holdFocus(distanceScale: number, pivotMeters: number, x: number, seconds: number, pitchOffset?: number, yawOffset?: number): void;
  requestCinematicShot(position: THREE.Vector3, target: THREE.Vector3, cut?: boolean): void;
}

export interface LanePinInput {
  /** 彼女の位置・向き（ゲームの座標）。 */
  herPos: THREE.Vector3;
  herForward: THREE.Vector3;
  /** 押さえている敵の位置。 */
  himPos: THREE.Vector3;
  /** 膝のパルス（0..1。膝が入る瞬間 > 0）。 */
  kneePulse: number;
  /** 背後から次の敵が来る引き渡しの準備中か。 */
  isPreparingHandOff: boolean;
}

export class LanePinCamera {
  private rearFraming = 0;
  private kneeShot = 0;
  private kneeShotIdle = 0;
  private kneeShotHeld = false;
  private normalShotPos = new THREE.Vector3();
  private normalShotTarget = new THREE.Vector3();
  kneeCamYaw = KneeCamYawDefault;

  constructor(private readonly camera: LanePinCameraRig) {}

  /** 押さえつけが終わったら呼ぶ（次の押さえつけで前回の状態を引きずらない）。 */
  reset(): void {
    this.rearFraming = 0; this.kneeShot = 0; this.kneeShotIdle = 0; this.kneeShotHeld = false;
  }

  /** 押さえつけのあいだ、毎フレーム呼ぶ。 */
  update(dt: number, i: LanePinInput): void {
    const facing = i.herForward.x;
    const sign = Math.abs(facing) > 0.1 ? Math.sign(facing) : 1;
    // 画面の中心を彼女の正面方向へ少しずらす。彼女が画面の端へ寄り、正面に立つ相手と膝が入る余白ができる。
    const x = i.herPos.x + sign * 0.30;

    this.rearFraming = Mathf.moveTowards(this.rearFraming, i.isPreparingHandOff ? 1 : 0, dt * 3.5);
    if (this.rearFraming > 0) {
      const frame = Mathf.smoothStep(0, 1, this.rearFraming);
      this.camera.holdFocus(Mathf.lerp(KneeCamDistance, 0.50, frame), KneeCamPivot,
        Mathf.lerp(x, i.herPos.x, frame), 0.5, KneeCamPitch, Mathf.lerp(this.kneeCamYaw, -18, frame) * sign);
      return;
    }

    // 膝が 0.65 秒間隔で続く間は、寄った横の画を保つ（パルスごとに戻すと通常の画と往復して落ち着かない）。
    if (i.kneePulse > 0.05) {
      this.kneeShot = Mathf.moveTowards(this.kneeShot, 1, dt / 0.22);
      this.kneeShotIdle = 0;
    } else {
      this.kneeShotIdle += dt;
      if (this.kneeShotIdle > 1.2) this.kneeShot = Mathf.moveTowards(this.kneeShot, 0, dt / 0.45);
    }

    const k = Mathf.smoothStep(0, 1, this.kneeShot);
    if (k <= 0.02) {
      this.kneeShotHeld = false;
      this.camera.holdFocus(0.46, 0.08, x, 0.5, 2, -22 * sign);
      return;
    }

    if (!this.kneeShotHeld) {
      this.kneeShotHeld = true;
      this.normalShotPos.copy(this.camera.position);
      this.normalShotTarget.copy(i.herPos).add(new THREE.Vector3(0, 1.0, 0)).addScaledVector(i.herForward, 0.30);
    }

    // 二人の中点を横から見る。彼女を中心に回すと、正面 0.7m に立つ彼か彼女が膝を隠す（実測）。
    const up = new THREE.Vector3(0, 1, 0);
    const her = i.herPos.clone().addScaledVector(up, 0.95);
    const him = i.himPos.clone().addScaledVector(up, 0.95);
    const mid = her.clone().lerp(him, 0.45);
    // 顔も同じ画に入れる（腹と膝だけに寄ると顔が上で切れる）。
    const herFace = i.herPos.clone().addScaledVector(up, 1.42);
    const flat = (v: THREE.Vector3) => v.clone().setY(0);
    let axis = flat(him.clone().sub(her));
    if (axis.lengthSq() < 1e-4) axis = flat(i.herForward);
    axis.normalize();
    let side = new THREE.Vector3().crossVectors(up, axis);
    if (side.lengthSq() < 1e-4) side = new THREE.Vector3(i.herForward.z, 0, -i.herForward.x);
    side.normalize();
    // いまカメラがいる側を保つ（跨ぐと画が跳ねる）。
    if (side.dot(flat(this.camera.position.clone().sub(mid))) < 0) side.negate();

    const lookAtFace = herFace.clone().lerp(mid, 0.42);
    // 真横だと彼女の背中側になり、正面すぎると彼が顔を覆う。関係軸から斜め正面へ寄せ、彼を画面の外側に置く。
    const shot = mid.clone().addScaledVector(side, 1.55).addScaledVector(axis, 0.88).addScaledVector(up, 0.38);
    this.camera.requestCinematicShot(
      this.normalShotPos.clone().lerp(shot, k),
      this.normalShotTarget.clone().lerp(lookAtFace, k));
  }
}
