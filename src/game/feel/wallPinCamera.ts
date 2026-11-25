// PinHoldPose.cs のうち「壁押さえつけのカメラ」（LateUpdate の IsWallTransition / IsWallPin の枝）の移植。
//
// 壁へ押し出される間・押さえつけられている間・二人がかり（Y 字）・三人がかり・投げ捨ての間、彼女の顔が読める固定のショットを要求する。
//   ・壁の遷移（掴み・せり上がり・投げ・叩きつけ・ずり落ち・両腕・引き起こし・投げ捨て）: 彼女と壁の間の注視点を、斜め上から。
//   ・押さえつけ（膝・猶予）: 彼女と拘束役の間（45%）を注視点に、WallHeldShot（膝が入る瞬間は WallKneeShot へ寄る）。背の低い拘束役は彼女の側へ寄って顔を覗く。
//   ・二人がかり／三人がかり: WallSplitCamera の正面の画。入った瞬間の二人の位置で構図を決め、打撃中は動かさない（入った 1 回だけ cut）。
//     彼女の頭が画面の端へ寄ったら、注視点を頭の方へずらして枠内へ戻す（HeadSafeFrame 0.70）。
// 顔が映っているかは FaceVisibility で測れる（段ごとの可視率の下限は faceVisibility.ts の RequiredRatio）。
import * as THREE from 'three';
import { CombatConstants } from '../../core';
import { Mathf } from '../../unity/math';
import { WallStage } from '../grappleSession';
import { buildWallSplitShot } from './wallSplitCamera';
import { makeProbe } from './mountCamera';

/** 壁押さえつけ（膝・猶予）のカメラ位置（彼女と拘束役の間の注視点からのずれ、m）。顔の可視率テストで 85% を選んだ値（2026-11-15）。 */
export const WallHeldShot = new THREE.Vector3(-2.25, -0.10, -1.75);
/** 膝が入る瞬間に寄るカメラ位置。高さは WallHeldShot と同じだけ下げる。 */
export const WallKneeShot = new THREE.Vector3(-1.35, -0.10, -1.65);
/** 頭をここより画面の内側に収める（画面の中心からの比率。1 = 画面の端）。 */
export const HeadSafeFrame = 0.70;

const UP = new THREE.Vector3(0, 1, 0);

/** 壁の状態（PlayerGrapple / WallDirector から写した値）。 */
export interface WallPinView {
  /** 壁へ押し出される・投げ捨てられるなどの遷移中（Held 以外）。 */
  isWallTransition: boolean;
  isWallToss: boolean;
  wallPhase: WallStage;
  wallPhaseProgress: number;
  wallSlideWeight: number;
  wallTossLower: number;
  wallFaceZ: number;
  kneePulse: number;
  wallEntranceLook: number;
  wallSplitWeight: number;
  wallSplitWeightR: number;
  wallGangWeight: number;
  wallSplitCameraPushTarget: number;
}

export interface WallPinCameraDeps {
  camera: { requestCinematicShot(position: THREE.Vector3, target: THREE.Vector3, cut?: boolean, fov?: number, sharpness?: number): void };
  /** 彼女の頭の位置（Unity 空間）。リグが無ければ null。 */
  head(): THREE.Vector3 | null;
  /** いまの縦の画角（度）と縦横比。 */
  fov(): number;
  aspect(): number;
}

export class WallPinCamera {
  private splitFramed = false;
  private splitAssistRef: unknown = null;
  private splitGang = false;
  private splitCaptorAnchor = new THREE.Vector3();
  private splitAssistAnchor = new THREE.Vector3();
  private splitPush = 0;
  private headFrameShift = new THREE.Vector3();

  constructor(private readonly deps: WallPinCameraDeps) {}

  /** 壁押さえつけが終わった（拘束が解けた）。次の Y 字は基準を取り直してから始める。 */
  reset(): void {
    this.splitFramed = false;
    this.splitAssistRef = null;
    this.splitGang = false;
    this.splitPush = 0;
    this.headFrameShift.set(0, 0, 0);
  }

  /** 直近の構図（テスト用）。 */
  get isSplitFramed(): boolean { return this.splitFramed; }

  /**
   * 毎フレーム。壁の拘束中（isWall）にだけ呼ぶ。
   * @param herPos 彼女の位置、herForward 彼女の向き（Unity 空間）
   * @param captorPos 拘束役の位置、captorHeight 拘束役の背丈（背の低い敵は彼女の側へ寄る）
   * @param assistPos アシスト（二人目）の位置。居なければ null（離れた直後は拘束役を彼女の反対側へ鏡映して代用する）
   * @param assist アシスト／三人目の同一性（入れ替わりの検出用）
   * @param isHeld 押さえつけ（Held 以降）か。遷移中は false
   * @param unscaledDt unscaled の経過秒
   */
  update(view: WallPinView, herPos: THREE.Vector3, herForward: THREE.Vector3, captorPos: THREE.Vector3, captorHeight: number,
    assistPos: THREE.Vector3 | null, assist: unknown, unscaledDt: number): void {
    const { camera } = this.deps;

    if (view.isWallTransition) {
      let target = new THREE.Vector3(herPos.x, 1.02 - 0.19 * view.wallSlideWeight, (herPos.z + view.wallFaceZ - 0.4) * 0.5);
      const close = view.wallPhase === WallStage.Restrain ? Mathf.smoothStep(0, 1, view.wallPhaseProgress) : 0;
      let offset = new THREE.Vector3(-2.75, 0.48, -1.35).lerp(WallHeldShot, close);
      if (view.isWallToss) {
        const wide = view.wallPhase === WallStage.TossWindup ? view.wallTossLower : 1;
        target = herPos.clone().lerp(captorPos, 0.40);
        target.y = captorPos.y + Mathf.lerp(1.02, 0.86, wide);
        offset = WallHeldShot.clone().lerp(new THREE.Vector3(-2.70, 0.52, -2.20), wide);
      }
      camera.requestCinematicShot(target.clone().add(offset), target);
      return;
    }

    // 押さえつけ（Held 以降）。壁押さえつけは、部屋側（-Z）から斜めに覗く固定ショット。
    const her = herPos.clone().addScaledVector(UP, 1.02);
    const him = captorPos.clone().addScaledVector(UP, 1.02);
    const heldTarget = her.clone().lerp(him, 0.45);
    const knee = Mathf.smoothStep(0, 1, view.kneePulse);
    const heldOffset = WallHeldShot.clone().lerp(WallKneeShot, knee);

    // 背の低い拘束役は、彼の頭と肩が彼女の顔の高さに来て顔を隠す。カメラを彼女の側へ寄せて、彼の体の横から顔を覗く。
    const shortT = Mathf.inverseLerp(1.79, 1.72, captorHeight);
    heldOffset.add(new THREE.Vector3(0.65, -0.15, 0.55).multiplyScalar(shortT));
    const heldShot = heldTarget.clone().add(heldOffset);

    // 二人目が右手首を取った時点で正面の画へ切り替える（拘束役が横へ回り込み始める）。
    if (Math.max(view.wallSplitWeight, view.wallSplitWeightR) > 0.01) {
      // 構図の基準を取るのは、Y 字に入った瞬間と、アシストが入れ替わった／3 人目が加わったときだけ。
      const gang = view.wallGangWeight > 0.5;
      const reframe = !this.splitFramed || assist !== this.splitAssistRef || gang !== this.splitGang;
      if (reframe) {
        this.splitCaptorAnchor.copy(captorPos);
        // アシストが離れた直後は、拘束役を彼女の反対側へ鏡映して代用する。
        this.splitAssistAnchor.copy(assistPos ?? herPos.clone().add(herPos.clone().sub(captorPos)));
        this.splitAssistRef = assist;
        this.splitGang = gang;
      }

      const built = buildWallSplitShot(herPos, herForward, this.splitCaptorAnchor, this.splitAssistAnchor, {},
        CombatConstants.WallGangCameraBack * view.wallGangWeight, CombatConstants.WallGangCameraShift * view.wallGangWeight);
      const splitShot = built.position.clone();
      const splitTarget = built.target.clone();

      // 段階が進むほど彼女へ寄る（序盤は引き、締めで大きく寄る）。打撃ごとの段差が出ないよう緩く追う。
      this.splitPush = Mathf.lerp(this.splitPush, view.wallSplitCameraPushTarget, 1 - Math.exp(-1.5 * unscaledDt));
      const lowering = Mathf.inverseLerp(0.10, 0.15, this.splitPush);
      splitTarget.y += 0.03 * lowering;
      splitShot.y += 0.06 * lowering;
      const pushed = splitTarget.clone().add(splitShot.clone().sub(splitTarget).multiplyScalar(1 - 0.40 * this.splitPush));
      this.keepHeadInFrame(pushed, splitTarget, unscaledDt);

      // Y 字に入る瞬間は、押さえつけの画から 1 回だけ意図的にカットする（角度で補間すると拘束役の背中の後ろを通り、顔が隠れる）。
      const cut = !this.splitFramed;
      this.splitFramed = true;
      camera.requestCinematicShot(pushed, splitTarget, cut);
      return;
    }

    this.splitFramed = false;
    this.headFrameShift.set(0, 0, 0);
    this.splitAssistRef = null;
    this.splitPush = 0;
    camera.requestCinematicShot(heldShot, heldTarget);
  }

  /**
   * 二人・3 人がかりの固定の構図で、彼女の頭が画面の端へ寄ったら、注視点を頭の方へずらして枠内へ戻す。
   * 頭が枠内にある間は何もしない（ずらし量は緩く 0 へ戻す）。寄せは 12/s、戻しは 1.5/s。
   */
  private keepHeadInFrame(shot: THREE.Vector3, target: THREE.Vector3, unscaledDt: number): void {
    const headPos = this.deps.head();
    if (!headPos) return;
    const head = headPos.clone().addScaledVector(UP, 0.06);
    const tanV = Math.tan(this.deps.fov() * 0.5 * Math.PI / 180);
    const tanH = tanV * this.deps.aspect();

    // 今のずらし量を含めた構図で、頭が安全な枠に入るまで注視点を頭へ寄せる。
    let wanted = new THREE.Vector3();
    for (let t = 0; t <= 0.81; t += 0.1) {
      const aim = target.clone().add(head.clone().sub(target).multiplyScalar(t));
      if (aim.clone().sub(shot).lengthSq() < 1e-6) break;
      const probe = makeProbe(shot, aim, this.deps.fov());
      const local = probe.inverseTransformPoint(head);
      if (local.z <= 0.05) break;
      const x = local.x / (local.z * tanH);
      const y = local.y / (local.z * tanV);
      wanted = head.clone().sub(target).multiplyScalar(t);
      if (Math.abs(x) <= HeadSafeFrame && Math.abs(y) <= HeadSafeFrame) break;
    }
    // 打撃ごとに画が跳ねないよう緩く追う（寄せるのは速く、戻すのはゆっくり）。
    const rate = wanted.lengthSq() > this.headFrameShift.lengthSq() ? 12 : 1.5;
    this.headFrameShift.lerp(wanted, 1 - Math.exp(-rate * unscaledDt));
    target.add(this.headFrameShift);
  }
}
