// Feel/HeldBellyPunchDirector.Attack.cs の移植。投げ役と腹パン役の配置・発注、連撃の段の表。
import * as THREE from 'three';
import { Mathf } from '../unity/math';
import { PunchZone } from './playerStats';

/** 腹パン 5 連撃の強さ（軽・軽・強・弱・最強）。 */
export const BellyPowerBeats = [0.82, 0.96, 1.12, 0.78, 1.48];
/** 顔面パンチ 5 連撃の強さ。 */
export const FacePowerBeats = [0.92, 0.92, 1.05, 0.85, 1.25];
/** 当たってから次を発注するまでの間隔（4 発目の前だけ長く休符）。 */
export const BellyGapBeats = [0.30, 0.30, 0.72, 0.45];
export const FaceGapBeats = [0.40, 0.40, 0.85, 0.50];
/** 振りかぶりの長さ（1 = 標準）。 */
export const BellyWindupBeats = [0.75, 0.78, 0.85, 0.72, 1.30];
export const FaceWindupBeats = [1, 1, 1.08, 1, 1.30];
/** 表を作ったときの基準インターバル。 */
export const BeatBaseIntervalSeconds = 0.68;

/** 段の表から値を読む（範囲外はクランプ）。 */
export function beatAt(beats: readonly number[], hitIndex: number): number {
  return beats[Mathf.clamp(hitIndex, 0, beats.length - 1)];
}

export function bellyPunchPower(hitIndex: number): number { return beatAt(BellyPowerBeats, hitIndex); }
export function facePunchPower(hitIndex: number): number { return beatAt(FacePowerBeats, hitIndex); }

/** 当たってから次を発注するまでの間隔（ComboIntervalSeconds を全体の速さのつまみにする）。 */
export function gapAfter(landedHits: number, zone: PunchZone, comboIntervalSeconds: number): number {
  return beatAt(zone === PunchZone.Body ? BellyGapBeats : FaceGapBeats, landedHits - 1) *
    Math.max(0.6, comboIntervalSeconds / BeatBaseIntervalSeconds);
}

/** トドメの一発の強さ。 */
export function finisherPower(zone: PunchZone): number {
  return zone === PunchZone.Face ? 1.45 : 1.88;
}

/** 拳を腹に押し込んでいる長さ（強さに連動）。 */
export function fistHoldSeconds(zone: PunchZone, hitIndex: number, isFinisher: boolean, base: number): number {
  if (isFinisher) return zone === PunchZone.Body ? 0.48 : base;
  if (zone !== PunchZone.Body) return base;
  const power = bellyPunchPower(hitIndex);
  return base * Mathf.lerp(0.80, 1.18, Mathf.inverseLerp(0.74, 1.50, power));
}

/** 立つ位置（彼女の前後 x だけ。z は EnemyBrain.LateUpdate が合わせる）。 */
export function attackerSpot(herPos: THREE.Vector3, herForward: THREE.Vector3,
  zone: PunchZone, openingThrow: boolean, attackerDistance: number, faceAttackerDistance: number): THREE.Vector3 {
  const forward = herForward.clone().setY(0);
  if (forward.lengthSq() < 1e-4) forward.set(1, 0, 0);
  forward.normalize();
  const standOff = openingThrow ? 0.82 : Math.max(0.70, zone === PunchZone.Face ? faceAttackerDistance : attackerDistance);
  const spot = herPos.clone().addScaledVector(forward, standOff);
  spot.z = herPos.z;
  return spot;
}

/** 殴る腕（1 発目はカメラから遠い腕、2 発目から左右交互）。 */
export function choosePunchSide(cameraOnHerRight: boolean, hitIndex: number): boolean {
  const farSideLeft = !cameraOnHerRight;
  return farSideLeft !== (hitIndex % 2 === 1);
}

/** コンボの狙い（FacePunchChance で腹/顔）。 */
export function chooseComboZone(faceChance: number, random: number): PunchZone {
  return faceChance >= 1 || (faceChance > 0 && random < faceChance) ? PunchZone.Face : PunchZone.Body;
}

/** 位置合わせの秒数（0.08 + dist*0.10、0.10〜0.30）。 */
export function placementSeconds(distance: number): number {
  return Mathf.clamp(0.08 + distance * 0.10, 0.10, 0.30);
}
