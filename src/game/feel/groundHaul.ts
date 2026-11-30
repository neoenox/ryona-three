// Feel/GroundHaulUp.cs の移植（状態機械と姿勢用の値）。カメラ検索・音・顔演出は対象外。
import * as THREE from 'three';
import { Mathf } from '../../unity/math';
import { CombatConstants as C } from '../../core';

/** 引き起こしの段階（C# の GroundHaulUp.Beat）。 */
export enum HaulBeat {
  Idle = 0, Approach = 1, Grab = 2, Haul = 3, Release = 4, Settle = 5,
}

export const EscapeInputs = 6;
export const GrabSeconds = 0.70;
export const HaulSeconds = 2.20;
export const ReleaseSeconds = 0.50;
export const SettleSeconds = 0.40;
/** 彼女の腰の脇へ立つ距離（m、現在は Spot で head+axis*0.40 を使う）。 */
export const FlankDistance = 0.15;
export const StandBeyondHead = 0.40;
/** 抱え直しの間、敵の頭が彼女の頭に近づける下限（m）と、敵の胸に近づける下限。これを割ったら敵を押し下げる（KeepHeadsApart）。 */
export const MinHeadGap = 0.32;
export const MinChestGap = 0.34;
/** 間合いのために敵を下げる上限（m）。うつ伏せは 0.5 まで許すと敵が下がりすぎて腕が伸び切り、手が顔の前に浮いた（0.22）。仰向けは背後なので 0.45。 */
export const MaxHeadPush = 0.22;
export const MaxHeadPushSupine = 0.45;
export const PullBack = 0.0;
export const SupineHugSide = 0;
export const SupineHugBack = 0.50;

/** 引き起こしの状態。 */
export interface HaulState {
  stage: HaulBeat;
  active: boolean;
  elapsed: number;
  duration: number;
  struggles: number;
  strugglePulse: number;
  yank: number;
  crouch: number;
  lean: number;
  grip: number;
  lift: number;
  armPull: number;
  secondYank: boolean;
  grabbedLeftSide: boolean;
  enemyLeftArm: boolean;
  prone: boolean;
}

export function newHaulState(): HaulState {
  return {
    stage: HaulBeat.Idle, active: false, elapsed: 0, duration: 0,
    struggles: 0, strugglePulse: 0, yank: 0,
    crouch: 0, lean: 0, grip: 0, lift: 0, armPull: 0,
    secondYank: false, grabbedLeftSide: false, enemyLeftArm: false, prone: false,
  };
}

export function progress(s: HaulState): number {
  return s.duration > 0 ? Mathf.clamp01(s.elapsed / s.duration) : 0;
}

/** 彼女が自分で起き上がれない（Grab 以降）。 */
export function blocksGetUp(s: HaulState): boolean { return s.active && s.stage >= HaulBeat.Grab; }
export function posesHer(s: HaulState): boolean { return s.active && s.stage >= HaulBeat.Grab; }
export function escapeProgress(s: HaulState): number { return s.struggles / EscapeInputs; }

/** 肩の下から起こす(0) → 抱きかかえて立たせる(1)。 */
export function embraceWeight(s: HaulState): number {
  if (s.stage === HaulBeat.Haul) return Mathf.smoothStep(0, 1, Mathf.inverseLerp(0.34, 0.62, progress(s)));
  if (s.stage === HaulBeat.Settle) return 1;
  return 0;
}

/** 引く手の高さ（0..1、体より先に上がる）。 */
export function pullRaise(s: HaulState): number {
  if (s.stage === HaulBeat.Haul) return Mathf.smoothStep(0, 1, Mathf.inverseLerp(0, 0.55, progress(s)));
  if (s.stage === HaulBeat.Settle) return 1;
  return 0;
}

/** 経過秒を進め、反動を減衰させる（C# の Update の共通処理）。 */
export function tickHaul(s: HaulState, dt: number): void {
  if (!s.active) return;
  s.strugglePulse = Mathf.moveTowards(s.strugglePulse, 0, dt * 4);
  s.yank = Mathf.moveTowards(s.yank, 0, dt * 5.5);
  s.elapsed += dt;
}

/** 掴む段（C# の TickGrab の値だけ）。 */
export function tickGrabValues(s: HaulState): void {
  const u = progress(s);
  s.crouch = Mathf.smoothStep(0, 1, Mathf.inverseLerp(0, 0.55, u));
  s.grip = Mathf.smoothStep(0, 1, Mathf.inverseLerp(0.20, 0.70, u));
  s.armPull = 0.60 * Mathf.smoothStep(0, 1, Mathf.inverseLerp(0.55, 1, u));
  s.lean = 0;
  s.lift = 0;
}

/** 引き上げ段（C# の TickHaul の値だけ）。 */
export function tickHaulValues(s: HaulState): void {
  const u = progress(s);
  const pull1 = Mathf.smoothStep(0, 1, Mathf.inverseLerp(0.06, 0.34, u));
  const sag = Math.sin(Math.PI * Mathf.inverseLerp(0.34, 0.58, u)) * 0.08;
  const pull2 = Mathf.smoothStep(0, 1, Mathf.inverseLerp(0.58, 0.94, u));
  s.lift = Mathf.clamp01(pull1 * 0.52 + pull2 * 0.52 - sag + 0.05 * s.yank);
  s.crouch = Mathf.clamp01(1 - Mathf.smoothStep(0, 1, Mathf.inverseLerp(0.45, 1, s.lift)) + sag * 1.6);
  s.lean = Math.sin(Math.PI * Mathf.clamp01(u * 1.25)) * 1.1;
  s.grip = 1;
  s.armPull = Mathf.lerp(0.60, 1, Mathf.smoothStep(0, 1, Mathf.inverseLerp(0, 0.08, u)));
  // 2 回目のぐいっは「始まった」ことだけ記録する。強さ（yank）は GroundHaulController が
  // 0.1 秒かけて立ち上げる（1 コマで 1 にすると姿勢が跳ぶ）。
  if (!s.secondYank && u >= 0.58) { s.secondYank = true; }
}

/** 髪を離す段（C# の TickRelease の値だけ）。 */
export function tickReleaseValues(s: HaulState): void {
  const u = progress(s);
  s.crouch = 0; s.lean = 0; s.lift = 1;
  s.grip = 1 - Mathf.smoothStep(0, 1, u);
  s.armPull = 0;
}

/** 拘束位置へ回り込む段（C# の TickSettle の値だけ）。 */
export function tickSettleValues(s: HaulState): void {
  s.crouch = 0; s.lean = 0; s.lift = 1;
  s.grip = 1 - Mathf.smoothStep(0, 1, Mathf.inverseLerp(0.3, 1, progress(s)));
  s.armPull = s.grip;
}

/** 引き起こしを選ぶか（C# の ShouldHaul）。 */
export function shouldHaul(active: boolean, distance: number, forced: boolean, chance: number, random: number): boolean {
  if (active || (!forced && distance > 2.2)) return false;
  return forced || random < chance;
}

/** 段を進める（C# の BeginStage）。 */
export function beginStage(s: HaulState, stage: HaulBeat, duration: number): void {
  s.stage = stage;
  s.elapsed = 0;
  s.duration = duration;
}

/** もがき 1 回（C# の Struggle）。規定回数で active が false になる。 */
export function struggle(s: HaulState): boolean {
  if (!s.active || (s.stage !== HaulBeat.Grab && s.stage !== HaulBeat.Haul)) return false;
  s.strugglePulse = 1;
  if (++s.struggles >= EscapeInputs) { s.active = false; return true; }
  return false;
}

/** 彼女の手首を引く先（C# の PullAnchor のオフセット部分）。 */
export function pullAnchorOffset(s: HaulState, shoulder: THREE.Vector3, herHips: THREE.Vector3,
  enemyPos: THREE.Vector3, enemyForward: THREE.Vector3): THREE.Vector3 {
  const toHer = herHips.clone().sub(enemyPos);
  toHer.y = 0;
  const dir = toHer.lengthSq() > 1e-4 ? toHer.normalize() : enemyForward.clone().setY(0).normalize();
  return shoulder.clone().addScaledVector(dir, 0.14).add(new THREE.Vector3(0, 0.22 * pullRaise(s) - 0.10, 0));
}

/** 敵が立つ位置（C# の Spot）。 */
export function haulSpot(head: THREE.Vector3, axis: THREE.Vector3, y: number, pull = 0): THREE.Vector3 {
  return head.clone().addScaledVector(axis, StandBeyondHead - pull).setY(y);
}

/** 拘束へ移る位置（C# の TickSettle の holdSpot）。 */
export function holdSpot(her: THREE.Vector3, forward: THREE.Vector3, prone: boolean, y: number): THREE.Vector3 {
  const dir = forward.clone().multiplyScalar(prone ? 1 : -1);
  return her.clone().addScaledVector(dir, C.BackGrabStandoff).setY(y);
}

