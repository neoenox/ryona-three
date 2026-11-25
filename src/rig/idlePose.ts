// IdlePose.cs の呼吸（胸の揺れ）の移植。
// 腕を下ろす立ち姿は CharacterAnimator の PoseIdle（ArmIdleUpper / ArmIdleFore）が作るので、ここは呼吸だけ。
// Unity の IdlePose は、腕を下ろした時点の胸の局所回転（_chestBase）に、sin(Time.time × 1.15) × 0.9° の X 軸回転を毎フレーム掛ける。
// ここでは、姿勢が胸の局所回転を決めたあと（毎フレーム）に、同じ揺れを掛ける。
import * as THREE from 'three';
import { euler, qMul } from '../unity/math';
import type { UTransform } from '../unity/transform';

/** 呼吸の揺れの最大の角度（度）。 */
export const BreathDegrees = 0.9;
/** 呼吸の速さ（ラジアン / 秒。1.15 で約 5.5 秒に 1 回）。 */
export const BreathSpeed = 1.15;

/** 時刻 time（秒）の胸の揺れの角度（度）。 */
export function breathAngle(time: number, degrees = BreathDegrees, speed = BreathSpeed): number {
  return Math.sin(time * speed) * degrees;
}

/** 胸の局所回転へ呼吸を掛ける（姿勢のあとに毎フレーム呼ぶ）。chest が無ければ何もしない。 */
export function applyBreathing(chest: UTransform | null | undefined, time: number, enabled = true): void {
  if (!enabled || !chest) return;
  chest.localRotation = qMul(chest.localRotation, euler(breathAngle(time), 0, 0)) as THREE.Quaternion;
}
