// UnityEngine.Transform 相当。three.js の Object3D を、Unity 空間（左手系）の値で読み書きする。
//
// Unity の姿勢コードは「Unity 空間の数値」のまま移し、骨を読み書きする境界（ここ）だけで x を反転する。
//   位置:   (x, y, z)        ⇄ (−x, y, z)
//   回転:   (x, y, z, w)     ⇄ (x, −y, −z, w)        （x 軸を鏡にした反射での共役）
// VRM は +Z を向いて立つ。Unity でも +Z を向く（UniVRM が x を反転して読み込む）ので、彼女の右は Unity では +X、
// three.js では −X になる。この反転で、`Cross` の符号や「右 = +X」の前提も Unity と同じ結果になる。
//
// 同じ Object3D には同じ UTransform を返す（Dictionary<Transform, …> のキーに使えるように）。
import * as THREE from 'three';
import { v3 } from './math';

const mirrorV = (v: THREE.Vector3) => v.set(-v.x, v.y, v.z);
const mirrorQ = (q: THREE.Quaternion) => q.set(q.x, -q.y, -q.z, q.w);

const cache = new WeakMap<THREE.Object3D, UTransform>();

export class UTransform {
  private constructor(readonly node: THREE.Object3D) {}

  static of(node: THREE.Object3D): UTransform;
  static of(node: THREE.Object3D | null | undefined): UTransform | null;
  static of(node: THREE.Object3D | null | undefined): UTransform | null {
    if (!node) return null;
    let t = cache.get(node);
    if (!t) { t = new UTransform(node); cache.set(node, t); }
    return t;
  }

  get name(): string { return this.node.name; }
  get parent(): UTransform | null { return UTransform.of(this.node.parent); }
  get childCount(): number { return this.node.children.length; }
  getChild(i: number): UTransform { return UTransform.of(this.node.children[i]); }

  private sync(): void { this.node.updateWorldMatrix(true, false); }

  // ---------------------------------------------------------------- ワールド
  get position(): THREE.Vector3 {
    this.sync();
    return mirrorV(new THREE.Vector3().setFromMatrixPosition(this.node.matrixWorld));
  }

  set position(p: THREE.Vector3) {
    const world = mirrorV(p.clone());
    const parent = this.node.parent;
    if (parent) { parent.updateWorldMatrix(true, false); this.node.position.copy(parent.worldToLocal(world)); }
    else this.node.position.copy(world);
    this.node.updateMatrix();
  }

  get rotation(): THREE.Quaternion {
    this.sync();
    const q = new THREE.Quaternion();
    this.node.matrixWorld.decompose(new THREE.Vector3(), q, new THREE.Vector3());
    return mirrorQ(q);
  }

  set rotation(q: THREE.Quaternion) {
    const world = mirrorQ(q.clone());
    const parent = this.node.parent;
    if (parent) {
      parent.updateWorldMatrix(true, false);
      const pq = new THREE.Quaternion();
      parent.matrixWorld.decompose(new THREE.Vector3(), pq, new THREE.Vector3());
      this.node.quaternion.copy(pq.invert().multiply(world));
    } else this.node.quaternion.copy(world);
    this.node.updateMatrix();
  }

  // ---------------------------------------------------------------- ローカル
  get localPosition(): THREE.Vector3 { return mirrorV(this.node.position.clone()); }
  set localPosition(p: THREE.Vector3) { this.node.position.copy(mirrorV(p.clone())); this.node.updateMatrix(); }

  get localRotation(): THREE.Quaternion { return mirrorQ(this.node.quaternion.clone()); }
  set localRotation(q: THREE.Quaternion) { this.node.quaternion.copy(mirrorQ(q.clone())); this.node.updateMatrix(); }

  // ---------------------------------------------------------------- 向き
  get forward(): THREE.Vector3 { return v3(0, 0, 1).applyQuaternion(this.rotation); }
  get right(): THREE.Vector3 { return v3(1, 0, 0).applyQuaternion(this.rotation); }
  get up(): THREE.Vector3 { return v3(0, 1, 0).applyQuaternion(this.rotation); }

  // ---------------------------------------------------------------- 座標変換（スケールは 1 とみなす）
  transformDirection(local: THREE.Vector3): THREE.Vector3 { return local.clone().applyQuaternion(this.rotation); }
  inverseTransformDirection(world: THREE.Vector3): THREE.Vector3 { return world.clone().applyQuaternion(this.rotation.invert()); }
  transformVector(local: THREE.Vector3): THREE.Vector3 { return this.transformDirection(local); }
  inverseTransformVector(world: THREE.Vector3): THREE.Vector3 { return this.inverseTransformDirection(world); }
  transformPoint(local: THREE.Vector3): THREE.Vector3 { return this.transformDirection(local).add(this.position); }
  inverseTransformPoint(world: THREE.Vector3): THREE.Vector3 { return this.inverseTransformDirection(world.clone().sub(this.position)); }

  // ---------------------------------------------------------------- 階層
  isChildOf(other: UTransform): boolean {
    for (let n: THREE.Object3D | null = this.node; n; n = n.parent) if (n === other.node) return true;
    return false;
  }

  find(name: string): UTransform | null {
    const found = this.node.getObjectByName(name);
    return found && found !== this.node ? UTransform.of(found) : null;
  }
}
