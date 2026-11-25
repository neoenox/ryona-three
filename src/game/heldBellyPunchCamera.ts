// Feel/HeldBellyPunchDirector.Camera.cs の移植。腹パン中のカメラ構図（純粋な計算部分）。
// ThirdPersonCamera の Push*/Hold* は Env のコールバックで受け取る。
import { Mathf } from '../unity/math';
import { PunchZone } from './playerStats';

export interface HeldPunchCameraSettings {
  cameraDistanceScale: number;
  cameraPivotOffset: number;
  cameraPitchOffset: number;
  cameraYawOffset: number;
  faceCameraDistanceScale: number;
  faceCameraPivotOffset: number;
  faceCameraPitchOffset: number;
  faceCameraYawOffset: number;
  finisherCameraDistanceScale: number;
  finisherCameraPivotDelta: number;
  finisherCameraPitchDelta: number;
}

export const defaultHeldPunchCameraSettings: HeldPunchCameraSettings = {
  cameraDistanceScale: 0.27,
  cameraPivotOffset: 0.34,
  cameraPitchOffset: -4,
  cameraYawOffset: -32,
  faceCameraDistanceScale: 0.22,
  faceCameraPivotOffset: 0.46,
  faceCameraPitchOffset: 1.5,
  faceCameraYawOffset: -36,
  finisherCameraDistanceScale: 0.42,
  finisherCameraPivotDelta: -0.12,
  finisherCameraPitchDelta: -6,
};

/** 彼女の被弾姿勢の値（CharacterAnimator 相当）。 */
export interface HeldPunchPoseValues {
  bodyFold: number;
  bodyFatigue: number;
  bodyLift: number;
  bodyDangle: number;
  finisherHoist: number;
}

export interface HeldPunchCameraInput {
  zone: PunchZone;
  herX: number;
  facingX: number;
  impactPulse: number;
  finisherShotBlend: number;
  pose: HeldPunchPoseValues;
}

/** カメラ設定。 */
export class HeldPunchCamera {
  readonly settings: HeldPunchCameraSettings;
  constructor(settings: Partial<HeldPunchCameraSettings> = {}) {
    this.settings = { ...defaultHeldPunchCameraSettings, ...settings };
  }

  /** 当たった瞬間に少し寄り、後半の打数ほどじわっと寄る。 */
  effectiveDistanceScale(i: HeldPunchCameraInput): number {
    return this.zoneDistanceScale(i) * (1 - 0.04 * i.pose.bodyFatigue - 0.05 * i.impactPulse);
  }

  zoneDistanceScale(i: HeldPunchCameraInput): number {
    return i.zone === PunchZone.Face
      ? this.settings.faceCameraDistanceScale : this.settings.cameraDistanceScale;
  }

  zonePitch(i: HeldPunchCameraInput): number {
    return i.zone === PunchZone.Face
      ? this.settings.faceCameraPitchOffset : this.settings.cameraPitchOffset;
  }

  zoneYaw(i: HeldPunchCameraInput): number {
    return i.zone === PunchZone.Face
      ? this.settings.faceCameraYawOffset : this.settings.cameraYawOffset;
  }

  facingSign(i: HeldPunchCameraInput): number { return i.facingX < -0.1 ? -1 : 1; }

  /** 画面中心の横オフセット（距離倍率に比例）。 */
  focusX(i: HeldPunchCameraInput): number {
    const s = this.facingSign(i);
    return i.herX + s * (i.zone === PunchZone.Face
      ? 0.30 * (this.settings.faceCameraDistanceScale / 0.31)
      : 0.15 * (this.zoneDistanceScale(i) / 0.32));
  }

  comboCameraPivot(i: HeldPunchCameraInput): number {
    const base = i.zone === PunchZone.Face
      ? this.settings.faceCameraPivotOffset : this.settings.cameraPivotOffset;
    const p = i.pose;
    return base + 0.03 * p.finisherHoist - (i.zone === PunchZone.Body
      ? 0.05 * p.bodyFold + 0.02 * p.bodyFatigue + 0.04 * p.bodyDangle - 0.015 * p.bodyLift
      : 0);
  }

  /** 決めの全身ショット（抱え上げで足が画から落ちないよう引いて注視点を下げる）。 */
  shotDistanceScale(i: HeldPunchCameraInput): number {
    return Mathf.lerp(this.effectiveDistanceScale(i),
      this.settings.finisherCameraDistanceScale, Mathf.clamp01(i.finisherShotBlend));
  }

  shotPivot(i: HeldPunchCameraInput): number {
    return this.comboCameraPivot(i) + this.settings.finisherCameraPivotDelta * Mathf.clamp01(i.finisherShotBlend);
  }

  shotPitch(i: HeldPunchCameraInput): number {
    return this.zonePitch(i) + this.settings.finisherCameraPitchDelta * Mathf.clamp01(i.finisherShotBlend);
  }

  /** 左右どちらでも彼女の正面側から撮る。 */
  focusYaw(i: HeldPunchCameraInput): number {
    return this.zoneYaw(i) * this.facingSign(i);
  }
}
