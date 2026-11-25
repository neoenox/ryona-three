import * as THREE from 'three';

// 2 ボーン IK・Aim は移植済みの ProceduralRig（src/rig/proceduralRig.ts）にある。ここには three.js 空間で骨の位置を読む補助だけ残す。
export function worldPos(o: THREE.Object3D, out = new THREE.Vector3()): THREE.Vector3 {
  return o.getWorldPosition(out);
}
