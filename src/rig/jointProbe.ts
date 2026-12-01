// JointRomProbe.cs + BodyOverlapProbe.cs の移植（敵の EnemyFigure から組む経路は除く）。
// 骨の Transform から関節角度を測って JointRom の判定にし、体のカプセル群を組んで 2 キャラクター間のめり込みを測る。値は Unity 空間。
// 診断用（見た目は変えない）。姿勢が人体の可動域・体の重なりを超えていないかを、テストと ?lab から確かめるのに使う。
import * as THREE from 'three';
import {
  BodyCapsule, BodyOverlap, BodyOverlapReading, BodyPartSpecs, OverlapPart, capsule, vec3,
} from '../core/bodyOverlap';
import { JointId, JointRom, JointRomReading, JointRomWarnings, type JointRomWarningOptions, JointSide, type JointWarningEvent } from '../core/jointRom';
import { Mathf, Vec, angleAxis, angleBetween, cross, lerpV, projectOnPlane, qInv, qMul, sub } from '../unity/math';
import { UTransform } from '../unity/transform';
import { ProceduralRig } from './proceduralRig';
import type { EnemyJoints } from './enemyFigure';

const RAD2DEG = 180 / Math.PI;

/** 関節の角度を測るのに使う骨の組。肘・膝は「向き」から、体幹・首は「初期姿勢からの回転差」から測るので、モデルごとのボーン軸の違いに影響されない。 */
export interface JointSkeleton {
  root: UTransform;
  hips: UTransform;
  chest: UTransform;
  head: UTransform;
  lUpperArm: UTransform | null; lLowerArm: UTransform | null; lHand: UTransform | null;
  rUpperArm: UTransform | null; rLowerArm: UTransform | null; rHand: UTransform | null;
  /** 脚の付け根（股関節）。 */
  lUpperLeg: UTransform | null; rUpperLeg: UTransform | null;
  /** ひざ。 */
  lLowerLeg: UTransform | null; rLowerLeg: UTransform | null;
  /** 足首。ひざの曲がりは「ひざ→足首」の向きで測る。 */
  lFoot: UTransform | null; rFoot: UTransform | null;
  /** 初期姿勢での腰・胸・頭の向き（root から見た回転）。 */
  restHips: THREE.Quaternion; restChest: THREE.Quaternion; restHead: THREE.Quaternion;
  /** 初期姿勢の回転が分かっているか（体幹・首の計測に必要）。 */
  hasRestRotations: boolean;
  /** 肘が曲がる軸（上腕のローカル座標）。正の回転 = 前腕が前へ折れる。 */
  elbowHingeLocalL: THREE.Vector3; elbowHingeLocalR: THREE.Vector3;
  /** ひざが曲がる軸（腿のローカル座標）。正の回転 = ふくらはぎが後ろへ折れる。 */
  kneeHingeLocalL: THREE.Vector3; kneeHingeLocalR: THREE.Vector3;
  hasHinges: boolean;
}

/** プレイヤー（VRM + ProceduralRig。初期姿勢は ProceduralRig が控えている）から骨の組を作る。揃っていなければ null。 */
export function buildJointSkeleton(rig: ProceduralRig): JointSkeleton | null {
  if (!rig || !rig.Ready) return null;
  const { Hips, Chest, Head, LLowerLeg, LFoot, RLowerLeg, RFoot } = rig;
  if (!Hips || !Chest || !Head || !LLowerLeg || !LFoot || !RLowerLeg || !RFoot) return null;

  const restHips = rig.tryGetRestRotation(Hips);
  const restChest = rig.tryGetRestRotation(Chest);
  const restHead = rig.tryGetRestRotation(Head);
  const hasRest = !!(restHips && restChest && restHead);

  const s: JointSkeleton = {
    root: rig.root, hips: Hips, chest: Chest, head: Head,
    lUpperArm: rig.LUpperArm, lLowerArm: rig.LLowerArm, lHand: rig.LHand,
    rUpperArm: rig.RUpperArm, rLowerArm: rig.RLowerArm, rHand: rig.RHand,
    lUpperLeg: rig.LUpperLeg, rUpperLeg: rig.RUpperLeg, lLowerLeg: LLowerLeg, rLowerLeg: RLowerLeg, lFoot: LFoot, rFoot: RFoot,
    restHips: restHips ?? new THREE.Quaternion(), restChest: restChest ?? new THREE.Quaternion(), restHead: restHead ?? new THREE.Quaternion(),
    hasRestRotations: hasRest,
    elbowHingeLocalL: Vec.zero(), elbowHingeLocalR: Vec.zero(), kneeHingeLocalL: Vec.zero(), kneeHingeLocalR: Vec.zero(),
    hasHinges: false,
  };

  // 肘・ひざの蝶番軸も初期姿勢から求める。上腕（腿）のローカルに落とすので、肩をひねった姿勢・脚を開いた姿勢でも軸が付いてくる。
  const restArmL = rig.tryGetRestRotation(s.lUpperArm), restArmR = rig.tryGetRestRotation(s.rUpperArm);
  if (restArmL && restArmR) {
    s.elbowHingeLocalL = elbowHingeLocal(s.lLowerArm, restArmL);
    s.elbowHingeLocalR = elbowHingeLocal(s.rLowerArm, restArmR);
    s.hasHinges = true;
  }
  const restLegL = rig.tryGetRestRotation(s.lUpperLeg), restLegR = rig.tryGetRestRotation(s.rUpperLeg);
  if (restLegL && restLegR) {
    s.kneeHingeLocalL = kneeHingeLocal(restLegL);
    s.kneeHingeLocalR = kneeHingeLocal(restLegR);
  }
  return s;
}

/**
 * 敵（プリミティブ骨格）から骨の組を作る。EnemyFigure は生成時にローカル回転が単位なので、
 * いまの回転ではなく「単位回転」を初期姿勢として固定する（倒れや攻撃姿勢を初期姿勢と誤認しないため）。
 */
export function buildEnemyJointSkeleton(joints: EnemyJoints | null | undefined): JointSkeleton | null {
  if (!joints) return null;
  const root = UTransform.of(joints.root), hips = UTransform.of(joints.hips);
  const chest = UTransform.of(joints.chest), head = UTransform.of(joints.head);
  if (!root || !hips || !chest || !head) return null;

  const rest = new THREE.Quaternion();
  const elbowL = UTransform.of(joints.elbowL), elbowR = UTransform.of(joints.elbowR);
  const hingeL = elbowHingeLocal(elbowL, rest), hingeR = elbowHingeLocal(elbowR, rest);
  const s: JointSkeleton = {
    root, hips, chest, head,
    lUpperArm: UTransform.of(joints.shoulderL), lLowerArm: elbowL, lHand: UTransform.of(joints.wristL),
    rUpperArm: UTransform.of(joints.shoulderR), rLowerArm: elbowR, rHand: UTransform.of(joints.wristR),
    lUpperLeg: UTransform.of(joints.hipL), lLowerLeg: UTransform.of(joints.kneeL), lFoot: UTransform.of(joints.ankleL),
    rUpperLeg: UTransform.of(joints.hipR), rLowerLeg: UTransform.of(joints.kneeR), rFoot: UTransform.of(joints.ankleR),
    restHips: rest.clone(), restChest: rest.clone(), restHead: rest.clone(),
    hasRestRotations: true,
    elbowHingeLocalL: hingeL, elbowHingeLocalR: hingeR,
    kneeHingeLocalL: kneeHingeLocal(rest), kneeHingeLocalR: kneeHingeLocal(rest),
    hasHinges: hingeL.lengthSq() > 1e-8 && hingeR.lengthSq() > 1e-8,
  };
  return s;
}

/** 肘の蝶番軸を上腕ローカルで求める。初期姿勢の上腕の向き × 体の前。前腕が「前へ折れる」向きが正になる。 */
export function elbowHingeLocal(lowerArm: UTransform | null, restUpperArm: THREE.Quaternion): THREE.Vector3 {
  if (!lowerArm) return Vec.zero();
  const arm = lowerArm.localPosition;
  if (arm.lengthSq() < 1e-8) return Vec.zero();

  // 上腕ローカルの腕の向きを root 基準へ戻し、体の前との外積で軸を作る。
  const restArmInRoot = arm.normalize().applyQuaternion(restUpperArm);
  let hinge = cross(restArmInRoot, Vec.forward());
  if (hinge.lengthSq() < 1e-6) hinge = cross(restArmInRoot, Vec.up());
  if (hinge.lengthSq() < 1e-6) return Vec.zero();
  return hinge.normalize().applyQuaternion(qInv(restUpperArm));
}

/** ひざの蝶番軸を腿のローカルで求める。初期姿勢の「体の右」。ふくらはぎが「後ろへ折れる」向きが正になる。 */
export function kneeHingeLocal(restUpperLeg: THREE.Quaternion): THREE.Vector3 {
  return Vec.right().applyQuaternion(qInv(restUpperLeg)).normalize();
}

// ------------------------------------------------------------------ 関節の角度

/**
 * 骨の Transform から関節角度を測り、JointRom.read の判定にする。
 * - ひじ・ひざ … 0° = まっすぐ。正 = 正常に曲がっている、負 = 逆方向。
 * - 股関節・肩 … 正 = 前（肩は横）へ上げる。左右の開きは外側を正にそろえる。
 * - 体幹・首 … 胸（頭）の初期姿勢からの回転差を、キャラクターの正面基準で前後（X）・ひねり（Y）・左右（Z）に分解したもの。
 */
export function measureJoints(s: JointSkeleton): JointRomReading[] {
  const results: JointRomReading[] = [];
  measureTorso(s, results);
  measureNeck(s, results);
  measureElbow(s.lUpperArm, s.lLowerArm, s.lHand, s.elbowHingeLocalL, s.hasHinges, JointSide.Left, results);
  measureElbow(s.rUpperArm, s.rLowerArm, s.rHand, s.elbowHingeLocalR, s.hasHinges, JointSide.Right, results);
  measureKnee(s.lUpperLeg, s.lLowerLeg, s.lFoot, s.kneeHingeLocalL, s.hasHinges, JointSide.Left, results);
  measureKnee(s.rUpperLeg, s.rLowerLeg, s.rFoot, s.kneeHingeLocalR, s.hasHinges, JointSide.Right, results);
  measureHip(s, true, results);
  measureHip(s, false, results);
  measureShoulder(s, true, results);
  measureShoulder(s, false, results);
  return results;
}

function measureTorso(s: JointSkeleton, results: JointRomReading[]): void {
  if (!s.hasRestRotations) return;
  const bend = bendEuler(s.root, s.hips, s.chest, s.restHips, s.restChest);
  results.push(JointRom.read(JointId.SpinePitch, JointSide.Center, bend.x));
  results.push(JointRom.read(JointId.SpineYaw, JointSide.Center, bend.y));
  results.push(JointRom.read(JointId.SpineRoll, JointSide.Center, bend.z));
}

function measureNeck(s: JointSkeleton, results: JointRomReading[]): void {
  if (!s.hasRestRotations) return;
  const bend = bendEuler(s.root, s.chest, s.head, s.restChest, s.restHead);
  results.push(JointRom.read(JointId.NeckPitch, JointSide.Center, bend.x));
  results.push(JointRom.read(JointId.NeckYaw, JointSide.Center, bend.y));
  results.push(JointRom.read(JointId.NeckRoll, JointSide.Center, bend.z));
}

/**
 * 子ボーンの向きを親ボーン基準に直し、初期姿勢からの差を前後・ひねり・左右に分解する。
 * 「親が動いた分」を差し引くのが要点（親が倒れても、子が付いてきただけなら曲がりではない）。
 * 差は親ボーン自身の軸で表す（root の軸だと、体が寝ているとき、頬を打たれて顔を横へ向けただけの首が左右 83° と出た）。
 */
export function bendEuler(root: UTransform, parent: UTransform, child: UTransform,
  restParent: THREE.Quaternion, restChild: THREE.Quaternion): THREE.Vector3 {
  const rootInverse = qInv(root.rotation);
  const parentNow = qMul(rootInverse, parent.rotation); // 親の今の向き（root 基準）
  const childNow = qMul(rootInverse, child.rotation); // 子の今の向き（root 基準）
  // 親が動いて子が付いてきただけなら単位回転になり、軸は親のローカル軸になる。
  const delta = qMul(qInv(parentNow), childNow, qInv(restChild), restParent);
  return bendAngles(delta);
}

/**
 * 体幹・首の曲がりを、前後（pitch）・ひねり（yaw）・左右（roll）に分ける。オイラー角だと大きく前屈したときの「ひねり」「左右」が実際より大きく出るので、
 * 1. 体の上軸まわりのひねりを抜き出す 2. 残りの曲げを「曲げの大きさ × 曲げの軸（右 or 前）」に分ける。90° を超える前屈でも左右が 180° に化けない。
 */
export function bendAngles(delta: THREE.Quaternion): THREE.Vector3 {
  const yaw = wrapDegrees(twistDegrees(delta, Vec.up()));
  const twist = angleAxis(yaw, Vec.up());
  const swing = qMul(qInv(twist), delta);

  const [swingDegreesRaw, swingAxis] = toAngleAxis(swing);
  const swingDegrees = swingDegreesRaw > 180 ? 360 - swingDegreesRaw : swingDegreesRaw;

  const axis = projectOnPlane(swingAxis, Vec.up());
  if (axis.lengthSq() < 1e-8) return new THREE.Vector3(0, yaw, 0);
  axis.normalize();

  // 右軸まわりの曲げ = 前後（正で前屈）。前軸まわりの曲げ = 左右（正で右へ）。
  const pitch = swingDegrees * axis.dot(Vec.right());
  const roll = -swingDegrees * axis.dot(Vec.forward());
  return new THREE.Vector3(pitch, yaw, roll);
}

/** Quaternion.ToAngleAxis（度と単位軸）。 */
function toAngleAxis(q: THREE.Quaternion): [number, THREE.Vector3] {
  const n = q.clone().normalize();
  let w = n.w;
  if (w < 0) { w = -w; n.set(-n.x, -n.y, -n.z, w); }
  const angle = 2 * Math.acos(Mathf.clamp(w, -1, 1)) * RAD2DEG;
  const s = Math.sqrt(Math.max(0, 1 - w * w));
  if (s < 1e-6) return [0, new THREE.Vector3(1, 0, 0)];
  return [angle, new THREE.Vector3(n.x / s, n.y / s, n.z / s)];
}

/** axis まわりの回転成分（度）。 */
export function twistDegrees(rotation: THREE.Quaternion, axis: THREE.Vector3): number {
  const projected = rotation.x * axis.x + rotation.y * axis.y + rotation.z * axis.z;
  if (projected * projected + rotation.w * rotation.w < 1e-12) return 0;
  return 2 * Math.atan2(projected, rotation.w) * RAD2DEG;
}

export function wrapDegrees(degreesIn: number): number {
  let degrees = degreesIn % 360;
  if (degrees > 180) degrees -= 360;
  else if (degrees < -180) degrees += 360;
  return degrees;
}

function measureElbow(shoulder: UTransform | null, elbow: UTransform | null, hand: UTransform | null,
  hingeLocal: THREE.Vector3, hasHinge: boolean, side: JointSide, results: JointRomReading[]): void {
  if (!shoulder || !elbow || !hand) return;
  const upper = tryDirection(shoulder.position, elbow.position);
  const fore = upper && tryDirection(elbow.position, hand.position);
  if (!upper || !fore) return;

  let flex = angleBetween(upper, fore);

  // 肘の蝶番は「上腕ローカルの初期姿勢から求めた軸」を、いまの上腕の回転でワールドへ戻したもの。肩をひねっても軸が付いてくる。
  // 曲がる面が蝶番とそろっているときだけ「逆方向」を判断する（腕をひねった姿勢で、横へ折れているのを逆曲がりと誤認しないため）。
  if (hasHinge && hingeLocal.lengthSq() > 1e-8) {
    const hinge = hingeLocal.clone().applyQuaternion(shoulder.rotation);
    const bend = cross(upper, fore);
    if (bend.lengthSq() > 1e-8 && Math.abs(bend.normalize().dot(hinge)) > 0.35) {
      const signed = planarAngle(upper, fore, hinge);
      if (signed !== null && signed < 0) flex = -flex;
    }
  }
  results.push(JointRom.read(JointId.Elbow, side, flex));
}

function measureKnee(upper: UTransform | null, lower: UTransform | null, foot: UTransform | null,
  hingeLocal: THREE.Vector3, hasHinge: boolean, side: JointSide, results: JointRomReading[]): void {
  if (!upper || !lower || !foot) return;
  const thigh = tryDirection(upper.position, lower.position);
  const shin = thigh && tryDirection(lower.position, foot.position);
  if (!thigh || !shin) return;

  let flex = angleBetween(thigh, shin);

  // ひざは「ふくらはぎが後ろへ折れる」が正。腿ローカルの蝶番軸で向きを見る。
  // 曲がる面が蝶番から大きく外れている（脚を大きく開いた等）ときは向きの判断をしない（誤警告を避ける）。
  if (hasHinge && hingeLocal.lengthSq() > 1e-8) {
    const hinge = hingeLocal.clone().applyQuaternion(upper.rotation);
    const bend = cross(thigh, shin);
    if (bend.lengthSq() > 1e-8 && Math.abs(bend.normalize().dot(hinge)) > 0.35) {
      const signed = planarAngle(thigh, shin, hinge);
      if (signed !== null && signed < 0) flex = -flex;
    }
  }
  results.push(JointRom.read(JointId.Knee, side, flex));
}

function measureHip(s: JointSkeleton, left: boolean, results: JointRomReading[]): void {
  const upper = left ? s.lUpperLeg : s.rUpperLeg;
  const lower = left ? s.lLowerLeg : s.rLowerLeg;
  if (!upper || !lower) return;
  const thigh = tryDirection(upper.position, lower.position);
  if (!thigh) return;

  // 骨盤の「体の上・右・前」を初期姿勢から求める。ボーンのローカル軸はモデルごとに違うので、root 基準の向きを腰へ落として使う。
  const axes = bodyAxes(s.hips, s.restHips);
  const local = toBodyFrame(thigh, axes.up, axes.right, axes.forward); // (右, 上, 前)
  const side = left ? JointSide.Left : JointSide.Right;

  // 前後: 真下から前へ持ち上がった角度。後ろへ引くと負。真上まで上がっても atan2 なので潰れない。
  results.push(JointRom.read(JointId.HipFlexion, side, Math.atan2(local.z, -local.y) * RAD2DEG));

  // 開き: 体の前後（矢状）面から横へどれだけ外れたか。前へ上げた脚では 0 のままなので、屈曲と混ざらない。
  let abduction = Math.asin(Mathf.clamp(local.x, -1, 1)) * RAD2DEG;
  if (left) abduction = -abduction;
  results.push(JointRom.read(JointId.HipAbduction, side, abduction));
}

/** 肩の前後を測る最小の射影の長さ。0.5 = 腕が体の左右の面から 30° 以内に入ったら前後は測らない。 */
export const ShoulderSagittalMin = 0.5;

function measureShoulder(s: JointSkeleton, left: boolean, results: JointRomReading[]): void {
  const upper = left ? s.lUpperArm : s.rUpperArm;
  const lower = left ? s.lLowerArm : s.rLowerArm;
  if (!upper || !lower) return;
  const arm = tryDirection(upper.position, lower.position);
  if (!arm) return;

  const axes = bodyAxes(s.chest, s.restChest);
  const local = toBodyFrame(arm, axes.up, axes.right, axes.forward);
  const side = left ? JointSide.Left : JointSide.Right;

  // 前後（屈曲）は、腕の向きを体の前後面（上・前）へ落とした角度。腕が真横に近いと射影が小さくなって角度が定まらない
  // （水平より 14° 上・13° 後ろの腕が -138° と出た）ので、射影が短いときは前後を測らず、開き（下）だけを見る。
  const sagittal = Math.hypot(local.y, local.z);
  if (sagittal >= ShoulderSagittalMin) {
    let flexion = Math.atan2(local.z, -local.y) * RAD2DEG;
    // 真上を越えて後ろ寄りへ上げた腕は atan2 が -180° 側へ折り返す（184° の屈曲が -176°）。
    // 伸展は -110° より深くならないので、それより下は折り返しとみなして 180° 超の屈曲へ戻す。
    if (flexion < -110) flexion += 360;
    results.push(JointRom.read(JointId.ShoulderFlexion, side, flexion));
  }

  let abduction = Math.asin(Mathf.clamp(local.x, -1, 1)) * RAD2DEG;
  if (left) abduction = -abduction;
  results.push(JointRom.read(JointId.ShoulderAbduction, side, abduction));
}

/** ワールドの向きを、体の (右, 上, 前) 成分へ落とす。 */
export function toBodyFrame(d: THREE.Vector3, up: THREE.Vector3, right: THREE.Vector3, forward: THREE.Vector3): THREE.Vector3 {
  return new THREE.Vector3(d.dot(right), d.dot(up), d.dot(forward));
}

/** ボーンの「体の上・右・前」を初期姿勢から求める（初期姿勢でボーンのローカル軸がどれを向いていたかを、いまの回転でワールドへ戻す）。 */
export function bodyAxes(bone: UTransform, restRotation: THREE.Quaternion) {
  const toLocal = qInv(restRotation);
  const r = bone.rotation;
  const axis = (v: THREE.Vector3) => v.clone().applyQuaternion(toLocal).applyQuaternion(r).normalize();
  return { up: axis(Vec.up()), right: axis(Vec.right()), forward: axis(Vec.forward()) };
}

function tryDirection(from: THREE.Vector3, to: THREE.Vector3): THREE.Vector3 | null {
  const delta = sub(to, from);
  if (delta.lengthSq() < 1e-4 * 1e-4) return null;
  return delta.normalize();
}

/** axis のまわりで from → to が何度回っているか。軸と平行な成分は落として測る。回転面が潰れている（角度が決まらない）ときは null。 */
export function planarAngle(from: THREE.Vector3, to: THREE.Vector3, axis: THREE.Vector3, minProjection = 1e-2): number | null {
  const a = projectOnPlane(from, axis);
  const b = projectOnPlane(to, axis);
  if (a.length() < minProjection || b.length() < minProjection) return null;
  const angle = angleBetween(a, b);
  return cross(a, b).dot(axis) >= 0 ? angle : -angle;
}

// ------------------------------------------------------------------ 体の重なり

/** 姿勢（しゃがみ・ダウン等）で変化しない骨の長さの合計から身長を推定する。 */
export function estimateHeight(s: JointSkeleton): number {
  const spine = s.hips.position.distanceTo(s.chest.position) + s.chest.position.distanceTo(s.head.position);
  let leg = 0;
  if (s.lUpperLeg && s.lLowerLeg && s.lFoot) {
    leg = s.lUpperLeg.position.distanceTo(s.lLowerLeg.position) + s.lLowerLeg.position.distanceTo(s.lFoot.position);
  } else if (s.rUpperLeg && s.rLowerLeg && s.rFoot) {
    leg = s.rUpperLeg.position.distanceTo(s.rLowerLeg.position) + s.rLowerLeg.position.distanceTo(s.rFoot.position);
  }
  // 首より上（約 0.14m）＋足首より下（約 0.06m）の概算を足す。
  return Mathf.clamp(spine + leg + 0.20, 1.2, 2.3);
}

const toVec = (v: THREE.Vector3) => vec3(v.x, v.y, v.z);

/** 骨格から体の部位カプセル（最大 10 本）を組み立てる。heightHint が 0 以下のときは骨の長さの合計から身長を推定する。 */
export function buildCapsules(s: JointSkeleton, heightHint = 0): BodyCapsule[] {
  const capsules: BodyCapsule[] = [];
  const height = heightHint > 0.1 ? heightHint : estimateHeight(s);
  const add = (part: OverlapPart, a: THREE.Vector3, b: THREE.Vector3) =>
    capsules.push(capsule(part, toVec(a), toVec(b), BodyPartSpecs.radiusForHeight(part, height)));
  const limb = (part: OverlapPart, a: UTransform | null, b: UTransform | null) => { if (a && b) add(part, a.position, b.position); };

  // 胴: 腰から胸を通り首の手前まで。
  add(OverlapPart.Torso, s.hips.position, lerpV(s.chest.position, s.head.position, 0.72));

  // 頭: 首の付け根（Head）より少し上から頭の中央付近まで。
  const headUp = s.head.up;
  const headPos = s.head.position;
  add(OverlapPart.Head, headPos.clone().addScaledVector(headUp, height * 0.040), headPos.clone().addScaledVector(headUp, height * 0.080));

  limb(OverlapPart.UpperArmL, s.lUpperArm, s.lLowerArm);
  limb(OverlapPart.UpperArmR, s.rUpperArm, s.rLowerArm);
  limb(OverlapPart.ForearmL, s.lLowerArm, s.lHand);
  limb(OverlapPart.ForearmR, s.rLowerArm, s.rHand);
  limb(OverlapPart.ThighL, s.lUpperLeg, s.lLowerLeg);
  limb(OverlapPart.ThighR, s.rUpperLeg, s.rLowerLeg);
  limb(OverlapPart.ShinL, s.lLowerLeg, s.lFoot);
  limb(OverlapPart.ShinR, s.rLowerLeg, s.rFoot);
  return capsules;
}

/** 2 キャラクターの部位カプセル同士を総当たりで測り、許容（slackMeters）を超えた重なりだけを返す。 */
export function measureViolations(subjectA: string, a: readonly BodyCapsule[], subjectB: string, b: readonly BodyCapsule[],
  slackMeters: number = BodyOverlap.DefaultSlackMeters): BodyOverlapReading[] {
  const violations: BodyOverlapReading[] = [];
  for (const ca of a) {
    for (const cb of b) {
      const reading = BodyOverlap.measure(subjectA, ca, subjectB, cb, slackMeters);
      if (reading.isViolation) violations.push(reading);
    }
  }
  return violations;
}

// ------------------------------------------------------------------ 可動域警告の結線

/** observe に渡せる実行時の骨格。プレイヤーは ProceduralRig、敵は EnemyFigureRunner.joints。 */
export type JointWarningSource = JointSkeleton | ProceduralRig | EnemyJoints;

export interface JointWarningMonitorOptions extends JointRomWarningOptions {
  /** 新しい警告が出たときに呼ぶ（gameMain なら m => console.warn(m)）。省略時は戻り値だけ。 */
  warn?: (message: string, event: JointWarningEvent) => void;
}

/**
 * プレイヤーと敵の可動域逸脱をまとめて監視する。骨格は最初の observe で 1 回だけ組み、
 * 以後は同じランタイムを渡すだけで毎フレーム測る。判定・重複抑止は core の JointRomWarnings に委譲する。
 */
export class JointWarningMonitor {
  private readonly warnings: JointRomWarnings;
  private readonly skeletons = new WeakMap<object, JointSkeleton>();

  constructor(private readonly options: JointWarningMonitorOptions = {}) {
    this.warnings = new JointRomWarnings(options);
  }

  /** 1 フレーム 1 行: observe('player', playerRig, now) / observe(`enemy${i}`, f.runner.joints, now)。 */
  observe(subject: string, source: JointWarningSource | null | undefined, atSeconds = 0): JointWarningEvent[] {
    const skeleton = this.skeletonOf(source);
    if (!skeleton) return [];
    const events = this.warnings.report(subject, measureJoints(skeleton), atSeconds);
    if (this.options.warn) for (const event of events) this.options.warn(event.message, event);
    return events;
  }

  /** 複数対象をまとめて 1 行で回す（結線用）。 */
  observeAll(entries: readonly (readonly [string, JointWarningSource | null | undefined])[], atSeconds = 0): JointWarningEvent[] {
    return entries.flatMap(([subject, source]) => this.observe(subject, source, atSeconds));
  }

  /** リスタート時などに警告履歴を捨てる。subject 省略で全件。 */
  clear(subject?: string): void { this.warnings.clear(subject); }

  /** 同じ関節を何回警告したか（診断用）。 */
  timesOf(subject: string, joint: JointId, side: JointSide): number {
    return this.warnings.timesOf(subject, joint, side);
  }

  private skeletonOf(source: JointWarningSource | null | undefined): JointSkeleton | null {
    if (!source) return null;
    const cached = this.skeletons.get(source);
    if (cached) return cached;
    const built = isJointSkeleton(source) ? source
      : isProceduralRig(source) ? buildJointSkeleton(source)
        : isEnemyJoints(source) ? buildEnemyJointSkeleton(source)
          : null;
    if (built) this.skeletons.set(source, built);
    return built;
  }
}

const isJointSkeleton = (s: object): s is JointSkeleton => 'hasRestRotations' in s && 'hips' in s && 'chest' in s;
const isProceduralRig = (s: object): s is ProceduralRig => 'Ready' in s && 'tryGetRestRotation' in s;
const isEnemyJoints = (s: object): s is EnemyJoints => 'shoulderR' in s && 'hipR' in s;
