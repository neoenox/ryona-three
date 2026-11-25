// Feel/FaceVisibility.cs の移植。「彼女の顔が画面に映っているか」を数値で測る（AGENTS.md の演出の原則を、目視ではなく数字で守るため）。
//
// 顔の周りの 5 点（中心と上下左右）について、画面の中にあるか（フレームアウトしていないか）と、カメラとの間に敵の体が入っていないかを調べ、
// 両方を満たす点の割合を返す。敵の体には当たり判定が無い（プリミティブは生成時にコライダーを外す）ので、物理のレイキャストは使えない。
// プリミティブ（球・カプセル・箱）の形に対して、カメラから顔への線分が交わるかを直接計算する。
// 測らないもの: 彼女自身の前髪・腕が顔にかかること、HUD の帯が重なること。
import * as THREE from 'three';
import { Mathf, angleBetween } from '../../unity/math';

/** 判定に使う画面の縦横比。バッチ実行は画面サイズが実機と違うので固定する。 */
export const Aspect = 16 / 9;
/** 画面の端からこの割合より内側にあれば「画面の中」とみなす。 */
export const FrameMargin = 0.03;
/** 顔の中心から、上下左右の点までの距離（m）。 */
export const FaceRadius = 0.07;
/** 顔のすぐ手前（m）は遮蔽に数えない。顔に当たっている拳まで「隠している」と数えると、顔パンの瞬間が必ず失敗になる。 */
export const NearFaceSlack = 0.10;
/** この可視率以上なら「顔が映っている」コマとみなす（5 点中 3 点以上）。 */
export const GoodVisible = 0.6;
/** 顔の正面とカメラの向きのなす角がこれを超えたら「顔が読めない」とみなす（度）。うつむく・横を向くと、前髪や頬で表情が隠れる。 */
export const FacingLimit = 60;
/**
 * 壁拘束の各段階（拘束・膝 / 猶予 / 二人がかり / 3 人がかり）で、顔が読めるコマの割合の下限。
 * 実測（2026-11-15、壁の膝のカメラを下げた後）: 86% / 85% / 96% / 83% より少し下に置いて、悪化を止める。
 * 下げる前は拘束・膝 41〜72%、猶予 59〜61% だった（隠していたのは全て拘束役）。改善したら、ここも引き上げる。
 */
export const RequiredRatio = [0.75, 0.75, 0.90, 0.75] as const;
/** この不透明度より薄い敵は、遮蔽に数えない（OcclusionFade が透かしている）。 */
export const OpaqueAlpha = 0.5;

export enum Shape { Sphere, Capsule, Cube }

/** 測る結果。 */
export interface FaceResult {
  /** 画面の中にあり、かつ隠れていない点の割合（0..1）。 */
  visible: number;
  /** 画面の中にある点の割合（0..1）。 */
  inFrame: number;
  /** 敵の体に隠れていない点の割合（0..1）。 */
  unblocked: number;
  /** 顔を隠していた敵の名前（複数なら最初の一体）。隠れていなければ null。 */
  blocker: string | null;
  /** 顔の正面と「顔からカメラへの向き」のなす角（度）。0 で真正面、90 で真横。 */
  facingAngle: number;
  /** 顔が読めるか（映っていて、かつカメラの方を向いている）。 */
  readable: boolean;
}

/** カメラ（Unity 空間）。 */
export interface FaceCamera {
  readonly position: THREE.Vector3;
  readonly right: THREE.Vector3;
  readonly up: THREE.Vector3;
  /** 世界の点をカメラのローカル（x 右・y 上・z 前）へ。 */
  inverseTransformPoint(world: THREE.Vector3): THREE.Vector3;
  /** 縦の画角（度）。 */
  readonly fieldOfView: number;
  readonly nearClipPlane: number;
}

/** 彼女の頭の骨（ProceduralRig.Head）。 */
export interface FaceHead { readonly position: THREE.Vector3; readonly up: THREE.Vector3; readonly forward: THREE.Vector3 }

/** 敵の体の 1 パーツ（プリミティブ）。 */
export interface BodyProxy {
  readonly shape: Shape;
  readonly active: boolean;
  /** 世界の点を、このプリミティブのローカル（単位の形の空間）へ。 */
  inverseTransformPoint(world: THREE.Vector3): THREE.Vector3;
  readonly lossyScale: THREE.Vector3;
}

/** 遮蔽を数える敵。 */
export interface BlockingFigure {
  readonly name: string;
  readonly isActiveAndEnabled: boolean;
  /** 遮蔽フェード（OcclusionFade）の現在の不透明度。無ければ 1。 */
  readonly currentAlpha?: number;
  readonly proxies: readonly BodyProxy[];
}

const faceCenter = (head: FaceHead) => head.position.clone().addScaledVector(head.up, 0.06).addScaledVector(head.forward, 0.05);
const isFaded = (e: BlockingFigure) => (e.currentAlpha ?? 1) < OpaqueAlpha;

/** 顔の可視率を測る。 */
export function measure(camera: FaceCamera | null, head: FaceHead | null, enemies: readonly BlockingFigure[] | null): FaceResult {
  const result: FaceResult = { visible: 0, inFrame: 0, unblocked: 0, blocker: null, facingAngle: 0, readable: false };
  if (!camera || !head) return result;

  const eye = camera.position;
  // 頭の骨は首の付け根にある。顔の中心は少し上・前。
  const center = faceCenter(head);
  result.facingAngle = angleBetween(head.forward, eye.clone().sub(center));
  const points = [
    center,
    center.clone().addScaledVector(camera.right, FaceRadius),
    center.clone().addScaledVector(camera.right, -FaceRadius),
    center.clone().addScaledVector(camera.up, FaceRadius),
    center.clone().addScaledVector(camera.up, -FaceRadius),
  ];

  let inFrame = 0, unblocked = 0, visible = 0;
  for (const point of points) {
    const framed = isInFrame(camera, point);
    let clear = true;
    if (enemies) {
      for (let e = 0; e < enemies.length && clear; e++) {
        const enemy = enemies[e];
        if (!enemy || !enemy.isActiveAndEnabled || isFaded(enemy)) continue;
        if (blocks(enemy, eye, point)) {
          clear = false;
          if (result.blocker === null) result.blocker = enemy.name;
        }
      }
    }
    if (framed) inFrame++;
    if (clear) unblocked++;
    if (framed && clear) visible++;
  }

  result.inFrame = inFrame / points.length;
  result.unblocked = unblocked / points.length;
  result.visible = visible / points.length;
  result.readable = result.visible >= GoodVisible && result.facingAngle <= FacingLimit;
  return result;
}

/** 顔（直径 FaceRadius × 2）が画面の高さに占める割合（0..1）。可視率は「顔の 5 点が見えるか」なので、遠くて豆粒でも満点になる。読める大きさかはこれで見る。 */
export function screenFaceSize(camera: FaceCamera | null, head: FaceHead | null): number {
  if (!camera || !head) return 0;
  const center = faceCenter(head);
  const depth = camera.inverseTransformPoint(center).z;
  if (depth <= camera.nearClipPlane) return 0;
  const screenHeight = 2 * depth * Math.tan(camera.fieldOfView * 0.5 * (Math.PI / 180));
  return screenHeight > 1e-4 ? (FaceRadius * 2) / screenHeight : 0;
}

/** 点が画面の中にあるか。縦横比は Aspect で固定して計算する。 */
export function isInFrame(camera: FaceCamera, world: THREE.Vector3): boolean {
  const local = camera.inverseTransformPoint(world);
  if (local.z <= camera.nearClipPlane) return false;
  const tanV = Math.tan(camera.fieldOfView * 0.5 * (Math.PI / 180));
  const x = local.x / (local.z * tanV * Aspect);
  const y = local.y / (local.z * tanV);
  const limit = 1 - FrameMargin * 2;
  return Math.abs(x) <= limit && Math.abs(y) <= limit;
}

function blocks(enemy: BlockingFigure, eye: THREE.Vector3, point: THREE.Vector3): boolean {
  // 顔のすぐ手前は数えない（顔に当たっている拳など）。
  const toPoint = point.clone().sub(eye);
  const length = toPoint.length();
  if (length <= NearFaceSlack + 0.01) return false;
  const end = eye.clone().addScaledVector(toPoint, (length - NearFaceSlack) / length);

  for (const proxy of enemy.proxies) {
    if (!proxy.active) continue;
    if (segmentHits(proxy, eye, end)) return true;
  }
  return false;
}

/** カメラ位置から敵のプリミティブ表面までの最短距離（m）。レンズのすぐ前に来た体を検出する。 */
export function lensClearance(cameraPosition: THREE.Vector3, enemies: readonly BlockingFigure[] | null): number {
  let best = Number.MAX_VALUE;
  if (!enemies) return best;

  for (const enemy of enemies) {
    if (!enemy || !enemy.isActiveAndEnabled || isFaded(enemy)) continue;
    for (const proxy of enemy.proxies) {
      if (!proxy.active) continue;
      const p = proxy.inverseTransformPoint(cameraPosition);
      let distance: number;
      switch (proxy.shape) {
        case Shape.Cube:
          distance = new THREE.Vector3(Math.max(0, Math.abs(p.x) - 0.5), Math.max(0, Math.abs(p.y) - 0.5), Math.max(0, Math.abs(p.z) - 0.5)).length();
          break;
        case Shape.Capsule:
          distance = Math.sqrt(segmentToPointSqr(new THREE.Vector3(0, -0.5, 0), new THREE.Vector3(0, 0.5, 0), p)) - 0.5;
          break;
        default:
          distance = p.length() - 0.5;
      }
      const s = proxy.lossyScale;
      distance *= Math.min(s.x, s.y, s.z);
      if (distance < best) best = distance;
    }
  }
  return best;
}

/**
 * 線分 from→to が、プリミティブの形と交わるか。線分をプリミティブのローカル空間へ移し、単位の形（球: 半径 0.5 / カプセル: 半径 0.5・全高 2 / 箱: 一辺 1）と交差を取る。
 * スケールが軸ごとに違っても、ローカル空間では単位の形なので正確。
 */
export function segmentHits(proxy: Pick<BodyProxy, 'shape' | 'inverseTransformPoint'>, from: THREE.Vector3, to: THREE.Vector3): boolean {
  const a = proxy.inverseTransformPoint(from);
  const b = proxy.inverseTransformPoint(to);
  switch (proxy.shape) {
    case Shape.Cube: return segmentHitsUnitCube(a, b);
    // 軸は Y。円柱部分の半分の高さが 0.5、両端に半径 0.5 の半球。
    case Shape.Capsule: return segmentToSegmentSqr(a, b, new THREE.Vector3(0, -0.5, 0), new THREE.Vector3(0, 0.5, 0)) <= 0.25;
    default: return segmentToPointSqr(a, b, new THREE.Vector3()) <= 0.25;
  }
}

export function segmentToPointSqr(a: THREE.Vector3, b: THREE.Vector3, p: THREE.Vector3): number {
  const ab = b.clone().sub(a);
  const len = ab.lengthSq();
  const t = len > 1e-10 ? Mathf.clamp01(p.clone().sub(a).dot(ab) / len) : 0;
  return a.clone().addScaledVector(ab, t).sub(p).lengthSq();
}

export function segmentHitsUnitCube(a: THREE.Vector3, b: THREE.Vector3): boolean {
  const d = b.clone().sub(a);
  let tMin = 0, tMax = 1;
  const ao = [a.x, a.y, a.z], dd = [d.x, d.y, d.z];
  for (let axis = 0; axis < 3; axis++) {
    const o = ao[axis], dir = dd[axis];
    if (Math.abs(dir) < 1e-8) {
      if (o < -0.5 || o > 0.5) return false;
      continue;
    }
    let t1 = (-0.5 - o) / dir, t2 = (0.5 - o) / dir;
    if (t1 > t2) { const swap = t1; t1 = t2; t2 = swap; }
    tMin = Math.max(tMin, t1);
    tMax = Math.min(tMax, t2);
    if (tMin > tMax) return false;
  }
  return true;
}

/** 2 本の線分の最短距離の 2 乗。 */
export function segmentToSegmentSqr(p1: THREE.Vector3, q1: THREE.Vector3, p2: THREE.Vector3, q2: THREE.Vector3): number {
  const d1 = q1.clone().sub(p1), d2 = q2.clone().sub(p2), r = p1.clone().sub(p2);
  const a = d1.dot(d1), e = d2.dot(d2), f = d2.dot(r);
  let s: number, t: number;

  if (a <= 1e-10 && e <= 1e-10) return r.lengthSq();

  if (a <= 1e-10) {
    s = 0;
    t = Mathf.clamp01(f / e);
  } else {
    const c = d1.dot(r);
    if (e <= 1e-10) {
      t = 0;
      s = Mathf.clamp01(-c / a);
    } else {
      const b = d1.dot(d2);
      const denom = a * e - b * b;
      s = denom > 1e-10 ? Mathf.clamp01((b * f - c * e) / denom) : 0;
      t = (b * s + f) / e;
      if (t < 0) {
        t = 0;
        s = Mathf.clamp01(-c / a);
      } else if (t > 1) {
        t = 1;
        s = Mathf.clamp01((b - c) / a);
      }
    }
  }

  const c1 = p1.clone().addScaledVector(d1, s);
  const c2 = p2.clone().addScaledVector(d2, t);
  return c1.sub(c2).lengthSq();
}
