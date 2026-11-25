// ContactShadow.cs の移植。太陽の影だけだと手足の影が体から離れて「浮いて」見えるので、
// 体の真下に薄い楕円の影を敷く。立っているときは足元だけ、倒れているときは体の形に沿った大きい楕円になる。
// ここは影の寸法と濃さを決めるロジックだけを持ち、three.js のメッシュ操作は呼び出し側が行う。
import * as THREE from 'three';
import { Mathf } from '../mathf';

/** 接地影を計算するのに必要な骨の位置（Unity 空間）。 */
export interface ShadowBones {
  hips: THREE.Vector3 | null;
  head: THREE.Vector3 | null;
  lHand: THREE.Vector3 | null;
  rHand: THREE.Vector3 | null;
  lFoot: THREE.Vector3 | null;
  rFoot: THREE.Vector3 | null;
}

export interface ContactShadowOptions {
  standingAlpha?: number;
  lyingAlpha?: number;
  padding?: number;
  lowBoneHeight?: number;
  followSeconds?: number;
}

/** 影の計算結果（中心 xz・半径 xz・濃さ）。 */
export interface ShadowShape {
  cx: number;
  cz: number;
  rx: number;
  rz: number;
  alpha: number;
  visible: boolean;
}

export class ContactShadow {
  standingAlpha: number;
  lyingAlpha: number;
  padding: number;
  lowBoneHeight: number;
  followSeconds: number;

  private cx = 0;
  private cz = 0;
  private rx = 0;
  private rz = 0;
  private alpha = 0;
  private primed = false;

  constructor(opts: ContactShadowOptions = {}) {
    this.standingAlpha = opts.standingAlpha ?? 0.46;
    this.lyingAlpha = opts.lyingAlpha ?? 0.44;
    this.padding = opts.padding ?? 0.16;
    this.lowBoneHeight = opts.lowBoneHeight ?? 0.40;
    this.followSeconds = opts.followSeconds ?? 0.10;
  }

  /** 姿勢が変わったあとの追従をリセットする（テスト・場面の切り替え用）。 */
  reset(): void { this.primed = false; }

  /** 現在の形状（追従込み）。 */
  get shape(): ShadowShape {
    return { cx: this.cx, cz: this.cz, rx: this.rx, rz: this.rz, alpha: this.alpha, visible: this.primed };
  }

  /**
   * 1 フレーム進める。rig が準備できていなければ visible=false。
   * dt は秒。骨の位置は Unity 空間（x 反転前）。
   */
  update(bones: ShadowBones | null, dt: number): ShadowShape {
    if (!bones) return { cx: 0, cz: 0, rx: 0, rz: 0, alpha: 0, visible: false };
    const points = [bones.hips, bones.head, bones.lHand, bones.rHand, bones.lFoot, bones.rFoot]
      .filter((p): p is THREE.Vector3 => !!p && p.y <= this.lowBoneHeight);
    if (points.length === 0) {
      const foot = bones.lFoot;
      if (!foot) return { cx: 0, cz: 0, rx: 0, rz: 0, alpha: 0, visible: false };
      points.push(foot);
    }

    let sx = 0, sz = 0, highest = 0;
    for (const p of points) { sx += p.x; sz += p.z; highest = Math.max(highest, p.y); }
    const cx = sx / points.length;
    const cz = sz / points.length;
    let rx = 0, rz = 0;
    for (const p of points) {
      rx = Math.max(rx, Math.abs(p.x - cx));
      rz = Math.max(rz, Math.abs(p.z - cz));
    }
    rx += this.padding;
    rz += this.padding;
    const t = Mathf.clamp01(highest / this.lowBoneHeight);
    const alpha = Mathf.lerp(this.lyingAlpha, this.standingAlpha, t);

    if (!this.primed) {
      this.cx = cx; this.cz = cz; this.rx = rx; this.rz = rz; this.alpha = alpha;
      this.primed = true;
    } else {
      const k = 1 - Math.exp(-dt / Math.max(0.001, this.followSeconds));
      this.cx = Mathf.lerp(this.cx, cx, k);
      this.cz = Mathf.lerp(this.cz, cz, k);
      this.rx = Mathf.lerp(this.rx, rx, k);
      this.rz = Mathf.lerp(this.rz, rz, k);
      this.alpha = Mathf.lerp(this.alpha, alpha, k);
    }
    return this.shape;
  }
}

/** three.js の接地影メッセージを作る（径向グラデーションの Canvas テクスチャ）。 */
export function createContactShadowMesh(): THREE.Mesh {
  const size = 64;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const image = ctx.createImageData(size, size);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const u = ((x + 0.5) / size) * 2 - 1;
      const v = ((y + 0.5) / size) * 2 - 1;
      const r = Math.sqrt(u * u + v * v);
      let a = Mathf.clamp01((1 - r) / 0.55);
      a *= a;
      const i = (y * size + x) * 4;
      image.data[i] = 0; image.data[i + 1] = 0; image.data[i + 2] = 0;
      image.data[i + 3] = Math.round(a * 255);
    }
  }
  ctx.putImageData(image, 0, 0);
  const texture = new THREE.CanvasTexture(canvas);
  const mesh = new THREE.Mesh(
    new THREE.PlaneGeometry(1, 1),
    new THREE.MeshBasicMaterial({ map: texture, transparent: true, depthWrite: false, opacity: 1 }),
  );
  mesh.rotation.x = -Math.PI / 2;
  mesh.renderOrder = 1;
  return mesh;
}
