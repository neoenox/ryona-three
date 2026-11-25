import * as THREE from 'three';

// Unity の EnemyFigure と同じく、プリミティブ（カプセル・球）だけの簡易人形。
// 手首を持つ腕（肩が手首に近い方）と、空いた腕（腹を殴る方）を、毎フレーム自動で割り当てる。

const mat = new THREE.MeshStandardMaterial({ color: 0xb9bec8, roughness: 0.35, metalness: 0.1 });
const matDark = new THREE.MeshStandardMaterial({ color: 0x22252b, roughness: 0.5 });

function capsule(radius: number, length: number, name: string, m = mat) {
  const mesh = new THREE.Mesh(new THREE.CapsuleGeometry(radius, length, 6, 12), m);
  mesh.name = name;
  mesh.castShadow = true;
  return mesh;
}

/** 長さ方向が +Z の腕。pivot.lookAt で狙い、scale.z で伸ばす。 */
function arm(name: string) {
  const pivot = new THREE.Group();
  const mesh = capsule(0.055, 0.5, name);
  mesh.rotation.x = Math.PI / 2;
  mesh.position.z = 0.28;
  const fist = new THREE.Mesh(new THREE.SphereGeometry(0.065, 14, 10), matDark);
  fist.name = name + 'Fist';
  fist.position.z = 0.58;
  pivot.add(mesh, fist);
  return { pivot, mesh, fist, length: 0.6 };
}

export interface PunchTiming {
  /** この 1 発の経過秒（打っていなければ -1）。 */
  age: number;
  /** 振りかぶり（当たりの瞬間まで）の秒。 */
  windup: number;
  /** 1 発の長さ（次の発まで）。 */
  interval: number;
}

export interface EnemyPose {
  /** 立つ位置（床）。 */
  x: number;
  z: number;
  /** この点のほうを向く（高さは無視）。 */
  facing: THREE.Vector3;
  /** 手首を持つなら、その点。持たないなら null（構え）。 */
  hold: THREE.Vector3 | null;
  /** 殴る 1 発（打っていなければ null）。 */
  punch: PunchTiming | null;
  /** 殴る先（彼女の腹）。 */
  belly: THREE.Vector3;
}

const STRIKE = 0.07; // 振り抜き（拳が腹へ届くまで）
const HOLD = 0.22;   // 当てたまま

export class EnemyFigure {
  root = new THREE.Group();
  body = new THREE.Group();
  torso = capsule(0.2, 0.45, 'EnemyTorso');
  head = new THREE.Mesh(new THREE.SphereGeometry(0.13, 18, 14), mat);
  armA = arm('EnemyArmA');
  armB = arm('EnemyArmB');
  shoulderA = new THREE.Object3D();
  shoulderB = new THREE.Object3D();

  constructor(readonly name: string) {
    this.root.name = name;
    this.head.name = 'EnemyHead';
    this.head.castShadow = true;
    this.torso.position.y = 1.2;
    this.head.position.y = 1.68;
    const legA = capsule(0.08, 0.7, 'EnemyLegA', matDark); legA.position.set(0.11, 0.45, 0);
    const legB = capsule(0.08, 0.7, 'EnemyLegB', matDark); legB.position.set(-0.11, 0.45, 0);
    this.shoulderA.position.set(0.24, 1.45, 0);
    this.shoulderB.position.set(-0.24, 1.45, 0);
    this.body.add(this.torso, this.head, this.shoulderA, this.shoulderB, legA, legB);
    this.root.add(this.body);
    this.root.add(this.armA.pivot, this.armB.pivot);
  }

  meshes(): THREE.Object3D[] {
    const out: THREE.Object3D[] = [];
    this.root.traverse(o => { if ((o as THREE.Mesh).isMesh) out.push(o); });
    return out;
  }

  update(time: number, pose: EnemyPose): void {
    this.root.position.set(pose.x, 0, pose.z);
    this.root.lookAt(pose.facing.x, 0, pose.facing.z);

    // 殴る動き: 引いて（windup）→ 打つ → 当てたまま → 戻す
    let reach = 0, pull = 0;
    const p = pose.punch;
    if (p && p.age >= 0) {
      const t = p.age;
      const recover = Math.max(0.1, p.interval - p.windup - STRIKE - HOLD);
      if (t < p.windup) pull = Math.sin((t / p.windup) * Math.PI * 0.5);
      else if (t < p.windup + STRIKE) { reach = (t - p.windup) / STRIKE; pull = 1 - reach; }
      else if (t < p.windup + STRIKE + HOLD) reach = 1;
      else reach = Math.max(0, 1 - (t - p.windup - STRIKE - HOLD) / recover);
    }
    // 体ごと踏み込む・引く
    this.body.position.z = 0.06 * reach - 0.05 * pull;
    this.body.rotation.y = -0.25 * pull + 0.15 * reach;
    this.body.position.y = 0.01 * Math.sin(time * 1.7);
    this.root.updateMatrixWorld(true);

    const sA = this.shoulderA.getWorldPosition(new THREE.Vector3());
    const sB = this.shoulderB.getWorldPosition(new THREE.Vector3());

    // 手首を持つ腕 = 肩が手首に近い方。空いた腕が殴る。
    let holder = this.armA, holderShoulder = this.shoulderA;
    let puncher = this.armB, puncherShoulder = this.shoulderB, sP = sB;
    if (pose.hold && sB.distanceTo(pose.hold) < sA.distanceTo(pose.hold)) {
      holder = this.armB; holderShoulder = this.shoulderB;
      puncher = this.armA; puncherShoulder = this.shoulderA; sP = sA;
    }

    if (pose.hold) this.aimArm(holder, holderShoulder, pose.hold, 1);
    else {
      // 構え（両腕とも腰の前）
      const sH = holderShoulder.getWorldPosition(new THREE.Vector3());
      this.aimArm(holder, holderShoulder, sH.add(new THREE.Vector3(0, -0.35, 0.3).applyQuaternion(this.root.quaternion)), 0.6);
    }

    // 空いた腕: 構え → 引き → 腹
    const out = Math.sign(sP.clone().sub(this.root.position).applyQuaternion(this.root.quaternion.clone().invert()).x) || 1;
    const guard = sP.clone().add(new THREE.Vector3(0.12 * out, -0.35, 0.3).applyQuaternion(this.root.quaternion));
    const back = sP.clone().add(new THREE.Vector3(0.0, -0.3, -0.25).applyQuaternion(this.root.quaternion));
    const target = guard.clone().lerp(back, pull).lerp(pose.belly, reach);
    this.aimArm(puncher, puncherShoulder, target, reach > 0 ? 1 : 0.6);
  }

  private aimArm(a: ReturnType<typeof arm>, shoulder: THREE.Object3D, target: THREE.Vector3, fit: number) {
    const s = shoulder.getWorldPosition(new THREE.Vector3());
    // pivot は root の子なので local へ直す
    a.pivot.position.copy(this.root.worldToLocal(s.clone()));
    a.pivot.lookAt(target);
    const dist = s.distanceTo(target);
    const len = THREE.MathUtils.lerp(Math.min(a.length, dist), dist, fit);
    a.pivot.scale.set(1, 1, Math.max(0.3, (len - 0.06) / 0.58));
    a.fist.scale.set(1, 1, 1 / a.pivot.scale.z);
  }
}
