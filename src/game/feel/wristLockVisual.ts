// Feel/WristLockVisual.cs の移植。両手首を背中側でつなぐ光る輪（手首ロックの見た目）。
import * as THREE from 'three';

/** 輪と棒の色（C# の色どおり）。 */
export const RingColor = 0x40d9ff;      // (0.25, 0.85, 1)
export const RingEmission = 0x26a6ff;   // (0.15, 0.65, 1) * 2 → 色相は同じ、強さは emissiveIntensity
export const RingScale = new THREE.Vector3(0.16, 0.03, 0.16);
export const BarRadius = 0.02;

/** 手首ロックの見た目（2 つの輪と間をつなぐ棒）。 */
export class WristLockVisual {
  readonly group = new THREE.Group();
  readonly ringL: THREE.Mesh;
  readonly ringR: THREE.Mesh;
  readonly bar: THREE.Mesh;
  readonly material: THREE.MeshStandardMaterial;
  private visible = false;

  constructor() {
    this.material = new THREE.MeshStandardMaterial({
      color: RingColor, emissive: RingEmission, emissiveIntensity: 2,
    });
    const geo = new THREE.CylinderGeometry(0.5, 0.5, 1, 12);
    this.ringL = new THREE.Mesh(geo, this.material);
    this.ringR = new THREE.Mesh(geo, this.material);
    this.bar = new THREE.Mesh(geo, this.material);
    this.ringL.name = 'Wrist Ring L';
    this.ringR.name = 'Wrist Ring R';
    this.bar.name = 'Wrist Link';
    this.group.add(this.ringL, this.ringR, this.bar);
    this.setVisible(false);
  }

  /** 毎フレーム（C# の LateUpdate）。 */
  update(locked: boolean, rigReady: boolean,
    leftHand: { position: THREE.Vector3; quaternion: THREE.Quaternion },
    rightHand: { position: THREE.Vector3; quaternion: THREE.Quaternion }): void {
    const show = locked && rigReady;
    this.setVisible(show);
    if (!show) return;

    this.ringL.position.copy(leftHand.position);
    this.ringR.position.copy(rightHand.position);
    this.ringL.quaternion.copy(leftHand.quaternion);
    this.ringR.quaternion.copy(rightHand.quaternion);
    this.ringL.scale.copy(RingScale);
    this.ringR.scale.copy(RingScale);

    const mid = leftHand.position.clone().add(rightHand.position).multiplyScalar(0.5);
    const delta = rightHand.position.clone().sub(leftHand.position);
    this.bar.position.copy(mid);
    this.bar.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0),
      delta.lengthSq() > 1e-8 ? delta.clone().normalize() : new THREE.Vector3(0, 1, 0));
    this.bar.scale.set(BarRadius, delta.length() * 0.5, BarRadius);
  }

  setVisible(visible: boolean): void {
    this.visible = visible;
    this.ringL.visible = visible;
    this.ringR.visible = visible;
    this.bar.visible = visible;
  }

  get isVisible(): boolean { return this.visible; }
  dispose(): void { this.material.dispose(); }
}
