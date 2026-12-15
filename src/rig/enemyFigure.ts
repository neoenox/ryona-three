// EnemyFigure.Build.cs / EnemyFigure.Primitives.cs の移植。
// 敵の見た目をプリミティブで組んだ人型（アンドロイド風）にする。骨格・寸法・色は C# の式を逐語で写す。
// Unity の MonoBehaviour / Material / Collider への依存は持たない。three.js の Object3D と MeshStandardMaterial に置き換える。
//
// 姿勢はこの段ではまだ移していない（Step.cs / AttackPose.cs / HoldPose.cs 群は次の段）。
// このファイルは「関節の角度だけを動かせる骨格」までを担当する。
import * as THREE from 'three';
import { EnemyRole } from '../core';

/** 役割ごとの装甲色と発光色（C# の Build() の armorTint / glowTint）。 */
export const RoleColors: Record<EnemyRole, { armor: number; glow: number }> = {
  [EnemyRole.Grappler]: { armor: 0xe6dbcc, glow: 0xff8a26 }, // (0.90, 0.86, 0.80) / (1.00, 0.55, 0.15)
  [EnemyRole.Tools]: { armor: 0xcce6d6, glow: 0x40ff8c },    // (0.80, 0.90, 0.84) / (0.25, 1.00, 0.55)
  [EnemyRole.Striker]: { armor: 0xd6dbec, glow: 0x33b3ff },  // (0.84, 0.86, 0.90) / (0.20, 0.70, 1.00)
};

/** 身長 h から決まる寸法（C# の Build() のローカル変数をそのまま）。 */
export function figureDimensions(h: number) {
  return {
    hipsY: h * 0.515,
    chestY: h * 0.080,
    headY: h * 0.255,
    shoulderY: h * 0.200,
    shoulderX: h * 0.115,
    upperArm: h * 0.175,
    lowerArm: h * 0.165,
    hipX: h * 0.062,
    thigh: h * 0.235,
    shin: h * 0.245,
    /** 手首から拳の中心までの長さ（Arm() の handLen）。 */
    handLen: h * 0.165 * 0.24,
  };
}

/** 関節（C# の Transform フィールドに対応）。角度は度、位置は Unity 空間のローカル座標。 */
export interface EnemyJoints {
  root: THREE.Group;
  hips: THREE.Group;
  chest: THREE.Group;
  head: THREE.Group;
  shoulderR: THREE.Group;
  elbowR: THREE.Group;
  wristR: THREE.Group;
  fistR: THREE.Mesh;
  shoulderL: THREE.Group;
  elbowL: THREE.Group;
  wristL: THREE.Group;
  fistL: THREE.Mesh;
  hipR: THREE.Group;
  kneeR: THREE.Group;
  ankleR: THREE.Group;
  hipL: THREE.Group;
  kneeL: THREE.Group;
  ankleL: THREE.Group;
}

/** マテリアルとして使う色の組。 */
export interface FigurePalette {
  armor: THREE.MeshStandardMaterial;
  joint: THREE.MeshStandardMaterial;
  visor: THREE.MeshStandardMaterial;
  glow: THREE.MeshStandardMaterial;
  weaponSteel: THREE.MeshStandardMaterial;
}

function child(parent: THREE.Object3D, name: string, pos: THREE.Vector3): THREE.Group {
  const g = new THREE.Group();
  g.name = name;
  g.position.copy(pos);
  parent.add(g);
  return g;
}

/** 楕円体（C# の Blob）。球を 3 軸別々に伸ばす。 */
function blob(parent: THREE.Object3D, name: string, pos: THREE.Vector3, size: THREE.Vector3,
  mat: THREE.Material): THREE.Mesh {
  const m = new THREE.Mesh(new THREE.SphereGeometry(0.5, 12, 8), mat);
  m.name = name;
  m.position.copy(pos);
  m.scale.copy(size);
  parent.add(m);
  return m;
}

/** 断面が楕円のカプセル（C# の CapsuleShaped）。 */
function capsuleShaped(parent: THREE.Object3D, name: string, pos: THREE.Vector3,
  length: number, radiusX: number, radiusZ: number, mat: THREE.Material): THREE.Mesh {
  const m = new THREE.Mesh(new THREE.CapsuleGeometry(0.5, 1, 4, 8), mat);
  m.name = name;
  m.position.copy(pos);
  m.scale.set(radiusX * 2, length * 0.5, radiusZ * 2);
  parent.add(m);
  return m;
}

/** 断面が円のカプセル（C# の Capsule）。 */
function capsule(parent: THREE.Object3D, name: string, pos: THREE.Vector3,
  length: number, radius: number, mat: THREE.Material): THREE.Mesh {
  return capsuleShaped(parent, name, pos, length, radius, radius, mat);
}

/** 箱（C# の Box）。 */
function box(parent: THREE.Object3D, name: string, pos: THREE.Vector3,
  size: THREE.Vector3, mat: THREE.Material, rot?: THREE.Euler): THREE.Mesh {
  const m = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), mat);
  m.name = name;
  m.position.copy(pos);
  m.scale.copy(size);
  if (rot) m.rotation.copy(rot);
  parent.add(m);
  return m;
}

/** 円柱（関節ピン・アンテナ・タンク用）。軸は既定で Y。回転は呼び出し側で合わせる。 */
function cyl(parent: THREE.Object3D, name: string, pos: THREE.Vector3, radius: number, length: number,
  mat: THREE.Material, rot?: THREE.Euler): THREE.Mesh {
  const m = new THREE.Mesh(new THREE.CylinderGeometry(radius, radius, length, 10), mat);
  m.name = name;
  m.position.copy(pos);
  if (rot) m.rotation.copy(rot);
  parent.add(m);
  return m;
}

const vec = (x = 0, y = 0, z = 0) => new THREE.Vector3(x, y, z);

/** アンドロイド風のマテリアルを作る（C# の Solid / SetSurface / SetGlow 相当）。 */
export function makeFigurePalette(role: EnemyRole): FigurePalette {
  const tint = RoleColors[role];
  const armor = new THREE.MeshStandardMaterial({
    color: tint.armor, metalness: 0.10, roughness: 1 - 0.80, name: 'armor',
  });
  const joint = new THREE.MeshStandardMaterial({
    color: 0x0e1012, metalness: 0.30, roughness: 1 - 0.50, name: 'joint',
  });
  const visor = new THREE.MeshStandardMaterial({
    color: 0x030408, metalness: 0.60, roughness: 1 - 0.92, name: 'visor',
  });
  const glow = new THREE.MeshStandardMaterial({
    color: 0x05101a, emissive: tint.glow, emissiveIntensity: 2.6, name: 'glow',
  });
  const weaponSteel = new THREE.MeshStandardMaterial({
    color: 0x0e1012, metalness: 0.30, roughness: 1 - 0.55,
    emissive: 0x000000, emissiveIntensity: 0, name: 'weaponSteel',
  });
  return { armor, joint, visor, glow, weaponSteel };
}

/**
 * 敵の骨格と外観を組み立てる（C# の Build()）。
 * @param height 足元から頭まで（既定 1.75m）
 */
export function buildEnemyFigure(role: EnemyRole = EnemyRole.Striker, height = 1.75): {
  joints: EnemyJoints;
  palette: FigurePalette;
  dimensions: ReturnType<typeof figureDimensions>;
} {
  const d = figureDimensions(height);
  const h = height;
  const p = makeFigurePalette(role);
  const { armor, joint, visor, glow } = p;

  const root = child(new THREE.Group(), 'Root', vec());
  // --- 腰 ---
  const hips = child(root, 'Hips', vec(0, d.hipsY, 0));
  capsuleShaped(hips, 'Pelvis', vec(0, -h * 0.002, 0), h * 0.123, h * 0.087, h * 0.064, armor);
  capsuleShaped(hips, 'Belt', vec(0, h * 0.024, 0), h * 0.029, h * 0.080, h * 0.062, joint);
  capsuleShaped(hips, 'Waist', vec(0, h * 0.058, 0), h * 0.086, h * 0.077, h * 0.060, armor);
  // --- 胴 ---
  const chest = child(hips, 'Chest', vec(0, d.chestY, 0));
  capsuleShaped(chest, 'Torso', vec(0, h * 0.088, 0), h * 0.246, h * 0.106, h * 0.063, armor);
  capsuleShaped(chest, 'ChestTop', vec(0, h * 0.180, -h * 0.002), h * 0.077, h * 0.082, h * 0.058, armor);
  capsuleShaped(chest, 'Collar', vec(0, h * 0.200, h * 0.006), h * 0.034, h * 0.049, h * 0.049, joint);
  // --- 頭 ---
  const head = child(chest, 'Head', vec(0, d.headY, 0));
  capsule(head, 'Neck', vec(0, -h * 0.027, 0), h * 0.085, h * 0.028, joint);
  blob(head, 'Skull', vec(0, h * 0.071, 0), vec(h * 0.114, h * 0.140, h * 0.126), armor);
  blob(head, 'Jaw', vec(0, h * 0.047, h * 0.016), vec(h * 0.089, h * 0.077, h * 0.100), armor);
  blob(head, 'Hair', vec(0, h * 0.086, -h * 0.011), vec(h * 0.128, h * 0.123, h * 0.143), armor);
  blob(head, 'HairBack', vec(0, h * 0.057, -h * 0.049), vec(h * 0.109, h * 0.099, h * 0.075), armor);
  blob(head, 'EyeL', vec(-h * 0.025, h * 0.064, h * 0.055), vec(h * 0.022, h * 0.022, h * 0.022), glow);
  blob(head, 'EyeR', vec(h * 0.025, h * 0.064, h * 0.055), vec(h * 0.022, h * 0.022, h * 0.022), glow);
  blob(head, 'BrowL', vec(-h * 0.026, h * 0.079, h * 0.054), vec(h * 0.028, h * 0.006, h * 0.012), visor);
  blob(head, 'BrowR', vec(h * 0.026, h * 0.079, h * 0.054), vec(h * 0.028, h * 0.006, h * 0.012), visor);
  blob(head, 'Mouth', vec(0, h * 0.040, h * 0.057), vec(h * 0.030, h * 0.007, h * 0.012), visor);
  blob(head, 'Nose', vec(0, h * 0.055, h * 0.060), vec(h * 0.020, h * 0.020, h * 0.022), armor);

  // --- 腕（right = +X） ---
  const buildArm = (right: boolean) => {
    const sign = right ? 1 : -1;
    const shoulder = child(chest, right ? 'ShoulderR' : 'ShoulderL', vec(sign * d.shoulderX, d.shoulderY, 0));
    blob(shoulder, 'Deltoid', vec(), vec(h * 0.074, h * 0.072, h * 0.072), armor);
    capsule(shoulder, 'UpperArm', vec(0, -d.upperArm * 0.5, 0), d.upperArm + h * 0.015, h * 0.030, armor);
    const elbow = child(shoulder, 'Elbow', vec(0, -d.upperArm, 0));
    blob(elbow, 'ElbowJoint', vec(), vec(h * 0.056, h * 0.056, h * 0.056), joint);
    const foreLen = d.lowerArm - d.handLen;
    capsule(elbow, 'Forearm', vec(0, -foreLen * 0.5, 0), foreLen + h * 0.008, h * 0.025, armor);
    const wrist = child(elbow, 'Wrist', vec(0, -foreLen, 0));
    blob(wrist, 'WristJoint', vec(), vec(h * 0.042, h * 0.042, h * 0.042), joint);
    const fist = blob(wrist, 'Fist', vec(0, -(d.handLen + h * 0.005), h * 0.003),
      vec(h * 0.049, h * 0.057, h * 0.051), joint);
    // 拳は発光材質で予備動作を伝える（C# の _weaponSteel を拳の Renderer へ設定）
    fist.material = p.weaponSteel;
    return { shoulder, elbow, wrist, fist };
  };
  const rightArm = buildArm(true);
  const leftArm = buildArm(false);

  // --- 脚 ---
  const buildLeg = (right: boolean) => {
    const sign = right ? 1 : -1;
    const hip = child(hips, right ? 'HipR' : 'HipL', vec(sign * d.hipX, -h * 0.030, 0));
    capsule(hip, 'Thigh', vec(0, -d.thigh * 0.5, 0), d.thigh + h * 0.030, h * 0.050, armor);
    const knee = child(hip, 'Knee', vec(0, -d.thigh, 0));
    blob(knee, 'KneeJoint', vec(), vec(h * 0.078, h * 0.078, h * 0.078), joint);
    capsule(knee, 'Shin', vec(0, -d.shin * 0.5, 0), d.shin + h * 0.020, h * 0.036, armor);
    const ankle = child(knee, 'Ankle', vec(0, -d.shin, 0));
    // 足は装甲色のブーツにする（黒い足に装甲の箱を載せると、箱だけ浮いて見えた）。
    blob(ankle, 'Foot', vec(0, h * 0.012, h * 0.030), vec(h * 0.060, h * 0.036, h * 0.145), armor);
    return { hip, knee, ankle };
  };
  const rightLeg = buildLeg(true);
  const leftLeg = buildLeg(false);

  addAndroidPlates(h, d, { chest, head, hips, shoulderR: rightArm.shoulder, shoulderL: leftArm.shoulder,
    elbowR: rightArm.elbow, elbowL: leftArm.elbow, kneeR: rightLeg.knee, kneeL: leftLeg.knee },
    { armor, joint, visor, glow });
  addMechaDetails(h, d, { chest, head, hips,
    elbowR: rightArm.elbow, elbowL: leftArm.elbow, wristR: rightArm.wrist, wristL: leftArm.wrist,
    hipR: rightLeg.hip, hipL: leftLeg.hip, kneeR: rightLeg.knee, kneeL: leftLeg.knee,
    ankleR: rightLeg.ankle, ankleL: leftLeg.ankle },
    { armor, joint, visor, glow });

  const joints: EnemyJoints = {
    root, hips, chest, head,
    shoulderR: rightArm.shoulder, elbowR: rightArm.elbow, wristR: rightArm.wrist, fistR: rightArm.fist,
    shoulderL: leftArm.shoulder, elbowL: leftArm.elbow, wristL: leftArm.wrist, fistL: leftArm.fist,
    hipR: rightLeg.hip, kneeR: rightLeg.knee, ankleR: rightLeg.ankle,
    hipL: leftLeg.hip, kneeL: leftLeg.knee, ankleL: leftLeg.ankle,
  };
  return { joints, palette: p, dimensions: d };
}

/** C# の AddAndroidPlates()。位置・大きさはすべて身長 h に対する比。 */
function addAndroidPlates(h: number, d: ReturnType<typeof figureDimensions>,
  j: Pick<EnemyJoints, 'chest' | 'head' | 'hips' | 'shoulderR' | 'shoulderL' | 'elbowR' | 'elbowL' | 'kneeR' | 'kneeL'>,
  m: Pick<FigurePalette, 'armor' | 'joint' | 'visor' | 'glow'>): void {
  const { armor, joint, visor, glow } = m;
  // 胸の装甲とコア
  blob(j.chest, 'ChestPlate', vec(0, h * 0.118, h * 0.026), vec(h * 0.162, h * 0.136, h * 0.082), armor);
  blob(j.chest, 'ChestCoreRim', vec(0, h * 0.118, h * 0.062), vec(h * 0.058, h * 0.058, h * 0.030), joint);
  blob(j.chest, 'ChestCore', vec(0, h * 0.118, h * 0.076), vec(h * 0.030, h * 0.030, h * 0.030), glow);
  // 鎖骨のダクト
  box(j.chest, 'DuctL', vec(-h * 0.058, h * 0.154, h * 0.058), vec(h * 0.040, h * 0.010, h * 0.014), glow);
  box(j.chest, 'DuctR', vec(h * 0.058, h * 0.154, h * 0.058), vec(h * 0.040, h * 0.010, h * 0.014), glow);
  // 腹の装甲帯・腰のサイドアーマー
  blob(j.hips, 'AbPlate', vec(0, h * 0.052, h * 0.036), vec(h * 0.112, h * 0.072, h * 0.062), armor);
  blob(j.hips, 'HipPlateR', vec(h * 0.072, h * 0.010, 0), vec(h * 0.050, h * 0.075, h * 0.090), armor);
  blob(j.hips, 'HipPlateL', vec(-h * 0.072, h * 0.010, 0), vec(h * 0.050, h * 0.075, h * 0.090), armor);
  // 肩のパッド
  blob(j.shoulderR, 'PauldronR', vec(h * 0.008, h * 0.014, 0), vec(h * 0.110, h * 0.086, h * 0.108), armor);
  blob(j.shoulderL, 'PauldronL', vec(-h * 0.008, h * 0.014, 0), vec(h * 0.110, h * 0.086, h * 0.108), armor);
  blob(j.shoulderR, 'PauldronGlowR', vec(h * 0.054, h * 0.018, 0), vec(h * 0.014, h * 0.022, h * 0.050), glow);
  blob(j.shoulderL, 'PauldronGlowL', vec(-h * 0.054, h * 0.018, 0), vec(h * 0.014, h * 0.022, h * 0.050), glow);
  // 肘・膝当て
  blob(j.elbowR, 'ElbowCapR', vec(0, 0, h * 0.030), vec(h * 0.070, h * 0.066, h * 0.052), armor);
  blob(j.elbowL, 'ElbowCapL', vec(0, 0, h * 0.030), vec(h * 0.070, h * 0.066, h * 0.052), armor);
  blob(j.kneeR, 'KneeCapR', vec(0, h * 0.004, h * 0.046), vec(h * 0.086, h * 0.082, h * 0.058), armor);
  blob(j.kneeL, 'KneeCapL', vec(0, h * 0.004, h * 0.046), vec(h * 0.086, h * 0.082, h * 0.058), armor);
  // すねの装甲
  blob(j.kneeR, 'ShinPlateR', vec(0, -h * 0.120, h * 0.034), vec(h * 0.070, h * 0.150, h * 0.050), armor);
  blob(j.kneeL, 'ShinPlateL', vec(0, -h * 0.120, h * 0.034), vec(h * 0.070, h * 0.150, h * 0.050), armor);
  // 頭部: バイザー・光る目・トサカ
  blob(j.head, 'Visor', vec(0, h * 0.064, h * 0.052), vec(h * 0.118, h * 0.058, h * 0.052), visor);
  blob(j.head, 'EyeGlowL', vec(-h * 0.029, h * 0.067, h * 0.080), vec(h * 0.044, h * 0.016, h * 0.012), glow);
  blob(j.head, 'EyeGlowR', vec(h * 0.029, h * 0.067, h * 0.080), vec(h * 0.044, h * 0.016, h * 0.012), glow);
  blob(j.head, 'Crest', vec(0, h * 0.150, -h * 0.012), vec(h * 0.018, h * 0.086, h * 0.062), armor);
  blob(j.head, 'CrestGlow', vec(0, h * 0.158, h * 0.006), vec(h * 0.010, h * 0.040, h * 0.022), glow);
  // 耳のポッド
  blob(j.head, 'EarPodL', vec(-h * 0.060, h * 0.058, 0), vec(h * 0.026, h * 0.050, h * 0.052), joint);
  blob(j.head, 'EarPodR', vec(h * 0.060, h * 0.058, 0), vec(h * 0.026, h * 0.050, h * 0.052), joint);
  blob(j.head, 'EarGlowL', vec(-h * 0.070, h * 0.058, 0), vec(h * 0.010, h * 0.034, h * 0.038), glow);
  blob(j.head, 'EarGlowR', vec(h * 0.070, h * 0.058, 0), vec(h * 0.010, h * 0.034, h * 0.038), glow);
  // 首輪・背骨のライン
  blob(j.chest, 'CollarGlow', vec(0, h * 0.228, 0), vec(h * 0.094, h * 0.016, h * 0.094), glow);
  blob(j.chest, 'SpineGlow', vec(0, h * 0.060, -h * 0.062), vec(h * 0.014, h * 0.150, h * 0.014), glow);
  // 腕・脚の外側ライン
  box(j.shoulderR, 'UpperArmGlowR', vec(h * 0.040, -h * 0.060, 0), vec(h * 0.008, h * 0.070, h * 0.020), glow);
  box(j.shoulderL, 'UpperArmGlowL', vec(-h * 0.040, -h * 0.060, 0), vec(h * 0.008, h * 0.070, h * 0.020), glow);
  box(j.elbowR, 'ForearmGlowR', vec(h * 0.030, -h * 0.060, 0), vec(h * 0.007, h * 0.060, h * 0.016), glow);
  box(j.elbowL, 'ForearmGlowL', vec(-h * 0.030, -h * 0.060, 0), vec(h * 0.007, h * 0.060, h * 0.016), glow);
  box(j.hips, 'HipGlowR', vec(h * 0.080, h * 0.020, 0), vec(h * 0.008, h * 0.040, h * 0.030), glow);
  box(j.hips, 'HipGlowL', vec(-h * 0.080, h * 0.020, 0), vec(h * 0.008, h * 0.040, h * 0.030), glow);
  box(j.kneeR, 'ShinGlowR', vec(h * 0.036, -h * 0.120, 0), vec(h * 0.007, h * 0.080, h * 0.016), glow);
  box(j.kneeL, 'ShinGlowL', vec(-h * 0.036, -h * 0.120, 0), vec(h * 0.007, h * 0.080, h * 0.016), glow);
  // 口元の装甲
  blob(j.head, 'ChinPlate', vec(0, h * 0.034, h * 0.050), vec(h * 0.070, h * 0.036, h * 0.050), armor);
  void d;
}
/**
 * メカ風ディテール（Issue #7）。関節ピン・硬質装甲・背部ユニット・通気口などを
 * 既存関節への子メッシュとして足す。関節の位置・角度・寸法には手を入れないため、
 * 計測（骨のワールド位置）や顔可視率は変わらない。
 */
function addMechaDetails(h: number, d: ReturnType<typeof figureDimensions>,
  j: Pick<EnemyJoints, 'chest' | 'head' | 'hips' | 'elbowR' | 'elbowL' | 'wristR' | 'wristL'
    | 'hipR' | 'hipL' | 'kneeR' | 'kneeL' | 'ankleR' | 'ankleL'>,
  m: Pick<FigurePalette, 'armor' | 'joint' | 'visor' | 'glow'>): void {
  const { armor, joint, visor, glow } = m;
  const foreLen = d.lowerArm - d.handLen;
  const pinRot = new THREE.Euler(0, 0, Math.PI / 2); // 円柱の軸（Y）を関節の回転軸（X）へ

  // --- 頭: 耳ポッドのアンテナ ---
  for (const right of [true, false]) {
    const s = right ? 1 : -1;
    const side = right ? 'R' : 'L';
    cyl(j.head, 'Antenna' + side, vec(s * h * 0.062, h * 0.108, -h * 0.008),
      h * 0.0035, h * 0.075, joint, new THREE.Euler(-0.35, 0, -s * 0.12));
    blob(j.head, 'AntennaTip' + side, vec(s * h * 0.070, h * 0.145, -h * 0.021),
      vec(h * 0.012, h * 0.012, h * 0.012), glow);
  }

  // --- 胴: 角張った胸装甲・通気口・背部ユニット・首輪 ---
  for (const right of [true, false]) {
    const s = right ? 1 : -1;
    const side = right ? 'R' : 'L';
    box(j.chest, 'PecPlate' + side, vec(s * h * 0.052, h * 0.142, h * 0.060),
      vec(h * 0.082, h * 0.072, h * 0.016), armor, new THREE.Euler(-0.10, s * 0.20, 0));
    for (let i = 0; i < 3; i++) {
      box(j.chest, 'Vent' + side + i, vec(s * h * 0.100, h * (0.092 + i * 0.013), h * 0.028),
        vec(h * 0.012, h * 0.006, h * 0.044), visor, new THREE.Euler(0, -s * 0.30, 0));
    }
    cyl(j.chest, 'Tank' + side, vec(s * h * 0.034, h * 0.122, -h * 0.100), h * 0.0155, h * 0.105, armor);
    cyl(j.chest, 'TankRing' + side, vec(s * h * 0.034, h * 0.165, -h * 0.100), h * 0.0165, h * 0.010, glow);
    box(j.chest, 'BladePlate' + side, vec(s * h * 0.068, h * 0.172, -h * 0.052),
      vec(h * 0.068, h * 0.085, h * 0.016), armor, new THREE.Euler(-0.18, s * 0.38, 0));
  }
  box(j.chest, 'BackPack', vec(0, h * 0.118, -h * 0.076), vec(h * 0.115, h * 0.145, h * 0.036), joint);
  const neckRing = new THREE.Mesh(new THREE.TorusGeometry(h * 0.052, h * 0.009, 8, 20), joint);
  neckRing.name = 'NeckRing';
  neckRing.position.set(0, h * 0.208, h * 0.006);
  neckRing.rotation.x = Math.PI / 2;
  j.chest.add(neckRing);

  // --- 腰: ベルトバックルと前後のスカート装甲 ---
  box(j.hips, 'BeltBuckle', vec(0, h * 0.024, h * 0.063), vec(h * 0.032, h * 0.020, h * 0.012), glow);
  box(j.hips, 'SkirtPlateFront', vec(0, -h * 0.022, h * 0.062), vec(h * 0.092, h * 0.058, h * 0.014), armor, new THREE.Euler(-0.20, 0, 0));
  box(j.hips, 'SkirtPlateBack', vec(0, -h * 0.022, -h * 0.062), vec(h * 0.092, h * 0.058, h * 0.014), armor, new THREE.Euler(0.20, 0, 0));

  // --- 腕: 関節ピン・前腕ガード・ナックルガード ---
  const armSides = [
    { right: true, elbow: j.elbowR, wrist: j.wristR },
    { right: false, elbow: j.elbowL, wrist: j.wristL },
  ];
  for (const a of armSides) {
    const s = a.right ? 1 : -1;
    const side = a.right ? 'R' : 'L';
    cyl(a.elbow, 'ElbowPin' + side, vec(), h * 0.015, h * 0.088, joint, pinRot);
    cyl(a.elbow, 'ElbowCapGlow' + side, vec(s * h * 0.045, 0, 0), h * 0.010, h * 0.007, glow, pinRot);
    cyl(a.wrist, 'WristPin' + side, vec(), h * 0.011, h * 0.062, joint, pinRot);
    box(a.elbow, 'ForearmGuardTop' + side, vec(s * h * 0.026, -foreLen * 0.24, h * 0.006),
      vec(h * 0.016, foreLen * 0.30, h * 0.042), armor);
    box(a.elbow, 'ForearmGuardBottom' + side, vec(s * h * 0.026, -foreLen * 0.68, h * 0.006),
      vec(h * 0.016, foreLen * 0.30, h * 0.042), armor);
    const fistY = -(d.handLen + h * 0.005);
    box(a.wrist, 'KnuckleGuard' + side, vec(0, fistY, h * 0.024), vec(h * 0.050, h * 0.032, h * 0.014), armor);
    box(a.wrist, 'KnuckleGlow' + side, vec(0, fistY, h * 0.032), vec(h * 0.038, h * 0.007, h * 0.005), glow);
  }

  // --- 脚: 関節ピン・太腿プレート・爪先と踵の装甲 ---
  const legSides = [
    { right: true, hip: j.hipR, knee: j.kneeR, ankle: j.ankleR },
    { right: false, hip: j.hipL, knee: j.kneeL, ankle: j.ankleL },
  ];
  for (const l of legSides) {
    const s = l.right ? 1 : -1;
    const side = l.right ? 'R' : 'L';
    cyl(l.hip, 'HipPin' + side, vec(), h * 0.019, h * 0.128, joint, pinRot);
    cyl(l.hip, 'HipCapGlow' + side, vec(s * h * 0.065, 0, 0), h * 0.011, h * 0.007, glow, pinRot);
    box(l.hip, 'ThighPlate' + side, vec(s * h * 0.050, -d.thigh * 0.46, 0),
      vec(h * 0.016, d.thigh * 0.52, h * 0.058), armor);
    cyl(l.knee, 'KneePin' + side, vec(), h * 0.017, h * 0.102, joint, pinRot);
    cyl(l.knee, 'KneeCapGlow' + side, vec(s * h * 0.052, 0, 0), h * 0.010, h * 0.007, glow, pinRot);
    cyl(l.ankle, 'AnklePin' + side, vec(), h * 0.011, h * 0.068, joint, pinRot);
    // 箱ではなく、足の楕円に重なる装甲の盛りにする（箱だと足から分離したブロックに見えた）。
    blob(l.ankle, 'ToePlate' + side, vec(0, h * 0.008, h * 0.080), vec(h * 0.062, h * 0.030, h * 0.075), armor);
    blob(l.ankle, 'HeelSpur' + side, vec(0, h * 0.006, -h * 0.055), vec(h * 0.042, h * 0.026, h * 0.040), joint);
  }
}
