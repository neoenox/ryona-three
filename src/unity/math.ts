// UnityEngine の Vector3 / Quaternion / Mathf のうち、姿勢の移植が使う関数を Unity と同じ意味で持つ。
//
// 値は three.js の Vector3 / Quaternion をそのまま使う。Unity は左手系・three.js は右手系だが、
// 四元数の積・AngleAxis・Cross・LookRotation の「式」は同じなので、数値の計算は共通でよい。
// 手系の違いは、骨を読み書きする境界（UTransform）で x を反転して吸収する（transform.ts）。
import * as THREE from 'three';

export const Deg2Rad = Math.PI / 180;
export const Rad2Deg = 180 / Math.PI;

export const v3 = (x = 0, y = 0, z = 0) => new THREE.Vector3(x, y, z);
export const Vec = {
  up: () => v3(0, 1, 0),
  down: () => v3(0, -1, 0),
  right: () => v3(1, 0, 0),
  left: () => v3(-1, 0, 0),
  forward: () => v3(0, 0, 1),
  back: () => v3(0, 0, -1),
  zero: () => v3(0, 0, 0),
};

const clamp = (v: number, a: number, b: number) => (v < a ? a : v > b ? b : v);
export const clamp01 = (v: number) => clamp(v, 0, 1);

/** 二乗の長さ。Unity の sqrMagnitude。 */
export const sqr = (v: THREE.Vector3) => v.lengthSq();

/** Unity の Vector3.Cross。 */
export const cross = (a: THREE.Vector3, b: THREE.Vector3) => new THREE.Vector3().crossVectors(a, b);
export const dot = (a: THREE.Vector3, b: THREE.Vector3) => a.dot(b);
export const sub = (a: THREE.Vector3, b: THREE.Vector3) => new THREE.Vector3().subVectors(a, b);
export const add = (a: THREE.Vector3, b: THREE.Vector3) => new THREE.Vector3().addVectors(a, b);
export const mul = (a: THREE.Vector3, s: number) => a.clone().multiplyScalar(s);
export const normalized = (a: THREE.Vector3) => a.clone().normalize();
export const distance = (a: THREE.Vector3, b: THREE.Vector3) => a.distanceTo(b);
export const lerpV = (a: THREE.Vector3, b: THREE.Vector3, t: number) => a.clone().lerp(b, clamp01(t));

/** Unity の Vector3.Angle（度、0..180）。 */
export function angleBetween(a: THREE.Vector3, b: THREE.Vector3): number {
  const denom = Math.sqrt(a.lengthSq() * b.lengthSq());
  if (denom < 1e-15) return 0;
  return Math.acos(clamp(a.dot(b) / denom, -1, 1)) * Rad2Deg;
}

/** Unity の Vector3.SignedAngle(from, to, axis)。 */
export function signedAngle(from: THREE.Vector3, to: THREE.Vector3, axis: THREE.Vector3): number {
  const unsigned = angleBetween(from, to);
  const c = cross(from, to);
  const sign = Math.sign(axis.x * c.x + axis.y * c.y + axis.z * c.z);
  return unsigned * (sign === 0 ? 1 : sign);
}

/** Unity の Vector3.ProjectOnPlane。 */
export function projectOnPlane(v: THREE.Vector3, normal: THREE.Vector3): THREE.Vector3 {
  const sqrMag = normal.lengthSq();
  if (sqrMag < 1e-15) return v.clone();
  const d = v.dot(normal) / sqrMag;
  return v.clone().addScaledVector(normal, -d);
}

/** Unity の Vector3.Reflect。 */
export function reflect(inDir: THREE.Vector3, normal: THREE.Vector3): THREE.Vector3 {
  return inDir.clone().addScaledVector(normal, -2 * normal.dot(inDir));
}

/**
 * Unity の Vector3.Slerp。方向を球面補間し、長さは線形に補間する（t は 0..1 に丸める）。
 * 向きのベクトル（腕の向きなど）を混ぜるのに使う。
 */
export function slerpV(a: THREE.Vector3, b: THREE.Vector3, t: number): THREE.Vector3 {
  t = clamp01(t);
  const la = a.length(), lb = b.length();
  if (la < 1e-9 || lb < 1e-9) return lerpV(a, b, t);
  const na = a.clone().divideScalar(la), nb = b.clone().divideScalar(lb);
  const cosT = clamp(na.dot(nb), -1, 1);
  const theta = Math.acos(cosT);
  const len = la + (lb - la) * t;
  if (theta < 1e-5) return na.lerp(nb, t).normalize().multiplyScalar(len);
  if (Math.PI - theta < 1e-5) {
    // 真逆: 回す軸が決まらないので、任意の垂直方向を選ぶ（Unity も同様に代わりの軸を使う）
    const axis = Math.abs(na.y) < 0.99 ? cross(na, Vec.up()).normalize() : cross(na, Vec.right()).normalize();
    return na.clone().applyAxisAngle(axis, Math.PI * t).multiplyScalar(len);
  }
  const sinT = Math.sin(theta);
  const wa = Math.sin((1 - t) * theta) / sinT, wb = Math.sin(t * theta) / sinT;
  return na.multiplyScalar(wa).addScaledVector(nb, wb).multiplyScalar(len);
}

// ---------------------------------------------------------------- Quaternion
export const qIdentity = () => new THREE.Quaternion();

/** Unity の Quaternion.AngleAxis(度, 軸)。軸は正規化して使う。 */
export function angleAxis(degrees: number, axis: THREE.Vector3): THREE.Quaternion {
  const a = axis.clone();
  if (a.lengthSq() < 1e-15) return new THREE.Quaternion();
  return new THREE.Quaternion().setFromAxisAngle(a.normalize(), degrees * Deg2Rad);
}

/** Unity の Quaternion.Euler(x, y, z)。度。回す順は Z → X → Y（q = qY · qX · qZ）。 */
export function euler(x: number, y: number, z: number): THREE.Quaternion {
  return new THREE.Quaternion().setFromEuler(new THREE.Euler(x * Deg2Rad, y * Deg2Rad, z * Deg2Rad, 'YXZ'));
}

/** 積。Unity の a * b（b を先に適用し、そのあと a）。 */
export const qMul = (...qs: THREE.Quaternion[]) => qs.reduce((acc, q) => acc.multiply(q), new THREE.Quaternion());
export const qInv = (q: THREE.Quaternion) => q.clone().invert();

/** Unity の Quaternion * Vector3。 */
export const rotate = (q: THREE.Quaternion, v: THREE.Vector3) => v.clone().applyQuaternion(q);

/** Unity の Quaternion.FromToRotation。 */
export function fromToRotation(from: THREE.Vector3, to: THREE.Vector3): THREE.Quaternion {
  const a = from.clone().normalize();
  const b = to.clone().normalize();
  return new THREE.Quaternion().setFromUnitVectors(a, b);
}

/** Unity の Quaternion.LookRotation(forward, up)。前方向が Z、上が Y になる回転。 */
export function lookRotation(forward: THREE.Vector3, up: THREE.Vector3 = Vec.up()): THREE.Quaternion {
  const z = forward.clone();
  if (z.lengthSq() < 1e-15) return new THREE.Quaternion();
  z.normalize();
  let x = cross(up, z);
  if (x.lengthSq() < 1e-15) {
    // 上と前が平行なときは、別の上を選ぶ（Unity も内部で代わりの軸を使う）
    x = cross(Math.abs(z.y) < 0.99 ? Vec.up() : Vec.right(), z);
  }
  x.normalize();
  const y = cross(z, x);
  const m = new THREE.Matrix4().makeBasis(x, y, z);
  return new THREE.Quaternion().setFromRotationMatrix(m);
}

/** Unity の Quaternion.Slerp（t は 0..1 に丸める）。 */
export function slerp(a: THREE.Quaternion, b: THREE.Quaternion, t: number): THREE.Quaternion {
  return a.clone().slerp(b, clamp01(t));
}

/** Unity の Quaternion.Angle（度）。 */
export function quatAngle(a: THREE.Quaternion, b: THREE.Quaternion): number {
  const d = Math.min(Math.abs(a.dot(b)), 1);
  return 2 * Math.acos(d) * Rad2Deg;
}

/** Unity の Quaternion.RotateTowards。 */
export function rotateTowards(from: THREE.Quaternion, to: THREE.Quaternion, maxDegrees: number): THREE.Quaternion {
  const angle = quatAngle(from, to);
  if (angle < 1e-6) return to.clone();
  return slerp(from, to, Math.min(1, maxDegrees / angle));
}

export const Mathf = {
  clamp,
  clamp01,
  lerp: (a: number, b: number, t: number) => a + (b - a) * clamp01(t),
  abs: Math.abs,
  min: Math.min,
  max: Math.max,
  sign: (v: number) => (v >= 0 ? 1 : -1), // Unity の Mathf.Sign は 0 で +1
  smoothStep(from: number, to: number, t: number): number {
    t = clamp01(t);
    t = -2 * t * t * t + 3 * t * t;
    return to * t + from * (1 - t);
  },
  moveTowards(current: number, target: number, maxDelta: number): number {
    if (Math.abs(target - current) <= maxDelta) return target;
    return current + Math.sign(target - current) * maxDelta;
  },
  /** Unity の Mathf.InverseLerp（0..1 に丸める）。 */
  inverseLerp(a: number, b: number, v: number): number {
    return a === b ? 0 : clamp01((v - a) / (b - a));
  },
  /** Unity の Mathf.Repeat（0..length の周期）。 */
  repeat(t: number, length: number): number {
    return clamp(t - Math.floor(t / length) * length, 0, length);
  },
  deltaAngle(current: number, target: number): number {
    let d = (((target - current) % 360) + 360) % 360;
    if (d > 180) d -= 360;
    return d;
  },
};
