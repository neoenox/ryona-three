// ThirdPersonCamera.cs の移植。三人称カメラ。被弾時に寄る（仕様書 §2）ための目標距離を外部から差し替えられる。
// Unity の Transform / Camera / Physics / InputReader は、位置と向き（Unity 空間）を出すクラスと注入する口に置き換えた。
// ベルト（横スクロール）モードが主。マウス視点（BeltMode = false）は球キャストを注入すれば動く。
import * as THREE from 'three';
import { GrappleKind } from '../core';
import { RyonaConfig } from './config/ryonaConfig';
import { Mathf, Vec, angleBetween, cross, euler, lerpV, lookRotation, slerp } from '../unity/math';

/** 彼女（追う対象）の位置と向き（Unity 空間）。 */
export interface CameraTarget { readonly position: THREE.Vector3; readonly forward: THREE.Vector3 }

/** カメラが読む周辺（アニメータ・拘束）。無ければ読まない。 */
export interface CameraWorld {
  /** 倒れている（Down）か。 */
  isDown?(): boolean;
  /** 倒れたとき見る腰の位置（リグが準備できているとき）。無ければ DownPivotHeight。 */
  hipsPosition?(): THREE.Vector3 | null;
  /** 拘束の種類（ベアハッグで引く）。拘束されていなければ null。 */
  grappleKind?(): GrappleKind | null;
  /** 球キャスト（半径 r）。最初から重なっているものと敵は除いた、最も近い当たりまでの距離。無ければ null。 */
  sphereCast?(origin: THREE.Vector3, radius: number, direction: THREE.Vector3, distance: number): number | null;
  /** 世界の点を画面（0..1）へ投影する。z <= 0 は背後。 */
  project?(point: THREE.Vector3): { x: number; y: number; z: number };
  /** 縦の画角（度）の読み書き。 */
  fov?: { get(): number; set(v: number): void };
}

/** 毎フレームの入力と時間。 */
export interface CameraFrame {
  /** Time.deltaTime（ヒットストップ中は 0）。 */
  deltaTime: number;
  /** Time.unscaledDeltaTime。 */
  unscaledDeltaTime: number;
  /** Time.time。 */
  time: number;
  /** 縦のホイール入力（上が正）。 */
  scroll?: number;
  /** マウスの移動量（BeltMode でないときだけ使う）。 */
  look?: { x: number; y: number };
}

/** ダウン中にカメラを引く倍率（近すぎて敵が画面を覆うのを避ける）。 */
export const DownDistancePullback = 1.25;
/** ダウン中にカメラを少し下げる角度（度）。引くと高さが上がるため、見下ろしを緩める。 */
export const DownPitchBiasAdjust = -6;

/**
 * 画角の上端に見切れないために必要な距離。
 *
 * カメラは注視点 pivot から direction（注視点 → カメラ）へ距離 d のところにあり、pivot を見ている。
 * 頭頂 top は、カメラから見て「注視点より along だけカメラ寄り・軸から perp だけ外」にあるので、
 * 軸からの角度は atan(perp / (d − along))。これが halfFov − margin 以下になる d を返す。
 * 元の距離のままで収まるなら 0 を返す（呼び側は max で使う）。
 */
export function distanceToFitTop(
  top: THREE.Vector3, pivot: THREE.Vector3, direction: THREE.Vector3, fovDegrees: number, marginDegrees = 2.5,
): number {
  const dir = direction.clone().normalize();
  const v = top.clone().sub(pivot);
  const along = v.dot(dir);
  const perp = v.clone().addScaledVector(dir, -along);
  // 注視点より下にある点は画角の下端側なので、上端の見切れ補正は要らない（カメラの up はほぼワールドの up）。
  if (perp.y <= 0) return 0;
  const tanLimit = Math.tan(Math.max(0.05, fovDegrees / 2 - marginDegrees) * Math.PI / 180);
  const distance = perp.length() / tanLimit + along;
  return distance > 0 ? distance : 0;
}

const ClosestShotZoom = 0.85;
const CinematicExitSeconds = 0.70;
/** 見切れ対象の頭頂が大きく飛んだときの 1 フレーム最大移動量。 */
const HeadroomMaxStep = 0.08;
const DefaultCinematicSharpness = 13;

export class ThirdPersonCamera {
  // --- 調整値（RyonaConfig.Camera が真実源） ---
  pivotOffset = new THREE.Vector3(0, 1.45, 0);
  distance = 5.2;
  minDistance = 1.2;
  maxDistance = 6;
  mouseSensitivity = 2.2;
  minPitch = -15;
  maxPitch = 60;
  followSharpness = 16;
  bearHugDistanceScale = 1.32;
  beltMode = true;
  beltMinZoomDistance = 3.8;
  beltCloseUpMinDistance = 0.82;
  beltPitch = 14;
  beltYaw = 0;
  beltPivotHeight = 0.86;
  beltLookAhead = 1.8;
  beltFollowSharpness = 8;
  downFollowSharpness = 16;
  beltMinX = -16;
  beltMaxX = 34;
  /** カメラが付いてくる距離。画面の端までは自分で歩ける（ベルトの手触り）。 */
  beltDeadZone = 1;
  effectDecay = 4;
  downPivotHeight = 0.45;
  downDistanceScale = 1.2;
  downBlendSeconds = 0.3;
  downYawBias = 0;
  downPitchBias = 0;

  /** 関所（BeltStageGate）が決める、カメラの進行上限・後退下限。 */
  gateMaxX = Number.POSITIVE_INFINITY;
  gateMinX = Number.NEGATIVE_INFINITY;

  /** 死亡カメラが引きを押し直している間は true。拘束側の寄りがこれを消さないようにする。 */
  deathFramingActive = false;
  /** 見切れ補正の対象（拘束役の頭頂）。null なら補正しない。 */
  private headroomTop: THREE.Vector3 | null = null;

  // --- 出力（Unity 空間） ---
  readonly position = new THREE.Vector3();
  rotation = new THREE.Quaternion();
  /** 一度でも構図を決めたか。起動直後は投影が当てにならない。 */
  framed = false;

  target: CameraTarget | null;
  world: CameraWorld;

  private _beltX = 0;
  private beltLead = 0;
  private bearHugBlend = 0;
  private downBlend = 0;
  private yaw = 0;
  private pitch = 10;
  private initialDistance = 5.2;
  private targetDistance = 5.2;
  private smoothPivot = new THREE.Vector3();
  private blockLogAt = -999;

  // --- 演出用の状態（distance とは独立。ユーザーのスクロールを壊さないため） ---
  private pushScale = 1;
  private pushRemaining = 0;
  private pushDuration = 0;
  private pullScale = 1;
  private pullRemaining = 0;
  private pullDuration = 0;
  private pivotMeters = 0;
  private pivotRemaining = 0;
  private pivotDuration = 0;

  private focusX = 0;
  private focusPitch = 0;
  private focusYaw = 0;
  private focusRemaining = 0;
  private focusDuration = 0;
  private cinematicRequested = false;
  private cinematicActive = false;
  private cinematicCut = false;
  private cinematicPosition = new THREE.Vector3();
  private cinematicTarget = new THREE.Vector3();
  private shotPosition = new THREE.Vector3();
  private shotTarget = new THREE.Vector3();
  private cinematicSharpness = DefaultCinematicSharpness;
  private cinematicFov = 0;
  private baseFovValue = -1;

  // 演出ショットが終わったあと、最後の画から通常カメラへ戻る補間。cut: true の意図的なカットはここを通さない。
  private exitFromPosition = new THREE.Vector3();
  private exitFromRotation = new THREE.Quaternion();
  private lastCinematicPosition = new THREE.Vector3();
  private lastCinematicRotation = new THREE.Quaternion();
  private lastCinematicCut = false;
  private exitRemaining = 0;
  /** 次の演出終了で、通常カメラへ補間せずに切り替える（補間の直線が体を通るのを避ける）。 */
  private cutExitPending = false;

  // このフレームで実際に使う値（毎フレーム tickEffects が更新する）
  private _distanceScale = 1;
  private _pivotOffsetY = 0;
  private holdingFocusThisFrame = false;
  private holdingFocusBelt = false;

  private frame: CameraFrame = { deltaTime: 0, unscaledDeltaTime: 0, time: 0 };
  log: ((message: string) => void) | null = null;

  constructor(target: CameraTarget | null, world: CameraWorld = {}, camdist?: number) {
    this.target = target;
    this.world = world;
    this.applyConfig();
    // 起動引数は「設定より優先する唯一の実行時上書き」。構図を撮り比べるときだけ使う（-camdist）。
    const overridden = camdist !== undefined && camdist > 1;
    if (overridden) this.distance = camdist!;
    this._beltX = target ? target.position.x : 0;
    this.initialDistance = this.distance;
    this.targetDistance = this.distance;
    this.smoothPivot.copy(this.pivot());
    RyonaConfig.onChanged(() => this.applyConfig());
  }

  /** 設定アセットの値を実行時のフィールドへ写す。ここ以外で調整値の既定値を書かない。 */
  applyConfig(): void {
    const s = RyonaConfig.instance.Camera;
    this.pivotOffset.set(s.PivotOffset.x, s.PivotOffset.y, s.PivotOffset.z);
    this.distance = s.Distance;
    this.minDistance = s.MinDistance;
    this.maxDistance = s.MaxDistance;
    this.mouseSensitivity = s.MouseSensitivity;
    this.minPitch = s.MinPitch;
    this.maxPitch = s.MaxPitch;
    this.followSharpness = s.FollowSharpness;
    this.bearHugDistanceScale = s.BearHugDistanceScale;
    this.beltMode = s.BeltMode;
    this.beltMinZoomDistance = s.BeltMinZoomDistance;
    this.beltCloseUpMinDistance = s.BeltCloseUpMinDistance;
    this.beltPitch = s.BeltPitch;
    this.beltYaw = s.BeltYaw;
    this.beltPivotHeight = s.BeltPivotHeight;
    this.beltLookAhead = s.BeltLookAhead;
    this.beltFollowSharpness = s.BeltFollowSharpness;
    this.downFollowSharpness = s.DownFollowSharpness;
    this.beltMinX = s.BeltMinX;
    this.beltMaxX = s.BeltMaxX;
    this.beltDeadZone = s.BeltDeadZone;
    this.effectDecay = s.EffectDecay;
    this.downPivotHeight = s.DownPivotHeight;
    this.downDistanceScale = s.DownDistanceScale;
    this.downBlendSeconds = s.DownBlendSeconds;
    this.downYawBias = s.DownYawBias;
    this.downPitchBias = s.DownPitchBias;
  }

  // ------------------------------------------------------------------ 読み取り
  /** いまの画面の中心 X（追従の目標値）。 */
  get currentX(): number { return this._beltX; }
  /** 実際に描画されている画面の中心 X（補間ぶん遅れる）。 */
  get renderedX(): number { return this.smoothPivot.x; }
  /** 演出で掛かっている距離倍率（1 が通常）。 */
  get effectDistanceScale(): number { return this._distanceScale; }
  /** 演出で掛かっているピボットの上下オフセット（m）。 */
  get effectPivotOffset(): number { return this._pivotOffsetY; }
  /** 画面の中心を一時的に指定した X へ寄せているか。 */
  get isFocusing(): boolean { return this.focusRemaining > 0; }
  get initialDistanceValue(): number { return this.initialDistance; }

  /** 画面の中心を即座に合わせる。ロックした瞬間に端で体が切れないように。 */
  snapTo(x: number): void {
    this._beltX = x;
    this.smoothPivot.x = x;
  }

  /**
   * 画面の左右の端までの距離（m）。奥行き z に立っている点が画面の端に来る X の幅を、実際のカメラの投影から測って返す。
   * fov・アスペクト・ヨー・ピッチ・距離を全部織り込んだ値になる。ベルトカメラは斜めから見ているので、奥行きが変わると映る幅も変わる。
   */
  screenHalfWidth(z: number): number {
    const project = this.world.project;
    if (!project) return Math.max(1, this.distance);

    const p0 = new THREE.Vector3(this._beltX, this.beltPivotHeight + this._pivotOffsetY, z);
    const p1 = p0.clone().add(Vec.right()); // 1m 右の点
    const v0 = project(p0), v1 = project(p1);
    if (v0.z <= 0 || v1.z <= 0) return Math.max(1, this.distance);

    const perMeter = v1.x - v0.x; // 1m 進んだときの画面内の増分
    if (perMeter <= 0.0001) return Math.max(1, this.distance);

    const right = (1 - v0.x) / perMeter;
    const left = v0.x / perMeter;
    // 投影が壊れたとき（カメラが点の真上に来た等）に、画面外まで歩ける値へ飛ばないよう上限を付ける。
    return Mathf.clamp(Math.min(right, left), 0.5, 12);
  }

  // ------------------------------------------------------------------ 毎フレーム（Unity の LateUpdate）
  update(frame: CameraFrame): void {
    this.frame = frame;
    // 演出の残り時間は実時間で進める（ヒットストップ中もフレーミングは動かす）
    this.tickEffects(frame.unscaledDeltaTime);

    const target = this.target;
    if (!target) return;

    const scroll = frame.scroll ?? 0;
    if (scroll !== 0) this.setDistance(this.distance * Math.pow(0.90, scroll));

    // 固定カメラ（ベルト）: マウスでは回さない。
    if (this.beltMode) {
      // 倒れている度合いはベルトでも進める。tickBelt が距離・高さに downBlend を使うため、ここで更新しないとダウン演出が一度も効かない。
      this.tickDown(frame.deltaTime);
      this.tickBelt();
      this.applyCinematicShot();
      this.clampHeadroom(this.cinematicActive ? this.shotTarget : this.smoothPivot);
      if (this.cinematicActive) {
        this.lastCinematicPosition.copy(this.position);
        this.lastCinematicRotation.copy(this.rotation);
      }
      this.framed = true;
      return;
    }

    const look = frame.look ?? { x: 0, y: 0 };
    this.yaw += look.x * this.mouseSensitivity;
    this.pitch = Mathf.clamp(this.pitch - look.y * this.mouseSensitivity, this.minPitch, this.maxPitch);

    this.tickDown(frame.deltaTime);

    const pivot = this.pivot();
    this.smoothPivot.lerp(pivot, Mathf.clamp01(1 - Math.exp(-this.followSharpness * frame.deltaTime)));

    const rotation = euler(this.pitch + (this.downPitchBias + DownPitchBiasAdjust) * this.downBlend, this.yaw + this.downYawBias * this.downBlend, 0);
    const direction = Vec.back().applyQuaternion(rotation);

    // ユーザーが決めた distance は書き換えず、演出倍率だけを掛ける。寄りで体にめり込まないよう下限だけ守る（引きは一時的に上限を超えてよい）。
    const scaledDistance = Math.max(this.minDistance, this.distance * this._distanceScale * Mathf.lerp(1, this.downDistanceScale * DownDistancePullback, this.downBlend));

    let desired = scaledDistance;
    // 拘束中は拘束役の頭頂が画角の上端に掛かることがある（高い敵 1.85m ＋ Unity の寄り値）。
    // 掛からない距離までだけ引く。掛からなければ Unity と同じ距離のまま。
    if (this.headroomTop) {
      const fit = distanceToFitTop(this.headroomTop, this.smoothPivot, direction, this.world.fov?.get() ?? 40);
      if (fit > desired) desired = fit;
    }
    // 敵はカメラの障害物にしない。囲まれると敵の体でカメラが押され、気づくと地面すれすれの真上からの画になってしまう（実測）。
    const nearest = this.world.sphereCast?.(this.smoothPivot, 0.22, direction, scaledDistance) ?? null;
    if (nearest !== null && nearest < scaledDistance) {
      desired = Math.max(this.minDistance, nearest - 0.08);
      // 半分以上寄るのは普通は起きない（壁際か、拾ってはいけない物を拾っている）。
      if (desired < scaledDistance * 0.5 && frame.time - this.blockLogAt > 1) {
        this.blockLogAt = frame.time;
        this.log?.(`[Cam] blocked nearest=${nearest.toFixed(2)} desired=${desired.toFixed(2)} want=${scaledDistance.toFixed(2)}`);
      }
    }

    this.targetDistance = Mathf.lerp(this.targetDistance, desired, 1 - Math.exp(-22 * frame.deltaTime));

    this.position.copy(this.smoothPivot).addScaledVector(direction, this.targetDistance);
    this.rotation = lookRotation(this.smoothPivot.clone().sub(this.position), Vec.up());

    this.applyCinematicShot();
    this.clampHeadroom(this.cinematicActive ? this.shotTarget : this.smoothPivot);
    if (this.cinematicActive) {
      this.lastCinematicPosition.copy(this.position);
      this.lastCinematicRotation.copy(this.rotation);
    }
    this.framed = true;
  }

  // ------------------------------------------------------------------ 演出ショット
  /**
   * 次の演出終了で、通常カメラへ補間せずカットで切り替える。
   * 引き起こし→拘束の受け渡しで、演出ショットから寄りへ戻る直線が彼女の頭を通り抜けて画が空白になるため（実測 #240〜#247）。
   */
  cutCinematicExit(): void {
    this.cutExitPending = true;
    this.exitRemaining = 0;
  }

  /**
   * 固定ショットを要求する。fov は縦の画角（度）。0 以下なら通常の画角のまま。位置を寄せられない画（手前に敵がいる等）で、
   * 位置はそのままにズームして顔を大きく映すのに使う。演出が終わると通常の画角へ戻る。
   * sharpness は目標へ寄せる速さ（1 秒あたり）。0 以下なら既定（13）。
   */
  requestCinematicShot(position: THREE.Vector3, target: THREE.Vector3, cut = false, fov = 0, sharpness = 0): void {
    this.cinematicRequested = true;
    this.cinematicCut = cut;
    // 新しいショットを頼まれたら、前のショット用の「終わりはカット」は捨てる（次の演出の終わりを巻き込まない）。
    this.cutExitPending = false;
    this.cinematicPosition.copy(position);
    this.cinematicTarget.copy(target);
    this.cinematicFov = fov;
    this.cinematicSharpness = sharpness > 0 ? sharpness : DefaultCinematicSharpness;
    this.exitRemaining = 0;
  }

  /** 通常の画角（最初に見た値）。演出の画角はここから寄せて、ここへ戻す。 */
  baseFov(): number {
    if (this.baseFovValue <= 0 && this.world.fov) this.baseFovValue = this.world.fov.get();
    return this.baseFovValue;
  }

  /** 画角を wanted へ寄せる。instant なら即座に。 */
  private blendFov(wanted: number, instant: boolean): void {
    const fov = this.world.fov;
    if (!fov || wanted <= 0) return;
    const current = fov.get();
    if (Math.abs(current - wanted) < 1e-6) return;
    const t = instant ? 1 : 1 - Math.exp(-8 * this.frame.unscaledDeltaTime);
    let next = Mathf.lerp(current, wanted, t);
    if (Math.abs(next - wanted) < 0.05) next = wanted;
    fov.set(next);
  }

  private applyCinematicShot(): void {
    const baseFov = this.baseFov();
    if (!this.cinematicRequested) {
      // 演出が終わったら通常の画角へ戻す（切って終わった画は即座に）。
      this.blendFov(baseFov, this.lastCinematicCut);
      if (this.cinematicActive && !this.lastCinematicCut && !this.cutExitPending) {
        this.exitFromPosition.copy(this.lastCinematicPosition);
        this.exitFromRotation.copy(this.lastCinematicRotation);
        this.exitRemaining = CinematicExitSeconds;
      }
      this.cutExitPending = false;
      this.cinematicActive = false;

      if (this.exitRemaining > 0) {
        let t = 1 - Mathf.clamp01(this.exitRemaining / CinematicExitSeconds);
        t = Mathf.smoothStep(0, 1, t);
        const basePosition = this.position.clone();
        const baseRotation = this.rotation.clone();
        this.position.copy(lerpV(this.exitFromPosition, basePosition, t));
        this.rotation = slerp(this.exitFromRotation, baseRotation, t);
        this.exitRemaining -= this.frame.unscaledDeltaTime;
      }
      return;
    }

    // 入りの 1 フレーム目は直前のベルト画の位置・向きを起点にする。ここを 0 初期化のまま補間すると、原点からカメラが飛んでくる。
    if (!this.cinematicActive) {
      this.shotPosition.copy(this.position);
      this.shotTarget.copy(this.position).addScaledVector(Vec.forward().applyQuaternion(this.rotation), Math.max(1, this.initialDistance));
    }

    // cut が指定されたときだけ即座に切り替える。それ以外は前の画から補間して入る。
    const follow = this.cinematicCut ? 1 : 1 - Math.exp(-this.cinematicSharpness * this.frame.unscaledDeltaTime);
    this.shotPosition.lerp(this.cinematicPosition, follow);
    this.shotTarget.lerp(this.cinematicTarget, follow);
    // 固定ショットも、狙いと角度を保ったままホイールで距離を変える。
    const offset = this.shotPosition.clone().sub(this.shotTarget);
    const zoom = Math.max(ClosestShotZoom, this.distance / Math.max(0.01, this.initialDistance));
    const zoomedOffset = zoom < 1
      ? clampMagnitude(offset, Math.max(0.75, offset.length() * zoom))
      : offset.clone().multiplyScalar(zoom);
    const look = offset.clone().normalize().negate();
    let shotUp = Vec.up();
    // 注視点がほぼ真下／真上だと LookRotation の up が不安定になり、画が反転する。
    if (angleBetween(look, Vec.up()) > 70) {
      let right = cross(look, Vec.up());
      if (right.lengthSq() < 1e-6) right = Vec.right();
      shotUp = cross(right.normalize(), look).normalize();
    }
    this.position.copy(this.shotTarget).add(zoomedOffset);
    this.rotation = lookRotation(look, shotUp);
    this.blendFov(this.cinematicFov > 0 ? this.cinematicFov : baseFov, this.cinematicCut);
    this.lastCinematicPosition.copy(this.position);
    this.lastCinematicRotation.copy(this.rotation);
    this.lastCinematicCut = this.cinematicCut;
    this.cinematicActive = true;
    this.cinematicRequested = false;
  }

  // ------------------------------------------------------------------ ベルト
  /** ベルト用の固定カメラ。マウスでは回さず、ステージ軸（X）に沿ってだけ追う。「画面は固定、世界のほうが横に流れる」がベルトアクションの見え方。 */
  private tickBelt(): void {
    const target = this.target!;
    const dt = this.frame.deltaTime;
    const udt = this.frame.unscaledDeltaTime;

    // 向いている方向へ少しだけ先回りして見る（歩き出しで画面が付いてくる）
    const facing = Mathf.clamp(target.forward.x, -1, 1);
    this.beltLead = Mathf.lerp(this.beltLead, facing * this.beltLookAhead, 1 - Math.exp(-4 * dt));

    const focusing = this.focusRemaining > 0;
    const focusWeight = focusing && this.focusDuration > 0 ? this.envelope(this.focusRemaining, this.focusDuration) : (focusing ? 1 : 0);

    // 腹パン中は見下ろしを弱め、折れて下を向いた顔を画面に入れる。
    const pitch = this.beltPitch + (focusing ? this.focusPitch * focusWeight : 0) + DownPitchBiasAdjust * this.downBlend;
    // 通常時の最大ズームでも、演出で寄った画から顔や拳が大きく切れないようにする。
    const baseDistance = focusing && this._distanceScale < 1 ? Math.max(this.distance, this.initialDistance * ClosestShotZoom) : this.distance;
    let distance = Math.max(this.beltCloseUpMinDistance, baseDistance * this._distanceScale);

    // ベアハッグは敵が前に張り出して顔を隠す。引いて二人の関係が読める画にする。掴んだ瞬間に距離が飛ばないよう 0.25 秒で寄せて引く。
    const bearHug = this.world.grappleKind?.() === GrappleKind.BearHug;
    this.bearHugBlend = Mathf.moveTowards(this.bearHugBlend, bearHug ? 1 : 0, udt / 0.25);
    distance *= Mathf.lerp(1, this.bearHugDistanceScale, this.bearHugBlend);
    let height = this.beltPivotHeight + this._pivotOffsetY;

    // 倒れているあいだは引いて、体全体が入るようにする（近すぎて敵が画面を覆うため倍率を上げた）。
    if (this.downBlend > 0.001) {
      distance *= Mathf.lerp(1, 1.30, this.downBlend);
      height = Mathf.lerp(height, 0.62, this.downBlend);
    }

    // 画面の端までは自分で歩ける。中央から離れすぎたらカメラが付いてくる。敵が出ているあいだは関所が X を固定するので、1 画面ぶんロックされる。
    const px = target.position.x;
    const dead = Math.max(0, this.beltDeadZone);

    // dead zone は「望むカメラ中心（彼女 + LookAhead 先）」に掛ける。px に掛けると、歩いている間だけ彼女が (lead - dead) ぶん先へ出て、
    // 立ち止まった瞬間に構図が戻る（実測 vx 0.46 / 0.26）。中心に掛ければ、止まっていても歩いていても lead - dead = 0.8m 左で一定。
    const want = px + this.beltLead;
    if (want > this._beltX + dead) this._beltX = want - dead;
    else if (want < this._beltX - dead) this._beltX = want + dead;

    // 腹パン演出中は、画面ロックの中心ではなくプレイヤーを中央に置く。
    const minX = Math.max(this.beltMinX, Math.min(this.gateMinX, this.gateMaxX));
    const maxX = Math.min(this.beltMaxX, Math.max(this.gateMinX, this.gateMaxX));

    if (focusing) {
      if (this.holdingFocusBelt) this.holdingFocusBelt = false;
      else this.focusRemaining = Math.max(0, this.focusRemaining - udt);
      // 演出中は関所（画面ロック）のクランプを外す。ロックの端で彼女が画面の外へ寄り、寄せた画で「中心に居ない」ように見えるため。ステージ端だけは守る。
      this._beltX = Mathf.clamp(this.focusX, this.beltMinX, this.beltMaxX);
    } else {
      this.holdingFocusBelt = false;
      this._beltX = Mathf.clamp(this._beltX, minX, maxX);
    }

    const pivot = new THREE.Vector3(this._beltX, height, 0);

    // 寄せる間は追従を速くして、演出の 0.1 秒で彼女を中央へ寄せる。倒れる（吹き飛ばされる）ときも速くする
    // （既定の 5 のままだと、1.6m を 0.45 秒で飛ぶ彼女にカメラが負けて、倒れた姿が画面の端で切れる。実測）。
    const follow = focusing ? 26 : Mathf.lerp(this.beltFollowSharpness, this.downFollowSharpness, this.downBlend);
    const followDt = focusing ? udt : dt;
    this.smoothPivot.lerp(pivot, Mathf.clamp01(1 - Math.exp(-follow * followDt)));

    const rotation = euler(pitch, this.beltYaw + (focusing ? this.focusYaw * focusWeight : 0), 0);
    const direction = Vec.back().applyQuaternion(rotation);

    this.position.copy(this.smoothPivot).addScaledVector(direction, distance);
    this.rotation = lookRotation(this.smoothPivot.clone().sub(this.position), Vec.up());
  }

  /**
   * 画角の上端に拘束役の頭が掛かっていたら、掛からない距離まで後ろへ下げる。
   * 通常の寄りにもシネマティックショットにも同じように効かせたいので、最終的な位置から測って直す。
   */
  private clampHeadroom(target: THREE.Vector3): void {
    if (!this.headroomTop) return;
    // 演出から通常画へ戻る補間中は、両端がそれぞれ別の注視点で補正済みなので、
    // ここで通常画の注視点から再補正すると、1 フレームで 1m 以上飛ぶ。
    if (this.exitRemaining > 0) return;
    const dir = this.position.clone().sub(target);
    const current = dir.length();
    if (!(current > 0.05)) return;
    dir.divideScalar(current);
    const fit = distanceToFitTop(this.headroomTop, target, dir, this.world.fov?.get() ?? 40);
    if (!(fit > current + 0.01)) return;
    this.position.copy(target).addScaledVector(dir, fit);
    this.rotation = lookRotation(target.clone().sub(this.position), Vec.up());
  }

  /**
   * 見切れ補正の対象（拘束役の頭頂）。null なら補正しない。
   * 拘束の種類ごとにカメラを分けず、最後の距離で一度だけ効かせる。
   */
  setHeadroomTop(top: THREE.Vector3 | null): void {
    if (!top) {
      this.headroomTop = null;
      return;
    }
    // 膝の命中やピンボールの投入で敵の頭が大きく飛んでも、数フレームで追う。
    // 1m 超を即時にすると見切れ補正がカメラを 0.4m 跳ねさせる（実測 pinball #71）。
    if (!this.headroomTop) this.headroomTop = top.clone();
    else {
      const delta = top.clone().sub(this.headroomTop);
      if (delta.lengthSq() > HeadroomMaxStep * HeadroomMaxStep) delta.setLength(HeadroomMaxStep);
      this.headroomTop.add(delta);
    }
  }

  private pivot(): THREE.Vector3 {
    const target = this.target;
    const basePivot = (target ? target.position.clone() : new THREE.Vector3()).add(this.pivotOffset).addScaledVector(Vec.up(), this._pivotOffsetY);
    if (this.downBlend <= 0.001) return basePivot;

    // 倒れたら腰を見る。立ったままの高さを見ていると、体が画面の下に落ちて見えない
    const hips = this.world.hipsPosition?.() ?? null;
    const downPivot = hips
      ? hips.clone().addScaledVector(Vec.up(), 0.10)
      : (target ? target.position.clone() : new THREE.Vector3()).addScaledVector(Vec.up(), this.downPivotHeight);
    return lerpV(basePivot, downPivot, this.downBlend);
  }

  /** 倒れている度合い（0..1）を進める。倒れたらカメラを低く寄せる。 */
  private tickDown(deltaTime: number): void {
    const down = this.world.isDown?.() ?? false;
    const step = Math.max(0.0001, deltaTime) / Math.max(0.05, this.downBlendSeconds);
    this.downBlend = Mathf.moveTowards(this.downBlend, down ? 1 : 0, step);
  }

  /** ホイールなどで指定する基本のカメラ距離。 */
  setDistance(value: number): void {
    const minimum = this.beltMode ? Math.max(this.minDistance, this.beltMinZoomDistance) : this.minDistance;
    this.distance = Mathf.clamp(value, Math.min(minimum, this.maxDistance), this.maxDistance);
  }

  // ------------------------------------------------------------------ 演出（Push*）
  /**
   * 演出として距離を一時的に倍率で変える（1 未満で寄る、1 超で引く）。時間は実時間で数える。distance は一切書き換えないので、ホイールでの距離変更と干渉しない。
   * 連続で呼ばれた場合は「より寄る倍率」と「残り時間の長い方」を採用し、引く要求（1 超）は寄る要求が生きている間は無視する（当てた寄りを被弾の引きで消さない）。
   * seconds が 0 以下なら、その場で通常の距離へ戻す。
   */
  pushDistance(scale: number, seconds: number): void {
    if (seconds <= 0) { this.resetDistanceEffect(); return; }
    if (scale <= 0) return; // 0 以下はカメラが体に入ってしまうので無視する
    if (this.deathFramingActive && scale < 1) return; // 死亡の引きを拘束の寄りで上書きしない。

    if (scale < 1) {
      // 減衰済みの見た目と比べる。古い強い寄りが急に戻って跳ねるのを防ぐ。
      const live = this._distanceScale < 1 ? this._distanceScale : 1;
      this.pushScale = Math.min(live, scale);
      this.pushRemaining = Math.max(this.pushRemaining, seconds);
      this.pushDuration = Math.max(this.pushDuration, this.pushRemaining);
    } else {
      // 引く側は「強い方」を採用する（弱い引きで上書きされると見下ろしが効かない）
      const live = this._distanceScale > 1 ? this._distanceScale : 1;
      this.pullScale = Math.max(live, scale);
      this.pullRemaining = Math.max(this.pullRemaining, seconds);
      this.pullDuration = Math.max(this.pullDuration, this.pullRemaining);
    }
  }

  /**
   * 演出としてピボットを上下させる（負で下がる＝見下ろし）。連続で呼ばれた場合は「絶対値の大きい方（強く効く方）」と「残り時間の長い方」を採用する。
   * seconds が 0 以下なら、その場で通常の高さへ戻す。
   */
  pushPivot(meters: number, seconds: number): void {
    if (seconds <= 0) { this.resetPivotEffect(); return; }
    if (Math.abs(meters) < 1e-6) return;
    if (Math.abs(meters) >= Math.abs(this._pivotOffsetY)) this.pivotMeters = meters;
    this.pivotRemaining = Math.max(this.pivotRemaining, seconds);
    this.pivotDuration = Math.max(this.pivotDuration, this.pivotRemaining);
  }

  /** 画面の中心を一時的に指定した X へ寄せる（腹パン演出でプレイヤーを中央に置く）。演出中はステージ端で制限する。時間は実時間で数える。 */
  pushFocus(x: number, seconds: number, pitchOffset = 0, yawOffset = 0): void {
    if (seconds <= 0) {
      this.focusRemaining = 0;
      this.focusDuration = 0;
      this.holdingFocusBelt = false;
      return;
    }
    this.focusX = x;
    this.focusPitch = pitchOffset;
    this.focusYaw = yawOffset;
    this.focusRemaining = Math.max(this.focusRemaining, seconds);
    this.focusDuration = Math.max(this.focusDuration, this.focusRemaining);
  }

  /**
   * 寄り・ピボット・フォーカスを毎フレーム呼んで保持する（腹パンのコンボ中など）。pushDistance は残り時間の減衰で濃さが抜けるので、
   * ヒットのたびに押し直しても 0.2 秒で通常の距離へ戻ってしまう（実測: 2 発目で scale=0.91）。数秒あいだ同じ構図を保ちたいときはこちらを使う。
   * 呼ぶのをやめると seconds かけて戻る。
   */
  holdFocus(distanceScale: number, pivotMeters: number, x: number, seconds: number, pitchOffset = 0, yawOffset = 0): void {
    if (seconds <= 0) {
      this.pushFocus(0, 0);
      this.pushDistance(1, 0);
      this.pushPivot(0, 0);
      return;
    }
    if (this.deathFramingActive) return; // 死亡カメラが優先。直接代入で引きを消さないようにする。

    if (distanceScale > 0) {
      this.pushScale = distanceScale;
      this.pushRemaining = seconds;
      this.pushDuration = seconds;
      this.pullScale = 1;
      this.pullRemaining = 0;
      this.pullDuration = 0;
    }

    this.pivotMeters = pivotMeters;
    this.pivotRemaining = seconds;
    this.pivotDuration = seconds;

    this.focusX = x;
    this.focusPitch = pitchOffset;
    this.focusYaw = yawOffset;
    this.focusRemaining = seconds;
    this.focusDuration = seconds;
    this.holdingFocusThisFrame = true;
    this.holdingFocusBelt = true;
  }

  /** タイトルへ戻ったときなどに演出が残らないよう、必ず既定値へ戻す。 */
  disable(): void {
    this.resetDistanceEffect();
    this.resetPivotEffect();
    this.focusRemaining = 0;
    this.focusDuration = 0;
    this.holdingFocusThisFrame = false;
    this.holdingFocusBelt = false;
    this.deathFramingActive = false;
    this.cinematicRequested = this.cinematicActive = false;
    this.cutExitPending = false;
    this.exitRemaining = 0;
    this.lastCinematicCut = false;
    this.focusPitch = 0;
    this.focusYaw = 0;
  }

  /** 演出の残り時間を進め、このフレームで使う倍率・オフセットを決める。 */
  private tickEffects(deltaTime: number): void {
    const dt = this.holdingFocusThisFrame ? 0 : Math.max(0, deltaTime);
    this.holdingFocusThisFrame = false;

    this.pushRemaining = Math.max(0, this.pushRemaining - dt);
    this.pullRemaining = Math.max(0, this.pullRemaining - dt);
    this.pivotRemaining = Math.max(0, this.pivotRemaining - dt);

    const pushIn = lerpUnclamped(1, this.pushScale, this.envelope(this.pushRemaining, this.pushDuration));
    const pullOut = lerpUnclamped(1, this.pullScale, this.envelope(this.pullRemaining, this.pullDuration));

    // 寄りが生きている間は寄りを優先する。ここに追加の平滑化を入れると、1 発目の寄りが遅れ、グロッキー後の復帰も既存テストの期限（5 秒）を 0.001 秒超える。
    this._distanceScale = pushIn < 1 ? pushIn : pullOut;
    this._pivotOffsetY = lerpUnclamped(0, this.pivotMeters, this.envelope(this.pivotRemaining, this.pivotDuration));
  }

  /** 0..1 の減衰。残り時間いっぱいで 1、切れると 0 になり、指数的に抜ける。端で 0 に落ちるので、終わった瞬間に値が飛ばない。 */
  private envelope(remaining: number, duration: number): number {
    if (remaining <= 0 || duration <= 0) return 0;
    const decay = Math.max(0.01, this.effectDecay);
    const edge = Math.exp(-decay);
    const t = Mathf.clamp01(remaining / duration);
    return (Math.exp(-decay * (1 - t)) - edge) / (1 - edge);
  }

  private resetDistanceEffect(): void {
    this.pushScale = 1; this.pushRemaining = 0; this.pushDuration = 0;
    this.pullScale = 1; this.pullRemaining = 0; this.pullDuration = 0;
    this._distanceScale = 1;
  }

  private resetPivotEffect(): void {
    this.pivotMeters = 0; this.pivotRemaining = 0; this.pivotDuration = 0;
    this._pivotOffsetY = 0;
  }
}

function clampMagnitude(v: THREE.Vector3, max: number): THREE.Vector3 {
  const len = v.length();
  return len > max ? v.clone().multiplyScalar(max / len) : v.clone();
}

/** Mathf.LerpUnclamped（t を丸めない）。 */
const lerpUnclamped = (a: number, b: number, t: number) => a + (b - a) * t;
