// Feel/WallSplitCamera.cs の移植。壁の二体がかり（Y 字拘束）の固定ショット。
// 起動引数（LaunchOptions）の代わりに設定値をコンストラクタで受け取る。
import * as THREE from 'three';

export enum WallSplitShot { Angle = 0, Hold = 1, Front = 2 }

export interface WallSplitCameraSettings {
  mode: WallSplitShot;
  angleDeg: number;
  distance: number;
  height: number;
  targetHeight: number;
  lateral: number;
}

export const defaultWallSplitCameraSettings: WallSplitCameraSettings = {
  mode: WallSplitShot.Angle,
  angleDeg: 6,
  distance: 1.55,
  height: 0.40,
  targetHeight: 1.05,
  lateral: 0.06,
};

/** 壁押さえつけ（1 体）のカメラ位置（C# の PinOffset）。 */
export const PinOffset = new THREE.Vector3(-2.25, 0.47, -1.75);
/** |(-2.25, -1.75)| */
export const PinOffsetHorizontal = 2.8508;

export interface WallSplitShotResult {
  position: THREE.Vector3;
  target: THREE.Vector3;
}

/** 二体がかりのショットを組む。 */
export function buildWallSplitShot(herPos: THREE.Vector3, herForward: THREE.Vector3,
  captorPos: THREE.Vector3, assistPos: THREE.Vector3,
  settings: Partial<WallSplitCameraSettings> = {},
  extraDistance = 0, lateralShift = 0): WallSplitShotResult {
  const s = { ...defaultWallSplitCameraSettings, ...settings };

  let front = herForward.clone().projectOnPlane(new THREE.Vector3(0, 1, 0));
  front = front.lengthSq() > 1e-4 ? front.normalize() : new THREE.Vector3(0, 0, -1);
  const right = new THREE.Vector3().crossVectors(new THREE.Vector3(0, 1, 0), front).normalize();

  const herChest = herPos.clone().addScaledVector(new THREE.Vector3(0, 1, 0), s.targetHeight);
  const captorChest = captorPos.clone().addScaledVector(new THREE.Vector3(0, 1, 0), 1.02);
  const assistChest = assistPos.clone().addScaledVector(new THREE.Vector3(0, 1, 0), 1.02);

  // hold: 壁押さえつけのショットのまま動かさない
  if (s.mode === WallSplitShot.Hold) {
    const herMid = herPos.clone().addScaledVector(new THREE.Vector3(0, 1, 0), 1.02);
    const himMid = captorPos.clone().addScaledVector(new THREE.Vector3(0, 1, 0), 1.02);
    const mid = herMid.clone().lerp(himMid, 0.45);
    return { position: mid.clone().add(PinOffset), target: mid };
  }

  // 彼女を主役に、二人の胸も混ぜて画の中心を作る
  const target = herChest.clone().multiplyScalar(0.70)
    .addScaledVector(captorChest, 0.15).addScaledVector(assistChest, 0.15);

  // 二人の広がりに合わせて引く（近いと画面端で切れる）
  const spread = Math.abs(captorChest.clone().sub(assistChest).dot(right));
  const dist = s.distance + 0.35 * Math.max(0, spread - 1.6) + extraDistance;

  const angle = s.mode === WallSplitShot.Front ? 0 : s.angleDeg;
  const radians = angle * Math.PI / 180;

  // 斜めは拘束役と反対（アシスト側）から
  let camSide = Math.sign(captorChest.clone().sub(herChest).dot(right));
  if (Math.abs(camSide) < 0.01) camSide = 1;
  const direction = front.clone().multiplyScalar(Math.cos(radians))
    .addScaledVector(right, Math.sin(radians) * -camSide);

  // 彼女を手前の敵から離れた側へ寄せる
  target.addScaledVector(right, -camSide * s.lateral);
  target.addScaledVector(right, -lateralShift * camSide * -1);

  const position = target.clone().addScaledVector(direction, dist)
    .addScaledVector(new THREE.Vector3(0, 1, 0), s.height);
  return { position, target };
}
