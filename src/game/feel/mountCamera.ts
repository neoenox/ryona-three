// Feel/GroundMountAttack.cs のカメラの選び方（FrameMount / FrameProneRoll / ScoreMountShot / ZoomOnFace / BackOffFromLens / 探索）の移植。
//
// 馬乗り（マウント）の間、彼女の顔が読める画を選んで固定する。
//   1. 跨った最初の 1 回で、彼女の体の脇から「顔が読める距離（水平 1.35〜1.95m）」の候補を総当たりで採点し、最良の画へカットする。
//   2. 以降は画を固定する。パンチの腕がレンズの前に来たときだけ、少しずらして避ける（HoldLensMargin 0.25m、追従 40/s）。
//      ずらしは前フレームの値を保ち（ヒステリシス）、足りないときだけ上限付きの速さで移す（毎フレームの左右の入れ替えを防ぐ）。
//   3. 固定の画で顔が隠れ続けた（0.4 秒）／背けたまま（0.6 秒）／レンズが敵に埋まりそうなときは、その時点の姿勢で選び直す。
//   4. 選んだ画は、顔が画面の高さの 16% になるまで画角を絞ってズームする（下限 20°）。
// 顔が映っているかは FaceVisibility（faceVisibility.ts）で測る。カメラ本体は ThirdPersonCamera.requestCinematicShot へ要求する。
// 値は Unity 版の最新（2026-11-23）に合わせてある。
import * as THREE from 'three';
import { Mathf } from '../../unity/math';
import {
  FacingLimit, lensClearance, measure, screenFaceSize,
  type BlockingFigure, type FaceCamera, type FaceHead, type FaceResult,
} from './faceVisibility';
import { MountBeat } from './groundMount';

// --- 候補（彼女の体の脇を中心に、頭の方向へ ±30° まで振る） ---
export const FaceDistances = [1.35, 1.55, 1.75, 1.95] as const;
export const FaceHeights = [0.9, 1.2, 1.5, 1.8, 2.1] as const;
export const FaceYaws = [-30, -15, 0, 15, 30] as const;
export const MountMaxElevation = 60;
/** レンズと敵の距離の下限（敵の関節球が画面を覆う距離）。 */
export const MountMinLens = 0.5;
/** 画を選ぶときのレンズの下限。 */
export const MountSelectLens = 0.62;
/** 顔が画面の高さに占める割合の下限（これ未満の画は不採用）。 */
export const MountMinFaceSize = 0.04;
/** 候補の全探索の間隔（秒）。間のフレームは、いまの画だけを測って使えなくなっていないかを見る。 */
export const MountSearchInterval = 0.2;
/** 1 フレームで測る候補の数。 */
export const MountCandidatesPerFrame = 12;
/** 寄せたときに顔が占める、画面の高さに対する割合の目標。 */
export const MountFaceTarget = 0.16;
/** 寄せるときの画角の下限（度）。 */
export const MountMinFov = 20;
/** 固定中にレンズ前の敵を避け始める余裕（ハード下限 0.5m に足す）。 */
export const HoldLensMargin = 0.25;
/** 固定中にレンズを逃がす動きの追従の速さ（1 秒あたり。既定は 13）。 */
export const HoldDodgeSharpness = 40;
/** 固定中にレンズを逃がす動きの速さの上限（m / 秒）。0.35m のずらしでも 1 フレームでは飛ばさない。 */
export const HoldDodgeSpeed = 4;
/** ずらす前の画がこの余裕まで空いたら、ずらしを元へ戻す（行き来して揺れないように余白を取る）。 */
export const HoldDodgeRelease = 0.2;
/** 固定の画で顔が隠れ続けたら選び直すまでの秒数。 */
export const HoldBlockedSeconds = 0.4;
/** 固定の画で顔を背け続けたら選び直すまでの秒数。 */
export const HoldTurnedSeconds = 0.6;
/** 降りる段（Dismount）で全身を映す、彼女の体の脇からの水平距離。 */
export const DismountDistance = 2.45;
/** 降りる段で全身を映す高さ（注視点から）。 */
export const DismountHeight = 1.65;
/** 降りる段の画を頭側へ寄せる量（足側だと顔が遠くなる）。 */
export const DismountHeadOffset = 0.45;
/** 降りる段の画へ寄る速さ（1 秒あたり）。顔の寄りから急に切らず、0.4 秒かけて引く。 */
export const DismountSharpness = 6;

/** 寝返りの画へ寄る速さ。既定の 13 だと 3.7m 離れた画へ 1 フレームで 0.7m 飛ぶ（実測 #23〜#26）。 */
export const RollShotSharpness = 6;

const UP = new THREE.Vector3(0, 1, 0);
const total = () => 2 * FaceYaws.length * FaceDistances.length * FaceHeights.length;

export interface MountCameraDeps {
  camera: {
    requestCinematicShot(position: THREE.Vector3, target: THREE.Vector3, cut?: boolean, fov?: number, sharpness?: number): void;
    baseFov(): number;
  };
  /** 彼女の頭の骨（位置と向き。Unity 空間）。顔の向き（読めるか）は頭の向きから測る。 */
  head(): FaceHead;
  /** 彼女の腰の位置。 */
  hips(): THREE.Vector3;
  /** 顔を隠しうる敵。 */
  figures(): readonly BlockingFigure[];
  /** unscaled の現在時刻（秒）。 */
  now(): number;
  nearClip?: number;
  log?(message: string): void;
}

/** 位置 → 注視点を向いた、描画しない測定用カメラ（C# の FaceProbe）。 */
export function makeProbe(position: THREE.Vector3, target: THREE.Vector3, fov: number, nearClip = 0.1): FaceCamera & { fieldOfView: number } {
  const forward = target.clone().sub(position);
  forward.normalize();
  // Unity の LookRotation(forward, up): right = cross(up, forward)
  let right = new THREE.Vector3().crossVectors(UP, forward);
  if (right.lengthSq() < 1e-8) right = new THREE.Vector3(1, 0, 0);
  right.normalize();
  const up = new THREE.Vector3().crossVectors(forward, right).normalize();
  return {
    position: position.clone(), right, up, fieldOfView: fov, nearClipPlane: nearClip,
    inverseTransformPoint(world: THREE.Vector3) {
      const d = world.clone().sub(position);
      return new THREE.Vector3(d.dot(right), d.dot(up), d.dot(forward));
    },
  };
}

/**
 * 画の移り変わり。水平の向きは鉛直軸まわりに回し、高さと水平距離は線形に補間する。
 * 直線補間だと反対側へ移るときに頭の真上を通る。この補間なら途中の高さは両端の間に収まる。
 */
export function blendShotOffset(from: THREE.Vector3, to: THREE.Vector3, t: number): THREE.Vector3 {
  const fromLength = Math.hypot(from.x, from.z);
  const toLength = Math.hypot(to.x, to.z);
  if (fromLength < 1e-4 || toLength < 1e-4) return from.clone().lerp(to, t);
  const length = Mathf.lerp(fromLength, toLength, t);
  const height = Mathf.lerp(from.y, to.y, t);
  // 鉛直軸まわりの回転角（AngleAxis(θ, up) が from を to へ回す θ）。x' = x cosθ + z sinθ なので、+z から +x への角を測る。
  let angle = Math.atan2(to.x, to.z) - Math.atan2(from.x, from.z);
  while (angle > Math.PI) angle -= 2 * Math.PI;
  while (angle <= -Math.PI) angle += 2 * Math.PI;
  const a = Math.atan2(from.x, from.z) + angle * t;
  return new THREE.Vector3(Math.sin(a) * length, height, Math.cos(a) * length);
}

/**
 * 使える画が無いときの退避先の順位（大きいほど良い）。顔の向きを先に見て、次に可視率を見る
 * （「遮るものの無い後頭部」＝可視率満点・表情は読めない、を選ばないため）。
 */
export function fallbackRank(reading: FaceResult): number {
  if (reading.readable) return 2 + reading.visible;
  if (reading.facingAngle <= FacingLimit) return 1 + reading.visible;
  return 1 - Mathf.clamp01(reading.facingAngle / 180);
}

/** 覆いかぶさった敵（顔の上 0.35〜1.2m、胴側へ 0.2m 寄る）がレンズと顔の間に入るか。 */
export function leanBlocksFace(face: THREE.Vector3, hips: THREE.Vector3, lens: THREE.Vector3): boolean {
  const toHips = hips.clone().sub(face);
  toHips.y = 0;
  if (toHips.lengthSq() > 1e-6) toHips.normalize(); else toHips.set(0, 0, 0);
  const a = face.clone().addScaledVector(UP, 0.35).addScaledVector(toHips, 0.2);
  const b = face.clone().addScaledVector(UP, 1.2).addScaledVector(toHips, 0.2);
  // レンズ→顔の線分と、カプセル軸 a-b の最短距離。
  const d1 = face.clone().sub(lens), d2 = b.clone().sub(a), r = lens.clone().sub(a);
  const s1 = d1.lengthSq(), e = d2.lengthSq(), f = d2.dot(r);
  const c = d1.dot(r), bb = d1.dot(d2);
  const den = s1 * e - bb * bb;
  let s = den > 1e-6 ? Mathf.clamp01((bb * f - c * e) / den) : 0;
  const t = Mathf.clamp01((bb * s + f) / e);
  s = Mathf.clamp01((bb * t - c) / s1);
  const dist = lens.clone().addScaledVector(d1, s).sub(a.clone().addScaledVector(d2, t)).length();
  return dist < 0.28;
}

export class MountCamera {
  // --- 状態（C# の End() が消すもの） ---
  private shotOffset = new THREE.Vector3();
  private rollFlank: THREE.Vector3 | null = null;
  private mountWanted = new THREE.Vector3();
  private holdValid = false;
  private holdPos = new THREE.Vector3();
  private holdTarget = new THREE.Vector3();
  private holdFov = 0;
  // 固定中にレンズを逃がすためのずらし（holdPos からの変位）。前フレームの値を保ち、足りないときだけ選び直す。
  private dodge = new THREE.Vector3();
  private dodgeTarget = new THREE.Vector3();
  private dodgeValid = false;
  private holdBlocked = 0;
  private holdTurned = 0;
  private nextHoldRepick = 0;
  private searchCursor = -1;
  private searchBestScore = -Number.MAX_VALUE;
  private searchBest = new THREE.Vector3();
  private searchFallbackRank = -Number.MAX_VALUE;
  private searchFallback = new THREE.Vector3();
  private searchHasCurrent = false;
  private searchCurrentInvalid = false;
  private nextMountSearch = 0;
  private mountLockUntil = 0;
  private lastTime = 0;

  // --- 読み取り（テストとログ用） ---
  mountFaceVisible = 1;
  mountFaceSize = 0;
  mountLens = Number.MAX_VALUE;
  mountFallback = false;
  /** 直近に採用した画のずらし（彼女の体の脇から）。 */
  get shot(): THREE.Vector3 { return this.shotOffset.clone(); }
  get isHolding(): boolean { return this.holdValid; }
  get holdFovValue(): number { return this.holdFov; }
  get holdPosition(): THREE.Vector3 { return this.holdPos.clone(); }
  get holdTargetPoint(): THREE.Vector3 { return this.holdTarget.clone(); }

  constructor(private readonly deps: MountCameraDeps) {}

  /** 馬乗りが終わった（C# の End）。画の選び直しに必要な状態を全部消す。 */
  reset(): void {
    this.shotOffset.set(0, 0, 0);
    this.holdValid = false;
    this.holdFov = 0;
    this.dodge.set(0, 0, 0);
    this.dodgeTarget.set(0, 0, 0);
    this.dodgeValid = false;
    this.holdBlocked = 0;
    this.holdTurned = 0;
    this.mountWanted.set(0, 0, 0);
    this.searchCursor = -1;
    this.mountLockUntil = 0;
    this.rollFlank = null;
  }

  /**
   * LateUpdate のカメラの分岐。どの画を要求するかを段階で決める。
   * @param bodyAxis 彼女の腰から頭への水平の向き（BodyAxis）。null なら頭と腰から求める
   * @param downIsForward うつ伏せ（前へ倒れた）か
   * @param progress いまの段階の進み（0..1）
   * @param fear 彼女の怯え（0..1）
   * @param deltaTime unscaled の経過秒
   */
  update(stage: MountBeat, progress: number, fear: number, downIsForward: boolean, bodyAxis: THREE.Vector3 | null, deltaTime: number): void {
    this.lastTime = this.deps.now();
    if (!bodyAxis) {
      // 彼女の腰から頭への水平の向き（C# の BodyAxis）。
      bodyAxis = this.deps.head().position.clone().sub(this.deps.hips());
      bodyAxis.y = 0;
      if (bodyAxis.lengthSq() > 1e-8) bodyAxis.normalize(); else bodyAxis.set(0, 0, 1);
    }
    if (stage === MountBeat.Dismount) {
      // 降りる段は、顔の寄りを保つと彼女が体を起こす途中で画から外れる。全身が入る脇の画へ引いて、
      // 段が終わるまで要求し続ける（途中で要求を止めると、通常カメラへの戻りが体の真上を通って脚だけになる）。
      this.frameDismount(bodyAxis);
    } else if (stage === MountBeat.Roll ||
      (stage === MountBeat.Mount && downIsForward && progress >= 0.55) ||
      (stage === MountBeat.Windup && this.shotOffset.lengthSq() === 0 && progress < 0.28)) {
      this.frameProneRoll(bodyAxis);
    } else if (stage >= MountBeat.Mount && fear >= 0.40 && (stage !== MountBeat.Mount || progress >= 0.72)) {
      this.frameMount(deltaTime);
    }
  }

  /** 仰向けに返されるとき: 腰の脇から斜めに見下ろす（注視点は腰に固定。頭寄りにするとカメラの移動が大きくなる）。 */
  frameProneRoll(axis: THREE.Vector3): void {
    const hips = this.deps.hips();
    // 寝返りのあいだ体軸が少し回るたびに cross(up, axis) の向きを選び直すと、
    // 左右の符号が反転して 3.7m の飛びになる（実測 mountprone #23〜#26）。最初の脇を保つ。
    if (!this.rollFlank) {
      const flank = new THREE.Vector3().crossVectors(UP, axis);
      if (flank.lengthSq() < 1e-6) flank.set(1, 0, 0);
      flank.normalize();
      if (flank.dot(new THREE.Vector3(0, 0, -1)) < 0) flank.negate();
      this.rollFlank = flank;
    }
    const target = hips.clone().addScaledVector(axis, 0.09).addScaledVector(UP, 0.32);
    const position = target.clone().addScaledVector(this.rollFlank, 1.85).addScaledVector(axis, 0.53).addScaledVector(UP, 1.18);
    this.deps.camera.requestCinematicShot(position, target, false, 0, RollShotSharpness);
  }

  /**
   * 降りる段（Dismount）の画。彼女が体を起こして脚を畳み始めても顔と上半身が画から外れないよう、
   * 顔の寄り（固定ショット）から、彼女の体の脇の少し頭寄りへ引いた全身の画へ移す。
   * 通常カメラ（ダウンの画）は腰の後ろへ回るため、そのまま戻すと体の真上を通って脚だけが映る。
   */
  frameDismount(axis: THREE.Vector3): void {
    const head = this.deps.head().position.clone();
    const hips = this.deps.hips();
    let flank = new THREE.Vector3().crossVectors(UP, axis);
    if (flank.lengthSq() > 1e-6) flank.normalize(); else flank.set(1, 0, 0);
    // 直前の顔の画と同じ脇へ留まる（全身の画で体の反対側へ飛ばさない）。
    if (this.shotOffset.x * flank.x + this.shotOffset.z * flank.z < 0) flank.negate();
    const target = head.clone().lerp(hips, 0.55).addScaledVector(UP, 0.35);
    const position = target.clone()
      .addScaledVector(flank, DismountDistance)
      .addScaledVector(axis, DismountHeadOffset)
      .addScaledVector(UP, DismountHeight);
    this.holdValid = false;
    this.dodgeValid = false;
    this.deps.camera.requestCinematicShot(position, target, false, 0, DismountSharpness);
  }

  /** 跨っている間の画。 */
  frameMount(deltaTime: number): void {
    const { camera } = this.deps;
    const head = this.deps.head().position.clone();
    const hips = this.deps.hips();
    const figures = this.deps.figures();
    const firstFrame = this.shotOffset.lengthSq() === 0;
    const now = this.deps.now();

    // 固定中: 普段は止めたまま。パンチの腕などがレンズの前に来たときだけ、少しずらして避ける。
    if (!firstFrame && this.holdValid) {
      const baseOffset = this.holdPos.clone().sub(this.holdTarget);
      const basePos = this.holdTarget.clone().add(baseOffset);
      const inner = MountMinLens + HoldLensMargin;
      const baseLens = lensClearance(basePos, figures);
      const currentLens = lensClearance(basePos.clone().add(this.dodge), figures);

      // ヒステリシス: いまのずらしでレンズの余裕（下限 + HoldLensMargin）が保てている間は、逃げ先を選び直さない。
      // 毎フレーム選び直すと 0.05m 刻みの別解（反対側など）へ飛び、敵が少し動くたびに画が入れ替わる。
      // ずらす前の画が十分に空いたら（敵が去ったら）、元のずらし無しへ戻す。
      if (!this.dodgeValid || currentLens < inner || baseLens >= inner + HoldDodgeRelease) {
        this.dodgeTarget.copy(this.backOffFromLens(this.holdTarget, baseOffset, figures, HoldLensMargin)).sub(baseOffset);
        this.dodgeValid = true;
      }

      // 目標のずらしへは上限付きの速さで寄せる（0.35m のずらしでも 1 フレームでは動かさない）。
      if (this.dodge.distanceToSquared(this.dodgeTarget) > 1e-12) {
        if (currentLens < MountMinLens) {
          // レンズが既に敵の中: 画の滑らかさより、遮蔽を映さないことを優先する。
          this.dodge.copy(this.dodgeTarget);
        } else {
          const approach = this.dodgeTarget.clone().sub(this.dodge).multiplyScalar(1 - Math.exp(-HoldDodgeSharpness * deltaTime));
          const maxStep = HoldDodgeSpeed * Math.max(0, deltaTime);
          if (approach.length() > maxStep) approach.setLength(maxStep);
          this.dodge.add(approach);
        }
      }

      const heldOffset = baseOffset.clone().add(this.dodge);
      const heldPos = basePos.clone().add(this.dodge);
      camera.requestCinematicShot(heldPos, this.holdTarget, false, this.holdFov, HoldDodgeSharpness);
      const held = this.probeFace(head, figures, this.holdTarget, heldOffset);
      this.mountFaceVisible = held.visible;
      this.mountFaceSize = this.faceSize(head, this.holdTarget, heldOffset);
      this.mountLens = lensClearance(heldPos, figures);

      // 固定の画で顔が隠れ続けた／背けたままなら、その時点の姿勢で選び直す。殴られた瞬間の一時的な遮りでは切り替えない。
      const hidden = held.visible < 0.5;
      const turned = !held.readable;
      this.holdBlocked = hidden ? this.holdBlocked + deltaTime : 0;
      this.holdTurned = turned ? this.holdTurned + deltaTime : 0;
      // 敵が覆いかぶさって固定の位置そのものに迫り、ずらしても下限を割るときは待たずに選び直す（下限の少し手前で切り替える）。
      // 判定は寄る前の「ずらし先」で行う: 寄っている途中で切り替えると、逃げている最中に毎フレーム切り替え続ける。
      const settledLens = lensClearance(basePos.clone().add(this.dodgeTarget), figures);
      const lensLost = settledLens < MountMinLens + 0.06;
      if (lensLost || ((this.holdBlocked >= HoldBlockedSeconds || this.holdTurned >= HoldTurnedSeconds) && now >= this.nextHoldRepick)) {
        this.nextHoldRepick = now + 2.0;
        this.holdTurned = 0;
        this.holdBlocked = 0;
        this.holdValid = false;
        this.shotOffset.set(0, 0, 0);
        this.mountWanted.set(0, 0, 0);
        this.deps.log?.(`[MountHold] repick (${lensLost ? 'lens blocked' : hidden ? 'face blocked' : 'face turned away'})`);
      }
      return;
    }

    const towardHead = head.clone().sub(hips);
    towardHead.y = 0;
    if (towardHead.lengthSq() > 1e-6) towardHead.normalize(); else towardHead.set(0, 0, 1);
    const flank = new THREE.Vector3().crossVectors(UP, towardHead).normalize();
    const target = head.clone().lerp(hips, 0.31).addScaledVector(UP, 0.19);

    // 候補は彼女の体の脇から、顔が読める距離で撮るものだけ。レンズと敵の距離は「条件」として使い、遠いほど得をする加点はしない。
    const hasCurrent = !firstFrame && this.mountWanted.lengthSq() !== 0;
    const currentScore = hasCurrent ? this.scoreMountShot(head, hips, target, this.mountWanted, this.mountWanted, figures).score : -Number.MAX_VALUE;
    const currentInvalid = hasCurrent && currentScore <= -Number.MAX_VALUE / 2;

    // 最初の 1 回（跨った瞬間のカット）だけまとめて測り、以降は毎フレーム少しずつ測る。
    if (!hasCurrent) {
      this.startSearch(hasCurrent, currentInvalid);
      this.stepSearch(head, hips, target, flank, figures, Number.MAX_SAFE_INTEGER, currentScore);
    } else {
      const urgent = currentInvalid && !this.mountFallback;
      if (this.searchCursor < 0 && (urgent || now >= this.nextMountSearch)) {
        this.nextMountSearch = now + MountSearchInterval;
        this.startSearch(hasCurrent, currentInvalid);
      }
      if (this.searchCursor >= 0) this.stepSearch(head, hips, target, flank, figures, MountCandidatesPerFrame, currentScore);
    }

    if (firstFrame) this.shotOffset.copy(this.mountWanted);
    else this.shotOffset.copy(blendShotOffset(this.shotOffset, this.mountWanted, 1 - Math.exp(-3 * deltaTime)));

    this.reportShot(head, target, figures, firstFrame);

    if (firstFrame) {
      this.holdTarget.copy(target);
      this.holdPos.copy(target).add(this.backOffFromLens(target, this.shotOffset, figures));
      // 前の跨りのずらしを持ち越さない（新しい画から改めて逃げ先を決める）。
      this.dodge.set(0, 0, 0);
      this.dodgeTarget.set(0, 0, 0);
      this.dodgeValid = false;
      this.zoomOnFace(head, hips, figures);
      this.holdValid = true;
      // 跨った瞬間のカットは寄せた画へ直接切る（遠い画から寄っていく動きは出さない）。
      camera.requestCinematicShot(this.holdPos, this.holdTarget, true, this.holdFov);
    }
  }

  // ------------------------------------------------------------------ ズーム
  /** 固定の画で顔を大きく映す。位置は選んだ画のまま、注視点を顔へ寄せて画角を絞る。 */
  private zoomOnFace(head: THREE.Vector3, hips: THREE.Vector3, figures: readonly BlockingFigure[]): void {
    this.holdFov = 0;
    const aim = head.clone().lerp(hips, 0.12).addScaledVector(UP, 0.03);
    const baseFov = this.deps.camera.baseFov();
    const reading = this.probeFace(head, figures, aim, this.holdPos.clone().sub(aim));
    if (!reading.readable || reading.inFrame < 0.99) {
      this.deps.log?.(`[MountZoom] keep (aim face unreadable v=${reading.visible.toFixed(2)} f=${reading.inFrame.toFixed(2)})`);
      return;
    }
    this.holdTarget.copy(aim);

    // 基準はカメラの通常の画角（選び直しのときは既に絞った画角になっているので、今の画角で測ると「もう十分大きい」と判定してしまう）。
    const probe = makeProbe(this.holdPos, aim, baseFov, this.deps.nearClip);
    const headProxy = this.headOf(head);
    const size = screenFaceSize(probe, headProxy);
    if (size <= 1e-4 || size >= MountFaceTarget) return;

    const tan = Math.tan(baseFov * 0.5 * Math.PI / 180) * size / MountFaceTarget;
    let fov = Math.max(MountMinFov, 2 * Math.atan(tan) * 180 / Math.PI);
    // 絞った画で顔が枠から外れるなら、収まるまで広げる。
    for (; fov < baseFov; fov += 3) {
      probe.fieldOfView = fov;
      const zoomed = measure(probe, headProxy, figures);
      if (zoomed.inFrame >= 0.99 && zoomed.readable) break;
    }
    if (fov >= baseFov - 0.5) return;
    this.holdFov = fov;
    this.deps.log?.(`[MountZoom] fov ${baseFov.toFixed(0)}->${fov.toFixed(0)} face ${(size * 100).toFixed(1)}%`);
  }

  // ------------------------------------------------------------------ 探索
  private startSearch(hasCurrent: boolean, currentInvalid: boolean): void {
    this.searchCursor = 0;
    this.searchBestScore = -Number.MAX_VALUE;
    this.searchBest.set(0, 0, 0);
    this.searchFallbackRank = -Number.MAX_VALUE;
    this.searchFallback.set(0, 0, 0);
    this.searchHasCurrent = hasCurrent;
    this.searchCurrentInvalid = currentInvalid;
  }

  /** 候補を budget 個だけ測る。全部測り終えたら、切り替えるべきなら mountWanted を更新する（判定は全部測ってから 1 度だけ）。 */
  private stepSearch(head: THREE.Vector3, hips: THREE.Vector3, target: THREE.Vector3, flank: THREE.Vector3,
    figures: readonly BlockingFigure[], budget: number, currentScore: number): void {
    const count = total();
    if (this.searchFallback.lengthSq() === 0) {
      this.searchFallback.copy(flank).multiplyScalar(FaceDistances[0]).addScaledVector(UP, FaceHeights[0]);
    }

    for (let n = 0; n < budget && this.searchCursor < count; this.searchCursor++) {
      let i = this.searchCursor;
      const h = i % FaceHeights.length; i = Math.trunc(i / FaceHeights.length);
      const d = i % FaceDistances.length; i = Math.trunc(i / FaceDistances.length);
      const y = i % FaceYaws.length; i = Math.trunc(i / FaceYaws.length);
      const side = i;

      const elevation = Math.atan2(FaceHeights[h], FaceDistances[d]) * 180 / Math.PI;
      if (elevation > MountMaxElevation) continue;
      n++;

      const sideFlank = side === 0 ? flank.clone() : flank.clone().negate();
      // 脇の向きから、頭の方へ振る（± は側によらず頭の方向へ回すため符号を合わせる）。
      const yaw = FaceYaws[y] * (side === 0 ? 1 : -1) * Math.PI / 180;
      // Quaternion.AngleAxis(yaw, up) * v: x' = x cos + z sin, z' = -x sin + z cos
      const c = Math.cos(yaw), s = Math.sin(yaw);
      const horizontal = new THREE.Vector3(sideFlank.x * c + sideFlank.z * s, sideFlank.y, -sideFlank.x * s + sideFlank.z * c);
      const candidate = horizontal.multiplyScalar(FaceDistances[d]).addScaledVector(UP, FaceHeights[h]);
      const r = this.scoreMountShot(head, hips, target, candidate, this.searchHasCurrent ? this.mountWanted : candidate, figures);
      if (r.score > this.searchBestScore) {
        this.searchBestScore = r.score;
        this.searchBest.copy(candidate);
      }

      // 退避先: 遠くへ逃げず、顔が読める候補。レンズ下限を割らない候補を先に、同じ読みやすさならレンズに余裕がある方、同点なら近い方。
      const rank = (r.lens >= MountMinLens ? 100 : 0) + fallbackRank(r.reading) * 10 + Math.min(r.lens, 1.5);
      if (rank > this.searchFallbackRank ||
        (Math.abs(rank - this.searchFallbackRank) < 1e-6 && candidate.lengthSq() < this.searchFallback.lengthSq())) {
        this.searchFallbackRank = rank;
        this.searchFallback.copy(candidate);
      }
    }

    if (this.searchCursor < count) return;
    this.searchCursor = -1;

    const anyValid = this.searchBestScore > -Number.MAX_VALUE / 2;
    const chosen = anyValid ? this.searchBest.clone() : this.searchFallback.clone();
    this.mountFallback = !anyValid;

    // ヒステリシス: いまの画より明らかに良いときだけ、固定時間が明けてから切り替える。いまの画が使えなくなったときは待たない。
    const now = this.deps.now();
    const invalidNow = this.searchCurrentInvalid || currentScore <= -Number.MAX_VALUE / 2;
    if (!this.searchHasCurrent || invalidNow || (now >= this.mountLockUntil && this.searchBestScore > currentScore + 0.15)) {
      if (!this.searchHasCurrent || !chosen.equals(this.mountWanted)) this.mountLockUntil = now + 0.6;
      this.mountWanted.copy(chosen);
    }
  }

  /** 画を要求し、その画の測定値を残す。 */
  private reportShot(head: THREE.Vector3, target: THREE.Vector3, figures: readonly BlockingFigure[], cut: boolean): void {
    const offset = this.backOffFromLens(target, this.shotOffset, figures);
    this.deps.camera.requestCinematicShot(target.clone().add(offset), target, cut);
    const shot = this.probeFace(head, figures, target, offset);
    this.mountFaceVisible = shot.visible;
    this.mountFaceSize = this.faceSize(head, target, offset);
    this.mountLens = lensClearance(target.clone().add(offset), figures);
  }

  // ------------------------------------------------------------------ 採点
  /** マウントの画の得点。使えない画（レンズ前に敵・顔が小さすぎる・顔が読めない）は -MAX。 */
  scoreMountShot(head: THREE.Vector3, hips: THREE.Vector3, target: THREE.Vector3, candidate: THREE.Vector3,
    current: THREE.Vector3, figures: readonly BlockingFigure[]): { score: number; reading: FaceResult; lens: number } {
    const position = target.clone().add(candidate);
    const lens = lensClearance(position, figures);
    const reading = this.probeFace(head, figures, target, candidate);
    const none = -Number.MAX_VALUE;
    if (lens < MountSelectLens) return { score: none, reading, lens };

    // 画は固定なので、この後に敵が覆いかぶさっても顔が隠れない位置を選ぶ。
    if (leanBlocksFace(head, hips, position)) return { score: none, reading, lens };

    const size = this.faceSize(head, target, candidate);
    if (size < MountMinFaceSize) return { score: none, reading, lens };

    // 後頭部の画は Visible が満点でも表情が読めない。減点ではなく不採用にする。
    if (!reading.readable) return { score: none, reading, lens };

    let score = reading.visible + (reading.inFrame >= 0.99 ? 0 : -0.5);
    // レンズが下限に近い画（0.65〜0.95m）は少し減点。それより遠くても加点はしない。
    if (lens < 0.95) score -= 0.3 * (0.95 - lens) / 0.3;
    // 顔が大きいほど少しだけ得（最大 +0.2）。
    score += Math.min(size, 0.10) * 2;
    // 顔の正面に近い画ほど得（最大 +0.4）。
    score += 0.4 * Mathf.clamp01(1 - reading.facingAngle / FacingLimit);

    const far = FaceDistances[FaceDistances.length - 1];
    const near = FaceDistances[0];
    const horizontal = Math.hypot(candidate.x, candidate.z);
    score -= 0.35 * Mathf.inverseLerp(near, far, horizontal);

    // 反対側へ回る画は、明らかに良いときだけにする（側が毎フレーム入れ替わると画が揺れる）。
    if (candidate.x * current.x + candidate.z * current.z < 0) score -= 0.25;
    return { score, reading, lens };
  }

  /**
   * 要求する画のレンズ前に敵の体が入ったら、カメラを少しずらす（毎フレーム）。後ろ・左右へ最大 0.35m ずらし、余裕が最も大きい位置を使う。
   * 上へはずらさない（見下ろしが深くなる）。小さくずらして足りたら、それ以上は動かさない（画の揺れを最小にする）。
   */
  backOffFromLens(target: THREE.Vector3, offset: THREE.Vector3, figures: readonly BlockingFigure[], margin = 0.06): THREE.Vector3 {
    const maxShift = 0.35;
    const maxLength = 3.0;
    const length = offset.length();
    if (length < 0.01 || figures.length === 0) return offset.clone();
    let best = lensClearance(target.clone().add(offset), figures);
    if (best >= MountMinLens + margin) return offset.clone();

    const back = offset.clone().divideScalar(length);
    let side = new THREE.Vector3().crossVectors(UP, back);
    side = side.lengthSq() > 1e-4 ? side.normalize() : new THREE.Vector3(1, 0, 0);
    const dirs = [
      back, side, side.clone().negate(),
      back.clone().add(side).normalize(), back.clone().sub(side).normalize(),
    ];

    let chosen = offset.clone();
    for (let shift = 0.05; shift <= maxShift + 1e-4; shift += 0.05) {
      for (const dir of dirs) {
        const candidate = offset.clone().addScaledVector(dir, shift);
        if (candidate.length() > maxLength) continue;
        // 地面へ潜らせない。
        if (candidate.y < 0.3) continue;
        const lens = lensClearance(target.clone().add(candidate), figures);
        if (lens > best) { best = lens; chosen = candidate; }
      }
      if (best >= MountMinLens + margin) break;
    }
    return chosen;
  }

  // ------------------------------------------------------------------ 測定
  private headOf(_position: THREE.Vector3): FaceHead {
    return this.deps.head();
  }

  private probeFace(head: THREE.Vector3, figures: readonly BlockingFigure[], target: THREE.Vector3, offset: THREE.Vector3): FaceResult {
    const probe = makeProbe(target.clone().add(offset), target, this.deps.camera.baseFov(), this.deps.nearClip);
    return measure(probe, this.headOf(head), figures);
  }

  private faceSize(head: THREE.Vector3, target: THREE.Vector3, offset: THREE.Vector3): number {
    const probe = makeProbe(target.clone().add(offset), target, this.deps.camera.baseFov(), this.deps.nearClip);
    return screenFaceSize(probe, this.headOf(head));
  }
}

